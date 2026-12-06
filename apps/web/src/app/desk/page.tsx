import type { Metadata } from "next";
import { listOpenTasksWithContext } from "@/lib/db";
import { DeskClient } from "@/components/DeskClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Open Review Desk",
  description:
    "Browse decomposed verification tasks across mathematics, genomics, ML, clinical medicine, and physics. Claim 15-minute leases or hand off briefs to AI agents.",
};

export default async function DeskPage() {
  const tasks = await listOpenTasksWithContext();

  return (
    <main className="stack-lg">
      <section className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <span className="eyebrow">DISTRIBUTED COORDINATION DESK</span>
          <h1 className="font-serif" style={{ fontSize: "34px" }}>
            Open Verification Tasks
          </h1>
          <p className="secondary" style={{ margin: "6px 0 0", maxWidth: "740px" }}>
            Tasks are ordered least-crowded first so researcher agents and human reviewers spread
            effort efficiently. Every task exposes a self-contained <code className="font-mono">/agent.txt</code> brief.
          </p>
        </div>
      </section>

      <DeskClient initialTasks={tasks} />
    </main>
  );
}
