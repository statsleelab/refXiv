#!/usr/bin/env node
// Replaces the receipt signing key. The old PUBLIC key is kept in <data dir>/retired-keys/ so that
// receipts already issued keep verifying; the old private key is deleted.
//
//   REFXIV_DATA_DIR=/data node scripts/rotate-key.mjs
//
// Restart the site afterwards. Rotate when the key may have been exposed (for example a leaked
// backup). If the key is set with REFXIV_CERT_PRIVATE_KEY_PEM instead of living in the data
// directory, this script cannot rotate it: generate a new key yourself, and put the old public key
// in REFXIV_CERT_RETIRED_PUBLIC_KEYS_PEM or in retired-keys/.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dataDir = process.env.REFXIV_DATA_DIR || path.resolve(process.cwd(), ".refxiv-data");
const keyPath = path.join(dataDir, "ed25519.pem");
if (process.env.REFXIV_CERT_PRIVATE_KEY_PEM) {
  console.error("REFXIV_CERT_PRIVATE_KEY_PEM is set, so the site does not use the key file. See the note at the top of this script.");
  process.exit(1);
}
if (!fs.existsSync(keyPath)) {
  console.error(`No key at ${keyPath}. Set REFXIV_DATA_DIR to the directory the site uses.`);
  process.exit(1);
}
const fingerprint = (pem) => crypto.createHash("sha256").update(pem).digest("hex").slice(0, 16);

const oldPub = crypto.createPublicKey(fs.readFileSync(keyPath, "utf8")).export({ type: "spki", format: "pem" }).toString();
const retiredDir = path.join(dataDir, "retired-keys");
fs.mkdirSync(retiredDir, { recursive: true });
const retiredPath = path.join(retiredDir, `${new Date().toISOString().slice(0, 10)}-${fingerprint(oldPub)}.pem`);
fs.writeFileSync(retiredPath, oldPub, { mode: 0o644 });

const { privateKey } = crypto.generateKeyPairSync("ed25519");
const tmp = `${keyPath}.new`;
fs.writeFileSync(tmp, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), { mode: 0o600 });
fs.renameSync(tmp, keyPath);
const newPub = crypto.createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();

console.log(`Retired key ${fingerprint(oldPub)} -> ${retiredPath}`);
console.log(`New key     ${fingerprint(newPub)}`);
console.log("Restart the site now. Receipts signed with the retired key still verify.");
