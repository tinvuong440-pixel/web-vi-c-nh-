from __future__ import annotations

from typing import Any

ROMAN_DIVISIONS = ("V", "IV", "III", "II", "I")

RANK_TIERS = [
    {
        "key": "bronze",
        "name": "Đồng",
        "min": 0,
        "max": 99,
        "step": 20,
        "chores_hint": "~1 việc/bậc",
        "color": "#B87333",
        "bg": "rgba(184, 115, 51, 0.15)",
    },
    {
        "key": "silver",
        "name": "Bạc",
        "min": 100,
        "max": 299,
        "step": 40,
        "chores_hint": "~2 việc/bậc",
        "color": "#8E9AAF",
        "bg": "rgba(142, 154, 175, 0.18)",
    },
    {
        "key": "gold",
        "name": "Vàng",
        "min": 300,
        "max": 599,
        "step": 60,
        "chores_hint": "~3 việc/bậc",
        "color": "#D99B00",
        "bg": "rgba(245, 166, 35, 0.16)",
    },
    {
        "key": "platinum",
        "name": "Bạch Kim",
        "min": 600,
        "max": 999,
        "step": 80,
        "chores_hint": "~4 việc/bậc",
        "color": "#0EA5E9",
        "bg": "rgba(14, 165, 233, 0.15)",
    },
    {
        "key": "diamond",
        "name": "Kim Cương",
        "min": 1000,
        "max": 1499,
        "step": 100,
        "chores_hint": "~5 việc/bậc",
        "color": "#8B5CF6",
        "bg": "rgba(139, 92, 246, 0.15)",
    },
    {
        "key": "crown",
        "name": "Cao Thủ",
        "min": 1500,
        "max": 2199,
        "step": 140,
        "chores_hint": "~7 việc/bậc",
        "color": "#EC4899",
        "bg": "rgba(236, 72, 153, 0.15)",
    },
]

ACE_MIN = 2200
ACE_STEP = 250
CONQUEROR_MIN = 3200


def get_rank_tiers_meta() -> list[dict[str, Any]]:
    """Return full tier definitions for frontend display."""
    items = [
        {
            "key": t["key"],
            "name": f"{t['name']} V–I",
            "range": f"{t['min']} – {t['max']}đ",
            "step_hint": f"+{t['step']}đ/bậc ({t['chores_hint']})",
            "color": t["color"],
        }
        for t in RANK_TIERS
    ]
    items.append(
        {
            "key": "ace",
            "name": "Át Chủ Bài ★",
            "range": f"{ACE_MIN} – {CONQUEROR_MIN - 1}đ",
            "step_hint": f"+{ACE_STEP}đ/sao (~12 việc/★)",
            "color": "#F43F5E",
        }
    )
    items.append(
        {
            "key": "conqueror",
            "name": "Chí Tôn",
            "range": f"{CONQUEROR_MIN}+đ",
            "step_hint": "Hạng tối thượng",
            "color": "#E11D48",
        }
    )
    return items


def compute_rank(points: int) -> dict[str, Any]:
    """Compute progressive PUBG Mobile-style tier, division, and progress to next rank."""
    pts = max(0, int(points))

    if pts >= CONQUEROR_MIN:
        return {
            "tier_key": "conqueror",
            "tier_name": "Chí Tôn",
            "division": "",
            "full_name": "Chí Tôn",
            "points": pts,
            "tier_color": "#E11D48",
            "tier_bg": "rgba(225, 29, 72, 0.16)",
            "current_floor": CONQUEROR_MIN,
            "next_threshold": None,
            "next_rank_name": "Đỉnh Cao",
            "progress_pct": 100,
            "points_to_next": 0,
            "step_points": 0,
        }

    if pts >= ACE_MIN:
        stars = (pts - ACE_MIN) // ACE_STEP + 1
        star_text = "★" * min(stars, 4)
        floor = ACE_MIN + ((pts - ACE_MIN) // ACE_STEP) * ACE_STEP
        next_thr = min(CONQUEROR_MIN, floor + ACE_STEP)
        next_name = "Chí Tôn" if next_thr >= CONQUEROR_MIN else f"Át Chủ Bài {'★' * min(stars + 1, 4)}"
        span = max(1, next_thr - floor)
        pct = min(100, round(((pts - floor) / span) * 100))
        return {
            "tier_key": "ace",
            "tier_name": "Át Chủ Bài",
            "division": star_text,
            "full_name": f"Át Chủ Bài {star_text}",
            "points": pts,
            "tier_color": "#F43F5E",
            "tier_bg": "rgba(244, 63, 94, 0.15)",
            "current_floor": floor,
            "next_threshold": next_thr,
            "next_rank_name": next_name,
            "progress_pct": pct,
            "points_to_next": max(0, next_thr - pts),
            "step_points": span,
        }

    tier_idx = 0
    for idx, t in enumerate(RANK_TIERS):
        if pts >= t["min"]:
            tier_idx = idx
    tier = RANK_TIERS[tier_idx]
    offset = pts - tier["min"]
    div_idx = min(4, offset // tier["step"])
    division = ROMAN_DIVISIONS[div_idx]
    floor = tier["min"] + div_idx * tier["step"]
    next_thr = floor + tier["step"]

    if div_idx < 4:
        next_name = f"{tier['name']} {ROMAN_DIVISIONS[div_idx + 1]}"
    elif tier_idx + 1 < len(RANK_TIERS):
        next_name = f"{RANK_TIERS[tier_idx + 1]['name']} V"
    else:
        next_name = "Át Chủ Bài ★"

    pct = min(100, round(((pts - floor) / tier["step"]) * 100))
    return {
        "tier_key": tier["key"],
        "tier_name": tier["name"],
        "division": division,
        "full_name": f"{tier['name']} {division}",
        "points": pts,
        "tier_color": tier["color"],
        "tier_bg": tier["bg"],
        "current_floor": floor,
        "next_threshold": next_thr,
        "next_rank_name": next_name,
        "progress_pct": pct,
        "points_to_next": max(0, next_thr - pts),
        "step_points": tier["step"],
    }


def calculate_checkin_points(timeliness: str, current_streak: int) -> tuple[int, int]:
    """Return (points_awarded, new_streak) based on check-in timeliness."""
    if timeliness == "on_time":
        bonus = min(max(0, current_streak) * 5, 15)
        return 20 + bonus, max(0, current_streak) + 1
    return 8, 0
