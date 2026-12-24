"""EXIF / GPS 解析、时间回退链、文件哈希与感知哈希。"""
from __future__ import annotations

import hashlib
import math
import re
from datetime import datetime
from pathlib import Path

from PIL import Image, ExifTags
import pillow_heif

pillow_heif.register_heif_opener()

EXIF_DATE_TAGS = {36867: "DateTimeOriginal", 36868: "DateTimeDigitized", 306: "DateTime"}
GPS_TAG = ExifTags.GPSTAGS
DATE_IN_NAME = [
    re.compile(r"(20\d{2})[-_.]?([01]\d)[-_.]?([0-3]\d)[-_ T]?([0-2]\d)?([0-5]\d)?([0-5]\d)?"),
    re.compile(r"(20\d{2})年([01]\d?)月([0-3]\d?)日"),
]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def dhash_image(img: Image.Image, hash_size: int = 8) -> str:
    """8x8 差分哈希（返回 16 位十六进制，64 bit）。"""
    small = img.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.LANCZOS)
    px = small.load()
    bits = 0
    for y in range(hash_size):
        for x in range(hash_size):
            bits = (bits << 1) | (1 if px[x, y] > px[x + 1, y] else 0)
    return f"{bits:016x}"


def hamming(a: str, b: str) -> int:
    return (int(a, 16) ^ int(b, 16)).bit_count()


def _parse_exif_datetime(value) -> str | None:
    if isinstance(value, bytes):
        value = value.decode("ascii", "ignore")
    s = str(value).strip().split("\0")[0]
    try:
        dt = datetime.strptime(s, "%Y:%m:%d %H:%M:%S")
        return dt.strftime("%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


def _to_float(dms) -> float | None:
    try:
        d, m, s = float(dms[0]), float(dms[1]), float(dms[2])
        return d + m / 60.0 + s / 3600.0
    except (TypeError, ValueError, IndexError, ZeroDivisionError):
        return None


def _gps_dict(gps_info) -> dict:
    out = {}
    if not gps_info:
        return out
    try:
        items = gps_info.items()
    except AttributeError:
        return out
    for k, v in items:
        name = GPS_TAG.get(k)
        if name:
            out[name] = v
    return out


def wgs84_to_gcj02(lat: float, lon: float) -> tuple[float, float]:
    """国内地图 API 使用 GCJ-02，EXIF GPS 为 WGS-84；境外坐标原样返回。"""
    a = 6378245.0
    ee = 0.00669342162296594323

    def out_of_china(la, lo):
        return not (72.004 < lo < 137.8347 and 0.8293 < la < 55.8271)

    def trans_lat(x, y):
        ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
        ret += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
        ret += (20.0 * math.sin(y * math.pi) + 40.0 * math.sin(y / 3.0 * math.pi)) * 2.0 / 3.0
        ret += (160.0 * math.sin(y / 12.0 * math.pi) + 320 * math.sin(y * math.pi / 30.0)) * 2.0 / 3.0
        return ret

    def trans_lon(x, y):
        ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
        ret += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
        ret += (20.0 * math.sin(x * math.pi) + 40.0 * math.sin(x / 3.0 * math.pi)) * 2.0 / 3.0
        ret += (150.0 * math.sin(x / 12.0 * math.pi) + 300.0 * math.sin(x / 30.0 * math.pi)) * 2.0 / 3.0
        return ret

    if out_of_china(lat, lon):
        return lat, lon
    dlat = trans_lat(lon - 105.0, lat - 35.0)
    dlon = trans_lon(lon - 105.0, lat - 35.0)
    radlat = lat / 180.0 * math.pi
    magic = math.sin(radlat)
    magic = 1 - ee * magic * magic
    sqrtmagic = math.sqrt(magic)
    dlat = (dlat * 180.0) / ((a * (1 - ee)) / (magic * sqrtmagic) * math.pi)
    dlon = (dlon * 180.0) / (a / sqrtmagic * math.cos(radlat) * math.pi)
    return lat + dlat, lon + dlon


def _date_from_filename(name: str) -> str | None:
    for pat in DATE_IN_NAME:
        m = pat.search(name)
        if not m:
            continue
        try:
            y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
            hh = int(m.group(4) or 0)
            mm = int(m.group(5) or 0)
            ss = int(m.group(6) or 0)
            return datetime(y, mo, d, min(hh, 23), min(mm, 59), min(ss, 59)).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    return None


def extract_metadata(path: Path, size: int, mtime: float, img: Image.Image | None = None) -> dict:
    """读取单张照片的自动元数据（不含人工覆盖值）。img 可复用已解码图像。"""
    result = {
        "path": str(path.resolve()),
        "name": path.name,
        "size": size,
        "mtime": mtime,
        "sha256": sha256_file(path),
        "dhash": "",
        "width": None,
        "height": None,
        "format": None,
        "taken_at": None,
        "time_source": "未知",
        "lat": None,
        "lon": None,
        "place": None,
        "place_source": "无 GPS",
        "label": "其他",
        "label_conf": 0.0,
        "label_detail": "",
        "missing": 0,
        "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }
    opened = None
    if img is None:
        opened = Image.open(path)
        opened.load()
        img = opened
    try:
        result["width"], result["height"] = img.size
        result["format"] = img.format
        result["dhash"] = dhash_image(img)
        exif = img.getexif()
        try:
            from PIL import ImageOps
            exif = ImageOps.exif_transpose(img).getexif() or exif
        except Exception:
            pass
    finally:
        if opened is not None:
            opened.close()

    taken = None
    if exif:
        for tag_id in (36867, 36868, 306):
            if tag_id in exif:
                taken = _parse_exif_datetime(exif.get(tag_id))
                if taken:
                    result["time_source"] = EXIF_DATE_TAGS[tag_id]
                    break
        gps_ifd = None
        try:
            gps_ifd = exif.get_ifd(34853)
        except Exception:
            gps_ifd = exif.get(34853)
        gps = _gps_dict(gps_ifd)
        lat = _to_float(gps.get("GPSLatitude"))
        lon = _to_float(gps.get("GPSLongitude"))
        if lat is not None and lon is not None:
            if str(gps.get("GPSLatitudeRef", "N")).upper().startswith("S"):
                lat = -lat
            if str(gps.get("GPSLongitudeRef", "E")).upper().startswith("W"):
                lon = -lon
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                result["lat"], result["lon"] = round(lat, 6), round(lon, 6)
                result["place_source"] = "GPS"
        result["_has_camera_exif"] = bool(exif.get(271) or exif.get(272))  # Make / Model

    if not taken:
        taken = datetime.fromtimestamp(mtime).strftime("%Y-%m-%d %H:%M:%S")
        result["time_source"] = "文件修改时间"
    result["taken_at"] = taken
    return result
