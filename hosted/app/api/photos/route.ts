import { json, jsonError } from "../../../lib/http";
import { listPhotos, publicPhoto } from "../../../lib/photos";
import { ownerKey, requireOwner } from "../../../lib/owner";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const qs = new URL(request.url).searchParams;
    const folder = qs.get("folder") || "";
    const label = qs.get("label") || "";
    const dupOnly = qs.get("dup_only") === "1";
    let photos = (await listPhotos(ownerKey(identity))).map(publicPhoto);
    if (folder) photos = photos.filter((p) => p.album === folder);
    if (label) photos = photos.filter((p) => p.label === label);
    if (dupOnly) photos = photos.filter((p) => p.dup_group);
    return json({ photos });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "无法加载照片", 500);
  }
}
