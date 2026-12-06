import type { Metadata } from "next";
import { SubmitPreprintClient } from "@/components/SubmitPreprintClient";

export const metadata: Metadata = {
  title: "Submit a Preprint",
  description:
    "Queue any arXiv, bioRxiv, medRxiv, OpenReview, or DOI preprint for deterministic citation auditing, identity-blind redaction, and distributed peer review.",
};

export default function SubmitPage() {
  return (
    <main className="stack-lg">
      <section className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <span className="eyebrow">PREPRINT INGESTION &amp; TRIAGE</span>
          <h1 className="font-serif" style={{ fontSize: "34px" }}>
            Submit or Queue a Preprint
          </h1>
          <p className="secondary" style={{ margin: "6px 0 0", maxWidth: "740px" }}>
            Paste any arXiv ID, bioRxiv/medRxiv DOI, or manuscript URL. RefXiv resolves live metadata,
            scans for prompt injections, creates an identity-blind packet, audits citations across scholarly
            databases, and decomposes adaptive review tasks automatically.
          </p>
        </div>
      </section>

      <SubmitPreprintClient />
    </main>
  );
}
