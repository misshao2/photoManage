"""SQLite 索引库：自动分类结果与人工覆盖值分离存储。"""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from . import config

_local = threading.local()

SCHEMA = """
CREATE TABLE IF NOT EXISTS photos (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    path          TEXT UNIQUE NOT NULL,
    name          TEXT NOT NULL,
    size          INTEGER NOT NULL,
    mtime         REAL NOT NULL,
    sha256        TEXT NOT NULL,
    dhash         TEXT NOT NULL,
    width         INTEGER,
    height        INTEGER,
    format        TEXT,
    taken_at      TEXT,
    time_source   TEXT,
    lat           REAL,
    lon           REAL,
    place         TEXT,
    place_source  TEXT,
    label         TEXT,
    label_conf    REAL,
    label_detail  TEXT,
    dup_group     TEXT,
    dup_role      TEXT,
    missing       INTEGER DEFAULT 0,
    updated_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_photos_sha ON photos(sha256);
CREATE INDEX IF NOT EXISTS idx_photos_taken ON photos(taken_at);
CREATE INDEX IF NOT EXISTS idx_photos_label ON photos(label);
CREATE INDEX IF NOT EXISTS idx_photos_dup ON photos(dup_group);

CREATE TABLE IF NOT EXISTS overrides (
    path      TEXT PRIMARY KEY,
    label     TEXT,
    taken_at  TEXT,
    place     TEXT,
    updated_at TEXT
);

CREATE TABLE IF NOT EXISTS geo_cache (
    grid       TEXT PRIMARY KEY,
    place      TEXT,
    provider   TEXT,
    fetched_at TEXT
);

CREATE TABLE IF NOT EXISTS operations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    type       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status     TEXT NOT NULL,
    backup_dir TEXT,
    items_json TEXT NOT NULL,
    undone     INTEGER DEFAULT 0
);
"""


def connect() -> sqlite3.Connection:
    conn = getattr(_local, "conn", None)
    if conn is None:
        config.ensure_dirs()
        conn = sqlite3.connect(str(config.DB_PATH), timeout=30, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        _local.conn = conn
    return conn


@contextmanager
def transaction():
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def init_db() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    conn.commit()


def now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def upsert_photo(record: dict) -> None:
    cols = [
        "path", "name", "size", "mtime", "sha256", "dhash", "width", "height",
        "format", "taken_at", "time_source", "lat", "lon", "place", "place_source",
        "label", "label_conf", "label_detail", "missing", "updated_at",
    ]
    placeholders = ",".join(["?"] * len(cols))
    updates = ",".join(f"{c}=excluded.{c}" for c in cols if c != "path")
    with transaction() as conn:
        conn.execute(
            f"INSERT INTO photos ({','.join(cols)}) VALUES ({placeholders}) "
            f"ON CONFLICT(path) DO UPDATE SET {updates}",
            [record.get(c) for c in cols],
        )


def get_photo(path: str):
    return connect().execute("SELECT * FROM photos WHERE path=?", (path,)).fetchone()


def all_photos(only_present: bool = True):
    from . import config
    min_bytes = max(0, int(config.load().get("min_file_kb", 200) or 0)) * 1024
    clauses = []
    params = []
    if only_present:
        clauses.append("missing=0")
    if min_bytes:
        clauses.append("size > ?")
        params.append(min_bytes)
    sql = "SELECT * FROM photos"
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY taken_at DESC, path ASC"
    return connect().execute(sql, params).fetchall()


def apply_override(row: dict | sqlite3.Row) -> dict:
    """返回合并人工覆盖值后的照片字典。"""
    d = dict(row)
    ov = connect().execute("SELECT * FROM overrides WHERE path=?", (d["path"],)).fetchone()
    if ov:
        if ov["label"] is not None:
            d["label"] = ov["label"]
            d["label_conf"] = 1.0
            d["label_detail"] = "人工校正"
        if ov["taken_at"] is not None:
            d["taken_at"] = ov["taken_at"]
            d["time_source"] = "人工校正"
        if ov["place"] is not None:
            d["place"] = ov["place"]
            d["place_source"] = "人工校正"
    d["has_override"] = bool(ov)
    d["id"] = d.get("id")
    return d


def set_override(path: str, label: str | None = None, taken_at: str | None = None, place: str | None = None) -> None:
    with transaction() as conn:
        row = conn.execute("SELECT * FROM overrides WHERE path=?", (path,)).fetchone()
        cur = dict(row) if row else {"path": path, "label": None, "taken_at": None, "place": None}
        if label is not None:
            cur["label"] = label if label != "" else None
        if taken_at is not None:
            cur["taken_at"] = taken_at if taken_at != "" else None
        if place is not None:
            cur["place"] = place if place != "" else None
        cur["updated_at"] = now()
        conn.execute(
            "INSERT INTO overrides (path,label,taken_at,place,updated_at) VALUES (?,?,?,?,?) "
            "ON CONFLICT(path) DO UPDATE SET label=excluded.label,taken_at=excluded.taken_at,"
            "place=excluded.place,updated_at=excluded.updated_at",
            (cur["path"], cur["label"], cur["taken_at"], cur["place"], cur["updated_at"]),
        )


def rename_path(old_path: str, new_path: str) -> None:
    with transaction() as conn:
        conn.execute("UPDATE photos SET path=?, name=?, updated_at=? WHERE path=?",
                     (new_path, Path(new_path).name, now(), old_path))
        conn.execute("UPDATE overrides SET path=? WHERE path=?", (new_path, old_path))
        conn.execute("UPDATE photos SET missing=0 WHERE path=?", (new_path,))


def geo_lookup(grid: str):
    return connect().execute("SELECT place, provider FROM geo_cache WHERE grid=?", (grid,)).fetchone()


def geo_save(grid: str, place: str, provider: str) -> None:
    with transaction() as conn:
        conn.execute(
            "INSERT INTO geo_cache (grid,place,provider,fetched_at) VALUES (?,?,?,?) "
            "ON CONFLICT(grid) DO UPDATE SET place=excluded.place,provider=excluded.provider,"
            "fetched_at=excluded.fetched_at",
            (grid, place, provider, now()),
        )


def add_operation(op_type: str, status: str, backup_dir: str | None, items: list) -> int:
    import json
    with transaction() as conn:
        cur = conn.execute(
            "INSERT INTO operations (type,created_at,status,backup_dir,items_json) VALUES (?,?,?,?,?)",
            (op_type, now(), status, backup_dir, json.dumps(items, ensure_ascii=False)),
        )
        return int(cur.lastrowid)


def update_operation(op_id: int, status: str) -> None:
    with transaction() as conn:
        conn.execute("UPDATE operations SET status=? WHERE id=?", (status, op_id))


def mark_undone(op_id: int) -> None:
    with transaction() as conn:
        conn.execute("UPDATE operations SET undone=1, status='undone' WHERE id=?", (op_id,))


def list_operations(limit: int = 30):
    import json
    rows = connect().execute("SELECT * FROM operations ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["items"] = json.loads(d.pop("items_json"))
        out.append(d)
    return out
