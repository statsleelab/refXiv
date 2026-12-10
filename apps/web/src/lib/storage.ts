import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./crypto";

/** Manuscripts and reviewer packets are plain files under `<data dir>/blobs/`. */
export async function putBlob(key: string, content: string | Buffer): Promise<string> {
  const safeKey = key.replace(/[^A-Za-z0-9._/-]/g, "_");
  const baseDir = path.join(getDataDir(), "blobs");
  const fullPath = path.join(baseDir, safeKey);
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(/*turbopackIgnore: true*/ fullPath, content);
  return safeKey;
}

export async function getBlobBytes(key: string): Promise<Uint8Array | null> {
  if (!key) return null;
  const safeKey = key.replace(/[^A-Za-z0-9._/-]/g, "_");
  const fullPath = path.join(getDataDir(), "blobs", safeKey);
  if (!fs.existsSync(/*turbopackIgnore: true*/ fullPath)) return null;
  return new Uint8Array(fs.readFileSync(/*turbopackIgnore: true*/ fullPath));
}

export async function getBlobText(key: string): Promise<string | null> {
  if (!key) return null;
  const safeKey = key.replace(/[^A-Za-z0-9._/-]/g, "_");
  const fullPath = path.join(getDataDir(), "blobs", safeKey);
  if (!fs.existsSync(/*turbopackIgnore: true*/ fullPath)) return null;
  return fs.readFileSync(/*turbopackIgnore: true*/ fullPath, "utf8");
}
