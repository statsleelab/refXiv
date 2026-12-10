import type { Metadata } from "next";
import { loadPaperDetail, paperMetadata } from "@/lib/paperPage";
import { decodePathSegments } from "@/lib/params";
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
    const detail = await loadPaperDetail(candidate);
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
  const raw = decodePathSegments(doi);
  const normalized = raw ? parse(raw) : null;
  if (!normalized) return { title: "Preprint Not Found" };
  const detail = await lookup(normalized);
  return detail ? paperMetadata(detail) : { title: `DOI ${raw} — not on RefXiv yet`, robots: { index: false } };
}

export default async function DoiMirrorPage({
  params,
}: {
  params: Promise<{ doi: string[] }>;
}) {
  const { doi } = await params;
  const raw = decodePathSegments(doi);
  const normalized = raw ? parse(raw) : null;
  if (!raw || !normalized) notFound();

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
