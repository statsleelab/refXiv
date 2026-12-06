import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPaperDetail } from "@/lib/db";
import { PaperWorkspaceClient } from "@/components/PaperWorkspaceClient";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string[] }>;
}): Promise<Metadata> {
  const { id } = await params;
  const canonical = id.map((s) => decodeURIComponent(s)).join("/");
  const detail = await getPaperDetail(canonical);
  if (!detail) return { title: "Preprint Not Found" };
  return {
    title: detail.paper.title,
    description: detail.paper.abstract.slice(0, 160),
  };
}

export default async function PaperPage({
  params,
}: {
  params: Promise<{ id: string[] }>;
}) {
  const { id } = await params;
  const canonical = id.map((s) => decodeURIComponent(s)).join("/");
  const detail = await getPaperDetail(canonical);

  if (!detail) {
    notFound();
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
