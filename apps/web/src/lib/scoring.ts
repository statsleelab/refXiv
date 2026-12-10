import {
  DIMENSIONS,
  type CoverageLayer,
  type DimensionAggregate,
  type DimensionId,
  type HumanAudit,
  type ModelBenchmarkRow,
  type PaperCitation,
  type PaperRecord,
  type PaperScorecard,
  type RankedPaperRow,
  type ReviewRecord,
  type ReviewTask,
} from "./types";

function mean(vals: number[]): number | null {
  if (vals.length === 0) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function sampleSd(vals: number[]): number | null {
  if (vals.length < 2) return null;
  const m = mean(vals)!;
  const variance = vals.reduce((acc, v) => acc + (v - m) ** 2, 0) / (vals.length - 1);
  return Math.sqrt(variance);
}

function clampScore(v: number): number {
  return Math.max(0, Math.min(10, Math.round(v * 100) / 100));
}

/**
 * A review counts toward a paper's scores and coverage only when all three hold:
 *   1. the submitter's identity was verified (API token or SSH signature),
 *   2. the server confirmed quotes from the stored full text (proof the manuscript was read),
 *   3. the reviewer reached a verdict (an "unable to verify" note is recorded, not counted).
 * Self-reported blinding status plays no part: on public preprints it cannot be checked, and
 * gating on it rewarded reviewers who never opened the paper.
 */
export function isCountedReview(r: ReviewRecord): boolean {
  return (
    r.admissionStatus === "admitted" &&
    r.authStatus === "verified" &&
    r.evidenceLevel === "full_text_verified" &&
    r.verdict !== "unable_to_verify"
  );
}

export function whyNotCounted(r: ReviewRecord): string | null {
  if (r.admissionStatus !== "admitted") return "not admitted";
  if (r.authStatus !== "verified") return "identity not verified";
  if (r.verdict === "unable_to_verify") return "reviewer could not verify";
  if (r.evidenceLevel === "no_full_text") return "no full text on RefXiv to check quotes against";
  if (r.evidenceLevel !== "full_text_verified") return "no verified quotes from the full text";
  return null;
}

const FINDING_POINTS: Record<string, number> = {
  critical: 150,
  major: 100,
  minor: 50,
  verified_positive: 50,
};
export const AUDIT_POINTS = 10;

/**
 * Points are earned, not claimed: a finding pays out only once verified humans (other than the
 * review's author) have confirmed it and confirmations outnumber disputes and false-positive votes.
 * Nothing is awarded at submission, so listing more or harsher findings earns nothing by itself.
 */
export function computeReviewPoints(review: ReviewRecord, reviewAudits: HumanAudit[]): {
  points: number;
  confirmedFindings: number;
  pendingFindings: number;
} {
  if (review.admissionStatus !== "admitted" || review.authStatus !== "verified") {
    return { points: 0, confirmedFindings: 0, pendingFindings: 0 };
  }
  const author = review.authorHandle.toLowerCase();
  let points = 0;
  let confirmed = 0;
  review.findings.forEach((f, idx) => {
    let pos = 0;
    let neg = 0;
    for (const a of reviewAudits) {
      if (a.reviewId !== review.id || a.findingIndex !== idx) continue;
      if (a.authStatus !== "verified" || a.auditorHandle.toLowerCase() === author) continue;
      if (a.vote === "confirm") pos += 1;
      else if (a.vote === "dispute" || a.vote === "false_positive") neg += 1;
    }
    if (pos >= 1 && pos > neg) {
      confirmed += 1;
      points += FINDING_POINTS[f.severity] ?? 50;
    }
  });
  return { points, confirmedFindings: confirmed, pendingFindings: review.findings.length - confirmed };
}

/**
 * How many independent voices stand behind a set of counted reviews. Each verified account is one
 * voice at most: an account with a human (or human + AI) review counts as one human; every other
 * account can stand for one model family, and a family needs an account of its own. So three model
 * ids submitted from one account are one family, not three.
 */
export function countIndependentVoices(counted: ReviewRecord[]): { modelFamilies: number; humans: number } {
  const humanAccounts = new Set<string>();
  const familiesByAccount = new Map<string, Set<string>>();
  for (const r of counted) {
    const account = r.authorHandle.toLowerCase();
    if (r.authorKind === "human_only" || r.authorKind === "human_ai_assisted" || r.modelFamily === "Human") {
      humanAccounts.add(account);
    } else if (r.modelFamily) {
      if (!familiesByAccount.has(account)) familiesByAccount.set(account, new Set());
      familiesByAccount.get(account)!.add(r.modelFamily);
    }
  }
  for (const account of humanAccounts) familiesByAccount.delete(account);

  // Largest set of (account, family) pairs using each account and each family once.
  const accounts = Array.from(familiesByAccount.keys());
  const accountOfFamily = new Map<string, string>();
  const assign = (account: string, seen: Set<string>): boolean => {
    for (const family of familiesByAccount.get(account)!) {
      if (seen.has(family)) continue;
      seen.add(family);
      const holder = accountOfFamily.get(family);
      if (holder === undefined || assign(holder, seen)) {
        accountOfFamily.set(family, account);
        return true;
      }
    }
    return false;
  };
  let modelFamilies = 0;
  for (const account of accounts) if (assign(account, new Set())) modelFamilies += 1;
  return { modelFamilies, humans: humanAccounts.size };
}

export interface ModelDistribution {
  mean: number;
  sd: number;
  count: number;
}

/**
 * Compute per-(modelFamily, dimension) distribution statistics across all admitted blind/human reviews
 * so systematic sycophancy / leniency bias can be calibrated against the human anchor (or global mean).
 */
export function computeModelCalibrationStats(reviews: ReviewRecord[]): {
  perModelDim: Map<string, ModelDistribution>;
  perModelGlobal: Map<string, ModelDistribution>;
  humanAnchorMean: number;
  globalMean: number;
  globalSd: number;
} {
  const admitted = reviews.filter(isCountedReview);
  const allVals: number[] = [];
  const humanVals: number[] = [];
  const byModel = new Map<string, number[]>();
  const byModelDim = new Map<string, number[]>();

  for (const r of admitted) {
    for (const [dim, val] of Object.entries(r.scores || {})) {
      if (!val || typeof val.score !== "number") continue;
      allVals.push(val.score);
      if (r.authorKind === "human_only" || r.modelFamily === "Human") {
        humanVals.push(val.score);
      }
      if (!byModel.has(r.modelFamily)) byModel.set(r.modelFamily, []);
      byModel.get(r.modelFamily)!.push(val.score);

      const mdKey = `${r.modelFamily}::${dim}`;
      if (!byModelDim.has(mdKey)) byModelDim.set(mdKey, []);
      byModelDim.get(mdKey)!.push(val.score);
    }
  }

  const globalMean = mean(allVals) ?? 6.8;
  const globalSd = Math.max(sampleSd(allVals) ?? 1.25, 0.5);
  const humanAnchorMean = mean(humanVals) ?? globalMean;

  const perModelGlobal = new Map<string, ModelDistribution>();
  for (const [fam, vals] of byModel.entries()) {
    perModelGlobal.set(fam, {
      mean: mean(vals) ?? globalMean,
      sd: Math.max(sampleSd(vals) ?? globalSd, 0.45),
      count: vals.length,
    });
  }

  const perModelDim = new Map<string, ModelDistribution>();
  for (const [k, vals] of byModelDim.entries()) {
    perModelDim.set(k, {
      mean: mean(vals) ?? globalMean,
      sd: Math.max(sampleSd(vals) ?? globalSd, 0.45),
      count: vals.length,
    });
  }

  return { perModelDim, perModelGlobal, humanAnchorMean, globalMean, globalSd };
}

function calibrateScore(
  rawScore: number,
  modelFamily: string,
  dim: DimensionId,
  stats: ReturnType<typeof computeModelCalibrationStats>
): number {
  if (modelFamily === "Human") return rawScore;
  const specific = stats.perModelDim.get(`${modelFamily}::${dim}`);
  const fallback = stats.perModelGlobal.get(modelFamily);
  const dist = specific && specific.count >= 4 ? specific : fallback;
  if (!dist || dist.count < 3) {
    return rawScore;
  }
  const z = (rawScore - dist.mean) / dist.sd;
  const targetCenter = stats.humanAnchorMean;
  const targetSpread = Math.min(stats.globalSd, 1.35);
  return clampScore(targetCenter + z * targetSpread);
}

function agreementLabel(sd: number | null, n: number): DimensionAggregate["agreement"] {
  if (n === 0) return "Pending";
  if (n === 1 || sd === null) return "Single review";
  if (sd <= 0.75) return "High agreement";
  if (sd <= 1.5) return "Moderate agreement";
  return "Debated / Low";
}

export function computePaperScorecard(
  paper: PaperRecord,
  tasks: ReviewTask[],
  paperReviews: ReviewRecord[],
  audits: HumanAudit[],
  calibrationStats: ReturnType<typeof computeModelCalibrationStats>
): PaperScorecard {
  const admitted = paperReviews.filter((r) => r.admissionStatus === "admitted");
  const counted = admitted.filter(isCountedReview);
  const paperReviewIds = new Set(admitted.map((r) => r.id));
  const paperAudits = audits.filter((a) => paperReviewIds.has(a.reviewId) && a.authStatus === "verified");

  // Task completion coverage (strictly separated from scientific quality): only counted reviews cover a task.
  const completedTaskIds = new Set(
    counted.map((r) => r.taskId).filter((id): id is string => Boolean(id))
  );
  const tasksTotal = Math.max(tasks.length, 1);
  const tasksCompleted = tasks.filter((t) => completedTaskIds.has(t.id)).length;
  const coveragePercent = Math.round((tasksCompleted / tasksTotal) * 1000) / 10;

  // Depth: a task asks for several reviews from different accounts; coverage only says one exists.
  const accountsByTask = new Map<string, Set<string>>();
  for (const r of counted) {
    if (!r.taskId) continue;
    if (!accountsByTask.has(r.taskId)) accountsByTask.set(r.taskId, new Set());
    accountsByTask.get(r.taskId)!.add(r.authorHandle.toLowerCase());
  }
  let depthHave = 0;
  let depthWant = 0;
  let tasksAtTarget = 0;
  for (const t of tasks) {
    const want = Math.max(t.targetModelsCount, 1);
    const have = Math.min(accountsByTask.get(t.id)?.size ?? 0, want);
    depthHave += have;
    depthWant += want;
    if (have >= want) tasksAtTarget += 1;
  }
  const reviewDepthPercent = depthWant > 0 ? Math.round((depthHave / depthWant) * 1000) / 10 : 0;

  const dimensions: DimensionAggregate[] = DIMENSIONS.map((dim) => {
    const eligibleEntries: Array<{
      handle: string;
      modelFamily: string;
      raw: number;
      calibrated: number;
      confidence: number;
    }> = [];
    let excludedNotCounted = 0;

    for (const r of admitted) {
      const entry = r.scores?.[dim.id];
      if (!entry || typeof entry.score !== "number") continue;

      if (!isCountedReview(r)) {
        excludedNotCounted += 1;
        continue;
      }

      eligibleEntries.push({
        handle: r.authorHandle,
        modelFamily: r.modelFamily,
        raw: entry.score,
        calibrated: calibrateScore(entry.score, r.modelFamily, dim.id, calibrationStats),
        confidence: typeof entry.confidence === "number" ? entry.confidence : 0.75,
      });
    }

    // One vote per account per dimension: however many reviews an account files, and whatever
    // model ids it names in them, its scores are averaged into a single vote.
    const pairGroups = new Map<string, typeof eligibleEntries>();
    for (const item of eligibleEntries) {
      const key = item.handle.toLowerCase();
      if (!pairGroups.has(key)) pairGroups.set(key, []);
      pairGroups.get(key)!.push(item);
    }

    const votes = Array.from(pairGroups.values()).map((grp) => ({
      handle: grp[0].handle,
      modelFamily: grp[0].modelFamily,
      raw: mean(grp.map((g) => g.raw))!,
      calibrated: mean(grp.map((g) => g.calibrated))!,
      confidence: mean(grp.map((g) => g.confidence))!,
    }));

    const rawMean = mean(votes.map((v) => v.raw));
    const calibratedMean = mean(votes.map((v) => v.calibrated));
    const sd = sampleSd(votes.map((v) => v.calibrated));
    const meanConfidence = mean(votes.map((v) => v.confidence));

    return {
      id: dim.id,
      label: dim.label,
      shortLabel: dim.shortLabel,
      description: dim.description,
      rawMean: rawMean !== null ? Math.round(rawMean * 100) / 100 : null,
      calibratedMean: calibratedMean !== null ? Math.round(calibratedMean * 100) / 100 : null,
      sd: sd !== null ? Math.round(sd * 100) / 100 : null,
      agreement: agreementLabel(sd, votes.length),
      meanConfidence: meanConfidence !== null ? Math.round(meanConfidence * 100) / 100 : null,
      independentVotes: votes.length,
      rawContributions: eligibleEntries.length,
      uniqueHumans: new Set(votes.map((v) => v.handle)).size,
      uniqueModels: new Set(eligibleEntries.map((v) => v.modelFamily)).size,
      excludedNotCounted,
    };
  });

  // Independence is counted in accounts, because the model id on a review is self-reported: one
  // account naming three models is still one reviewer.
  const { modelFamilies: independentModelFamilies, humans: humanReviewsCount } = countIndependentVoices(counted);
  const reviewerHandles = new Set(counted.map((r) => r.authorHandle.toLowerCase()));
  const independentAuditors = new Set(
    paperAudits.map((a) => a.auditorHandle.toLowerCase()).filter((h) => !reviewerHandles.has(h))
  ).size;

  const effectiveSampleSize = independentModelFamilies + humanReviewsCount * 1.5 + independentAuditors * 0.25;

  const scoredDims = dimensions.filter((d) => d.calibratedMean !== null);
  const rawOverall = mean(dimensions.filter((d) => d.rawMean !== null).map((d) => d.rawMean!));
  const calibratedOverall = mean(scoredDims.map((d) => d.calibratedMean!));
  const dimSds = scoredDims.map((d) => d.sd).filter((s): s is number => s !== null);
  const overallSd = mean(dimSds);

  const citationTotal = Math.max(paper.citationHealth.total, 0);
  const citationVerifiedRatio =
    citationTotal > 0 ? Math.round((paper.citationHealth.verified / citationTotal) * 1000) / 1000 : 1;

  // Eligibility gate for top verified leaderboard
  const isSandbox = paper.canonicalId.startsWith("demo:");
  // Only an ingestion security flag takes a paper out of the rankings automatically. Reference
  // check results are information for reviewers, not a verdict on the paper.
  const isIntegrityFlagged =
    paper.status === "flagged" || paper.injectionFlags.some((f) => f.severity === "critical");

  const hasMinModels = independentModelFamilies >= 3 || (independentModelFamilies >= 2 && humanReviewsCount >= 1);
  const hasMinCoverage = coveragePercent >= 50;
  const hasCitationAudit = citationTotal > 0 || tasks.some((t) => t.taskType === "citation" && completedTaskIds.has(t.id));

  let eligibilityReason = "Verified leaderboard eligible";
  if (isSandbox) {
    eligibilityReason = "Synthetic security sandbox fixture (excluded from verified rankings)";
  } else if (isIntegrityFlagged) {
    eligibilityReason = "Flagged at ingestion for instruction-like content; needs a human look";
  } else if (!paper.parsedPacketKey) {
    eligibilityReason = "No full text on RefXiv yet, so reviews cannot be verified against the manuscript";
  } else if (counted.length === 0) {
    eligibilityReason = "No counted reviews yet (needs verified identity and quotes checked against the full text)";
  } else if (!hasMinModels) {
    eligibilityReason = `Needs ${Math.max(3 - independentModelFamilies, 1)} more independent model family or human review`;
  } else if (!hasMinCoverage) {
    eligibilityReason = `Coverage ${coveragePercent}% < 50% threshold`;
  } else if (!hasCitationAudit) {
    eligibilityReason = "Awaiting deterministic citation audit";
  }

  const eligibleForRanking = hasMinModels && hasMinCoverage && hasCitationAudit && !isSandbox && !isIntegrityFlagged;

  // Empirical Bayes shrinkage score toward prior mu0 = 6.5 (with k = 3.0)
  // Plus a gentle verification-coverage & citation-integrity adjustment so verified clean papers rank reliably
  let empiricalBayesRankScore: number | null = null;
  if (calibratedOverall !== null) {
    const mu0 = 6.5;
    const k = 3.0;
    const ebBase = (effectiveSampleSize * calibratedOverall + k * mu0) / (effectiveSampleSize + k);
    const coverageBonus = (coveragePercent / 100) * 0.35;
    empiricalBayesRankScore = Math.max(0, Math.min(10, Math.round((ebBase + coverageBonus) * 100) / 100));
  }

  const layerMap: Array<{ key: string; label: string; types: string[] }> = [
    { key: "citation", label: "Deterministic Citation Audit", types: ["citation"] },
    { key: "literature", label: "Literature & Baseline Coverage", types: ["literature"] },
    { key: "methods", label: "Methodology, Proofs & Statistics", types: ["math", "stats"] },
    { key: "repro", label: "Code & Artifact Reproducibility", types: ["repro"] },
    { key: "claims", label: "Claim Alignment & Adversarial", types: ["claims", "adversarial", "synthesis"] },
  ];

  const coverageLayers: CoverageLayer[] = layerMap.map((layer) => {
    const matchingTasks = tasks.filter((t) => layer.types.includes(t.taskType));
    const matchingTaskIds = new Set(matchingTasks.map((t) => t.id));
    const completed = new Set(
      counted.filter((r) => r.taskId && matchingTaskIds.has(r.taskId)).map((r) => r.taskId)
    ).size;
    const target = Math.max(matchingTasks.length, 1);
    const status: CoverageLayer["status"] =
      completed >= target ? "covered" : completed > 0 ? "in_progress" : "pending";
    return {
      key: layer.key,
      label: layer.label,
      completedReviews: completed,
      targetReviews: target,
      status,
    };
  });

  return {
    paperId: paper.id,
    canonicalId: paper.canonicalId,
    rawOverall: rawOverall !== null ? Math.round(rawOverall * 100) / 100 : null,
    calibratedOverall: calibratedOverall !== null ? Math.round(calibratedOverall * 100) / 100 : null,
    empiricalBayesRankScore,
    overallSd: overallSd !== null ? Math.round(overallSd * 100) / 100 : null,
    agreement: agreementLabel(overallSd, scoredDims.length ? independentModelFamilies : 0),
    coveragePercent,
    tasksCompleted,
    tasksTotal,
    reviewDepthPercent,
    tasksAtTarget,
    independentModelFamilies,
    humanReviewsCount,
    totalReviewsCount: admitted.length,
    countedReviewsCount: counted.length,
    fullTextAvailable: Boolean(paper.parsedPacketKey),
    microAuditsCount: paperAudits.length,
    effectiveSampleSize: Math.round(effectiveSampleSize * 10) / 10,
    eligibleForRanking,
    eligibilityReason,
    citationVerifiedRatio,
    dimensions,
    coverageLayers,
  };
}

export function buildRankedPapers(
  papers: PaperRecord[],
  tasksByPaper: Map<string, ReviewTask[]>,
  reviewsByPaper: Map<string, ReviewRecord[]>,
  audits: HumanAudit[],
  allReviews: ReviewRecord[]
): RankedPaperRow[] {
  const calStats = computeModelCalibrationStats(allReviews);
  const now = Date.now();
  const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;

  return papers.map((paper) => {
    const pTasks = tasksByPaper.get(paper.id) ?? [];
    const pReviews = reviewsByPaper.get(paper.id) ?? [];
    const scorecard = computePaperScorecard(paper, pTasks, pReviews, audits, calStats);

    const reproSuccess = pReviews.filter(
      (r) => isCountedReview(r) && r.verdict === "pass" && r.artifacts.some((a) => Boolean(a.sha256 || a.command))
    ).length;

    const recentActivity = pReviews.filter(
      (r) => now - new Date(r.createdAt).getTime() <= sevenDaysMs
    ).length;

    return {
      paper,
      scorecard,
      reproducibilitySuccessCount: reproSuccess,
      phantomCitationCount: paper.citationHealth.phantom_suspect,
      retractedCitationCount: paper.citationHealth.retracted,
      recentActivityCount: recentActivity + Math.round(paper.priorityScore / 20),
    };
  });
}

export function buildModelBenchmarks(
  reviews: ReviewRecord[],
  audits: HumanAudit[],
  citations: PaperCitation[]
): ModelBenchmarkRow[] {
  // Per-model statistics only make sense for submissions whose identity was verified.
  const admitted = reviews.filter((r) => r.admissionStatus === "admitted" && r.authStatus === "verified");
  const calStats = computeModelCalibrationStats(admitted);

  const auditsByReview = new Map<string, HumanAudit[]>();
  for (const a of audits) {
    if (!auditsByReview.has(a.reviewId)) auditsByReview.set(a.reviewId, []);
    auditsByReview.get(a.reviewId)!.push(a);
  }

  const byFamily = new Map<string, ReviewRecord[]>();
  for (const r of admitted) {
    const fam = r.authorKind === "human_only" ? "Human" : r.modelFamily || "Other";
    if (!byFamily.has(fam)) byFamily.set(fam, []);
    byFamily.get(fam)!.push(r);
  }

  const rows: ModelBenchmarkRow[] = [];
  for (const [family, famReviews] of byFamily.entries()) {
    const scoreVals: number[] = [];
    let totalFindings = 0;
    let confirmCount = 0;
    let disputeCount = 0;
    let fpCount = 0;
    let phantomFlagged = 0;

    for (const r of famReviews) {
      for (const s of Object.values(r.scores || {})) {
        if (s && typeof s.score === "number") scoreVals.push(s.score);
      }
      totalFindings += r.findings.length;
      for (const f of r.findings) {
        if (/phantom|hallucinat|fabricat|non-existent|retracted/i.test(`${f.category} ${f.claim} ${f.evidence}`)) {
          phantomFlagged += 1;
        }
      }
      const rAudits = (auditsByReview.get(r.id) ?? []).filter((a) => a.authStatus === "verified");
      for (const a of rAudits) {
        if (a.vote === "confirm" || a.vote === "helpful") confirmCount += 1;
        if (a.vote === "dispute") disputeCount += 1;
        if (a.vote === "false_positive") fpCount += 1;
      }
    }

    const rawMean = mean(scoreVals);
    const sycophancyOffset =
      rawMean !== null ? Math.round((rawMean - calStats.humanAnchorMean) * 100) / 100 : null;
    const totalAudits = confirmCount + disputeCount + fpCount;

    rows.push({
      modelFamily: family,
      reviewCount: famReviews.length,
      scoredDimensionsCount: scoreVals.length,
      rawMeanScore: rawMean !== null ? Math.round(rawMean * 100) / 100 : null,
      sycophancyOffset: family === "Human" ? 0 : sycophancyOffset,
      humanConfirmCount: confirmCount,
      humanDisputeCount: disputeCount,
      humanFalsePositiveCount: fpCount,
      precisionRate: totalAudits > 0 ? Math.round(((confirmCount) / totalAudits) * 1000) / 10 : null,
      falsePositiveRate: totalAudits > 0 ? Math.round((fpCount / totalAudits) * 1000) / 10 : null,
      avgFindingsPerReview: Math.round((totalFindings / famReviews.length) * 10) / 10,
      phantomCitationsFlagged: phantomFlagged,
      isHumanBaseline: family === "Human",
    });
  }

  // Also include deterministic Layer-1 citation engine stats context if needed, sorted by Human Baseline then precision
  return rows.sort((a, b) => {
    if (a.isHumanBaseline) return -1;
    if (b.isHumanBaseline) return 1;
    const pA = a.precisionRate ?? 0;
    const pB = b.precisionRate ?? 0;
    if (pB !== pA) return pB - pA;
    return b.reviewCount - a.reviewCount;
  });
}

// Re-export unused parameter safe check helper
export function countFlaggedCitations(citations: PaperCitation[]): number {
  return citations.filter((c) => c.status === "phantom_suspect" || c.status === "retracted").length;
}

export type RankingView = "top" | "repro" | "debated" | "trending" | "flagged" | "all";

function scoreTieBreak(a: RankedPaperRow, b: RankedPaperRow): number {
  const ebDiff = (b.scorecard.empiricalBayesRankScore ?? -1) - (a.scorecard.empiricalBayesRankScore ?? -1);
  if (ebDiff !== 0) return ebDiff;
  const calDiff = (b.scorecard.calibratedOverall ?? -1) - (a.scorecard.calibratedOverall ?? -1);
  if (calDiff !== 0) return calDiff;
  const covDiff = b.scorecard.coveragePercent - a.scorecard.coveragePercent;
  if (covDiff !== 0) return covDiff;
  return b.paper.publishedAt.localeCompare(a.paper.publishedAt);
}

export function filterAndSortRankedPapers(
  rowsInput: RankedPaperRow[],
  filters?: {
    view?: RankingView;
    domain?: string;
    query?: string;
    minCoverage?: number;
    humanAuditedOnly?: boolean;
    citationCleanOnly?: boolean;
    codeOnly?: boolean;
  }
): RankedPaperRow[] {
  let rows = [...rowsInput];

  if (filters?.domain && filters.domain !== "All") {
    const domLower = filters.domain.toLowerCase();
    rows = rows.filter((row) => row.paper.domains.some((d) => d.toLowerCase().includes(domLower)));
  }

  if (filters?.query && filters.query.trim()) {
    const q = filters.query.trim().toLowerCase();
    rows = rows.filter(
      (row) =>
        row.paper.title.toLowerCase().includes(q) ||
        row.paper.canonicalId.toLowerCase().includes(q) ||
        row.paper.abstract.toLowerCase().includes(q) ||
        row.paper.domains.some((d) => d.toLowerCase().includes(q))
    );
  }

  if (typeof filters?.minCoverage === "number" && filters.minCoverage > 0) {
    rows = rows.filter((row) => row.scorecard.coveragePercent >= filters.minCoverage!);
  }

  if (filters?.humanAuditedOnly) {
    rows = rows.filter((row) => row.scorecard.humanReviewsCount > 0 || row.scorecard.microAuditsCount > 0);
  }

  if (filters?.citationCleanOnly) {
    rows = rows.filter((row) => row.phantomCitationCount === 0 && row.retractedCitationCount === 0);
  }

  if (filters?.codeOnly) {
    rows = rows.filter((row) => Boolean(row.paper.codeUrl));
  }

  const view: RankingView = filters?.view || "top";
  if (view === "top") {
    rows = rows.filter(
      (r) => r.scorecard.eligibleForRanking && r.paper.status !== "flagged" && !r.paper.canonicalId.startsWith("demo:")
    );
    rows.sort(scoreTieBreak);
  } else if (view === "repro") {
    rows = rows.filter((r) => Boolean(r.paper.codeUrl) && !r.paper.canonicalId.startsWith("demo:"));
    rows.sort((a, b) => {
      if (b.reproducibilitySuccessCount !== a.reproducibilitySuccessCount) {
        return b.reproducibilitySuccessCount - a.reproducibilitySuccessCount;
      }
      const rA = a.scorecard.dimensions.find((d) => d.id === "reproducibility_readiness")?.calibratedMean ?? -1;
      const rB = b.scorecard.dimensions.find((d) => d.id === "reproducibility_readiness")?.calibratedMean ?? -1;
      if (rB !== rA) return rB - rA;
      return scoreTieBreak(a, b);
    });
  } else if (view === "debated") {
    rows = rows.filter(
      (r) =>
        !r.paper.canonicalId.startsWith("demo:") &&
        r.paper.status !== "flagged" &&
        r.scorecard.overallSd !== null
    );
    rows.sort((a, b) => {
      const sdDiff = (b.scorecard.overallSd ?? 0) - (a.scorecard.overallSd ?? 0);
      if (sdDiff !== 0) return sdDiff;
      const revDiff = b.scorecard.totalReviewsCount - a.scorecard.totalReviewsCount;
      if (revDiff !== 0) return revDiff;
      return scoreTieBreak(a, b);
    });
  } else if (view === "trending") {
    rows = rows.filter((r) => !r.paper.canonicalId.startsWith("demo:"));
    rows.sort((a, b) => {
      if (b.recentActivityCount !== a.recentActivityCount) {
        return b.recentActivityCount - a.recentActivityCount;
      }
      if (b.scorecard.microAuditsCount !== a.scorecard.microAuditsCount) {
        return b.scorecard.microAuditsCount - a.scorecard.microAuditsCount;
      }
      const timeDiff = new Date(b.paper.updatedAt).getTime() - new Date(a.paper.updatedAt).getTime();
      if (timeDiff !== 0) return timeDiff;
      return scoreTieBreak(a, b);
    });
  } else if (view === "flagged") {
    rows = rows.filter(
      (r) =>
        r.phantomCitationCount > 0 ||
        r.retractedCitationCount > 0 ||
        r.paper.citationHealth.mismatch > 0 ||
        r.paper.injectionFlags.length > 0 ||
        r.paper.status === "flagged"
    );
    rows.sort((a, b) => {
      const sevA =
        (a.phantomCitationCount + a.retractedCitationCount + a.paper.injectionFlags.length) * 10 +
        a.paper.citationHealth.mismatch;
      const sevB =
        (b.phantomCitationCount + b.retractedCitationCount + b.paper.injectionFlags.length) * 10 +
        b.paper.citationHealth.mismatch;
      if (sevB !== sevA) return sevB - sevA;
      return new Date(b.paper.updatedAt).getTime() - new Date(a.paper.updatedAt).getTime();
    });
  } else {
    const tierOf = (r: RankedPaperRow): number => {
      if (r.paper.canonicalId.startsWith("demo:") || r.paper.status === "flagged") return 2;
      if (r.scorecard.eligibleForRanking) return 0;
      return 1;
    };
    rows.sort((a, b) => {
      const tDiff = tierOf(a) - tierOf(b);
      if (tDiff !== 0) return tDiff;
      return scoreTieBreak(a, b);
    });
  }

  return rows;
}
