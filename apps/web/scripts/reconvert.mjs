#!/usr/bin/env node
// Converts stored manuscript text again with the current converter, through the running site's
// operator API. Text made by an older converter is served with a warning until this has been done.
//
//   REFXIV_ADMIN_TOKEN=... node scripts/reconvert.mjs                      list states (no change)
//   REFXIV_ADMIN_TOKEN=... node scripts/reconvert.mjs --all                dry run for every text that is not current
//   REFXIV_ADMIN_TOKEN=... node scripts/reconvert.mjs --all --apply        do it
//   REFXIV_ADMIN_TOKEN=... node scripts/reconvert.mjs arxiv:1706.03762 --apply [--force]
//
// REFXIV_URL is the site (default http://127.0.0.1:3000). Take a backup first (npm run backup):
// replacing a text re-checks every review of that paper against the new text.
const base = (process.env.REFXIV_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const token = process.env.REFXIV_ADMIN_TOKEN;
if (!token) {
  console.error("Set REFXIV_ADMIN_TOKEN to the operator token.");
  process.exit(2);
}
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const paperId = args.find((a) => !a.startsWith("--"));
const limitArg = args.find((a) => a.startsWith("--limit="));
const url = `${base}/api/v1/admin/manuscripts/reconvert`;
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

async function call(method, body) {
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`${res.status} ${data.error ?? ""} ${data.message ?? ""}`.trim());
    process.exit(1);
  }
  return data;
}

const line = (r) =>
  `${(r.outcome ?? r.state).padEnd(18)} ${r.canonicalId.padEnd(40)} ${r.source ?? ""}` +
  (r.newChars ? `  ${r.oldChars} -> ${r.newChars} chars` : "") +
  (r.reviews?.noLongerVerified?.length ? `  reviews no longer verified: ${r.reviews.noLongerVerified.join(",")}` : "") +
  (r.note && r.outcome !== "reconverted" && r.outcome !== "would_reconvert" ? `\n${" ".repeat(19)}${r.note}` : "");

if (!paperId && !flag("--all")) {
  const d = await call("GET");
  console.log(`Current converter: ${d.currentConverterVersion}. States: ${JSON.stringify(d.counts)}`);
  for (const p of d.papers) console.log(`${p.state.padEnd(18)} ${p.canonicalId.padEnd(40)} ${p.source}  (converter ${p.converterVersion})`);
} else {
  const body = paperId
    ? { paperId, apply: flag("--apply"), force: flag("--force") }
    : { all: true, apply: flag("--apply"), retryNeedsOriginal: flag("--retry-needs-original"), ...(limitArg ? { limit: Number(limitArg.split("=")[1]) } : {}) };
  const d = await call("POST", body);
  const results = d.results ?? [d.result];
  for (const r of results) console.log(line(r));
  if (d.dryRun) console.log("\nDry run: nothing was changed. Add --apply to do it.");
  else if (d.remaining !== undefined) console.log(`\n${d.remaining} text(s) still not current.`);
}
