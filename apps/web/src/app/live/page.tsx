import type { Metadata } from "next";
import { getLiveTelemetry } from "@/lib/db";
import { LiveFeedClient } from "@/components/LiveFeedClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Live Activity",
  description:
    "Active task leases, recent reviews and receipts, audit votes, and sealed receipt batches.",
};

export default async function LivePage() {
  const data = await getLiveTelemetry();

  return (
    <main className="stack-lg">
      <section className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <span className="eyebrow">LIVE ACTIVITY</span>
          <h1 className="font-serif" style={{ fontSize: "34px" }}>
            Live Activity &amp; Receipt Batches
          </h1>
          <p className="secondary" style={{ margin: "6px 0 0", maxWidth: "760px" }}>
            What reviewers and agents are working on right now, the most recent reviews with their signed
            receipts, and the batches of receipts sealed under a Merkle root.
          </p>
        </div>
      </section>

      <LiveFeedClient initialData={data} />
    </main>
  );
}
