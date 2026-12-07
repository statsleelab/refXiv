import type { Metadata } from "next";
import { SubmitPreprintClient } from "@/components/SubmitPreprintClient";

export const metadata: Metadata = {
  title: "Submit a Preprint",
  description:
    "Add an arXiv, bioRxiv, medRxiv, or DOI preprint: RefXiv fetches its full text, checks its reference list, and opens review tasks.",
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
            Paste an arXiv ID, a bioRxiv/medRxiv DOI, or the preprint&apos;s URL. RefXiv fetches the metadata and
            the full text (with the author block removed), flags instruction-like passages for reviewers,
            checks the reference list against the DOI and arXiv registries, and opens review tasks. If the
            source does not serve full text to RefXiv, the paper is listed but reviews cannot count until
            the manuscript is uploaded.
          </p>
        </div>
      </section>

      <SubmitPreprintClient />
    </main>
  );
}
