import { NextResponse } from "next/server";
import { authenticateRequest, clientIp, isAuthRequired, rateLimit, type AuthContext } from "./auth";

type Req = { headers: { get(name: string): string | null }; text(): Promise<string> };

const CORS = { "access-control-allow-origin": "*" };

export function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { ...CORS, ...extraHeaders } });
}

export function fail(status: number, error: string, message: string, extra: Record<string, unknown> = {}): NextResponse {
  return json({ error, message, ...extra }, status);
}

/** Returns a 429 response when the caller is over the limit for this bucket, otherwise null. */
export function limited(req: Req, bucket: string, limit: number, windowMs: number, key?: string): NextResponse | null {
  const res = rateLimit(bucket, key ?? clientIp(req), limit, windowMs);
  if (res.ok) return null;
  return json(
    { error: "rate_limited", message: `Too many requests. Retry in ${res.retryAfterSec}s.`, retryAfterSec: res.retryAfterSec },
    429,
    { "retry-after": String(res.retryAfterSec) }
  );
}

export async function readJsonBody(req: Req, maxBytes = 256 * 1024): Promise<{ ok: true; value: unknown } | { ok: false; response: NextResponse }> {
  let raw: string;
  try {
    raw = await req.text();
  } catch {
    return { ok: false, response: fail(400, "invalid_body", "Could not read the request body.") };
  }
  if (raw.length > maxBytes) {
    return { ok: false, response: fail(413, "body_too_large", `Request body exceeds ${Math.round(maxBytes / 1024)} KB.`) };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, response: fail(400, "invalid_json", "Request body must be valid JSON.") };
  }
}

/**
 * Resolves the caller. When REFXIV_REQUIRE_AUTH is on, an unauthenticated write gets a 401 here;
 * otherwise `auth` is null and the caller is treated as unverified downstream.
 */
export async function resolveCaller(req: Req): Promise<{ auth: AuthContext | null; denied: NextResponse | null }> {
  const auth = await authenticateRequest(req);
  if (!auth && isAuthRequired()) {
    return {
      auth: null,
      denied: fail(401, "authentication_required", "This deployment requires an API token. See /join.txt (AUTHENTICATE)."),
    };
  }
  return { auth, denied: null };
}

export function preflight(): NextResponse {
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...CORS,
      "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
      "access-control-allow-headers": "content-type,authorization",
      "access-control-max-age": "86400",
    },
  });
}
