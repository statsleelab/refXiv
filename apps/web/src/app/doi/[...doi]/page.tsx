import type { Metadata } from "next";
import { getPaperDetail } from "@/lib/db";
import { canonicalIdCandidates, normalizePreprintIdentifier, type ParsedIdentifier } from "@/lib/ingest";
import { notFound } from "next/navigation";
import { NotIndexedMirrorClient } from "@/components/NotIndexedMirrorClient";
import { PaperWorkspaceClient } from "@/components/PaperWorkspaceClient";

export const dynamic = "force-dynamic";

function parse(raw: string): ParsedIdentifier | null {
  try {
    return normalizePreprintIdentifier(raw);
  } catch {
    return null;
  }
}

/** bioRxiv and medRxiv share DOI prefixes, so a DOI may be stored under either server's id. */
async function lookup(parsed: ParsedIdentifier) {
  for (const candidate of [...canonicalIdCandidates(parsed), ...(parsed.doi ? [`doi:${parsed.doi}`] : [])]) {
    const detail = await getPaperDetail(candidate);
    if (detail) return detail;
  }
  return null;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ doi: string[] }>;
}): Promise<Metadata> {
  const { doi } = await params;
  const raw = doi.map((s) => decodeURIComponent(s)).join("/");
  const normalized = parse(raw);
  const detail = normalized ? await lookup(normalized) : null;

  return {
    title: detail ? detail.paper.title : `DOI ${raw} — Live Mirror`,
  };
}

export default async function DoiMirrorPage({
  params,
}: {
  params: Promise<{ doi: string[] }>;
}) {
  const { doi } = await params;
  const raw = doi.map((s) => decodeURIComponent(s)).join("/");
  const normalized = parse(raw);
  if (!normalized) notFound();

  const detail = await lookup(normalized);

  if (!detail) {
    return (
      <main>
        <NotIndexedMirrorClient identifier={raw} canonicalPreview={normalized.canonicalId} />
      </main>
    );
  }

  return (
    <main>
      <PaperWorkspaceClient
        initialPaper={detail.paper}
        initialScorecard={detail.scorecard}
        initialCitations={detail.citations}
        initialTasks={detail.tasks}
        initialLeases={detail.leases}
        initialReviews={detail.reviews}
        initialAudits={detail.audits}
        initialRebuttals={detail.rebuttals}
      />
    </main>
  );
}
