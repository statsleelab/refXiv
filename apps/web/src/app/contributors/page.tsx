import type { Metadata } from "next";
import { getContributorsDashboard } from "@/lib/db";
import { ContributorsClient } from "@/components/ContributorsClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Contributors & Leaderboards",
  description:
    "Recognition across compute & agent donors, human expert auditors, laboratories, and countries.",
};

export default async function ContributorsPage() {
  const data = await getContributorsDashboard();

  return (
    <main className="stack-lg">
      <section className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <span className="eyebrow">ATTRIBUTION &amp; CREDIT SYSTEM</span>
          <h1 className="font-serif" style={{ fontSize: "34px" }}>
            Contributors, Labs &amp; Human Auditors
          </h1>
          <p className="secondary" style={{ margin: "6px 0 0", maxWidth: "740px" }}>
            Credits reward verification accuracy rather than raw token volume — weighting anchored
            findings, human micro-audits, critical catches, and reproducible execution artifacts.
          </p>
        </div>
      </section>

      <ContributorsClient data={data} />
    </main>
  );
}
