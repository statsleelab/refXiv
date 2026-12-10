#!/usr/bin/env node
// Makes a consistent copy of everything RefXiv keeps on disk: the SQLite database (taken with
// VACUUM INTO, which is safe while the site is running), the stored manuscripts, and the receipt
// signing keys.
//
//   REFXIV_DATA_DIR=/data node scripts/backup.mjs /backups
//
// Writes /backups/refxiv-<UTC timestamp>/ and prints its path. Keep the copies somewhere other
// than the server's own disk: they contain the signing key, so treat them as secret.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dataDir = process.env.REFXIV_DATA_DIR || path.resolve(process.cwd(), ".refxiv-data");
const destRoot = process.argv[2];
if (!destRoot) {
  console.error("Usage: REFXIV_DATA_DIR=<data dir> node scripts/backup.mjs <destination directory>");
  process.exit(2);
}
const dbPath = process.env.REFXIV_SQLITE_PATH || path.join(dataDir, "refxiv.db");
if (!fs.existsSync(dbPath)) {
  console.error(`No database at ${dbPath}. Set REFXIV_DATA_DIR to the directory the site uses.`);
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
const dest = path.join(path.resolve(destRoot), `refxiv-${stamp}`);
fs.mkdirSync(dest, { recursive: true, mode: 0o700 });

const db = new DatabaseSync(dbPath);
try {
  db.exec("PRAGMA busy_timeout = 10000");
  db.prepare("VACUUM INTO ?").run(path.join(dest, "refxiv.db"));
} finally {
  db.close();
}

let files = 1;
for (const name of ["blobs", "retired-keys"]) {
  const src = path.join(dataDir, name);
  if (fs.existsSync(src)) {
    fs.cpSync(src, path.join(dest, name), { recursive: true });
    files += fs.readdirSync(src, { recursive: true }).length;
  }
}
const key = path.join(dataDir, "ed25519.pem");
if (fs.existsSync(key)) {
  fs.copyFileSync(key, path.join(dest, "ed25519.pem"));
  fs.chmodSync(path.join(dest, "ed25519.pem"), 0o600);
  files += 1;
} else {
  console.error("Note: no ed25519.pem in the data directory (the key is probably set with REFXIV_CERT_PRIVATE_KEY_PEM). Back that value up separately.");
}

// Prove the copy opens and is intact before calling it a backup.
const check = new DatabaseSync(path.join(dest, "refxiv.db"));
const ok = check.prepare("PRAGMA integrity_check").get();
const counts = check.prepare("SELECT (SELECT COUNT(*) FROM papers) AS papers, (SELECT COUNT(*) FROM reviews) AS reviews").get();
check.close();
if (ok?.integrity_check !== "ok") {
  console.error(`The copied database failed its integrity check: ${JSON.stringify(ok)}`);
  process.exit(1);
}
console.log(`${dest}  (${counts.papers} papers, ${counts.reviews} reviews, ${files} files)`);
