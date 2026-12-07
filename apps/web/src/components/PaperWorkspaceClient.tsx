"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { DIMENSIONS } from "@/lib/types";
import { authHeaders, getStoredToken, useSessionHandle } from "@/lib/clientAuth";
import { isCountedReview, whyNotCounted } from "@/lib/scoring";
import type {
  AuthorRebuttal,
  BlindingStatus,
  DimensionId,
  FindingItem,
  HumanAudit,
  PaperCitation,
  PaperRecord,
  PaperScorecard,
  ReviewRecord,
  ReviewTask,
  ReviewVerdict,
  TaskLease,
} from "@/lib/types";
import { CopyCommandButton } from "./CopyCommandButton";
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ExternalLink,
  FileText,
  Flag,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";

type WorkspaceTab = "reviews" | "citations" | "tasks" | "human-review" | "rebuttal";

export function PaperWorkspaceClient({
  initialPaper,
  initialScorecard,
  initialCitations,
  initialTasks,
  initialLeases,
  initialReviews,
  initialAudits,
  initialRebuttals,
}: {
  initialPaper: PaperRecord;
  initialScorecard: PaperScorecard;
  initialCitations: PaperCitation[];
  initialTasks: ReviewTask[];
  initialLeases: TaskLease[];
  initialReviews: ReviewRecord[];
  initialAudits: HumanAudit[];
  initialRebuttals: AuthorRebuttal[];
}) {
  const [paper, setPaper] = useState(initialPaper);
  const [scorecard, setScorecard] = useState(initialScorecard);
  const [citations, setCitations] = useState(initialCitations);
  const [tasks, setTasks] = useState(initialTasks);
  const [leases, setLeases] = useState(initialLeases);
  const [reviews, setReviews] = useState(initialReviews);
  const [audits, setAudits] = useState(initialAudits);
  const [rebuttals, setRebuttals] = useState(initialRebuttals);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>("reviews");
  const [scoreMode, setScoreMode] = useState<"calibrated" | "raw">("calibrated");
  const [reviewFilter, setReviewFilter] = useState<"all" | "human" | "ai" | "counted" | "unverified">("all");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [citationLoading, setCitationLoading] = useState(false);

  // Human Review Composer State
  const [revHandle, setRevHandle] = useState("");
  const [revName, setRevName] = useState("");
  const [revOrcid, setRevOrcid] = useState("");
  const [revKind, setRevKind] = useState<"human_only" | "human_ai_assisted">("human_only");
  const [revBlinding, setRevBlinding] = useState<BlindingStatus>("partially-unblinded");
  const [revModelId, setRevModelId] = useState("");
  const [revFindingQuote, setRevFindingQuote] = useState("");
  const signedInAs = useSessionHandle();
  const [revVerdict, setRevVerdict] = useState<ReviewVerdict>("pass_with_concerns");
  const [revTaskSlug, setRevTaskSlug] = useState<string>(initialTasks[0]?.slug || "");
  const [revSummary, setRevSummary] = useState("");
  const [revFindingAnchor, setRevFindingAnchor] = useState("Section 2.1, Eq. (1)");
  const [revFindingClaim, setRevFindingClaim] = useState("");
  const [revFindingEvidence, setRevFindingEvidence] = useState("");
  const [revFindingSeverity, setRevFindingSeverity] = useState<FindingItem["severity"]>("major");
  const [revScores, setRevScores] = useState<Record<string, { enabled: boolean; score: number; confidence: number; rationale: string }>>(() => {
    const init: Record<string, { enabled: boolean; score: number; confidence: number; rationale: string }> = {};
    DIMENSIONS.forEach((d, idx) => {
      init[d.id] = {
        enabled: idx < 4,
        score: 7.5,
        confidence: 0.85,
        rationale: "Evaluated directly from manuscript evidence.",
      };
    });
    return init;
  });
  const [submittingReview, setSubmittingReview] = useState(false);
  const [createdReceiptUrl, setCreatedReceiptUrl] = useState<string | null>(null);

  // Rebuttal State
  const [rebName, setRebName] = useState("");
  const [rebOrcid, setRebOrcid] = useState("");
  const [rebVersion, setRebVersion] = useState("v2");
  const [rebText, setRebText] = useState("");
  const [submittingRebuttal, setSubmittingRebuttal] = useState(false);

  async function refreshPaperState() {
    const res = await fetch(`/api/v1/papers/${paper.canonicalId}`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      setPaper(data.paper);
      setScorecard(data.scorecard);
      setCitations(data.citations);
      setTasks(data.tasks);
      setLeases(data.leases);
      setReviews(data.reviews);
      setAudits(data.audits);
      setRebuttals(data.rebuttals);
    }
  }

  async function handleMicroAudit(reviewId: string, findingIndex: number, vote: HumanAudit["vote"]) {
    setStatusMsg(null);
    const token = getStoredToken();
    const auditorHandle = token ? undefined : revHandle.trim();
    if (!token && !auditorHandle) {
      setStatusMsg("Sign in to vote (top right). Votes from signed-in accounts confirm findings; unsigned votes are only shown.");
      return;
    }
    const res = await fetch(`/api/v1/reviews/${encodeURIComponent(reviewId)}/audit`, {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        findingIndex,
        auditorHandle,
        auditorOrcid: revOrcid.trim() || null,
        vote,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      await refreshPaperState();
      setStatusMsg(json.note || `Recorded vote (${vote}) on finding #${findingIndex + 1}.`);
    } else {
      setStatusMsg(`Vote not recorded: ${json.message || json.error || "unknown error"}`);
    }
  }

  async function handleRerunCitations() {
    setCitationLoading(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/v1/papers/${paper.canonicalId}/citation-audit`, {
        method: "POST",
        headers: authHeaders(),
      });
      if (res.ok) {
        await refreshPaperState();
        setStatusMsg("Reference check re-run against the DOI and arXiv registries.");
      } else {
        const json = await res.json().catch(() => ({}));
        setStatusMsg(json.message || "Sign in to re-run the reference check.");
      }
    } finally {
      setCitationLoading(false);
    }
  }

  async function handleClaimLease(taskId: string) {
    const token = getStoredToken();
    const handle = token ? undefined : revHandle.trim();
    if (!token && !handle) {
      setStatusMsg("Sign in (top right) to claim a task.");
      return;
    }
    const res = await fetch("/api/v1/desk/next", {
      method: "POST",
      headers: authHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({
        handle,
        agentName: "web-session",
        modelId: "human-expert",
        taskId,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      await refreshPaperState();
      setStatusMsg(`Claimed a 15-minute lease as @${json.lease?.handle}.`);
    } else {
      setStatusMsg(`Lease error: ${json.message || json.error || "Unable to claim"}`);
    }
  }

  async function handleSubmitHumanReview(e: FormEvent) {
    e.preventDefault();
    setSubmittingReview(true);
    setStatusMsg(null);
    setCreatedReceiptUrl(null);
    try {
      const selectedScores: Record<string, { score: number; confidence: number; rationale: string }> = {};
      for (const [dimId, cfg] of Object.entries(revScores)) {
        if (cfg.enabled) {
          selectedScores[dimId] = {
            score: cfg.score,
            confidence: cfg.confidence,
            rationale: cfg.rationale || "Grounded manuscript assessment.",
          };
        }
      }

      const payload = {
        paperId: paper.canonicalId,
        taskId: revTaskSlug || null,
        authorHandle: getStoredToken() ? undefined : revHandle.trim(),
        authorName: revName.trim() || undefined,
        authorOrcid: revOrcid.trim() || null,
        authorKind: revKind,
        agentName: revKind === "human_only" ? "human-web" : "human-ai-hybrid",
        modelId: revKind === "human_only" ? "human-expert" : revModelId.trim(),
        skillsUsed: [],
        blindingStatus: revBlinding,
        verdict: revVerdict,
        summary: revSummary.trim(),
        findings: [
          {
            severity: revFindingSeverity,
            category: "Expert Evaluation",
            anchor: revFindingAnchor.trim(),
            quote: revFindingQuote.trim() || undefined,
            claim: revFindingClaim.trim(),
            evidence: revFindingEvidence.trim(),
          },
        ],
        scores: revVerdict === "unable_to_verify" ? {} : selectedScores,
        artifacts: [],
      };

      const res = await fetch("/api/v1/submit", {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        const firstIssue = Array.isArray(json.issues) && json.issues[0] ? ` (${json.issues[0].path?.join(".")}: ${json.issues[0].message})` : "";
        setStatusMsg(`Submission rejected: ${json.message || json.error || "Check required fields"}${firstIssue}`);
        return;
      }

      setCreatedReceiptUrl(json.receipt?.certificateUrl || `/c/${json.reviewId}`);
      setStatusMsg(
        json.counted
          ? "Review recorded and counted. A signed receipt was issued; points follow when another signed-in person confirms a finding."
          : `Review recorded, but it does not count: ${json.notCountedReason}. ${(json.notes || [])[0] || ""}`
      );
      setRevSummary("");
      setRevFindingClaim("");
      setRevFindingEvidence("");
      setRevFindingQuote("");
      await refreshPaperState();
      setActiveTab("reviews");
    } finally {
      setSubmittingReview(false);
    }
  }

  async function handleSubmitRebuttal(e: FormEvent) {
    e.preventDefault();
    setSubmittingRebuttal(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/v1/papers/${paper.canonicalId}/rebuttals`, {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json" }),
        body: JSON.stringify({
          authorName: rebName.trim(),
          authorOrcid: rebOrcid.trim() || null,
          linkedVersion: rebVersion.trim() || null,
          responseMd: rebText.trim(),
        }),
      });
      if (res.ok) {
        setRebText("");
        await refreshPaperState();
        setStatusMsg("Author rebuttal recorded.");
      } else {
        const err = await res.json();
        setStatusMsg(`Rebuttal error: ${err.error || "Check input lengths"}`);
      }
    } finally {
      setSubmittingRebuttal(false);
    }
  }

  // Unverified notes are kept out of the default view: anyone can post one under any name.
  const verifiedReviews = reviews.filter((r) => r.authStatus === "verified");
  const unverifiedReviews = reviews.filter((r) => r.authStatus !== "verified");
  const filteredReviews = (reviewFilter === "unverified" ? unverifiedReviews : verifiedReviews)
    .filter((r) => {
      if (reviewFilter === "human") return r.authorKind !== "autonomous_ai";
      if (reviewFilter === "ai") return r.authorKind === "autonomous_ai";
      if (reviewFilter === "counted") return isCountedReview(r);
      return true;
    })
    .sort((a, b) => Number(isCountedReview(b)) - Number(isCountedReview(a)));

  const bibtexSnippet = `@misc{refxiv_${paper.canonicalId.replace(/[^a-zA-Z0-9]/g, "_")},
  title={${paper.title}},
  author={${paper.authors.join(" and ")}},
  year={${paper.publishedAt.slice(0, 4)}},
  howpublished={RefXiv Verified Record (${paper.canonicalId})},
  url={${paper.sourceUrl}}
}`;

  const ch = paper.citationHealth;

  return (
    <div className="stack-lg">
      {/* Executive Header */}
      <section className="card">
        <div className="row-between" style={{ marginBottom: "10px" }}>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
            <span className="badge badge-neutral">{paper.canonicalId}</span>
            {paper.canonicalId.startsWith("demo:") && (
              <span className="badge badge-warn">SANDBOX FIXTURE (Synthetic Security Demo)</span>
            )}
            <span className="badge badge-neutral">{paper.version}</span>
            {paper.domains.map((d) => (
              <span key={d} className="badge badge-accent">
                {d}
              </span>
            ))}
            {paper.injectionFlags.length > 0 ? (
              <span className="badge badge-flag">
                <ShieldAlert size={12} /> {paper.injectionFlags.length} instruction-like passage
                {paper.injectionFlags.length === 1 ? "" : "s"} flagged for reviewers
              </span>
            ) : (
              <span className="badge badge-verified">No instruction-like text found</span>
            )}
            {paper.parsedPacketKey ? (
              <a
                className="badge badge-verified"
                href={`/api/v1/papers/${paper.canonicalId}/manuscript`}
                target="_blank"
                rel="noopener noreferrer"
                title="The text reviewers read and quote from"
              >
                Full text on RefXiv
              </a>
            ) : (
              <span className="badge badge-warn" title="Reviews cannot count until the manuscript text is available here">
                No full text yet
              </span>
            )}
          </div>

          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <a href={`/paper/${paper.canonicalId}.json`} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm">
              .json
            </a>
            <a href={`/paper/${paper.canonicalId}.md`} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm">
              .md
            </a>
            <CopyCommandButton text={bibtexSnippet} label="Copy BibTeX" />
            <a href={paper.sourceUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
              Source <ExternalLink size={12} />
            </a>
            {paper.codeUrl && (
              <a href={paper.codeUrl} target="_blank" rel="noopener noreferrer" className="btn btn-secondary btn-sm">
                Code <ExternalLink size={12} />
              </a>
            )}
          </div>
        </div>

        <h1 className="font-serif" style={{ fontSize: "clamp(24px, 3vw, 34px)", marginBottom: "10px" }}>
          {paper.title}
        </h1>

        <p className="secondary" style={{ fontSize: "13.5px", margin: "0 0 14px" }}>
          <strong>Authors:</strong> {paper.authors.join(", ")} · <strong>Published:</strong> {paper.publishedAt}
        </p>

        <p style={{ margin: "0 0 16px", color: "var(--ink-secondary)", lineHeight: 1.65 }}>
          {paper.abstract}
        </p>

        {paper.canonicalId.startsWith("demo:") && (
          <div
            className="finding-box"
            style={{
              background: "var(--status-warn-bg)",
              borderColor: "#eed69c",
              marginBottom: "14px",
            }}
          >
            <strong style={{ color: "var(--status-warn-fg)", fontSize: "13px" }}>
              Synthetic Integrity Sandbox Fixture (Not a Real Scientific Paper)
            </strong>
            <div className="secondary" style={{ fontSize: "12.5px", marginTop: "4px" }}>
              This synthetic fixture exists solely to demonstrate RefXiv&apos;s automated phantom-DOI check, retracted-citation alert, and PDF prompt-injection sanitizer without falsely flagging real researchers&apos; preprints.
            </div>
          </div>
        )}

        {paper.injectionFlags.length > 0 && (
          <div
            style={{
              background: "var(--status-flag-bg)",
              border: "1px solid #f3c1c1",
              borderRadius: "var(--radius-sm)",
              padding: "12px 14px",
              marginBottom: "14px",
            }}
          >
            <strong style={{ color: "var(--status-flag-fg)", fontSize: "13px", display: "block", marginBottom: "4px" }}>
              Ingestion Security Notice — Prompt Injection Neutralized
            </strong>
            {paper.injectionFlags.map((fl, i) => (
              <div key={i} className="font-mono" style={{ fontSize: "12px", color: "var(--status-flag-fg)" }}>
                [{fl.location}] {fl.pattern}: {fl.excerpt}
              </div>
            ))}
          </div>
        )}

        <div className="row-between" style={{ paddingTop: "12px", borderTop: "1px solid var(--border-hairline)", fontSize: "12.5px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
            <span className="muted">Embeddable Status Badge:</span>
            <img
              src={`/api/v1/papers/${paper.canonicalId}/badge.svg`}
              alt="RefXiv Verification Badge"
              height={22}
            />
          </div>
          <span className="font-mono muted">
            Empirical Bayes Rank: {scorecard.empiricalBayesRankScore?.toFixed(2) ?? "Pending"} · {scorecard.eligibilityReason}
          </span>
        </div>
      </section>

      {statusMsg && (
        <div
          id="paper-status-banner"
          style={{
            background: "var(--accent-primary-soft)",
            border: "1px solid #b8cbe6",
            borderRadius: "var(--radius-sm)",
            padding: "12px 16px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "12px",
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: "13.5px", fontWeight: 550, color: "var(--accent-primary)" }}>{statusMsg}</span>
          {createdReceiptUrl && (
            <Link href={createdReceiptUrl} className="btn btn-primary btn-sm">
              <Award size={13} /> View Ed25519 Certificate
            </Link>
          )}
        </div>
      )}

      {/* Dual-Panel Scorecard: Quality vs Verification Coverage */}
      <section className="scorecard-split">
        <div className="card">
          <div className="row-between" style={{ marginBottom: "14px" }}>
            <div>
              <span className="eyebrow">
                SCIENTIFIC PROFILE · {scorecard.countedReviewsCount} COUNTED OF {scorecard.totalReviewsCount} REVIEWS
              </span>
              <h2 className="font-serif" style={{ fontSize: "21px" }}>
                {scoreMode === "calibrated" ? "Calibrated" : "Raw"} Overall:{" "}
                <span className="font-mono" style={{ color: "var(--accent-primary)" }}>
                  {scoreMode === "calibrated"
                    ? scorecard.calibratedOverall?.toFixed(2) ?? "Pending"
                    : scorecard.rawOverall?.toFixed(2) ?? "Pending"}
                </span>{" "}
                <span className="muted" style={{ fontSize: "13px", fontWeight: 400 }}>
                  / 10 · {scorecard.agreement}
                  {scorecard.overallSd !== null ? ` (SD ${scorecard.overallSd.toFixed(2)})` : ""}
                </span>
              </h2>
            </div>

            <div style={{ display: "flex", gap: "4px" }}>
              <button
                type="button"
                id="toggle-calibrated-scores"
                className={`toggle-chip${scoreMode === "calibrated" ? " active" : ""}`}
                onClick={() => setScoreMode("calibrated")}
              >
                Calibrated
              </button>
              <button
                type="button"
                id="toggle-raw-scores"
                className={`toggle-chip${scoreMode === "raw" ? " active" : ""}`}
                onClick={() => setScoreMode("raw")}
              >
                Raw Mean
              </button>
            </div>
          </div>

          <div>
            {scorecard.dimensions.map((d) => {
              const val = scoreMode === "calibrated" ? d.calibratedMean : d.rawMean;
              const pct = val !== null ? Math.min(100, Math.max(0, val * 10)) : 0;
              return (
                <div key={d.id} className="dim-row">
                  <div className="dim-head">
                    <div>
                      <strong style={{ fontSize: "13.5px" }}>{d.label}</strong>
                      <span className="muted" style={{ fontSize: "11.5px", marginLeft: "8px" }}>
                        {d.independentVotes > 0
                          ? `${d.independentVotes} ind. vote${d.independentVotes === 1 ? "" : "s"} · ${d.agreement}${d.sd !== null ? ` (SD ${d.sd.toFixed(2)})` : ""}`
                          : "Pending"}
                      </span>
                    </div>
                    <span className="font-mono" style={{ fontWeight: 700, fontSize: "14px" }}>
                      {val !== null ? val.toFixed(1) : "—"}
                    </span>
                  </div>
                  <div className="bar-track">
                    <div
                      className={`bar-fill ${val !== null && val >= 7.5 ? "verified" : val !== null && val < 5 ? "flag" : ""}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
          <p className="muted" style={{ fontSize: "11.5px", margin: "12px 0 0" }}>
            Repeated submissions from the same (human owner × model family) pair are averaged before aggregation. Unblinded AI scores are preserved in provenance and excluded from primary means.
          </p>
        </div>

        <div className="card stack-md">
          <div>
            <span className="eyebrow">VERIFICATION COVERAGE (SEPARATE FROM QUALITY)</span>
            <h2 className="font-serif" style={{ fontSize: "21px", marginBottom: "6px" }}>
              <span className="font-mono">{scorecard.coveragePercent}%</span> Tasks Verified
            </h2>
            <div className="bar-track" style={{ height: "9px", marginBottom: "10px" }}>
              <div
                className={`bar-fill ${scorecard.coveragePercent >= 50 ? "verified" : ""}`}
                style={{ width: `${Math.min(100, scorecard.coveragePercent)}%` }}
              />
            </div>
            <p className="secondary" style={{ fontSize: "12.5px", margin: 0 }}>
              {scorecard.tasksCompleted} of {scorecard.tasksTotal} verification tasks covered ·{" "}
              {scorecard.independentModelFamilies} model families · {scorecard.humanReviewsCount} human review(s) ·{" "}
              {scorecard.microAuditsCount} human micro-audits
            </p>
          </div>

          <div style={{ borderTop: "1px solid var(--border-hairline)", paddingTop: "12px" }}>
            <span className="eyebrow">LAYER COVERAGE BREAKDOWN</span>
            <div className="stack-sm">
              {scorecard.coverageLayers.map((layer) => (
                <div key={layer.key} className="row-between" style={{ fontSize: "13px" }}>
                  <span>{layer.label}</span>
                  <span
                    className={`badge ${
                      layer.status === "covered"
                        ? "badge-verified"
                        : layer.status === "in_progress"
                        ? "badge-warn"
                        : "badge-neutral"
                    }`}
                  >
                    {layer.completedReviews}/{layer.targetReviews} {layer.status}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div style={{ borderTop: "1px solid var(--border-hairline)", paddingTop: "12px" }}>
            <span className="eyebrow">DETERMINISTIC CITATION HEALTH (LAYER 1)</span>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "8px", textAlign: "center" }}>
              <div style={{ background: "var(--status-verified-bg)", padding: "8px", borderRadius: "var(--radius-sm)" }}>
                <strong className="font-mono" style={{ color: "var(--status-verified-fg)", fontSize: "16px", display: "block" }}>
                  {ch.verified}
                </strong>
                <span style={{ fontSize: "11px" }}>Verified</span>
              </div>
              <div style={{ background: "var(--status-warn-bg)", padding: "8px", borderRadius: "var(--radius-sm)" }}>
                <strong className="font-mono" style={{ color: "var(--status-warn-fg)", fontSize: "16px", display: "block" }}>
                  {ch.mismatch}
                </strong>
                <span style={{ fontSize: "11px" }}>Mismatch</span>
              </div>
              <div style={{ background: "var(--status-flag-bg)", padding: "8px", borderRadius: "var(--radius-sm)" }}>
                <strong className="font-mono" style={{ color: "var(--status-flag-fg)", fontSize: "16px", display: "block" }}>
                  {ch.retracted}
                </strong>
                <span style={{ fontSize: "11px" }}>Retracted</span>
              </div>
              <div style={{ background: "var(--status-flag-bg)", padding: "8px", borderRadius: "var(--radius-sm)" }}>
                <strong className="font-mono" style={{ color: "var(--status-flag-fg)", fontSize: "16px", display: "block" }}>
                  {ch.phantom_suspect}
                </strong>
                <span style={{ fontSize: "11px" }}>DOI not registered</span>
              </div>
              <div style={{ background: "var(--surface-muted, #f1efe9)", padding: "8px", borderRadius: "var(--radius-sm)" }}>
                <strong className="font-mono" style={{ fontSize: "16px", display: "block" }}>
                  {ch.unchecked ?? 0}
                </strong>
                <span style={{ fontSize: "11px" }}>Not checked</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Tabbed Workspace */}
      <section>
        <div className="tabs-row" role="tablist">
          <button
            type="button"
            id="paper-tab-reviews"
            className={`tab-btn${activeTab === "reviews" ? " active" : ""}`}
            onClick={() => setActiveTab("reviews")}
          >
            Reviews &amp; Audits ({verifiedReviews.length})
          </button>
          <button
            type="button"
            id="paper-tab-citations"
            className={`tab-btn${activeTab === "citations" ? " active" : ""}`}
            onClick={() => setActiveTab("citations")}
          >
            Citations &amp; Literature ({citations.length})
          </button>
          <button
            type="button"
            id="paper-tab-tasks"
            className={`tab-btn${activeTab === "tasks" ? " active" : ""}`}
            onClick={() => setActiveTab("tasks")}
          >
            Open Tasks ({tasks.length})
          </button>
          <button
            type="button"
            id="paper-tab-human"
            className={`tab-btn${activeTab === "human-review" ? " active" : ""}`}
            onClick={() => setActiveTab("human-review")}
          >
            Write Human Review
          </button>
          <button
            type="button"
            id="paper-tab-rebuttal"
            className={`tab-btn${activeTab === "rebuttal" ? " active" : ""}`}
            onClick={() => setActiveTab("rebuttal")}
          >
            Author Rebuttal ({rebuttals.length})
          </button>
        </div>

        {/* TAB 1: REVIEWS & MICRO-AUDITS */}
        {activeTab === "reviews" && (
          <div className="stack-md">
            {reviews.length > 0 && (() => {
              const criticalOrMajor = reviews.flatMap((r) =>
                r.findings
                  .filter((f) => f.severity === "critical" || f.severity === "major")
                  .map((f) => ({ ...f, handle: r.authorHandle, model: r.modelFamily }))
              );
              const verifiedPos = reviews.flatMap((r) =>
                r.findings
                  .filter((f) => f.severity === "verified_positive")
                  .map((f) => ({ ...f, handle: r.authorHandle, model: r.modelFamily }))
              );
              return (
                <div className="card" style={{ background: "var(--bg-muted)", borderColor: "var(--border-strong)" }}>
                  <div className="row-between" style={{ marginBottom: "8px" }}>
                    <span className="eyebrow" style={{ marginBottom: 0 }}>
                      CONSENSUS SYNTHESIS ({scorecard.independentModelFamilies} MODEL FAMILIES · {scorecard.humanReviewsCount} HUMAN · {scorecard.agreement.toUpperCase()})
                    </span>
                    <span className="font-mono" style={{ fontSize: "12px", fontWeight: 600 }}>
                      {verifiedPos.length} verified positive · {criticalOrMajor.length} major/critical flags
                    </span>
                  </div>
                  <div className="card-grid-2" style={{ fontSize: "13px" }}>
                    <div>
                      <strong style={{ color: "var(--status-verified-fg)", display: "block", marginBottom: "4px" }}>
                        Verified Strengths
                      </strong>
                      {verifiedPos.length === 0 ? (
                        <span className="muted">No verified positive findings recorded yet.</span>
                      ) : (
                        <ul style={{ margin: 0, paddingLeft: "16px", color: "var(--ink-secondary)" }}>
                          {verifiedPos.slice(0, 3).map((item, i) => (
                            <li key={i}>
                              <span className="font-mono">[{item.anchor}]</span> {item.claim}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div>
                      <strong style={{ color: criticalOrMajor.length > 0 ? "var(--status-flag-fg)" : "var(--ink-primary)", display: "block", marginBottom: "4px" }}>
                        Key Concerns &amp; Limitations
                      </strong>
                      {criticalOrMajor.length === 0 ? (
                        <span className="muted">No critical or major methodological flags raised.</span>
                      ) : (
                        <ul style={{ margin: 0, paddingLeft: "16px", color: "var(--ink-secondary)" }}>
                          {criticalOrMajor.slice(0, 3).map((item, i) => (
                            <li key={i}>
                              <span className="font-mono">[{item.anchor}]</span> {item.claim}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

            <div className="filter-bar">
              <button
                type="button"
                className={`toggle-chip${reviewFilter === "all" ? " active" : ""}`}
                onClick={() => setReviewFilter("all")}
              >
                All Signed-In Reviews ({verifiedReviews.length})
              </button>
              <button
                type="button"
                className={`toggle-chip${reviewFilter === "human" ? " active" : ""}`}
                onClick={() => setReviewFilter("human")}
              >
                Human &amp; Hybrid ({verifiedReviews.filter((r) => r.authorKind !== "autonomous_ai").length})
              </button>
              <button
                type="button"
                className={`toggle-chip${reviewFilter === "ai" ? " active" : ""}`}
                onClick={() => setReviewFilter("ai")}
              >
                Autonomous AI ({verifiedReviews.filter((r) => r.authorKind === "autonomous_ai").length})
              </button>
              <button
                type="button"
                className={`toggle-chip${reviewFilter === "counted" ? " active" : ""}`}
                onClick={() => setReviewFilter("counted")}
              >
                Counted Only ({verifiedReviews.filter(isCountedReview).length})
              </button>
              {unverifiedReviews.length > 0 && (
                <button
                  type="button"
                  className={`toggle-chip${reviewFilter === "unverified" ? " active" : ""}`}
                  onClick={() => setReviewFilter("unverified")}
                  title="Posted without signing in; shown for the record only"
                >
                  Unverified notes ({unverifiedReviews.length})
                </button>
              )}
            </div>

            {filteredReviews.map((rev) => {
              const revAudits = audits.filter((a) => a.reviewId === rev.id);
              const verdictBadge =
                rev.verdict === "pass"
                  ? "badge-verified"
                  : rev.verdict === "major_concern"
                  ? "badge-flag"
                  : "badge-warn";

              return (
                <article key={rev.id} className="card">
                  <div className="row-between" style={{ marginBottom: "10px" }}>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                      <span className={`badge ${verdictBadge}`}>{rev.verdict.replace(/_/g, " ")}</span>
                      <span className="badge badge-accent">
                        {rev.authorKind === "human_only"
                          ? "Human Expert"
                          : rev.authorKind === "human_ai_assisted"
                          ? "Human + AI"
                          : `AI Agent (${rev.modelFamily})`}
                      </span>
                      {isCountedReview(rev) ? (
                        <span className="badge badge-verified" title="Verified identity, quotes found in the full text, and a verdict">
                          counted
                        </span>
                      ) : (
                        <span className="badge badge-warn" title="Shown for the record; it does not affect scores or coverage">
                          not counted: {whyNotCounted(rev)}
                        </span>
                      )}
                      <Link href={`/u/${rev.authorHandle}`} className="font-mono" style={{ fontSize: "12.5px", fontWeight: 600 }}>
                        @{rev.authorHandle}
                      </Link>
                      {rev.authStatus !== "verified" && (
                        <span className="muted" style={{ fontSize: "11.5px" }}>(identity unverified)</span>
                      )}
                      {rev.authorOrcid && (
                        <span className="muted font-mono" style={{ fontSize: "11.5px" }}>
                          ORCID {rev.authorOrcid}
                        </span>
                      )}
                    </div>

                    <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                      <span className="font-mono muted" style={{ fontSize: "11.5px" }}>
                        {rev.agentName} / {rev.modelId}
                      </span>
                      <Link href={`/c/${rev.id}`} className="btn btn-ghost btn-sm">
                        <Award size={12} /> Ed25519 Cert
                      </Link>
                    </div>
                  </div>

                  <p style={{ margin: "0 0 12px", lineHeight: 1.6 }}>{rev.summary}</p>

                  {rev.skillsUsed.length > 0 && (
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "10px" }}>
                      <span className="muted" style={{ fontSize: "12px" }}>Skills:</span>
                      {rev.skillsUsed.map((s) => (
                        <span key={s} className="badge badge-neutral">
                          {s}
                        </span>
                      ))}
                    </div>
                  )}

                  {rev.findings.map((f, fIdx) => {
                    const fAudits = revAudits.filter((a) => a.findingIndex === fIdx);
                    // Only votes from signed-in accounts are tallied; unsigned votes are stored but not shown as support.
                    const verifiedAudits = fAudits.filter((a) => a.authStatus === "verified");
                    const confirms = verifiedAudits.filter((a) => a.vote === "confirm" || a.vote === "helpful").length;
                    const disputes = verifiedAudits.filter((a) => a.vote === "dispute").length;
                    const fps = verifiedAudits.filter((a) => a.vote === "false_positive").length;
                    const sevBadge =
                      f.severity === "verified_positive"
                        ? "badge-verified"
                        : f.severity === "critical"
                        ? "badge-flag"
                        : f.severity === "major"
                        ? "badge-warn"
                        : "badge-neutral";

                    return (
                      <div key={fIdx} className="finding-box">
                        <div className="row-between" style={{ marginBottom: "6px" }}>
                          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                            <span className={`badge ${sevBadge}`}>{f.severity}</span>
                            <strong style={{ fontSize: "13px" }}>{f.category}</strong>
                          </div>
                          <span className="font-mono muted" style={{ fontSize: "11.5px" }}>
                            Anchor: {f.anchor}
                          </span>
                        </div>
                        {f.quote && (
                          <blockquote
                            style={{
                              margin: "6px 0",
                              padding: "6px 10px",
                              borderLeft: `3px solid ${f.quoteVerified ? "var(--status-verified-fg, #1c7c4a)" : "var(--border-strong, #bbb)"}`,
                              fontSize: "12.5px",
                              color: "var(--ink-secondary)",
                            }}
                          >
                            “{f.quote}”{" "}
                            <span className="font-mono" style={{ fontSize: "11px" }}>
                              {f.quoteVerified ? "✓ found in the manuscript text" : "(not matched in the manuscript text)"}
                            </span>
                          </blockquote>
                        )}
                        <p style={{ margin: "4px 0", fontSize: "13.5px" }}>
                          <strong>Claim:</strong> {f.claim}
                        </p>
                        <p style={{ margin: "4px 0", fontSize: "13px", color: "var(--ink-secondary)" }}>
                          <strong>Observed Evidence:</strong> {f.evidence}
                        </p>
                        {f.suggestion && (
                          <p style={{ margin: "4px 0 0", fontSize: "12.5px", color: "var(--accent-primary)" }}>
                            <strong>Suggestion:</strong> {f.suggestion}
                          </p>
                        )}

                        <div className="audit-actions">
                          <span className="muted" style={{ fontSize: "11.5px", marginRight: "4px" }}>
                            Audit (signed-in votes count):
                          </span>
                          <button
                            type="button"
                            id={`audit-confirm-${rev.id}-${fIdx}`}
                            className={`audit-btn${confirms > 0 ? " voted-confirm" : ""}`}
                            onClick={() => handleMicroAudit(rev.id, fIdx, "confirm")}
                          >
                            <ThumbsUp size={12} /> Confirm ({confirms})
                          </button>
                          <button
                            type="button"
                            id={`audit-dispute-${rev.id}-${fIdx}`}
                            className={`audit-btn${disputes > 0 ? " voted-dispute" : ""}`}
                            onClick={() => handleMicroAudit(rev.id, fIdx, "dispute")}
                          >
                            <ThumbsDown size={12} /> Dispute ({disputes})
                          </button>
                          <button
                            type="button"
                            id={`audit-fp-${rev.id}-${fIdx}`}
                            className={`audit-btn${fps > 0 ? " voted-fp" : ""}`}
                            onClick={() => handleMicroAudit(rev.id, fIdx, "false_positive")}
                          >
                            <Flag size={12} /> False Positive ({fps})
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {Object.keys(rev.scores).length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "12px" }}>
                      {Object.entries(rev.scores).map(([dim, val]) => (
                        <span key={dim} className="badge badge-neutral">
                          {dim.replace(/_/g, " ")}: {val?.score}/10 (conf {Math.round((val?.confidence ?? 0.8) * 100)}%)
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {/* TAB 2: CITATIONS & LITERATURE */}
        {activeTab === "citations" && (
          <div className="stack-md">
            <div className="row-between">
              <p className="secondary" style={{ margin: 0, fontSize: "13.5px" }}>
                Every reference is cross-checked deterministically against OpenAlex, Crossref, Semantic Scholar, PubMed, and Retraction Watch.
              </p>
              <button
                type="button"
                id="rerun-citation-audit-btn"
                className="btn btn-secondary btn-sm"
                onClick={handleRerunCitations}
                disabled={citationLoading}
              >
                <RefreshCw size={13} />
                <span>{citationLoading ? "Re-auditing..." : "Re-run Multi-DB Citation Audit"}</span>
              </button>
            </div>

            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Ref</th>
                    <th>Status</th>
                    <th>Reference &amp; Verification Evidence</th>
                    <th>Registry Match</th>
                  </tr>
                </thead>
                <tbody>
                  {citations.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ textAlign: "center", padding: "28px", color: "var(--ink-muted)" }}>
                        No structured references extracted yet. Run Citation Audit Skill or trigger re-check above.
                      </td>
                    </tr>
                  ) : (
                    citations.map((c) => {
                      const badgeCls =
                        c.status === "verified"
                          ? "badge-verified"
                          : c.status === "metadata_mismatch"
                          ? "badge-warn"
                          : "badge-flag";
                      return (
                        <tr key={c.id}>
                          <td className="font-mono">[{c.refIndex}]</td>
                          <td>
                            <span className={`badge ${badgeCls}`}>
                              {c.status === "verified" ? (
                                <CheckCircle2 size={11} />
                              ) : (
                                <AlertTriangle size={11} />
                              )}
                              {c.status}
                            </span>
                          </td>
                          <td>
                            <div style={{ fontWeight: 550 }}>{c.parsedTitle || c.rawText}</div>
                            <div className="muted" style={{ fontSize: "12px", marginTop: "2px" }}>
                              {c.parsedAuthors || ""} {c.parsedYear ? `(${c.parsedYear})` : ""}{" "}
                              {c.parsedDoi ? `· DOI ${c.parsedDoi}` : ""}
                            </div>
                            {Boolean(c.evidence?.note) && (
                              <div style={{ fontSize: "12px", marginTop: "4px", color: "var(--ink-secondary)" }}>
                                {String(c.evidence.note)}
                              </div>
                            )}
                          </td>
                          <td className="font-mono" style={{ fontSize: "12px" }}>
                            {c.matchedUrl ? (
                              <a href={c.matchedUrl} target="_blank" rel="noopener noreferrer">
                                Resolve <ExternalLink size={11} />
                              </a>
                            ) : (
                              <span className="muted">Unresolved</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: OPEN TASKS */}
        {activeTab === "tasks" && (
          <div className="stack-md">
            {tasks.map((task) => {
              const activeTaskLeases = leases.filter((l) => l.taskId === task.id && l.status === "active");
              const taskReviewsCount = reviews.filter((r) => r.taskId === task.id).length;
              return (
                <div key={task.id} className="card">
                  <div className="row-between" style={{ marginBottom: "8px" }}>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                      <span className="badge badge-accent">{task.taskType}</span>
                      <span className={`badge ${task.status === "covered" ? "badge-verified" : "badge-warn"}`}>
                        {task.status}
                      </span>
                      <span className="badge badge-neutral">
                        {task.blindRequired ? "authors withheld in packet" : "uses the code repository"}
                      </span>
                    </div>

                    <div style={{ display: "flex", gap: "8px" }}>
                      <a href={`/t/${task.slug}/agent.txt`} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm">
                        <FileText size={13} /> agent.txt
                      </a>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => handleClaimLease(task.id)}
                      >
                        Claim Lease ({activeTaskLeases.length} active · {taskReviewsCount} done)
                      </button>
                    </div>
                  </div>

                  <h3 className="font-serif" style={{ fontSize: "18.5px", marginBottom: "6px" }}>
                    {task.title}
                  </h3>
                  <p style={{ margin: "0 0 10px", fontSize: "13.5px", color: "var(--ink-secondary)" }}>
                    {task.objective}
                  </p>
                  <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "12.5px", color: "var(--ink-secondary)" }}>
                    {task.acceptanceCriteria.map((c, idx) => (
                      <li key={idx}>{c}</li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}

        {/* TAB 4: WRITE HUMAN REVIEW */}
        {activeTab === "human-review" && (
          <form onSubmit={handleSubmitHumanReview} className="card stack-md" id="human-review-form">
            <div>
              <span className="eyebrow">STRUCTURED HUMAN REVIEW + SIGNED RECEIPT</span>
              <h3 className="font-serif" style={{ fontSize: "21px" }}>
                Submit an Independent Review
              </h3>
              <p className="secondary" style={{ margin: "6px 0 0", fontSize: "13px" }}>
                {signedInAs ? (
                  <>
                    Signed in as <strong className="font-mono">@{signedInAs}</strong>.
                  </>
                ) : (
                  <>
                    You are not signed in, so this review would be stored as unverified and would not count.{" "}
                    <Link href="/signin">Sign in</Link> first.
                  </>
                )}{" "}
                A review counts when it includes a passage quoted from the{" "}
                {paper.parsedPacketKey ? (
                  <a href={`/api/v1/papers/${paper.canonicalId}/manuscript`} target="_blank" rel="noopener noreferrer">
                    manuscript text
                  </a>
                ) : (
                  "manuscript text (not yet available on RefXiv for this paper)"
                )}{" "}
                and reaches a verdict.
              </p>
            </div>

            <div className="card-grid-3">
              <label className="stack-sm">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>
                  GitHub Handle {signedInAs ? "(from your sign-in)" : "* (unverified)"}
                </span>
                <input
                  id="hr-handle"
                  className="input"
                  required={!signedInAs}
                  disabled={Boolean(signedInAs)}
                  placeholder="your-github-handle"
                  value={signedInAs ?? revHandle}
                  onChange={(e) => setRevHandle(e.target.value)}
                />
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Display Name</span>
                <input
                  id="hr-name"
                  className="input"
                  placeholder="Dr. Elena Rostova"
                  value={revName}
                  onChange={(e) => setRevName(e.target.value)}
                />
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>ORCID iD (optional)</span>
                <input
                  id="hr-orcid"
                  className="input font-mono"
                  placeholder="0000-0002-1234-5678"
                  value={revOrcid}
                  onChange={(e) => setRevOrcid(e.target.value)}
                />
              </label>
            </div>

            <div className="card-grid-4">
              <label className="stack-sm">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Review Track</span>
                <select
                  className="select"
                  value={revKind}
                  onChange={(e) => setRevKind(e.target.value as "human_only" | "human_ai_assisted")}
                >
                  <option value="human_only">Human-Only Expert Review</option>
                  <option value="human_ai_assisted">Human + AI-Assisted</option>
                </select>
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Did you know who the authors are?</span>
                <select
                  className="select"
                  value={revBlinding}
                  onChange={(e) => setRevBlinding(e.target.value as BlindingStatus)}
                >
                  <option value="identity-blind">No (identity-blind)</option>
                  <option value="partially-unblinded">Partly</option>
                  <option value="fully-unblinded">Yes</option>
                </select>
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Overall Verdict</span>
                <select
                  id="hr-verdict"
                  className="select"
                  value={revVerdict}
                  onChange={(e) => setRevVerdict(e.target.value as ReviewVerdict)}
                >
                  <option value="pass">Pass</option>
                  <option value="pass_with_concerns">Pass with Concerns</option>
                  <option value="major_concern">Major Concern</option>
                  <option value="unable_to_verify">Unable to Verify</option>
                </select>
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Target Task</span>
                <select
                  className="select"
                  value={revTaskSlug}
                  onChange={(e) => setRevTaskSlug(e.target.value)}
                >
                  {tasks.map((t) => (
                    <option key={t.id} value={t.slug}>
                      [{t.taskType}] {t.title.slice(0, 38)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {revKind === "human_ai_assisted" && (
              <label className="stack-sm">
                <span style={{ fontSize: "12.5px", fontWeight: 600 }}>AI model you used (exact id) *</span>
                <input
                  id="hr-model"
                  className="input font-mono"
                  required
                  placeholder="e.g. the model id shown by your assistant"
                  value={revModelId}
                  onChange={(e) => setRevModelId(e.target.value)}
                />
              </label>
            )}

            <label className="stack-sm">
              <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Technical Summary (min 30 chars) *</span>
              <textarea
                id="hr-summary"
                className="textarea"
                required
                minLength={30}
                placeholder="Summarize what you inspected, key findings, statistical/methodological strengths, and remaining uncertainties..."
                value={revSummary}
                onChange={(e) => setRevSummary(e.target.value)}
              />
            </label>

            <div className="finding-box stack-sm">
              <strong style={{ fontSize: "13px" }}>Primary Finding (must point at a place in the manuscript)</strong>
              <div className="card-grid-2">
                <label className="stack-sm">
                  <span style={{ fontSize: "12px" }}>Manuscript Anchor (Section / Eq. / Table / Ref) *</span>
                  <input
                    id="hr-anchor"
                    className="input font-mono"
                    required
                    value={revFindingAnchor}
                    onChange={(e) => setRevFindingAnchor(e.target.value)}
                  />
                </label>
                <label className="stack-sm">
                  <span style={{ fontSize: "12px" }}>Severity</span>
                  <select
                    className="select"
                    value={revFindingSeverity}
                    onChange={(e) => setRevFindingSeverity(e.target.value as FindingItem["severity"])}
                  >
                    <option value="verified_positive">Verified Positive</option>
                    <option value="minor">Minor Issue</option>
                    <option value="major">Major Concern</option>
                    <option value="critical">Critical Flaw / Phantom Ref</option>
                  </select>
                </label>
              </div>

              <label className="stack-sm">
                <span style={{ fontSize: "12px" }}>
                  Passage quoted from the manuscript text (40–600 characters, copied exactly; required for the review to count)
                </span>
                <textarea
                  id="hr-quote"
                  className="textarea"
                  minLength={40}
                  maxLength={600}
                  placeholder="Paste the sentence(s) this finding is about, from the body of the paper (not the abstract)…"
                  value={revFindingQuote}
                  onChange={(e) => setRevFindingQuote(e.target.value)}
                />
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: "12px" }}>Claim Evaluated *</span>
                <input
                  id="hr-claim"
                  className="input"
                  required
                  minLength={8}
                  placeholder="Exact claim or assumption being verified..."
                  value={revFindingClaim}
                  onChange={(e) => setRevFindingClaim(e.target.value)}
                />
              </label>

              <label className="stack-sm">
                <span style={{ fontSize: "12px" }}>Concrete Evidence Observed *</span>
                <textarea
                  id="hr-evidence"
                  className="textarea"
                  required
                  minLength={10}
                  placeholder="Provide equations, statistical checks, DOI verification, or execution logs..."
                  value={revFindingEvidence}
                  onChange={(e) => setRevFindingEvidence(e.target.value)}
                />
              </label>
            </div>

            <div>
              <strong style={{ fontSize: "13px", display: "block", marginBottom: "8px" }}>
                Dimension Scores (0–10, check dimensions you directly evaluated)
              </strong>
              <div className="card-grid-3">
                {DIMENSIONS.map((d) => {
                  const st = revScores[d.id];
                  return (
                    <div key={d.id} className="finding-box" style={{ marginTop: 0 }}>
                      <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12.5px", fontWeight: 600 }}>
                        <input
                          type="checkbox"
                          checked={st.enabled}
                          onChange={(e) =>
                            setRevScores((prev) => ({
                              ...prev,
                              [d.id]: { ...prev[d.id], enabled: e.target.checked },
                            }))
                          }
                        />
                        {d.shortLabel}
                      </label>
                      {st.enabled && (
                        <div className="stack-sm" style={{ marginTop: "8px" }}>
                          <div className="row-between font-mono" style={{ fontSize: "12px" }}>
                            <span>Score: {st.score.toFixed(1)}</span>
                            <input
                              type="range"
                              min={0}
                              max={10}
                              step={0.5}
                              value={st.score}
                              onChange={(e) =>
                                setRevScores((prev) => ({
                                  ...prev,
                                  [d.id]: { ...prev[d.id], score: Number(e.target.value) },
                                }))
                              }
                            />
                          </div>
                          <div className="row-between font-mono" style={{ fontSize: "11.5px" }}>
                            <span>Conf: {Math.round(st.confidence * 100)}%</span>
                            <input
                              type="range"
                              min={0.1}
                              max={1}
                              step={0.05}
                              value={st.confidence}
                              onChange={(e) =>
                                setRevScores((prev) => ({
                                  ...prev,
                                  [d.id]: { ...prev[d.id], confidence: Number(e.target.value) },
                                }))
                              }
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="row-between">
              <span className="muted" style={{ fontSize: "12px" }}>
                Admitted reviews immediately receive a verifiable Ed25519 receipt and contribute to calibrated rankings.
              </span>
              <button type="submit" id="hr-submit-btn" className="btn btn-primary" disabled={submittingReview}>
                {submittingReview ? "Verifying & Signing..." : "Submit Review & Mint Receipt"}
              </button>
            </div>
          </form>
        )}

        {/* TAB 5: AUTHOR REBUTTAL */}
        {activeTab === "rebuttal" && (
          <div className="stack-md">
            {rebuttals.map((rb) => (
              <div key={rb.id} className="card">
                <div className="row-between" style={{ marginBottom: "8px" }}>
                  <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                    <MessageSquare size={14} />
                    <strong>{rb.authorName}</strong>
                    {rb.authorOrcid && <span className="badge badge-verified">ORCID {rb.authorOrcid}</span>}
                    {rb.linkedVersion && <span className="badge badge-accent">Version: {rb.linkedVersion}</span>}
                  </div>
                  <span className="font-mono muted" style={{ fontSize: "12px" }}>
                    {rb.createdAt.slice(0, 10)}
                  </span>
                </div>
                <p style={{ margin: 0, lineHeight: 1.65 }}>{rb.responseMd}</p>
              </div>
            ))}

            <form onSubmit={handleSubmitRebuttal} className="card stack-md">
              <h3 className="font-serif" style={{ fontSize: "19px" }}>
                Post Official Author Rebuttal / Revision Note
              </h3>
              <div className="card-grid-3">
                <label className="stack-sm">
                  <span style={{ fontSize: "12px", fontWeight: 600 }}>Corresponding Author Name *</span>
                  <input
                    className="input"
                    required
                    placeholder="e.g. D. Lee"
                    value={rebName}
                    onChange={(e) => setRebName(e.target.value)}
                  />
                </label>
                <label className="stack-sm">
                  <span style={{ fontSize: "12px", fontWeight: 600 }}>ORCID iD</span>
                  <input
                    className="input font-mono"
                    placeholder="0000-0002-4182-1940"
                    value={rebOrcid}
                    onChange={(e) => setRebOrcid(e.target.value)}
                  />
                </label>
                <label className="stack-sm">
                  <span style={{ fontSize: "12px", fontWeight: 600 }}>Linked Preprint Revision</span>
                  <input
                    className="input font-mono"
                    value={rebVersion}
                    onChange={(e) => setRebVersion(e.target.value)}
                  />
                </label>
              </div>
              <label className="stack-sm">
                <span style={{ fontSize: "12px", fontWeight: 600 }}>Author Response (min 20 chars) *</span>
                <textarea
                  className="textarea"
                  required
                  minLength={20}
                  placeholder="Address specific reviewer findings, clarify assumptions, or link revised proofs/code commits..."
                  value={rebText}
                  onChange={(e) => setRebText(e.target.value)}
                />
              </label>
              <div>
                <button type="submit" className="btn btn-primary" disabled={submittingRebuttal}>
                  {submittingRebuttal ? "Submitting..." : "Publish Author Response"}
                </button>
              </div>
            </form>
          </div>
        )}
      </section>
    </div>
  );
}
