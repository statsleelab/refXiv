import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { loadPaperDetail, paperMetadata } from "@/lib/paperPage";
import { ARXIV_ID_PATTERN, decodePathSegments } from "@/lib/params";
import { NotIndexedMirrorClient } from "@/components/NotIndexedMirrorClient";
import { PaperWorkspaceClient } from "@/components/PaperWorkspaceClient";

export const dynamic = "force-dynamic";

function arxivIdFromPath(parts: string[]): string | null {
  const id = decodePathSegments(parts)?.replace(/v\d+$/i, "") ?? null;
  return id && ARXIV_ID_PATTERN.test(id) ? id : null;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string[] }>;
}): Promise<Metadata> {
  const { id } = await params;
  const raw = arxivIdFromPath(id);
  if (!raw) return { title: "Preprint Not Found" };
  const detail = await loadPaperDetail(`arxiv:${raw}`);
  return detail ? paperMetadata(detail) : { title: `arXiv:${raw} — not on RefXiv yet`, robots: { index: false } };
}

export default async function ArxivMirrorPage({
  params,
}: {
  params: Promise<{ id: string[] }>;
}) {
  const { id } = await params;
  const cleanId = arxivIdFromPath(id);
  // Anything that is not shaped like an arXiv id is a wrong address, not a paper to offer for ingestion.
  if (!cleanId) notFound();
  const canonical = `arxiv:${cleanId}`;
  const detail = await loadPaperDetail(canonical);

  if (!detail) {
    return (
      <main>
        <NotIndexedMirrorClient identifier={cleanId} canonicalPreview={canonical} />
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
