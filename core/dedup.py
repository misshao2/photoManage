"""重复组检测：文件哈希判完全重复 + dHash 判近似重复（只标记，不删文件）。"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from . import db
from .metadata import hamming


def recompute_groups(threshold: int = 5) -> dict:
    rows = db.all_photos(only_present=True)
    # 1. 完全重复
    by_sha = defaultdict(list)
    for r in rows:
        by_sha[r["sha256"]].append(r)

    parent = {r["id"]: r["id"] for r in rows}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for group in by_sha.values():
        for r in group[1:]:
            union(group[0]["id"], r["id"])

    # 2. 近似重复：按拍摄日期分桶，避免 O(n²) 全量比对
    by_date = defaultdict(list)
    for r in rows:
        d = (r["taken_at"] or "")[:10]
        if d:
            by_date[d].append(r)
    dates = sorted(by_date)
    for i, d in enumerate(dates):
        bucket = list(by_date[d])
        if i + 1 < len(dates):
            nxt = date.fromisoformat(dates[i + 1])
            if (nxt - date.fromisoformat(d)).days <= 1:
                bucket.extend(by_date[dates[i + 1]])
        for a_i, a in enumerate(bucket):
            for b in bucket[a_i + 1:]:
                if a["sha256"] == b["sha256"]:
                    continue
                if a["dhash"] and b["dhash"] and hamming(a["dhash"], b["dhash"]) <= threshold:
                    union(a["id"], b["id"])

    clusters = defaultdict(list)
    for r in rows:
        clusters[find(r["id"])].append(r)

    exact_shas = {sha for sha, group in by_sha.items() if len(group) > 1}
    exact_count = 0
    near_count = 0
    updates = []
    for members in clusters.values():
        if len(members) < 2:
            updates.append((None, None, members[0]["id"]))
            continue
        shas = {m["sha256"] for m in members}
        has_exact = any(m["sha256"] in exact_shas for m in members)
        is_exact = len(shas) == 1
        gid = ("E" if is_exact or has_exact else "N") + f"-{exact_count + near_count + 1:04d}"
        if is_exact or has_exact:
            exact_count += 1
        else:
            near_count += 1
        # 原片取出现次数最多的哈希（完全重复组优先），同类取体积最大者
        sha_freq = {}
        for m in members:
            sha_freq[m["sha256"]] = sha_freq.get(m["sha256"], 0) + 1
        ordered = sorted(members, key=lambda m: (-sha_freq[m["sha256"]], -m["size"], m["path"]))
        primary_sha = ordered[0]["sha256"]
        for m in ordered:
            role = "original" if m["sha256"] == primary_sha and m["path"] == ordered[0]["path"] else "duplicate"
            updates.append((gid, role, m["id"]))

    with db.transaction() as conn:
        conn.executemany("UPDATE photos SET dup_group=?, dup_role=? WHERE id=?", updates)
    return {"exact_groups": exact_count, "near_groups": near_count, "duplicate_files": near_count + exact_count}
