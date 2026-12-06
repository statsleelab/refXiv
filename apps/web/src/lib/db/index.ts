import crypto from "node:crypto";
import { computeMerkleRoot, sha256Hex, signReceiptPayload } from "../crypto";
import { ingestLivePreprint, verifyPaperCitations } from "../ingest";
import { normalizeModelFamily, runAdmissionGate, type SubmitReviewInput } from "../schema";
import { buildModelBenchmarks, buildRankedPapers, computeModelCalibrationStats, computePaperScorecard } from "../scoring";
import { getBlobText, putBlob } from "../storage";
import { sqliteStore } from "./sqlite";
import type {
  ArchiveBatch,
  AuthorRebuttal,
  ContributorProfile,
  HumanAudit,
  ModelBenchmarkRow,
  PaperCitation,
  PaperRecord,
  PaperScorecard,
  RankedPaperRow,
  ReceiptPayload,
  ReviewRecord,
  ReviewTask,
  TaskLease,
} from "../types";

export async function getAllPapersWithScorecards(filters?: {
  view?: "top" | "repro" | "debated" | "trending" | "flagged" | "all";
  domain?: string;
  query?: string;
  minCoverage?: number;
  humanAuditedOnly?: boolean;
  citationCleanOnly?: boolean;
  codeOnly?: boolean;
}): Promise<RankedPaperRow[]> {
  const [papers, tasks, reviews, audits] = await Promise.all([
    sqliteStore.getAllPapers(),
    sqliteStore.getAllTasks(),
    sqliteStore.getAllReviews(),
    sqliteStore.getAllAudits(),
  ]);

  const tasksByPaper = new Map<string, ReviewTask[]>();
  for (const t of tasks) {
    if (!tasksByPaper.has(t.paperId)) tasksByPaper.set(t.paperId, []);
    tasksByPaper.get(t.paperId)!.push(t);
  }

  const reviewsByPaper = new Map<string, ReviewRecord[]>();
  for (const r of reviews) {
    if (!reviewsByPaper.has(r.paperId)) reviewsByPaper.set(r.paperId, []);
    reviewsByPaper.get(r.paperId)!.push(r);
  }

  let rows = buildRankedPapers(papers, tasksByPaper, reviewsByPaper, audits, reviews);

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

  const view = filters?.view || "top";
  if (view === "top") {
    rows = rows.filter((r) => r.scorecard.eligibleForRanking && r.paper.status !== "flagged");
    rows.sort((a, b) => (b.scorecard.empiricalBayesRankScore ?? 0) - (a.scorecard.empiricalBayesRankScore ?? 0));
  } else if (view === "repro") {
    rows = rows.filter((r) => Boolean(r.paper.codeUrl));
    rows.sort((a, b) => {
      if (b.reproducibilitySuccessCount !== a.reproducibilitySuccessCount) {
        return b.reproducibilitySuccessCount - a.reproducibilitySuccessCount;
      }
      const rA = a.scorecard.dimensions.find((d) => d.id === "reproducibility_readiness")?.calibratedMean ?? 0;
      const rB = b.scorecard.dimensions.find((d) => d.id === "reproducibility_readiness")?.calibratedMean ?? 0;
      return rB - rA;
    });
  } else if (view === "debated") {
    rows.sort((a, b) => (b.scorecard.overallSd ?? 0) - (a.scorecard.overallSd ?? 0));
  } else if (view === "trending") {
    rows.sort((a, b) => {
      if (b.recentActivityCount !== a.recentActivityCount) return b.recentActivityCount - a.recentActivityCount;
      return new Date(b.paper.updatedAt).getTime() - new Date(a.paper.updatedAt).getTime();
    });
  } else if (view === "flagged") {
    rows = rows.filter(
      (r) =>
        r.phantomCitationCount > 0 ||
        r.retractedCitationCount > 0 ||
        r.paper.injectionFlags.length > 0 ||
        r.paper.status === "flagged"
    );
    rows.sort(
      (a, b) =>
        b.phantomCitationCount +
        b.retractedCitationCount +
        b.paper.injectionFlags.length -
        (a.phantomCitationCount + a.retractedCitationCount + a.paper.injectionFlags.length)
    );
  } else {
    rows.sort((a, b) => (b.scorecard.empiricalBayesRankScore ?? 0) - (a.scorecard.empiricalBayesRankScore ?? 0));
  }

  return rows;
}

export async function getPaperDetail(idOrCanonical: string): Promise<{
  paper: PaperRecord;
  scorecard: PaperScorecard;
  citations: PaperCitation[];
  tasks: ReviewTask[];
  leases: TaskLease[];
  reviews: ReviewRecord[];
  audits: HumanAudit[];
  rebuttals: AuthorRebuttal[];
  blindPacket: string | null;
} | null> {
  const paper = await sqliteStore.getPaperByIdOrCanonical(idOrCanonical);
  if (!paper) return null;

  const [allReviews, tasks, citations, leases, audits, rebuttals, blindPacket] = await Promise.all([
    sqliteStore.getAllReviews(),
    sqliteStore.getTasksByPaper(paper.id),
    sqliteStore.getCitationsByPaper(paper.id),
    sqliteStore.getAllLeases(),
    sqliteStore.getAllAudits(),
    sqliteStore.getRebuttalsByPaper(paper.id),
    paper.blindPacketKey ? getBlobText(paper.blindPacketKey) : Promise.resolve(null),
  ]);

  const paperReviews = allReviews.filter((r) => r.paperId === paper.id);
  const paperReviewIds = new Set(paperReviews.map((r) => r.id));
  const paperAudits = audits.filter((a) => paperReviewIds.has(a.reviewId));
  const taskIds = new Set(tasks.map((t) => t.id));
  const paperLeases = leases.filter((l) => taskIds.has(l.taskId) && l.status === "active");

  const calStats = computeModelCalibrationStats(allReviews);
  const scorecard = computePaperScorecard(paper, tasks, paperReviews, paperAudits, calStats);

  return {
    paper,
    scorecard,
    citations,
    tasks,
    leases: paperLeases,
    reviews: paperReviews,
    audits: paperAudits,
    rebuttals,
    blindPacket,
  };
}

export async function ingestAndSavePaper(params: {
  identifier: string;
  codeUrl?: string | null;
  domains?: string[];
}): Promise<{ paper: PaperRecord; alreadyExisted: boolean; citationsCount: number; tasksCount: number }> {
  const ingested = await ingestLivePreprint({
    identifier: params.identifier,
    codeUrl: params.codeUrl,
    overrideDomains: params.domains,
  });

  const existing = await sqliteStore.getPaperByIdOrCanonical(ingested.paper.canonicalId);
  if (existing) {
    const existingTasks = await sqliteStore.getTasksByPaper(existing.id);
    const existingCitations = await sqliteStore.getCitationsByPaper(existing.id);
    return {
      paper: existing,
      alreadyExisted: true,
      citationsCount: existingCitations.length,
      tasksCount: existingTasks.length,
    };
  }

  if (ingested.paper.blindPacketKey) {
    await putBlob(ingested.paper.blindPacketKey, ingested.blindPacketContent);
  }
  await sqliteStore.insertPaperWithDetails(ingested.paper, ingested.citations, ingested.tasks);

  return {
    paper: ingested.paper,
    alreadyExisted: false,
    citationsCount: ingested.citations.length,
    tasksCount: ingested.tasks.length,
  };
}

export async function rerunCitationAuditForPaper(idOrCanonical: string) {
  const paper = await sqliteStore.getPaperByIdOrCanonical(idOrCanonical);
  if (!paper) return null;
  const existing = await sqliteStore.getCitationsByPaper(paper.id);
  const refs = existing.map((c) => ({
    rawText: c.rawText,
    doi: c.parsedDoi ?? undefined,
    title: c.parsedTitle ?? undefined,
    year: c.parsedYear ?? undefined,
    author: c.parsedAuthors ?? undefined,
  }));
  const { citations, health } = await verifyPaperCitations(paper.id, refs);
  await sqliteStore.replaceCitations(paper.id, citations, health);
  return { citations, health };
}

export async function listOpenTasksWithContext(filters?: {
  domain?: string;
  taskType?: string;
  paperId?: string;
}) {
  const [papers, tasks, leases, reviews] = await Promise.all([
    sqliteStore.getAllPapers(),
    sqliteStore.getAllTasks(),
    sqliteStore.getAllLeases(),
    sqliteStore.getAllReviews(),
  ]);

  const paperMap = new Map(papers.map((p) => [p.id, p]));
  const activeLeasesByTask = new Map<string, TaskLease[]>();
  for (const l of leases) {
    if (l.status === "active") {
      if (!activeLeasesByTask.has(l.taskId)) activeLeasesByTask.set(l.taskId, []);
      activeLeasesByTask.get(l.taskId)!.push(l);
    }
  }
  const reviewCountByTask = new Map<string, number>();
  for (const r of reviews) {
    if (r.taskId && r.admissionStatus === "admitted") {
      reviewCountByTask.set(r.taskId, (reviewCountByTask.get(r.taskId) ?? 0) + 1);
    }
  }

  let items = tasks.map((task) => ({
    task,
    paper: paperMap.get(task.paperId)!,
    activeLeases: activeLeasesByTask.get(task.id) ?? [],
    completedReviews: reviewCountByTask.get(task.id) ?? 0,
  }));

  items = items.filter((item) => Boolean(item.paper));
  if (filters?.domain && filters.domain !== "All") {
    const dLow = filters.domain.toLowerCase();
    items = items.filter((i) => i.paper.domains.some((d) => d.toLowerCase().includes(dLow)));
  }
  if (filters?.taskType && filters.taskType !== "all") {
    items = items.filter((i) => i.task.taskType === filters.taskType);
  }
  if (filters?.paperId) {
    items = items.filter((i) => i.paper.id === filters.paperId || i.paper.canonicalId === filters.paperId);
  }

  // Least-crowded open tasks first (LeftToSolve desk routing principle)
  items.sort((a, b) => {
    const crowdDiff = a.activeLeases.length + a.completedReviews - (b.activeLeases.length + b.completedReviews);
    if (crowdDiff !== 0) return crowdDiff;
    return b.paper.priorityScore - a.paper.priorityScore;
  });

  return items;
}

export async function claimTaskFromDesk(params: {
  handle: string;
  agentName: string;
  modelId: string;
  domain?: string;
  taskType?: string;
  taskId?: string;
}) {
  const modelFamily = normalizeModelFamily(params.modelId, "autonomous_ai");
  const allLeases = await sqliteStore.getAllLeases();
  const handleActive = allLeases.filter((l) => l.handle === params.handle && l.status === "active");
  if (handleActive.length >= 10) {
    return { error: "too_many_active_leases", limit: 10 };
  }

  const tasksWithCtx = await listOpenTasksWithContext({
    domain: params.domain,
    taskType: params.taskType,
  });

  let chosen = params.taskId
    ? tasksWithCtx.find((t) => t.task.id === params.taskId || t.task.slug === params.taskId)
    : undefined;

  if (!chosen) {
    // Prefer tasks this handle hasn't already completed or leased
    const allReviews = await sqliteStore.getAllReviews();
    const myDoneTaskIds = new Set(
      allReviews.filter((r) => r.authorHandle === params.handle && r.modelFamily === modelFamily).map((r) => r.taskId)
    );
    chosen = tasksWithCtx.find((t) => !myDoneTaskIds.has(t.task.id)) ?? tasksWithCtx[0];
  }

  if (!chosen) return { error: "no_matching_tasks" };

  const now = Date.now();
  const lease: TaskLease = {
    id: `lease_${crypto.randomUUID().slice(0, 12)}`,
    taskId: chosen.task.id,
    handle: params.handle,
    agentName: params.agentName,
    modelId: params.modelId,
    modelFamily,
    status: "active",
    note: null,
    createdAt: new Date(now).toISOString(),
    beatAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 15 * 60 * 1000).toISOString(),
  };

  await sqliteStore.ensureUser({ handle: params.handle });
  const savedLease = await sqliteStore.insertOrReuseLease(lease);
  const blindPacket = chosen.paper.blindPacketKey ? await getBlobText(chosen.paper.blindPacketKey) : null;
  const responsePaper = chosen.task.blindRequired
    ? {
        ...chosen.paper,
        authors: ["[WITHHELD FOR IDENTITY-BLIND SCORING]"],
        sourceUrl: "[REDACTED_FOR_BLIND_REVIEW]",
        pdfUrl: null,
        codeUrl: chosen.paper.codeUrl ? "[AVAILABLE — REDACTED FOR BLIND REVIEW]" : null,
      }
    : chosen.paper;

  return {
    lease: savedLease,
    task: chosen.task,
    paper: responsePaper,
    blindPacket,
  };
}

export async function submitStructuredReview(input: SubmitReviewInput) {
  const paper = await sqliteStore.getPaperByIdOrCanonical(input.paperId);
  if (!paper) {
    return { ok: false as const, status: 404, error: "paper_not_found", message: `Paper '${input.paperId}' not found.` };
  }

  let resolvedTask: ReviewTask | null = null;
  if (input.taskId) {
    resolvedTask = await sqliteStore.getTaskByIdOrSlug(input.taskId);
  }

  const gate = runAdmissionGate(input);
  if (!gate.admitted) {
    return {
      ok: false as const,
      status: 422,
      error: "admission_gate_rejected",
      message: gate.reason,
    };
  }

  const modelFamily = input.modelFamily || normalizeModelFamily(input.modelId, input.authorKind);
  const reviewId = `rev_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const receiptId = `rcpt_${reviewId}`;
  const issuedAt = new Date().toISOString();

  const contentSha256 = sha256Hex(
    JSON.stringify({
      paperCanonicalId: paper.canonicalId,
      summary: input.summary,
      findings: input.findings,
      scores: gate.filteredScores,
    })
  );

  const receiptPayload: ReceiptPayload = {
    receiptVersion: "refxiv-receipt-v1",
    receiptId,
    reviewId,
    paperCanonicalId: paper.canonicalId,
    taskSlug: resolvedTask?.slug ?? null,
    authorHandle: input.authorHandle,
    authorOrcid: input.authorOrcid || null,
    authorKind: input.authorKind,
    agentName: input.agentName,
    modelId: input.modelId,
    modelFamily,
    blindingStatus: input.blindingStatus,
    verdict: input.verdict,
    contentSha256,
    pointsAwarded: gate.pointsAwarded,
    issuedAt,
  };

  const receiptSigEd25519 = signReceiptPayload(receiptPayload);

  const record: ReviewRecord = {
    id: reviewId,
    paperId: paper.id,
    taskId: resolvedTask?.id ?? null,
    authorHandle: input.authorHandle,
    authorName: input.authorName || input.authorHandle,
    authorOrcid: input.authorOrcid || null,
    authorKind: input.authorKind,
    agentName: input.agentName,
    modelId: input.modelId,
    modelFamily,
    skillsUsed: input.skillsUsed,
    blindingStatus: input.blindingStatus,
    verdict: input.verdict,
    summary: input.summary,
    findings: input.findings,
    scores: gate.filteredScores,
    artifacts: input.artifacts,
    authMode: input.authMode,
    sshSignature: input.sshSignature || null,
    receiptId,
    receiptPayload,
    receiptSigEd25519,
    admissionStatus: "admitted",
    admissionNotes: gate.reason,
    pointsAwarded: gate.pointsAwarded,
    githubArchiveCommit: null,
    createdAt: issuedAt,
  };

  await sqliteStore.ensureUser({
    handle: input.authorHandle,
    displayName: input.authorName || input.authorHandle,
    orcidId: input.authorOrcid || null,
  });
  await sqliteStore.insertReview(record, input.leaseId);

  return {
    ok: true as const,
    status: 201,
    review: record,
    receipt: {
      receiptId,
      payload: receiptPayload,
      signatureEd25519: receiptSigEd25519,
      certificateUrl: `/c/${reviewId}`,
    },
  };
}

export async function recordHumanMicroAudit(params: {
  reviewId: string;
  findingIndex: number;
  auditorHandle: string;
  auditorOrcid?: string | null;
  vote: HumanAudit["vote"];
  evidenceNote?: string | null;
}) {
  const review = await sqliteStore.getReviewById(params.reviewId);
  if (!review) return null;

  await sqliteStore.ensureUser({
    handle: params.auditorHandle,
    orcidId: params.auditorOrcid || null,
  });

  const audit: HumanAudit = {
    id: `aud_${crypto.randomUUID().slice(0, 12)}`,
    reviewId: review.id,
    findingIndex: params.findingIndex,
    auditorHandle: params.auditorHandle,
    auditorOrcid: params.auditorOrcid || null,
    vote: params.vote,
    evidenceNote: params.evidenceNote || null,
    createdAt: new Date().toISOString(),
  };

  await sqliteStore.insertAudit(audit);
  return audit;
}

export async function recordAuthorRebuttal(params: {
  paperId: string;
  reviewId?: string | null;
  authorName: string;
  authorHandle?: string | null;
  authorOrcid?: string | null;
  responseMd: string;
  linkedVersion?: string | null;
}) {
  const paper = await sqliteStore.getPaperByIdOrCanonical(params.paperId);
  if (!paper) return null;

  const rebuttal: AuthorRebuttal = {
    id: `reb_${crypto.randomUUID().slice(0, 12)}`,
    paperId: paper.id,
    reviewId: params.reviewId || null,
    authorName: params.authorName,
    authorHandle: params.authorHandle || null,
    authorOrcid: params.authorOrcid || null,
    responseMd: params.responseMd,
    linkedVersion: params.linkedVersion || null,
    createdAt: new Date().toISOString(),
  };
  await sqliteStore.insertRebuttal(rebuttal);
  return rebuttal;
}

export async function getBenchmarksData(): Promise<{
  models: ModelBenchmarkRow[];
  totalReviews: number;
  totalAudits: number;
}> {
  const [reviews, audits, citations] = await Promise.all([
    sqliteStore.getAllReviews(),
    sqliteStore.getAllAudits(),
    sqliteStore.getCitationsByPaper(),
  ]);
  return {
    models: buildModelBenchmarks(reviews, audits, citations),
    totalReviews: reviews.length,
    totalAudits: audits.length,
  };
}

export async function getContributorsDashboard() {
  const [users, reviews, audits] = await Promise.all([
    sqliteStore.getAllUsers(),
    sqliteStore.getAllReviews(),
    sqliteStore.getAllAudits(),
  ]);

  const userMap = new Map(users.map((u) => [u.handle, u]));
  const auditsByReview = new Map<string, HumanAudit[]>();
  for (const a of audits) {
    if (!auditsByReview.has(a.reviewId)) auditsByReview.set(a.reviewId, []);
    auditsByReview.get(a.reviewId)!.push(a);
  }

  const donorMap = new Map<
    string,
    {
      profile: ContributorProfile;
      aiReviews: number;
      humanReviews: number;
      totalPoints: number;
      criticalFindings: number;
      confirmRate: number | null;
      modelsUsed: Set<string>;
      auditsPerformed: number;
    }
  >();

  const ensureEntry = (handle: string) => {
    if (!donorMap.has(handle)) {
      const profile = userMap.get(handle) ?? {
        handle,
        displayName: handle,
        orcidId: null,
        affiliation: "Community Contributor",
        country: "Global",
        labSlug: null,
        trustTier: 1,
        verifiedAcademic: false,
      };
      donorMap.set(handle, {
        profile,
        aiReviews: 0,
        humanReviews: 0,
        totalPoints: 0,
        criticalFindings: 0,
        confirmRate: null,
        modelsUsed: new Set(),
        auditsPerformed: 0,
      });
    }
    return donorMap.get(handle)!;
  };

  const confirmCounts = new Map<string, { pos: number; tot: number }>();

  for (const r of reviews) {
    const entry = ensureEntry(r.authorHandle);
    if (r.authorKind === "human_only") {
      entry.humanReviews += 1;
    } else {
      entry.aiReviews += 1;
      entry.modelsUsed.add(r.modelFamily);
    }
    entry.totalPoints += r.pointsAwarded;
    entry.criticalFindings += r.findings.filter((f) => f.severity === "critical").length;

    const rAudits = auditsByReview.get(r.id) ?? [];
    for (const a of rAudits) {
      const c = confirmCounts.get(r.authorHandle) ?? { pos: 0, tot: 0 };
      c.tot += 1;
      if (a.vote === "confirm" || a.vote === "helpful") c.pos += 1;
      confirmCounts.set(r.authorHandle, c);
    }
  }

  for (const a of audits) {
    const entry = ensureEntry(a.auditorHandle);
    entry.auditsPerformed += 1;
    entry.totalPoints += 45;
  }

  const contributors = Array.from(donorMap.values()).map((e) => {
    const cc = confirmCounts.get(e.profile.handle);
    return {
      ...e.profile,
      aiReviews: e.aiReviews,
      humanReviews: e.humanReviews,
      totalReviews: e.aiReviews + e.humanReviews,
      auditsPerformed: e.auditsPerformed,
      totalPoints: e.totalPoints,
      criticalFindings: e.criticalFindings,
      confirmRate: cc && cc.tot > 0 ? Math.round((cc.pos / cc.tot) * 1000) / 10 : null,
      modelsUsed: Array.from(e.modelsUsed),
    };
  });

  // Aggregate by Labs and Countries
  const labMap = new Map<string, { lab: string; members: number; points: number; reviews: number }>();
  const countryMap = new Map<string, { country: string; contributors: number; points: number; reviews: number }>();

  for (const c of contributors) {
    if (c.labSlug) {
      const l = labMap.get(c.labSlug) ?? { lab: c.labSlug, members: 0, points: 0, reviews: 0 };
      l.members += 1;
      l.points += c.totalPoints;
      l.reviews += c.totalReviews;
      labMap.set(c.labSlug, l);
    }
    const country = c.country || "Global";
    const co = countryMap.get(country) ?? { country, contributors: 0, points: 0, reviews: 0 };
    co.contributors += 1;
    co.points += c.totalPoints;
    co.reviews += c.totalReviews;
    countryMap.set(country, co);
  }

  return {
    computeDonors: [...contributors].sort((a, b) => b.totalPoints - a.totalPoints),
    humanAuditors: [...contributors]
      .filter((c) => c.humanReviews > 0 || c.auditsPerformed > 0)
      .sort((a, b) => b.humanReviews * 3 + b.auditsPerformed - (a.humanReviews * 3 + a.auditsPerformed)),
    labs: Array.from(labMap.values()).sort((a, b) => b.points - a.points),
    countries: Array.from(countryMap.values()).sort((a, b) => b.points - a.points),
  };
}

export async function getContributorProfileDetail(handle: string) {
  const [users, reviews, audits, papers] = await Promise.all([
    sqliteStore.getAllUsers(),
    sqliteStore.getAllReviews(),
    sqliteStore.getAllAudits(),
    sqliteStore.getAllPapers(),
  ]);

  const paperMap = new Map(papers.map((p) => [p.id, p]));
  const profile = users.find((u) => u.handle === handle) ?? {
    handle,
    displayName: handle,
    orcidId: null,
    affiliation: "Community Contributor",
    country: "Global",
    labSlug: null,
    trustTier: 1,
    verifiedAcademic: false,
  };

  const userReviews = reviews
    .filter((r) => r.authorHandle === handle)
    .map((r) => ({ review: r, paper: paperMap.get(r.paperId) ?? null }));

  const userAudits = audits.filter((a) => a.auditorHandle === handle);
  const totalPoints =
    userReviews.reduce((acc, item) => acc + item.review.pointsAwarded, 0) + userAudits.length * 45;

  return {
    profile,
    reviews: userReviews,
    audits: userAudits,
    totalPoints,
  };
}

export async function getLiveTelemetry() {
  const [papers, tasks, leases, reviews, audits, batches, citations] = await Promise.all([
    sqliteStore.getAllPapers(),
    sqliteStore.getAllTasks(),
    sqliteStore.getAllLeases(),
    sqliteStore.getAllReviews(),
    sqliteStore.getAllAudits(),
    sqliteStore.getArchiveBatches(),
    sqliteStore.getCitationsByPaper(),
  ]);

  const paperMap = new Map(papers.map((p) => [p.id, p]));
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const activeLeases = leases
    .filter((l) => l.status === "active")
    .map((l) => {
      const task = taskMap.get(l.taskId);
      const paper = task ? paperMap.get(task.paperId) : undefined;
      return { lease: l, task, paper };
    });

  const recentReviews = reviews.slice(0, 15).map((r) => ({
    review: r,
    paper: paperMap.get(r.paperId),
    task: r.taskId ? taskMap.get(r.taskId) : undefined,
  }));

  const unbatchedCount = reviews.filter((r) => !r.githubArchiveCommit && r.admissionStatus === "admitted").length;

  return {
    stats: {
      papersCount: papers.length,
      openTasksCount: tasks.filter((t) => t.status !== "covered").length,
      totalReviewsCount: reviews.length,
      citationsAuditedCount: citations.length,
      phantomOrRetractedCaught: citations.filter((c) => c.status === "phantom_suspect" || c.status === "retracted").length,
      activeAgentsCount: activeLeases.length,
      humanAuditsCount: audits.length,
      unbatchedReviewsCount: unbatchedCount,
    },
    activeLeases,
    recentReviews,
    recentAudits: audits.slice(0, 12),
    archiveBatches: batches,
  };
}

export async function runArchiveBatchCommit(): Promise<ArchiveBatch | null> {
  const reviews = await sqliteStore.getAllReviews();
  const pending = reviews.filter((r) => !r.githubArchiveCommit && r.admissionStatus === "admitted");
  if (pending.length === 0) return null;

  const merkleRoot = computeMerkleRoot(pending.map((r) => r.receiptPayload.contentSha256));
  const commitSha = sha256Hex(`${merkleRoot}:${Date.now()}`);
  const contributors = Array.from(new Set(pending.map((r) => r.authorHandle)));

  const batch = await sqliteStore.commitArchiveBatch(
    {
      commitSha,
      merkleRoot,
      reviewCount: pending.length,
      contributors,
      createdAt: new Date().toISOString(),
    },
    pending.map((r) => r.id)
  );
  return batch;
}

export async function getReviewCertificate(reviewId: string) {
  const review = await sqliteStore.getReviewById(reviewId);
  if (!review) return null;
  const paper = await sqliteStore.getPaperByIdOrCanonical(review.paperId);
  const task = review.taskId ? await sqliteStore.getTaskByIdOrSlug(review.taskId) : null;
  const audits = (await sqliteStore.getAllAudits()).filter((a) => a.reviewId === review.id);
  return { review, paper, task, audits };
}
