import { json, jsonError } from "../../../lib/http";
import { loadConfig, saveConfig } from "../../../lib/photos";
import { ownerKey, requireOwner } from "../../../lib/owner";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  return json(await loadConfig(ownerKey(identity)));
}

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const config = await saveConfig(ownerKey(identity), {
      slideshow_seconds: num(body.slideshow_seconds),
      dhash_threshold: num(body.dhash_threshold),
      viewer_theme: typeof body.viewer_theme === "string" ? body.viewer_theme : undefined,
      min_file_kb: num(body.min_file_kb),
      show_undo_dialog: typeof body.show_undo_dialog === "boolean" ? body.show_undo_dialog : undefined,
    });
    return json({ config });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "无法保存设置", 400);
  }
}

function num(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}
