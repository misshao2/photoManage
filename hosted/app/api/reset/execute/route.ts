import { json, jsonError } from "../../../../lib/http";
import { resetAll } from "../../../../lib/photos";
import { ownerKey, requireOwner } from "../../../../lib/owner";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    return json(await resetAll(ownerKey(identity)));
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "无法清空", 400);
  }
}
