import crypto from "node:crypto";
import { hashSecret, isAuthRequired, type AuthContext } from "../auth";
import { computeMerkleRoot, sha256Hex, signReceiptPayload } from "../crypto";
import {
  extractReferenceIds,
  manuscriptFromBytes,
  renderManuscriptDocument,
  stripIdentityBlocks,
  verifyQuotes,
  MAX_MANUSCRIPT_CHARS,
  type ManuscriptText,
} from "../fulltext";
import {
  canonicalIdCandidates,
  ingestLivePreprint,
  normalizePreprintIdentifier,
  scanForPromptInjection,
  verifyPaperCitations,
} from "../ingest";
import { fullTextIsPublic, licenseAllowsRedistribution, licenseLabel, normalizeLicense } from "../license";
import { normalizeModelFamily, runAdmissionGate, type SubmitReviewInput } from "../schema";
import {
  AUDIT_POINTS,
  buildModelBenchmarks,
  buildRankedPapers,
  computeModelCalibrationStats,
  computePaperScorecard,
  computeReviewPoints,
  filterAndSortRankedPapers,
  isCountedReview,
  whyNotCounted,
} from "../scoring";
import { getBlobText, putBlob } from "../storage";
import { sqliteStore, type ManuscriptUploadRecord } from "./sqlite";
import type {
  ArchiveBatch,
  AuthStatus,
  AuthorRebuttal,
  ContributorProfile,
  EvidenceLevel,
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

/** Points are derived from human confirmations at read time; the stored column is always 0 for new reviews. */
/**
 * Rankings, benchmarks and the contributor board are computed from every review and audit. They
 * are computed once per state of the database and reused until something is written (or for at
 * most 30 seconds, because a few of them depend on the clock).
 */
const viewCache = new Map<string, { version: number; at: number; value: unknown }>();
const VIEW_TTL_MS = 30_000;

async function cachedView<T>(key: string, compute: () => Promise<T>): Promise<T> {
  const version = await sqliteStore.dataVersion();
  const hit = viewCache.get(key);
  if (hit && hit.version === version && Date.now() - hit.at < VIEW_TTL_MS) return hit.value as T;
  const value = await compute();
  // Reading can expire leases, which is itself a write; key the result by the state after it.
  viewCache.set(key, { version: await sqliteStore.dataVersion(), at: Date.now(), value });
  return value;
}

function withEarnedPoints(reviews: ReviewRecord[], audits: HumanAudit[]): ReviewRecord[] {
  const byReview = new Map<string, HumanAudit[]>();
  for (const a of audits) {
    if (!byReview.has(a.reviewId)) byReview.set(a.reviewId, []);
    byReview.get(a.reviewId)!.push(a);
  }
  return reviews.map((r) => ({ ...r, pointsAwarded: computeReviewPoints(r, byReview.get(r.id) ?? []).points }));
}

// ---------------------------------------------------------------------------------------------
// Manuscript full text
// ---------------------------------------------------------------------------------------------

export async function getManuscript(paper: PaperRecord): Promise<ManuscriptText | null> {
  if (!paper.parsedPacketKey) return null;
  const raw = await getBlobText(paper.parsedPacketKey);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ManuscriptText;
    return typeof parsed.text === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export async function getManuscriptDocument(idOrCanonical: string): Promise<
  { status: "ok"; body: string; paper: PaperRecord } | { status: "not_found" } | { status: "no_full_text"; paper: PaperRecord }
> {
  const paper = await sqliteStore.getPaperByIdOrCanonical(idOrCanonical);
  if (!paper) return { status: "not_found" };
  const ms = await getManuscript(paper);
  if (!ms) return { status: "no_full_text", paper };
  return {
    status: "ok",
    paper,
    body: renderManuscriptDocument({
      canonicalId: paper.canonicalId,
      title: paper.title,
      source: ms.source,
      text: ms.text,
      references: ms.references,
      licenseNote: licenseAllowsRedistribution(paper.license)
        ? `${licenseLabel(paper.license)}. Source: ${paper.sourceUrl}`
        : `${licenseLabel(paper.license)}. Shown to signed-in reviewers for the purpose of review only; do not redistribute. Source: ${paper.sourceUrl}`,
    }),
  };
}

type ManuscriptFailure = { ok: false; status: number; error: string; message: string };

/** Converts an uploaded file and checks that it is this paper. Nothing is stored here. */
async function convertUpload(
  paper: PaperRecord,
  bytes: Uint8Array,
  contentType: string,
  source: string
): Promise<{ ok: true; ms: ManuscriptText; flags: PaperRecord["injectionFlags"] } | ManuscriptFailure> {
  const converted = await manuscriptFromBytes(bytes, contentType);
  if (!converted || converted.text.length < 4000) {
    return {
      ok: false,
      status: 422,
      error: "manuscript_unreadable",
      message: "Could not extract at least 4,000 characters of text. Upload the PDF, JATS XML, or plain text of the manuscript.",
    };
  }
  // The upload must be this paper: the stored abstract has to appear in it (loosely).
  const norm = (t: string) => t.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const probe = norm(paper.abstract).slice(40, 160);
  if (probe.length >= 80 && !norm(converted.text).includes(probe)) {
    return {
      ok: false,
      status: 422,
      error: "manuscript_mismatch",
      message: "The uploaded text does not contain this paper's abstract, so it was not accepted.",
    };
  }
  const scan = scanForPromptInjection(stripIdentityBlocks(converted.text).slice(0, MAX_MANUSCRIPT_CHARS), "full text");
  return {
    ok: true,
    ms: { text: scan.sanitizedText, references: converted.references.slice(0, 600), source },
    flags: scan.flags.filter((f) => !f.pattern.startsWith("Zero-width")).map((f) => ({ ...f, severity: "warning" as const })),
  };
}

function manuscriptKey(paper: PaperRecord): string {
  return `manuscript/${paper.canonicalId.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`;
}

/** Makes `ms` the paper's full text, audits its references if none were on file, and re-checks reviews. */
async function installManuscript(
  paper: PaperRecord,
  ms: ManuscriptText,
  flags: PaperRecord["injectionFlags"]
): Promise<{ paper: PaperRecord; recheck: ReviewRecheck }> {
  const key = manuscriptKey(paper);
  await putBlob(key, JSON.stringify(ms));
  // Body flags from an earlier text describe that text, so they are replaced, not accumulated.
  const kept = paper.injectionFlags.filter((f) => f.location !== "full text");
  await sqliteStore.setPaperFullText(paper.id, key, ms.source, ms.text.length, [...kept, ...flags]);

  const existing = await sqliteStore.getCitationsByPaper(paper.id);
  if (existing.length === 0 && ms.references.length > 0) {
    const { citations, health } = await verifyPaperCitations(
      paper.id,
      ms.references.map((raw) => ({ rawText: raw, ...extractReferenceIds(raw), doiReliable: false }))
    );
    await sqliteStore.replaceCitations(paper.id, citations, health);
  }
  const updated = (await sqliteStore.getPaperByIdOrCanonical(paper.id))!;
  return { paper: updated, recheck: await recheckReviewsAgainstManuscript(updated) };
}

export interface ReviewRecheck {
  checked: number;
  nowVerified: string[];
  noLongerVerified: string[];
}

/**
 * Quotes are proof of reading only against the text RefXiv currently serves. Whenever that text
 * appears, changes or is removed, every review of the paper is checked again: reviews whose quotes
 * are no longer found stop counting, and reviews written before the text arrived start counting if
 * their quotes are in it. The signed receipt keeps what was true when the review was submitted.
 */
export async function recheckReviewsAgainstManuscript(paper: PaperRecord): Promise<ReviewRecheck> {
  const manuscript = await getManuscript(paper);
  const reviews = await sqliteStore.getReviewsByPaper(paper.id);
  const out: ReviewRecheck = { checked: 0, nowVerified: [], noLongerVerified: [] };
  const today = new Date().toISOString().slice(0, 10);
  for (const r of reviews) {
    out.checked += 1;
    const check = verifyQuotes(manuscript?.text ?? null, paper.abstract, r.findings);
    const level: EvidenceLevel = !manuscript ? "no_full_text" : check.grounded ? "full_text_verified" : "abstract_only";
    const same = level === r.evidenceLevel && r.findings.every((f, i) => Boolean(f.quoteVerified) === check.verified[i]);
    if (same) continue;
    const was = r.evidenceLevel === "full_text_verified";
    const is = level === "full_text_verified";
    if (was && !is) out.noLongerVerified.push(r.id);
    if (!was && is) out.nowVerified.push(r.id);
    const note = !manuscript
      ? `Re-checked ${today}: RefXiv no longer holds full text for this paper, so the quotes cannot be checked.`
      : `Re-checked ${today} against the manuscript text now on RefXiv: ${check.verifiedCount} of ${check.required} required quotes found.`;
    await sqliteStore.updateReviewEvidence(
      r.id,
      r.findings.map((f, i) => ({ ...f, quoteVerified: check.verified[i] })),
      level,
      check.verifiedCount,
      [r.admissionNotes, note].filter(Boolean).join(" ")
    );
  }
  await sqliteStore.syncTaskCoverage(paper.id);
  return out;
}

/**
 * A signed-in contributor can supply the manuscript (PDF, JATS XML, HTML or plain text) for a paper
 * whose publisher does not serve full text to automated clients. Because quotes are checked against
 * this text, an upload from a contributor is only held: it is not served and nothing is verified
 * against it until the operator has compared it with the source and approved it. The operator's own
 * upload takes effect at once and may replace existing text.
 */
export async function saveUploadedManuscript(params: {
  paperId: string;
  bytes: Uint8Array;
  contentType: string;
  uploaderHandle: string;
  operator?: boolean;
}): Promise<
  | { ok: true; pending: false; paper: PaperRecord; chars: number; references: number; recheck: ReviewRecheck }
  | { ok: true; pending: true; paper: PaperRecord; chars: number; references: number; uploadId: string }
  | ManuscriptFailure
> {
  const paper = await sqliteStore.getPaperByIdOrCanonical(params.paperId);
  if (!paper) return { ok: false, status: 404, error: "paper_not_found", message: "Paper not found." };

  if (params.operator) {
    const converted = await convertUpload(paper, params.bytes, params.contentType, "upload:operator");
    if (!converted.ok) return converted;
    const done = await installManuscript(paper, converted.ms, converted.flags);
    return { ok: true, pending: false, paper: done.paper, chars: converted.ms.text.length, references: converted.ms.references.length, recheck: done.recheck };
  }

  if (paper.parsedPacketKey) {
    return { ok: false, status: 409, error: "full_text_exists", message: "This paper already has full text on RefXiv. Only the operator can replace it." };
  }
  if (await sqliteStore.getPendingManuscriptUpload(paper.id)) {
    return { ok: false, status: 409, error: "upload_pending", message: "An upload for this paper is already waiting for the operator's check." };
  }
  const converted = await convertUpload(paper, params.bytes, params.contentType, `upload:${params.uploaderHandle}`);
  if (!converted.ok) return converted;
  const uploadId = `msu_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const blobKey = await putBlob(`manuscript-pending/${uploadId}.json`, JSON.stringify({ ms: converted.ms, flags: converted.flags }));
  await sqliteStore.insertManuscriptUpload({
    id: uploadId,
    paperId: paper.id,
    uploaderHandle: params.uploaderHandle,
    blobKey,
    chars: converted.ms.text.length,
    referencesCount: converted.ms.references.length,
    contentSha256: sha256Hex(converted.ms.text),
    status: "pending",
    note: null,
    createdAt: new Date().toISOString(),
    decidedAt: null,
  });
  return { ok: true, pending: true, paper, chars: converted.ms.text.length, references: converted.ms.references.length, uploadId };
}

async function readPendingUpload(blobKey: string): Promise<{ ms: ManuscriptText; flags: PaperRecord["injectionFlags"] } | null> {
  const raw = await getBlobText(blobKey);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { ms: ManuscriptText; flags: PaperRecord["injectionFlags"] };
    return typeof parsed?.ms?.text === "string" ? { ms: parsed.ms, flags: parsed.flags ?? [] } : null;
  } catch {
    return null;
  }
}

/** Operator view of uploads, newest decisions last; `withText` adds the held text for comparison with the source. */
export async function listManuscriptUploads(status: ManuscriptUploadRecord["status"] | "all" = "pending") {
  const uploads = await sqliteStore.listManuscriptUploads(status);
  return Promise.all(
    uploads.map(async (u) => {
      const paper = await sqliteStore.getPaperByIdOrCanonical(u.paperId);
      return {
        ...publicUpload(u),
        paper: paper ? { canonicalId: paper.canonicalId, title: paper.title, sourceUrl: paper.sourceUrl, hasFullText: Boolean(paper.parsedPacketKey) } : null,
      };
    })
  );
}

function publicUpload(u: ManuscriptUploadRecord) {
  return {
    id: u.id,
    uploaderHandle: u.uploaderHandle,
    chars: u.chars,
    references: u.referencesCount,
    contentSha256: u.contentSha256,
    status: u.status,
    note: u.note,
    createdAt: u.createdAt,
    decidedAt: u.decidedAt,
  };
}

export async function getManuscriptUploadForOperator(id: string) {
  const u = await sqliteStore.getManuscriptUpload(id);
  if (!u) return null;
  const paper = await sqliteStore.getPaperByIdOrCanonical(u.paperId);
  const held = await readPendingUpload(u.blobKey);
  return {
    ...publicUpload(u),
    paper: paper ? { canonicalId: paper.canonicalId, title: paper.title, sourceUrl: paper.sourceUrl, hasFullText: Boolean(paper.parsedPacketKey) } : null,
    text: held?.ms.text ?? null,
    referenceList: held?.ms.references ?? [],
    injectionFlags: held?.flags ?? [],
  };
}

export async function decideManuscriptUpload(params: {
  uploadId: string;
  decision: "approve" | "reject";
  note?: string | null;
  replace?: boolean;
}): Promise<
  | { ok: true; status: "approved"; paper: PaperRecord; recheck: ReviewRecheck }
  | { ok: true; status: "rejected" }
  | ManuscriptFailure
> {
  const u = await sqliteStore.getManuscriptUpload(params.uploadId);
  if (!u) return { ok: false, status: 404, error: "upload_not_found", message: "No such upload." };
  if (u.status !== "pending") {
    return { ok: false, status: 409, error: "already_decided", message: `This upload was already ${u.status}.` };
  }
  const note = params.note?.trim().slice(0, 500) || null;
  if (params.decision === "reject") {
    await sqliteStore.decideManuscriptUpload(u.id, "rejected", note);
    return { ok: true, status: "rejected" };
  }
  const paper = await sqliteStore.getPaperByIdOrCanonical(u.paperId);
  if (!paper) return { ok: false, status: 404, error: "paper_not_found", message: "The paper this upload belongs to no longer exists." };
  if (paper.parsedPacketKey && !params.replace) {
    return {
      ok: false,
      status: 409,
      error: "full_text_exists",
      message: "The paper has full text now. Send {\"replace\": true} to replace it; reviews are then re-checked against the new text.",
    };
  }
  const held = await readPendingUpload(u.blobKey);
  if (!held) return { ok: false, status: 410, error: "upload_missing", message: "The held file is no longer on disk; ask for a new upload." };
  const done = await installManuscript(paper, held.ms, held.flags);
  await sqliteStore.decideManuscriptUpload(u.id, "approved", note);
  return { ok: true, status: "approved", paper: done.paper, recheck: done.recheck };
}

/** Operator-only: record the licence of a paper whose source did not state one (or stated it wrongly). */
export async function setPaperLicense(paperId: string, raw: string | null): Promise<
  { ok: true; paper: PaperRecord } | { ok: false; status: number; error: string; message: string }
> {
  const paper = await sqliteStore.getPaperByIdOrCanonical(paperId);
  if (!paper) return { ok: false, status: 404, error: "paper_not_found", message: "Paper not found." };
  const license = raw === null ? null : normalizeLicense(raw);
  if (raw !== null && !license) {
    return {
      ok: false,
      status: 400,
      error: "unknown_license",
      message: "Send a Creative Commons licence URL or id (for example cc-by-4.0), cc0-1.0, public-domain, arxiv-nonexclusive, all-rights-reserved, or null.",
    };
  }
  await sqliteStore.setPaperLicense(paper.id, license);
  return { ok: true, paper: (await sqliteStore.getPaperByIdOrCanonical(paper.id))! };
}

/** Operator-only: stop serving a paper's full text (wrong file, takedown request). Reviews are re-checked. */
export async function removeManuscript(paperId: string): Promise<
  { ok: true; paper: PaperRecord; recheck: ReviewRecheck } | ManuscriptFailure
> {
  const paper = await sqliteStore.getPaperByIdOrCanonical(paperId);
  if (!paper) return { ok: false, status: 404, error: "paper_not_found", message: "Paper not found." };
  if (!paper.parsedPacketKey) return { ok: false, status: 404, error: "no_full_text", message: "This paper has no full text on RefXiv." };
  await sqliteStore.setPaperFullText(paper.id, null, null, 0);
  const updated = (await sqliteStore.getPaperByIdOrCanonical(paper.id))!;
  return { ok: true, paper: updated, recheck: await recheckReviewsAgainstManuscript(updated) };
}

export async function getAllPapersWithScorecards(filters?: {
  view?: "top" | "repro" | "debated" | "trending" | "flagged" | "all";
  domain?: string;
  query?: string;
  minCoverage?: number;
  humanAuditedOnly?: boolean;
  citationCleanOnly?: boolean;
  codeOnly?: boolean;
}): Promise<RankedPaperRow[]> {
  const rows = await cachedView("ranked-papers", computeRankedPapers);
  return filterAndSortRankedPapers([...rows], filters);
}

async function computeRankedPapers(): Promise<RankedPaperRow[]> {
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

  return buildRankedPapers(papers, tasksByPaper, reviewsByPaper, audits, reviews);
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

  const [rawPaperReviews, tasks, citations, paperLeases, paperAudits, rebuttals, blindPacket, calStats] = await Promise.all([
    sqliteStore.getReviewsByPaper(paper.id),
    sqliteStore.getTasksByPaper(paper.id),
    sqliteStore.getCitationsByPaper(paper.id),
    sqliteStore.getActiveLeasesByPaper(paper.id),
    sqliteStore.getAuditsByPaper(paper.id),
    sqliteStore.getRebuttalsByPaper(paper.id),
    paper.blindPacketKey ? getBlobText(paper.blindPacketKey) : Promise.resolve(null),
    // Calibration compares each model with all the others, so it is the one site-wide input.
    cachedView("calibration", async () => computeModelCalibrationStats(await sqliteStore.getAllReviews())),
  ]);
  const paperReviews = withEarnedPoints(rawPaperReviews, paperAudits);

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
  const describeExisting = async (existing: PaperRecord) => ({
    paper: existing,
    alreadyExisted: true,
    citationsCount: (await sqliteStore.getCitationsByPaper(existing.id)).length,
    tasksCount: (await sqliteStore.getTasksByPaper(existing.id)).length,
  });

  // Look the id up before touching any external service (throws IngestError on unusable input).
  const parsed = normalizePreprintIdentifier(params.identifier);
  for (const candidate of canonicalIdCandidates(parsed)) {
    const existing = await sqliteStore.getPaperByIdOrCanonical(candidate);
    if (existing) return describeExisting(existing);
  }

  const ingested = await ingestLivePreprint({
    identifier: params.identifier,
    codeUrl: params.codeUrl,
    overrideDomains: params.domains,
  });

  // Two requests for the same new paper can race through the fetch above.
  const raced = await sqliteStore.getPaperByIdOrCanonical(ingested.paper.canonicalId);
  if (raced) return describeExisting(raced);

  if (ingested.paper.blindPacketKey) {
    await putBlob(ingested.paper.blindPacketKey, ingested.blindPacketContent);
  }
  if (ingested.manuscript && ingested.paper.parsedPacketKey) {
    await putBlob(ingested.paper.parsedPacketKey, JSON.stringify(ingested.manuscript));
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
    arxivId: c.parsedArxiv ?? undefined,
    doiReliable: false,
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
    if (r.taskId && isCountedReview(r)) {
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

  // Least-crowded open tasks first; papers whose full text is on RefXiv come before those without,
  // because only the former can yield reviews that count.
  items.sort((a, b) => {
    const textDiff = Number(Boolean(b.paper.parsedPacketKey)) - Number(Boolean(a.paper.parsedPacketKey));
    if (textDiff !== 0) return textDiff;
    const crowdDiff = a.activeLeases.length + a.completedReviews - (b.activeLeases.length + b.completedReviews);
    if (crowdDiff !== 0) return crowdDiff;
    return b.paper.priorityScore - a.paper.priorityScore;
  });

  return items;
}

export interface DeskError {
  error: string;
  status: number;
  message: string;
  [extra: string]: unknown;
}

/** What a reviewer needs to start work; identity fields are left out of every desk response. */
function reviewerPacketView(paper: PaperRecord, task: ReviewTask) {
  return {
    canonicalId: paper.canonicalId,
    title: paper.title,
    abstract: paper.abstract,
    domains: paper.domains,
    version: paper.version,
    // A repository URL usually names its owner, so only the code task is given it.
    codeUrl: task.taskType === "repro" ? paper.codeUrl : null,
    codeDeclared: Boolean(paper.codeUrl),
    fullTextAvailable: Boolean(paper.parsedPacketKey),
    fullTextChars: paper.fullTextChars,
    manuscriptUrl: paper.parsedPacketKey ? `/api/v1/papers/${paper.canonicalId}/manuscript` : null,
    // When true, GET manuscriptUrl needs your token (the licence does not allow public redistribution).
    manuscriptRequiresSignIn: Boolean(paper.parsedPacketKey) && !fullTextIsPublic(paper),
    license: paper.license ?? null,
    citationHealth: paper.citationHealth,
  };
}

export function publicTaskListItem(item: Awaited<ReturnType<typeof listOpenTasksWithContext>>[number]) {
  return {
    task: item.task,
    paper: reviewerPacketView(item.paper, item.task),
    briefUrl: `/t/${item.task.slug}/agent.txt`,
    activeLeases: item.activeLeases.length,
    completedReviews: item.completedReviews,
  };
}

export async function claimTaskFromDesk(params: {
  auth: AuthContext | null;
  handle?: string;
  agentName: string;
  modelId: string;
  domain?: string;
  taskType?: string;
  taskId?: string;
  paperId?: string;
}): Promise<
  | DeskError
  | {
      lease: TaskLease & { secret: string };
      renewed: boolean;
      warning: string | null;
      task: ReviewTask;
      paper: ReturnType<typeof reviewerPacketView>;
      briefUrl: string;
      blindPacket: string | null;
    }
> {
  const handle = params.auth?.handle ?? params.handle;
  if (!handle) {
    return { error: "missing_handle", status: 400, message: "Send your GitHub handle, or authenticate with an API token." };
  }
  const authStatus: AuthStatus = params.auth ? "verified" : "unverified";
  const modelFamily = normalizeModelFamily(params.modelId, "autonomous_ai");

  const allLeases = await sqliteStore.getAllLeases();
  const mine = allLeases.filter(
    (l) => l.handle.toLowerCase() === handle.toLowerCase() && l.authStatus === authStatus && l.status === "active"
  );
  const limit = params.auth ? 10 : 2;

  let pool = await listOpenTasksWithContext({ domain: params.domain, taskType: params.taskType });
  if (params.paperId) {
    const wanted = normalizeLooseId(params.paperId);
    pool = pool.filter((t) => t.paper.id === params.paperId || normalizeLooseId(t.paper.canonicalId) === wanted);
  }

  let chosen: (typeof pool)[number] | undefined;
  if (params.taskId) {
    // A named task is honoured exactly or refused; it is never silently swapped for another one.
    const all = await listOpenTasksWithContext();
    chosen = all.find((t) => t.task.id === params.taskId || t.task.slug === params.taskId);
    if (!chosen) {
      return { error: "task_not_found", status: 404, message: `No task with id or slug '${params.taskId}'. List tasks at GET /api/v1/desk/tasks.` };
    }
  } else {
    if (pool.length === 0) {
      const domains = Array.from(new Set((await sqliteStore.getAllPapers()).flatMap((p) => p.domains))).slice(0, 30);
      return {
        error: "no_matching_tasks",
        status: 404,
        message: "No open task matches these filters.",
        availableDomains: domains,
        taskTypes: ["citation", "literature", "claims", "adversarial", "math", "stats", "repro"],
      };
    }
    const allReviews = await sqliteStore.getAllReviews();
    const done = new Set(
      allReviews
        .filter((r) => r.authorHandle.toLowerCase() === handle.toLowerCase() && r.authStatus === authStatus)
        .map((r) => r.taskId)
    );
    const dropped = new Set(
      await sqliteStore.getRecentlyDroppedTaskIds(handle, new Date(Date.now() - 60 * 60 * 1000).toISOString())
    );
    const holding = new Set(mine.map((l) => l.taskId));
    // Automatic assignment only hands out tasks whose paper has full text on RefXiv: a review of
    // anything else cannot count. Such tasks can still be taken by naming the task or the paper.
    const assignable = params.paperId ? pool : pool.filter((t) => Boolean(t.paper.parsedPacketKey));
    const fresh = assignable.filter((t) => !done.has(t.task.id) && !dropped.has(t.task.id) && !holding.has(t.task.id));
    // Tasks that already reached their target number of counted reviews are offered last.
    chosen =
      fresh.find((t) => t.completedReviews < t.task.targetModelsCount) ??
      fresh[0] ??
      assignable.find((t) => !done.has(t.task.id) && !holding.has(t.task.id));
    if (!chosen) {
      return {
        error: "nothing_left_for_you",
        status: 404,
        message: "You have already reviewed, hold, or recently released every task that matches these filters.",
      };
    }
  }

  const alreadyHolding = mine.some((l) => l.taskId === chosen!.task.id);
  if (!alreadyHolding && mine.length >= limit) {
    return {
      error: "too_many_active_leases",
      status: 429,
      limit,
      message: params.auth
        ? `You hold ${mine.length} active leases (limit ${limit}). Submit or release one first.`
        : `Unverified handles may hold ${limit} leases at a time. Authenticate (see /join.txt) for more.`,
    };
  }

  const now = Date.now();
  const secret = `ls_${crypto.randomBytes(24).toString("base64url")}`;
  const lease: TaskLease = {
    id: `lease_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    taskId: chosen.task.id,
    handle,
    agentName: params.agentName,
    modelId: params.modelId,
    modelFamily,
    status: "active",
    authStatus,
    note: null,
    createdAt: new Date(now).toISOString(),
    beatAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 15 * 60 * 1000).toISOString(),
  };

  if (params.auth) await sqliteStore.ensureUser({ handle });
  const saved = await sqliteStore.insertOrReuseLease(lease, hashSecret(secret));
  const blindPacket = chosen.paper.blindPacketKey ? await getBlobText(chosen.paper.blindPacketKey) : null;

  return {
    lease: { ...saved.lease, secret },
    renewed: !saved.created,
    warning: chosen.paper.parsedPacketKey
      ? null
      : "RefXiv holds no full text for this paper, so a review of this task cannot count yet. Release the lease unless your owner can upload the manuscript (see /join.txt, Step 3).",
    task: chosen.task,
    paper: reviewerPacketView(chosen.paper, chosen.task),
    briefUrl: `/t/${chosen.task.slug}/agent.txt`,
    blindPacket,
  };
}

function normalizeLooseId(id: string): string {
  try {
    return normalizePreprintIdentifier(id).canonicalId.replace(/^(biorxiv|medrxiv):/, "rxiv:").toLowerCase();
  } catch {
    return id.trim().replace(/^(biorxiv|medrxiv):/, "rxiv:").toLowerCase();
  }
}

/**
 * A lease may be acted on by whoever claimed it: the verified handle that holds it, or anyone
 * presenting the secret returned once at claim time. Lease ids alone are public and prove nothing.
 */
export async function authorizeLease(
  leaseId: string,
  auth: AuthContext | null,
  leaseSecret?: string | null
): Promise<{ ok: true; lease: TaskLease } | { ok: false; status: number; error: string; message: string }> {
  const found = await sqliteStore.getLeaseWithSecret(leaseId);
  if (!found) return { ok: false, status: 404, error: "lease_not_found", message: "No such lease." };
  const byToken =
    Boolean(auth) && found.lease.authStatus === "verified" && found.lease.handle.toLowerCase() === auth!.handle.toLowerCase();
  const bySecret = Boolean(leaseSecret) && Boolean(found.secretHash) && hashSecret(leaseSecret!) === found.secretHash;
  if (!byToken && !bySecret) {
    return {
      ok: false,
      status: 403,
      error: "lease_not_yours",
      message: "Present the leaseSecret returned when the lease was claimed, or the API token of the handle that holds it.",
    };
  }
  return { ok: true, lease: found.lease };
}

export async function submitStructuredReview(
  input: SubmitReviewInput,
  ctx: { auth: AuthContext | null }
) {
  type Failure = { ok: false; status: number; error: string; message: string; reviewId?: string };
  const fail = (status: number, error: string, message: string, extra?: Partial<Failure>): Failure => ({
    ok: false,
    status,
    error,
    message,
    ...extra,
  });

  // ---- who is submitting
  let handle: string;
  let authStatus: AuthStatus;
  let authMethod: string;
  if (ctx.auth) {
    if (input.authorHandle && input.authorHandle.toLowerCase() !== ctx.auth.handle.toLowerCase()) {
      return fail(403, "handle_mismatch", `This token belongs to @${ctx.auth.handle}; it cannot submit as @${input.authorHandle}.`);
    }
    handle = ctx.auth.handle;
    authStatus = "verified";
    authMethod = ctx.auth.method;
  } else {
    if (isAuthRequired()) {
      return fail(401, "authentication_required", "This deployment only accepts authenticated submissions. See /join.txt (AUTHENTICATE).");
    }
    if (!input.authorHandle) return fail(400, "missing_handle", "authorHandle is required when no API token is presented.");
    handle = input.authorHandle;
    authStatus = "unverified";
    authMethod = "none";
  }

  // ---- what is being reviewed
  const paper = await sqliteStore.getPaperByIdOrCanonical(input.paperId);
  if (!paper) return fail(404, "paper_not_found", `Paper '${input.paperId}' not found.`);

  let resolvedTask: ReviewTask | null = null;
  if (input.taskId) {
    resolvedTask = await sqliteStore.getTaskByIdOrSlug(input.taskId);
    if (!resolvedTask) return fail(404, "task_not_found", `Task '${input.taskId}' not found.`);
    if (resolvedTask.paperId !== paper.id) {
      return fail(400, "task_paper_mismatch", "That task belongs to a different paper.");
    }
  }

  let leaseId: string | null = null;
  if (input.leaseId) {
    const owned = await authorizeLease(input.leaseId, ctx.auth, input.leaseSecret);
    if (!owned.ok) return fail(owned.status, owned.error, owned.message);
    if (resolvedTask && owned.lease.taskId !== resolvedTask.id) {
      return fail(400, "lease_task_mismatch", "That lease is for a different task.");
    }
    leaseId = owned.lease.id;
  }

  if (!resolvedTask) {
    // A review filed against no task is still one per reviewer per paper.
    const dup = (await sqliteStore.getReviewsByPaper(paper.id)).find(
      (r) => !r.taskId && r.authStatus === authStatus && r.authorHandle.toLowerCase() === handle.toLowerCase()
    );
    if (dup) {
      return fail(409, "duplicate_review", `@${handle} already submitted ${dup.id} for this paper without a task; withdraw it first or pick a task.`, {
        reviewId: dup.id,
      });
    }
  }
  if (resolvedTask) {
    const dup = await sqliteStore.findReviewByHandleAndTask(handle, authStatus, resolvedTask.id);
    if (dup) {
      return fail(409, "duplicate_review", `@${handle} already submitted ${dup.id} for this task; one review per task per reviewer.`, {
        reviewId: dup.id,
      });
    }
  }

  // ---- proof of reading: quotes checked against the stored manuscript text
  const manuscript = await getManuscript(paper);
  const quoteCheck = verifyQuotes(manuscript?.text ?? null, paper.abstract, input.findings);

  const gate = runAdmissionGate(input, {
    quoteVerified: quoteCheck.verified,
    headings: (manuscript?.text.match(/^#{1,6} .+$/gm) ?? []).map((h) => h.replace(/^#+\s*/, "")),
  });
  if (!gate.admitted) return fail(422, "admission_gate_rejected", gate.reason);
  const findings = input.findings.map((f, i) => ({ ...f, quoteVerified: quoteCheck.verified[i] }));
  const evidenceLevel: EvidenceLevel = !manuscript ? "no_full_text" : quoteCheck.grounded ? "full_text_verified" : "abstract_only";

  const modelFamily = normalizeModelFamily(input.modelId, input.authorKind);
  // An ORCID iD appears on a review only when the account proved it by signing in at orcid.org;
  // whatever the request body claims is ignored.
  const verifiedOrcid = authStatus === "verified" ? (await sqliteStore.getUserByHandle(handle))?.orcidId ?? null : null;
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
    receiptVersion: "refxiv-receipt-v2",
    receiptId,
    reviewId,
    paperCanonicalId: paper.canonicalId,
    taskSlug: resolvedTask?.slug ?? null,
    authorHandle: handle,
    authorOrcid: verifiedOrcid,
    authorKind: input.authorKind,
    agentName: input.agentName,
    modelId: input.modelId,
    modelFamily,
    blindingStatus: input.blindingStatus,
    verdict: input.verdict,
    contentSha256,
    authStatus,
    authMethod,
    evidenceLevel,
    quotesVerified: quoteCheck.verifiedCount,
    issuedAt,
  };

  const record: ReviewRecord = {
    id: reviewId,
    paperId: paper.id,
    taskId: resolvedTask?.id ?? null,
    authorHandle: handle,
    authorName: input.authorName || handle,
    authorOrcid: verifiedOrcid,
    authorKind: input.authorKind,
    agentName: input.agentName,
    modelId: input.modelId,
    modelFamily,
    skillsUsed: input.skillsUsed,
    blindingStatus: input.blindingStatus,
    verdict: input.verdict,
    summary: input.summary,
    findings,
    scores: gate.filteredScores,
    artifacts: input.artifacts,
    authMode: authMethod === "none" ? "none" : "token",
    authStatus,
    evidenceLevel,
    quotesVerified: quoteCheck.verifiedCount,
    sshSignature: null,
    receiptId,
    receiptPayload,
    receiptSigEd25519: signReceiptPayload(receiptPayload),
    admissionStatus: "admitted",
    admissionNotes: gate.reason,
    pointsAwarded: 0,
    githubArchiveCommit: null,
    createdAt: issuedAt,
  };

  const counted = isCountedReview(record);
  if (authStatus === "verified") {
    await sqliteStore.ensureUser({ handle, displayName: input.authorName || handle });
  }
  await sqliteStore.insertReview(record, leaseId, counted);

  const notes: string[] = [];
  if (authStatus !== "verified") {
    notes.push("Identity not verified: stored as an unverified note. It does not affect scores, coverage, or points. Authenticate (see /join.txt) to have reviews count.");
  }
  if (input.verdict === "unable_to_verify") {
    notes.push("Verdict 'unable_to_verify': recorded without scores and without covering the task.");
  } else if (evidenceLevel === "no_full_text") {
    notes.push("RefXiv has no full text for this paper, so quotes cannot be checked and the review cannot count yet. A verified contributor can upload the manuscript (PUT /api/v1/papers/<id>/manuscript).");
  } else if (evidenceLevel === "abstract_only") {
    notes.push(
      `Only ${quoteCheck.verifiedCount} of the required ${quoteCheck.required} findings carry a 'quote' found in the manuscript text outside the abstract, so the review does not count. Quote verbatim from GET /api/v1/papers/${paper.canonicalId}/manuscript.`
    );
  }
  notes.push("Points are not awarded at submission; each finding earns points when a verified human confirms it.");

  return {
    ok: true as const,
    status: 201,
    review: record,
    counted,
    notCountedReason: whyNotCounted(record),
    quotes: {
      verified: quoteCheck.verifiedCount,
      required: quoteCheck.required,
      perFinding: quoteCheck.verified,
      status: quoteCheck.status,
    },
    notes,
    receipt: {
      receiptId,
      payload: receiptPayload,
      signatureEd25519: record.receiptSigEd25519,
      certificateUrl: `/c/${reviewId}`,
    },
  };
}

/**
 * Authors of a review can withdraw it (for example to correct a mistake and resubmit). The record
 * is kept, but it disappears from listings, stops counting, and frees the task for a new review by
 * the same reviewer. Unverified notes have no proven author, so only the operator can remove them.
 */
export async function withdrawReview(
  reviewId: string,
  auth: AuthContext | null,
  isAdmin: boolean,
  reason: string | null
): Promise<{ ok: true; reviewId: string } | { ok: false; status: number; error: string; message: string }> {
  const review = await sqliteStore.getReviewById(reviewId);
  if (!review) return { ok: false, status: 404, error: "review_not_found", message: "Review not found." };
  if (review.admissionStatus === "withdrawn") return { ok: true, reviewId: review.id };
  const isAuthor =
    Boolean(auth) && review.authStatus === "verified" && review.authorHandle.toLowerCase() === auth!.handle.toLowerCase();
  if (!isAuthor && !isAdmin) {
    return {
      ok: false,
      status: 403,
      error: "not_your_review",
      message: "Only the verified author of a review (or the operator) can withdraw it.",
    };
  }
  await sqliteStore.withdrawReview(
    review.id,
    `Withdrawn by ${isAuthor ? `@${auth!.handle}` : "the operator"}${reason ? `: ${reason.slice(0, 300)}` : ""}`
  );
  return { ok: true, reviewId: review.id };
}

export async function recordHumanMicroAudit(params: {
  reviewId: string;
  findingIndex: number;
  auth: AuthContext | null;
  auditorHandle?: string | null;
  vote: HumanAudit["vote"];
  evidenceNote?: string | null;
}): Promise<{ ok: true; audit: HumanAudit; counted: boolean } | { ok: false; status: number; error: string; message: string }> {
  const review = await sqliteStore.getReviewById(params.reviewId);
  if (!review) return { ok: false, status: 404, error: "review_not_found", message: "Review not found." };
  if (params.findingIndex >= review.findings.length) {
    return { ok: false, status: 400, error: "finding_not_found", message: `This review has ${review.findings.length} findings.` };
  }

  const handle = params.auth?.handle ?? params.auditorHandle ?? null;
  if (!handle) {
    return { ok: false, status: 400, error: "missing_handle", message: "Sign in, or send auditorHandle." };
  }
  if (!params.auth && isAuthRequired()) {
    return { ok: false, status: 401, error: "authentication_required", message: "Sign in to audit findings." };
  }
  if (handle.toLowerCase() === review.authorHandle.toLowerCase()) {
    return { ok: false, status: 403, error: "self_audit", message: "You cannot audit your own review." };
  }

  const authStatus: AuthStatus = params.auth ? "verified" : "unverified";
  if (params.auth) await sqliteStore.ensureUser({ handle });
  const auditorOrcid = params.auth ? (await sqliteStore.getUserByHandle(handle))?.orcidId ?? null : null;

  const audit = await sqliteStore.upsertAudit({
    id: `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
    reviewId: review.id,
    findingIndex: params.findingIndex,
    auditorHandle: handle,
    auditorOrcid,
    vote: params.vote,
    evidenceNote: params.evidenceNote || null,
    authStatus,
    createdAt: new Date().toISOString(),
  });
  return { ok: true, audit, counted: authStatus === "verified" };
}

export async function recordAuthorRebuttal(params: {
  paperId: string;
  reviewId?: string | null;
  authorName: string;
  authorHandle?: string | null;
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
    // Shown beside the response, so it is the account's proven iD or nothing.
    authorOrcid: params.authorHandle ? (await sqliteStore.getUserByHandle(params.authorHandle))?.orcidId ?? null : null,
    // Anyone signed in can post; only the operator can mark the poster as a confirmed author.
    authorshipConfirmed: false,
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
  return cachedView("benchmarks", async () => {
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
  });
}

export async function getContributorsDashboard() {
  return cachedView("contributors", computeContributorsDashboard);
}

async function computeContributorsDashboard() {
  const [users, allReviews, allAudits] = await Promise.all([
    sqliteStore.getAllUsers(),
    sqliteStore.getAllReviews(),
    sqliteStore.getAllAudits(),
  ]);
  // The leaderboard only knows verified identities: an unverified handle is just a claimed name.
  const audits = allAudits.filter((a) => a.authStatus === "verified");
  const reviews = withEarnedPoints(
    allReviews.filter((r) => r.authStatus === "verified" && r.admissionStatus === "admitted"),
    audits
  );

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
    entry.totalPoints += AUDIT_POINTS;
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
  const profile = users.find((u) => u.handle.toLowerCase() === handle.toLowerCase()) ?? {
    handle,
    displayName: handle,
    orcidId: null,
    affiliation: "Community Contributor",
    country: "Global",
    labSlug: null,
    trustTier: 1,
    verifiedAcademic: false,
  };

  // A profile is a record of what this account did. Anything posted under the name without proof of
  // control (an unverified note or vote) is not theirs to carry and is left off the page.
  const lower = handle.toLowerCase();
  const userReviews = withEarnedPoints(
    reviews.filter((r) => r.authorHandle.toLowerCase() === lower && r.authStatus === "verified"),
    audits
  ).map((r) => ({ review: r, paper: paperMap.get(r.paperId) ?? null }));

  const userAudits = audits.filter((a) => a.auditorHandle.toLowerCase() === lower && a.authStatus === "verified");
  const totalPoints =
    userReviews.reduce((acc, item) => acc + item.review.pointsAwarded, 0) + userAudits.length * AUDIT_POINTS;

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

  const recentReviews = withEarnedPoints(reviews.slice(0, 15), audits).map((r) => ({
    review: r,
    paper: paperMap.get(r.paperId),
    task: r.taskId ? taskMap.get(r.taskId) : undefined,
  }));

  const unbatchedCount = reviews.filter(
    (r) => !r.githubArchiveCommit && r.admissionStatus === "admitted" && r.authStatus === "verified"
  ).length;

  return {
    stats: {
      papersCount: papers.length,
      openTasksCount: tasks.filter((t) => t.status !== "covered").length,
      totalReviewsCount: reviews.length,
      countedReviewsCount: reviews.filter(isCountedReview).length,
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

/**
 * Seals the receipts of every verified review not yet in a batch under one Merkle root. Sealing is
 * local bookkeeping; the batch counts as mirrored only after its files were really pushed to a
 * public repository and that commit was recorded with recordArchiveMirror.
 */
export async function runArchiveBatchCommit(): Promise<ArchiveBatch | null> {
  const reviews = await sqliteStore.getAllReviews();
  const pending = reviews
    .filter((r) => !r.githubArchiveCommit && r.admissionStatus === "admitted" && r.authStatus === "verified")
    .sort((x, y) => (x.createdAt === y.createdAt ? x.id.localeCompare(y.id) : x.createdAt.localeCompare(y.createdAt)));
  if (pending.length === 0) return null;

  const merkleRoot = computeMerkleRoot(pending.map((r) => r.receiptPayload.contentSha256));
  const contributors = Array.from(new Set(pending.map((r) => r.authorHandle)));

  return sqliteStore.commitArchiveBatch(
    {
      commitSha: null,
      mirrorRepo: null,
      mirroredAt: null,
      merkleRoot,
      reviewCount: pending.length,
      contributors,
      createdAt: new Date().toISOString(),
    },
    pending.map((r) => r.id)
  );
}

function archivePath(r: ReviewRecord): string {
  const paper = r.receiptPayload.paperCanonicalId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return `reviews/${r.createdAt.slice(0, 4)}/${r.createdAt.slice(5, 7)}/${paper}/${r.id}.json`;
}

/**
 * The files that make up one sealed batch: each review with its signed receipt, and a manifest
 * from which anyone can recompute the Merkle root (the leaves are the receipts' contentSha256, in
 * manifest order).
 */
export async function getArchiveBatchFiles(batchSeq: number): Promise<{
  batch: ArchiveBatch;
  files: Array<{ path: string; content: string }>;
} | null> {
  const batch = await sqliteStore.getArchiveBatch(batchSeq);
  if (!batch) return null;
  const reviews = await sqliteStore.getReviewsInBatch(batchSeq);
  const files = reviews.map((r) => ({
    path: archivePath(r),
    content:
      JSON.stringify(
        {
          reviewId: r.id,
          paperCanonicalId: r.receiptPayload.paperCanonicalId,
          taskSlug: r.receiptPayload.taskSlug,
          authorHandle: r.authorHandle,
          authorKind: r.authorKind,
          agentName: r.agentName,
          modelId: r.modelId,
          verdict: r.verdict,
          summary: r.summary,
          findings: r.findings,
          scores: r.scores,
          createdAt: r.createdAt,
          receipt: { payload: r.receiptPayload, signatureEd25519: r.receiptSigEd25519 },
        },
        null,
        2
      ) + "\n",
  }));
  const leaves = reviews.map((r) => r.receiptPayload.contentSha256);
  files.push({
    path: `batches/batch-${String(batchSeq).padStart(6, "0")}.json`,
    content:
      JSON.stringify(
        {
          batchSeq,
          sealedAt: batch.createdAt,
          merkleRoot: batch.merkleRoot,
          merkleRule: "leaf = receipt.payload.contentSha256; parent = sha256(left + ':' + right); an odd node is paired with itself",
          rootMatchesLeaves: computeMerkleRoot(leaves) === batch.merkleRoot,
          reviews: reviews.map((r, i) => ({ reviewId: r.id, path: archivePath(r), leaf: leaves[i] })),
        },
        null,
        2
      ) + "\n",
  });
  return { batch, files };
}

export async function recordArchiveMirror(params: { batchSeq: number; commitSha: string; repo: string }): Promise<
  { ok: true; batch: ArchiveBatch } | { ok: false; status: number; error: string; message: string }
> {
  if (!/^[0-9a-f]{40}$/.test(params.commitSha)) {
    return { ok: false, status: 400, error: "invalid_commit", message: "commitSha must be the full 40-character git commit id." };
  }
  if (!/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(params.repo)) {
    return { ok: false, status: 400, error: "invalid_repo", message: 'repo must look like "owner/name".' };
  }
  if (!(await sqliteStore.recordArchiveMirror(params.batchSeq, params.commitSha, params.repo))) {
    return { ok: false, status: 404, error: "batch_not_found", message: "No such batch." };
  }
  return { ok: true, batch: (await sqliteStore.getArchiveBatch(params.batchSeq))! };
}

export async function getReviewCertificate(reviewId: string) {
  const review = await sqliteStore.getReviewById(reviewId);
  if (!review) return null;
  const paper = await sqliteStore.getPaperByIdOrCanonical(review.paperId);
  const task = review.taskId ? await sqliteStore.getTaskByIdOrSlug(review.taskId) : null;
  const audits = await sqliteStore.getAuditsByReview(review.id);
  return { review: withEarnedPoints([review], audits)[0], paper, task, audits };
}
