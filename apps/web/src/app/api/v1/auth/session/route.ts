import { authenticateRequest, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth";
import { sqliteStore } from "@/lib/db/sqlite";
import { fail, json, limited, readJsonBody } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Turns a RefXiv token (an invite, or one obtained with an SSH key or the device flow) into a
 * browser session: the token moves into an HttpOnly cookie, so page scripts never hold it.
 */
export async function POST(req: NextRequest) {
  const over = limited(req, "auth-session", 20, 60_000);
  if (over) return over;
  const body = await readJsonBody(req, 4096);
  if (!body.ok) return body.response;
  const token = String((body.value as { token?: unknown })?.token ?? "");
  const auth = await authenticateRequest({ headers: { get: (k) => (k.toLowerCase() === "authorization" ? `Bearer ${token}` : null) } });
  if (!auth) return fail(401, "invalid_token", "That token was not recognised, or it has expired.");

  const res = json({ ok: true, handle: auth.handle, expiresAt: auth.expiresAt });
  const seconds = Math.max(60, Math.floor((new Date(auth.expiresAt).getTime() - Date.now()) / 1000));
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions(seconds));
  return res;
}

/** Sign out: the token behind this session (or the presented bearer token) stops working everywhere. */
export async function DELETE(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (auth) await sqliteStore.revokeApiTokenById(auth.tokenId);
  const res = json({ ok: true, signedOut: Boolean(auth) });
  res.cookies.set(SESSION_COOKIE, "", sessionCookieOptions(0));
  return res;
}
