const LABELS = ["截图", "人像", "风景", "其他"] as const;
export type Label = (typeof LABELS)[number];

const SCREENSHOT_WORDS = ["截图", "截屏", "screenshot", "screen shot", "screenrecord", "capture_"];

export type ClassifyInput = {
  name: string;
  mime?: string;
  width?: number | null;
  height?: number | null;
  takenAt?: string | null;
  cameraMake?: string | null;
};

export function classifyPhoto(input: ClassifyInput): { label: Label; conf: number; detail: string } {
  const name = (input.name || "").toLowerCase();
  if (SCREENSHOT_WORDS.some((word) => name.includes(word))) {
    return { label: "截图", conf: 0.95, detail: "文件名含截图标识" };
  }
  const mime = (input.mime || "").toLowerCase();
  const hasCamera = Boolean(input.cameraMake);
  const w = input.width || 0;
  const h = input.height || 0;
  const aspect = w && h ? Math.max(w, h) / Math.max(1, Math.min(w, h)) : 0;
  const pngLike = mime.includes("png") || mime.includes("webp");
  if (!hasCamera && !input.takenAt && pngLike && aspect >= 1.25 && aspect <= 2.4) {
    return { label: "截图", conf: 0.62, detail: "无相机信息的屏幕比例图片" };
  }
  if (hasCamera) {
    return { label: "风景", conf: 0.4, detail: "含相机信息，默认识别为风景，可在查看器中改为人像" };
  }
  return { label: "其他", conf: 0.3, detail: "未能自动分类，可在查看器中校正" };
}

export function assertLabel(value: string | null | undefined): Label | null {
  if (!value) return null;
  return (LABELS as readonly string[]).includes(value) ? (value as Label) : null;
}
