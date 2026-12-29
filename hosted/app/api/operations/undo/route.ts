import { json, jsonError } from "../../../../lib/http";
import { undoOperation } from "../../../../lib/photos";
import { ownerKey, requireOwner } from "../../../../lib/owner";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const body = (await request.json()) as { id?: number };
    const result = await undoOperation(ownerKey(identity), Number(body.id));
    return json(result);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "无法撤销", 400);
  }
}
