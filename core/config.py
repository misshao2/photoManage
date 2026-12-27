"""运行时配置管理：所有可变参数集中在 .data/config.json。"""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / ".data"
THUMBS_DIR = DATA_DIR / "thumbs"
BACKUP_DIR = DATA_DIR / "backup"
CONFIG_PATH = DATA_DIR / "config.json"
DB_PATH = DATA_DIR / "index.sqlite"

ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".heic", ".heif"}
SKIP_DIR_NAMES = {
    ".data", ".git", ".svn", "node_modules", "__pycache__",
    "$RECYCLE.BIN", "System Volume Information", "Thumbs.db",
}

ARCHIVE_TEMPLATES = {
    "YYYY/YYYY-MM/地点": "date_place",
    "YYYY/YYYY-MM/分类": "date_label",
    "分类/时刻": "label_moment",
    "归档/YYYY/YYYY-MM": "flat_date",
}

DEFAULTS = {
    "scan_roots": [],
    "archive_root": "",
    "archive_template": "YYYY/YYYY-MM/地点",
    "thumb_grid": 480,
    "thumb_slide": 1600,
    "slideshow_seconds": 4,
    "dhash_threshold": 5,
    "geo_provider": "amap",
    "geo_api_key": "",
    "host": "0.0.0.0",
    "port": 8765,
    "viewer_theme": "dark",
    "min_file_kb": 200,
    "show_undo_dialog": False,
    "auto_clean_invalid": True,
}

_lock = threading.Lock()


def ensure_dirs() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    THUMBS_DIR.mkdir(parents=True, exist_ok=True)
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)


def load() -> dict:
    ensure_dirs()
    with _lock:
        cfg = dict(DEFAULTS)
        if CONFIG_PATH.exists():
            try:
                raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
                for k, v in raw.items():
                    if k in DEFAULTS:
                        cfg[k] = v
            except (OSError, ValueError):
                pass
        return cfg


def save(updates: dict) -> dict:
    ensure_dirs()
    allowed = set(DEFAULTS)
    with _lock:
        cfg = dict(DEFAULTS)
        if CONFIG_PATH.exists():
            try:
                cfg.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
            except (OSError, ValueError):
                pass
        for k, v in updates.items():
            if k in allowed:
                cfg[k] = v
        # 规范化路径列表
        cfg["scan_roots"] = [str(Path(p).expanduser().resolve()) for p in (cfg.get("scan_roots") or []) if str(p).strip()]
        if cfg.get("archive_root"):
            cfg["archive_root"] = str(Path(cfg["archive_root"]).expanduser().resolve())
        CONFIG_PATH.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        return cfg


def thumb_path(sha256: str, kind: str) -> Path:
    return THUMBS_DIR / sha256[:2] / f"{sha256}_{kind}.jpg"
