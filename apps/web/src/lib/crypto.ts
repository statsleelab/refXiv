import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function getDataDir(): string {
  const dir = process.env.REFXIV_DATA_DIR || path.resolve(process.cwd(), ".refxiv-data");
  if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) {
    fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
  }
  return dir;
}

function loadOrCreatePrivateKey(): crypto.KeyObject {
  const envPem = process.env.REFXIV_CERT_PRIVATE_KEY_PEM;
  if (envPem && envPem.trim().includes("BEGIN PRIVATE KEY")) {
    return crypto.createPrivateKey(envPem.replace(/\\n/g, "\n"));
  }

  const keyPath = path.join(getDataDir(), "ed25519.pem");
  if (fs.existsSync(/*turbopackIgnore: true*/ keyPath)) {
    const pem = fs.readFileSync(/*turbopackIgnore: true*/ keyPath, "utf8");
    return crypto.createPrivateKey(pem);
  }

  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  fs.writeFileSync(/*turbopackIgnore: true*/ keyPath, pem, { mode: 0o600 });
  return privateKey;
}

let cachedPrivateKey: crypto.KeyObject | null = null;
function getPrivateKey(): crypto.KeyObject {
  if (!cachedPrivateKey) {
    cachedPrivateKey = loadOrCreatePrivateKey();
  }
  return cachedPrivateKey;
}

export function getPublicKeyPem(): string {
  const pub = crypto.createPublicKey(getPrivateKey());
  return pub.export({ type: "spki", format: "pem" }).toString();
}

export function getPublicKeyJwk(): Record<string, unknown> {
  const pub = crypto.createPublicKey(getPrivateKey());
  return pub.export({ format: "jwk" }) as Record<string, unknown>;
}

function fingerprintOfPem(pem: string): string {
  return crypto.createHash("sha256").update(pem).digest("hex").slice(0, 16);
}

export function getPublicKeyFingerprint(): string {
  return fingerprintOfPem(getPublicKeyPem());
}

export interface RetiredKey {
  fingerprint: string;
  publicKeyPem: string;
}

let cachedRetired: { at: number; keys: RetiredKey[] } | null = null;

/**
 * Public keys this deployment signed with before a rotation. Receipts signed with them stay
 * verifiable. They are read from `<data dir>/retired-keys/*.pem` (written by scripts/rotate-key.mjs)
 * and from REFXIV_CERT_RETIRED_PUBLIC_KEYS_PEM (one or more PEM blocks).
 */
export function getRetiredPublicKeys(): RetiredKey[] {
  if (cachedRetired && Date.now() - cachedRetired.at < 60_000) return cachedRetired.keys;
  const pems: string[] = [];
  const fromEnv = (process.env.REFXIV_CERT_RETIRED_PUBLIC_KEYS_PEM || "").replace(/\\n/g, "\n");
  pems.push(...(fromEnv.match(/-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/g) ?? []));
  const dir = path.join(getDataDir(), "retired-keys");
  if (fs.existsSync(/*turbopackIgnore: true*/ dir)) {
    for (const name of fs.readdirSync(/*turbopackIgnore: true*/ dir).sort()) {
      if (name.endsWith(".pem")) pems.push(fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, name), "utf8"));
    }
  }
  const current = getPublicKeyFingerprint();
  const seen = new Set<string>([current]);
  const keys: RetiredKey[] = [];
  for (const raw of pems) {
    try {
      // Re-export so the fingerprint does not depend on how the file happened to be formatted.
      const pem = crypto.createPublicKey(raw).export({ type: "spki", format: "pem" }).toString();
      const fingerprint = fingerprintOfPem(pem);
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      keys.push({ fingerprint, publicKeyPem: pem });
    } catch {
      // An unreadable file is skipped; it cannot make a receipt verify.
    }
  }
  cachedRetired = { at: Date.now(), keys };
  return keys;
}

export function resetKeyCachesForTests(): void {
  cachedPrivateKey = null;
  cachedRetired = null;
}

export function canonicalizeJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function signReceiptPayload(payload: unknown): string {
  const canonical = canonicalizeJson(payload);
  const sig = crypto.sign(null, Buffer.from(canonical, "utf8"), getPrivateKey());
  return sig.toString("hex");
}

export function verifyReceiptSignature(payload: unknown, signatureHex: string, customPubPem?: string): boolean {
  try {
    if (!/^[0-9a-fA-F]{128}$/.test(signatureHex.trim())) return false;
    const canonical = canonicalizeJson(payload);
    const pub = customPubPem ? crypto.createPublicKey(customPubPem) : crypto.createPublicKey(getPrivateKey());
    return crypto.verify(null, Buffer.from(canonical, "utf8"), pub, Buffer.from(signatureHex.trim(), "hex"));
  } catch {
    return false;
  }
}

/**
 * Checks a receipt against this deployment's current key and then its retired ones, and says
 * which key signed it.
 */
export function verifyReceiptAgainstServerKeys(
  payload: unknown,
  signatureHex: string
): { valid: boolean; keyFingerprint: string | null; keyStatus: "current" | "retired" | null } {
  if (verifyReceiptSignature(payload, signatureHex)) {
    return { valid: true, keyFingerprint: getPublicKeyFingerprint(), keyStatus: "current" };
  }
  for (const k of getRetiredPublicKeys()) {
    if (verifyReceiptSignature(payload, signatureHex, k.publicKeyPem)) {
      return { valid: true, keyFingerprint: k.fingerprint, keyStatus: "retired" };
    }
  }
  return { valid: false, keyFingerprint: null, keyStatus: null };
}

export function computeMerkleRoot(hashes: string[]): string {
  if (hashes.length === 0) return sha256Hex("empty-merkle-tree");
  let layer = hashes.map((h) => h.toLowerCase());
  while (layer.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      const left = layer[i];
      const right = i + 1 < layer.length ? layer[i + 1] : left;
      next.push(sha256Hex(`${left}:${right}`));
    }
    layer = next;
  }
  return layer[0];
}

// =========================================================================
// OpenSSH SSHSIG (ssh-ed25519) Verification via https://github.com/<handle>.keys
// =========================================================================

const keyCache = new Map<string, { keys: string[]; fetchedAt: number }>();

export async function fetchGithubPublicKeys(handle: string): Promise<string[]> {
  const now = Date.now();
  const cached = keyCache.get(handle);
  if (cached && now - cached.fetchedAt < 10 * 60 * 1000) {
    return cached.keys;
  }
  try {
    const res = await fetch(`https://github.com/${encodeURIComponent(handle)}.keys`, {
      headers: { "User-Agent": "RefXiv/1.0" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return cached?.keys ?? [];
    const text = await res.text();
    const keys = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("ssh-ed25519 "));
    keyCache.set(handle, { keys, fetchedAt: now });
    return keys;
  } catch {
    return cached?.keys ?? [];
  }
}

class BinaryReader {
  private offset = 0;
  constructor(private readonly buf: Buffer) {}

  readBytes(len: number): Buffer {
    if (this.offset + len > this.buf.length) throw new Error("Unexpected EOF");
    const slice = this.buf.subarray(this.offset, this.offset + len);
    this.offset += len;
    return slice;
  }

  readUint32(): number {
    const b = this.readBytes(4);
    return b.readUInt32BE(0);
  }

  readString(): Buffer {
    const len = this.readUint32();
    return this.readBytes(len);
  }
}

function sshString(data: Buffer | string): Buffer {
  const b = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const len = Buffer.alloc(4);
  len.writeUInt32BE(b.length, 0);
  return Buffer.concat([len, b]);
}

function ed25519RawToKeyObject(raw32: Buffer): crypto.KeyObject {
  // ASN.1 SPKI prefix for Ed25519 (OID 1.3.101.112)
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
  const der = Buffer.concat([spkiPrefix, raw32]);
  return crypto.createPublicKey({ key: der, format: "der", type: "spki" });
}

export function verifySshSigAgainstPublicKeys(
  message: string | Buffer,
  armoredSignature: string,
  authorizedSshEd25519Lines: string[],
  expectedNamespace = "refxiv-submit"
): { valid: boolean; matchedKey?: string; reason?: string } {
  try {
    const cleaned = armoredSignature
      .replace(/-----BEGIN SSH SIGNATURE-----/g, "")
      .replace(/-----END SSH SIGNATURE-----/g, "")
      .replace(/\s+/g, "");
    const rawBlob = Buffer.from(cleaned, "base64");
    const r = new BinaryReader(rawBlob);

    const magic = r.readBytes(6).toString("ascii");
    if (magic !== "SSHSIG") return { valid: false, reason: "Invalid SSHSIG magic header" };
    const version = r.readUint32();
    if (version !== 1) return { valid: false, reason: `Unsupported SSHSIG version ${version}` };

    const pubBlob = r.readString();
    const namespace = r.readString().toString("utf8");
    const reserved = r.readString();
    const hashAlg = r.readString().toString("utf8");
    const sigBlob = r.readString();

    if (namespace !== expectedNamespace) {
      return { valid: false, reason: `Namespace mismatch: got ${namespace}` };
    }
    if (hashAlg !== "sha512" && hashAlg !== "sha256") {
      return { valid: false, reason: `Unsupported hash algorithm: ${hashAlg}` };
    }

    // Parse public key blob: string("ssh-ed25519") + string(32 bytes)
    const pkReader = new BinaryReader(pubBlob);
    const pkType = pkReader.readString().toString("ascii");
    if (pkType !== "ssh-ed25519") {
      return { valid: false, reason: `Unsupported key type ${pkType}; use ssh-ed25519` };
    }
    const rawPub32 = pkReader.readString();
    if (rawPub32.length !== 32) return { valid: false, reason: "Invalid Ed25519 key length" };

    // Parse signature blob: string("ssh-ed25519") + string(64 bytes)
    const sigReader = new BinaryReader(sigBlob);
    const sigType = sigReader.readString().toString("ascii");
    if (sigType !== "ssh-ed25519") return { valid: false, reason: "Signature type mismatch" };
    const rawSig64 = sigReader.readString();

    // Verify public key matches one of the authorized OpenSSH lines
    const matchedLine = authorizedSshEd25519Lines.find((line) => {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 2 || parts[0] !== "ssh-ed25519") return false;
      try {
        return Buffer.from(parts[1], "base64").equals(pubBlob);
      } catch {
        return false;
      }
    });
    if (!matchedLine) {
      return { valid: false, reason: "Signing key does not match any ssh-ed25519 key on GitHub handle" };
    }

    const msgHash = crypto.createHash(hashAlg).update(message).digest();
    const signedData = Buffer.concat([
      Buffer.from("SSHSIG", "ascii"),
      sshString(namespace),
      sshString(reserved),
      sshString(hashAlg),
      sshString(msgHash),
    ]);

    const keyObj = ed25519RawToKeyObject(rawPub32);
    const verified = crypto.verify(null, signedData, keyObj, rawSig64);
    return verified ? { valid: true, matchedKey: matchedLine } : { valid: false, reason: "Signature verification failed" };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : "Malformed SSHSIG" };
  }
}

export async function verifyGithubSshSignature(
  handle: string,
  message: string | Buffer,
  armoredSignature: string,
  namespace = "refxiv-submit"
): Promise<{ valid: boolean; reason?: string }> {
  const keys = await fetchGithubPublicKeys(handle);
  if (keys.length === 0) {
    return { valid: false, reason: `No ssh-ed25519 keys found at https://github.com/${handle}.keys` };
  }
  return verifySshSigAgainstPublicKeys(message, armoredSignature, keys, namespace);
}
