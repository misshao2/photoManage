import { requireIdentity } from "../cursor/identity";

export type VerifiedIdentity = Exclude<Awaited<ReturnType<typeof requireIdentity>>, Response>;

export async function requireOwner(request: Request): Promise<VerifiedIdentity | Response> {
  const identity = await requireIdentity(request);
  if (identity instanceof Response) {
    identity.headers.set("cache-control", "private, no-store");
    return identity;
  }
  return identity;
}

export function ownerKey(identity: VerifiedIdentity): string {
  return identity.stage === "preview" ? `preview:${identity.sub}` : identity.sub;
}

export function viewerPublic(identity: VerifiedIdentity): { name: string; kind: string } {
  return {
    name: identity.kind === "key" ? identity.name || "API key" : identity.name || identity.email || "已登录",
    kind: identity.kind,
  };
}
