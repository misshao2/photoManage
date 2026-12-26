"""移动归档 / 删除 / 撤销：前置备份、完整清单确认、≤10 分批校验、回收站兜底。"""
from __future__ import annotations

import ctypes
import hashlib
import json
import os
import re
import shutil
import threading
import time
import uuid
from ctypes import wintypes
from datetime import datetime
from pathlib import Path

from . import config, db, moments

MAX_BATCH = 10
TOKEN_TTL = 15 * 60
_tokens: dict[str, dict] = {}
_token_lock = threading.Lock()

WARN_TEXT = "⚠️ 此操作非常危险，可能导致不可逆的数据丢失！请逐条核对下方完整文件路径清单后再确认。"


class _SHFILEOPSTRUCTW(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND),
        ("wFunc", wintypes.UINT),
        ("pFrom", wintypes.LPCWSTR),
        ("pTo", wintypes.LPCWSTR),
        ("fFlags", wintypes.WORD),
        ("fAnyOperationsAborted", wintypes.BOOL),
        ("hNameMappings", ctypes.c_void_p),
        ("lpszProgressTitle", wintypes.LPCWSTR),
    ]


def recycle_bin(paths: list[str]) -> None:
    """通过 Windows 回收站删除（可恢复），不使用永久删除。"""
    if not paths:
        return
    FO_DELETE = 3
    FOF_SILENT = 0x0004
    FOF_NOCONFIRMATION = 0x0010
    FOF_ALLOWUNDO = 0x0040
    FOF_NOERRORUI = 0x0400
    buf = ctypes.create_unicode_buffer("\0".join(str(Path(p).resolve()) for p in paths) + "\0\0")
    op = _SHFILEOPSTRUCTW(
        None, FO_DELETE, ctypes.cast(buf, ctypes.c_wchar_p), None,
        FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI,
        False, None, None,
    )
    res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if res != 0 or op.fAnyOperationsAborted:
        raise OSError(f"移入回收站失败（代码 {res}）")


def safe_name(value: str, limit: int = 80) -> str:
    s = re.sub(r'[\\/:*?"<>|\r\n\t]', "_", (value or "").strip())
    s = re.sub(r"\s+", " ", s).strip(" ._")
    return (s[:limit] or "未分类")


def _within(path: str, root: str) -> bool:
    p = str(Path(path).resolve()).lower()
    r = str(Path(root).resolve()).lower().rstrip("\\/")
    return p == r or p.startswith(r + "\\") or p.startswith(r + "/")


def _plan_token(op_type: str, items: list[dict]) -> str:
    payload = json.dumps({"type": op_type, "items": items}, sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]


def _issue_token(op_type: str, items: list[dict]) -> str:
    token = _plan_token(op_type, items)
    now = time.time()
    with _token_lock:
        for k, v in list(_tokens.items()):
            if now - v["created"] > TOKEN_TTL:
                _tokens.pop(k, None)
        _tokens[token] = {"type": op_type, "digest": token, "created": now}
    return token


def _consume_token(token: str, op_type: str, items: list[dict]) -> None:
    digest = _plan_token(op_type, items)
    with _token_lock:
        rec = _tokens.get(token)
        if not rec:
            raise ValueError("确认令牌无效或已过期，请重新预览")
        if rec["type"] != op_type or rec["digest"] != digest or time.time() - rec["created"] > TOKEN_TTL:
            raise ValueError("确认内容与预览清单不一致，请重新预览")
        _tokens.pop(token, None)


def _dest_for(photo: dict, cfg: dict, moment_map: dict[str, str], used: set[str]) -> str:
    archive_root = Path(cfg["archive_root"])
    tpl = config.ARCHIVE_TEMPLATES.get(cfg.get("archive_template"), "date_place")
    taken = (photo.get("taken_at") or "")
    ymd = taken[:10] if re.match(r"^20\d{2}-\d{2}-\d{2}", taken) else ""
    y = ymd[:4] or "未知日期"
    ym = ymd[:7] or "未知日期"
    place = safe_name(photo.get("place") or "地点未知")
    if "待配置" in place or place.startswith("坐标"):
        place = "地点未知"
    label = safe_name(photo.get("label") or "其他")
    moment_key = moment_map.get(photo["path"], "未知时刻")

    if tpl == "date_place":
        parts = [y, ym, place]
    elif tpl == "date_label":
        parts = [y, ym, label]
    elif tpl == "label_moment":
        parts = [label, safe_name(moment_key)]
    else:
        parts = ["归档", y, ym]
    base = archive_root.joinpath(*parts)
    name = safe_name(Path(photo["path"]).name, 150)
    dst = base / name
    candidate = dst
    idx = 1
    while str(candidate).lower() in used or candidate.exists():
        candidate = base / f"{Path(name).stem}_{idx}{Path(name).suffix}"
        idx += 1
    used.add(str(candidate).lower())
    return str(candidate)


def _select_photos(cfg: dict, paths: list[str] | None, scope: dict | None) -> list[dict]:
    rows = [db.apply_override(r) for r in db.all_photos(only_present=True)]
    if paths is not None:
        wanted = {str(Path(p).resolve()).lower() for p in paths}
        rows = [r for r in rows if r["path"].lower() in wanted]
    elif scope:
        if scope.get("folder"):
            folder = str(scope.get("folder") or "")
            root_key = str(Path(folder).resolve()).lower().rstrip("\\/")
            def _in_folder(path: str) -> bool:
                p = str(Path(path).resolve()).lower()
                return p == root_key or p.startswith(root_key + "\\") or p.startswith(root_key + "/")
            rows = [r for r in rows if _in_folder(r["path"])]
        if scope.get("label"):
            rows = [r for r in rows if r.get("label") == scope["label"]]
        if scope.get("moment"):
            from . import moments as moments_mod
            m = next((x for x in moments_mod.build_moments() if x["id"] == scope["moment"]), None)
            wanted = {p["path"].lower() for p in m["photos"]} if m else set()
            rows = [r for r in rows if r["path"].lower() in wanted]
    roots = list(cfg.get("scan_roots") or [])
    if cfg.get("archive_root"):
        roots.append(cfg["archive_root"])
    return [r for r in rows if roots and any(_within(r["path"], root) for root in roots)]


def archive_preview(cfg: dict, paths: list[str] | None = None, scope: dict | None = None) -> dict:
    if not cfg.get("archive_root"):
        raise ValueError("请先在设置中指定归档根目录")
    if not cfg.get("archive_template") in config.ARCHIVE_TEMPLATES:
        raise ValueError("归档目录模板无效")
    archive_root = Path(cfg["archive_root"])
    if any(_within(archive_root, root) for root in (cfg.get("scan_roots") or [])):
        raise ValueError("归档根目录不能位于照片扫描根目录内部，否则会导致重复归档")
    photos = [p for p in _select_photos(cfg, paths, scope)
              if not _within(p["path"], archive_root)]
    if not photos:
        raise ValueError("没有可归档的照片（已归档的照片不会重复移动）")
    moment_map = {p["path"]: m["title"] for m in moments.build_moments() for p in m["photos"]}
    used: set[str] = set()
    items = []
    for p in photos:
        src = Path(p["path"])
        if not src.exists():
            continue
        items.append({
            "src": str(src),
            "dst": _dest_for(p, cfg, moment_map, used),
            "name": p["name"],
            "size": p["size"],
            "sha256": p["sha256"],
            "label": p.get("label"),
            "taken_at": p.get("taken_at"),
            "place": p.get("place"),
        })
    token = _issue_token("archive", items)
    return {
        "token": token,
        "warning": WARN_TEXT,
        "archive_root": str(archive_root),
        "template": cfg["archive_template"],
        "total_files": len(items),
        "total_size": sum(i["size"] for i in items),
        "max_batch": MAX_BATCH,
        "items": items,
    }


def delete_preview(cfg: dict, paths: list[str]) -> dict:
    if not paths:
        raise ValueError("请先勾选要删除的照片")
    photos = _select_photos(cfg, [str(Path(p).resolve()) for p in paths], None)
    if not photos:
        raise ValueError("所选照片不在索引范围内")
    items = [{
        "src": p["path"],
        "name": p["name"],
        "size": p["size"],
        "sha256": p["sha256"],
        "label": p.get("label"),
        "taken_at": p.get("taken_at"),
    } for p in photos if Path(p["path"]).exists()]
    if not items:
        raise ValueError("所选文件均已不存在")
    token = _issue_token("delete", items)
    return {
        "token": token,
        "warning": WARN_TEXT + " 删除将先执行前置备份，再把文件移入 Windows 回收站（可恢复）。",
        "total_files": len(items),
        "total_size": sum(i["size"] for i in items),
        "max_batch": MAX_BATCH,
        "items": items,
    }


def _backup_items(items: list[dict], stamp: str) -> tuple[Path, list[dict]]:
    backup_dir = config.BACKUP_DIR / stamp
    backup_dir.mkdir(parents=True, exist_ok=True)
    records = []
    for idx, item in enumerate(items):
        src = Path(item["src"])
        dst = backup_dir / f"{idx:04d}_{src.name}"
        shutil.copy2(src, dst)
        h = hashlib.sha256()
        with open(dst, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        if h.hexdigest() != item["sha256"]:
            raise OSError(f"备份校验失败：{src}")
        records.append({"backup": str(dst), "sha256": item["sha256"]})
    return backup_dir, records


def _move_one(src: str, dst: str, sha256: str) -> str:
    sp, dp = Path(src), Path(dst)
    dp.parent.mkdir(parents=True, exist_ok=True)
    if sp.drive.lower() == dp.drive.lower():
        os.replace(sp, dp)
        return str(dp)
    shutil.copy2(sp, dp)
    h = hashlib.sha256()
    with open(dp, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    if h.hexdigest() != sha256:
        dp.unlink(missing_ok=True)
        raise OSError(f"跨盘复制校验失败：{src}")
    recycle_bin([str(sp)])
    return str(dp)


def execute_archive(token: str, preview_items: list[dict]) -> dict:
    _consume_token(token, "archive", preview_items)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    op_id = db.add_operation("archive", "backup", None, [])
    try:
        backup_dir, backups = _backup_items(preview_items, stamp)
    except Exception as exc:
        db.update_operation(op_id, "backup_failed")
        return {"ok": False, "error": f"前置备份失败，未执行任何移动：{exc}"}

    done = []
    error = None
    try:
        for start in range(0, len(preview_items), MAX_BATCH):
            batch = preview_items[start:start + MAX_BATCH]
            for item, bk in zip(batch, backups[start:start + MAX_BATCH]):
                item["backup"] = bk["backup"]
                actual_dst = _move_one(item["src"], item["dst"], item["sha256"])
                item["actual_dst"] = actual_dst
                db.rename_path(item["src"], actual_dst)
                done.append(item)
    except Exception as exc:
        error = str(exc)

    db.update_operation(op_id, "completed" if not error else "partial")
    conn = db.connect()
    conn.execute("UPDATE operations SET backup_dir=?, items_json=? WHERE id=?",
                 (str(backup_dir), json.dumps(done, ensure_ascii=False), op_id))
    conn.commit()
    return {"ok": not error, "operation_id": op_id, "moved": len(done),
            "total": len(preview_items), "backup_dir": str(backup_dir), "error": error}


def execute_delete(token: str, preview_items: list[dict]) -> dict:
    _consume_token(token, "delete", preview_items)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    op_id = db.add_operation("delete", "backup", None, [])
    try:
        backup_dir, backups = _backup_items(preview_items, stamp)
    except Exception as exc:
        db.update_operation(op_id, "backup_failed")
        return {"ok": False, "error": f"前置备份失败，未执行任何删除：{exc}"}

    done = []
    error = None
    try:
        for start in range(0, len(preview_items), MAX_BATCH):
            batch = preview_items[start:start + MAX_BATCH]
            for item, bk in zip(batch, backups[start:start + MAX_BATCH]):
                item["backup"] = bk["backup"]
                recycle_bin([item["src"]])
                if Path(item["src"]).exists():
                    raise OSError(f"移入回收站后源文件仍存在：{item['src']}")
                with db.transaction() as conn:
                    conn.execute("UPDATE photos SET missing=1 WHERE path=?", (item["src"],))
                done.append(item)
    except Exception as exc:
        error = str(exc)

    db.update_operation(op_id, "completed" if not error else "partial")
    conn = db.connect()
    conn.execute("UPDATE operations SET backup_dir=?, items_json=? WHERE id=?",
                 (str(backup_dir), json.dumps(done, ensure_ascii=False), op_id))
    conn.commit()
    return {"ok": not error, "operation_id": op_id, "deleted": len(done),
            "total": len(preview_items), "backup_dir": str(backup_dir), "error": error}


def undo_operation(op_id: int) -> dict:
    op = next((o for o in db.list_operations(limit=500) if o["id"] == op_id), None)
    if not op:
        raise ValueError("未找到该操作记录")
    if op["undone"]:
        raise ValueError("该操作已撤销")
    restored = 0
    error = None
    try:
        for item in reversed(op["items"]):
            dst = item.get("actual_dst") or item.get("dst")
            src = item["src"]
            backup = item.get("backup")
            if dst and Path(dst).exists():
                _move_one(dst, src, item["sha256"])
            elif backup and Path(backup).exists():
                Path(src).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(backup, src)
                h = hashlib.sha256()
                with open(src, "rb") as f:
                    for chunk in iter(lambda: f.read(1024 * 1024), b""):
                        h.update(chunk)
                if h.hexdigest() != item["sha256"]:
                    raise OSError(f"撤销备份校验失败：{src}")
            else:
                raise OSError(f"找不到可恢复的文件：{src}")
            if op["type"] == "archive":
                db.rename_path(dst or src, src)
            else:
                with db.transaction() as conn:
                    conn.execute("UPDATE photos SET missing=0 WHERE path=?", (src,))
            restored += 1
    except Exception as exc:
        error = str(exc)
    if not error:
        db.mark_undone(op_id)
    return {"ok": not error, "restored": restored, "total": len(op["items"]), "error": error}
