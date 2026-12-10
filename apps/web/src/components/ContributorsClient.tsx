"use client";

import Link from "next/link";
import { useState } from "react";
import type { ContributorProfile } from "@/lib/types";

interface EnrichedContributor extends ContributorProfile {
  aiReviews: number;
  humanReviews: number;
  totalReviews: number;
  auditsPerformed: number;
  totalPoints: number;
  criticalFindings: number;
  confirmRate: number | null;
  modelsUsed: string[];
}

export function ContributorsClient({
  data,
}: {
  data: {
    computeDonors: EnrichedContributor[];
    humanAuditors: EnrichedContributor[];
    labs: Array<{ lab: string; members: number; points: number; reviews: number }>;
    countries: Array<{ country: string; contributors: number; points: number; reviews: number }>;
  };
}) {
  const [tab, setTab] = useState<"donors" | "auditors" | "labs" | "countries">("donors");

  return (
    <div className="stack-md">
      <div className="tabs-row">
        <button type="button" className={`tab-btn${tab === "donors" ? " active" : ""}`} onClick={() => setTab("donors")}>
          Compute &amp; Agent Donors ({data.computeDonors.length})
        </button>
        <button type="button" className={`tab-btn${tab === "auditors" ? " active" : ""}`} onClick={() => setTab("auditors")}>
          Human Reviewers &amp; Auditors ({data.humanAuditors.length})
        </button>
        <button type="button" className={`tab-btn${tab === "labs" ? " active" : ""}`} onClick={() => setTab("labs")}>
          Labs &amp; Groups ({data.labs.length})
        </button>
        <button type="button" className={`tab-btn${tab === "countries" ? " active" : ""}`} onClick={() => setTab("countries")}>
          Countries ({data.countries.length})
        </button>
      </div>

      {(tab === "donors" || tab === "auditors") && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Rank</th>
                <th>Contributor &amp; Affiliation</th>
                <th>Verified Points</th>
                <th>AI / Human Reviews</th>
                <th>Micro-Audits</th>
                <th>Human Confirm Rate</th>
                <th>Critical Catches</th>
              </tr>
            </thead>
            <tbody>
              {(tab === "donors" ? data.computeDonors : data.humanAuditors).map((c, idx) => (
                <tr key={c.handle}>
                  <td className="font-mono muted">{idx + 1}</td>
                  <td>
                    <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                      <Link href={`/u/${c.handle}`} style={{ fontWeight: 600 }}>
                        {c.displayName}
                      </Link>
                      <span className="font-mono muted" style={{ fontSize: "12px" }}>
                        @{c.handle}
                      </span>
                      {c.orcidId && (
                        <span className="badge badge-neutral" title="Typed by the contributor; RefXiv has not checked it">
                          ORCID (self-reported)
                        </span>
                      )}
                    </div>
                    <div className="muted" style={{ fontSize: "12px" }}>
                      {c.affiliation || "Independent"} · {c.country || "Global"}
                    </div>
                  </td>
                  <td className="font-mono" style={{ fontWeight: 700, color: "var(--accent-primary)" }}>
                    {c.totalPoints.toLocaleString()}
                  </td>
                  <td className="font-mono" style={{ fontSize: "12.5px" }}>
                    {c.aiReviews} AI · {c.humanReviews} Human
                  </td>
                  <td className="font-mono">{c.auditsPerformed}</td>
                  <td className="font-mono">
                    {c.confirmRate !== null ? `${c.confirmRate}%` : "—"}
                  </td>
                  <td className="font-mono">{c.criticalFindings}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "labs" && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Lab / Research Group</th>
                <th>Contributors</th>
                <th>Verified Reviews</th>
                <th>Total Verification Points</th>
              </tr>
            </thead>
            <tbody>
              {data.labs.map((l, idx) => (
                <tr key={l.lab}>
                  <td className="font-mono muted">{idx + 1}</td>
                  <td className="font-mono" style={{ fontWeight: 600 }}>
                    {l.lab}
                  </td>
                  <td className="font-mono">{l.members}</td>
                  <td className="font-mono">{l.reviews}</td>
                  <td className="font-mono" style={{ fontWeight: 700, color: "var(--accent-primary)" }}>
                    {l.points.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "countries" && (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Country</th>
                <th>Contributors</th>
                <th>Verified Reviews</th>
                <th>Total Points</th>
              </tr>
            </thead>
            <tbody>
              {data.countries.map((co, idx) => (
                <tr key={co.country}>
                  <td className="font-mono muted">{idx + 1}</td>
                  <td style={{ fontWeight: 600 }}>{co.country}</td>
                  <td className="font-mono">{co.contributors}</td>
                  <td className="font-mono">{co.reviews}</td>
                  <td className="font-mono" style={{ fontWeight: 700, color: "var(--accent-primary)" }}>
                    {co.points.toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
