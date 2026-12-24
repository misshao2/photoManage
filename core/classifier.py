"""可插拔内容分类器：当前实现为纯本地规则 + OpenCV 自带 Haar 人脸级联。"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Protocol

import cv2
import numpy as np
from PIL import Image, ImageOps

LABELS = ("截图", "人像", "风景", "其他")
SCREENSHOT_WORDS = ("截图", "截屏", "screenshot", "screen shot", "screenrecord", "capture_")

_cascade = None


def _get_cascade():
    global _cascade
    if _cascade is None:
        candidates = [
            os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml"),
            str(Path(__file__).parent / "models" / "haarcascade_frontalface_default.xml"),
        ]
        for path in candidates:
            if os.path.exists(path):
                c = cv2.CascadeClassifier(path)
                if not c.empty():
                    _cascade = c
                    break
    return _cascade


class Classifier(Protocol):
    name: str

    def classify(self, img: Image.Image, meta: dict) -> tuple[str, float, str]: ...


class RuleClassifier:
    """零模型权重下载，CPU 毫秒级；低置信度归入「其他」由人工校正兜底。"""

    name = "rule+haar"

    def classify(self, img: Image.Image, meta: dict) -> tuple[str, float, str]:
        name = (meta.get("name") or "").lower()
        has_camera = bool(meta.get("_has_camera_exif"))
        fmt = (meta.get("format") or "").upper()
        w, h = meta.get("width") or img.width, meta.get("height") or img.height

        # 1. 截图优先：文件名强信号，或「无相机 EXIF + 平坦低纹理 + 屏幕/界面特征」
        if any(word in name for word in SCREENSHOT_WORDS):
            return "截图", 0.95, "文件名含截图标识"
        if not has_camera and fmt in ("PNG", "WEBP"):
            stats = _image_stats(img)
            aspect = max(w, h) / max(1, min(w, h))
            screen_like = _is_screen_size(w, h) or 1.25 <= aspect <= 2.4
            low_color = stats["unique_colors"] < 1500
            ui_lines = stats["line_ratio"] > 0.035 and stats["flat_ratio"] > 0.65
            if screen_like and stats["edge_density"] < 0.12 and (low_color or ui_lines or stats["uniform_ratio"] > 0.35):
                return "截图", 0.85, "无相机 EXIF、低色彩数/平直界面特征"

        # 2. 人像：Haar 正面人脸检测
        cascade = _get_cascade()
        if cascade is not None:
            faces = _detect_faces(img, cascade)
            if faces:
                total_ratio = sum(fw * fh for _, _, fw, fh in faces) / max(1, w * h)
                if 0.0012 <= total_ratio <= 0.75:
                    conf = min(0.94, 0.74 + 0.05 * len(faces) + min(0.12, total_ratio))
                    return "人像", round(conf, 3), f"检测到 {len(faces)} 张人脸"

        # 3. 风景：天空/地平线/植被色彩分布 + 宽画幅
        stats = _image_stats(img)
        sky = stats["sky_ratio"]
        green = stats["green_ratio"]
        wide = w / max(1, h) >= 1.2
        if sky > 0.22 and (wide or green > 0.10) and stats["edge_density"] > 0.015:
            return "风景", 0.74, "天空与地平线色彩特征"
        if green > 0.34 and wide:
            return "风景", 0.64, "大面积自然植被色彩特征"
        if has_camera and wide and sky > 0.12 and stats["edge_density"] > 0.025:
            return "风景", 0.58, "相机广角与自然光分布"

        # 4. 兜底：低置信度「其他」，配合人工校正
        return "其他", 0.32, "无明确特征，待人工确认"


def _is_screen_size(w: int, h: int) -> bool:
    common_widths = {720, 750, 828, 1080, 1125, 1170, 1242, 1284, 1440, 1920, 2560, 3840}
    common_heights = {720, 1280, 1334, 1792, 1920, 2208, 2412, 2532, 2556, 2778, 2796, 1080, 1440}
    return (w in common_widths and h in common_heights) or (h in common_widths and w in common_heights)


def _small_numpy(img: Image.Image, max_side: int = 320) -> np.ndarray:
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass
    w, h = img.size
    scale = min(1.0, max_side / max(1, max(w, h)))
    if scale < 1.0:
        img = img.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.Resampling.BILINEAR)
    return np.asarray(img.convert("RGB"), dtype=np.uint8)


def _image_stats(img: Image.Image) -> dict:
    arr = _small_numpy(img)
    h, w, _ = arr.shape
    r, g, b = arr[:, :, 0].astype(np.float32), arr[:, :, 1].astype(np.float32), arr[:, :, 2].astype(np.float32)
    gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
    edges = cv2.Canny(gray, 60, 150)
    edge_density = float(np.mean(edges > 0))

    # 4x4 块的低方差占比（界面/纯色区域）
    bh, bw = max(1, h // 4), max(1, w // 4)
    blocks = gray[: bh * 4, : bw * 4].reshape(4, bh, 4, bw).transpose(0, 2, 1, 3).reshape(16, -1)
    block_std = blocks.std(axis=1)
    uniform_ratio = float(np.mean(block_std < 6.0))

    top = slice(0, max(1, h // 3))
    bottom = slice(max(1, h // 2), h)
    sky = float(np.mean((b[top] > r[top] * 1.08 + 6) & (b[top] > g[top] * 1.02) & (b[top] > 75)))
    green = float(np.mean((g[bottom] > r[bottom] * 1.06 + 4) & (g[bottom] > b[bottom] * 1.04 + 4)))

    # 界面特征：长直水平/垂直边缘占比、局部平坦像素占比、唯一颜色数
    lines = [int(np.count_nonzero(row)) for row in edges] + [int(np.count_nonzero(col)) for col in edges.T]
    line_ratio = sum(1 for c in lines if c > min(h, w) * 0.25) / max(1, len(lines))
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    flat_ratio = float(np.mean(np.abs(gray.astype(np.int16) - blur.astype(np.int16)) < 2))
    unique_colors = len(np.unique(arr.reshape(-1, 3), axis=0))
    return {
        "edge_density": edge_density,
        "uniform_ratio": uniform_ratio,
        "sky_ratio": sky,
        "green_ratio": green,
        "line_ratio": line_ratio,
        "flat_ratio": flat_ratio,
        "unique_colors": unique_colors,
    }


def _detect_faces(img: Image.Image, cascade) -> list[tuple[int, int, int, int]]:
    arr = _small_numpy(img, max_side=640)
    h, w = arr.shape[:2]
    gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
    gray = cv2.equalizeHist(gray)
    min_size = (max(20, w // 28), max(20, h // 28))
    faces = cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=4, minSize=min_size)
    return [tuple(map(int, f)) for f in faces]


# 分类器注册表：后续接入本地 ONNX 模型时只需追加实现
CLASSIFIERS: list[Classifier] = [RuleClassifier()]


def classify(img: Image.Image, meta: dict) -> tuple[str, float, str]:
    for clf in CLASSIFIERS:
        try:
            return clf.classify(img, meta)
        except Exception as exc:  # 单个分类器失败不应中断扫描
            continue
    return "其他", 0.0, "分类异常"
