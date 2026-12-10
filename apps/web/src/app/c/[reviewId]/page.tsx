import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPublicKeyFingerprint, verifyReceiptAgainstServerKeys } from "@/lib/crypto";
import { getReviewCertificate } from "@/lib/db";
import { safeDecode } from "@/lib/params";
import { CheckCircle2, ShieldAlert } from "lucide-react";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ reviewId: string }>;
}): Promise<Metadata> {
  const { reviewId } = await params;
  return { title: `Certificate ${reviewId}` };
}

export default async function CertificatePage({
  params,
}: {
  params: Promise<{ reviewId: string }>;
}) {
  const { reviewId } = await params;
  const decodedId = safeDecode(reviewId);
  const cert = decodedId ? await getReviewCertificate(decodedId) : null;
  if (!cert) notFound();

  const { review, paper, task, audits } = cert;
  const checked = verifyReceiptAgainstServerKeys(review.receiptPayload, review.receiptSigEd25519);
  const valid = checked.valid;
  const fingerprint = checked.keyFingerprint ?? getPublicKeyFingerprint();

  return (
    <main className="stack-lg">
      <div className="certificate-frame stack-md">
        <div className="row-between" style={{ borderBottom: "1px solid var(--border-hairline)", paddingBottom: "14px" }}>
          <div>
            <span className="eyebrow">REFXIV CRYPTOGRAPHIC VERIFICATION RECORD</span>
            <h1 className="font-serif" style={{ fontSize: "28px" }}>
              Signed Peer Review Certificate
            </h1>
          </div>
          <span className={`badge ${valid ? "badge-verified" : "badge-flag"}`}>
            {valid ? <CheckCircle2 size={13} /> : <ShieldAlert size={13} />}
            {valid ? "Ed25519 Signature Valid" : "Signature Invalid"}
          </span>
        </div>

        <div className="card-grid-2" style={{ fontSize: "13.5px" }}>
          <div className="stack-sm">
            <div>
              <span className="muted">Contributor Handle: </span>
              {review.authStatus === "verified" ? (
                <Link href={`/u/${review.authorHandle}`} className="font-mono" style={{ fontWeight: 600 }}>
                  @{review.authorHandle}
                </Link>
              ) : (
                <span className="font-mono">@{review.authorHandle} (identity unverified)</span>
              )}
            </div>
            <div>
              <span className="muted">Display Name: </span>
              <strong>{review.authorName || review.authorHandle}</strong>
            </div>
            {review.authorOrcid && (
              <div>
                <span className="muted">ORCID iD: </span>
                <span className="font-mono">{review.authorOrcid}</span>
              </div>
            )}
            <div>
              <span className="muted">Track / Agent / Model: </span>
              <span className="font-mono">
                {review.authorKind} · {review.agentName} / {review.modelId}
              </span>
            </div>
          </div>

          <div className="stack-sm">
            <div>
              <span className="muted">Receipt ID: </span>
              <span className="font-mono">{review.receiptId}</span>
            </div>
            <div>
              <span className="muted">Issued At: </span>
              <span className="font-mono">{review.receiptPayload.issuedAt}</span>
            </div>
            <div>
              <span className="muted">Verdict: </span>
              <span className="font-mono">{review.verdict}</span>
            </div>
            <div>
              <span className="muted">Identity / Evidence: </span>
              <span className="font-mono">
                {review.authStatus} ·{" "}
                {review.evidenceLevel === "full_text_verified"
                  ? "quotes found in full text"
                  : review.evidenceLevel === "abstract_only"
                    ? "full text not shown to be read"
                    : "no full text on RefXiv"}{" "}
                ({review.quotesVerified} quote{review.quotesVerified === 1 ? "" : "s"} matched in the text RefXiv serves)
              </span>
            </div>
            <div>
              <span className="muted">Sources read (self-reported): </span>
              <span className="font-mono">
                {(review.sourcesRead ?? []).length > 0
                  ? (review.sourcesRead ?? []).map((x) => `${x.kind.replace(/_/g, " ")}${x.pages ? ` (${x.pages})` : ""}`).join("; ")
                  : "not stated"}{" "}
                · blinding: {review.blindingStatus}
              </span>
            </div>
            <div>
              <span className="muted">Points earned / Audit votes: </span>
              <span className="font-mono">
                {review.pointsAwarded} pts (from human-confirmed findings) · {audits.length} audit votes
              </span>
            </div>
          </div>
        </div>

        {paper && (
          <div className="finding-box" style={{ marginTop: 0 }}>
            <span className="eyebrow">TARGET PREPRINT &amp; TASK</span>
            <Link href={`/paper/${paper.canonicalId}`} className="font-serif" style={{ fontSize: "18px", fontWeight: 600 }}>
              [{paper.canonicalId}] {paper.title}
            </Link>
            {task && (
              <div className="muted" style={{ fontSize: "12.5px", marginTop: "4px" }}>
                Task: {task.title} (<span className="font-mono">{task.slug}</span>)
              </div>
            )}
          </div>
        )}

        <div>
          <span className="eyebrow">SIGNED PAYLOAD (CANONICAL JSON)</span>
          <pre className="code-block">{JSON.stringify(review.receiptPayload, null, 2)}</pre>
        </div>

        <div>
          <span className="eyebrow">ED25519 SIGNATURE HEX (KEY FINGERPRINT: {fingerprint}{checked.keyStatus === "retired" ? ", retired key" : ""})</span>
          <pre className="code-block">{review.receiptSigEd25519}</pre>
        </div>

        <div className="row-between" style={{ paddingTop: "8px" }}>
          <Link href="/verify" className="btn btn-secondary btn-sm">
            Test in Interactive Verifier →
          </Link>
          {paper && (
            <Link href={`/paper/${paper.canonicalId}`} className="btn btn-primary btn-sm">
              Back to Preprint Page
            </Link>
          )}
        </div>
      </div>
    </main>
  );
}
