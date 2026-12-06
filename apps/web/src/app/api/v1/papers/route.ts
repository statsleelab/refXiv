import { getAllPapersWithScorecards, ingestAndSavePaper } from "@/lib/db";
import { IngestPaperSchema } from "@/lib/schema";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const rows = await getAllPapersWithScorecards({
    view: (sp.get("view") as "top" | "repro" | "debated" | "trending" | "flagged" | "all") || "all",
    domain: sp.get("domain") || undefined,
    query: sp.get("q") || undefined,
  });
  return NextResponse.json(
    {
      count: rows.length,
      papers: rows.map((r) => ({
        canonicalId: r.paper.canonicalId,
        id: r.paper.id,
        title: r.paper.title,
        domains: r.paper.domains,
        status: r.paper.status,
        publishedAt: r.paper.publishedAt,
        codeUrl: r.paper.codeUrl,
        citationHealth: r.paper.citationHealth,
        calibratedOverall: r.scorecard.calibratedOverall,
        rawOverall: r.scorecard.rawOverall,
        empiricalBayesRankScore: r.scorecard.empiricalBayesRankScore,
        coveragePercent: r.scorecard.coveragePercent,
        independentModelFamilies: r.scorecard.independentModelFamilies,
        humanReviewsCount: r.scorecard.humanReviewsCount,
        eligibleForRanking: r.scorecard.eligibleForRanking,
      })),
    },
    { headers: { "access-control-allow-origin": "*" } }
  );
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = IngestPaperSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "validation_error", issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const result = await ingestAndSavePaper({
      identifier: parsed.data.identifier,
      codeUrl: parsed.data.codeUrl,
      domains: parsed.data.domains,
    });

    return NextResponse.json(
      {
        ok: true,
        alreadyExisted: result.alreadyExisted,
        canonicalId: result.paper.canonicalId,
        paper: result.paper,
        citationsAudited: result.citationsCount,
        tasksGenerated: result.tasksCount,
        url: `/paper/${result.paper.canonicalId}`,
      },
      { status: result.alreadyExisted ? 200 : 201 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: "ingest_failed", message: err instanceof Error ? err.message : "Failed to ingest preprint" },
      { status: 500 }
    );
  }
}
