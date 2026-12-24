"""GPS 坐标反查中文地名：仅上传坐标，不上传任何照片内容；网格去重 + SQLite 缓存。"""
from __future__ import annotations

import json
import time
import urllib.parse
import urllib.request

from . import db
from .metadata import wgs84_to_gcj02

_last_request = 0.0


def grid_key(lat: float, lon: float) -> str:
    """约 100 m 精度网格，避免同一地点重复请求。"""
    return f"{round(lat, 3):.3f},{round(lon, 3):.3f}"


def resolve(lat: float | None, lon: float | None, cfg: dict) -> tuple[str | None, str]:
    """返回 (地名, place_source)。"""
    if lat is None or lon is None:
        return None, "无 GPS"
    grid = grid_key(lat, lon)
    cached = db.geo_lookup(grid)
    if cached:
        return cached["place"], f"GPS·{cached['provider']}"

    key = (cfg.get("geo_api_key") or "").strip()
    if not key:
        place = f"坐标已知、地名待配置 ({lat:.3f}, {lon:.3f})"
        db.geo_save(grid, place, "coords")
        return place, "GPS·坐标"

    provider = cfg.get("geo_provider") or "amap"
    glat, glon = wgs84_to_gcj02(lat, lon)
    place = None
    try:
        if provider == "tencent":
            url = "https://apis.map.qq.com/ws/geocoder/v1/?" + urllib.parse.urlencode(
                {"location": f"{glat:.6f},{glon:.6f}", "key": key}
            )
            with urllib.request.urlopen(url, timeout=5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            comp = data.get("result", {}).get("address_component", {})
            place = "".join(str(comp.get(k) or "") for k in ("province", "city", "district", "township"))
        else:
            url = "https://restapi.amap.com/v3/geocode/regeo?" + urllib.parse.urlencode(
                {"location": f"{glon:.6f},{glat:.6f}", "key": key, "extensions": "base"}
            )
            with urllib.request.urlopen(url, timeout=5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            comp = data.get("regeocode", {}).get("addressComponent", {})
            parts = []
            for k in ("province", "city", "district", "township"):
                v = comp.get(k)
                if isinstance(v, list):
                    v = v[0] if v else ""
                if v and v not in parts:
                    parts.append(str(v))
            place = "".join(parts)
        place = place.replace("市辖区", "") or None
    except Exception:
        place = None

    if not place:
        place = f"坐标已知、地名待配置 ({lat:.3f}, {lon:.3f})"
        db.geo_save(grid, place, "coords")
        return place, "GPS·坐标"

    db.geo_save(grid, place, provider)
    return place, f"GPS·{provider}"


def throttle() -> None:
    """在线反查限速，避免触发服务商频控。"""
    global _last_request
    elapsed = time.time() - _last_request
    if elapsed < 0.25:
        time.sleep(0.25 - elapsed)
    _last_request = time.time()
