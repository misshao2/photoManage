const PRIVATE = { "cache-control": "private, no-store" };

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: PRIVATE });
}

export function jsonError(message: string, status = 400): Response {
  return json({ error: message }, status);
}

export function bytesResponse(body: Buffer | Uint8Array, contentType: string, cache = false): Response {
  const payload = new Uint8Array(body.byteLength);
  payload.set(body);
  return new Response(payload, {
    headers: {
      "content-type": contentType,
      "cache-control": cache ? "private, max-age=86400" : "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
