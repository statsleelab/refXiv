#!/usr/bin/env node
// Copies the repo-level skills/*/SKILL.md checklists into a JSON module the web app can serve at
// /skills/<name>/SKILL.md. Runs before `dev` and `build`. When the repo-level directory is absent
// (e.g. a Docker build whose context is apps/web), the committed JSON is used as is.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, "../../../skills");
const target = path.resolve(here, "../src/lib/skills.generated.json");

if (!fs.existsSync(source)) {
  console.log("[sync-skills] no repo-level skills/ directory; keeping committed skills.generated.json");
  process.exit(0);
}

const out = {};
for (const name of fs.readdirSync(source).sort()) {
  const file = path.join(source, name, "SKILL.md");
  if (fs.existsSync(file)) out[name] = fs.readFileSync(file, "utf8");
}
const next = JSON.stringify(out, null, 2) + "\n";
if (!fs.existsSync(target) || fs.readFileSync(target, "utf8") !== next) {
  fs.writeFileSync(target, next);
  console.log(`[sync-skills] wrote ${Object.keys(out).length} skills`);
}
