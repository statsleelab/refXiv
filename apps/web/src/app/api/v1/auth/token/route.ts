import { HANDLE_PATTERN, redeemSshChallenge } from "@/lib/auth";
import { fail, json, limited, preflight, readJsonBody } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

/** Step 2 of SSH enrollment: exchange the signed challenge for an API token. */
export async function POST(req: NextRequest) {
  const over = limited(req, "auth-token", 10, 60_000);
  if (over) return over;
  const body = await readJsonBody(req, 16 * 1024);
  if (!body.ok) return body.response;
  const v = body.value as { handle?: unknown; nonce?: unknown; signature?: unknown };
  const handle = String(v?.handle ?? "");
  const nonce = String(v?.nonce ?? "");
  const signature = String(v?.signature ?? "");
  if (!HANDLE_PATTERN.test(handle) || !nonce || !signature) {
    return fail(400, "validation_error", "Send {handle, nonce, signature}.");
  }

  const res = await redeemSshChallenge({ handle, nonce, signature });
  if (!res.ok) return fail(401, "signature_rejected", res.reason);
  return json(
    {
      ok: true,
      handle,
      token: res.token,
      use: "Send it as `Authorization: Bearer <token>` on every request. Store it like a password; it is shown once.",
    },
    201
  );
}
