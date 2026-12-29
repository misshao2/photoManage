import { json, jsonError } from "../../../../lib/http";
import { previewDelete } from "../../../../lib/photos";
import { ownerKey, requireOwner } from "../../../../lib/owner";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const body = (await request.json()) as { paths?: string[] };
    const preview = await previewDelete(ownerKey(identity), Array.isArray(body.paths) ? body.paths.map(String) : []);
    return json(preview);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "无法预览删除", 400);
  }
}
