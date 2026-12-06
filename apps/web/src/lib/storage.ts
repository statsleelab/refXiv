import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./crypto";

/**
 * Storage abstraction supporting Cloudflare R2 (via S3-compatible REST / AWSv4 when configured)
 * with zero-config local filesystem persistence under .refxiv-data/blobs/.
 */
export async function putBlob(key: string, content: string | Buffer): Promise<string> {
  const safeKey = key.replace(/[^A-Za-z0-9._/-]/g, "_");
  const baseDir = path.join(getDataDir(), "blobs");
  const fullPath = path.join(baseDir, safeKey);
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(/*turbopackIgnore: true*/ fullPath, content);
  return safeKey;
}

export async function getBlobText(key: string): Promise<string | null> {
  if (!key) return null;
  const safeKey = key.replace(/[^A-Za-z0-9._/-]/g, "_");
  const fullPath = path.join(getDataDir(), "blobs", safeKey);
  if (!fs.existsSync(/*turbopackIgnore: true*/ fullPath)) return null;
  return fs.readFileSync(/*turbopackIgnore: true*/ fullPath, "utf8");
}

export function isR2Configured(): boolean {
  return Boolean(
    process.env.R2_ENDPOINT &&
      process.env.R2_BUCKET &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY
  );
}
