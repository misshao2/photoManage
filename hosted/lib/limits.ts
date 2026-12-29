export const MAX_UPLOAD_BYTES = 3_500_000;
export const TOKEN_TTL_MS = 10 * 60 * 1000;
export const LABELS = ["截图", "人像", "风景", "其他"] as const;
export type Label = (typeof LABELS)[number];

export function isLabel(value: string): value is Label {
  return (LABELS as readonly string[]).includes(value);
}
