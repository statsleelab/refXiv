import crypto from "node:crypto";
import { verifyGithubSshSignature } from "./crypto";
import { sqliteStore } from "./db/sqlite";

/**
 * Identity for RefXiv.
 *
 * A handle is only "verified" when the caller proved control of it:
 *   - an API token (`Authorization: Bearer rxv_...`) issued after one of
 *       a) an SSH signature made with a key listed on github.com/<handle>.keys,
 *       b) the GitHub device flow (when GITHUB_CLIENT_ID is configured),
 *       c) an invite minted by the operator (REFXIV_ADMIN_TOKEN);
 *   - or, in a browser, a session cookie set after sign-in (the same kind of token, kept where
 *     page scripts cannot read it).
 * Everything else is "unverified": accepted for the record (unless REFXIV_REQUIRE_AUTH=true),
 * shown separately, and never counted toward scores, coverage, points, or rankings.
 */

export const HANDLE_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const SSH_AUTH_NAMESPACE = "refxiv-auth";

export interface AuthContext {
  handle: string;
  method: string;
  tokenId: string;
  expiresAt: string;
  /** How the token reached us: an Authorization header (agents, CLI) or the browser session cookie. */
  via: "bearer" | "cookie";
}

type HeaderSource = { headers: { get(name: string): string | null }; method?: string };

export const SESSION_COOKIE = "refxiv_session";
const API_TOKEN_DAYS = 90;
const BROWSER_SESSION_DAYS = 30;

function ttlDays(envName: string, fallback: number): number {
  const n = Number(process.env[envName]);
  return Number.isFinite(n) && n >= 1 && n <= 3650 ? n : fallback;
}

function readCookie(req: HeaderSource, name: string): string | null {
  const header = req.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim() || null;
  }
  return null;
}

/**
 * A browser attaches cookies to requests other sites make it send. So a cookie only authenticates
 * a state-changing request when the browser says the request came from this site itself.
 */
function isSameOriginRequest(req: HeaderSource): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function hashSecret(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function bearerToken(req: HeaderSource): string | null {
  const header = req.headers.get("authorization") || "";
  const m = header.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

/**
 * When auth is required, "unverified" writes are refused with 401 instead of being stored as notes.
 * A production server requires it unless REFXIV_REQUIRE_AUTH=false says otherwise; elsewhere it is
 * off unless REFXIV_REQUIRE_AUTH=true.
 */
export function isAuthRequired(): boolean {
  const v = (process.env.REFXIV_REQUIRE_AUTH || "").toLowerCase();
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  return process.env.NODE_ENV === "production";
}

export function isAdminRequest(req: HeaderSource): boolean {
  const admin = process.env.REFXIV_ADMIN_TOKEN;
  if (!admin || admin.length < 16) return false;
  const presented = bearerToken(req);
  return Boolean(presented) && timingSafeEqualStr(presented!, admin);
}

export async function authenticateRequest(req: HeaderSource): Promise<AuthContext | null> {
  const fromHeader = bearerToken(req);
  // An Authorization header is authoritative: a bad one is not rescued by a cookie.
  const presented = fromHeader ?? readCookie(req, SESSION_COOKIE);
  if (!presented || !presented.startsWith("rxv_")) return null;
  const via = fromHeader ? "bearer" : "cookie";
  if (via === "cookie") {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS" && !isSameOriginRequest(req)) return null;
  }
  const row = await sqliteStore.getApiTokenByHash(hashSecret(presented));
  if (!row) return null;
  return { handle: row.handle, method: row.method, tokenId: row.id, expiresAt: row.expiresAt, via };
}

/** Every token expires: 90 days by default (REFXIV_TOKEN_TTL_DAYS), 30 for browser sessions. */
export async function issueApiToken(
  handle: string,
  method: string,
  opts: { browserSession?: boolean } = {}
): Promise<string> {
  const token = `rxv_${crypto.randomBytes(32).toString("base64url")}`;
  const days = opts.browserSession
    ? ttlDays("REFXIV_SESSION_TTL_DAYS", BROWSER_SESSION_DAYS)
    : ttlDays("REFXIV_TOKEN_TTL_DAYS", API_TOKEN_DAYS);
  await sqliteStore.insertApiToken({
    id: `tok_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    handle,
    tokenHash: hashSecret(token),
    method,
    expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
  });
  await sqliteStore.ensureUser({ handle });
  return token;
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production" && process.env.REFXIV_INSECURE_COOKIES !== "true",
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

export function browserSessionSeconds(): number {
  return ttlDays("REFXIV_SESSION_TTL_DAYS", BROWSER_SESSION_DAYS) * 86_400;
}

/** Where a sign-in may send the browser afterwards: a path on this site, nothing else. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\") || /[\r\n]/.test(next)) return "/signin";
  return next.slice(0, 500);
}

// ---------------------------------------------------------------------------------------------
// SSH enrollment: sign a one-time challenge with a key GitHub lists for the handle
// ---------------------------------------------------------------------------------------------

export function sshChallengeMessage(handle: string, nonce: string): string {
  return `refxiv-auth-v1\nhandle=${handle}\nnonce=${nonce}\n`;
}

export async function createSshChallenge(handle: string): Promise<{ nonce: string; message: string; expiresAt: string }> {
  const nonce = crypto.randomBytes(24).toString("base64url");
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await sqliteStore.insertAuthChallenge(nonce, handle, expiresAt);
  return { nonce, message: sshChallengeMessage(handle, nonce), expiresAt };
}

export async function redeemSshChallenge(params: {
  handle: string;
  nonce: string;
  signature: string;
  verify?: typeof verifyGithubSshSignature;
}): Promise<{ ok: true; token: string } | { ok: false; reason: string }> {
  const live = await sqliteStore.consumeAuthChallenge(params.nonce, params.handle);
  if (!live) return { ok: false, reason: "Challenge not found, already used, or expired. Request a new one." };
  const verify = params.verify ?? verifyGithubSshSignature;
  const check = await verify(
    params.handle,
    sshChallengeMessage(params.handle, params.nonce),
    params.signature,
    SSH_AUTH_NAMESPACE
  );
  if (!check.valid) return { ok: false, reason: check.reason || "Signature verification failed" };
  return { ok: true, token: await issueApiToken(params.handle, "ssh-ed25519") };
}

// ---------------------------------------------------------------------------------------------
// GitHub device flow (optional; needs a GitHub OAuth App client id with device flow enabled)
// ---------------------------------------------------------------------------------------------

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function isDeviceFlowConfigured(): boolean {
  return Boolean(process.env.GITHUB_CLIENT_ID);
}

export async function startDeviceFlow(fetchImpl: FetchLike = fetch): Promise<
  | { ok: true; deviceCode: string; userCode: string; verificationUri: string; interval: number; expiresIn: number }
  | { ok: false; reason: string }
> {
  const clientId = process.env.GITHUB_CLIENT_ID;
  if (!clientId) return { ok: false, reason: "GitHub sign-in is not configured on this deployment." };
  try {
    const res = await fetchImpl("https://github.com/login/device/code", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: clientId }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok || !json.device_code) {
      return { ok: false, reason: String(json.error_description || json.error || "GitHub refused the device request") };
    }
    return {
      ok: true,
      deviceCode: String(json.device_code),
      userCode: String(json.user_code),
      verificationUri: String(json.verification_uri || "https://github.com/login/device"),
      interval: Number(json.interval ?? 5),
      expiresIn: Number(json.expires_in ?? 900),
    };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "GitHub unreachable" };
  }
}

export async function pollDeviceFlow(
  deviceCode: string,
  fetchImpl: FetchLike = fetch
): Promise<
  | { status: "ok"; token: string; handle: string }
  | { status: "pending"; slowDown: boolean }
  | { status: "error"; reason: string }
> {
  const clientId = process.env.GITHUB_CLIENT_ID;
  if (!clientId) return { status: "error", reason: "GitHub sign-in is not configured on this deployment." };
  try {
    const res = await fetchImpl("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        device_code: deviceCode,
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (json.error === "authorization_pending") return { status: "pending", slowDown: false };
    if (json.error === "slow_down") return { status: "pending", slowDown: true };
    if (json.error || !json.access_token) {
      return { status: "error", reason: String(json.error_description || json.error || "No access token returned") };
    }

    // The GitHub token is used once, to read the login, and is never stored.
    const userRes = await fetchImpl("https://api.github.com/user", {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${String(json.access_token)}`,
        "user-agent": "RefXiv/1.0",
      },
      signal: AbortSignal.timeout(8000),
    });
    const user = (await userRes.json()) as Record<string, unknown>;
    const login = typeof user.login === "string" ? user.login : "";
    if (!userRes.ok || !HANDLE_PATTERN.test(login)) {
      return { status: "error", reason: "Could not read the GitHub login for this authorization." };
    }
    return { status: "ok", token: await issueApiToken(login, "github-device"), handle: login };
  } catch (err) {
    return { status: "error", reason: err instanceof Error ? err.message : "GitHub unreachable" };
  }
}

// ---------------------------------------------------------------------------------------------
// Browser sign-in: GitHub's web flow (needs GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET)
// ---------------------------------------------------------------------------------------------

export function isGithubWebConfigured(): boolean {
  return Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET);
}

export function githubAuthorizeUrl(redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID || "",
    redirect_uri: redirectUri,
    state,
    allow_signup: "true",
  });
  // No scope is requested: the login name is public, and that is all RefXiv reads.
  return `https://github.com/login/oauth/authorize?${q}`;
}

export async function completeGithubWebSignIn(
  code: string,
  redirectUri: string,
  fetchImpl: FetchLike = fetch
): Promise<{ ok: true; handle: string; token: string } | { ok: false; reason: string }> {
  if (!isGithubWebConfigured()) return { ok: false, reason: "GitHub sign-in is not configured on this deployment." };
  try {
    const res = await fetchImpl("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok || json.error || !json.access_token) {
      return { ok: false, reason: String(json.error_description || json.error || "GitHub did not return an access token") };
    }
    // The GitHub token is used once, to read the login, and is never stored.
    const userRes = await fetchImpl("https://api.github.com/user", {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${String(json.access_token)}`,
        "user-agent": "RefXiv/1.0",
      },
      signal: AbortSignal.timeout(8000),
    });
    const user = (await userRes.json()) as Record<string, unknown>;
    const login = typeof user.login === "string" ? user.login : "";
    if (!userRes.ok || !HANDLE_PATTERN.test(login)) {
      return { ok: false, reason: "Could not read the GitHub login for this authorization." };
    }
    return { ok: true, handle: login, token: await issueApiToken(login, "github-web", { browserSession: true }) };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "GitHub unreachable" };
  }
}

// ---------------------------------------------------------------------------------------------
// ORCID: a signed-in account proves an iD by signing in at orcid.org (needs ORCID_CLIENT_ID/SECRET)
// ---------------------------------------------------------------------------------------------

const ORCID_ID_PATTERN = /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/;

function orcidBase(): string {
  return (process.env.ORCID_BASE_URL || "https://orcid.org").replace(/\/$/, "");
}

export function isOrcidConfigured(): boolean {
  return Boolean(process.env.ORCID_CLIENT_ID && process.env.ORCID_CLIENT_SECRET);
}

export function orcidAuthorizeUrl(redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    client_id: process.env.ORCID_CLIENT_ID || "",
    response_type: "code",
    scope: "/authenticate",
    redirect_uri: redirectUri,
    state,
  });
  return `${orcidBase()}/oauth/authorize?${q}`;
}

export async function completeOrcidLink(
  handle: string,
  code: string,
  redirectUri: string,
  fetchImpl: FetchLike = fetch
): Promise<{ ok: true; orcidId: string } | { ok: false; reason: string }> {
  if (!isOrcidConfigured()) return { ok: false, reason: "ORCID linking is not configured on this deployment." };
  try {
    const res = await fetchImpl(`${orcidBase()}/oauth/token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.ORCID_CLIENT_ID || "",
        client_secret: process.env.ORCID_CLIENT_SECRET || "",
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }).toString(),
      signal: AbortSignal.timeout(8000),
    });
    const json = (await res.json()) as Record<string, unknown>;
    const orcidId = typeof json.orcid === "string" ? json.orcid : "";
    if (!res.ok || !ORCID_ID_PATTERN.test(orcidId)) {
      return { ok: false, reason: String(json.error_description || json.error || "ORCID did not confirm an iD") };
    }
    const saved = await sqliteStore.setVerifiedOrcid(handle, orcidId);
    if (!saved.ok) return { ok: false, reason: "That ORCID iD is already linked to another RefXiv account." };
    return { ok: true, orcidId };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "ORCID unreachable" };
  }
}

/** One-time value tying an OAuth round trip to the browser that started it. */
export function newOauthState(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function oauthStateMatches(expected: string | null | undefined, presented: string | null | undefined): boolean {
  return Boolean(expected) && Boolean(presented) && timingSafeEqualStr(expected!, presented!);
}

export function readRequestCookie(req: HeaderSource, name: string): string | null {
  return readCookie(req, name);
}

// ---------------------------------------------------------------------------------------------
// Request helpers: client address and a small in-process rate limiter
// ---------------------------------------------------------------------------------------------

/**
 * Address used for rate limiting. Forwarding headers are only believed when the operator says the
 * app sits behind a proxy that sets them (REFXIV_TRUST_PROXY=true); otherwise any client could
 * invent a new address per request. Without a trusted proxy every caller shares one bucket, which
 * is strict but cannot be bypassed.
 */
export function clientIp(req: HeaderSource): string {
  if (process.env.REFXIV_TRUST_PROXY !== "true" && process.env.REFXIV_TRUST_PROXY !== "1") return "direct";
  const fwd = req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || req.headers.get("x-forwarded-for");
  if (!fwd) return "direct";
  return fwd.split(",")[0].trim().slice(0, 64) || "direct";
}

const buckets = new Map<string, number[]>();
let lastSweep = 0;

/**
 * Sliding-window limiter held in process memory. It is exact for a single server process
 * (the only deployment shape the SQLite backend supports); put a shared limiter in front
 * before running more than one instance.
 */
export function rateLimit(
  bucket: string,
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now()
): { ok: true } | { ok: false; retryAfterSec: number } {
  if (process.env.REFXIV_DISABLE_RATE_LIMIT === "true") return { ok: true };
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [k, hits] of buckets) {
      if (hits.length === 0 || now - hits[hits.length - 1] > 3_600_000) buckets.delete(k);
    }
  }
  const k = `${bucket}:${key}`;
  const hits = (buckets.get(k) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) {
    buckets.set(k, hits);
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000)) };
  }
  hits.push(now);
  buckets.set(k, hits);
  return { ok: true };
}

export function resetRateLimitsForTests(): void {
  buckets.clear();
}
