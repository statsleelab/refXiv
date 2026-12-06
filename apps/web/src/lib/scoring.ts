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
  const admitted = reviews.filter(
    (r) => r.admissionStatus === "admitted" && (r.blindingStatus === "identity-blind" || r.authorKind === "human_only")
  );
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
  const paperReviewIds = new Set(admitted.map((r) => r.id));
  const paperAudits = audits.filter((a) => paperReviewIds.has(a.reviewId));

  // Task completion coverage (strictly separated from scientific quality)
  const completedTaskIds = new Set(
    admitted.map((r) => r.taskId).filter((id): id is string => Boolean(id))
  );
  const tasksTotal = Math.max(tasks.length, 1);
  const tasksCompleted = tasks.filter((t) => t.status === "covered" || completedTaskIds.has(t.id)).length;
  const coveragePercent = Math.round((tasksCompleted / tasksTotal) * 1000) / 10;

  const dimensions: DimensionAggregate[] = DIMENSIONS.map((dim) => {
    const eligibleEntries: Array<{
      handle: string;
      modelFamily: string;
      raw: number;
      calibrated: number;
      confidence: number;
    }> = [];
    let excludedUnblinded = 0;

    for (const r of admitted) {
      const entry = r.scores?.[dim.id];
      if (!entry || typeof entry.score !== "number") continue;

      const isBlindOrHuman = r.blindingStatus === "identity-blind" || r.authorKind === "human_only";
      if (!isBlindOrHuman) {
        excludedUnblinded += 1;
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

    // Independence protection: group by (authorHandle || modelFamily) first
    const pairGroups = new Map<string, typeof eligibleEntries>();
    for (const item of eligibleEntries) {
      const key = `${item.handle}::${item.modelFamily}`;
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
      uniqueModels: new Set(votes.map((v) => v.modelFamily)).size,
      excludedUnblinded,
    };
  });

  // Effective independence metrics across the whole paper
  const blindOrHumanReviews = admitted.filter(
    (r) => r.blindingStatus === "identity-blind" || r.authorKind === "human_only"
  );
  const independentModelFamilies = new Set(
    blindOrHumanReviews.map((r) => r.modelFamily).filter((f) => f && f !== "Human")
  ).size;
  const humanReviewsCount = admitted.filter(
    (r) => r.authorKind === "human_only" || r.authorKind === "human_ai_assisted"
  ).length;

  const effectiveSampleSize = independentModelFamilies + humanReviewsCount * 1.5 + paperAudits.length * 0.25;

  const scoredDims = dimensions.filter((d) => d.calibratedMean !== null);
  const rawOverall = mean(dimensions.filter((d) => d.rawMean !== null).map((d) => d.rawMean!));
  const calibratedOverall = mean(scoredDims.map((d) => d.calibratedMean!));
  const dimSds = scoredDims.map((d) => d.sd).filter((s): s is number => s !== null);
  const overallSd = mean(dimSds);

  const citationTotal = Math.max(paper.citationHealth.total, 0);
  const citationVerifiedRatio =
    citationTotal > 0 ? Math.round((paper.citationHealth.verified / citationTotal) * 1000) / 1000 : 1;

  // Eligibility gate for top verified leaderboard
  const hasMinModels = independentModelFamilies >= 3 || (independentModelFamilies >= 2 && humanReviewsCount >= 1);
  const hasMinCoverage = coveragePercent >= 50;
  const hasCitationAudit = citationTotal > 0 || tasks.some((t) => t.taskType === "citation" && completedTaskIds.has(t.id));

  let eligibilityReason = "Verified leaderboard eligible";
  if (!hasMinModels) {
    eligibilityReason = `Needs ${Math.max(3 - independentModelFamilies, 1)} more independent model family or human review`;
  } else if (!hasMinCoverage) {
    eligibilityReason = `Coverage ${coveragePercent}% < 50% threshold`;
  } else if (!hasCitationAudit) {
    eligibilityReason = "Awaiting deterministic citation audit";
  }

  const eligibleForRanking = hasMinModels && hasMinCoverage && hasCitationAudit;

  // Empirical Bayes shrinkage score toward prior mu0 = 6.5 (with k = 3.0)
  // Plus a gentle verification-coverage & citation-integrity adjustment so verified clean papers rank reliably
  let empiricalBayesRankScore: number | null = null;
  if (calibratedOverall !== null) {
    const mu0 = 6.5;
    const k = 3.0;
    const ebBase = (effectiveSampleSize * calibratedOverall + k * mu0) / (effectiveSampleSize + k);
    const citationPenalty =
      paper.citationHealth.phantom_suspect * 0.45 + paper.citationHealth.retracted * 0.35;
    const coverageBonus = (coveragePercent / 100) * 0.35;
    empiricalBayesRankScore = Math.max(0, Math.min(10, Math.round((ebBase + coverageBonus - citationPenalty) * 100) / 100));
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
      admitted.filter((r) => r.taskId && matchingTaskIds.has(r.taskId)).map((r) => r.taskId)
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
    independentModelFamilies,
    humanReviewsCount,
    totalReviewsCount: admitted.length,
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
      (r) => r.admissionStatus === "admitted" && r.verdict === "pass" && r.artifacts.some((a) => Boolean(a.sha256 || a.command))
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
  const admitted = reviews.filter((r) => r.admissionStatus === "admitted");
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
      const rAudits = auditsByReview.get(r.id) ?? [];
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
