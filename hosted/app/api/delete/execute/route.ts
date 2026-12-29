import { json, jsonError } from "../../../../lib/http";
import { executeDelete } from "../../../../lib/photos";
import { ownerKey, requireOwner } from "../../../../lib/owner";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const body = (await request.json()) as { token?: string; items?: Array<{ src?: string }> };
    const ids = Array.isArray(body.items) ? body.items.map((it) => String(it.src || "")).filter(Boolean) : [];
    const result = await executeDelete(ownerKey(identity), String(body.token || ""), ids);
    return json(result);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "删除失败", 400);
  }
}
