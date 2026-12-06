import type { Metadata } from "next";
import { getPaperDetail } from "@/lib/db";
import { normalizePreprintIdentifier } from "@/lib/ingest";
import { NotIndexedMirrorClient } from "@/components/NotIndexedMirrorClient";
import { PaperWorkspaceClient } from "@/components/PaperWorkspaceClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ doi: string[] }>;
}): Promise<Metadata> {
  const { doi } = await params;
  const raw = doi.map((s) => decodeURIComponent(s)).join("/");
  const normalized = normalizePreprintIdentifier(raw);
  const detail =
    (await getPaperDetail(normalized.canonicalId)) ||
    (await getPaperDetail(`biorxiv:${raw}`)) ||
    (await getPaperDetail(`medrxiv:${raw}`)) ||
    (await getPaperDetail(`doi:${raw}`));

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
  const normalized = normalizePreprintIdentifier(raw);

  const detail =
    (await getPaperDetail(normalized.canonicalId)) ||
    (await getPaperDetail(`biorxiv:${raw}`)) ||
    (await getPaperDetail(`medrxiv:${raw}`)) ||
    (await getPaperDetail(`doi:${raw}`));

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
