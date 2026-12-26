"""「时刻」聚合：按拍摄日期 + 地点分组，相邻日期同地点合并为一次连续行程。"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from . import db

LABELS = ("截图", "人像", "风景", "其他")


def place_key_of(p: dict) -> str:
    place = (p.get("place") or "").strip()
    if place:
        return place
    if p.get("lat") is not None and p.get("lon") is not None:
        return f"坐标 {p['lat']:.2f}, {p['lon']:.2f}"
    return "地点未知"


def build_moments(photos: list[dict] | None = None) -> list[dict]:
    if photos is None:
        photos = [db.apply_override(r) for r in db.all_photos(only_present=True)]
    by_key = defaultdict(list)
    for p in photos:
        d = (p.get("taken_at") or "")[:10]
        if not d:
            d = "日期未知"
        by_key[(place_key_of(p), d)].append(p)

    # 将同一地点相邻日期（差 <= 1 天）的分组串联
    by_place = defaultdict(list)
    for place, d in by_key:
        if d != "日期未知":
            by_place[place].append(d)

    parent = {(place, d): (place, d) for place, d in by_key}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            # 以较早日期为根
            parent[rb] = ra if ra[1] <= rb[1] else rb

    for place, days in by_place.items():
        days.sort()
        for a, b in zip(days, days[1:]):
            if (date.fromisoformat(b) - date.fromisoformat(a)).days <= 1:
                union((place, a), (place, b))

    groups = defaultdict(list)
    for key, items in by_key.items():
        groups[find(key)].extend(items)

    moments = []
    for members in groups.values():
        members.sort(key=lambda p: (p.get("taken_at") or "", p["path"]), reverse=True)
        dates = sorted({(p.get("taken_at") or "")[:10] for p in members if p.get("taken_at")})
        place = place_key_of(members[0])
        if not dates:
            title = f"日期未知 · {place}"
            date_label = "日期未知"
        elif len(dates) == 1:
            title = f"{dates[0]} · {place}"
            date_label = dates[0]
        else:
            title = f"{dates[0]} — {dates[-1]} · {place}"
            date_label = f"{dates[0]} — {dates[-1]}"
        counts = {lab: sum(1 for p in members if p.get("label") == lab) for lab in LABELS}
        cover = next((p for p in members if p.get("label") == "风景"), None) or members[0]
        moments.append({
            "id": f"{date_label}|{place}",
            "title": title,
            "date_label": date_label,
            "place": place,
            "count": len(members),
            "counts": counts,
            "cover": cover["path"],
            "date_start": dates[0] if dates else "",
            "date_end": dates[-1] if dates else "",
            "photos": members,
        })
    moments.sort(key=lambda m: (m["date_start"] or "0000", m["title"]), reverse=True)
    return moments
