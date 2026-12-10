import { cache } from "react";
import { getPaperDetail } from "./db";

/**
 * generateMetadata and the page both need the paper; React's cache() makes that one lookup per
 * request instead of two full scans.
 */
export const loadPaperDetail = cache((idOrCanonical: string) => getPaperDetail(idOrCanonical));

export type PaperDetail = NonNullable<Awaited<ReturnType<typeof getPaperDetail>>>;

/** Every address of a paper (/abs, /doi, /paper) names /paper/<canonical id> as the one to index. */
export function paperMetadata(detail: PaperDetail) {
  return {
    title: detail.paper.title,
    description: detail.paper.abstract.slice(0, 160),
    alternates: { canonical: `/paper/${detail.paper.canonicalId}` },
  };
}
