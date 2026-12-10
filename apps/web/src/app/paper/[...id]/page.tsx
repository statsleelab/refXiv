import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { loadPaperDetail, paperMetadata } from "@/lib/paperPage";
import { decodePathSegments } from "@/lib/params";
import { PaperWorkspaceClient } from "@/components/PaperWorkspaceClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string[] }>;
}): Promise<Metadata> {
  const { id } = await params;
  const canonical = decodePathSegments(id);
  const detail = canonical ? await loadPaperDetail(canonical) : null;
  if (!detail) return { title: "Preprint Not Found" };
  return paperMetadata(detail);
}

export default async function PaperPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string[] }>;
  searchParams: Promise<{ task?: string | string[] }>;
}) {
  const { id } = await params;
  const canonical = decodePathSegments(id);
  const detail = canonical ? await loadPaperDetail(canonical) : null;

  if (!detail) {
    notFound();
  }

  // /paper/<id>?task=<slug> opens the review form on that task (the desk links here after a claim).
  const { task } = await searchParams;
  const taskSlug = typeof task === "string" && detail.tasks.some((t) => t.slug === task) ? task : undefined;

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
        initialTaskSlug={taskSlug}
      />
    </main>
  );
}
