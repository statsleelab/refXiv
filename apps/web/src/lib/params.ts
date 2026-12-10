/**
 * Path segments arrive percent-encoded and can be malformed ("100%"). decodeURIComponent throws on
 * those, which used to surface as a 500; a bad address is a "not found", never a server error.
 */
export function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Joins catch-all route segments into one identifier, or null when any segment is malformed. */
export function decodePathSegments(parts: string[]): string | null {
  const decoded: string[] = [];
  for (const part of parts) {
    const d = safeDecode(part);
    if (d === null) return null;
    decoded.push(d);
  }
  return decoded.join("/");
}

/** Modern (2410.12345) and legacy (hep-th/9901001, math.AG/0211159) arXiv ids, without a version. */
export const ARXIV_ID_PATTERN = /^(\d{4}\.\d{4,5}|[a-z][a-z-]*(\.[A-Za-z]{2})?\/\d{7})$/;

export function siteOrigin(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL || "https://refxiv.org").replace(/\/$/, "");
}
