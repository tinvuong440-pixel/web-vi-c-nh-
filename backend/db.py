from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Iterator

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("HOUSE_DATA_DIR", BASE_DIR / "data"))
DB_PATH = DATA_DIR / "house_schedule.db"
SQLITE_JOURNAL_MODE = os.environ.get("HOUSE_SQLITE_JOURNAL_MODE", "WAL").upper()

APPLE_AVATAR_COLORS = [
    "#007AFF",  # Blue
    "#34C759",  # Green
    "#FF9500",  # Orange
    "#AF52DE",  # Purple
    "#FF2D55",  # Pink
    "#5856D6",  # Indigo
    "#00C7BE",  # Teal
    "#FF3B30",  # Red
]

DEFAULT_CHORES = [
    ("Nấu bữa sáng", "Nấu ăn", "sunrise", "08:30", 1, ""),
    ("Nấu bữa tối", "Nấu ăn", "moon.stars", "19:00", 2, ""),
    ("Dọn dẹp tầng 1", "Tầng 1", "sparkles", "21:30", 3, "Bao gồm: ban công, sàn, cầu thang"),
    ("Đổ rác tầng 1", "Tầng 1", "trash", "21:30", 4, ""),
    ("Dọn nhà vệ sinh tầng 1", "Nhà vệ sinh tầng 1", "droplet", "21:30", 5, ""),
    ("Dọn dẹp tầng trệt", "Tầng trệt", "sparkles", "21:30", 6, "Bao gồm: hiên, sàn"),
    ("Đổ rác tầng trệt", "Tầng trệt", "trash", "21:30", 7, ""),
    ("Dọn nhà vệ sinh tầng trệt", "Nhà vệ sinh tầng trệt", "droplet", "21:30", 8, ""),
    ("Dọn dẹp phòng bếp", "Phòng bếp", "fork.knife", "22:00", 9, ""),
]


def hash_password(password: str) -> str:
    """Hash password with PBKDF2-HMAC-SHA256 and a random 16-byte salt."""
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return f"{salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify password against stored PBKDF2 hash."""
    if not stored_hash or "$" not in stored_hash:
        return False
    salt, hex_dk = stored_hash.split("$", 1)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120_000)
    return hmac.compare_digest(dk.hex(), hex_dk)


def now_local() -> datetime:
    """Return current local timezone-aware datetime without microseconds."""
    return datetime.now().astimezone().replace(microsecond=0)


def get_monday(target_date: date) -> date:
    """Return Monday of the ISO week containing target_date."""
    return target_date - timedelta(days=target_date.weekday())


def parse_week_start(week_str: str | None) -> date:
    """Parse YYYY-MM-DD string and normalize to Monday of its week."""
    if not week_str:
        return get_monday(now_local().date())
    parsed = date.fromisoformat(week_str)
    return get_monday(parsed)


def build_deadline_iso(week_start: date, day_of_week: int, hhmm: str) -> str:
    """Build timezone-aware ISO deadline timestamp for a slot."""
    slot_date = week_start + timedelta(days=day_of_week)
    hour_str, minute_str = hhmm.split(":", 1)
    deadline_time = time(hour=int(hour_str), minute=int(minute_str), second=0)
    tz = now_local().tzinfo
    return datetime.combine(slot_date, deadline_time, tzinfo=tz).isoformat(timespec="seconds")


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    """Yield a SQLite connection configured with WAL mode and row dict access."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=15.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    journal_mode = SQLITE_JOURNAL_MODE if SQLITE_JOURNAL_MODE in {"WAL", "DELETE", "TRUNCATE"} else "WAL"
    conn.execute(f"PRAGMA journal_mode={journal_mode};")
    conn.execute("PRAGMA foreign_keys=ON;")
    try:
        yield conn
    finally:
        conn.close()


def _existing_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return {row["name"] for row in rows}


def init_db() -> None:
    """Restore from GCS if configured, create tables, migrate columns, and seed defaults."""
    if not DB_PATH.exists():
        from backend.gcs_sync import restore_db_from_gcs

        restore_db_from_gcs(DB_PATH)

    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS members (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL COLLATE NOCASE UNIQUE,
                username TEXT COLLATE NOCASE UNIQUE,
                password_hash TEXT NOT NULL DEFAULT '',
                theme_preference TEXT NOT NULL DEFAULT 'auto',
                avatar_color TEXT NOT NULL,
                rank_points INTEGER NOT NULL DEFAULT 0,
                on_time_streak INTEGER NOT NULL DEFAULT 0,
                best_streak INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS chore_templates (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                group_name TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT 'checkmark.circle',
                default_deadline_time TEXT NOT NULL DEFAULT '21:30',
                sort_order INTEGER NOT NULL DEFAULT 100,
                area_details TEXT NOT NULL DEFAULT '',
                is_active INTEGER NOT NULL DEFAULT 1
            );

            CREATE TABLE IF NOT EXISTS chore_assignments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                week_start_date TEXT NOT NULL,
                day_of_week INTEGER NOT NULL CHECK(day_of_week BETWEEN 0 AND 6),
                chore_id INTEGER NOT NULL REFERENCES chore_templates(id) ON DELETE CASCADE,
                member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                covering_for_member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
                status TEXT NOT NULL DEFAULT 'assigned' CHECK(status IN ('assigned', 'completed')),
                deadline_at TEXT NOT NULL,
                checked_in_at TEXT,
                timeliness TEXT CHECK(timeliness IN ('on_time', 'late') OR timeliness IS NULL),
                points_awarded INTEGER NOT NULL DEFAULT 0,
                note TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL,
                UNIQUE(week_start_date, day_of_week, chore_id)
            );

            CREATE INDEX IF NOT EXISTS idx_assignments_week
                ON chore_assignments(week_start_date, day_of_week);

            CREATE TABLE IF NOT EXISTS schedule_change_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                request_type TEXT NOT NULL CHECK(request_type IN ('takeover', 'reassign', 'swap')),
                assignment_id INTEGER NOT NULL REFERENCES chore_assignments(id) ON DELETE CASCADE,
                target_assignment_id INTEGER REFERENCES chore_assignments(id) ON DELETE CASCADE,
                requester_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                approver_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                new_member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                message TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected', 'cancelled')),
                created_at TEXT NOT NULL,
                responded_at TEXT
            );

            CREATE INDEX IF NOT EXISTS idx_change_requests_approver
                ON schedule_change_requests(approver_id, status);

            CREATE TABLE IF NOT EXISTS cooking_debts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                debtor_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                creditor_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
                source_assignment_id INTEGER REFERENCES chore_assignments(id) ON DELETE SET NULL,
                source_label TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'owed' CHECK(status IN ('owed', 'settled')),
                settled_by_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
                settled_at TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            """
        )

        # Safe migrations for pre-existing databases
        member_cols = _existing_columns(conn, "members")
        member_migrations = [
            ("username", "TEXT"),
            ("password_hash", "TEXT NOT NULL DEFAULT ''"),
            ("theme_preference", "TEXT NOT NULL DEFAULT 'auto'"),
            ("rank_points", "INTEGER NOT NULL DEFAULT 0"),
            ("on_time_streak", "INTEGER NOT NULL DEFAULT 0"),
            ("best_streak", "INTEGER NOT NULL DEFAULT 0"),
        ]
        for col_name, col_def in member_migrations:
            if col_name not in member_cols:
                conn.execute(f"ALTER TABLE members ADD COLUMN {col_name} {col_def}")

        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_members_username ON members(username COLLATE NOCASE) WHERE username IS NOT NULL"
        )

        chore_cols = _existing_columns(conn, "chore_templates")
        if "area_details" not in chore_cols:
            conn.execute(
                "ALTER TABLE chore_templates ADD COLUMN area_details TEXT NOT NULL DEFAULT ''"
            )

        assign_cols = _existing_columns(conn, "chore_assignments")
        if "points_awarded" not in assign_cols:
            conn.execute(
                "ALTER TABLE chore_assignments ADD COLUMN points_awarded INTEGER NOT NULL DEFAULT 0"
            )
        if "covering_for_member_id" not in assign_cols:
            conn.execute(
                "ALTER TABLE chore_assignments ADD COLUMN covering_for_member_id INTEGER REFERENCES members(id) ON DELETE SET NULL"
            )

        chore_count = conn.execute("SELECT COUNT(*) AS c FROM chore_templates").fetchone()["c"]
        if chore_count == 0:
            conn.executemany(
                """
                INSERT INTO chore_templates (title, group_name, icon, default_deadline_time, sort_order, area_details, is_active)
                VALUES (?, ?, ?, ?, ?, ?, 1)
                """,
                DEFAULT_CHORES,
            )
        else:
            # Ensure new bathroom areas and area_details exist in upgraded databases
            for title, group_name, icon, deadline, sort_order, details in DEFAULT_CHORES:
                row = conn.execute(
                    "SELECT id, area_details FROM chore_templates WHERE title = ?",
                    (title,),
                ).fetchone()
                if not row:
                    conn.execute(
                        """
                        INSERT INTO chore_templates (title, group_name, icon, default_deadline_time, sort_order, area_details, is_active)
                        VALUES (?, ?, ?, ?, ?, ?, 1)
                        """,
                        (title, group_name, icon, deadline, sort_order, details),
                    )
                elif details and not row["area_details"]:
                    conn.execute(
                        "UPDATE chore_templates SET area_details = ? WHERE id = ?",
                        (details, row["id"]),
                    )

        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ('house_name', 'Nhà Chung')"
        )
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ('house_pin', '')"
        )
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ('strict_checkin', '1')"
        )
