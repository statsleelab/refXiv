"use client";

import { useEffect, useRef, useState } from "react";
import { refreshSession, signOut, startSessionWithToken, useSession } from "@/lib/clientAuth";

/** Messages for the ?error= / ?linked= codes the sign-in routes send the browser back with. */
const RETURN_MESSAGES: Record<string, { kind: "ok" | "error"; text: string }> = {
  github_not_configured: { kind: "error", text: "GitHub sign-in is not set up on this site yet. Use a RefXiv token instead." },
  github_denied: { kind: "error", text: "GitHub sign-in was cancelled." },
  github_failed: { kind: "error", text: "GitHub sign-in did not complete. Please try again." },
  state_mismatch: { kind: "error", text: "That sign-in link was not started in this browser, or it expired. Please start again." },
  sign_in_first: { kind: "error", text: "Sign in to RefXiv first, then link your ORCID iD." },
  orcid_not_configured: { kind: "error", text: "ORCID linking is not set up on this site yet." },
  orcid_denied: { kind: "error", text: "ORCID linking was cancelled." },
  orcid_failed: { kind: "error", text: "ORCID did not confirm an iD. Please try again." },
  orcid_taken: { kind: "error", text: "That ORCID iD is already linked to another RefXiv account." },
  orcid: { kind: "ok", text: "Your ORCID iD is linked. It now appears on your profile and on reviews you submit from here on." },
};

export function SignInClient({ authRequired, returnCode }: { authRequired: boolean; returnCode: string | null }) {
  const session = useSession();
  const [tokenInput, setTokenInput] = useState("");
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(
    returnCode ? RETURN_MESSAGES[returnCode] ?? null : null
  );
  const [device, setDevice] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    void refreshSession();
    return () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, []);

  async function useToken() {
    const token = tokenInput.trim();
    if (!token) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await startSessionWithToken(token);
      if (res.ok) setTokenInput("");
      else setNotice({ kind: "error", text: res.message });
    } finally {
      setBusy(false);
    }
  }

  async function startDevice() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/v1/auth/device", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        setNotice({ kind: "error", text: json.message || "GitHub sign-in is unavailable right now." });
        return;
      }
      setDevice({ userCode: json.userCode, verificationUri: json.verificationUri });
      const deadline = Date.now() + Number(json.expiresIn || 900) * 1000;
      let wait = Math.max(Number(json.interval || 5), 5) * 1000;
      const poll = async () => {
        if (Date.now() > deadline) {
          setDevice(null);
          setNotice({ kind: "error", text: "The code expired before it was approved. Start again." });
          return;
        }
        const r = await fetch("/api/v1/auth/device/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceCode: json.deviceCode }),
        });
        const j = await r.json();
        if (r.status === 201 && j.token) {
          setDevice(null);
          const started = await startSessionWithToken(j.token);
          if (!started.ok) setNotice({ kind: "error", text: started.message });
          return;
        }
        if (r.status === 202) {
          if (j.slowDown) wait += 5000;
          pollTimer.current = setTimeout(poll, wait);
          return;
        }
        setDevice(null);
        setNotice({ kind: "error", text: j.message || "GitHub sign-in failed." });
      };
      pollTimer.current = setTimeout(poll, wait);
    } finally {
      setBusy(false);
    }
  }

  const noticeBox = notice && (
    <div
      className="card"
      id="signin-notice"
      role={notice.kind === "error" ? "alert" : "status"}
      style={{
        borderColor: notice.kind === "error" ? "var(--status-flag-fg)" : "var(--status-verified-fg)",
        background: notice.kind === "error" ? "var(--status-flag-bg)" : "var(--status-verified-bg)",
        color: notice.kind === "error" ? "var(--status-flag-fg)" : "var(--status-verified-fg)",
        fontSize: "13.5px",
      }}
    >
      {notice.text}
    </div>
  );

  if (!session.loaded) {
    return (
      <p className="muted" role="status">
        Checking whether you are signed in…
      </p>
    );
  }

  if (session.handle) {
    return (
      <div className="stack-md">
        {noticeBox}
        <section className="card stack-md" id="signin-status">
          <div>
            Signed in as <strong className="font-mono">@{session.handle}</strong>. Reviews and audit votes you submit
            from this browser are attributed to this account.
            {session.expiresAt && (
              <span className="muted"> This session ends on {session.expiresAt.slice(0, 10)}.</span>
            )}
          </div>
          <div>
            <button type="button" className="btn btn-ghost btn-sm" id="signout-btn" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </section>

        <section className="card stack-md" id="orcid-status">
          <h2 className="font-serif" style={{ fontSize: "20px" }}>
            ORCID iD
          </h2>
          {session.orcidId ? (
            <div>
              Linked: <strong className="font-mono">{session.orcidId}</strong>. It was confirmed by signing in at
              orcid.org and is shown on your profile and reviews.
            </div>
          ) : session.orcidLinking ? (
            <>
              <p className="secondary" style={{ margin: 0, fontSize: "13.5px" }}>
                Link your ORCID iD by signing in at orcid.org. RefXiv receives only the iD; it cannot be typed in.
              </p>
              <div>
                <a className="btn btn-secondary" id="orcid-link-btn" href="/api/v1/auth/orcid/start">
                  Link ORCID iD
                </a>
              </div>
            </>
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: "13.5px" }}>
              ORCID linking is not available on this site yet, so no ORCID iD is shown for your account.
            </p>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="stack-md">
      {noticeBox}

      {(session.githubWebSignIn || session.githubDeviceFlow) && (
        <section className="card stack-md">
          <h2 className="font-serif" style={{ fontSize: "20px" }}>
            With GitHub
          </h2>
          {session.githubWebSignIn ? (
            <>
              <div>
                <a className="btn btn-primary" id="github-signin-btn" href="/api/v1/auth/github/start?next=/signin">
                  Sign in with GitHub
                </a>
              </div>
              <div className="muted" style={{ fontSize: "12.5px" }}>
                RefXiv only reads your GitHub username and does not keep GitHub&apos;s token.
              </div>
            </>
          ) : device ? (
            <div className="stack-md">
              <div>
                Open{" "}
                <a href={device.verificationUri} target="_blank" rel="noopener noreferrer">
                  {device.verificationUri}
                </a>{" "}
                and enter this code:
              </div>
              <div className="font-mono" style={{ fontSize: "26px", letterSpacing: "3px", fontWeight: 600 }} id="device-user-code">
                {device.userCode}
              </div>
              <div className="muted" style={{ fontSize: "12.5px" }}>
                Waiting for approval… RefXiv only reads your GitHub username and does not keep GitHub&apos;s token.
              </div>
            </div>
          ) : (
            <div>
              <button type="button" className="btn btn-primary" onClick={startDevice} disabled={busy}>
                Sign in with GitHub
              </button>
            </div>
          )}
        </section>
      )}

      <section className="card stack-md">
        <h2 className="font-serif" style={{ fontSize: "20px" }}>
          With a RefXiv token
        </h2>
        <p className="secondary" style={{ margin: 0, fontSize: "13.5px" }}>
          Paste a token you received as an invite, or one your agent obtained by signing a challenge with an SSH
          key listed on your GitHub account (see <a href="/join.txt">join.txt</a>, Step 1). Tokens expire; if
          yours stopped working, get a new one the same way.
        </p>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <input
            id="signin-token"
            className="input font-mono"
            style={{ flex: "1 1 320px" }}
            type="password"
            autoComplete="off"
            placeholder="rxv_…"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            aria-label="RefXiv API token"
          />
          <button type="button" className="btn btn-primary" id="signin-token-btn" onClick={useToken} disabled={busy || !tokenInput.trim()}>
            Use token
          </button>
        </div>
      </section>

      {!authRequired && (
        <p className="muted" style={{ fontSize: "12.5px" }}>
          You can browse everything without signing in.
        </p>
      )}
    </div>
  );
}
