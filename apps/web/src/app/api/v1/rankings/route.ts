import { getAllPapersWithScorecards } from "@/lib/db";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const view = (sp.get("view") as "top" | "repro" | "debated" | "trending" | "flagged" | "all") || "top";
  const domain = sp.get("domain") || undefined;
  const query = sp.get("q") || undefined;
  const minCoverage = sp.get("minCoverage") ? Number(sp.get("minCoverage")) : undefined;
  const humanAuditedOnly = sp.get("humanAudited") === "true";
  const citationCleanOnly = sp.get("citationClean") === "true";
  const codeOnly = sp.get("codeOnly") === "true";

  const rows = await getAllPapersWithScorecards({
    view,
    domain,
    query,
    minCoverage,
    humanAuditedOnly,
    citationCleanOnly,
    codeOnly,
  });

  return NextResponse.json(
    {
      view,
      count: rows.length,
      rankings: rows,
    },
    { headers: { "access-control-allow-origin": "*" } }
  );
}
