import { json } from "../../../../lib/http";
import { resetPreview } from "../../../../lib/photos";
import { ownerKey, requireOwner } from "../../../../lib/owner";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const identity = await requireOwner(request);
  if (identity instanceof Response) return identity;
  return json(await resetPreview(ownerKey(identity)));
}
