import { NextResponse, type NextRequest } from "next/server";

/** True when every percent-escape in the path decodes (so "%E0%A4%A" and a lone "%" are refused). */
function isWellFormedPath(pathname: string): boolean {
  try {
    decodeURIComponent(pathname);
    return true;
  } catch {
    return false;
  }
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // A path that cannot be decoded is the caller's mistake: answer 400 here instead of letting the
  // router fail on it later with a 500.
  if (!isWellFormedPath(pathname)) {
    return new NextResponse("Bad Request: the URL contains a malformed percent-escape.\n", {
      status: 400,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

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
  // Everything except build assets, which never carry user-supplied path text.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
