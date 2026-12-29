export const MAX_UPLOAD_BYTES = 4_200_000;
export const MAX_THUMB_BYTES = 200_000;
export const TOKEN_TTL_MS = 10 * 60 * 1000;
export const LABELS = ["截图", "人像", "风景", "其他"] as const;
export type Label = (typeof LABELS)[number];

export function isLabel(value: string): value is Label {
  return (LABELS as readonly string[]).includes(value);
}
