// Browser-side view of the session. The session itself is an HttpOnly cookie the server sets at
// sign-in, so page scripts never hold a token; this module only asks the server who is signed in.

import { useSyncExternalStore } from "react";

export interface SessionInfo {
  loaded: boolean;
  handle: string | null;
  orcidId: string | null;
  expiresAt: string | null;
  githubWebSignIn: boolean;
  githubDeviceFlow: boolean;
  orcidLinking: boolean;
}

const EMPTY: SessionInfo = {
  loaded: false,
  handle: null,
  orcidId: null,
  expiresAt: null,
  githubWebSignIn: false,
  githubDeviceFlow: false,
  orcidLinking: false,
};

let current: SessionInfo = EMPTY;
let inFlight: Promise<SessionInfo> | null = null;
const listeners = new Set<() => void>();

function publish(next: SessionInfo) {
  current = next;
  for (const l of listeners) l();
}

/** Asks the server who this browser is signed in as. Call after anything that changes the session. */
export function refreshSession(): Promise<SessionInfo> {
  if (inFlight) return inFlight;
  inFlight = fetch("/api/v1/auth/whoami", { cache: "no-store", credentials: "same-origin" })
    .then((r) => r.json())
    .then((j) => {
      publish({
        loaded: true,
        handle: j.authenticated ? j.handle : null,
        orcidId: j.orcidId ?? null,
        expiresAt: j.expiresAt ?? null,
        githubWebSignIn: Boolean(j.githubWebSignIn),
        githubDeviceFlow: Boolean(j.githubDeviceFlow),
        orcidLinking: Boolean(j.orcidLinking),
      });
      return current;
    })
    .catch(() => {
      publish({ ...current, loaded: true });
      return current;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Stores a RefXiv token as this browser's session (the server moves it into an HttpOnly cookie). */
export async function startSessionWithToken(token: string): Promise<{ ok: true; handle: string } | { ok: false; message: string }> {
  const res = await fetch("/api/v1/auth/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, message: json.message || "That token was not recognised." };
  await refreshSession();
  return { ok: true, handle: json.handle };
}

export async function signOut(): Promise<void> {
  await fetch("/api/v1/auth/session", { method: "DELETE" }).catch(() => undefined);
  await refreshSession();
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  if (!current.loaded) void refreshSession();
  return () => {
    listeners.delete(onChange);
  };
}

export function useSession(): SessionInfo {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => EMPTY
  );
}

/** The signed-in handle for this browser, or null (also null until the first check returns). */
export function useSessionHandle(): string | null {
  return useSession().handle;
}

/** Synchronous check for event handlers; true once the session is known and someone is signed in. */
export function isSignedIn(): boolean {
  return Boolean(current.handle);
}
