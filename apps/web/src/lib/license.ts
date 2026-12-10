/**
 * What the source says about reuse of a preprint, reduced to one short id.
 *
 * RefXiv republishes a paper's text only when its licence allows that (any Creative Commons licence
 * or a public-domain dedication). Everything else, including arXiv's default licence, which lets
 * arXiv distribute the paper but nobody else, and papers whose licence is unknown, is shown only to
 * signed-in reviewers so they can review it.
 */

const CC_URL = /creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)(?:\/(\d\.\d))?/i;

/** bioRxiv / medRxiv API values. */
const BIORXIV: Record<string, string> = {
  cc_by: "cc-by-4.0",
  cc_by_nc: "cc-by-nc-4.0",
  cc_by_nd: "cc-by-nd-4.0",
  cc_by_nc_nd: "cc-by-nc-nd-4.0",
  cc0: "cc0-1.0",
  cc0_ng: "cc0-1.0",
  cc_no: "all-rights-reserved",
};

export function normalizeLicense(raw: string | null | undefined): string | null {
  const v = (raw || "").trim();
  if (!v) return null;
  const lower = v.toLowerCase();
  if (BIORXIV[lower]) return BIORXIV[lower];
  const cc = lower.match(CC_URL);
  if (cc) {
    if (cc[1] === "publicdomain") return cc[2] === "zero" ? "cc0-1.0" : "public-domain";
    return `cc-${cc[2]}-${cc[3] ?? "4.0"}`;
  }
  if (lower.includes("arxiv.org/licenses/nonexclusive-distrib")) return "arxiv-nonexclusive";
  if (lower.includes("arxiv.org/licenses/assumed")) return "arxiv-nonexclusive";
  if (/^cc-(by|by-sa|by-nc|by-nd|by-nc-sa|by-nc-nd)-\d\.\d$/.test(lower) || lower === "cc0-1.0" || lower === "public-domain") return lower;
  if (lower === "arxiv-nonexclusive" || lower === "all-rights-reserved") return lower;
  return null;
}

export function licenseAllowsRedistribution(license: string | null | undefined): boolean {
  return Boolean(license) && (/^cc-by/.test(license!) || license === "cc0-1.0" || license === "public-domain");
}

export function licenseLabel(license: string | null | undefined): string {
  if (!license) return "Licence not known";
  if (license === "arxiv-nonexclusive") return "arXiv non-exclusive licence (no redistribution)";
  if (license === "all-rights-reserved") return "All rights reserved (no reuse licence)";
  if (license === "cc0-1.0") return "CC0 1.0 (public domain)";
  if (license === "public-domain") return "Public domain";
  const m = license.match(/^cc-([a-z-]+)-(\d\.\d)$/);
  return m ? `CC ${m[1].toUpperCase()} ${m[2]}` : license;
}

/**
 * Whether a paper's stored text may be served to anyone. REFXIV_FULLTEXT_ACCESS=open serves every
 * text publicly; that is the operator's decision to make, not a default.
 */
export function fullTextIsPublic(paper: { license?: string | null }): boolean {
  if ((process.env.REFXIV_FULLTEXT_ACCESS || "").toLowerCase() === "open") return true;
  return licenseAllowsRedistribution(paper.license);
}
