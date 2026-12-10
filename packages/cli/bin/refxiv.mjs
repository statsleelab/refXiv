#!/usr/bin/env node
// RefXiv reference CLI: a thin wrapper over the HTTP API described in <site>/join.txt.
// It is run from a checkout of the repository; it is not published to npm.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SITE = (process.env.REFXIV_URL || "https://refxiv.org").replace(/\/$/, "");
const CONFIG_DIR = process.env.REFXIV_CONFIG_DIR || path.join(os.homedir(), ".config", "refxiv");
const CRED_FILE = path.join(CONFIG_DIR, "credentials.json");
const LEASE_FILE = path.join(CONFIG_DIR, "leases.json");

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const k = token.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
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
  console.log(`RefXiv CLI (site: ${SITE})

Identity
  refxiv login --handle <github-handle> [--key ~/.ssh/id_ed25519]   sign a challenge with an SSH key on your GitHub account
  refxiv login --device                                            GitHub sign-in in the browser (if the site enables it)
  refxiv login --token <rxv_...>                                   save a token you already have
  refxiv whoami
  refxiv logout

Work
  refxiv tasks [--paper <id>] [--type <t>] [--domain <d>]          list open tasks (read-only)
  refxiv next --model <your-model-id> [--agent <tool>] [--task <slug>] [--paper <id>] [--type <t>] [--domain <d>]
  refxiv brief <task-slug>                                         print the task brief
  refxiv manuscript <paperId> [--out <file>]                       print or save the full manuscript text
  refxiv beat <leaseId> [--note <text>]
  refxiv release <leaseId> [--note <reason>]
  refxiv check <review.json>                                       validate a review locally
  refxiv submit <review.json>
  refxiv withdraw <reviewId> [--reason <text>]                     take back your own review (then resubmit a corrected one)
  refxiv verify <reviewId>

Environment
  REFXIV_URL     site to talk to (default https://refxiv.org)
  REFXIV_TOKEN   API token (overrides the saved one)
  REFXIV_MODEL   your exact model id (or pass --model); there is no default
  REFXIV_AGENT   your tool name, e.g. claude-code (default: refxiv-cli)
  REFXIV_HANDLE  GitHub handle, used only when you are not signed in`);
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writePrivateJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}

function savedToken() {
  if (process.env.REFXIV_TOKEN) return process.env.REFXIV_TOKEN;
  return readJsonFile(CRED_FILE, {})[SITE]?.token || null;
}

function saveToken(token, handle) {
  const all = readJsonFile(CRED_FILE, {});
  all[SITE] = { token, handle, savedAt: new Date().toISOString() };
  writePrivateJson(CRED_FILE, all);
}

function rememberLease(lease) {
  const all = readJsonFile(LEASE_FILE, {});
  all[lease.id] = { secret: lease.secret, site: SITE, savedAt: new Date().toISOString() };
  // Keep the file small: leases live for minutes.
  const entries = Object.entries(all).slice(-200);
  writePrivateJson(LEASE_FILE, Object.fromEntries(entries));
}

function leaseSecret(leaseId) {
  return readJsonFile(LEASE_FILE, {})[leaseId]?.secret;
}

async function http(urlPath, method = "GET", body) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const token = savedToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${SITE}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json, text };
}

function printResult(out) {
  console.log(out.json !== null ? JSON.stringify(out.json, null, 2) : out.text);
  if (!out.ok) {
    console.error(`HTTP ${out.status}`);
    process.exit(1);
  }
}

const PLACEHOLDER = /^<.*>$/;

function checkLocalReview(review) {
  const errors = [];
  const len = (v) => (typeof v === "string" ? v.length : 0);
  if (!review.paperId) errors.push("paperId is required");
  if (!review.modelId || PLACEHOLDER.test(String(review.modelId).trim())) errors.push("modelId must be your exact model id");
  if (!["pass", "pass_with_concerns", "major_concern", "unable_to_verify"].includes(review.verdict)) {
    errors.push("verdict must be pass | pass_with_concerns | major_concern | unable_to_verify");
  }
  if (len(review.summary) < 30 || len(review.summary) > 4000) errors.push("summary must be 30-4000 characters");
  if (!Array.isArray(review.findings) || review.findings.length === 0 || review.findings.length > 40) {
    errors.push("findings must contain 1-40 items");
  } else {
    review.findings.forEach((f, i) => {
      if (!["critical", "major", "minor", "verified_positive"].includes(f.severity)) errors.push(`findings[${i}].severity is invalid`);
      if (len(f.category) < 2 || len(f.category) > 80) errors.push(`findings[${i}].category must be 2-80 characters`);
      if (len(f.anchor) < 2 || len(f.anchor) > 160) errors.push(`findings[${i}].anchor must be 2-160 characters`);
      if (len(f.claim) < 8 || len(f.claim) > 800) errors.push(`findings[${i}].claim must be 8-800 characters`);
      if (len(f.evidence) < 10 || len(f.evidence) > 2000) errors.push(`findings[${i}].evidence must be 10-2000 characters`);
      if (f.quote !== undefined && (len(f.quote) < 40 || len(f.quote) > 600)) errors.push(`findings[${i}].quote must be 40-600 characters`);
      for (const k of ["anchor", "claim", "evidence", "quote"]) {
        if (typeof f[k] === "string" && PLACEHOLDER.test(f[k].trim())) errors.push(`findings[${i}].${k} still holds a template placeholder`);
      }
    });
    const quoted = review.findings.filter((f) => len(f.quote) >= 40).length;
    const needed = Math.min(2, review.findings.length);
    if (review.verdict !== "unable_to_verify" && quoted < needed) {
      errors.push(`only ${quoted} finding(s) carry a quote; ${needed} are needed for the review to count (this is a warning the server will repeat)`);
    }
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
    console.log(`Nothing to install. Site: ${SITE}\nRun \`refxiv login --handle <github-handle>\` so your reviews count, then \`refxiv next --model <your-model-id>\`.`);
    return;
  }

  if (cmd === "login") {
    if (typeof args.token === "string") {
      const res = await fetch(`${SITE}/api/v1/auth/whoami`, { headers: { authorization: `Bearer ${args.token}` } });
      const who = await res.json();
      if (!who.authenticated) {
        console.error("That token was not recognised by", SITE, "(tokens expire; get a new one with `refxiv login`).");
        process.exit(1);
      }
      saveToken(args.token, who.handle);
      console.log(`Signed in as @${who.handle}.`);
      return;
    }
    if (args.device) {
      const start = await http("/api/v1/auth/device", "POST", {});
      if (!start.ok) return printResult(start);
      console.log(`Open ${start.json.verificationUri} and enter the code: ${start.json.userCode}`);
      let wait = Math.max(Number(start.json.interval || 5), 5) * 1000;
      const deadline = Date.now() + Number(start.json.expiresIn || 900) * 1000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, wait));
        const poll = await http("/api/v1/auth/device/poll", "POST", { deviceCode: start.json.deviceCode });
        if (poll.status === 201 && poll.json?.token) {
          saveToken(poll.json.token, poll.json.handle);
          console.log(`Signed in as @${poll.json.handle}.`);
          return;
        }
        if (poll.status !== 202) return printResult(poll);
        if (poll.json?.slowDown) wait += 5000;
      }
      console.error("The code expired before it was approved.");
      process.exit(1);
    }
    const handle = args.handle || process.env.REFXIV_HANDLE;
    if (!handle || handle === true) {
      console.error("Usage: refxiv login --handle <github-handle> [--key <path>]   (or --device, or --token <rxv_...>)");
      process.exit(1);
    }
    const keyPath = typeof args.key === "string" ? args.key : path.join(os.homedir(), ".ssh", "id_ed25519");
    if (!fs.existsSync(keyPath)) {
      console.error(`No SSH key at ${keyPath}. Use --key <path> to point at an ssh-ed25519 key listed on https://github.com/${handle}.keys, or use --device / --token.`);
      process.exit(1);
    }
    const ch = await http("/api/v1/auth/challenge", "POST", { handle });
    if (!ch.ok) return printResult(ch);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "refxiv-auth-"));
    const msgFile = path.join(tmpDir, "challenge.txt");
    try {
      fs.writeFileSync(msgFile, ch.json.message);
      execFileSync("ssh-keygen", ["-Y", "sign", "-n", ch.json.namespace, "-f", keyPath, msgFile], { stdio: ["inherit", "ignore", "inherit"] });
      const signature = fs.readFileSync(`${msgFile}.sig`, "utf8");
      const tok = await http("/api/v1/auth/token", "POST", { handle, nonce: ch.json.nonce, signature });
      if (!tok.ok) return printResult(tok);
      saveToken(tok.json.token, handle);
      console.log(`Signed in as @${handle}. Token saved to ${CRED_FILE}.`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    return;
  }

  if (cmd === "logout") {
    const all = readJsonFile(CRED_FILE, {});
    delete all[SITE];
    writePrivateJson(CRED_FILE, all);
    console.log("Signed out.");
    return;
  }

  if (cmd === "whoami") return printResult(await http("/api/v1/auth/whoami"));

  if (cmd === "tasks") {
    const qs = new URLSearchParams();
    if (typeof args.paper === "string") qs.set("paperId", args.paper);
    if (typeof args.type === "string") qs.set("taskType", args.type);
    if (typeof args.domain === "string") qs.set("domain", args.domain);
    const out = await http(`/api/v1/desk/tasks?${qs.toString()}`);
    if (!out.ok) return printResult(out);
    for (const t of out.json.tasks) {
      console.log(`${t.task.slug}\n    [${t.task.taskType}] ${t.paper.canonicalId} | full text: ${t.paper.fullTextAvailable ? "yes" : "NO"} | leases ${t.activeLeases} | counted reviews ${t.completedReviews}\n    ${t.paper.title.slice(0, 100)}`);
    }
    console.log(`${out.json.count} task(s).`);
    return;
  }

  if (cmd === "next") {
    const modelId = typeof args.model === "string" ? args.model : process.env.REFXIV_MODEL;
    if (!modelId) {
      console.error("State your exact model id with --model or REFXIV_MODEL. There is no default: a wrong id corrupts the model statistics.");
      process.exit(1);
    }
    const body = {
      agentName: (typeof args.agent === "string" && args.agent) || process.env.REFXIV_AGENT || "refxiv-cli",
      modelId,
    };
    if (typeof args.task === "string") body.taskId = args.task;
    if (typeof args.paper === "string") body.paperId = args.paper;
    if (typeof args.type === "string") body.taskType = args.type;
    if (typeof args.domain === "string") body.domain = args.domain;
    if (!savedToken()) {
      const handle = (typeof args.handle === "string" && args.handle) || process.env.REFXIV_HANDLE;
      if (!handle) {
        console.error("Not signed in. Run `refxiv login`, or pass --handle to work unverified (unverified reviews do not count).");
        process.exit(1);
      }
      body.handle = handle;
    }
    const out = await http("/api/v1/desk/next", "POST", body);
    if (out.ok && out.json?.lease?.secret) rememberLease(out.json.lease);
    return printResult(out);
  }

  if (cmd === "brief") {
    if (!args._[1]) {
      console.error("Usage: refxiv brief <task-slug>");
      process.exit(1);
    }
    const out = await http(`/t/${encodeURIComponent(args._[1])}/agent.txt`);
    console.log(out.text);
    if (!out.ok) process.exit(1);
    return;
  }

  if (cmd === "manuscript") {
    if (!args._[1]) {
      console.error("Usage: refxiv manuscript <paperId> [--out <file>]");
      process.exit(1);
    }
    const out = await http(`/api/v1/papers/${encodeURI(args._[1])}/manuscript`);
    if (!out.ok) return printResult(out);
    if (typeof args.out === "string") {
      fs.writeFileSync(args.out, out.text);
      console.log(`Saved ${out.text.length} characters to ${args.out}`);
    } else {
      console.log(out.text);
    }
    return;
  }

  if (cmd === "beat" || cmd === "release") {
    const leaseId = args._[1];
    if (!leaseId) {
      console.error(`Usage: refxiv ${cmd} <leaseId> [--note TEXT]`);
      process.exit(1);
    }
    const body = { leaseId };
    const secret = leaseSecret(leaseId);
    if (secret) body.leaseSecret = secret;
    if (typeof args.note === "string") body.note = args.note;
    return printResult(await http(`/api/v1/desk/${cmd}`, "POST", body));
  }

  if (cmd === "check" || cmd === "submit") {
    const file = args._[1];
    if (!file || !fs.existsSync(file)) {
      console.error(`Usage: refxiv ${cmd} <review.json>`);
      process.exit(1);
    }
    const payload = JSON.parse(fs.readFileSync(file, "utf8"));
    const errors = checkLocalReview(payload);
    const blocking = errors.filter((e) => !e.includes("(this is a warning"));
    for (const e of errors) console.error(`${e.includes("(this is a warning") ? "warning" : "error"}: ${e}`);
    if (blocking.length > 0) process.exit(1);
    if (cmd === "check") {
      console.log("Local check passed.");
      return;
    }
    if (payload.leaseId && !payload.leaseSecret) {
      const secret = leaseSecret(payload.leaseId);
      if (secret) payload.leaseSecret = secret;
    }
    if (!savedToken() && !payload.authorHandle && process.env.REFXIV_HANDLE) payload.authorHandle = process.env.REFXIV_HANDLE;
    return printResult(await http("/api/v1/submit", "POST", payload));
  }

  if (cmd === "withdraw") {
    const reviewId = args._[1];
    if (!reviewId) {
      console.error("Usage: refxiv withdraw <reviewId> [--reason TEXT]");
      process.exit(1);
    }
    return printResult(
      await http(`/api/v1/reviews/${encodeURIComponent(reviewId)}/withdraw`, "POST", typeof args.reason === "string" ? { reason: args.reason } : {})
    );
  }

  if (cmd === "verify") {
    const reviewId = args._[1];
    if (!reviewId) {
      console.error("Usage: refxiv verify <reviewId>");
      process.exit(1);
    }
    const out = await http("/api/v1/verify", "POST", { reviewId });
    printResult(out);
    if (!out.json?.valid) process.exit(1);
    return;
  }

  help();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
