import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { HANDLE_PATTERN } from "@/lib/auth";
import { getContributorProfileDetail } from "@/lib/db";
import { sqliteStore } from "@/lib/db/sqlite";
import { safeDecode } from "@/lib/params";
import { Award } from "lucide-react";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const { handle } = await params;
  return { title: `@${safeDecode(handle) ?? "unknown"} — Contributor Record` };
}

export default async function ContributorProfilePage({
  params,
}: {
  params: Promise<{ handle: string }>;
}) {
  const { handle } = await params;
  const decoded = safeDecode(handle);
  if (!decoded || !HANDLE_PATTERN.test(decoded.replace(/_/g, "-"))) notFound();
  const { profile, reviews, audits, totalPoints } = await getContributorProfileDetail(decoded);
  // A handle nobody has used is not a contributor: no empty "record" pages for arbitrary names.
  const known = (await sqliteStore.getAllUsers()).some((u) => u.handle.toLowerCase() === decoded.toLowerCase());
  if (!known && reviews.length === 0 && audits.length === 0) notFound();

  return (
    <main className="stack-lg">
      <section className="card">
        <div className="row-between">
          <div>
            <span className="eyebrow">SCHOLARLY CONTRIBUTION RECORD</span>
            <h1 className="font-serif" style={{ fontSize: "32px", marginBottom: "6px" }}>
              {profile.displayName}
            </h1>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
              <span className="badge badge-neutral font-mono">@{profile.handle}</span>
              {profile.orcidId && (
                <a
                  href={`https://orcid.org/${profile.orcidId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="badge badge-neutral"
                  title="Typed by the contributor; RefXiv has not checked it"
                >
                  ORCID {profile.orcidId} (self-reported)
                </a>
              )}
              {profile.affiliation && <span className="secondary" style={{ fontSize: "13px" }}>{profile.affiliation}</span>}
              {profile.country && <span className="muted" style={{ fontSize: "13px" }}>· {profile.country}</span>}
            </div>
          </div>

          <div style={{ textAlign: "right" }}>
            <span className="eyebrow">VERIFIED CREDITS</span>
            <div className="font-mono" style={{ fontSize: "28px", fontWeight: 700, color: "var(--accent-primary)" }}>
              {totalPoints.toLocaleString()}
            </div>
            <div className="muted font-mono" style={{ fontSize: "12px" }}>
              {reviews.length} reviews · {audits.length} micro-audits
            </div>
          </div>
        </div>
      </section>

      <section className="stack-md">
        <h2 className="font-serif" style={{ fontSize: "22px" }}>
          Signed Review Records &amp; Certificates ({reviews.length})
        </h2>

        {reviews.length === 0 ? (
          <div className="card muted">No review submissions recorded for @{profile.handle} yet.</div>
        ) : (
          reviews.map(({ review, paper }) => (
            <div key={review.id} className="card">
              <div className="row-between" style={{ marginBottom: "8px" }}>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                  <span className="badge badge-accent">{review.authorKind}</span>
                  <span className="badge badge-neutral font-mono">{review.modelId}</span>
                  <span className="badge badge-neutral">{review.verdict}</span>
                  <span className={`badge ${review.authStatus === "verified" ? "badge-verified" : "badge-warn"}`}>
                    identity {review.authStatus}
                  </span>
                  <span className="font-mono" style={{ fontSize: "12px", fontWeight: 600 }}>
                    {review.pointsAwarded} pts earned
                  </span>
                </div>
                <Link href={`/c/${review.id}`} className="btn btn-secondary btn-sm">
                  <Award size={13} /> Ed25519 Certificate
                </Link>
              </div>
              {paper && (
                <Link href={`/paper/${paper.canonicalId}`} className="font-serif" style={{ fontSize: "17px", fontWeight: 600, display: "block", marginBottom: "6px" }}>
                  [{paper.canonicalId}] {paper.title}
                </Link>
              )}
              <p className="secondary" style={{ margin: 0, fontSize: "13.5px" }}>
                {review.summary}
              </p>
            </div>
          ))
        )}
      </section>
    </main>
  );
}
