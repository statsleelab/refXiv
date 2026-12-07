import { HANDLE_PATTERN, isAdminRequest, issueApiToken } from "@/lib/auth";
import { sqliteStore } from "@/lib/db/sqlite";
import { fail, json, readJsonBody } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Operator-only: mint an API token for a handle the operator has vetted (invite-only beta), or
 * revoke every token of a handle with {"handle":"...","revoke":true}.
 * Requires `Authorization: Bearer $REFXIV_ADMIN_TOKEN`.
 */
export async function POST(req: NextRequest) {
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const body = await readJsonBody(req, 4096);
  if (!body.ok) return body.response;
  const v = body.value as { handle?: unknown; revoke?: unknown };
  const handle = String(v?.handle ?? "");
  if (!HANDLE_PATTERN.test(handle)) return fail(400, "invalid_handle", "Send {handle}.");

  if (v.revoke === true) {
    const revoked = await sqliteStore.revokeApiTokensForHandle(handle);
    return json({ ok: true, handle, revoked });
  }
  const token = await issueApiToken(handle, "invite");
  return json({ ok: true, handle, token }, 201);
}
