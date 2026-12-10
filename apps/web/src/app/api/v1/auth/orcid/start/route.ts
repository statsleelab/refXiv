import { authenticateRequest, isOrcidConfigured, newOauthState, orcidAuthorizeUrl } from "@/lib/auth";
import { limited } from "@/lib/http";
import { NextResponse, type NextRequest } from "next/server";
import { backTo, publicOrigin, setFlowCookie } from "../../oauthShared";

export const dynamic = "force-dynamic";

/** Linking an ORCID iD, step 1: only a signed-in account can start, and the link is for that account. */
export async function GET(req: NextRequest) {
  const over = limited(req, "auth-orcid-start", 20, 60_000);
  if (over) return over;
  const auth = await authenticateRequest(req);
  if (!auth) return backTo(req, "/signin", { error: "sign_in_first" });
  if (!isOrcidConfigured()) return backTo(req, "/signin", { error: "orcid_not_configured" });

  const state = newOauthState();
  const res = NextResponse.redirect(orcidAuthorizeUrl(`${publicOrigin(req)}/api/v1/auth/orcid/callback`, state));
  setFlowCookie(res, "refxiv_orcid_state", `${state}|${auth.handle}`);
  return res;
}
