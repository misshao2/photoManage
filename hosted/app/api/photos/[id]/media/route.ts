import { bytesResponse, jsonError } from "../../../../../lib/http";
import { getImage } from "../../../../../lib/photos";
import { ownerKey, requireOwner } from "../../../../../lib/owner";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  const { id } = await context.params;
  const image = await getImage(ownerKey(identity), id, "full");
  if (!image) return jsonError("not found", 404);
  return bytesResponse(image.bytes, image.mime || "image/jpeg", true);
}
