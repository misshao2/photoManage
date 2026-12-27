"""增量扫描管线：元数据 → 缩略图 → 分类 → 地名 → 索引 → 重复组。"""
from __future__ import annotations

import threading
import traceback
from pathlib import Path

from PIL import Image, ImageOps

from . import classifier, config, db, dedup, geo, metadata

STATE = {
    "running": False,
    "phase": "idle",
    "total": 0,
    "processed": 0,
    "added": 0,
    "updated": 0,
    "skipped": 0,
    "cleaned": 0,
    "cleanup_backup": None,
    "errors": [],
    "started_at": None,
    "finished_at": None,
}
_lock = threading.RLock()


def status() -> dict:
    with _lock:
        return dict(STATE, errors=list(STATE["errors"]))


def _set(**kw) -> None:
    with _lock:
        STATE.update(kw)


def _iter_files(roots: list[str]):
    for root in roots:
        p = Path(root)
        if not p.exists():
            continue
        if p.is_file():
            yield p
            continue
        for dirpath, dirnames, filenames in __import__("os").walk(p):
            dirnames[:] = [d for d in dirnames if d not in config.SKIP_DIR_NAMES and not d.startswith(".")]
            for fn in filenames:
                fp = Path(dirpath) / fn
                if fp.suffix.lower() in config.ALLOWED_EXTENSIONS:
                    yield fp


def _make_thumbs(img: Image.Image, sha: str, cfg: dict) -> None:
    for kind, size in (("g", int(cfg.get("thumb_grid", 480))), ("s", int(cfg.get("thumb_slide", 1600)))):
        out = config.thumb_path(sha, kind)
        if out.exists():
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        copy = img.copy()
        copy.thumbnail((size, size), Image.Resampling.LANCZOS)
        if copy.mode not in ("RGB", "L"):
            copy = copy.convert("RGB")
        tmp = out.with_suffix(".tmp")
        copy.save(tmp, format="JPEG", quality=86 if kind == "g" else 90, optimize=True)
        tmp.replace(out)
        copy.close()


def _scan_worker(cfg: dict, full: bool = False) -> None:
    import datetime
    roots = cfg.get("scan_roots") or []
    _set(running=True, phase="discover", total=0, processed=0, added=0, updated=0,
         skipped=0, cleaned=0, cleanup_backup=None, errors=[],
         started_at=datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
         finished_at=None)
    try:
        db.init_db()
        files = list(_iter_files(roots))
        _set(total=len(files), phase="indexing")
        seen_paths = set()
        for fp in files:
            path_str = str(fp.resolve())
            seen_paths.add(path_str)
            try:
                st = fp.stat()
                min_bytes = max(0, int(cfg.get("min_file_kb", 200) or 0)) * 1024
                if min_bytes and st.st_size <= min_bytes:
                    _set(processed=STATE["processed"] + 1, skipped=STATE["skipped"] + 1)
                    continue
                row = db.get_photo(path_str)
                thumbs_ok = config.thumb_path(row["sha256"], "g").exists() and config.thumb_path(row["sha256"], "s").exists() if row else False
                if not full and row and row["size"] == st.st_size and abs(row["mtime"] - st.st_mtime) < 1 and thumbs_ok and not row["missing"]:
                    _set(processed=STATE["processed"] + 1, skipped=STATE["skipped"] + 1)
                    continue

                with Image.open(fp) as raw:
                    raw.load()
                    img = ImageOps.exif_transpose(raw)
                    try:
                        meta = metadata.extract_metadata(fp, st.st_size, st.st_mtime, img=raw)
                        label, conf, detail = classifier.classify(img, meta)
                        _make_thumbs(img, meta["sha256"], cfg)
                    finally:
                        if img is not raw:
                            img.close()
                meta["label"], meta["label_conf"], meta["label_detail"] = label, conf, detail

                if meta["lat"] is not None and meta["lon"] is not None:
                    grid = geo.grid_key(meta["lat"], meta["lon"])
                    if not db.geo_lookup(grid) and (cfg.get("geo_api_key") or "").strip():
                        geo.throttle()
                    place, source = geo.resolve(meta["lat"], meta["lon"], cfg)
                    meta["place"], meta["place_source"] = place, source
                else:
                    meta["place"], meta["place_source"] = None, "无 GPS"

                db.upsert_photo(meta)
                if row:
                    _set(processed=STATE["processed"] + 1, updated=STATE["updated"] + 1)
                else:
                    _set(processed=STATE["processed"] + 1, added=STATE["added"] + 1)
            except Exception as exc:
                _set(processed=STATE["processed"] + 1,
                     errors=STATE["errors"] + [f"{fp.name}: {exc}"])
            if STATE["processed"] % 50 == 0:
                _set(phase=f"indexing ({STATE['processed']}/{STATE['total']})")

        # 标记已消失的原文件，但排除已归档到目标目录的记录
        if roots:
            archived_dst = set()
            import json
            for op in db.list_operations(limit=200):
                if op["type"] == "archive" and not op["undone"]:
                    for item in op["items"]:
                        if item.get("dst"):
                            archived_dst.add(item["dst"])
            with db.transaction() as conn:
                for r in conn.execute("SELECT id,path,missing FROM photos").fetchall():
                    if r["missing"] or r["path"] in archived_dst:
                        continue
                    if any(r["path"].lower().startswith(root.lower().rstrip("\\/") + "\\") or
                           r["path"].lower().startswith(root.lower().rstrip("\\/") + "/") for root in roots):
                        if not Path(r["path"]).exists():
                            conn.execute("UPDATE photos SET missing=1 WHERE id=?", (r["id"],))

        cleaned = 0
        cleanup_backup = None
        if cfg.get("auto_clean_invalid", True):
            _set(phase="cleanup")
            try:
                if db.preview_invalid_paths(limit=0)["invalid"]:
                    cleanup_backup = db.backup_index()
                    cleaned = db.cleanup_invalid_paths()["removed"]
            except Exception as exc:
                _set(errors=STATE["errors"] + [f"清理失效索引失败：{exc}"])
        _set(cleaned=cleaned, cleanup_backup=cleanup_backup, phase="dedup")
        dedup.recompute_groups(int(cfg.get("dhash_threshold", 5)))
        _set(phase="done", finished_at=datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    except Exception:
        _set(phase="error", errors=STATE["errors"] + [traceback.format_exc()],
             finished_at=datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"))
    finally:
        _set(running=False)


def start_scan(full: bool = False) -> dict:
    with _lock:
        if STATE["running"]:
            return {"started": False, "reason": "扫描进行中"}
        cfg = config.load()
        if not cfg.get("scan_roots"):
            return {"started": False, "reason": "尚未配置照片根目录"}
        STATE["running"] = True
        _set(phase="starting")
    threading.Thread(target=_scan_worker, args=(cfg, full), daemon=True).start()
    return {"started": True}
