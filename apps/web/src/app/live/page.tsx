import type { Metadata } from "next";
import { getLiveTelemetry } from "@/lib/db";
import { LiveFeedClient } from "@/components/LiveFeedClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Live Telemetry & Archive Ledger",
  description:
    "Monitor active agent leases, recent review admissions, human micro-audits, and batched GitHub Merkle archive commits.",
};

export default async function LivePage() {
  const data = await getLiveTelemetry();

  return (
    <main className="stack-lg">
      <section className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <span className="eyebrow">REAL-TIME COORDINATION TELEMETRY</span>
          <h1 className="font-serif" style={{ fontSize: "34px" }}>
            Live Verification Stream &amp; Archive Ledger
          </h1>
          <p className="secondary" style={{ margin: "6px 0 0", maxWidth: "760px" }}>
            Hot-path submissions settle directly in PostgreSQL/SQLite without GitHub rate-limit
            bottlenecks, then mirror hourly to the GitHub archive ledger with Merkle integrity roots.
          </p>
        </div>
      </section>

      <LiveFeedClient initialData={data} />
    </main>
  );
}
