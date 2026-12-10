import { safeNextPath, sessionCookieOptions } from "@/lib/auth";
import { NextResponse, type NextRequest } from "next/server";

/** Public origin of this deployment, used to build OAuth redirect URIs. */
export function publicOrigin(req: NextRequest): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || req.nextUrl.origin).replace(/\/$/, "");
}

/** Short-lived cookie that carries the OAuth state (and where to go afterwards) across the round trip. */
export function setFlowCookie(res: NextResponse, name: string, value: string): void {
  res.cookies.set(name, value, sessionCookieOptions(600));
}

export function clearFlowCookie(res: NextResponse, name: string): void {
  res.cookies.set(name, "", sessionCookieOptions(0));
}

/** Sends the browser back to a page on this site with a short message code for it to display. */
export function backTo(req: NextRequest, next: string | null | undefined, params: Record<string, string>): NextResponse {
  const url = new URL(safeNextPath(next), publicOrigin(req));
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return NextResponse.redirect(url);
}
