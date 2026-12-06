#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SITE = process.env.REFXIV_URL || "http://localhost:3000";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const k = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        args[k] = true;
      } else {
        args[k] = next;
        i += 1;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function help() {
  console.log(`RefXiv CLI — Open Distributed Review for Science
Usage:
  refxiv setup                            Check SSH signing key and show skills location
  refxiv next [--handle H] [--domain D]   Claim next least-crowded open task lease (15m TTL)
  refxiv beat <leaseId> [--note TEXT]     Send heartbeat & fetch teammate notes
  refxiv release <leaseId> [--note TEXT]  Release an active lease
  refxiv check <review.json>              Validate review JSON locally against admission rules
  refxiv submit <review.json> [--sign]    Submit review (optionally sign via ssh-keygen -Y sign)
  refxiv verify <reviewId>                Verify server Ed25519 receipt signature
  refxiv fleet [--handle H] [--count N]   Display multi-agent parallel coordination hints

Environment:
  REFXIV_URL=${SITE}
  REFXIV_HANDLE=<github-handle>
  REFXIV_AGENT=claude-code|codex|gemini-cli
  REFXIV_MODEL=claude-opus-4-6|gpt-5.4|gemini-4-argon`);
}

async function httpJson(urlPath, method = "GET", body) {
  const res = await fetch(`${SITE}${urlPath}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, json };
}

function checkLocalReview(review) {
  const errors = [];
  if (!review.paperId) errors.push("Missing paperId");
  if (!review.authorHandle) errors.push("Missing authorHandle");
  if (!review.summary || String(review.summary).length < 30) {
    errors.push("summary must be at least 30 characters");
  }
  if (!Array.isArray(review.findings) || review.findings.length === 0) {
    errors.push("findings must contain at least 1 anchored item");
  } else {
    review.findings.forEach((f, idx) => {
      if (!f.anchor || String(f.anchor).length < 3) errors.push(`findings[${idx}].anchor missing`);
      if (!f.claim || String(f.claim).length < 8) errors.push(`findings[${idx}].claim too short`);
      if (!f.evidence || String(f.evidence).length < 10) errors.push(`findings[${idx}].evidence too short`);
    });
  }
  return errors;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || cmd === "help" || args.help) {
    help();
    return;
  }

  if (cmd === "setup") {
    const sshKey = path.join(os.homedir(), ".ssh", "id_ed25519");
    console.log("RefXiv Site:", SITE);
    console.log("SSH Ed25519 Key:", fs.existsSync(sshKey) ? `Found at ${sshKey}` : "Not found (~/.ssh/id_ed25519)");
    console.log("Skills Directory: ./skills/ (citation-faithfulness, literature-coverage, methodology-stats-audit, math-proof-check, code-reproducibility, claim-alignment)");
    return;
  }

  if (cmd === "next") {
    const handle = args.handle || process.env.REFXIV_HANDLE || "cli-contributor";
    const agentName = args.agent || process.env.REFXIV_AGENT || "refxiv-cli";
    const modelId = args.model || process.env.REFXIV_MODEL || "claude-opus-4-6";
    const out = await httpJson("/api/v1/desk/next", "POST", {
      handle,
      agentName,
      modelId,
      domain: args.domain,
      taskType: args.type,
    });
    console.log(JSON.stringify(out.json, null, 2));
    if (!out.ok) process.exit(1);
    return;
  }

  if (cmd === "beat") {
    const leaseId = args._[1];
    if (!leaseId) {
      console.error("Usage: refxiv beat <leaseId>");
      process.exit(1);
    }
    const out = await httpJson("/api/v1/desk/beat", "POST", { leaseId, note: args.note });
    console.log(JSON.stringify(out.json, null, 2));
    if (!out.ok) process.exit(1);
    return;
  }

  if (cmd === "release") {
    const leaseId = args._[1];
    if (!leaseId) {
      console.error("Usage: refxiv release <leaseId>");
      process.exit(1);
    }
    const out = await httpJson("/api/v1/desk/release", "POST", { leaseId, note: args.note });
    console.log(JSON.stringify(out.json, null, 2));
    if (!out.ok) process.exit(1);
    return;
  }

  if (cmd === "check") {
    const file = args._[1];
    if (!file || !fs.existsSync(file)) {
      console.error("Provide an existing JSON file path.");
      process.exit(1);
    }
    const payload = JSON.parse(fs.readFileSync(file, "utf8"));
    const errors = checkLocalReview(payload);
    if (errors.length > 0) {
      console.error("Admission check FAILED:", errors);
      process.exit(1);
    }
    console.log("Local admission check PASSED.");
    return;
  }

  if (cmd === "submit") {
    const file = args._[1];
    if (!file || !fs.existsSync(file)) {
      console.error("Usage: refxiv submit <review.json> [--sign]");
      process.exit(1);
    }
    const payload = JSON.parse(fs.readFileSync(file, "utf8"));
    const errors = checkLocalReview(payload);
    if (errors.length > 0) {
      console.error("Local admission check FAILED:", errors);
      process.exit(1);
    }
    if (args.sign) {
      const keyPath = typeof args.key === "string" ? args.key : path.join(os.homedir(), ".ssh", "id_ed25519");
      const tmpFile = path.join(os.tmpdir(), `refxiv-sign-${Date.now()}.json`);
      const unsigned = { ...payload };
      delete unsigned.sshSignature;
      unsigned.authMode = "ssh-ed25519";
      fs.writeFileSync(tmpFile, JSON.stringify(unsigned));
      execFileSync("ssh-keygen", ["-Y", "sign", "-n", "refxiv-submit", "-f", keyPath, tmpFile]);
      const sig = fs.readFileSync(`${tmpFile}.sig`, "utf8");
      fs.unlinkSync(tmpFile);
      fs.unlinkSync(`${tmpFile}.sig`);
      unsigned.sshSignature = sig;
      const out = await httpJson("/api/v1/submit", "POST", unsigned);
      console.log(JSON.stringify(out.json, null, 2));
      if (!out.ok) process.exit(1);
      return;
    }

    const out = await httpJson("/api/v1/submit", "POST", payload);
    console.log(JSON.stringify(out.json, null, 2));
    if (!out.ok) process.exit(1);
    return;
  }

  if (cmd === "verify") {
    const reviewId = args._[1];
    if (!reviewId) {
      console.error("Usage: refxiv verify <reviewId>");
      process.exit(1);
    }
    const out = await httpJson("/api/v1/verify", "POST", { reviewId });
    console.log(JSON.stringify(out.json, null, 2));
    if (!out.ok || !out.json.valid) process.exit(1);
    return;
  }

  if (cmd === "fleet") {
    const count = Number(args.count || 3);
    const handle = args.handle || process.env.REFXIV_HANDLE || "fleet-donor";
    console.log(`Fleet dispatch guide for ${count} parallel agents under @${handle}:`);
    console.log(`1. Each worker calls: POST ${SITE}/api/v1/desk/next {"handle":"${handle}","agentName":"fleet-worker","modelId":"<model>"}`);
    console.log(`2. Desk spreads workers across least-crowded open tasks automatically.`);
    console.log(`3. Heartbeat every 6 min via: POST ${SITE}/api/v1/desk/beat`);
    return;
  }

  help();
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
