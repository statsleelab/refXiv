"use client";

import { useEffect, useRef, useState } from "react";
import { clearSession, getStoredHandle, getStoredToken, storeSession } from "@/lib/clientAuth";

export function SignInClient({ deviceFlow, authRequired }: { deviceFlow: boolean; authRequired: boolean }) {
  const [handle, setHandle] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [device, setDevice] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Confirm a stored token is still valid rather than trusting what localStorage says.
    const token = getStoredToken();
    if (!token) return;
    fetch("/api/v1/auth/whoami", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (j.authenticated) setHandle(j.handle);
        else {
          clearSession();
          setNotice("Your saved token is no longer valid. Sign in again.");
        }
      })
      .catch(() => setHandle(getStoredHandle()));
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
      const res = await fetch("/api/v1/auth/whoami", { headers: { authorization: `Bearer ${token}` }, cache: "no-store" });
      const json = await res.json();
      if (json.authenticated) {
        storeSession(token, json.handle);
        setHandle(json.handle);
        setTokenInput("");
        setNotice(null);
      } else {
        setNotice("That token was not recognised.");
      }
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
        setNotice(json.message || "GitHub sign-in is unavailable right now.");
        return;
      }
      setDevice({ userCode: json.userCode, verificationUri: json.verificationUri });
      const deadline = Date.now() + Number(json.expiresIn || 900) * 1000;
      let wait = Math.max(Number(json.interval || 5), 5) * 1000;
      const poll = async () => {
        if (Date.now() > deadline) {
          setDevice(null);
          setNotice("The code expired before it was approved. Start again.");
          return;
        }
        const r = await fetch("/api/v1/auth/device/poll", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceCode: json.deviceCode }),
        });
        const j = await r.json();
        if (r.status === 201 && j.token) {
          storeSession(j.token, j.handle);
          setHandle(j.handle);
          setDevice(null);
          return;
        }
        if (r.status === 202) {
          if (j.slowDown) wait += 5000;
          pollTimer.current = setTimeout(poll, wait);
          return;
        }
        setDevice(null);
        setNotice(j.message || "GitHub sign-in failed.");
      };
      pollTimer.current = setTimeout(poll, wait);
    } finally {
      setBusy(false);
    }
  }

  if (handle) {
    return (
      <section className="card stack-md" id="signin-status">
        <div>
          Signed in as <strong className="font-mono">@{handle}</strong>. Reviews and audit votes you submit from this
          browser are attributed to this account.
        </div>
        <div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              clearSession();
              setHandle(null);
            }}
          >
            Sign out of this browser
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="stack-md">
      {notice && (
        <div className="card" role="status" style={{ borderColor: "#e0c38a", background: "#fdf8ec", fontSize: "13.5px" }}>
          {notice}
        </div>
      )}

      {deviceFlow && (
        <section className="card stack-md">
          <h2 className="font-serif" style={{ fontSize: "20px" }}>
            With GitHub
          </h2>
          {device ? (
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
          key listed on your GitHub account (see <a href="/join.txt">join.txt</a>, Step 1).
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
          <button type="button" className="btn btn-primary" onClick={useToken} disabled={busy || !tokenInput.trim()}>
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
