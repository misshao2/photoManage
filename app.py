"""PhotoMoments 本地 Web 服务：默认监听 0.0.0.0，支持本机与局域网访问，照片不上传外网。"""
from __future__ import annotations

import json
import subprocess
import mimetypes
import os
import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from core import classifier, config, db, fileops, moments, scanner

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR / "web"
UPDATABLE_KEYS = {
    "scan_roots", "archive_root", "archive_template", "geo_provider",
    "geo_api_key", "slideshow_seconds", "dhash_threshold", "viewer_theme", "min_file_kb", "show_undo_dialog",
    "auto_clean_invalid",
}


class Server(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True



def _pick_folder(title: str) -> str:
    """Open the native folder dialog. Avoid tkinter: the Python that runs this app may not include it."""
    if sys.platform == "win32":
        script = r"""
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class PickerTop {
  private static volatile bool _stop;
  private static Thread _worker;
  public static void Start(uint pid) {
    _stop = false;
    _worker = new Thread(delegate() {
      while (!_stop) {
        Bring(pid);
        Thread.Sleep(150);
      }
    });
    _worker.IsBackground = true;
    _worker.Start();
  }
  public static void Stop() {
    _stop = true;
    if (_worker != null) _worker.Join(1000);
  }
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hWnd, StringBuilder name, int maxCount);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  public static void Bring(uint pid) {
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint p;
      GetWindowThreadProcessId(h, out p);
      StringBuilder cls = new StringBuilder(256);
      GetClassName(h, cls, cls.Capacity);
      if (p == pid && IsWindowVisible(h) && cls.ToString() == "#32770") {
        ShowWindow(h, 9);
        SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
        SetForegroundWindow(h);
      }
      return true;
    }, IntPtr.Zero);
  }
}
"@
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = $env:PHOTOMOMENTS_PICK_TITLE
$dialog.ShowNewFolderButton = $true
try { $dialog.UseDescriptionForTitle = $true } catch {}
[PickerTop]::Start([uint32]$PID)
try {
  $result = $dialog.ShowDialog()
} finally {
  [PickerTop]::Stop()
}
if ($result -eq [System.Windows.Forms.DialogResult]::OK) {
  $utf8 = New-Object System.Text.UTF8Encoding $false
  [Console]::OutputEncoding = $utf8
  [Console]::Out.Write($dialog.SelectedPath)
}
exit 0
"""
        env = os.environ.copy()
        env["PHOTOMOMENTS_PICK_TITLE"] = title
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-STA", "-Command", script],
            capture_output=True, timeout=300, env=env, creationflags=flags,
        )
        if proc.returncode != 0:
            err = (proc.stderr or b"").decode("utf-8", "replace").strip()
            raise RuntimeError(err or "系统文件夹选择框启动失败")
        return (proc.stdout or b"").decode("utf-8", "replace").strip().lstrip("\ufeff")

    script = (
        "import tkinter as tk\n"
        "from tkinter import filedialog\n"
        "root = tk.Tk()\n"
        "root.withdraw()\n"
        "root.attributes('-topmost', True)\n"
        "picked = filedialog.askdirectory(title=%r)\n"
        "root.destroy()\n"
        "print(picked or '')\n"
    ) % title
    proc = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True, text=True, encoding="utf-8", timeout=300,
    )
    if proc.returncode != 0:
        raise RuntimeError("无法打开文件夹选择框")
    return (proc.stdout or "").strip()



def _folder_key(path: str) -> str:
    return str(Path(path).resolve()).lower().rstrip("\\/")


def photo_in_folder(path: str, folder: str) -> bool:
    if not folder:
        return True
    p = str(Path(path).resolve()).lower()
    r = _folder_key(folder)
    return p == r or p.startswith(r + "\\") or p.startswith(r + "/")


def filter_folder(photos: list[dict], folder: str) -> list[dict]:
    folder = (folder or "").strip()
    if not folder:
        return photos
    return [p for p in photos if photo_in_folder(p["path"], folder)]


def folder_options(photos: list[dict]) -> list[dict]:
    counts: dict[str, int] = {}
    for photo in photos:
        parts = Path(photo["path"]).parts
        if not parts:
            continue
        drive = parts[0]
        if not drive.endswith(("\\", "/")):
            drive += "\\"
        counts[drive] = counts.get(drive, 0) + 1
        if len(parts) >= 3:
            child = str(Path(drive) / parts[1])
            counts[child] = counts.get(child, 0) + 1
    items = [{"path": key, "count": value} for key, value in counts.items()]
    items.sort(key=lambda item: item["path"].lower())
    return items


def photo_stats(photos: list[dict]) -> dict:
    present = [p for p in photos if not p.get("missing")]
    return {
        "total": len(present),
        "missing": sum(1 for p in photos if p.get("missing")),
        "with_gps": sum(1 for p in present if p.get("lat") is not None),
        "labels": {lab: sum(1 for p in present if p.get("label") == lab) for lab in ("截图", "人像", "风景", "其他")},
        "duplicates": sum(1 for p in present if p.get("dup_role") == "duplicate"),
        "overrides": sum(1 for p in present if p.get("has_override")),
        "unknown": sum(1 for p in present if not p.get("taken_at") or p.get("time_source") in ("文件修改时间", "未知")),
        "moments": len(moments.build_moments(present)),
    }

class Handler(BaseHTTPRequestHandler):
    server_version = "PhotoMoments/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("[PhotoMoments] " + (fmt % args) + "\n")

    def _send(self, code: int, body: bytes, content_type: str = "application/json; charset=utf-8",
              cache: bool = False) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "public, max-age=86400" if cache else "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, obj, code: int = 200) -> None:
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if not length:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}

    def _safe_file(self, root: Path, rel: str) -> Path | None:
        target = (root / unquote(rel)).resolve()
        root = root.resolve()
        if target == root or root in target.parents:
            return target if target.is_file() else None
        return None

    def do_GET(self):
        u = urlparse(self.path)
        path, qs = u.path, parse_qs(u.query)
        try:
            if path in ("/", "/index.html"):
                f = WEB_DIR / "index.html"
                return self._send(200, f.read_bytes(), "text/html; charset=utf-8")
            if path.startswith("/static/"):
                f = self._safe_file(WEB_DIR, path[len("/static/"):])
                if not f:
                    return self._json({"error": "not found"}, 404)
                ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
                if ctype.startswith("text/") or "javascript" in ctype:
                    ctype += "; charset=utf-8"
                return self._send(200, f.read_bytes(), ctype)
            if path.startswith("/thumbs/"):
                f = self._safe_file(config.THUMBS_DIR, path[len("/thumbs/"):])
                if not f:
                    return self._json({"error": "not found"}, 404)
                return self._send(200, f.read_bytes(), "image/jpeg", cache=True)
            if path == "/media/slide":
                src = qs.get("path", [""])[0]
                row = db.get_photo(src)
                if not row:
                    return self._json({"error": "not found"}, 404)
                f = config.thumb_path(row["sha256"], "s")
                if f.exists():
                    return self._send(200, f.read_bytes(), "image/jpeg", cache=True)
                p = Path(src)
                if p.exists():
                    return self._send(200, p.read_bytes(), mimetypes.guess_type(p.name)[0] or "image/jpeg")
                return self._json({"error": "not found"}, 404)

            if path == "/api/bootstrap":
                cfg = config.load()
                all_present = [db.apply_override(r) for r in db.all_photos()]
                folder = qs.get("folder", [""])[0]
                photos = filter_folder(all_present, folder)
                return self._json({
                    "config": cfg,
                    "scan": scanner.status(),
                    "folders": folder_options(all_present),
                    "folder": folder,
                    "stats": photo_stats(photos),
                    "operations": db.list_operations(limit=15),
                    "templates": list(config.ARCHIVE_TEMPLATES.keys()),
                    "haar_available": classifier._get_cascade() is not None,
                })
            if path == "/api/config":
                return self._json(config.load())
            if path == "/api/scan/status":
                return self._json(scanner.status())
            if path == "/api/moments":
                photos = [db.apply_override(r) for r in db.all_photos(only_present=True)]
                photos = filter_folder(photos, qs.get("folder", [""])[0])
                return self._json({"moments": moments.build_moments(photos)})
            if path == "/api/photos":
                photos = [db.apply_override(r) for r in db.all_photos(only_present=True)]
                photos = filter_folder(photos, qs.get("folder", [""])[0])
                label = qs.get("label", [""])[0]
                if label:
                    photos = [p for p in photos if p["label"] == label]
                if qs.get("dup_only", [""])[0] == "1":
                    photos = [p for p in photos if p["dup_group"]]
                return self._json({"photos": photos})
            if path == "/api/operations":
                return self._json({"operations": db.list_operations()})
            if path == "/api/cleanup/preview":
                return self._json(db.preview_invalid_paths())
            if path == "/api/reset/preview":
                return self._json(db.preview_reset())
            return self._json({"error": "not found"}, 404)
        except Exception as exc:
            return self._json({"error": str(exc)}, 500)

    def do_POST(self):
        u = urlparse(self.path)
        path = u.path
        body = self._body()
        try:
            if path == "/api/config":
                updates = {k: v for k, v in body.items() if k in UPDATABLE_KEYS}
                if "host" in body or "port" in body:
                    return self._json({"error": "监听地址与端口不支持运行时修改"}, 400)
                if "geo_api_key" in updates:
                    updates["geo_api_key"] = str(updates["geo_api_key"]).strip()
                if "archive_template" in updates and updates["archive_template"] not in config.ARCHIVE_TEMPLATES:
                    return self._json({"error": "无效的归档模板"}, 400)
                for k in ("slideshow_seconds", "dhash_threshold"):
                    if k in updates:
                        updates[k] = max(1, min(3600, int(updates[k])))
                if "min_file_kb" in updates:
                    updates["min_file_kb"] = max(0, min(1024 * 100, int(updates["min_file_kb"])))
                if "show_undo_dialog" in updates:
                    updates["show_undo_dialog"] = bool(updates["show_undo_dialog"])
                if "auto_clean_invalid" in updates:
                    updates["auto_clean_invalid"] = bool(updates["auto_clean_invalid"])
                return self._json({"config": config.save(updates)})

            if path == "/api/pick-folder":
                title = str(body.get("title") or "选择文件夹")
                try:
                    picked = _pick_folder(title)
                except Exception as exc:
                    return self._json({"error": f"无法打开文件夹选择框：{exc}"}, 500)
                return self._json({"path": picked})

            if path == "/api/reveal":
                src = body.get("path")
                row = db.get_photo(src) if src else None
                if not row:
                    return self._json({"error": "照片不在索引中"}, 404)
                target = Path(src)
                if not target.exists():
                    return self._json({"error": "原文件已不存在"}, 404)
                if sys.platform == "win32":
                    subprocess.Popen(["explorer", "/select,", str(target)])
                else:
                    subprocess.Popen(["xdg-open", str(target.parent)])
                return self._json({"ok": True})

            if path == "/api/scan":

                return self._json(scanner.start_scan(full=bool(body.get("full"))))

            if path == "/api/override":
                src = body.get("path")
                if not src or not db.get_photo(src):
                    return self._json({"error": "照片不在索引中"}, 404)
                db.set_override(src, body.get("label"), body.get("taken_at"), body.get("place"))
                return self._json({"ok": True})

            if path == "/api/archive/preview":
                return self._json(fileops.archive_preview(config.load(), body.get("paths"), body.get("scope")))
            if path == "/api/archive/execute":
                return self._json(fileops.execute_archive(body.get("token", ""), body.get("items", [])))
            if path == "/api/delete/preview":
                return self._json(fileops.delete_preview(config.load(), body.get("paths") or []))
            if path == "/api/delete/execute":
                return self._json(fileops.execute_delete(body.get("token", ""), body.get("items", [])))
            if path == "/api/operations/undo":
                return self._json(fileops.undo_operation(int(body.get("id"))))
            if path == "/api/cleanup/execute":
                backup = db.backup_index()
                result = db.cleanup_invalid_paths()
                result["ok"] = True
                result["backup"] = backup
                return self._json(result)
            if path == "/api/reset/execute":
                backup = db.backup_index("index_before_reset")
                result = db.clear_all_records()
                result["ok"] = True
                result["backup"] = backup
                return self._json(result)
            return self._json({"error": "not found"}, 404)
        except ValueError as exc:
            return self._json({"error": str(exc)}, 400)
        except Exception as exc:
            return self._json({"error": str(exc)}, 500)


def main():
    db.init_db()
    cfg = config.load()
    import ipaddress
    host = str(cfg.get("host") or "0.0.0.0").strip()
    try:
        ipaddress.ip_address(host)
    except ValueError:
        host = "0.0.0.0" if host.lower() in ("localhost", "") else "127.0.0.1"
    port = int(cfg.get("port") or 8765)
    srv = Server((host, port), Handler)
    print(f"[PhotoMoments] 服务已启动：http://{host}:{port}")
    if host == "0.0.0.0":
        print("[PhotoMoments] 局域网可访问；请仅在可信网络使用，照片不上传外网。按 Ctrl+C 退出。")
    else:
        print("[PhotoMoments] 照片内容仅在本机处理；按 Ctrl+C 退出。")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
