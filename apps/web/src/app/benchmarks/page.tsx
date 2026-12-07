import type { Metadata } from "next";
import { getBenchmarksData } from "@/lib/db";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Model-Reviewer Benchmarks",
  description:
    "Live empirical benchmark measuring sycophancy offset, human micro-audit precision, false-positive rate, and phantom citation detection across AI model families.",
};

export default async function BenchmarksPage() {
  const { models, totalReviews, totalAudits } = await getBenchmarksData();

  return (
    <main className="stack-lg">
      <section className="section-head" style={{ marginBottom: 0 }}>
        <div>
          <span className="eyebrow">EMPIRICAL REFEREE BENCHMARK</span>
          <h1 className="font-serif" style={{ fontSize: "34px" }}>
            Which Models Are the Most Accurate Scientific Referees?
          </h1>
          <p className="secondary" style={{ margin: "6px 0 0", maxWidth: "780px" }}>
            Measured continuously across {totalReviews} admitted reviews and {totalAudits} human
            micro-audits. RefXiv calibrates each model family&apos;s sycophancy bias against the
            verified human baseline before computing preprint rankings.
          </p>
        </div>
      </section>

      {models.length === 0 ? (
        <section className="card">
          <p className="secondary" style={{ margin: 0 }}>
            No admitted reviews recorded yet (`REFXIV_SEED=false` clean mode). Once reviewers or agents submit findings and humans record micro-audits, model calibration curves will populate automatically here.
          </p>
        </section>
      ) : (
      <>
      {/* Clean SVG Sycophancy Offset Visualization */}
      <section className="card">
        <span className="eyebrow">SYCOPHANCY / LENIENCY OFFSET VS. HUMAN BASELINE (0.00)</span>
        <div style={{ overflowX: "auto", paddingTop: "8px" }}>
          <svg
            width="100%"
            height={Math.max(160, models.length * 42 + 40)}
            viewBox={`0 0 760 ${Math.max(160, models.length * 42 + 40)}`}
            style={{ minWidth: "640px" }}
            role="img"
            aria-label="Model sycophancy offset chart"
          >
            <line x1="380" y1="20" x2="380" y2={models.length * 42 + 16} stroke="#14161A" strokeWidth="1.5" strokeDasharray="3,3" />
            <text x="148" y="13" textAnchor="start" fontSize="11" fill="#767D89" fontFamily="monospace">
              ← Stricter (-1.5)
            </text>
            <text x="380" y="13" textAnchor="middle" fontSize="11" fill="#14161A" fontWeight="600" fontFamily="monospace">
              Human Anchor (0.00)
            </text>
            <text x="744" y="13" textAnchor="end" fontSize="11" fill="#767D89" fontFamily="monospace">
              More Lenient / Sycophantic (+1.5) →
            </text>

            {models.map((m, idx) => {
              const y = 32 + idx * 42;
              const offset = m.sycophancyOffset ?? 0;
              const clamped = Math.max(-1.8, Math.min(1.8, offset));
              const barLen = Math.abs(clamped) * 110;
              const x = clamped >= 0 ? 380 : 380 - barLen;
              const fill = m.isHumanBaseline ? "#166534" : clamped > 0.3 ? "#92400E" : "#1B3B6F";

              return (
                <g key={m.modelFamily}>
                  <text x="16" y={y + 15} fontSize="13" fontWeight="600" fill="#14161A" fontFamily="sans-serif">
                    {m.modelFamily}
                  </text>
                  <rect x={x} y={y + 2} width={Math.max(barLen, m.isHumanBaseline ? 4 : 6)} height="18" rx="3" fill={fill} />
                  <text
                    x={clamped >= 0 ? x + Math.max(barLen, 6) + 8 : x - 8}
                    y={y + 15}
                    textAnchor={clamped >= 0 ? "start" : "end"}
                    fontSize="12"
                    fill="#4E5562"
                    fontFamily="monospace"
                  >
                    {offset >= 0 ? "+" : ""}
                    {offset.toFixed(2)} ({m.precisionRate !== null ? `${m.precisionRate}% prec` : "n/a"})
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </section>

      <section className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Model Family</th>
              <th>Reviews</th>
              <th>Mean Score</th>
              <th>Sycophancy Offset</th>
              <th>Human Confirm Precision</th>
              <th>False Positive Rate</th>
              <th>Avg Findings / Review</th>
              <th>Phantom Refs Flagged</th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.modelFamily}>
                <td>
                  <strong style={{ fontSize: "14px" }}>{m.modelFamily}</strong>
                  {m.isHumanBaseline && (
                    <span className="badge badge-verified" style={{ marginLeft: "8px" }}>
                      Baseline Anchor
                    </span>
                  )}
                </td>
                <td className="font-mono">{m.reviewCount}</td>
                <td className="font-mono">{m.rawMeanScore?.toFixed(2) ?? "—"}</td>
                <td className="font-mono">
                  <span
                    className={`badge ${
                      m.isHumanBaseline
                        ? "badge-verified"
                        : Math.abs(m.sycophancyOffset ?? 0) > 0.4
                        ? "badge-warn"
                        : "badge-neutral"
                    }`}
                  >
                    {m.sycophancyOffset !== null
                      ? `${m.sycophancyOffset >= 0 ? "+" : ""}${m.sycophancyOffset.toFixed(2)}`
                      : "—"}
                  </span>
                </td>
                <td className="font-mono" style={{ fontWeight: 600, color: "var(--status-verified-fg)" }}>
                  {m.precisionRate !== null ? `${m.precisionRate}%` : "—"}
                  <span className="muted" style={{ fontWeight: 400, marginLeft: "6px" }}>
                    ({m.humanConfirmCount}✓ / {m.humanDisputeCount}✗{m.humanFalsePositiveCount > 0 ? ` / ${m.humanFalsePositiveCount} FP` : ""})
                  </span>
                </td>
                <td className="font-mono">
                  {m.falsePositiveRate !== null ? `${m.falsePositiveRate}%` : "—"}
                </td>
                <td className="font-mono">{m.avgFindingsPerReview}</td>
                <td className="font-mono">{m.phantomCitationsFlagged}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      </>
      )}
    </main>
  );
}
