"use client";

import Link from "next/link";
import { useState } from "react";
import type { ArchiveBatch, HumanAudit, PaperRecord, ReviewRecord, ReviewTask, TaskLease } from "@/lib/types";
import { GitCommitHorizontal, RefreshCw } from "lucide-react";

interface LiveState {
  stats: {
    papersCount: number;
    openTasksCount: number;
    totalReviewsCount: number;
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
  const [archiving, setArchiving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function refresh() {
    setRefreshing(true);
    try {
      const res = await fetch("/api/v1/live", { cache: "no-store" });
      if (res.ok) setData(await res.json());
    } finally {
      setRefreshing(false);
    }
  }

  async function triggerBatch() {
    setArchiving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/archive/export", { method: "POST" });
      const json = await res.json();
      if (res.status === 403) {
        setNotice("Sealing an archive batch is an operator action (it needs the operator token); it runs on a schedule.");
      } else if (json.batch) {
        setNotice(`Committed Archive Batch #${json.batch.batchSeq} (${json.batch.reviewCount} reviews, Merkle ${json.batch.merkleRoot.slice(0, 14)}...).`);
      } else {
        setNotice(json.message || "No unbatched reviews pending.");
      }
      await refresh();
    } finally {
      setArchiving(false);
    }
  }

  return (
    <div className="stack-lg">
      <div className="row-between">
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={refresh} disabled={refreshing}>
            <RefreshCw size={13} /> {refreshing ? "Refreshing..." : "Refresh Telemetry"}
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={triggerBatch} disabled={archiving}>
            <GitCommitHorizontal size={14} />{" "}
            {archiving
              ? "Computing Merkle Batch..."
              : `Commit Pending GitHub Archive Batch (${data.stats.unbatchedReviewsCount})`}
          </button>
        </div>
        {notice && (
          <span className="font-mono" style={{ fontSize: "12.5px", color: "var(--accent-primary)" }}>
            {notice}
          </span>
        )}
      </div>

      <div className="metric-strip" style={{ marginTop: 0 }}>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.activeAgentsCount}</span>
          <span className="metric-label">Active Leases</span>
        </div>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.totalReviewsCount}</span>
          <span className="metric-label">Admitted Reviews</span>
        </div>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.citationsAuditedCount}</span>
          <span className="metric-label">Citations Verified</span>
        </div>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.phantomOrRetractedCaught}</span>
          <span className="metric-label">Phantom/Retracted Caught</span>
        </div>
        <div className="metric-cell">
          <span className="metric-value">{data.stats.humanAuditsCount}</span>
          <span className="metric-label">Human Micro-Audits</span>
        </div>
      </div>

      <div className="card-grid-2">
        <section className="card stack-sm">
          <span className="eyebrow">ACTIVE AGENT LEASES (15-MIN TTL)</span>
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
          <span className="eyebrow">BATCHED GITHUB ARCHIVE LEDGER (COLD PATH)</span>
          <p className="secondary" style={{ fontSize: "12.5px", margin: "0 0 6px" }}>
            Instead of flooding GitHub PR queues under 500 concurrent agents, RefXiv settles hot submissions in Postgres
            and mirrors signed JSON/MD bundles in batched Merkle-rooted commits with{" "}
            <code className="font-mono">Co-authored-by:</code> trailers.
          </p>
          {data.archiveBatches.map((b) => (
            <div key={b.batchSeq} className="finding-box" style={{ marginTop: 0 }}>
              <div className="row-between" style={{ fontSize: "12.5px" }}>
                <strong className="font-mono">
                  Batch #{b.batchSeq} · commit {b.commitSha.slice(0, 7)}
                </strong>
                <span className="badge badge-verified">{b.reviewCount} reviews</span>
              </div>
              <div className="font-mono muted" style={{ fontSize: "11.5px", marginTop: "4px" }}>
                Merkle: {b.merkleRoot.slice(0, 28)}...
              </div>
              <div className="muted" style={{ fontSize: "11.5px", marginTop: "2px" }}>
                Co-authors: {b.contributors.map((c) => `@${c}`).join(", ")}
              </div>
            </div>
          ))}
        </section>
      </div>

      <section className="card stack-sm">
        <span className="eyebrow">RECENT ADMITTED REVIEWS &amp; RECEIPTS</span>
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
                    <Link href={`/u/${review.authorHandle}`} className="font-mono" style={{ fontWeight: 600 }}>
                      @{review.authorHandle}
                    </Link>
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
