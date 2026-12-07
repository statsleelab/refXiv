import { getAllPapersWithScorecards, ingestAndSavePaper } from "@/lib/db";
import { fail, json, limited, preflight, readJsonBody, resolveCaller } from "@/lib/http";
import { IngestError } from "@/lib/ingest";
import { IngestPaperSchema } from "@/lib/schema";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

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
        countedReviewsCount: r.scorecard.countedReviewsCount,
        totalReviewsCount: r.scorecard.totalReviewsCount,
        fullTextAvailable: r.scorecard.fullTextAvailable,
        independentModelFamilies: r.scorecard.independentModelFamilies,
        humanReviewsCount: r.scorecard.humanReviewsCount,
        eligibleForRanking: r.scorecard.eligibleForRanking,
      })),
    },
    { headers: { "access-control-allow-origin": "*" } }
  );
}

export async function POST(req: NextRequest) {
  const { auth, denied } = await resolveCaller(req);
  if (denied) return denied;
  // Ingestion calls several external services, so it is the most expensive public write.
  const over = limited(req, auth ? "ingest-verified" : "ingest-unverified", auth ? 60 : 10, 3_600_000, auth?.handle);
  if (over) return over;

  const body = await readJsonBody(req, 8192);
  if (!body.ok) return body.response;
  const parsed = IngestPaperSchema.safeParse(body.value);
  if (!parsed.success) {
    return json({ error: "validation_error", issues: parsed.error.issues }, 400);
  }

  try {
    const result = await ingestAndSavePaper({
      identifier: parsed.data.identifier,
      codeUrl: parsed.data.codeUrl,
      domains: parsed.data.domains,
    });

    return json(
      {
        ok: true,
        alreadyExisted: result.alreadyExisted,
        canonicalId: result.paper.canonicalId,
        paper: result.paper,
        fullText: result.paper.parsedPacketKey
          ? { available: true, source: result.paper.fullTextSource, chars: result.paper.fullTextChars }
          : {
              available: false,
              note: "The source did not serve full text to RefXiv. Reviews cannot count until a verified contributor uploads the manuscript (PUT /api/v1/papers/<id>/manuscript).",
            },
        citationsAudited: result.citationsCount,
        tasksGenerated: result.tasksCount,
        url: `/paper/${result.paper.canonicalId}`,
      },
      result.alreadyExisted ? 200 : 201
    );
  } catch (err) {
    if (err instanceof IngestError) {
      return fail(err.httpStatus, err.code, err.message);
    }
    return fail(500, "ingest_failed", err instanceof Error ? err.message : "Failed to ingest preprint");
  }
}
