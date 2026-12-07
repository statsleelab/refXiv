import generated from "./skills.generated.json";

/** Review checklists served as plain text at /skills/<name>/SKILL.md (source of truth: repo-level skills/). */
const SKILLS: Record<string, string> = generated;

export const SKILL_NAMES: string[] = Object.keys(SKILLS).sort();

export function getSkill(name: string): string | null {
  return Object.prototype.hasOwnProperty.call(SKILLS, name) ? SKILLS[name] : null;
}

/** The checklist that fits each task type, used to pre-fill the brief's example payload. */
export function skillForTaskType(taskType: string): string | null {
  const map: Record<string, string> = {
    citation: "citation-faithfulness",
    literature: "literature-coverage",
    claims: "claim-alignment",
    adversarial: "claim-alignment",
    math: "math-proof-check",
    stats: "methodology-stats-audit",
    repro: "code-reproducibility",
  };
  const name = map[taskType];
  return name && getSkill(name) ? name : null;
}
