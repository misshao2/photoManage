import { json, jsonError } from "../../../lib/http";
import { buildMoments } from "../../../lib/moments";
import { listPhotos, publicPhoto } from "../../../lib/photos";
import { ownerKey, requireOwner } from "../../../lib/owner";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const folder = new URL(request.url).searchParams.get("folder") || "";
    let photos = (await listPhotos(ownerKey(identity))).map(publicPhoto);
    if (folder) photos = photos.filter((p) => p.album === folder);
    return json({ moments: buildMoments(photos) });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "无法加载时刻", 500);
  }
}
