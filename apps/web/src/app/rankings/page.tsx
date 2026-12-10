import type { Metadata } from "next";
import { getAllPapersWithScorecards } from "@/lib/db";
import { RankingsClient } from "@/components/RankingsClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Preprint Rankings",
  description:
    "Explore preprints ranked by calibrated Empirical Bayes scores, verification coverage, reproducibility, reviewer disagreement, and deterministic citation integrity.",
};

export default async function RankingsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; view?: string }>;
}) {
  const sp = await searchParams;
  const rows = await getAllPapersWithScorecards({ view: "all" });
  const allowedViews = ["top", "repro", "debated", "trending", "flagged", "all"];
  // A keyword search with no view named looks through every preprint, not only the eligible ones.
  const initialView = (allowedViews.includes(sp.view || "") ? sp.view : sp.q ? "all" : "top") as
    | "top"
    | "repro"
    | "debated"
    | "trending"
    | "flagged"
    | "all";

  return (
    <main className="stack-lg">
      <section className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <span className="eyebrow">CALIBRATED SCIENTIFIC LEADERBOARD</span>
          <h1 className="font-serif" style={{ fontSize: "34px" }}>
            Preprint Rankings &amp; Verification Index
          </h1>
          <p className="secondary" style={{ margin: "6px 0 0", maxWidth: "740px" }}>
            Quality scores are bias-calibrated across model families and shrunk toward the field prior
            using independent reviewer counts. Verification coverage is tracked strictly separately.
          </p>
        </div>
      </section>

      {/* Keyed on the URL's search so a new header search remounts the list with that query. */}
      <RankingsClient
        key={`${initialView}|${sp.q || ""}`}
        initialRows={rows}
        initialQuery={sp.q || ""}
        initialView={initialView}
      />
    </main>
  );
}
