import { json, jsonError } from "../../../lib/http";
import { buildMoments } from "../../../lib/moments";
import { albumOptions, listOperations, listPhotos, loadConfig, photoStats, publicPhoto } from "../../../lib/photos";
import { ownerKey, requireOwner, viewerPublic } from "../../../lib/owner";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  try {
    const owner = ownerKey(identity);
    const folder = new URL(request.url).searchParams.get("folder") || "";
    const cfg = await loadConfig(owner);
    const all = (await listPhotos(owner)).map(publicPhoto);
    const photos = folder ? all.filter((p) => p.album === folder) : all;
    return json({
      config: {
        ...cfg,
        scan_roots: all.length ? ["cloud"] : [],
        simulated: identity.simulated,
      },
      scan: { running: false, phase: "", processed: 0, total: 0, added: 0, updated: 0, skipped: 0, errors: [] },
      folders: albumOptions(all),
      folder,
      stats: { ...photoStats(photos), moments: buildMoments(photos).length },
      operations: await listOperations(owner, 15),
      templates: [],
      haar_available: false,
      viewer: viewerPublic(identity),
      limits: {
        max_photos: 200,
        max_total_mb: 250,
        max_file_mb: 3.5,
      },
    });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "bootstrap failed", 500);
  }
}
