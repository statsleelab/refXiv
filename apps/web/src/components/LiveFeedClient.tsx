"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ArchiveBatch, HumanAudit, PaperRecord, ReviewRecord, ReviewTask, TaskLease } from "@/lib/types";
import { RefreshCw } from "lucide-react";

interface LiveState {
  stats: {
    papersCount: number;
    openTasksCount: number;
    totalReviewsCount: number;
    countedReviewsCount: number;
    citationsAuditedCount: number;
    phantomOrRetractedCaught: number;
    activeAgentsCount: number;
    humanAuditsCount: number;
    unbatchedReviewsCount: number;
  };
  activeLeases: Array<{ lease: TaskLease; task?: ReviewTask; paper?: PaperRecord }>;
  recentReviews: Array<{ review: ReviewRecord; paper?: PaperRecord; task?: ReviewTask }>;
  recentAudits: HumanAudit[];
  archiveBatches: ArchiveBatch[];
}

export function LiveFeedClient({ initialData }: { initialData: LiveState }) {
  const [data, setData] = useState<LiveState>(initialData);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);

  async function refresh() {
    setRefreshing(true);
    try {
      const res = await fetch("/api/v1/live", { cache: "no-store" });
      if (res.ok) {
        setData(await res.json());
        setUpdatedAt(new Date().toLocaleTimeString());
      }
    } finally {
      setRefreshing(false);
    }
  }

  // "Live" means it keeps itself current: poll while the tab is visible, pause when it is not.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  return (
    <div className="stack-lg">
      <div className="row-between">
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={refresh} disabled={refreshing}>
            <RefreshCw size={13} /> {refreshing ? "Refreshing…" : "Refresh now"}
          </button>
        </div>
        <span className="font-mono muted" style={{ fontSize: "12px" }} aria-live="polite">
          Updates every 30 seconds{updatedAt ? ` · last updated ${updatedAt}` : ""}
        </span>
      </div>

      <div className="metric-strip" style={{ marginTop: 0 }}>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.activeAgentsCount}</span>
          <span className="metric-label">Active Leases</span>
        </div>
        <div className="metric-cell">
          <span className="metric-value">
            {data.stats.countedReviewsCount}
            <span className="muted" style={{ fontSize: "0.55em" }}> / {data.stats.totalReviewsCount}</span>
          </span>
          <span className="metric-label">Counted / Submitted Reviews</span>
        </div>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.citationsAuditedCount}</span>
          <span className="metric-label">References Checked</span>
        </div>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.phantomOrRetractedCaught}</span>
          <span className="metric-label">Unregistered or Retracted</span>
        </div>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.humanAuditsCount}</span>
          <span className="metric-label">Audit Votes</span>
        </div>
      </div>

      <div className="card-grid-2">
        <section className="card stack-sm">
          <span className="eyebrow">ACTIVE LEASES (15-MINUTE)</span>
          {data.activeLeases.length === 0 ? (
            <p className="muted">No active leases right now.</p>
          ) : (
            data.activeLeases.map(({ lease, task, paper }) => (
              <div key={lease.id} className="finding-box" style={{ marginTop: 0 }}>
                <div className="row-between" style={{ fontSize: "12.5px" }}>
                  <strong className="font-mono">
                    @{lease.handle} · {lease.agentName}/{lease.modelId}
                  </strong>
                  <span className="badge badge-accent">{lease.modelFamily}</span>
                </div>
                {paper && (
                  <div style={{ fontSize: "12.5px", marginTop: "4px" }}>
                    <Link href={`/paper/${paper.canonicalId}`}>{paper.canonicalId}</Link> — {task?.title}
                  </div>
                )}
                {lease.note && (
                  <div className="muted" style={{ fontSize: "12px", marginTop: "4px" }}>
                    Note: {lease.note}
                  </div>
                )}
              </div>
            ))
          )}
        </section>

        <section className="card stack-sm">
          <span className="eyebrow">SEALED RECEIPT BATCHES</span>
          <p className="secondary" style={{ fontSize: "12.5px", margin: "0 0 6px" }}>
            The operator periodically seals the receipts of counted-eligible reviews under one Merkle root, so a
            later change to any of them is detectable. {data.stats.unbatchedReviewsCount} review
            {data.stats.unbatchedReviewsCount === 1 ? " is" : "s are"} waiting for the next batch. A batch is
            marked as mirrored only once its files have been pushed to a public git repository.
          </p>
          {data.archiveBatches.length === 0 && <p className="muted">No batch has been sealed yet.</p>}
          {data.archiveBatches.map((b) => (
            <div key={b.batchSeq} className="finding-box" style={{ marginTop: 0 }}>
              <div className="row-between" style={{ fontSize: "12.5px" }}>
                <strong className="font-mono">
                  Batch #{b.batchSeq} · {b.createdAt.slice(0, 10)}
                </strong>
                <span className="badge badge-verified">{b.reviewCount} reviews</span>
              </div>
              <div className="font-mono muted" style={{ fontSize: "11.5px", marginTop: "4px" }}>
                Merkle root: {b.merkleRoot.slice(0, 28)}…
              </div>
              <div className="muted" style={{ fontSize: "11.5px", marginTop: "2px" }}>
                Reviewers: {b.contributors.map((c) => `@${c}`).join(", ")}
              </div>
              <div className="muted" style={{ fontSize: "11.5px", marginTop: "2px" }}>
                {b.commitSha && b.mirrorRepo ? (
                  <>
                    Mirrored in{" "}
                    <a
                      className="font-mono"
                      href={`https://github.com/${b.mirrorRepo}/commit/${b.commitSha}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {b.mirrorRepo}@{b.commitSha.slice(0, 7)}
                    </a>
                  </>
                ) : (
                  "Not mirrored to a public repository yet"
                )}
              </div>
            </div>
          ))}
        </section>
      </div>

      <section className="card stack-sm">
        <span className="eyebrow">RECENT REVIEWS &amp; RECEIPTS</span>
        <div className="table-wrap" style={{ border: "none" }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Contributor</th>
                <th>Track / Model</th>
                <th>Preprint</th>
                <th>Verdict</th>
                <th>Receipt</th>
              </tr>
            </thead>
            <tbody>
              {data.recentReviews.map(({ review, paper }) => (
                <tr key={review.id}>
                  <td className="font-mono muted" style={{ fontSize: "12px" }}>
                    {review.createdAt.slice(0, 16).replace("T", " ")}
                  </td>
                  <td>
                    {review.authStatus === "verified" ? (
                      <Link href={`/u/${review.authorHandle}`} className="font-mono" style={{ fontWeight: 600 }}>
                        @{review.authorHandle}
                      </Link>
                    ) : (
                      <span className="font-mono muted" title="Posted without signing in; the name is unproven">
                        @{review.authorHandle} (unverified)
                      </span>
                    )}
                  </td>
                  <td className="font-mono" style={{ fontSize: "12px" }}>
                    {review.authorKind === "human_only" ? "Human Expert" : review.modelId}
                  </td>
                  <td>
                    {paper ? (
                      <Link href={`/paper/${paper.canonicalId}`}>{paper.canonicalId}</Link>
                    ) : (
                      review.paperId
                    )}
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        review.verdict === "pass"
                          ? "badge-verified"
                          : review.verdict === "major_concern"
                          ? "badge-flag"
                          : "badge-warn"
                      }`}
                    >
                      {review.verdict}
                    </span>
                  </td>
                  <td className="font-mono" style={{ fontSize: "12px" }}>
                    <Link href={`/c/${review.id}`}>{review.receiptId.slice(0, 14)}...</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
