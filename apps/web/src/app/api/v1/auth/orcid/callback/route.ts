import { authenticateRequest, completeOrcidLink, oauthStateMatches, readRequestCookie } from "@/lib/auth";
import { limited } from "@/lib/http";
import type { NextRequest } from "next/server";
import { backTo, clearFlowCookie, publicOrigin } from "../../oauthShared";

export const dynamic = "force-dynamic";

/** Linking an ORCID iD, step 2: ORCID names the iD of the person who just signed in there. */
export async function GET(req: NextRequest) {
  const over = limited(req, "auth-orcid-callback", 20, 60_000);
  if (over) return over;
  const sp = req.nextUrl.searchParams;
  const [expectedState, startedBy] = (readRequestCookie(req, "refxiv_orcid_state") || "").split("|");

  const done = (params: Record<string, string>) => {
    const res = backTo(req, "/signin", params);
    clearFlowCookie(res, "refxiv_orcid_state");
    return res;
  };
  if (sp.get("error")) return done({ error: "orcid_denied" });
  if (!oauthStateMatches(expectedState, sp.get("state"))) return done({ error: "state_mismatch" });
  // The account that finishes must be the one that started; a session swapped mid-way links nothing.
  const auth = await authenticateRequest(req);
  if (!auth || auth.handle.toLowerCase() !== (startedBy || "").toLowerCase()) return done({ error: "sign_in_first" });
  const code = sp.get("code");
  if (!code) return done({ error: "orcid_failed" });

  const result = await completeOrcidLink(auth.handle, code, `${publicOrigin(req)}/api/v1/auth/orcid/callback`);
  if (!result.ok) return done({ error: /already linked/.test(result.reason) ? "orcid_taken" : "orcid_failed" });
  return done({ linked: "orcid" });
}
