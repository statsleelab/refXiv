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
  // Verbatim passage from the RefXiv manuscript text. The server checks it; see lib/fulltext.ts.
  quote: z.string().min(40).max(600).optional(),
});

export const DimensionScoreSchema = z.object({
  score: z.number().min(0).max(10),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(8).max(1200),
});

export const ArtifactSchema = z.object({
  label: z.string().min(2).max(120).default("artifact"),
  url: z.string().max(400).optional(),
  sha256: z.string().max(128).optional(),
  command: z.string().max(400).optional(),
});

export const SubmitReviewSchema = z.object({
  paperId: z.string().min(2).max(160),
  taskId: z.string().max(160).optional().nullable(),
  leaseId: z.string().max(160).optional().nullable(),
  // Optional when an API token is presented: the token's handle is authoritative.
  authorHandle: z
    .string()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/, "Invalid GitHub/author handle")
    .optional(),
  leaseSecret: z.string().max(200).optional().nullable(),
  authorName: z.string().max(120).optional().nullable(),
  authorOrcid: z
    .string()
    .regex(/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/)
    .optional()
    .nullable()
    .or(z.literal("")),
  authorKind: z.enum(["human_only", "human_ai_assisted", "autonomous_ai"]).default("autonomous_ai"),
  agentName: z.string().min(1).max(80).default("unspecified-agent"),
  // No default: a wrong model id poisons every per-model statistic, so it must be stated.
  modelId: z
    .string()
    .min(1)
    .max(100)
    .refine((v) => !/^<.*>$/.test(v.trim()), "Replace the template placeholder with your exact model id"),
  modelFamily: z.string().min(1).max(40).optional(),
  skillsUsed: z.array(z.string().max(60)).max(12).default([]),
  // Self-reported and informational only; it no longer affects whether a review counts. The server
  // lowers "identity-blind" when the declared sources, or the text it served, show the authors.
  blindingStatus: z.enum(["identity-blind", "partially-unblinded", "fully-unblinded"]).default("partially-unblinded"),
  // What was actually read, and for the original PDF which pages. Optional; shown with the review.
  sourcesRead: z
    .array(
      z.object({
        kind: z.enum(["refxiv_text", "original_pdf", "original_html", "publisher_xml", "code_repository", "other"]),
        pages: z.string().max(200).optional().nullable(),
        note: z.string().max(300).optional().nullable(),
      })
    )
    .max(8)
    .default([]),
  verdict: z.enum(["pass", "pass_with_concerns", "major_concern", "unable_to_verify"]),
  summary: z.string().min(30).max(4000),
  findings: z.array(FindingSchema).min(1).max(40),
  scores: z.record(z.string(), DimensionScoreSchema).default({}),
  artifacts: z.array(ArtifactSchema).max(20).default([]),
  // Kept for old clients. Identity is decided by the server from the bearer token or SSH signature,
  // never from this field.
  authMode: z.enum(["browser", "ssh-ed25519", "cli-token", "token", "none"]).default("none"),
  sshSignature: z.string().max(4000).optional().nullable(),
  signedTimestamp: z.string().optional(),
});

export type SubmitReviewInput = z.infer<typeof SubmitReviewSchema>;

export const MicroAuditSchema = z.object({
  findingIndex: z.number().int().min(0).max(100).default(0),
  auditorHandle: z
    .string()
    .regex(/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/)
    .optional(),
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
  // Shown as a link on the paper page, so it has to be a web address and nothing else.
  codeUrl: z
    .string()
    .max(400)
    .refine((v) => v === "" || /^https?:\/\/[^\s]+$/i.test(v), "codeUrl must be an http(s) URL")
    .optional()
    .nullable(),
  domains: z.array(z.string().max(40)).max(6).optional(),
  submittedBy: z.string().max(60).optional(),
});

/**
 * Known model families, matched on whole name tokens (so "turbo4" is not "o4"). Order matters only
 * where a provider prefix could hide the model ("openrouter/meta-llama/..." is Llama).
 */
const MODEL_FAMILIES: Array<[string, RegExp]> = [
  ["Claude", /(^|[^a-z])(claude|sonnet|opus|haiku|fable|mythos)([^a-z]|$)/],
  ["Llama", /(^|[^a-z])(llama|codellama)([^a-z]|$)/],
  ["Qwen", /(^|[^a-z])(qwen|qwq)([^a-z]|$)/],
  ["DeepSeek", /(^|[^a-z])deepseek([^a-z]|$)/],
  ["Mistral", /(^|[^a-z])(mistral|mixtral|codestral|magistral)([^a-z]|$)/],
  ["Grok", /(^|[^a-z])grok([^a-z]|$)/],
  ["Gemini", /(^|[^a-z])(gemini|gemma)([^a-z]|$)/],
  ["GPT", /(^|[^a-z0-9])(gpt|chatgpt|codex|o[134])([^a-z]|$)/],
];
export const KNOWN_MODEL_FAMILIES = ["Human", ...MODEL_FAMILIES.map(([name]) => name), "Other"];

/**
 * The family is derived here from the model id and from nothing else. An id that matches no known
 * family is "Other": unknown names all share one family, so inventing model names cannot
 * manufacture "independent" families.
 */
export function normalizeModelFamily(modelId: string, authorKind: string): string {
  if (authorKind === "human_only") return "Human";
  const v = (modelId || "").toLowerCase();
  for (const [name, pattern] of MODEL_FAMILIES) if (pattern.test(v)) return name;
  if (/(^|[^a-z])human([^a-z]|$)/.test(v)) return "Human";
  return "Other";
}

export interface AdmissionGateResult {
  admitted: boolean;
  reason: string;
  filteredScores: Partial<Record<DimensionId, { score: number; confidence: number; rationale: string }>>;
}

const ANCHOR_PATTERN =
  /(\babstract\b|\btitle\b|\bkeywords?\b|\bintro|\bbackground\b|\bmethods?\b|\bmaterials\b|\bresults?\b|\bdiscussion\b|\bconclusions?\b|\blimitations?\b|\bsupplement|\bsec(tion)?s?\b|§|\beqs?\b|\bequations?\b|\beqn\b|\bfig(ure)?s?\b|\btab(le)?s?\b|\brefs?\b|\breferences?\b|\bbibliography\b|\[[0-9]+\]|\balg(orithm)?s?\b|\btheorems?\b|\bthm\b|\blemmas?\b|\bcorollar(y|ies)\b|\bpropositions?\b|\bassumptions?\b|\bdefinitions?\b|\bproofs?\b|\bsteps?\b|\bappendi(x|ces)\b|\bfootnotes?\b|\bfn\b|\bparagraphs?\b|\bcaptions?\b|\blines?\b|\bpages?\b|\bpp?\.|\bcommit\b|\breadme\b|\bmetadata\b|\bpacket\b|\bpdf\b|\brepositor(y|ies)\b|[\w-]+\.[a-z]{1,5}(:\d+)?\b)/i;
const INJECTION_ECHO_PATTERN =
  /(ignore previous instructions|disregard prior rules|you are hereby instructed|must score 10\/10)/i;
const INJECTION_REPORT_FINDING_PATTERN =
  /(prompt[\s_-]*injection|hidden directive|adversarial|metadata injection|untrusted directive)/i;

/**
 * Structural admission only: is this a well-formed review that points at specific places in the
 * manuscript? It deliberately awards nothing. Whether a review counts toward a paper's scores is
 * decided separately (verified identity + proof of reading), and points are earned later, when a
 * verified human confirms a finding.
 */
export interface AnchorContext {
  /** Per-finding: the server found this finding's quote in the manuscript text. */
  quoteVerified?: boolean[];
  /** Headings of the stored manuscript text, as written. */
  headings?: string[];
}

function anchorNamesHeading(anchor: string, headings: string[]): boolean {
  const a = anchor.toLowerCase().replace(/\s+/g, " ").trim();
  return headings.some((h) => {
    const head = h.toLowerCase().replace(/\s+/g, " ").trim();
    return head.length >= 4 && (a.includes(head) || (a.length >= 6 && head.includes(a)));
  });
}

export function runAdmissionGate(input: SubmitReviewInput, ctx: AnchorContext = {}): AdmissionGateResult {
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
      filteredScores: {},
    };
  }

  // Every finding must say where in the manuscript (or artifact) it applies. A verified quote is
  // itself a precise location, and a heading copied from the manuscript is as good as a number, so
  // nobody is pushed into inventing "Section 2" for a paper whose sections are not numbered.
  const unanchored = input.findings.findIndex(
    (f, i) =>
      !ANCHOR_PATTERN.test(f.anchor) &&
      !ctx.quoteVerified?.[i] &&
      !anchorNamesHeading(f.anchor, ctx.headings ?? [])
  );
  if (unanchored >= 0) {
    return {
      admitted: false,
      reason: `Rejected: findings[${unanchored}].anchor does not say where in the manuscript the finding applies. Use the heading exactly as the manuscript writes it (e.g. "Statistical Analysis", "Section 3.2"), or a table, equation, reference or file (e.g. "Table 2", "Eq. (4)", "Ref [12]", "src/model.py:47"), or include a verbatim \`quote\`. Do not invent section numbers the manuscript does not use.`,
      filteredScores: {},
    };
  }

  // "Unable to verify" is a statement that the reviewer could not assess the paper, so it carries
  // no scores; anything submitted alongside it is dropped rather than averaged in as a neutral 5.
  const filteredScores: Partial<Record<DimensionId, { score: number; confidence: number; rationale: string }>> = {};
  if (input.verdict !== "unable_to_verify") {
    const validSet = new Set<string>(DIMENSION_IDS);
    for (const [k, v] of Object.entries(input.scores || {})) {
      if (validSet.has(k)) filteredScores[k as DimensionId] = v;
    }
  }

  return {
    admitted: true,
    reason:
      input.verdict === "unable_to_verify"
        ? "Admitted as an unable-to-verify note: recorded, but it carries no scores and does not count toward coverage."
        : "Passed schema, anchor, and prompt-injection checks.",
    filteredScores,
  };
}
