// Browser-side session: a RefXiv API token kept in localStorage and sent as a bearer header.
// There are no cookies, so cross-site requests can never act for a signed-in person.

import { useSyncExternalStore } from "react";

const TOKEN_KEY = "refxiv_token";
const HANDLE_KEY = "refxiv_handle";
export const AUTH_EVENT = "refxiv-auth-changed";

export function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getStoredHandle(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(HANDLE_KEY);
  } catch {
    return null;
  }
}

export function storeSession(token: string, handle: string): void {
  window.localStorage.setItem(TOKEN_KEY, token);
  window.localStorage.setItem(HANDLE_KEY, handle);
  window.dispatchEvent(new Event(AUTH_EVENT));
}

export function clearSession(): void {
  window.localStorage.removeItem(TOKEN_KEY);
  window.localStorage.removeItem(HANDLE_KEY);
  window.dispatchEvent(new Event(AUTH_EVENT));
}

export function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = getStoredToken();
  return token ? { ...extra, authorization: `Bearer ${token}` } : extra;
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(AUTH_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(AUTH_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The signed-in handle for this browser, or null. Re-renders when the session changes in any tab. */
export function useSessionHandle(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => (getStoredToken() ? getStoredHandle() : null),
    () => null
  );
}
