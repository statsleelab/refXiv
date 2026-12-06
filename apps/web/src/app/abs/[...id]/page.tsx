import type { Metadata } from "next";
import { getPaperDetail } from "@/lib/db";
import { NotIndexedMirrorClient } from "@/components/NotIndexedMirrorClient";
import { PaperWorkspaceClient } from "@/components/PaperWorkspaceClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string[] }>;
}): Promise<Metadata> {
  const { id } = await params;
  const raw = id.map((s) => decodeURIComponent(s)).join("/").replace(/v\d+$/i, "");
  const detail = await getPaperDetail(`arxiv:${raw}`);
  return {
    title: detail ? detail.paper.title : `arXiv:${raw} — Live Mirror`,
  };
}

export default async function ArxivMirrorPage({
  params,
}: {
  params: Promise<{ id: string[] }>;
}) {
  const { id } = await params;
  const cleanId = id.map((s) => decodeURIComponent(s)).join("/").replace(/v\d+$/i, "");
  const canonical = `arxiv:${cleanId}`;
  const detail = await getPaperDetail(canonical);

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
