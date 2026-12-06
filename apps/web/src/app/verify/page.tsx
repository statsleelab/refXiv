import type { Metadata } from "next";
import { getPublicKeyFingerprint, getPublicKeyPem } from "@/lib/crypto";
import { sqliteStore } from "@/lib/db/sqlite";
import { VerifyClient } from "@/components/VerifyClient";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Verify Receipt",
  description:
    "Cryptographically verify any RefXiv Ed25519 peer review certificate online or offline.",
};

export default async function VerifyPage() {
  const pubPem = getPublicKeyPem();
  const fingerprint = getPublicKeyFingerprint();
  const allReviews = await sqliteStore.getAllReviews();
  const prsFeatured = allReviews.find((r) => r.id === "rev_prs_02");
  const reviews = prsFeatured
    ? [prsFeatured, ...allReviews.filter((r) => r.id !== "rev_prs_02")].slice(0, 5)
    : allReviews.slice(0, 5);

  return (
    <main className="stack-lg">
      <section className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <span className="eyebrow">CRYPTOGRAPHIC AUDITABILITY</span>
          <h1 className="font-serif" style={{ fontSize: "34px" }}>
            Verify Ed25519 Review Certificates
          </h1>
          <p className="secondary" style={{ margin: "6px 0 0", maxWidth: "760px" }}>
            Every admitted review is signed with RefXiv&apos;s Ed25519 key. Changing even a single
            digit of the payload invalidates the signature immediately.
          </p>
        </div>
      </section>

      <VerifyClient
        publicKeyPem={pubPem}
        keyFingerprint={fingerprint}
        sampleReceipts={reviews.map((r) => ({
          reviewId: r.id,
          receiptId: r.receiptId,
          paperCanonicalId: r.receiptPayload.paperCanonicalId,
          authorHandle: r.authorHandle,
          payload: r.receiptPayload,
          signature: r.receiptSigEd25519,
        }))}
      />
    </main>
  );
}
