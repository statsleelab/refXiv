import {
  browserSessionSeconds,
  completeGithubWebSignIn,
  oauthStateMatches,
  readRequestCookie,
  SESSION_COOKIE,
  sessionCookieOptions,
} from "@/lib/auth";
import { limited } from "@/lib/http";
import type { NextRequest } from "next/server";
import { backTo, clearFlowCookie, publicOrigin } from "../../oauthShared";

export const dynamic = "force-dynamic";

/** Browser sign-in, step 2: GitHub sends the person back; exchange the code and start a session. */
export async function GET(req: NextRequest) {
  const over = limited(req, "auth-github-callback", 20, 60_000);
  if (over) return over;
  const sp = req.nextUrl.searchParams;
  const [expectedState, next] = (readRequestCookie(req, "refxiv_gh_state") || "").split("|");

  const fail = (code: string) => {
    const res = backTo(req, "/signin", { error: code });
    clearFlowCookie(res, "refxiv_gh_state");
    return res;
  };
  if (sp.get("error")) return fail("github_denied");
  // The state must be the one this browser was given; otherwise someone else's code is being planted.
  if (!oauthStateMatches(expectedState, sp.get("state"))) return fail("state_mismatch");
  const code = sp.get("code");
  if (!code) return fail("github_failed");

  const result = await completeGithubWebSignIn(code, `${publicOrigin(req)}/api/v1/auth/github/callback`);
  if (!result.ok) return fail("github_failed");

  const res = backTo(req, next || "/signin", {});
  res.cookies.set(SESSION_COOKIE, result.token, sessionCookieOptions(browserSessionSeconds()));
  clearFlowCookie(res, "refxiv_gh_state");
  return res;
}
