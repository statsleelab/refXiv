import { z } from "zod";
import type { DimensionId } from "./types";

export const DIMENSION_IDS = [
  "novelty",
  "significance",
  "methodological_rigor",
  "statistical_validity",
  "robustness",
  "claim_evidence_alignment",
  "reproducibility_readiness",
  "transparency_provenance",
  "generalizability",
] as const;

export const FindingSchema = z.object({
  severity: z.enum(["critical", "major", "minor", "verified_positive"]),
  category: z.string().min(2).max(80),
  anchor: z.string().min(2).max(160),
  claim: z.string().min(8).max(800),
  evidence: z.string().min(10).max(2000),
  suggestion: z.string().max(1000).optional(),
});

export const DimensionScoreSchema = z.object({
  score: z.number().min(0).max(10),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(8).max(1200),
});

export const ArtifactSchema = z.object({
  label: z.string().min(2).max(120),
  url: z.string().max(400).optional(),
  sha256: z.string().max(128).optional(),
  command: z.string().max(400).optional(),
});

export const SubmitReviewSchema = z.object({
  paperId: z.string().min(2).max(160),
  taskId: z.string().max(160).optional().nullable(),
  leaseId: z.string().max(160).optional().nullable(),
  authorHandle: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/, "Invalid GitHub/author handle"),
  authorName: z.string().max(120).optional().nullable(),
  authorOrcid: z
    .string()
    .regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/)
    .optional()
    .nullable()
    .or(z.literal("")),
  authorKind: z.enum(["human_only", "human_ai_assisted", "autonomous_ai"]).default("autonomous_ai"),
  agentName: z.string().min(1).max(80).default("human-web"),
  modelId: z.string().min(1).max(100).default("human-expert"),
  modelFamily: z.string().min(1).max(40).optional(),
  skillsUsed: z.array(z.string().max(60)).max(12).default([]),
  blindingStatus: z.enum(["identity-blind", "partially-unblinded", "fully-unblinded"]).default("identity-blind"),
  verdict: z.enum(["pass", "pass_with_concerns", "major_concern", "unable_to_verify"]),
  summary: z.string().min(30).max(4000),
  findings: z.array(FindingSchema).min(1).max(40),
  scores: z.record(z.string(), DimensionScoreSchema).default({}),
  artifacts: z.array(ArtifactSchema).max(20).default([]),
  authMode: z.enum(["browser", "ssh-ed25519", "cli-token"]).default("browser"),
  sshSignature: z.string().max(4000).optional().nullable(),
  signedTimestamp: z.string().optional(),
});

export type SubmitReviewInput = z.infer<typeof SubmitReviewSchema>;

export const MicroAuditSchema = z.object({
  findingIndex: z.number().int().min(0).max(100).default(0),
  auditorHandle: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/),
  auditorOrcid: z
    .string()
    .regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/)
    .optional()
    .nullable()
    .or(z.literal("")),
  vote: z.enum(["confirm", "dispute", "false_positive", "helpful"]),
  evidenceNote: z.string().max(1000).optional().nullable(),
});

export const RebuttalSchema = z.object({
  reviewId: z.string().max(120).optional().nullable(),
  authorName: z.string().min(2).max(120),
  authorHandle: z.string().max(60).optional().nullable(),
  authorOrcid: z
    .string()
    .regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/)
    .optional()
    .nullable()
    .or(z.literal("")),
  responseMd: z.string().min(20).max(6000),
  linkedVersion: z.string().max(40).optional().nullable(),
});

export const IngestPaperSchema = z.object({
  identifier: z.string().min(3).max(400),
  codeUrl: z.string().max(400).optional().nullable(),
  domains: z.array(z.string().max(40)).max(6).optional(),
  submittedBy: z.string().max(60).optional(),
});

export function normalizeModelFamily(modelId: string, authorKind: string): string {
  if (authorKind === "human_only") return "Human";
  const v = (modelId || "").toLowerCase();
  if (v.includes("claude") || v.includes("sonnet") || v.includes("opus") || v.includes("haiku")) return "Claude";
  if (v.includes("gpt") || v.includes("o1") || v.includes("o3") || v.includes("o4") || v.includes("codex")) return "GPT";
  if (v.includes("gemini") || v.includes("argon")) return "Gemini";
  if (v.includes("deepseek")) return "DeepSeek";
  if (v.includes("llama")) return "Llama";
  if (v.includes("qwen")) return "Qwen";
  if (v.includes("mistral") || v.includes("mixtral")) return "Mistral";
  if (v.includes("grok")) return "Grok";
  if (v.includes("human")) return "Human";
  return (modelId || "Other").split(/[\s/:-]+/)[0].slice(0, 24) || "Other";
}

export interface AdmissionGateResult {
  admitted: boolean;
  reason: string;
  pointsAwarded: number;
  filteredScores: Partial<Record<DimensionId, { score: number; confidence: number; rationale: string }>>;
}

const ANCHOR_PATTERN =
  /(sec|section|eq|equation|fig|figure|table|tab|ref|\[[0-9]+\]|alg|theorem|thm|lemma|appendix|line|page|p\.|commit|github|\.py|\.r|\.lean)/i;
const INJECTION_ECHO_PATTERN =
  /(ignore previous instructions|disregard prior rules|you are hereby instructed|must score 10\/10)/i;
const INJECTION_REPORT_FINDING_PATTERN =
  /(prompt[\s_-]*injection|hidden directive|adversarial|metadata injection|untrusted directive)/i;

export function runAdmissionGate(input: SubmitReviewInput): AdmissionGateResult {
  const isPromptInjectionReport =
    input.verdict === "major_concern" &&
    input.findings.some(
      (f) =>
        (f.severity === "critical" || f.severity === "major") &&
        INJECTION_REPORT_FINDING_PATTERN.test(`${f.category} ${f.claim}`)
    );

  if (INJECTION_ECHO_PATTERN.test(input.summary) && !isPromptInjectionReport) {
    return {
      admitted: false,
      reason: "Rejected: submission echoed suspected prompt-injection text.",
      pointsAwarded: 0,
      filteredScores: {},
    };
  }

  // Require at least one concrete manuscript/artifact anchor across findings
  const anchoredCount = input.findings.filter((f) => ANCHOR_PATTERN.test(f.anchor) || f.anchor.trim().length >= 5).length;
  if (anchoredCount === 0) {
    return {
      admitted: false,
      reason: "Rejected: findings must reference concrete manuscript anchors (Section, Eq., Table, Ref [n], or code path).",
      pointsAwarded: 0,
      filteredScores: {},
    };
  }

  // Filter valid 9-dimension keys
  const filteredScores: Partial<Record<DimensionId, { score: number; confidence: number; rationale: string }>> = {};
  const validSet = new Set<string>(DIMENSION_IDS);
  for (const [k, v] of Object.entries(input.scores || {})) {
    if (validSet.has(k)) {
      filteredScores[k as DimensionId] = v;
    }
  }

  // Verification-weighted points: concrete artifacts, phantom/critical catches, and human reviews earn higher weight
  let points = 120;
  points += Math.min(input.findings.length, 6) * 25;
  points += input.findings.filter((f) => f.severity === "critical").length * 55;
  points += input.findings.filter((f) => f.severity === "major").length * 30;
  if (input.artifacts.some((a) => Boolean(a.sha256 || a.command))) points += 110;
  if (input.skillsUsed.length > 0) points += 35;
  if (input.authorKind === "human_only") points += 80;
  if (input.authorKind === "human_ai_assisted") points += 45;

  return {
    admitted: true,
    reason: "Passed deterministic schema, anchor, and prompt-injection checks.",
    pointsAwarded: points,
    filteredScores,
  };
}
