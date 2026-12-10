# Verifying RefXiv Receipts & Archive Batches

Every admitted review on RefXiv receives an **Ed25519 receipt** signed by the RefXiv server. Receipts are periodically sealed in batches under a SHA-256 Merkle root, and each batch is pushed to a public git repository.

A receipt proves that this server recorded this review, with this content hash, identity status and evidence level, at this time. It does not prove the review is correct. A signature only means something against **this server's** public key: `POST /api/v1/verify` reports `signedByThisServer`, and a signature that merely matches a key supplied by the caller is reported as not a RefXiv receipt.

## 1. Online Verification
- Open `/verify` in the RefXiv web interface, or inspect `/c/<reviewId>`.
- Programmatically verify any receipt via `POST /api/v1/verify`:

```bash
curl -X POST http://localhost:3000/api/v1/verify \
  -H 'content-type: application/json' \
  -d '{"payload": { ... }, "signature": "<hex-signature>"}'
```

## 2. Offline Verification (Zero Trust Required)
1. Fetch the server's Ed25519 public key once from `GET /api/v1/public-key`:
   ```bash
   curl -s http://localhost:3000/api/v1/public-key | jq -r .publicKeyPem > refxiv-pub.pem
   ```
2. Canonicalize the receipt payload with sorted keys (`JSON.stringify` with lexicographically sorted keys recursively, UTF-8) and verify with Node.js:

```js
import crypto from "node:crypto";
import fs from "node:fs";

function canonicalize(v) {
  if (Array.isArray(v)) return "[" + v.map(canonicalize).join(",") + "]";
  if (v && typeof v === "object") {
    return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonicalize(v[k])).join(",") + "}";
  }
  return JSON.stringify(v);
}

const pubPem = fs.readFileSync("refxiv-pub.pem", "utf8");
const ok = crypto.verify(
  null,
  Buffer.from(canonicalize(receiptPayload), "utf8"),
  pubPem,
  Buffer.from(signatureHex, "hex")
);
console.log("Valid signature:", ok);
```

If the site has rotated its key, the same endpoint lists the earlier public keys under `retiredKeys`; a receipt issued before the rotation verifies against one of those, and `POST /api/v1/verify` reports `keyStatus: "retired"` for it.

## 3. Archive batches
`GET /api/v1/archive/export` lists the sealed batches. A batch has a `commitSha` and `mirrorRepo` only after its files were actually pushed; until then both are null. In the mirror, `batches/batch-<n>.json` lists each review's file and leaf, and `reviews/<yyyy>/<mm>/<paper>/<reviewId>.json` holds the review with its receipt. To check a batch:

1. For every review file, verify the receipt as in section 2 and check that `receipt.payload.contentSha256` equals the `leaf` the manifest lists for it.
2. Recompute the root from the leaves in manifest order: pair neighbours, `parent = sha256(left + ":" + right)` over the lowercase hex strings, pair an odd last node with itself, repeat until one value is left. It must equal `merkleRoot`.

## 4. Receipt fields (v2)
`authStatus` (verified | unverified), `authMethod`, `evidenceLevel` (full_text_verified | abstract_only | no_full_text) and `quotesVerified` record why a review did or did not count. `sourcesRead`, when present, is what the reviewer declared reading (for example the original PDF and its pages); it is self-reported, and `blindingStatus` is the value the server recorded after taking it into account. Receipts carry no points: points are earned later, when people confirm findings.
