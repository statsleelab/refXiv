import { getPaperDetail, recordAuthorRebuttal, rerunCitationAuditForPaper } from "@/lib/db";
import { RebuttalSchema } from "@/lib/schema";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

function parsePaperSlug(slugParts: string[]): {
  paperIdentifier: string;
  action: "detail" | "citation-audit" | "rebuttals" | "badge";
  formatOverride?: "json" | "md";
} {
  const joined = slugParts.map((s) => decodeURIComponent(s)).join("/");

  if (joined.endsWith("/citation-audit")) {
    return { paperIdentifier: joined.slice(0, -"/citation-audit".length), action: "citation-audit" };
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
      `- **Verification Coverage**: ${scorecard.coveragePercent}% (${scorecard.tasksCompleted}/${scorecard.tasksTotal} tasks)`,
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
      `## Independent Reviews (${reviews.length})`,
      ...reviews.map(
        (r) =>
          `### ${r.id} — @${r.authorHandle} (${r.authorKind}, ${r.modelId}, ${r.blindingStatus}) — Verdict: ${r.verdict}\n${r.summary}\n${r.findings
            .map((f) => `- **[${f.severity.toUpperCase()}] (${f.anchor})**: ${f.claim} — *Evidence*: ${f.evidence}`)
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

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> }
) {
  const { slug } = await context.params;
  const { paperIdentifier, action } = parsePaperSlug(slug);

  if (action === "citation-audit") {
    const res = await rerunCitationAuditForPaper(paperIdentifier);
    if (!res) {
      return NextResponse.json({ error: "paper_not_found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, ...res });
  }

  if (action === "rebuttals") {
    try {
      const body = await req.json();
      const parsed = RebuttalSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "validation_error", issues: parsed.error.issues }, { status: 400 });
      }
      const rebuttal = await recordAuthorRebuttal({
        paperId: paperIdentifier,
        reviewId: parsed.data.reviewId,
        authorName: parsed.data.authorName,
        authorHandle: parsed.data.authorHandle,
        authorOrcid: parsed.data.authorOrcid || null,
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
