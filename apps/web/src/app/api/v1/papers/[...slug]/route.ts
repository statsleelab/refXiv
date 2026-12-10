import { authenticateRequest, isAdminRequest } from "@/lib/auth";
import {
  getManuscriptDocument,
  getPaperDetail,
  recordAuthorRebuttal,
  removeManuscript,
  rerunCitationAuditForPaper,
  setPaperLicense,
  saveUploadedManuscript,
} from "@/lib/db";
import { fail, json, limited, preflight, readJsonBody } from "@/lib/http";
import { fullTextIsPublic, licenseLabel } from "@/lib/license";
import { decodePathSegments } from "@/lib/params";
import { RebuttalSchema } from "@/lib/schema";
import { isCountedReview, whyNotCounted } from "@/lib/scoring";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

function parsePaperSlug(slugParts: string[]): {
  paperIdentifier: string;
  action: "detail" | "citation-audit" | "rebuttals" | "badge" | "manuscript" | "license";
  formatOverride?: "json" | "md";
} {
  // A malformed escape cannot name a paper; the empty identifier falls through to "paper_not_found".
  const joined = decodePathSegments(slugParts) ?? "";

  if (joined.endsWith("/citation-audit")) {
    return { paperIdentifier: joined.slice(0, -"/citation-audit".length), action: "citation-audit" };
  }
  if (joined.endsWith("/manuscript")) {
    return { paperIdentifier: joined.slice(0, -"/manuscript".length), action: "manuscript" };
  }
  if (joined.endsWith("/license")) {
    return { paperIdentifier: joined.slice(0, -"/license".length), action: "license" };
  }
  if (joined.endsWith("/rebuttals")) {
    return { paperIdentifier: joined.slice(0, -"/rebuttals".length), action: "rebuttals" };
  }
  if (joined.endsWith("/badge.svg")) {
    return { paperIdentifier: joined.slice(0, -"/badge.svg".length), action: "badge" };
  }
  if (joined.endsWith(".md")) {
    return { paperIdentifier: joined.slice(0, -".md".length), action: "detail", formatOverride: "md" };
  }
  if (joined.endsWith(".json")) {
    return { paperIdentifier: joined.slice(0, -".json".length), action: "detail", formatOverride: "json" };
  }

  return { paperIdentifier: joined, action: "detail" };
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  const { slug } = await context.params;
  const { paperIdentifier, action, formatOverride } = parsePaperSlug(slug);

  if (action === "manuscript") {
    const doc = await getManuscriptDocument(paperIdentifier);
    if (doc.status === "not_found") return fail(404, "paper_not_found", `Paper '${paperIdentifier}' not found.`);
    if (doc.status === "no_full_text") {
      return fail(
        404,
        "no_full_text",
        "RefXiv has no full text for this paper (the source did not serve it to automated clients). A signed-in contributor can upload the manuscript with PUT to this URL; it is served once the operator has checked it against the source. Until then, reviews of this paper cannot count.",
        { canonicalId: doc.paper.canonicalId }
      );
    }
    // Text whose licence does not allow redistribution is shown only to signed-in reviewers.
    const open = fullTextIsPublic(doc.paper);
    if (!open && !isAdminRequest(req) && !(await authenticateRequest(req))) {
      return fail(
        401,
        "sign_in_to_read",
        `This paper's licence (${licenseLabel(doc.paper.license)}) does not allow RefXiv to republish its text, so it is shown only to signed-in reviewers. Send your token (see /join.txt, Step 1), or read the paper at its source.`,
        { canonicalId: doc.paper.canonicalId, sourceUrl: doc.paper.sourceUrl, license: doc.paper.license ?? null }
      );
    }
    return new Response(doc.body, {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "access-control-allow-origin": "*",
        "cache-control": open ? "public, max-age=300" : "private, no-store",
        "x-robots-tag": "noindex, noarchive",
      },
    });
  }

  const detail = await getPaperDetail(paperIdentifier);

  if (!detail) {
    return NextResponse.json({ error: "paper_not_found", identifier: paperIdentifier }, { status: 404 });
  }

  if (action === "badge") {
    const score =
      detail.scorecard.calibratedOverall !== null ? `${detail.scorecard.calibratedOverall.toFixed(1)}/10` : "Pending";
    const cov = `${detail.scorecard.coveragePercent}%`;
    const label = `RefXiv ${score} · ${cov} verified`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="246" height="24" role="img" aria-label="${label}">
  <rect width="74" height="24" rx="4" fill="#14161A"/>
  <rect x="70" width="176" height="24" rx="4" fill="#1B3B6F"/>
  <rect x="70" width="6" height="24" fill="#1B3B6F"/>
  <text x="37" y="16" fill="#FAF9F6" font-family="ui-monospace, monospace" font-size="11" text-anchor="middle" font-weight="600">RefXiv</text>
  <text x="158" y="16" fill="#FFFFFF" font-family="ui-monospace, monospace" font-size="11" text-anchor="middle" font-weight="600">${score} · ${cov} cov</text>
</svg>`;
    return new Response(svg, {
      headers: {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": "no-cache",
        "access-control-allow-origin": "*",
      },
    });
  }

  const format = formatOverride || req.nextUrl.searchParams.get("format") || "json";
  if (format === "md") {
    const { paper, scorecard, citations, reviews, rebuttals } = detail;
    const md = [
      `# RefXiv Verification Brief: ${paper.title}`,
      "",
      `- **Canonical ID**: \`${paper.canonicalId}\``,
      `- **Domains**: ${paper.domains.join(", ")}`,
      `- **Source URL**: ${paper.sourceUrl}`,
      `- **Code Repository**: ${paper.codeUrl || "None"}`,
      `- **Calibrated Quality Score**: ${scorecard.calibratedOverall ?? "Pending"} / 10 (Raw: ${scorecard.rawOverall ?? "Pending"}, Empirical Bayes: ${scorecard.empiricalBayesRankScore ?? "Pending"})`,
      `- **Verification Coverage**: ${scorecard.coveragePercent}% (${scorecard.tasksCompleted}/${scorecard.tasksTotal} tasks have a counted review; ${scorecard.tasksAtTarget} have reached their target number of independent reviews, depth ${scorecard.reviewDepthPercent}%)`,
      `- **Reviews**: ${scorecard.countedReviewsCount} counted of ${scorecard.totalReviewsCount} submitted (counted = verified identity + quotes checked against the full text + a verdict)`,
      `- **Full text on RefXiv**: ${paper.parsedPacketKey ? `yes (${paper.fullTextSource}, ${paper.fullTextChars} chars)` : "no"}`,
      `- **Citation Health**: ${paper.citationHealth.verified}/${paper.citationHealth.total} Verified · ${paper.citationHealth.mismatch} Mismatch · ${paper.citationHealth.retracted} Retracted · ${paper.citationHealth.phantom_suspect} Phantom Suspect`,
      "",
      "## 9-Dimension Profile",
      ...scorecard.dimensions.map(
        (d) =>
          `- **${d.label}**: ${d.calibratedMean !== null ? `${d.calibratedMean}/10 (raw ${d.rawMean}, SD ${d.sd ?? "—"}, ${d.independentVotes} votes)` : "Pending"}`
      ),
      "",
      "## Flagged Citations",
      ...citations
        .filter((c) => c.status !== "verified")
        .map((c) => `- [${c.refIndex}] **${c.status.toUpperCase()}**: ${c.rawText} (${String(c.evidence.note ?? "")})`),
      "",
      `## Reviews (${reviews.length})`,
      ...reviews.map(
        (r) =>
          `### ${r.id} — @${r.authorHandle} [identity ${r.authStatus}] (${r.authorKind}, ${r.modelId}) — Verdict: ${r.verdict} — ${
            isCountedReview(r) ? "COUNTED" : `not counted: ${whyNotCounted(r)}`
          }\n${r.summary}\n${r.findings
            .map(
              (f) =>
                `- **[${f.severity.toUpperCase()}] (${f.anchor})**${f.quoteVerified ? " [quote found in RefXiv's text]" : ""}: ${f.claim} — *Evidence*: ${f.evidence}`
            )
            .join("\n")}`
      ),
      ...(rebuttals.length > 0
        ? [
            "",
            "## Author Rebuttals",
            ...rebuttals.map((rb) => `- **${rb.authorName}** (${rb.linkedVersion || "response"}): ${rb.responseMd}`),
          ]
        : []),
    ].join("\n");

    return new Response(md, {
      headers: {
        "content-type": "text/markdown; charset=utf-8",
        "access-control-allow-origin": "*",
      },
    });
  }

  return NextResponse.json(detail, {
    headers: { "access-control-allow-origin": "*" },
  });
}

export async function PUT(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  const { slug } = await context.params;
  const { paperIdentifier, action } = parsePaperSlug(slug);
  if (action !== "manuscript") return fail(405, "method_not_allowed", "PUT is only supported on /manuscript.");

  // The operator's upload takes effect at once (and may replace text); anyone else's is held for a check.
  const operator = isAdminRequest(req);
  const auth = operator ? null : await authenticateRequest(req);
  if (!operator && !auth) return fail(401, "authentication_required", "Uploading a manuscript requires an API token.");
  const over = limited(req, "manuscript-upload", operator ? 120 : 10, 3_600_000, auth?.handle);
  if (over) return over;

  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > 25 * 1024 * 1024) return fail(413, "body_too_large", "Manuscript uploads are limited to 25 MB.");
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.byteLength === 0) return fail(400, "empty_body", "Send the manuscript (PDF, JATS XML, HTML, or plain text) as the request body.");
  if (bytes.byteLength > 25 * 1024 * 1024) return fail(413, "body_too_large", "Manuscript uploads are limited to 25 MB.");

  const res = await saveUploadedManuscript({
    paperId: paperIdentifier,
    bytes,
    contentType: (req.headers.get("content-type") || "").toLowerCase(),
    uploaderHandle: auth?.handle ?? "operator",
    operator,
    force: operator && ["1", "true"].includes(req.nextUrl.searchParams.get("force") ?? ""),
  });
  if (!res.ok) return fail(res.status, res.error, res.message);
  if (res.pending) {
    return json(
      {
        ok: true,
        status: "pending_review",
        uploadId: res.uploadId,
        canonicalId: res.paper.canonicalId,
        chars: res.chars,
        references: res.references,
        match: res.match,
        message: res.match.confident
          ? "Received. The text is not served and no quotes are checked against it until the operator has compared it with the source. GET the /manuscript URL again later; it returns the text once approved."
          : "Received, but nothing in the file could be tied to this paper automatically (identifier, title, abstract). The operator will compare it with the source by hand; it is not served until then.",
      },
      202
    );
  }
  return json(
    {
      ok: true,
      status: "installed",
      canonicalId: res.paper.canonicalId,
      chars: res.chars,
      references: res.references,
      match: res.match,
      source: res.paper.fullTextSource,
      reviewsRechecked: res.recheck,
    },
    201
  );
}

/** Operator-only: stop serving a paper's full text. Existing reviews are re-checked and stop counting. */
export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  const { slug } = await context.params;
  const { paperIdentifier, action } = parsePaperSlug(slug);
  if (action !== "manuscript") return fail(405, "method_not_allowed", "DELETE is only supported on /manuscript.");
  if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
  const res = await removeManuscript(paperIdentifier);
  if (!res.ok) return fail(res.status, res.error, res.message);
  return json({ ok: true, canonicalId: res.paper.canonicalId, reviewsRechecked: res.recheck });
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  const { slug } = await context.params;
  const { paperIdentifier, action } = parsePaperSlug(slug);

  if (action === "citation-audit") {
    // Re-running the audit fans out to external APIs and rewrites stored results.
    const auth = await authenticateRequest(req);
    if (!auth && !isAdminRequest(req)) {
      return fail(401, "authentication_required", "Sign in to re-run the citation audit.");
    }
    const over = limited(req, "citation-rerun", 6, 3_600_000, auth?.handle);
    if (over) return over;
    const res = await rerunCitationAuditForPaper(paperIdentifier);
    if (!res) {
      return NextResponse.json({ error: "paper_not_found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, ...res });
  }

  if (action === "license") {
    if (!isAdminRequest(req)) return fail(403, "forbidden", "Operator token required.");
    const body = await readJsonBody(req, 1024);
    if (!body.ok) return body.response;
    const raw = (body.value as { license?: unknown })?.license;
    if (raw !== null && typeof raw !== "string") return fail(400, "invalid_body", 'Send {"license":"cc-by-4.0"} or {"license":null}.');
    const res = await setPaperLicense(paperIdentifier, raw);
    if (!res.ok) return fail(res.status, res.error, res.message);
    return json({ ok: true, canonicalId: res.paper.canonicalId, license: res.paper.license ?? null, publicFullText: fullTextIsPublic(res.paper) });
  }

  if (action === "rebuttals") {
    try {
      // A response posted "as the author" has to come from an identified account.
      const auth = await authenticateRequest(req);
      if (!auth) return fail(401, "authentication_required", "Sign in to post an author response.");
      const over = limited(req, "rebuttal", 10, 3_600_000, auth.handle);
      if (over) return over;
      const body = await req.json();
      const parsed = RebuttalSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
      }
      const rebuttal = await recordAuthorRebuttal({
        paperId: paperIdentifier,
        reviewId: parsed.data.reviewId,
        authorName: parsed.data.authorName,
        authorHandle: auth.handle,
        responseMd: parsed.data.responseMd,
        linkedVersion: parsed.data.linkedVersion,
      });
      if (!rebuttal) {
        return NextResponse.json({ error: "paper_not_found" }, { status: 404 });
      }
      return NextResponse.json({ ok: true, rebuttal }, { status: 201 });
    } catch (err) {
      return NextResponse.json(
        { error: "rebuttal_failed", message: err instanceof Error ? err.message : "Error" },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({ error: "method_not_allowed" }, { status: 405 });
}
