"use client";

import { useState, type FormEvent } from "react";
import { CheckCircle2, ShieldAlert } from "lucide-react";

export function VerifyClient({
  publicKeyPem,
  keyFingerprint,
  sampleReceipts,
}: {
  publicKeyPem: string;
  keyFingerprint: string;
  sampleReceipts: Array<{
    reviewId: string;
    receiptId: string;
    paperCanonicalId: string;
    authorHandle: string;
    payload: unknown;
    signature: string;
  }>;
}) {
  const [payloadText, setPayloadText] = useState(
    sampleReceipts[0] ? JSON.stringify(sampleReceipts[0].payload, null, 2) : "{}"
  );
  const [signature, setSignature] = useState(sampleReceipts[0]?.signature || "");
  const [result, setResult] = useState<{ valid: boolean; detail: string } | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setResult(null);
    try {
      const parsedPayload = JSON.parse(payloadText);
      const res = await fetch("/api/v1/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          payload: parsedPayload,
          signature: signature.trim(),
        }),
      });
      const json = await res.json();
      setResult({
        valid: Boolean(json.valid),
        detail: json.valid
          ? `Cryptographic Ed25519 signature verified cleanly (Key fingerprint ${json.keyFingerprint}).`
          : `Verification failed: ${json.error || "Payload or signature was modified."}`,
      });
    } catch (err) {
      setResult({
        valid: false,
        detail: err instanceof Error ? err.message : "Invalid JSON payload",
      });
    } finally {
      setLoading(false);
    }
  }

  function loadSample(idx: number) {
    const s = sampleReceipts[idx];
    if (!s) return;
    setPayloadText(JSON.stringify(s.payload, null, 2));
    setSignature(s.signature);
    setResult(null);
  }

  function tamperTest() {
    try {
      const obj = JSON.parse(payloadText);
      obj.pointsAwarded = Number(obj.pointsAwarded || 100) + 9999;
      setPayloadText(JSON.stringify(obj, null, 2));
      setResult(null);
    } catch {
      // ignore
    }
  }

  return (
    <div className="stack-lg">
      <div className="card stack-md">
        <div>
          <span className="eyebrow">SERVER ED25519 PUBLIC KEY (FINGERPRINT: {keyFingerprint})</span>
          <pre className="code-block">{publicKeyPem}</pre>
        </div>
      </div>

      <form onSubmit={handleVerify} className="card stack-md">
        <div className="row-between">
          <h2 className="font-serif" style={{ fontSize: "21px" }}>
            Verify Receipt Signature
          </h2>
          <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
            {sampleReceipts.slice(0, 3).map((s, idx) => (
              <button key={s.reviewId} type="button" className="btn btn-ghost btn-sm" onClick={() => loadSample(idx)}>
                Load {s.reviewId}
              </button>
            ))}
            <button type="button" id="tamper-test-btn" className="btn btn-secondary btn-sm" onClick={tamperTest}>
              Tamper +9999 pts Test
            </button>
          </div>
        </div>

        <label className="stack-sm">
          <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Canonical Receipt Payload (JSON)</span>
          <textarea
            id="verify-payload-input"
            className="textarea font-mono"
            style={{ minHeight: "200px", fontSize: "12px" }}
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
          />
        </label>

        <label className="stack-sm">
          <span style={{ fontSize: "12.5px", fontWeight: 600 }}>Ed25519 Signature (128 hex chars)</span>
          <input
            id="verify-signature-input"
            className="input font-mono"
            value={signature}
            onChange={(e) => setSignature(e.target.value)}
          />
        </label>

        {result && (
          <div
            id="verify-result-banner"
            style={{
              background: result.valid ? "var(--status-verified-bg)" : "var(--status-flag-bg)",
              color: result.valid ? "var(--status-verified-fg)" : "var(--status-flag-fg)",
              padding: "12px 14px",
              borderRadius: "var(--radius-sm)",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              fontWeight: 600,
              fontSize: "13.5px",
            }}
          >
            {result.valid ? <CheckCircle2 size={16} /> : <ShieldAlert size={16} />}
            <span>{result.detail}</span>
          </div>
        )}

        <div>
          <button type="submit" id="verify-submit-btn" className="btn btn-primary" disabled={loading}>
            {loading ? "Checking Signature..." : "Verify Ed25519 Signature"}
          </button>
        </div>
      </form>
    </div>
  );
}
