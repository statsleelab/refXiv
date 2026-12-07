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
 *   - or a per-request SSH signature on the submit endpoint.
 * Everything else is "unverified": accepted for the record (unless REFXIV_REQUIRE_AUTH=true),
 * shown separately, and never counted toward scores, coverage, points, or rankings.
 */

export const HANDLE_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const SSH_AUTH_NAMESPACE = "refxiv-auth";

export interface AuthContext {
  handle: string;
  method: string;
  tokenId: string;
}

type HeaderSource = { headers: { get(name: string): string | null } };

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

/** REFXIV_REQUIRE_AUTH=true turns "unverified" writes into hard 401s (recommended for any public deployment). */
export function isAuthRequired(): boolean {
  return process.env.REFXIV_REQUIRE_AUTH === "true" || process.env.REFXIV_REQUIRE_AUTH === "1";
}

export function isAdminRequest(req: HeaderSource): boolean {
  const admin = process.env.REFXIV_ADMIN_TOKEN;
  if (!admin || admin.length < 16) return false;
  const presented = bearerToken(req);
  return Boolean(presented) && timingSafeEqualStr(presented!, admin);
}

export async function authenticateRequest(req: HeaderSource): Promise<AuthContext | null> {
  const presented = bearerToken(req);
  if (!presented || !presented.startsWith("rxv_")) return null;
  const row = await sqliteStore.getApiTokenByHash(hashSecret(presented));
  if (!row) return null;
  return { handle: row.handle, method: row.method, tokenId: row.id };
}

export async function issueApiToken(handle: string, method: string): Promise<string> {
  const token = `rxv_${crypto.randomBytes(32).toString("base64url")}`;
  await sqliteStore.insertApiToken({
    id: `tok_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    handle,
    tokenHash: hashSecret(token),
    method,
  });
  await sqliteStore.ensureUser({ handle });
  return token;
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
