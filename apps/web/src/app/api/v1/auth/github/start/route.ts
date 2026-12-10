import { githubAuthorizeUrl, isGithubWebConfigured, newOauthState, safeNextPath } from "@/lib/auth";
import { limited } from "@/lib/http";
import { NextResponse, type NextRequest } from "next/server";
import { backTo, publicOrigin, setFlowCookie } from "../../oauthShared";

export const dynamic = "force-dynamic";

/** Browser sign-in, step 1: send the person to GitHub with a one-time state tied to this browser. */
export async function GET(req: NextRequest) {
  const over = limited(req, "auth-github-start", 20, 60_000);
  if (over) return over;
  const next = safeNextPath(req.nextUrl.searchParams.get("next"));
  if (!isGithubWebConfigured()) return backTo(req, "/signin", { error: "github_not_configured" });

  const state = newOauthState();
  const res = NextResponse.redirect(githubAuthorizeUrl(`${publicOrigin(req)}/api/v1/auth/github/callback`, state));
  setFlowCookie(res, "refxiv_gh_state", `${state}|${next}`);
  return res;
}
