import { createSshChallenge, HANDLE_PATTERN, SSH_AUTH_NAMESPACE } from "@/lib/auth";
import { fail, json, limited, preflight, readJsonBody } from "@/lib/http";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

/** Step 1 of SSH enrollment: get a one-time message to sign with a key listed on github.com/<handle>.keys. */
export async function POST(req: NextRequest) {
  const over = limited(req, "auth-challenge", 10, 60_000);
  if (over) return over;
  const body = await readJsonBody(req, 4096);
  if (!body.ok) return body.response;
  const handle = String((body.value as { handle?: unknown })?.handle ?? "");
  if (!HANDLE_PATTERN.test(handle)) return fail(400, "invalid_handle", "Send your GitHub handle as {\"handle\":\"...\"}.");

  const challenge = await createSshChallenge(handle);
  return json({
    handle,
    nonce: challenge.nonce,
    message: challenge.message,
    namespace: SSH_AUTH_NAMESPACE,
    expiresAt: challenge.expiresAt,
    howTo: [
      "Write `message` to a file exactly as given (it ends with a newline).",
      `ssh-keygen -Y sign -n ${SSH_AUTH_NAMESPACE} -f ~/.ssh/id_ed25519 <file>`,
      "POST /api/v1/auth/token with {handle, nonce, signature: <contents of <file>.sig>}.",
      "The key must be an ssh-ed25519 key listed at https://github.com/<handle>.keys.",
    ],
  });
}
