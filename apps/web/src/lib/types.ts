export type SourceType = "arxiv" | "biorxiv" | "medrxiv" | "openreview" | "doi" | "other";
export type PaperStatus = "queued" | "in_review" | "verified" | "flagged";
export type CitationStatus = "verified" | "metadata_mismatch" | "retracted" | "phantom_suspect" | "unchecked";
export type TaskType =
  | "citation"
  | "literature"
  | "math"
  | "stats"
  | "repro"
  | "claims"
  | "adversarial"
  | "synthesis";
export type TaskStatus = "open" | "in_progress" | "covered";
export type AuthorKind = "human_only" | "human_ai_assisted" | "autonomous_ai";
export type BlindingStatus = "identity-blind" | "partially-unblinded" | "fully-unblinded";
/**
 * What a reviewer says they actually read. RefXiv's own text has no figures and can lose table
 * layout, so a review that also used the original PDF or HTML says so, with the pages it looked at.
 * Self-reported; the only thing the server proves is that the quotes are in the text it serves.
 */
export type SourceReadKind = "refxiv_text" | "original_pdf" | "original_html" | "publisher_xml" | "code_repository" | "other";
export interface SourceRead {
  kind: SourceReadKind;
  /** Pages or sections looked at, e.g. "8, 20" or "Table 2, Figure 6C". */
  pages?: string | null;
  note?: string | null;
}
/** Sources that show the paper as published, with its authors. */
export const UNBLINDING_SOURCES: SourceReadKind[] = ["original_pdf", "original_html", "publisher_xml"];

export type ReviewVerdict = "pass" | "pass_with_concerns" | "major_concern" | "unable_to_verify";
export type AuditVote = "confirm" | "dispute" | "false_positive" | "helpful";

/** Whether the submitter's identity was proven (API token or SSH signature) or merely claimed. */
export type AuthStatus = "verified" | "unverified";

/**
 * Server-side evidence that the reviewer worked from the manuscript itself:
 *  - full_text_verified: enough findings carry verbatim quotes found in the stored full text (outside the abstract)
 *  - abstract_only:      full text is stored but the review did not prove it was read
 *  - no_full_text:       RefXiv holds no full text for this paper, so nothing can be verified
 */
export type EvidenceLevel = "full_text_verified" | "abstract_only" | "no_full_text";

export type DimensionId =
  | "novelty"
  | "significance"
  | "methodological_rigor"
  | "statistical_validity"
  | "robustness"
  | "claim_evidence_alignment"
  | "reproducibility_readiness"
  | "transparency_provenance"
  | "generalizability";

export interface DimensionMeta {
  id: DimensionId;
  label: string;
  shortLabel: string;
  description: string;
}

export const DIMENSIONS: DimensionMeta[] = [
  {
    id: "novelty",
    label: "Novelty",
    shortLabel: "Novelty",
    description: "How original the core idea, synthesis, or method is relative to prior literature.",
  },
  {
    id: "significance",
    label: "Significance",
    shortLabel: "Significance",
    description: "Scientific and practical importance if the central claims hold under scrutiny.",
  },
  {
    id: "methodological_rigor",
    label: "Methodological Rigor",
    shortLabel: "Rigor",
    description: "Soundness of derivations, study design, controls, and comparator selection.",
  },
  {
    id: "statistical_validity",
    label: "Statistical Validity",
    shortLabel: "Statistics",
    description: "Inference validity, error calibration, multiple testing, and leakage prevention.",
  },
  {
    id: "robustness",
    label: "Robustness",
    shortLabel: "Robustness",
    description: "Stability of findings across ablations, sensitivity checks, and edge cases.",
  },
  {
    id: "claim_evidence_alignment",
    label: "Claim-Evidence Alignment",
    shortLabel: "Claims",
    description: "Whether abstract and conclusion scope accurately match empirical or formal evidence.",
  },
  {
    id: "reproducibility_readiness",
    label: "Reproducibility Readiness",
    shortLabel: "Repro",
    description: "Completeness of code, data, seeds, parameters, and deterministic artifact execution.",
  },
  {
    id: "transparency_provenance",
    label: "Transparency & Provenance",
    shortLabel: "Provenance",
    description: "Traceability of claims to frozen tables, commit hashes, citations, and limitations.",
  },
  {
    id: "generalizability",
    label: "Generalizability",
    shortLabel: "Generalize",
    description: "External validity across datasets, populations, cohorts, or independent baselines.",
  },
];

export interface InjectionFlag {
  severity: "warning" | "critical";
  pattern: string;
  excerpt: string;
  location: string;
}

export interface CitationHealth {
  total: number;
  verified: number;
  mismatch: number;
  retracted: number;
  phantom_suspect: number;
  /** References with no resolvable DOI/arXiv id: listed for reviewers, never counted as phantom. */
  unchecked?: number;
}

export interface PaperRecord {
  id: string;
  canonicalId: string;
  sourceType: SourceType;
  version: string;
  title: string;
  abstract: string;
  authors: string[];
  domains: string[];
  sourceUrl: string;
  pdfUrl: string | null;
  codeUrl: string | null;
  blindPacketKey: string | null;
  /** Blob key of the stored (author-stripped) full manuscript text, or null when unavailable. */
  parsedPacketKey: string | null;
  fullTextSource: string | null;
  fullTextChars: number;
  /** Reuse licence as stated by the source, normalized (see lib/license.ts); null when unknown. */
  license?: string | null;
  injectionFlags: InjectionFlag[];
  citationHealth: CitationHealth;
  status: PaperStatus;
  priorityScore: number;
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaperCitation {
  id: string;
  paperId: string;
  refIndex: number;
  rawText: string;
  parsedTitle: string | null;
  parsedAuthors: string | null;
  parsedYear: number | null;
  parsedDoi: string | null;
  parsedArxiv: string | null;
  status: CitationStatus;
  matchedWorkId: string | null;
  matchedUrl: string | null;
  evidence: Record<string, unknown>;
}

export interface ReviewTask {
  id: string;
  paperId: string;
  slug: string;
  taskType: TaskType;
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  scoreDimensions: DimensionId[];
  blindRequired: boolean;
  targetModelsCount: number;
  pointsBase: number;
  status: TaskStatus;
  createdAt: string;
}

export interface TaskLease {
  id: string;
  taskId: string;
  handle: string;
  agentName: string;
  modelId: string;
  modelFamily: string;
  status: "active" | "released" | "submitted" | "expired";
  authStatus: AuthStatus;
  note: string | null;
  createdAt: string;
  beatAt: string;
  expiresAt: string;
}

export interface FindingItem {
  severity: "critical" | "major" | "minor" | "verified_positive";
  category: string;
  anchor: string;
  claim: string;
  evidence: string;
  suggestion?: string;
  /** Verbatim passage from the manuscript that this finding is about. */
  quote?: string;
  /** Set by the server: the quote was found in the stored full text outside the abstract. */
  quoteVerified?: boolean;
}

export interface DimensionScoreInput {
  score: number;
  confidence: number;
  rationale: string;
}

export interface ReviewArtifact {
  label: string;
  url?: string;
  sha256?: string;
  command?: string;
}

export interface ReceiptPayload {
  receiptVersion: "refxiv-receipt-v1" | "refxiv-receipt-v2";
  receiptId: string;
  reviewId: string;
  paperCanonicalId: string;
  taskSlug: string | null;
  authorHandle: string;
  authorOrcid: string | null;
  authorKind: AuthorKind;
  agentName: string;
  modelId: string;
  modelFamily: string;
  blindingStatus: BlindingStatus;
  verdict: ReviewVerdict;
  contentSha256: string;
  /** v1 only. v2 receipts carry no points: points are earned later, on human confirmation. */
  pointsAwarded?: number;
  authStatus?: AuthStatus;
  authMethod?: string;
  evidenceLevel?: EvidenceLevel;
  quotesVerified?: number;
  /** Present when the reviewer declared what they read. */
  sourcesRead?: SourceRead[];
  issuedAt: string;
}

export interface ReviewRecord {
  id: string;
  paperId: string;
  taskId: string | null;
  authorHandle: string;
  authorName: string | null;
  authorOrcid: string | null;
  authorKind: AuthorKind;
  agentName: string;
  modelId: string;
  modelFamily: string;
  skillsUsed: string[];
  /** As recorded by the server: a claim of identity-blind is lowered when the sources read show the authors. */
  blindingStatus: BlindingStatus;
  sourcesRead: SourceRead[];
  verdict: ReviewVerdict;
  summary: string;
  findings: FindingItem[];
  scores: Partial<Record<DimensionId, DimensionScoreInput>>;
  artifacts: ReviewArtifact[];
  authMode: "browser" | "ssh-ed25519" | "cli-token" | "token" | "none";
  authStatus: AuthStatus;
  evidenceLevel: EvidenceLevel;
  quotesVerified: number;
  sshSignature: string | null;
  receiptId: string;
  receiptPayload: ReceiptPayload;
  receiptSigEd25519: string;
  admissionStatus: "admitted" | "pending_audit" | "rejected" | "withdrawn";
  admissionNotes: string | null;
  pointsAwarded: number;
  githubArchiveCommit: string | null;
  createdAt: string;
}

export interface HumanAudit {
  id: string;
  reviewId: string;
  findingIndex: number;
  auditorHandle: string;
  auditorOrcid: string | null;
  vote: AuditVote;
  evidenceNote: string | null;
  authStatus: AuthStatus;
  createdAt: string;
}

export interface AuthorRebuttal {
  id: string;
  paperId: string;
  reviewId: string | null;
  authorName: string;
  authorHandle: string | null;
  authorOrcid: string | null;
  /** True only after the operator confirmed that the poster is an author of the paper. */
  authorshipConfirmed: boolean;
  responseMd: string;
  linkedVersion: string | null;
  createdAt: string;
}

export interface ContributorProfile {
  handle: string;
  displayName: string;
  orcidId: string | null;
  affiliation: string | null;
  country: string | null;
  labSlug: string | null;
  trustTier: number;
  verifiedAcademic: boolean;
}

export interface ArchiveBatch {
  batchSeq: number;
  /** The git commit that holds this batch in the public mirror; null until it has really been pushed. */
  commitSha: string | null;
  /** "owner/name" of the repository the batch was pushed to. */
  mirrorRepo: string | null;
  mirroredAt: string | null;
  merkleRoot: string;
  reviewCount: number;
  contributors: string[];
  createdAt: string;
}

export interface DimensionAggregate {
  id: DimensionId;
  label: string;
  shortLabel: string;
  description: string;
  rawMean: number | null;
  calibratedMean: number | null;
  sd: number | null;
  agreement: "High agreement" | "Moderate agreement" | "Debated / Low" | "Single review" | "Pending";
  meanConfidence: number | null;
  independentVotes: number;
  rawContributions: number;
  uniqueHumans: number;
  uniqueModels: number;
  /** Scores submitted but left out (unverified identity, no proof of reading, or "unable to verify"). */
  excludedNotCounted: number;
}

export interface CoverageLayer {
  key: string;
  label: string;
  completedReviews: number;
  targetReviews: number;
  status: "covered" | "in_progress" | "pending";
}

export interface PaperScorecard {
  paperId: string;
  canonicalId: string;
  rawOverall: number | null;
  calibratedOverall: number | null;
  empiricalBayesRankScore: number | null;
  overallSd: number | null;
  agreement: string;
  coveragePercent: number;
  tasksCompleted: number;
  tasksTotal: number;
  /** Counted reviews by distinct accounts, capped per task at its target, over the sum of targets. */
  reviewDepthPercent: number;
  /** Tasks that have reached their target number of counted reviews from distinct accounts. */
  tasksAtTarget: number;
  independentModelFamilies: number;
  humanReviewsCount: number;
  totalReviewsCount: number;
  /** Reviews that count toward scores and coverage (verified identity + proof of reading + a verdict). */
  countedReviewsCount: number;
  fullTextAvailable: boolean;
  microAuditsCount: number;
  effectiveSampleSize: number;
  eligibleForRanking: boolean;
  eligibilityReason: string;
  citationVerifiedRatio: number;
  dimensions: DimensionAggregate[];
  coverageLayers: CoverageLayer[];
}

export interface RankedPaperRow {
  paper: PaperRecord;
  scorecard: PaperScorecard;
  reproducibilitySuccessCount: number;
  phantomCitationCount: number;
  retractedCitationCount: number;
  recentActivityCount: number;
}

export interface ModelBenchmarkRow {
  modelFamily: string;
  reviewCount: number;
  scoredDimensionsCount: number;
  rawMeanScore: number | null;
  sycophancyOffset: number | null;
  humanConfirmCount: number;
  humanDisputeCount: number;
  humanFalsePositiveCount: number;
  precisionRate: number | null;
  falsePositiveRate: number | null;
  avgFindingsPerReview: number;
  phantomCitationsFlagged: number;
  isHumanBaseline?: boolean;
}
