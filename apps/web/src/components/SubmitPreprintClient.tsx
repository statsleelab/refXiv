"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ArrowRight, CheckCircle2, Info, ShieldCheck } from "lucide-react";
import { describeSubmitResult } from "@/lib/submitResult";

const SAMPLE_IDS = [
  { label: "Attention Is All You Need (arXiv:1706.03762)", id: "1706.03762", code: "" },
  { label: "PRS-LDmix (bioRxiv 10.64898/2026.11.24.767901)", id: "10.64898/2026.11.24.767901", code: "https://github.com/statsleelab/PRS-LDmix" },
  { label: "AlphaFold (Nature DOI 10.1038/s41586-021-03819-2)", id: "10.1038/s41586-021-03819-2", code: "https://github.com/google-deepmind/alphafold" },
];

export function SubmitPreprintClient() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [codeUrl, setCodeUrl] = useState("");
  const [domain, setDomain] = useState("");
  const [loading, setLoading] = useState(false);
  const [stepMsg, setStepMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<{ url: string; title: string | null; message: string } | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!identifier.trim()) return;
    setLoading(true);
    setError(null);
    setExisting(null);
    setStepMsg("Fetching metadata and full text, then checking the reference list… this can take up to a minute.");

    try {
      const res = await fetch("/api/v1/papers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          identifier: identifier.trim(),
          codeUrl: codeUrl.trim() || null,
          domains: domain ? [domain] : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || "Unable to ingest preprint");
        setStepMsg(null);
        return;
      }

      const outcome = describeSubmitResult(data);
      if (outcome.kind === "existing") {
        // Stay on this page so the notice is seen; the link opens the paper that is already here.
        setStepMsg(null);
        setExisting({ url: outcome.url, title: outcome.title, message: outcome.message });
        return;
      }

      setStepMsg(outcome.message);
      router.push(outcome.url);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
      setStepMsg(null);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="stack-lg" style={{ maxWidth: "780px" }}>
      <form onSubmit={handleSubmit} className="card stack-md" id="submit-preprint-form">
        <div className="stack-sm">
          <label htmlFor="ingest-identifier-input" style={{ fontSize: "13px", fontWeight: 600 }}>
            Preprint URL, arXiv ID, bioRxiv/medRxiv DOI, or OpenReview URL *
          </label>
          <input
            id="ingest-identifier-input"
            className="input font-mono"
            required
            placeholder="e.g. 2408.06292, https://arxiv.org/abs/1706.03762, or 10.64898/2026.11.24.767901"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
          />
        </div>

        <div className="card-grid-2">
          <label className="stack-sm">
            <span style={{ fontSize: "13px", fontWeight: 600 }}>Code / Data Repository (optional)</span>
            <input
              id="ingest-code-input"
              type="url"
              className="input"
              placeholder="https://github.com/..."
              value={codeUrl}
              onChange={(e) => setCodeUrl(e.target.value)}
            />
          </label>

          <label className="stack-sm">
            <span style={{ fontSize: "13px", fontWeight: 600 }}>Primary Discipline Override (optional)</span>
            <select
              id="ingest-domain-select"
              className="select"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
            >
              <option value="">Auto-detect from metadata</option>
              <option value="Computer Science & AI">Computer Science &amp; AI</option>
              <option value="Biology & Genomics">Biology &amp; Genomics</option>
              <option value="Clinical Medicine">Clinical Medicine</option>
              <option value="Statistics & Methodology">Statistics &amp; Methodology</option>
              <option value="Mathematics">Mathematics</option>
              <option value="Physics">Physics</option>
              <option value="Climate & Earth Science">Climate &amp; Earth Science</option>
              <option value="Economics">Economics</option>
            </select>
          </label>
        </div>

        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
          <span className="muted" style={{ fontSize: "12px" }}>Quick fill:</span>
          {SAMPLE_IDS.map((s) => (
            <button
              key={s.id}
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setIdentifier(s.id);
                setCodeUrl(s.code);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>

        {stepMsg && (
          <div style={{ background: "var(--status-verified-bg)", color: "var(--status-verified-fg)", padding: "10px 12px", borderRadius: "var(--radius-sm)", fontSize: "13px", display: "flex", gap: "8px", alignItems: "center" }}>
            <CheckCircle2 size={15} />
            <span>{stepMsg}</span>
          </div>
        )}

        {existing && (
          <div
            id="submit-already-exists"
            role="status"
            style={{ background: "var(--status-warn-bg)", color: "var(--status-warn-fg)", padding: "10px 12px", borderRadius: "var(--radius-sm)", fontSize: "13px", display: "flex", gap: "8px", alignItems: "flex-start" }}
          >
            <Info size={15} style={{ flexShrink: 0, marginTop: "2px" }} />
            <div className="stack-sm">
              <strong>Already on RefXiv{existing.title ? `: ${existing.title}` : ""}</strong>
              <span>{existing.message}</span>
              <Link href={existing.url} style={{ color: "inherit", fontWeight: 600, textDecoration: "underline" }}>
                Open the existing paper page
              </Link>
            </div>
          </div>
        )}

        {error && (
          <div style={{ background: "var(--status-flag-bg)", color: "var(--status-flag-fg)", padding: "10px 12px", borderRadius: "var(--radius-sm)", fontSize: "13px" }}>
            {error}
          </div>
        )}

        <div className="row-between">
          <span className="muted" style={{ fontSize: "12px", display: "flex", alignItems: "center", gap: "6px" }}>
            <ShieldCheck size={14} /> Auto-runs Prompt-Injection Sanitizer, Blind Packet Redactor &amp; Layer-1 Citation Audit
          </span>
          <button type="submit" id="ingest-submit-btn" className="btn btn-primary" disabled={loading}>
            <span>{loading ? "Ingesting Live..." : "Ingest & Queue for Review"}</span>
            <ArrowRight size={14} />
          </button>
        </div>
      </form>
    </div>
  );
}
