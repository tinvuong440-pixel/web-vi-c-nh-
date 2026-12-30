from __future__ import annotations

import asyncio
import json
import re
import secrets
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from typing import Any

from fastapi import Cookie, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.db import (
    APPLE_AVATAR_COLORS,
    BASE_DIR,
    DB_PATH,
    build_deadline_iso,
    get_conn,
    hash_password,
    init_db,
    now_local,
    parse_week_start,
    verify_password,
)
from backend.gcs_sync import backup_manager
from backend.ranks import calculate_checkin_points, compute_rank, get_rank_tiers_meta

FRONTEND_DIR = BASE_DIR / "frontend"
HHMM_PATTERN = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9_.-]{3,30}$")
SESSION_COOKIE_NAME = "house_session"
SESSION_TTL_DAYS = 30
WEEKDAY_LABELS = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ Nhật"]


class EventBroadcaster:
    """In-memory pub/sub for broadcasting live updates over SSE."""

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[str]] = set()

    def subscribe(self) -> asyncio.Queue[str]:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=32)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[str]) -> None:
        self._subscribers.discard(q)

    def publish(self, reason: str, week_start: str | None = None) -> None:
        payload = json.dumps(
            {
                "reason": reason,
                "week_start": week_start,
                "ts": now_local().isoformat(timespec="seconds"),
            }
        )
        dead: list[asyncio.Queue[str]] = []
        for q in self._subscribers:
            try:
                if q.full():
                    q.get_nowait()
                q.put_nowait(payload)
            except Exception:
                dead.append(q)
        for q in dead:
            self._subscribers.discard(q)
        backup_manager.schedule(DB_PATH)


broadcaster = EventBroadcaster()


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    try:
        yield
    finally:
        backup_manager.flush_now(DB_PATH)


app = FastAPI(title="Nhà Chung — Lịch Việc Nhà", lifespan=lifespan)


# ---------- Pydantic Schemas ----------


class AccountRegisterRequest(BaseModel):
    username: str = Field(..., min_length=3, max_length=30)
    name: str = Field(..., min_length=1, max_length=40)
    password: str = Field(..., min_length=4, max_length=80)


class AccountLoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=40)
    password: str = Field(..., min_length=1, max_length=80)


class PersonalPreferencesRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    theme_preference: str | None = Field(default=None, pattern="^(auto|light|dark)$")
    new_password: str | None = Field(default=None, min_length=4, max_length=80)


class RegisterRequest(BaseModel):
    week_start_date: str | None = None
    day_of_week: int = Field(..., ge=0, le=6)
    chore_id: int
    note: str = Field(default="", max_length=140)


class UnregisterRequest(BaseModel):
    assignment_id: int


class ScheduleChangeCreateRequest(BaseModel):
    request_type: str = Field(..., pattern="^(takeover|reassign|swap)$")
    assignment_id: int
    target_assignment_id: int | None = None
    new_member_id: int | None = None
    message: str = Field(default="", max_length=180)


class ScheduleChangeRespondRequest(BaseModel):
    decision: str = Field(..., pattern="^(approve|reject|cancel)$")


class CheckinRequest(BaseModel):
    assignment_id: int


class NoteUpdateRequest(BaseModel):
    note: str = Field(default="", max_length=140)


class WeekActionRequest(BaseModel):
    week_start_date: str | None = None


class ChoreCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=60)
    group_name: str = Field(..., min_length=1, max_length=40)
    icon: str = Field(default="sparkles", max_length=32)
    default_deadline_time: str = Field(default="21:30")
    area_details: str = Field(default="", max_length=160)


class ChoreUpdateRequest(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=60)
    group_name: str | None = Field(default=None, min_length=1, max_length=40)
    default_deadline_time: str | None = None
    area_details: str | None = Field(default=None, max_length=160)
    is_active: bool | None = None


# ---------- Helpers ----------


def get_settings_map(conn) -> dict[str, str]:
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    return {row["key"]: row["value"] for row in rows}


def validate_hhmm(value: str) -> str:
    if not HHMM_PATTERN.match(value):
        raise HTTPException(
            status_code=400, detail="Giờ hạn chót phải theo định dạng HH:MM (ví dụ 19:00)."
        )
    return value


def serialize_member(row) -> dict[str, Any]:
    m = dict(row)
    m.pop("password_hash", None)
    m["rank"] = compute_rank(m.get("rank_points", 0))
    return m


def create_session_cookie(conn, response: Response, member_id: int) -> str:
    token = secrets.token_urlsafe(32)
    now = now_local()
    expires = now + timedelta(days=SESSION_TTL_DAYS)
    conn.execute(
        "INSERT INTO sessions (token, member_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        (token, member_id, now.isoformat(timespec="seconds"), expires.isoformat(timespec="seconds")),
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_DAYS * 86400,
        httponly=True,
        samesite="lax",
        path="/",
    )
    return token


def resolve_session_member(conn, session_token: str | None) -> dict[str, Any] | None:
    if not session_token:
        return None
    row = conn.execute(
        """
        SELECT m.*, s.expires_at
        FROM sessions s
        JOIN members m ON m.id = s.member_id
        WHERE s.token = ?
        """,
        (session_token,),
    ).fetchone()
    if not row:
        return None
    if now_local() > datetime.fromisoformat(row["expires_at"]):
        conn.execute("DELETE FROM sessions WHERE token = ?", (session_token,))
        return None
    member_dict = serialize_member(row)
    member_dict.pop("expires_at", None)
    return member_dict


def require_auth(conn, session_token: str | None) -> dict[str, Any]:
    member = resolve_session_member(conn, session_token)
    if not member:
        raise HTTPException(
            status_code=401,
            detail="Bạn cần đăng ký hoặc đăng nhập tài khoản để sử dụng tính năng này.",
        )
    return member


def serialize_change_requests(conn) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT
            r.*,
            a.week_start_date AS a_week,
            a.day_of_week AS a_day,
            c1.title AS a_chore_title,
            c1.group_name AS a_chore_group,
            m1.name AS a_owner_name,
            a2.week_start_date AS b_week,
            a2.day_of_week AS b_day,
            c2.title AS b_chore_title,
            req.name AS requester_name,
            req.avatar_color AS requester_color,
            app.name AS approver_name,
            app.avatar_color AS approver_color,
            nm.name AS new_member_name
        FROM schedule_change_requests r
        JOIN chore_assignments a ON a.id = r.assignment_id
        JOIN chore_templates c1 ON c1.id = a.chore_id
        JOIN members m1 ON m1.id = a.member_id
        LEFT JOIN chore_assignments a2 ON a2.id = r.target_assignment_id
        LEFT JOIN chore_templates c2 ON c2.id = a2.chore_id
        JOIN members req ON req.id = r.requester_id
        JOIN members app ON app.id = r.approver_id
        JOIN members nm ON nm.id = r.new_member_id
        WHERE r.status = 'pending'
           OR r.responded_at >= ?
        ORDER BY CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END, r.id DESC
        LIMIT 30
        """,
        ((now_local() - timedelta(days=7)).isoformat(timespec="seconds"),),
    ).fetchall()

    result = []
    for row in rows:
        item = dict(row)
        a_date = date.fromisoformat(item["a_week"]) + timedelta(days=item["a_day"])
        item["a_day_label"] = WEEKDAY_LABELS[item["a_day"]]
        item["a_date"] = a_date.isoformat()
        if item["b_week"] is not None and item["b_day"] is not None:
            b_date = date.fromisoformat(item["b_week"]) + timedelta(days=item["b_day"])
            item["b_day_label"] = WEEKDAY_LABELS[item["b_day"]]
            item["b_date"] = b_date.isoformat()
        else:
            item["b_day_label"] = None
            item["b_date"] = None
        result.append(item)
    return result


def serialize_cooking_debts(conn) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT
            d.*,
            deb.name AS debtor_name,
            deb.avatar_color AS debtor_color,
            cre.name AS creditor_name,
            cre.avatar_color AS creditor_color,
            sb.name AS settled_by_name
        FROM cooking_debts d
        JOIN members deb ON deb.id = d.debtor_id
        JOIN members cre ON cre.id = d.creditor_id
        LEFT JOIN members sb ON sb.id = d.settled_by_id
        ORDER BY CASE WHEN d.status = 'owed' THEN 0 ELSE 1 END, d.id DESC
        LIMIT 60
        """
    ).fetchall()
    return [dict(r) for r in rows]


def serialize_week_payload(
    conn,
    week_start: date,
    session_member: dict[str, Any],
) -> dict[str, Any]:
    week_str = week_start.isoformat()
    now = now_local()
    today_str = now.date().isoformat()
    settings = get_settings_map(conn)

    member_rows = conn.execute("SELECT * FROM members ORDER BY id ASC").fetchall()
    members = [serialize_member(r) for r in member_rows]
    leaderboard = sorted(
        members,
        key=lambda m: (-m["rank_points"], -m["on_time_streak"], m["name"]),
    )

    chores = [
        dict(r)
        for r in conn.execute(
            """
            SELECT id, title, group_name, icon, default_deadline_time, sort_order, area_details, is_active
            FROM chore_templates
            ORDER BY sort_order ASC, id ASC
            """
        ).fetchall()
    ]
    raw_assignments = conn.execute(
        """
        SELECT
            a.id,
            a.week_start_date,
            a.day_of_week,
            a.chore_id,
            a.member_id,
            a.covering_for_member_id,
            m.name AS member_name,
            m.avatar_color AS member_color,
            cf.name AS covering_for_name,
            a.status,
            a.deadline_at,
            a.checked_in_at,
            a.timeliness,
            a.points_awarded,
            a.note,
            a.updated_at
        FROM chore_assignments a
        JOIN members m ON m.id = a.member_id
        LEFT JOIN members cf ON cf.id = a.covering_for_member_id
        WHERE a.week_start_date = ?
        """,
        (week_str,),
    ).fetchall()

    assignments: list[dict[str, Any]] = []
    for row in raw_assignments:
        item = dict(row)
        deadline_dt = datetime.fromisoformat(item["deadline_at"])
        item["is_overdue"] = item["status"] == "assigned" and now > deadline_dt
        assignments.append(item)

    cooking_debts = serialize_cooking_debts(conn)
    owed_counts: dict[int, int] = {m["id"]: 0 for m in members}
    owed_to_counts: dict[int, int] = {m["id"]: 0 for m in members}
    for d in cooking_debts:
        if d["status"] == "owed":
            owed_counts[d["debtor_id"]] = owed_counts.get(d["debtor_id"], 0) + 1
            owed_to_counts[d["creditor_id"]] = owed_to_counts.get(d["creditor_id"], 0) + 1

    stats_by_member: dict[int, dict[str, Any]] = {
        m["id"]: {
            "member_id": m["id"],
            "name": m["name"],
            "username": m.get("username"),
            "avatar_color": m["avatar_color"],
            "rank_points": m["rank_points"],
            "on_time_streak": m["on_time_streak"],
            "best_streak": m["best_streak"],
            "rank": m["rank"],
            "assigned_count": 0,
            "completed_count": 0,
            "on_time_count": 0,
            "late_count": 0,
            "overdue_count": 0,
            "cooking_owed_count": owed_counts.get(m["id"], 0),
            "cooking_owed_to_count": owed_to_counts.get(m["id"], 0),
        }
        for m in members
    }
    for a in assignments:
        stat = stats_by_member.get(a["member_id"])
        if not stat:
            continue
        stat["assigned_count"] += 1
        if a["status"] == "completed":
            stat["completed_count"] += 1
            if a["timeliness"] == "on_time":
                stat["on_time_count"] += 1
            elif a["timeliness"] == "late":
                stat["late_count"] += 1
        elif a["is_overdue"]:
            stat["overdue_count"] += 1

    active_chores_count = sum(1 for c in chores if c["is_active"])
    total_slots = active_chores_count * 7
    assigned_slots = sum(
        1 for a in assignments if any(c["id"] == a["chore_id"] and c["is_active"] for c in chores)
    )
    completed_slots = sum(1 for a in assignments if a["status"] == "completed")
    on_time_slots = sum(1 for a in assignments if a["timeliness"] == "on_time")
    late_slots = sum(1 for a in assignments if a["timeliness"] == "late")

    days = []
    short_labels = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"]
    for idx in range(7):
        d = week_start + timedelta(days=idx)
        days.append(
            {
                "day_of_week": idx,
                "date": d.isoformat(),
                "label": WEEKDAY_LABELS[idx],
                "short_label": short_labels[idx],
                "day_num": d.day,
                "month_num": d.month,
                "is_today": d.isoformat() == today_str,
            }
        )

    return {
        "authenticated": True,
        "server_now": now.isoformat(timespec="seconds"),
        "today": today_str,
        "week_start_date": week_str,
        "week_end_date": (week_start + timedelta(days=6)).isoformat(),
        "days": days,
        "current_user": session_member,
        "settings": {
            "house_name": settings.get("house_name", "Nhà Chung"),
        },
        "rank_tiers": get_rank_tiers_meta(),
        "members": members,
        "leaderboard": leaderboard,
        "chores": chores,
        "assignments": assignments,
        "change_requests": serialize_change_requests(conn),
        "cooking_debts": cooking_debts,
        "summary": {
            "total_slots": total_slots,
            "assigned_slots": assigned_slots,
            "completed_slots": completed_slots,
            "on_time_slots": on_time_slots,
            "late_slots": late_slots,
            "owed_debts_total": sum(1 for d in cooking_debts if d["status"] == "owed"),
            "by_member": sorted(
                stats_by_member.values(),
                key=lambda s: (-s["assigned_count"], -s["rank_points"], s["name"]),
            ),
        },
    }


# ---------- API Routes ----------


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/bootstrap")
def bootstrap(
    week: str | None = Query(default=None),
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    try:
        week_start = parse_week_start(week)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Định dạng ngày tuần không hợp lệ.") from exc

    with get_conn() as conn:
        session_member = resolve_session_member(conn, house_session)
        if not session_member:
            settings = get_settings_map(conn)
            member_count = conn.execute("SELECT COUNT(*) AS c FROM members").fetchone()["c"]
            return {
                "authenticated": False,
                "current_user": None,
                "settings": {"house_name": settings.get("house_name", "Nhà Chung")},
                "member_count": member_count,
                "rank_tiers": get_rank_tiers_meta(),
            }
        return serialize_week_payload(conn, week_start, session_member)


@app.get("/api/auth/me")
def auth_me(house_session: str | None = Cookie(default=None)) -> dict[str, Any]:
    with get_conn() as conn:
        member = resolve_session_member(conn, house_session)
        return {"authenticated": member is not None, "member": member}


@app.post("/api/auth/register")
def register_account(
    body: AccountRegisterRequest,
    response: Response,
) -> dict[str, Any]:
    username = body.username.strip()
    if not USERNAME_PATTERN.match(username):
        raise HTTPException(
            status_code=400,
            detail="Tên đăng nhập dài 3–30 ký tự, chỉ gồm chữ cái, số hoặc dấu . _ - (không có khoảng trắng).",
        )
    clean_name = " ".join(body.name.strip().split())
    if not clean_name:
        raise HTTPException(status_code=400, detail="Tên hiển thị không được để trống.")

    with get_conn() as conn:
        existing_user = conn.execute(
            "SELECT id FROM members WHERE username = ? OR name = ?",
            (username, username),
        ).fetchone()
        if existing_user:
            raise HTTPException(
                status_code=409,
                detail="Tên đăng nhập này đã được đăng ký trước đó, không thể đăng ký lại. Vui lòng đăng nhập.",
            )

        existing_name = conn.execute(
            "SELECT id FROM members WHERE name = ?",
            (clean_name,),
        ).fetchone()
        if existing_name:
            raise HTTPException(
                status_code=409,
                detail="Tên hiển thị này đã có người đăng ký. Vui lòng chọn tên khác hoặc đăng nhập nếu đó là bạn.",
            )

        count = conn.execute("SELECT COUNT(*) AS c FROM members").fetchone()["c"]
        color = APPLE_AVATAR_COLORS[count % len(APPLE_AVATAR_COLORS)]
        pwd_hash = hash_password(body.password)
        cur = conn.execute(
            """
            INSERT INTO members (name, username, password_hash, theme_preference, avatar_color, created_at)
            VALUES (?, ?, ?, 'auto', ?, ?)
            """,
            (clean_name, username.lower(), pwd_hash, color, now_local().isoformat(timespec="seconds")),
        )
        member_id = cur.lastrowid
        create_session_cookie(conn, response, member_id)
        member = serialize_member(
            conn.execute("SELECT * FROM members WHERE id = ?", (member_id,)).fetchone()
        )

    broadcaster.publish("member_registered")
    return {"member": member}


@app.post("/api/auth/login")
def login_account(
    body: AccountLoginRequest,
    response: Response,
) -> dict[str, Any]:
    ident = body.username.strip()
    if not ident:
        raise HTTPException(status_code=400, detail="Vui lòng nhập tên đăng nhập.")

    with get_conn() as conn:
        row = conn.execute(
            "SELECT * FROM members WHERE username = ?",
            (ident,),
        ).fetchone()
        if not row or not row["password_hash"]:
            raise HTTPException(status_code=401, detail="Tên đăng nhập hoặc mật khẩu chưa đúng.")
        if not verify_password(body.password, row["password_hash"]):
            raise HTTPException(status_code=401, detail="Tên đăng nhập hoặc mật khẩu chưa đúng.")

        create_session_cookie(conn, response, row["id"])
        member = serialize_member(row)

    return {"member": member}


@app.post("/api/auth/logout")
def logout(
    response: Response,
    house_session: str | None = Cookie(default=None),
) -> dict[str, bool]:
    if house_session:
        with get_conn() as conn:
            conn.execute("DELETE FROM sessions WHERE token = ?", (house_session,))
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"ok": True}


@app.patch("/api/me/preferences")
def update_personal_preferences(
    body: PersonalPreferencesRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    """Update ONLY the signed-in user's personal settings without affecting other accounts."""
    with get_conn() as conn:
        me = require_auth(conn, house_session)
        if body.name is not None:
            clean_name = " ".join(body.name.strip().split())
            if not clean_name:
                raise HTTPException(status_code=400, detail="Tên hiển thị không được để trống.")
            conflict = conn.execute(
                "SELECT id FROM members WHERE name = ? AND id != ?",
                (clean_name, me["id"]),
            ).fetchone()
            if conflict:
                raise HTTPException(status_code=409, detail="Tên hiển thị này đã có thành viên khác dùng.")
            conn.execute("UPDATE members SET name = ? WHERE id = ?", (clean_name, me["id"]))

        if body.theme_preference is not None:
            conn.execute(
                "UPDATE members SET theme_preference = ? WHERE id = ?",
                (body.theme_preference, me["id"]),
            )

        if body.new_password is not None:
            conn.execute(
                "UPDATE members SET password_hash = ? WHERE id = ?",
                (hash_password(body.new_password), me["id"]),
            )

        updated = serialize_member(
            conn.execute("SELECT * FROM members WHERE id = ?", (me["id"],)).fetchone()
        )

    broadcaster.publish("member_updated")
    return {"member": updated}


@app.get("/api/events")
async def sse_events(request: Request):
    queue = broadcaster.subscribe()

    async def event_stream():
        try:
            yield "event: connected\ndata: {}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    data = await asyncio.wait_for(queue.get(), timeout=25.0)
                    yield f"event: sync\ndata: {data}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            broadcaster.unsubscribe(queue)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post("/api/assignments/register")
def register_chore(
    body: RegisterRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    week_start = parse_week_start(body.week_start_date)
    week_str = week_start.isoformat()
    now_iso = now_local().isoformat(timespec="seconds")

    with get_conn() as conn:
        me = require_auth(conn, house_session)
        conn.execute("BEGIN IMMEDIATE")
        try:
            chore = conn.execute(
                "SELECT id, default_deadline_time FROM chore_templates WHERE id = ?",
                (body.chore_id,),
            ).fetchone()
            if not chore:
                raise HTTPException(status_code=404, detail="Không tìm thấy công việc.")

            taken = conn.execute(
                """
                SELECT a.id, m.name AS member_name
                FROM chore_assignments a
                JOIN members m ON m.id = a.member_id
                WHERE a.week_start_date = ? AND a.day_of_week = ? AND a.chore_id = ?
                """,
                (week_str, body.day_of_week, body.chore_id),
            ).fetchone()
            if taken:
                raise HTTPException(
                    status_code=409,
                    detail=f"Công việc này đã được {taken['member_name']} đăng ký.",
                )

            deadline_at = build_deadline_iso(
                week_start, body.day_of_week, chore["default_deadline_time"]
            )
            conn.execute(
                """
                INSERT INTO chore_assignments (
                    week_start_date, day_of_week, chore_id, member_id, covering_for_member_id,
                    status, deadline_at, checked_in_at, timeliness, points_awarded, note, updated_at
                )
                VALUES (?, ?, ?, ?, NULL, 'assigned', ?, NULL, NULL, 0, ?, ?)
                """,
                (
                    week_str,
                    body.day_of_week,
                    body.chore_id,
                    me["id"],
                    deadline_at,
                    body.note.strip(),
                    now_iso,
                ),
            )
            conn.execute("COMMIT")
        except HTTPException:
            conn.execute("ROLLBACK")
            raise
        except Exception:
            conn.execute("ROLLBACK")
            raise

        payload = serialize_week_payload(conn, week_start, me)

    broadcaster.publish("registered", week_str)
    return payload


@app.post("/api/assignments/unregister")
def unregister_chore(
    body: UnregisterRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    with get_conn() as conn:
        me = require_auth(conn, house_session)
        row = conn.execute(
            "SELECT id, week_start_date, member_id, status FROM chore_assignments WHERE id = ?",
            (body.assignment_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Lượt đăng ký không tồn tại.")

        if row["member_id"] != me["id"]:
            raise HTTPException(
                status_code=403,
                detail="Bạn không thể tự ý hủy lịch của người khác. Hãy gửi yêu cầu thay lịch để người đó đồng ý.",
            )
        if row["status"] == "completed":
            raise HTTPException(
                status_code=400,
                detail="Công việc này đã check-in hoàn thành. Vui lòng bỏ check-in trước nếu muốn hủy.",
            )

        week_str = row["week_start_date"]
        conn.execute("DELETE FROM chore_assignments WHERE id = ?", (body.assignment_id,))
        payload = serialize_week_payload(conn, date.fromisoformat(week_str), me)

    broadcaster.publish("unregistered", week_str)
    return payload


# ---------- Schedule Change / Swap Approval & Cooking Debt Flow ----------


@app.post("/api/schedule-requests")
def create_schedule_change_request(
    body: ScheduleChangeCreateRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    now_iso = now_local().isoformat(timespec="seconds")
    with get_conn() as conn:
        me = require_auth(conn, house_session)
        requester_id = me["id"]

        a1 = conn.execute(
            "SELECT * FROM chore_assignments WHERE id = ?",
            (body.assignment_id,),
        ).fetchone()
        if not a1:
            raise HTTPException(status_code=404, detail="Không tìm thấy lịch công việc.")
        if a1["status"] == "completed":
            raise HTTPException(status_code=400, detail="Không thể đổi lịch công việc đã check-in xong.")

        approver_id: int
        new_member_id: int
        target_id: int | None = None

        if body.request_type == "takeover":
            if a1["member_id"] == requester_id:
                raise HTTPException(status_code=400, detail="Đây đã là lịch của chính bạn.")
            approver_id = a1["member_id"]
            new_member_id = requester_id
        elif body.request_type == "reassign":
            if a1["member_id"] != requester_id:
                raise HTTPException(
                    status_code=403,
                    detail="Chỉ người đang giữ lịch mới có thể gửi yêu cầu nhờ người khác làm thay.",
                )
            if not body.new_member_id or body.new_member_id == requester_id:
                raise HTTPException(status_code=400, detail="Vui lòng chọn thành viên thay lịch hợp lệ.")
            target_member = conn.execute(
                "SELECT id FROM members WHERE id = ?",
                (body.new_member_id,),
            ).fetchone()
            if not target_member:
                raise HTTPException(status_code=404, detail="Không tìm thấy thành viên được nhờ.")
            approver_id = body.new_member_id
            new_member_id = body.new_member_id
        else:  # swap
            if not body.target_assignment_id:
                raise HTTPException(status_code=400, detail="Vui lòng chọn 1 công việc muốn đổi chéo.")
            a2 = conn.execute(
                "SELECT * FROM chore_assignments WHERE id = ?",
                (body.target_assignment_id,),
            ).fetchone()
            if not a2:
                raise HTTPException(status_code=404, detail="Không tìm thấy công việc dùng để đổi.")
            if a2["status"] == "completed":
                raise HTTPException(status_code=400, detail="Công việc dùng để đổi đã check-in xong.")
            if a1["member_id"] == a2["member_id"]:
                raise HTTPException(status_code=400, detail="Hai công việc đang thuộc cùng một người.")
            if requester_id not in (a1["member_id"], a2["member_id"]):
                raise HTTPException(status_code=403, detail="Một trong hai công việc phải là lịch của bạn.")
            target_id = a2["id"]
            approver_id = a2["member_id"] if a1["member_id"] == requester_id else a1["member_id"]
            new_member_id = approver_id

        dup = conn.execute(
            """
            SELECT id FROM schedule_change_requests
            WHERE status = 'pending' AND assignment_id = ? AND requester_id = ?
              AND COALESCE(target_assignment_id, 0) = COALESCE(?, 0)
            """,
            (a1["id"], requester_id, target_id),
        ).fetchone()
        if dup:
            raise HTTPException(
                status_code=409,
                detail="Bạn đã gửi yêu cầu thay lịch cho công việc này và đang chờ xác nhận.",
            )

        conn.execute(
            """
            INSERT INTO schedule_change_requests (
                request_type, assignment_id, target_assignment_id,
                requester_id, approver_id, new_member_id, message, status, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
            """,
            (
                body.request_type,
                a1["id"],
                target_id,
                requester_id,
                approver_id,
                new_member_id,
                body.message.strip(),
                now_iso,
            ),
        )
        week_str = a1["week_start_date"]
        payload = serialize_week_payload(conn, date.fromisoformat(week_str), me)

    broadcaster.publish("schedule_request_created", week_str)
    return payload


@app.post("/api/schedule-requests/{request_id}/respond")
def respond_schedule_change_request(
    request_id: int,
    body: ScheduleChangeRespondRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    now_iso = now_local().isoformat(timespec="seconds")
    with get_conn() as conn:
        me = require_auth(conn, house_session)
        actor_id = me["id"]

        conn.execute("BEGIN IMMEDIATE")
        try:
            req = conn.execute(
                "SELECT * FROM schedule_change_requests WHERE id = ?",
                (request_id,),
            ).fetchone()
            if not req:
                raise HTTPException(status_code=404, detail="Không tìm thấy yêu cầu thay lịch.")
            if req["status"] != "pending":
                raise HTTPException(status_code=400, detail="Yêu cầu này đã được xử lý trước đó.")

            a1 = conn.execute(
                """
                SELECT a.*, c.title AS chore_title, c.group_name AS chore_group
                FROM chore_assignments a
                JOIN chore_templates c ON c.id = a.chore_id
                WHERE a.id = ?
                """,
                (req["assignment_id"],),
            ).fetchone()
            if not a1:
                raise HTTPException(status_code=404, detail="Công việc gốc không còn tồn tại.")

            if body.decision == "cancel":
                if actor_id != req["requester_id"]:
                    raise HTTPException(status_code=403, detail="Chỉ người gửi yêu cầu mới có thể thu hồi.")
                conn.execute(
                    "UPDATE schedule_change_requests SET status = 'cancelled', responded_at = ? WHERE id = ?",
                    (now_iso, request_id),
                )
            else:
                if actor_id != req["approver_id"]:
                    raise HTTPException(
                        status_code=403,
                        detail="Chỉ người nhận yêu cầu thay lịch mới có quyền Đồng ý hoặc Từ chối.",
                    )
                if body.decision == "reject":
                    conn.execute(
                        "UPDATE schedule_change_requests SET status = 'rejected', responded_at = ? WHERE id = ?",
                        (now_iso, request_id),
                    )
                else:
                    if a1["status"] == "completed":
                        raise HTTPException(status_code=400, detail="Công việc này đã hoàn thành nên không thể đổi.")
                    if req["request_type"] == "swap":
                        a2 = conn.execute(
                            "SELECT * FROM chore_assignments WHERE id = ?",
                            (req["target_assignment_id"],),
                        ).fetchone()
                        if not a2 or a2["status"] == "completed":
                            raise HTTPException(
                                status_code=400, detail="Công việc đối ứng không còn hợp lệ để đổi."
                            )
                        conn.execute(
                            "UPDATE chore_assignments SET member_id = ?, covering_for_member_id = NULL, updated_at = ? WHERE id = ?",
                            (a2["member_id"], now_iso, a1["id"]),
                        )
                        conn.execute(
                            "UPDATE chore_assignments SET member_id = ?, covering_for_member_id = NULL, updated_at = ? WHERE id = ?",
                            (a1["member_id"], now_iso, a2["id"]),
                        )
                        conn.execute(
                            """
                            UPDATE schedule_change_requests
                            SET status = 'cancelled', responded_at = ?
                            WHERE status = 'pending' AND id != ?
                              AND (assignment_id IN (?, ?) OR target_assignment_id IN (?, ?))
                            """,
                            (now_iso, request_id, a1["id"], a2["id"], a1["id"], a2["id"]),
                        )
                    else:
                        is_cooking = a1["chore_group"] == "Nấu ăn"
                        covering_for_id = req["requester_id"] if (req["request_type"] == "reassign" and is_cooking) else None
                        conn.execute(
                            """
                            UPDATE chore_assignments
                            SET member_id = ?, covering_for_member_id = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (req["new_member_id"], covering_for_id, now_iso, a1["id"]),
                        )
                        if req["request_type"] == "reassign" and is_cooking:
                            slot_date = date.fromisoformat(a1["week_start_date"]) + timedelta(
                                days=a1["day_of_week"]
                            )
                            source_label = (
                                f"{a1['chore_title']} • {WEEKDAY_LABELS[a1['day_of_week']]} "
                                f"({slot_date.strftime('%d/%m')})"
                            )
                            conn.execute(
                                """
                                INSERT INTO cooking_debts (
                                    debtor_id, creditor_id, source_assignment_id, source_label, status, created_at
                                )
                                VALUES (?, ?, ?, ?, 'owed', ?)
                                """,
                                (req["requester_id"], req["new_member_id"], a1["id"], source_label, now_iso),
                            )

                        conn.execute(
                            """
                            UPDATE schedule_change_requests
                            SET status = 'cancelled', responded_at = ?
                            WHERE status = 'pending' AND id != ?
                              AND (assignment_id = ? OR target_assignment_id = ?)
                            """,
                            (now_iso, request_id, a1["id"], a1["id"]),
                        )

                    conn.execute(
                        "UPDATE schedule_change_requests SET status = 'approved', responded_at = ? WHERE id = ?",
                        (now_iso, request_id),
                    )

            conn.execute("COMMIT")
            week_str = a1["week_start_date"]
        except HTTPException:
            conn.execute("ROLLBACK")
            raise
        except Exception:
            conn.execute("ROLLBACK")
            raise

        payload = serialize_week_payload(conn, date.fromisoformat(week_str), me)

    broadcaster.publish("schedule_request_responded", week_str)
    return payload


@app.post("/api/cooking-debts/{debt_id}/toggle")
def toggle_cooking_debt(
    debt_id: int,
    week: str | None = Query(default=None),
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    now_iso = now_local().isoformat(timespec="seconds")
    week_start = parse_week_start(week)

    with get_conn() as conn:
        me = require_auth(conn, house_session)
        row = conn.execute(
            "SELECT * FROM cooking_debts WHERE id = ?",
            (debt_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy lượt nợ nấu ăn.")

        if me["id"] not in (row["debtor_id"], row["creditor_id"]):
            raise HTTPException(
                status_code=403,
                detail="Chỉ người nhờ nấu hoặc người nấu hộ mới có quyền đánh dấu trả nợ lượt nấu này.",
            )

        if row["status"] == "owed":
            conn.execute(
                "UPDATE cooking_debts SET status = 'settled', settled_by_id = ?, settled_at = ? WHERE id = ?",
                (me["id"], now_iso, debt_id),
            )
        else:
            conn.execute(
                "UPDATE cooking_debts SET status = 'owed', settled_by_id = NULL, settled_at = NULL WHERE id = ?",
                (debt_id,),
            )

        payload = serialize_week_payload(conn, week_start, me)

    broadcaster.publish("cooking_debt_toggled", week_start.isoformat())
    return payload


@app.post("/api/assignments/checkin")
def toggle_checkin(
    body: CheckinRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    now = now_local()
    now_iso = now.isoformat(timespec="seconds")
    rank_event: dict[str, Any] | None = None

    with get_conn() as conn:
        me = require_auth(conn, house_session)
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                """
                SELECT a.*, m.name AS member_name, m.rank_points, m.on_time_streak, m.best_streak
                FROM chore_assignments a
                JOIN members m ON m.id = a.member_id
                WHERE a.id = ?
                """,
                (body.assignment_id,),
            ).fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="Không tìm thấy lượt đăng ký.")

            if row["member_id"] != me["id"]:
                raise HTTPException(
                    status_code=403,
                    detail=f"Chỉ {row['member_name']} mới có thể đánh vào ô check-in của việc này.",
                )

            old_points = row["rank_points"]
            old_rank = compute_rank(old_points)

            if row["status"] == "assigned":
                deadline_dt = datetime.fromisoformat(row["deadline_at"])
                timeliness = "on_time" if now <= deadline_dt else "late"
                pts_delta, new_streak = calculate_checkin_points(
                    timeliness, row["on_time_streak"]
                )
                new_points = old_points + pts_delta
                new_best = max(row["best_streak"], new_streak)

                conn.execute(
                    """
                    UPDATE chore_assignments
                    SET status = 'completed',
                        checked_in_at = ?,
                        timeliness = ?,
                        points_awarded = ?,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (now_iso, timeliness, pts_delta, now_iso, body.assignment_id),
                )
                conn.execute(
                    """
                    UPDATE members
                    SET rank_points = ?,
                        on_time_streak = ?,
                        best_streak = ?
                    WHERE id = ?
                    """,
                    (new_points, new_streak, new_best, row["member_id"]),
                )
                new_rank = compute_rank(new_points)
                rank_event = {
                    "member_id": row["member_id"],
                    "points_delta": pts_delta,
                    "old_rank": old_rank,
                    "new_rank": new_rank,
                    "promoted": new_rank["full_name"] != old_rank["full_name"],
                    "streak": new_streak,
                }
            else:
                pts_to_revert = row["points_awarded"] or 0
                new_points = max(0, old_points - pts_to_revert)
                new_streak = (
                    max(0, row["on_time_streak"] - 1)
                    if row["timeliness"] == "on_time"
                    else row["on_time_streak"]
                )
                conn.execute(
                    """
                    UPDATE chore_assignments
                    SET status = 'assigned',
                        checked_in_at = NULL,
                        timeliness = NULL,
                        points_awarded = 0,
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (now_iso, body.assignment_id),
                )
                conn.execute(
                    """
                    UPDATE members
                    SET rank_points = ?,
                        on_time_streak = ?
                    WHERE id = ?
                    """,
                    (new_points, new_streak, row["member_id"]),
                )
                new_rank = compute_rank(new_points)
                rank_event = {
                    "member_id": row["member_id"],
                    "points_delta": -pts_to_revert,
                    "old_rank": old_rank,
                    "new_rank": new_rank,
                    "promoted": False,
                    "streak": new_streak,
                }

            conn.execute("COMMIT")
            week_str = row["week_start_date"]
        except HTTPException:
            conn.execute("ROLLBACK")
            raise
        except Exception:
            conn.execute("ROLLBACK")
            raise

        me_fresh = serialize_member(
            conn.execute("SELECT * FROM members WHERE id = ?", (me["id"],)).fetchone()
        )
        payload = serialize_week_payload(conn, date.fromisoformat(week_str), me_fresh)
        payload["rank_event"] = rank_event

    broadcaster.publish("checkin_toggled", week_str)
    return payload


@app.patch("/api/assignments/{assignment_id}/note")
def update_assignment_note(
    assignment_id: int,
    body: NoteUpdateRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    now_iso = now_local().isoformat(timespec="seconds")
    with get_conn() as conn:
        me = require_auth(conn, house_session)
        row = conn.execute(
            "SELECT week_start_date, member_id FROM chore_assignments WHERE id = ?",
            (assignment_id,),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Không tìm thấy lượt đăng ký.")
        if row["member_id"] != me["id"]:
            raise HTTPException(status_code=403, detail="Chỉ người đăng ký việc này mới sửa được ghi chú.")

        conn.execute(
            "UPDATE chore_assignments SET note = ?, updated_at = ? WHERE id = ?",
            (body.note.strip(), now_iso, assignment_id),
        )
        week_str = row["week_start_date"]
        payload = serialize_week_payload(conn, date.fromisoformat(week_str), me)

    broadcaster.publish("note_updated", week_str)
    return payload


@app.post("/api/weeks/copy-previous")
def copy_previous_week(
    body: WeekActionRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    target_week = parse_week_start(body.week_start_date)
    prev_week = target_week - timedelta(days=7)
    target_str = target_week.isoformat()
    prev_str = prev_week.isoformat()
    now_iso = now_local().isoformat(timespec="seconds")

    with get_conn() as conn:
        me = require_auth(conn, house_session)
        prev_rows = conn.execute(
            """
            SELECT a.day_of_week, a.chore_id, a.member_id, a.note, c.default_deadline_time
            FROM chore_assignments a
            JOIN chore_templates c ON c.id = a.chore_id
            WHERE a.week_start_date = ? AND c.is_active = 1
            """,
            (prev_str,),
        ).fetchall()

        if not prev_rows:
            raise HTTPException(
                status_code=404,
                detail="Tuần trước chưa có dữ liệu đăng ký để sao chép.",
            )

        conn.execute("BEGIN IMMEDIATE")
        try:
            for r in prev_rows:
                deadline_at = build_deadline_iso(
                    target_week, r["day_of_week"], r["default_deadline_time"]
                )
                conn.execute(
                    """
                    INSERT OR IGNORE INTO chore_assignments (
                        week_start_date, day_of_week, chore_id, member_id, covering_for_member_id,
                        status, deadline_at, checked_in_at, timeliness, points_awarded, note, updated_at
                    )
                    VALUES (?, ?, ?, ?, NULL, 'assigned', ?, NULL, NULL, 0, ?, ?)
                    """,
                    (
                        target_str,
                        r["day_of_week"],
                        r["chore_id"],
                        r["member_id"],
                        deadline_at,
                        r["note"],
                        now_iso,
                    ),
                )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise

        payload = serialize_week_payload(conn, target_week, me)

    broadcaster.publish("week_copied", target_str)
    return payload


@app.post("/api/weeks/auto-balance")
def auto_balance_week(
    body: WeekActionRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    week_start = parse_week_start(body.week_start_date)
    week_str = week_start.isoformat()
    now_iso = now_local().isoformat(timespec="seconds")

    with get_conn() as conn:
        me = require_auth(conn, house_session)
        members = conn.execute("SELECT id FROM members ORDER BY id ASC").fetchall()
        if not members:
            raise HTTPException(
                status_code=400,
                detail="Cần có ít nhất 1 thành viên trước khi chia lịch tự động.",
            )

        chores = conn.execute(
            "SELECT id, default_deadline_time FROM chore_templates WHERE is_active = 1 ORDER BY sort_order ASC, id ASC"
        ).fetchall()
        existing = conn.execute(
            "SELECT day_of_week, chore_id, member_id FROM chore_assignments WHERE week_start_date = ?",
            (week_str,),
        ).fetchall()

        taken_keys = {(r["day_of_week"], r["chore_id"]) for r in existing}
        counts = {m["id"]: 0 for m in members}
        for r in existing:
            if r["member_id"] in counts:
                counts[r["member_id"]] += 1

        conn.execute("BEGIN IMMEDIATE")
        try:
            for day_idx in range(7):
                for c in chores:
                    if (day_idx, c["id"]) in taken_keys:
                        continue
                    chosen_member_id = min(counts.keys(), key=lambda mid: (counts[mid], mid))
                    counts[chosen_member_id] += 1
                    deadline_at = build_deadline_iso(
                        week_start, day_idx, c["default_deadline_time"]
                    )
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO chore_assignments (
                            week_start_date, day_of_week, chore_id, member_id, covering_for_member_id,
                            status, deadline_at, checked_in_at, timeliness, points_awarded, note, updated_at
                        )
                        VALUES (?, ?, ?, ?, NULL, 'assigned', ?, NULL, NULL, 0, '', ?)
                        """,
                        (week_str, day_idx, c["id"], chosen_member_id, deadline_at, now_iso),
                    )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise

        payload = serialize_week_payload(conn, week_start, me)

    broadcaster.publish("week_balanced", week_str)
    return payload


@app.post("/api/chores")
def create_chore(
    body: ChoreCreateRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    deadline_hhmm = validate_hhmm(body.default_deadline_time)
    with get_conn() as conn:
        require_auth(conn, house_session)
        max_order = conn.execute(
            "SELECT COALESCE(MAX(sort_order), 0) AS m FROM chore_templates"
        ).fetchone()["m"]
        cur = conn.execute(
            """
            INSERT INTO chore_templates (title, group_name, icon, default_deadline_time, sort_order, area_details, is_active)
            VALUES (?, ?, ?, ?, ?, ?, 1)
            """,
            (
                body.title.strip(),
                body.group_name.strip(),
                body.icon.strip() or "sparkles",
                deadline_hhmm,
                max_order + 1,
                body.area_details.strip(),
            ),
        )
        chore = conn.execute(
            "SELECT * FROM chore_templates WHERE id = ?",
            (cur.lastrowid,),
        ).fetchone()

    broadcaster.publish("chore_created")
    return dict(chore)


@app.patch("/api/chores/{chore_id}")
def update_chore(
    chore_id: int,
    body: ChoreUpdateRequest,
    house_session: str | None = Cookie(default=None),
) -> dict[str, Any]:
    with get_conn() as conn:
        require_auth(conn, house_session)
        chore = conn.execute(
            "SELECT * FROM chore_templates WHERE id = ?",
            (chore_id,),
        ).fetchone()
        if not chore:
            raise HTTPException(status_code=404, detail="Không tìm thấy đầu việc.")

        new_title = body.title.strip() if body.title is not None else chore["title"]
        new_group = body.group_name.strip() if body.group_name is not None else chore["group_name"]
        new_deadline = (
            validate_hhmm(body.default_deadline_time)
            if body.default_deadline_time is not None
            else chore["default_deadline_time"]
        )
        new_details = (
            body.area_details.strip()
            if body.area_details is not None
            else chore["area_details"]
        )
        new_active = int(body.is_active) if body.is_active is not None else chore["is_active"]

        conn.execute("BEGIN IMMEDIATE")
        try:
            conn.execute(
                """
                UPDATE chore_templates
                SET title = ?, group_name = ?, default_deadline_time = ?, area_details = ?, is_active = ?
                WHERE id = ?
                """,
                (new_title, new_group, new_deadline, new_details, new_active, chore_id),
            )

            if new_deadline != chore["default_deadline_time"]:
                unchecked = conn.execute(
                    """
                    SELECT id, week_start_date, day_of_week
                    FROM chore_assignments
                    WHERE chore_id = ? AND status = 'assigned'
                    """,
                    (chore_id,),
                ).fetchall()
                for row in unchecked:
                    updated_deadline = build_deadline_iso(
                        date.fromisoformat(row["week_start_date"]),
                        row["day_of_week"],
                        new_deadline,
                    )
                    conn.execute(
                        "UPDATE chore_assignments SET deadline_at = ? WHERE id = ?",
                        (updated_deadline, row["id"]),
                    )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise

        updated = conn.execute(
            "SELECT * FROM chore_templates WHERE id = ?",
            (chore_id,),
        ).fetchone()

    broadcaster.publish("chore_updated")
    return dict(updated)


# ---------- Static Frontend ----------


@app.get("/")
def serve_index():
    return FileResponse(FRONTEND_DIR / "index.html")


if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")
