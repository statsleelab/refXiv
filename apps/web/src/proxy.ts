import { NextResponse, type NextRequest } from "next/server";

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith("/paper/")) {
    const rest = pathname.slice("/paper/".length);
    if (rest.endsWith(".json") || rest.endsWith(".md") || rest.endsWith("/badge.svg")) {
      const url = request.nextUrl.clone();
      url.pathname = `/api/v1/papers/${rest}`;
      return NextResponse.rewrite(url);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/paper/:path*"],
};
