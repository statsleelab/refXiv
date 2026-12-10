"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { filterAndSortRankedPapers, type RankingView } from "@/lib/scoring";
import type { RankedPaperRow } from "@/lib/types";
import { AlertTriangle, CheckCircle2, Code2, ShieldAlert, Users } from "lucide-react";

type ViewTab = RankingView;

const VIEW_TABS: Array<{ id: ViewTab; label: string; subtitle: string }> = [
  {
    id: "top",
    label: "Top Verified",
    subtitle: "Meets >=3 independent model families (or 2 + human) and >=50% verification coverage. Ordered by calibrated Empirical Bayes score.",
  },
  {
    id: "repro",
    label: "Reproducibility Champions",
    subtitle: "Preprints with public repositories, ranked by verified execution runs and Reproducibility Readiness score.",
  },
  {
    id: "debated",
    label: "Most Debated",
    subtitle: "Verified real preprints with multi-review score dispersion (SD). Priority queue for human domain experts to arbitrate.",
  },
  {
    id: "trending",
    label: "Trending",
    subtitle: "Highest review and human audit momentum over the past 7 days (excluding sandbox fixtures).",
  },
  {
    id: "flagged",
    label: "Citation & Integrity Watch",
    subtitle: "Unresolved verification flags (phantom references, retracted citations, metadata mismatches, or prompt-injection alerts).",
  },
  {
    id: "all",
    label: "All Preprints",
    subtitle: "Complete catalog ordered strictly by verification tier (Eligible, Provisional, then Sandbox/Flagged) and calibrated rank.",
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

  // Keep the view and the search text in the address bar so a filtered list can be shared or
  // reloaded. replaceState does not navigate, so typing does not refetch the page.
  useEffect(() => {
    const params = new URLSearchParams();
    if (view !== "top") params.set("view", view);
    if (query.trim()) params.set("q", query.trim());
    const next = `${window.location.pathname}${params.size ? `?${params}` : ""}`;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(null, "", next);
    }
  }, [view, query]);

  const domains = useMemo(() => {
    const set = new Set<string>();
    for (const r of initialRows) {
      for (const d of r.paper.domains) set.add(d);
    }
    return ["All", ...Array.from(set).sort()];
  }, [initialRows]);

  const filtered = useMemo(() => {
    return filterAndSortRankedPapers(initialRows, {
      view,
      domain,
      query,
      minCoverage,
      humanAuditedOnly: humanOnly,
      citationCleanOnly: cleanOnly,
      codeOnly,
    });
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
                const reproScore =
                  scorecard.dimensions.find((d) => d.id === "reproducibility_readiness")?.calibratedMean ?? null;
                const rankTierLabel = paper.canonicalId.startsWith("demo:")
                  ? "Sandbox"
                  : paper.status === "flagged"
                  ? "Flagged"
                  : scorecard.eligibleForRanking
                  ? "Eligible"
                  : "Provisional";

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
                            <ShieldAlert size={11} /> Instruction-like text flagged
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
                        {rankTierLabel}
                      </span>
                    </td>
                    <td className="font-mono" style={{ fontSize: "12.5px" }}>
                      <div>
                        Calib: <strong>{scorecard.calibratedOverall?.toFixed(2) ?? "—"}</strong>
                      </div>
                      <div className="muted">
                        Raw: {scorecard.rawOverall?.toFixed(2) ?? "—"} · SD {scorecard.overallSd?.toFixed(2) ?? "—"}
                      </div>
                      {view === "repro" && (
                        <div style={{ color: "var(--accent-primary)", marginTop: "2px" }}>
                          Repro: <strong>{reproScore !== null ? `${reproScore.toFixed(1)}/10` : "—"}</strong>
                          {row.reproducibilitySuccessCount > 0
                            ? ` · ${row.reproducibilitySuccessCount} verified ${row.reproducibilitySuccessCount === 1 ? "run" : "runs"}`
                            : ""}
                        </div>
                      )}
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
                      <div>
                        {scorecard.independentModelFamilies} model{" "}
                        {scorecard.independentModelFamilies === 1 ? "family" : "families"}
                      </div>
                      <div className="muted">
                        {scorecard.humanReviewsCount} human · {scorecard.microAuditsCount}{" "}
                        {scorecard.microAuditsCount === 1 ? "audit" : "audits"}
                      </div>
                      {view === "trending" && (
                        <div style={{ color: "var(--accent-primary)", marginTop: "2px" }}>
                          Activity score: {row.recentActivityCount}
                        </div>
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
  );
}
