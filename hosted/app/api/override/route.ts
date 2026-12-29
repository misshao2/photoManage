import { isLabel } from "../../../lib/limits";
import { json, jsonError } from "../../../lib/http";
import { setOverride } from "../../../lib/photos";
import { ownerKey, requireOwner } from "../../../lib/owner";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const id = String(body.path || body.id || "");
    if (!id) return jsonError("缺少照片");
    const label = typeof body.label === "string" && isLabel(body.label) ? body.label : undefined;
    const takenAt = typeof body.taken_at === "string" ? body.taken_at.trim().slice(0, 32) : undefined;
    const place = typeof body.place === "string" ? body.place.trim().slice(0, 80) : undefined;
    await setOverride(ownerKey(identity), id, { label, taken_at: takenAt, place });
    return json({ ok: true });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "无法保存校正", 400);
  }
}
