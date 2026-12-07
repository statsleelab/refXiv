"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { RankedPaperRow } from "@/lib/types";
import { AlertTriangle, CheckCircle2, Code2, ShieldAlert, Users } from "lucide-react";

type ViewTab = "top" | "repro" | "debated" | "trending" | "flagged" | "all";

const VIEW_TABS: Array<{ id: ViewTab; label: string; subtitle: string }> = [
  {
    id: "top",
    label: "Top Verified",
    subtitle: "Meets >=3 independent model families (or 2 + human) and >=50% verification coverage. Ordered by calibrated Empirical Bayes score.",
  },
  {
    id: "repro",
    label: "Reproducibility Champions",
    subtitle: "Preprints with public repositories where code artifacts and manuscript tables were independently verified.",
  },
  {
    id: "debated",
    label: "Most Debated",
    subtitle: "High reviewer disagreement (SD). Priority queue for human domain experts to arbitrate.",
  },
  {
    id: "trending",
    label: "Trending",
    subtitle: "Highest review and audit momentum over the past 7 days.",
  },
  {
    id: "flagged",
    label: "Citation & Integrity Watch",
    subtitle: "Unresolved verification flags (phantom references, retracted citations, or prompt-injection alerts). Author rebuttals are linked alongside.",
  },
  {
    id: "all",
    label: "All Preprints",
    subtitle: "Complete catalog including newly queued papers awaiting coverage thresholds.",
  },
];

export function RankingsClient({
  initialRows,
  initialQuery = "",
  initialView = "top",
}: {
  initialRows: RankedPaperRow[];
  initialQuery?: string;
  initialView?: ViewTab;
}) {
  const [view, setView] = useState<ViewTab>(initialView);
  const [domain, setDomain] = useState<string>("All");
  const [query, setQuery] = useState<string>(initialQuery);
  const [minCoverage, setMinCoverage] = useState<number>(0);
  const [humanOnly, setHumanOnly] = useState<boolean>(false);
  const [cleanOnly, setCleanOnly] = useState<boolean>(false);
  const [codeOnly, setCodeOnly] = useState<boolean>(false);

  const domains = useMemo(() => {
    const set = new Set<string>();
    for (const r of initialRows) {
      for (const d of r.paper.domains) set.add(d);
    }
    return ["All", ...Array.from(set).sort()];
  }, [initialRows]);

  const filtered = useMemo(() => {
    let list = [...initialRows];

    if (domain !== "All") {
      list = list.filter((r) => r.paper.domains.includes(domain));
    }
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter(
        (r) =>
          r.paper.title.toLowerCase().includes(q) ||
          r.paper.canonicalId.toLowerCase().includes(q) ||
          r.paper.abstract.toLowerCase().includes(q)
      );
    }
    if (minCoverage > 0) {
      list = list.filter((r) => r.scorecard.coveragePercent >= minCoverage);
    }
    if (humanOnly) {
      list = list.filter((r) => r.scorecard.humanReviewsCount > 0 || r.scorecard.microAuditsCount > 0);
    }
    if (cleanOnly) {
      list = list.filter((r) => r.phantomCitationCount === 0 && r.retractedCitationCount === 0);
    }
    if (codeOnly) {
      list = list.filter((r) => Boolean(r.paper.codeUrl));
    }

    if (view === "top") {
      list = list.filter((r) => r.scorecard.eligibleForRanking && r.paper.status !== "flagged");
      list.sort((a, b) => (b.scorecard.empiricalBayesRankScore ?? 0) - (a.scorecard.empiricalBayesRankScore ?? 0));
    } else if (view === "repro") {
      list = list.filter((r) => Boolean(r.paper.codeUrl));
      list.sort((a, b) => {
        if (b.reproducibilitySuccessCount !== a.reproducibilitySuccessCount) {
          return b.reproducibilitySuccessCount - a.reproducibilitySuccessCount;
        }
        const rA = a.scorecard.dimensions.find((d) => d.id === "reproducibility_readiness")?.calibratedMean ?? 0;
        const rB = b.scorecard.dimensions.find((d) => d.id === "reproducibility_readiness")?.calibratedMean ?? 0;
        return rB - rA;
      });
    } else if (view === "debated") {
      list.sort((a, b) => (b.scorecard.overallSd ?? 0) - (a.scorecard.overallSd ?? 0));
    } else if (view === "trending") {
      list.sort((a, b) => b.recentActivityCount - a.recentActivityCount);
    } else if (view === "flagged") {
      list = list.filter(
        (r) =>
          r.phantomCitationCount > 0 ||
          r.retractedCitationCount > 0 ||
          r.paper.injectionFlags.length > 0 ||
          r.paper.status === "flagged"
      );
      list.sort(
        (a, b) =>
          b.phantomCitationCount +
          b.retractedCitationCount +
          b.paper.injectionFlags.length -
          (a.phantomCitationCount + a.retractedCitationCount + a.paper.injectionFlags.length)
      );
    } else {
      list.sort((a, b) => (b.scorecard.empiricalBayesRankScore ?? 0) - (a.scorecard.empiricalBayesRankScore ?? 0));
    }

    return list;
  }, [initialRows, view, domain, query, minCoverage, humanOnly, cleanOnly, codeOnly]);

  const activeMeta = VIEW_TABS.find((v) => v.id === view)!;

  return (
    <div className="stack-md">
      <div className="tabs-row" role="tablist" aria-label="Ranking Views">
        {VIEW_TABS.map((t) => (
          <button
            key={t.id}
            id={`rank-tab-${t.id}`}
            role="tab"
            aria-selected={view === t.id}
            type="button"
            className={`tab-btn${view === t.id ? " active" : ""}`}
            onClick={() => setView(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      <p className="secondary" style={{ margin: "0 0 6px", fontSize: "13.5px" }}>
        {activeMeta.subtitle}
      </p>

      <div className="filter-bar">
        <input
          id="rankings-search-input"
          type="text"
          className="input"
          style={{ minWidth: "230px", flex: "1 1 230px" }}
          placeholder="Filter by title, arXiv ID, DOI, or keyword..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />

        <select
          id="rankings-domain-select"
          className="select"
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
          aria-label="Filter by scientific domain"
        >
          {domains.map((d) => (
            <option key={d} value={d}>
              {d === "All" ? "All Disciplines" : d}
            </option>
          ))}
        </select>

        <select
          id="rankings-coverage-select"
          className="select"
          value={minCoverage}
          onChange={(e) => setMinCoverage(Number(e.target.value))}
          aria-label="Minimum verification coverage"
        >
          <option value={0}>Any Coverage %</option>
          <option value={25}>Coverage ≥ 25%</option>
          <option value={50}>Coverage ≥ 50%</option>
          <option value={75}>Coverage ≥ 75%</option>
        </select>

        <button
          type="button"
          id="filter-human-audited"
          aria-pressed={humanOnly}
          className={`toggle-chip${humanOnly ? " active" : ""}`}
          onClick={() => setHumanOnly(!humanOnly)}
        >
          <Users size={13} />
          <span>Human Audited</span>
        </button>

        <button
          type="button"
          id="filter-citation-clean"
          aria-pressed={cleanOnly}
          className={`toggle-chip${cleanOnly ? " active" : ""}`}
          onClick={() => setCleanOnly(!cleanOnly)}
        >
          <CheckCircle2 size={13} />
          <span>Citation Clean</span>
        </button>

        <button
          type="button"
          id="filter-code-available"
          aria-pressed={codeOnly}
          className={`toggle-chip${codeOnly ? " active" : ""}`}
          onClick={() => setCodeOnly(!codeOnly)}
        >
          <Code2 size={13} />
          <span>Code Available</span>
        </button>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Preprint &amp; Discipline</th>
              <th>Calibrated Rank</th>
              <th>Raw Mean / SD</th>
              <th>Coverage</th>
              <th>Citation Health</th>
              <th>Independence</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: "center", padding: "32px", color: "var(--ink-muted)" }}>
                  No preprints match the current filter combination.
                </td>
              </tr>
            ) : (
              filtered.map((row, idx) => {
                const { paper, scorecard } = row;
                const ch = paper.citationHealth;
                const hasFlag =
                  ch.phantom_suspect > 0 || ch.retracted > 0 || paper.injectionFlags.length > 0;

                return (
                  <tr key={paper.id}>
                    <td className="font-mono" style={{ fontWeight: 600, color: "var(--ink-muted)" }}>
                      {idx + 1}
                    </td>
                    <td style={{ maxWidth: "440px" }}>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "5px" }}>
                        <span className="badge badge-neutral">{paper.canonicalId}</span>
                        {paper.canonicalId.startsWith("demo:") && (
                          <span className="badge badge-warn">SANDBOX FIXTURE</span>
                        )}
                        {paper.domains.slice(0, 2).map((d) => (
                          <span key={d} className="badge badge-accent">
                            {d}
                          </span>
                        ))}
                        {paper.codeUrl && <span className="badge badge-neutral">Code</span>}
                        {paper.injectionFlags.length > 0 && (
                          <span className="badge badge-flag">
                            <ShieldAlert size={11} /> Prompt Injection Stripped
                          </span>
                        )}
                      </div>
                      <Link
                        href={`/paper/${paper.canonicalId}`}
                        className="font-serif"
                        style={{ fontSize: "16.5px", fontWeight: 600, color: "var(--ink-primary)", display: "block" }}
                      >
                        {paper.title}
                      </Link>
                      <span className="muted" style={{ fontSize: "12px" }}>
                        Published {paper.publishedAt}
                      </span>
                    </td>
                    <td>
                      <div className="font-mono" style={{ fontSize: "18px", fontWeight: 700, color: "var(--accent-primary)" }}>
                        {scorecard.empiricalBayesRankScore !== null ? scorecard.empiricalBayesRankScore.toFixed(2) : "—"}
                      </div>
                      <span className="muted" style={{ fontSize: "11px" }}>
                        {scorecard.eligibleForRanking ? "Eligible" : "Provisional"}
                      </span>
                    </td>
                    <td className="font-mono" style={{ fontSize: "12.5px" }}>
                      <div>
                        Calib: <strong>{scorecard.calibratedOverall?.toFixed(2) ?? "—"}</strong>
                      </div>
                      <div className="muted">
                        Raw: {scorecard.rawOverall?.toFixed(2) ?? "—"} · SD {scorecard.overallSd?.toFixed(2) ?? "—"}
                      </div>
                    </td>
                    <td style={{ minWidth: "125px" }}>
                      <div className="row-between" style={{ fontSize: "12px", marginBottom: "4px" }}>
                        <span className="font-mono" style={{ fontWeight: 600 }}>
                          {scorecard.coveragePercent}%
                        </span>
                        <span className="muted">
                          {scorecard.tasksCompleted}/{scorecard.tasksTotal}
                        </span>
                      </div>
                      <div className="bar-track">
                        <div
                          className={`bar-fill ${scorecard.coveragePercent >= 50 ? "verified" : ""}`}
                          style={{ width: `${Math.min(100, scorecard.coveragePercent)}%` }}
                        />
                      </div>
                    </td>
                    <td>
                      {hasFlag ? (
                        <span className="badge badge-flag">
                          <AlertTriangle size={11} />
                          {ch.phantom_suspect} phantom · {ch.retracted} retracted
                        </span>
                      ) : ch.mismatch > 0 ? (
                        <span className="badge badge-warn">
                          {ch.verified}/{ch.total} ok · {ch.mismatch} mismatch
                        </span>
                      ) : (
                        <span className="badge badge-verified">
                          {ch.verified}/{ch.total} verified
                        </span>
                      )}
                    </td>
                    <td className="font-mono" style={{ fontSize: "12px" }}>
                      <div>{scorecard.independentModelFamilies} model families</div>
                      <div className="muted">
                        {scorecard.humanReviewsCount} human · {scorecard.microAuditsCount} audits
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
