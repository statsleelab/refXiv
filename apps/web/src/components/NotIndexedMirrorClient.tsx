"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRight, Sparkles } from "lucide-react";

export function NotIndexedMirrorClient({
  identifier,
  canonicalPreview,
}: {
  identifier: string;
  canonicalPreview: string;
}) {
  const router = useRouter();
  const [codeUrl, setCodeUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleIngest() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/papers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          identifier,
          codeUrl: codeUrl.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || "Ingestion failed");
        return;
      }
      router.push(`/paper/${data.canonicalId}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Network error");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="card" style={{ maxWidth: "740px", margin: "24px auto" }}>
      <span className="eyebrow">URL MIRROR · LIVE INGESTION</span>
      <h1 className="font-serif" style={{ fontSize: "28px", marginBottom: "10px" }}>
        This preprint is not yet indexed on RefXiv
      </h1>
      <p className="secondary" style={{ margin: "0 0 18px" }}>
        Detected canonical target <code className="font-mono">{canonicalPreview}</code>. Trigger RefXiv&apos;s live
        pipeline to fetch metadata from arXiv/Crossref/OpenAlex, run the prompt-injection sanitizer, generate an
        identity-blind packet, verify references, and decompose open review tasks in seconds.
      </p>

      <label className="stack-sm" style={{ marginBottom: "16px" }}>
        <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Optional Code / Data Repository URL</span>
        <input
          className="input"
          placeholder="https://github.com/org/repo"
          value={codeUrl}
          onChange={(e) => setCodeUrl(e.target.value)}
        />
      </label>

      {error && (
        <p style={{ color: "var(--status-flag-fg)", fontSize: "13px", marginBottom: "12px" }}>{error}</p>
      )}

      <button type="button" id="mirror-ingest-now-btn" className="btn btn-primary" onClick={handleIngest} disabled={loading}>
        <Sparkles size={14} />
        <span>{loading ? "Fetching & Auditing Citations..." : "Ingest & Run Deterministic Citation Audit Now"}</span>
        <ArrowRight size={14} />
      </button>
    </div>
  );
}
