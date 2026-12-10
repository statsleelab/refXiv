import path from "node:path";
import { getDataDir } from "../crypto";
import { safeDecode } from "../params";
import { putBlob } from "../storage";
import { buildInitialSeedBundle } from "./seed";
import type {
  ArchiveBatch,
  AuthStatus,
  AuthorRebuttal,
  CitationHealth,
  ContributorProfile,
  HumanAudit,
  PaperCitation,
  PaperRecord,
  ReviewRecord,
  ReviewTask,
  TaskLease,
} from "../types";

type SqliteDb = {
  exec: (sql: string) => void;
  prepare: (sql: string) => {
    run: (...args: unknown[]) => { changes?: number };
    get: (...args: unknown[]) => Record<string, unknown> | undefined;
    all: (...args: unknown[]) => Array<Record<string, unknown>>;
  };
};

/**
 * Bump when the schema changes. Every change so far is additive (CREATE ... IF NOT EXISTS and
 * ensureColumn below), so opening an older database upgrades it in place; the number is stored
 * in the file so that an older release refuses a database a newer one has already upgraded.
 */
export const SCHEMA_VERSION = 4;

let dbInstance: SqliteDb | null = null;
let txDepth = 0;

/**
 * Runs `fn` as one transaction: either every statement in it is stored or none is. `fn` must be
 * synchronous, so no other request's statements can slip in between.
 */
function tx<T>(db: SqliteDb, fn: () => T): T {
  if (txDepth > 0) return fn();
  db.exec("BEGIN IMMEDIATE");
  txDepth += 1;
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    txDepth -= 1;
  }
}

let seeded = false;
let seedPromise: Promise<void> | null = null;

function getRawDb(): SqliteDb {
  if (dbInstance) return dbInstance;
  const builtinFn = (
    process as unknown as {
      getBuiltinModule?: (id: string) => { DatabaseSync: new (file: string) => SqliteDb } | undefined;
    }
  ).getBuiltinModule;
  const mod = builtinFn?.(["node", "sqlite"].join(":"));
  if (!mod?.DatabaseSync) {
    throw new Error("Node 22 built-in node:sqlite module is unavailable in this runtime");
  }
  const { DatabaseSync } = mod;
  const dbPath = process.env.REFXIV_SQLITE_PATH || path.join(getDataDir(), "refxiv.db");
  const db = new DatabaseSync(dbPath);
  // A database written by a newer release may hold things this code would misread; stop instead.
  const found = Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
  if (found > SCHEMA_VERSION) {
    throw new Error(
      `The database at ${dbPath} has schema version ${found}, but this release understands up to ${SCHEMA_VERSION}. Run the newer release, or restore a backup taken before the upgrade.`
    );
  }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      handle TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      orcid_id TEXT,
      affiliation TEXT,
      country TEXT,
      lab_slug TEXT,
      trust_tier INTEGER NOT NULL DEFAULT 1,
      verified_academic INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS papers (
      id TEXT PRIMARY KEY,
      canonical_id TEXT NOT NULL UNIQUE,
      source_type TEXT NOT NULL,
      version TEXT NOT NULL,
      title TEXT NOT NULL,
      abstract TEXT NOT NULL,
      authors_json TEXT NOT NULL,
      domains_json TEXT NOT NULL,
      source_url TEXT NOT NULL,
      pdf_url TEXT,
      code_url TEXT,
      blind_packet_key TEXT,
      parsed_packet_key TEXT,
      injection_flags_json TEXT NOT NULL,
      citation_health_json TEXT NOT NULL,
      status TEXT NOT NULL,
      priority_score REAL NOT NULL,
      published_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS paper_citations (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      ref_index INTEGER NOT NULL,
      raw_text TEXT NOT NULL,
      parsed_title TEXT,
      parsed_authors TEXT,
      parsed_year INTEGER,
      parsed_doi TEXT,
      parsed_arxiv TEXT,
      status TEXT NOT NULL,
      matched_work_id TEXT,
      matched_url TEXT,
      evidence_json TEXT NOT NULL,
      UNIQUE(paper_id, ref_index)
    );

    CREATE TABLE IF NOT EXISTS review_tasks (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      slug TEXT NOT NULL UNIQUE,
      task_type TEXT NOT NULL,
      title TEXT NOT NULL,
      objective TEXT NOT NULL,
      acceptance_criteria_json TEXT NOT NULL,
      score_dimensions_json TEXT NOT NULL,
      blind_required INTEGER NOT NULL,
      target_models_count INTEGER NOT NULL,
      points_base INTEGER NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_leases (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES review_tasks(id) ON DELETE CASCADE,
      handle TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      model_id TEXT NOT NULL,
      model_family TEXT NOT NULL,
      status TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL,
      beat_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      task_id TEXT REFERENCES review_tasks(id) ON DELETE SET NULL,
      author_handle TEXT NOT NULL,
      author_name TEXT,
      author_orcid TEXT,
      author_kind TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      model_id TEXT NOT NULL,
      model_family TEXT NOT NULL,
      skills_used_json TEXT NOT NULL,
      blinding_status TEXT NOT NULL,
      verdict TEXT NOT NULL,
      summary TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      scores_json TEXT NOT NULL,
      artifacts_json TEXT NOT NULL,
      auth_mode TEXT NOT NULL,
      ssh_signature TEXT,
      receipt_id TEXT NOT NULL UNIQUE,
      receipt_payload_json TEXT NOT NULL,
      receipt_sig_ed25519 TEXT NOT NULL,
      admission_status TEXT NOT NULL,
      admission_notes TEXT,
      points_awarded INTEGER NOT NULL,
      github_archive_commit TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS human_audits (
      id TEXT PRIMARY KEY,
      review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
      finding_index INTEGER NOT NULL,
      auditor_handle TEXT NOT NULL,
      auditor_orcid TEXT,
      vote TEXT NOT NULL,
      evidence_note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS author_rebuttals (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      review_id TEXT REFERENCES reviews(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL,
      author_handle TEXT,
      author_orcid TEXT,
      response_md TEXT NOT NULL,
      linked_version TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS archive_batches (
      batch_seq INTEGER PRIMARY KEY AUTOINCREMENT,
      commit_sha TEXT NOT NULL,
      merkle_root TEXT NOT NULL,
      review_count INTEGER NOT NULL,
      contributors_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_tokens (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      method TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS auth_challenges (
      nonce TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manuscript_uploads (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      uploader_handle TEXT NOT NULL,
      blob_key TEXT NOT NULL,
      chars INTEGER NOT NULL,
      references_count INTEGER NOT NULL,
      content_sha256 TEXT NOT NULL,
      status TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT
    );
  `);

  // Additive migrations for databases created before these columns existed.
  ensureColumn(db, "api_tokens", "expires_at", "TEXT");
  ensureColumn(db, "papers", "fulltext_source", "TEXT");
  ensureColumn(db, "papers", "fulltext_chars", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "task_leases", "secret_hash", "TEXT");
  ensureColumn(db, "task_leases", "auth_status", "TEXT NOT NULL DEFAULT 'unverified'");
  ensureColumn(db, "reviews", "auth_status", "TEXT NOT NULL DEFAULT 'unverified'");
  ensureColumn(db, "reviews", "evidence_level", "TEXT NOT NULL DEFAULT 'abstract_only'");
  ensureColumn(db, "reviews", "quotes_verified", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "human_audits", "auth_status", "TEXT NOT NULL DEFAULT 'unverified'");
  ensureColumn(db, "author_rebuttals", "authorship_confirmed", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "papers", "license", "TEXT");
  ensureColumn(db, "archive_batches", "mirror_repo", "TEXT");
  ensureColumn(db, "archive_batches", "mirrored_at", "TEXT");
  ensureColumn(db, "reviews", "sources_read_json", "TEXT NOT NULL DEFAULT '[]'");
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_reviews_paper ON reviews(paper_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_handle_task ON reviews(author_handle, task_id);
    CREATE INDEX IF NOT EXISTS idx_leases_task ON task_leases(task_id, status);
    CREATE INDEX IF NOT EXISTS idx_audits_review ON human_audits(review_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_task ON reviews(task_id);
    CREATE INDEX IF NOT EXISTS idx_citations_paper ON paper_citations(paper_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_paper ON review_tasks(paper_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_slug ON review_tasks(slug);
    CREATE INDEX IF NOT EXISTS idx_leases_handle ON task_leases(handle, status);
    CREATE INDEX IF NOT EXISTS idx_tokens_handle ON api_tokens(handle);
    CREATE INDEX IF NOT EXISTS idx_rebuttals_paper ON author_rebuttals(paper_id);
    CREATE INDEX IF NOT EXISTS idx_uploads_paper ON manuscript_uploads(paper_id, status);
  `);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);

  dbInstance = db;
  return db;
}

export interface ManuscriptUploadRecord {
  id: string;
  paperId: string;
  uploaderHandle: string;
  blobKey: string;
  chars: number;
  referencesCount: number;
  contentSha256: string;
  status: "pending" | "approved" | "rejected";
  note: string | null;
  createdAt: string;
  decidedAt: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapManuscriptUpload(row: any): ManuscriptUploadRecord {
  return {
    id: row.id,
    paperId: row.paper_id,
    uploaderHandle: row.uploader_handle,
    blobKey: row.blob_key,
    chars: Number(row.chars),
    referencesCount: Number(row.references_count),
    contentSha256: row.content_sha256,
    status: row.status,
    note: row.note ?? null,
    createdAt: row.created_at,
    decidedAt: row.decided_at ?? null,
  };
}

function ensureColumn(db: SqliteDb, table: string, column: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => String(c.name) === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

/** Demo seed data is opt-in: it contains synthetic reviews and must never load on a public deployment by accident. */
export function isSeedDemoMode(): boolean {
  return process.env.REFXIV_SEED === "true" || process.env.REFXIV_SEED === "1";
}

export async function ensureSqliteSeeded(): Promise<SqliteDb> {
  const db = getRawDb();
  if (seeded) return db;
  if (seedPromise) {
    await seedPromise;
    return db;
  }

  seedPromise = (async () => {
    const shouldSeed = isSeedDemoMode();
    const row = db.prepare("SELECT COUNT(*) as c FROM papers").get();
    if (shouldSeed && Number(row?.c ?? 0) === 0) {
      const bundle = buildInitialSeedBundle();

      for (const bp of bundle.blindPackets) {
        await putBlob(bp.key, bp.content);
      }

      db.exec("BEGIN IMMEDIATE");
      try {
        const insertUser = db.prepare(
          "INSERT OR IGNORE INTO users (handle, display_name, orcid_id, affiliation, country, lab_slug, trust_tier, verified_academic) VALUES (?,?,?,?,?,?,?,?)"
        );
        for (const u of bundle.users) {
          insertUser.run(
            u.handle,
            u.displayName,
            u.orcidId,
            u.affiliation,
            u.country,
            u.labSlug,
            u.trustTier,
            u.verifiedAcademic ? 1 : 0
          );
        }

        const insertPaper = db.prepare(
          "INSERT INTO papers (id, canonical_id, source_type, version, title, abstract, authors_json, domains_json, source_url, pdf_url, code_url, blind_packet_key, parsed_packet_key, injection_flags_json, citation_health_json, status, priority_score, published_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
        );
        for (const p of bundle.papers) {
          insertPaper.run(
            p.id,
            p.canonicalId,
            p.sourceType,
            p.version,
            p.title,
            p.abstract,
            JSON.stringify(p.authors),
            JSON.stringify(p.domains),
            p.sourceUrl,
            p.pdfUrl,
            p.codeUrl,
            p.blindPacketKey,
            p.parsedPacketKey,
            JSON.stringify(p.injectionFlags),
            JSON.stringify(p.citationHealth),
            p.status,
            p.priorityScore,
            p.publishedAt,
            p.createdAt,
            p.updatedAt
          );
        }

    const insertCitation = db.prepare(
      "INSERT INTO paper_citations (id, paper_id, ref_index, raw_text, parsed_title, parsed_authors, parsed_year, parsed_doi, parsed_arxiv, status, matched_work_id, matched_url, evidence_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
    );
    for (const c of bundle.citations) {
      insertCitation.run(
        c.id,
        c.paperId,
        c.refIndex,
        c.rawText,
        c.parsedTitle,
        c.parsedAuthors,
        c.parsedYear,
        c.parsedDoi,
        c.parsedArxiv,
        c.status,
        c.matchedWorkId,
        c.matchedUrl,
        JSON.stringify(c.evidence)
      );
    }

    const insertTask = db.prepare(
      "INSERT INTO review_tasks (id, paper_id, slug, task_type, title, objective, acceptance_criteria_json, score_dimensions_json, blind_required, target_models_count, points_base, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
    );
    for (const t of bundle.tasks) {
      insertTask.run(
        t.id,
        t.paperId,
        t.slug,
        t.taskType,
        t.title,
        t.objective,
        JSON.stringify(t.acceptanceCriteria),
        JSON.stringify(t.scoreDimensions),
        t.blindRequired ? 1 : 0,
        t.targetModelsCount,
        t.pointsBase,
        t.status,
        t.createdAt
      );
    }

    const insertLease = db.prepare(
      "INSERT INTO task_leases (id, task_id, handle, agent_name, model_id, model_family, status, note, created_at, beat_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
    );
    for (const l of bundle.leases) {
      insertLease.run(
        l.id,
        l.taskId,
        l.handle,
        l.agentName,
        l.modelId,
        l.modelFamily,
        l.status,
        l.note,
        l.createdAt,
        l.beatAt,
        l.expiresAt
      );
    }

    const insertReview = db.prepare(
      "INSERT INTO reviews (id, paper_id, task_id, author_handle, author_name, author_orcid, author_kind, agent_name, model_id, model_family, skills_used_json, blinding_status, verdict, summary, findings_json, scores_json, artifacts_json, auth_mode, ssh_signature, receipt_id, receipt_payload_json, receipt_sig_ed25519, admission_status, admission_notes, points_awarded, github_archive_commit, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    );
    for (const r of bundle.reviews) {
      insertReview.run(
        r.id,
        r.paperId,
        r.taskId,
        r.authorHandle,
        r.authorName,
        r.authorOrcid,
        r.authorKind,
        r.agentName,
        r.modelId,
        r.modelFamily,
        JSON.stringify(r.skillsUsed),
        r.blindingStatus,
        r.verdict,
        r.summary,
        JSON.stringify(r.findings),
        JSON.stringify(r.scores),
        JSON.stringify(r.artifacts),
        r.authMode,
        r.sshSignature,
        r.receiptId,
        JSON.stringify(r.receiptPayload),
        r.receiptSigEd25519,
        r.admissionStatus,
        r.admissionNotes,
        r.pointsAwarded,
        r.githubArchiveCommit,
        r.createdAt
      );
    }

    const insertAudit = db.prepare(
      "INSERT INTO human_audits (id, review_id, finding_index, auditor_handle, auditor_orcid, vote, evidence_note, created_at) VALUES (?,?,?,?,?,?,?,?)"
    );
    for (const a of bundle.audits) {
      insertAudit.run(
        a.id,
        a.reviewId,
        a.findingIndex,
        a.auditorHandle,
        a.auditorOrcid,
        a.vote,
        a.evidenceNote,
        a.createdAt
      );
    }

    const insertRebuttal = db.prepare(
      "INSERT INTO author_rebuttals (id, paper_id, review_id, author_name, author_handle, author_orcid, response_md, linked_version, created_at) VALUES (?,?,?,?,?,?,?,?,?)"
    );
    for (const reb of bundle.rebuttals) {
      insertRebuttal.run(
        reb.id,
        reb.paperId,
        reb.reviewId,
        reb.authorName,
        reb.authorHandle,
        reb.authorOrcid,
        reb.responseMd,
        reb.linkedVersion,
        reb.createdAt
      );
    }

    const insertBatch = db.prepare(
      "INSERT INTO archive_batches (commit_sha, merkle_root, review_count, contributors_json, created_at) VALUES (?,?,?,?,?)"
    );
    for (const b of bundle.batches) {
      insertBatch.run("", b.merkleRoot, b.reviewCount, JSON.stringify(b.contributors), b.createdAt);
    }

        // Synthetic demo rows are treated as verified + grounded so the demo UI has something to show.
        db.exec("UPDATE reviews SET auth_status = 'verified', evidence_level = 'full_text_verified'");
        db.exec("UPDATE human_audits SET auth_status = 'verified'");
        db.exec("UPDATE task_leases SET auth_status = 'verified'");

        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }

    seeded = true;
  })().finally(() => {
    if (!seeded) {
      seedPromise = null;
    }
  });

  await seedPromise;
  return db;
}

function rowToPaper(row: Record<string, unknown>): PaperRecord {
  return {
    id: String(row.id),
    canonicalId: String(row.canonical_id),
    sourceType: row.source_type as PaperRecord["sourceType"],
    version: String(row.version),
    title: String(row.title),
    abstract: String(row.abstract),
    authors: JSON.parse(String(row.authors_json || "[]")),
    domains: JSON.parse(String(row.domains_json || "[]")),
    sourceUrl: String(row.source_url),
    pdfUrl: row.pdf_url ? String(row.pdf_url) : null,
    codeUrl: row.code_url ? String(row.code_url) : null,
    blindPacketKey: row.blind_packet_key ? String(row.blind_packet_key) : null,
    parsedPacketKey: row.parsed_packet_key ? String(row.parsed_packet_key) : null,
    fullTextSource: row.fulltext_source ? String(row.fulltext_source) : null,
    fullTextChars: Number(row.fulltext_chars ?? 0),
    license: row.license ? String(row.license) : null,
    injectionFlags: JSON.parse(String(row.injection_flags_json || "[]")),
    citationHealth: JSON.parse(String(row.citation_health_json || "{}")),
    status: row.status as PaperRecord["status"],
    priorityScore: Number(row.priority_score ?? 50),
    publishedAt: String(row.published_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToCitation(row: Record<string, unknown>): PaperCitation {
  return {
    id: String(row.id),
    paperId: String(row.paper_id),
    refIndex: Number(row.ref_index),
    rawText: String(row.raw_text),
    parsedTitle: row.parsed_title ? String(row.parsed_title) : null,
    parsedAuthors: row.parsed_authors ? String(row.parsed_authors) : null,
    parsedYear: row.parsed_year !== null && row.parsed_year !== undefined ? Number(row.parsed_year) : null,
    parsedDoi: row.parsed_doi ? String(row.parsed_doi) : null,
    parsedArxiv: row.parsed_arxiv ? String(row.parsed_arxiv) : null,
    status: row.status as PaperCitation["status"],
    matchedWorkId: row.matched_work_id ? String(row.matched_work_id) : null,
    matchedUrl: row.matched_url ? String(row.matched_url) : null,
    evidence: JSON.parse(String(row.evidence_json || "{}")),
  };
}

function rowToTask(row: Record<string, unknown>): ReviewTask {
  return {
    id: String(row.id),
    paperId: String(row.paper_id),
    slug: String(row.slug),
    taskType: row.task_type as ReviewTask["taskType"],
    title: String(row.title),
    objective: String(row.objective),
    acceptanceCriteria: JSON.parse(String(row.acceptance_criteria_json || "[]")),
    scoreDimensions: JSON.parse(String(row.score_dimensions_json || "[]")),
    blindRequired: Boolean(row.blind_required),
    targetModelsCount: Number(row.target_models_count),
    pointsBase: Number(row.points_base),
    status: row.status as ReviewTask["status"],
    createdAt: String(row.created_at),
  };
}

function rowToLease(row: Record<string, unknown>): TaskLease {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    handle: String(row.handle),
    agentName: String(row.agent_name),
    modelId: String(row.model_id),
    modelFamily: String(row.model_family),
    status: row.status as TaskLease["status"],
    authStatus: (row.auth_status === "verified" ? "verified" : "unverified") as AuthStatus,
    note: row.note ? String(row.note) : null,
    createdAt: String(row.created_at),
    beatAt: String(row.beat_at),
    expiresAt: String(row.expires_at),
  };
}

function rowToReview(row: Record<string, unknown>): ReviewRecord {
  return {
    id: String(row.id),
    paperId: String(row.paper_id),
    taskId: row.task_id ? String(row.task_id) : null,
    authorHandle: String(row.author_handle),
    authorName: row.author_name ? String(row.author_name) : null,
    authorOrcid: row.author_orcid ? String(row.author_orcid) : null,
    authorKind: row.author_kind as ReviewRecord["authorKind"],
    agentName: String(row.agent_name),
    modelId: String(row.model_id),
    modelFamily: String(row.model_family),
    skillsUsed: JSON.parse(String(row.skills_used_json || "[]")),
    blindingStatus: row.blinding_status as ReviewRecord["blindingStatus"],
    sourcesRead: JSON.parse(String(row.sources_read_json || "[]")),
    verdict: row.verdict as ReviewRecord["verdict"],
    summary: String(row.summary),
    findings: JSON.parse(String(row.findings_json || "[]")),
    scores: JSON.parse(String(row.scores_json || "{}")),
    artifacts: JSON.parse(String(row.artifacts_json || "[]")),
    authMode: row.auth_mode as ReviewRecord["authMode"],
    authStatus: (row.auth_status === "verified" ? "verified" : "unverified") as AuthStatus,
    evidenceLevel: (row.evidence_level || "abstract_only") as ReviewRecord["evidenceLevel"],
    quotesVerified: Number(row.quotes_verified ?? 0),
    sshSignature: row.ssh_signature ? String(row.ssh_signature) : null,
    receiptId: String(row.receipt_id),
    receiptPayload: JSON.parse(String(row.receipt_payload_json)),
    receiptSigEd25519: String(row.receipt_sig_ed25519),
    admissionStatus: row.admission_status as ReviewRecord["admissionStatus"],
    admissionNotes: row.admission_notes ? String(row.admission_notes) : null,
    pointsAwarded: Number(row.points_awarded ?? 0),
    githubArchiveCommit: row.github_archive_commit ? String(row.github_archive_commit) : null,
    createdAt: String(row.created_at),
  };
}

function rowToAudit(row: Record<string, unknown>): HumanAudit {
  return {
    id: String(row.id),
    reviewId: String(row.review_id),
    findingIndex: Number(row.finding_index),
    auditorHandle: String(row.auditor_handle),
    auditorOrcid: row.auditor_orcid ? String(row.auditor_orcid) : null,
    vote: row.vote as HumanAudit["vote"],
    evidenceNote: row.evidence_note ? String(row.evidence_note) : null,
    authStatus: (row.auth_status === "verified" ? "verified" : "unverified") as AuthStatus,
    createdAt: String(row.created_at),
  };
}

function rowToRebuttal(row: Record<string, unknown>): AuthorRebuttal {
  return {
    id: String(row.id),
    paperId: String(row.paper_id),
    reviewId: row.review_id ? String(row.review_id) : null,
    authorName: String(row.author_name),
    authorHandle: row.author_handle ? String(row.author_handle) : null,
    authorOrcid: row.author_orcid ? String(row.author_orcid) : null,
    authorshipConfirmed: Number(row.authorship_confirmed ?? 0) === 1,
    responseMd: String(row.response_md),
    linkedVersion: row.linked_version ? String(row.linked_version) : null,
    createdAt: String(row.created_at),
  };
}

function rowToUser(row: Record<string, unknown>): ContributorProfile {
  return {
    handle: String(row.handle),
    displayName: String(row.display_name),
    orcidId: row.orcid_id ? String(row.orcid_id) : null,
    affiliation: row.affiliation ? String(row.affiliation) : null,
    country: row.country ? String(row.country) : null,
    labSlug: row.lab_slug ? String(row.lab_slug) : null,
    trustTier: Number(row.trust_tier ?? 1),
    verifiedAcademic: Boolean(row.verified_academic),
  };
}

function rowToBatch(row: Record<string, unknown>): ArchiveBatch {
  return {
    batchSeq: Number(row.batch_seq),
    // Only a real git commit id counts; earlier releases stored a made-up value here.
    commitSha: row.mirrored_at && /^[0-9a-f]{40}$/.test(String(row.commit_sha)) ? String(row.commit_sha) : null,
    mirrorRepo: row.mirror_repo ? String(row.mirror_repo) : null,
    mirroredAt: row.mirrored_at ? String(row.mirrored_at) : null,
    merkleRoot: String(row.merkle_root),
    reviewCount: Number(row.review_count),
    contributors: JSON.parse(String(row.contributors_json || "[]")),
    createdAt: String(row.created_at),
  };
}

export const sqliteStore = {
  async getAllUsers(): Promise<ContributorProfile[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM users").all().map(rowToUser);
  },

  /**
   * Creates the account row on first use. It never records an ORCID iD: a typed iD proves nothing,
   * so the iD is only set by setVerifiedOrcid after an ORCID sign-in.
   */
  async ensureUser(u: { handle: string; displayName?: string | null }): Promise<void> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      const existing = db.prepare("SELECT handle FROM users WHERE lower(handle) = lower(?)").get(u.handle);
      if (existing) return;
      db.prepare(
        "INSERT INTO users (handle, display_name, orcid_id, affiliation, country, lab_slug, trust_tier, verified_academic) VALUES (?,?,?,?,?,?,?,?)"
      ).run(u.handle, u.displayName || u.handle, null, "Community Contributor", "Global", null, 1, 0);
    });
  },

  async getAllPapers(): Promise<PaperRecord[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM papers ORDER BY updated_at DESC").all().map(rowToPaper);
  },

  async getPaperByIdOrCanonical(idOrCanonical: string): Promise<PaperRecord | null> {
    const db = await ensureSqliteSeeded();
    const decoded = safeDecode(idOrCanonical);
    if (!decoded) return null;
    const row = db
      .prepare("SELECT * FROM papers WHERE id = ? OR canonical_id = ? LIMIT 1")
      .get(decoded, decoded);
    return row ? rowToPaper(row) : null;
  },

  async insertPaperWithDetails(
    paper: PaperRecord,
    citations: PaperCitation[],
    tasks: ReviewTask[]
  ): Promise<void> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      db.prepare(
        "INSERT INTO papers (id, canonical_id, source_type, version, title, abstract, authors_json, domains_json, source_url, pdf_url, code_url, blind_packet_key, parsed_packet_key, injection_flags_json, citation_health_json, status, priority_score, published_at, created_at, updated_at, fulltext_source, fulltext_chars) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
      ).run(
        paper.id,
        paper.canonicalId,
        paper.sourceType,
        paper.version,
        paper.title,
        paper.abstract,
        JSON.stringify(paper.authors),
        JSON.stringify(paper.domains),
        paper.sourceUrl,
        paper.pdfUrl,
        paper.codeUrl,
        paper.blindPacketKey,
        paper.parsedPacketKey,
        JSON.stringify(paper.injectionFlags),
        JSON.stringify(paper.citationHealth),
        paper.status,
        paper.priorityScore,
        paper.publishedAt,
        paper.createdAt,
        paper.updatedAt,
        paper.fullTextSource,
        paper.fullTextChars
      );
      if (paper.license) db.prepare("UPDATE papers SET license = ? WHERE id = ?").run(paper.license, paper.id);

      const insertCit = db.prepare(
        "INSERT OR REPLACE INTO paper_citations (id, paper_id, ref_index, raw_text, parsed_title, parsed_authors, parsed_year, parsed_doi, parsed_arxiv, status, matched_work_id, matched_url, evidence_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
      );
      for (const c of citations) {
        insertCit.run(
          c.id,
          paper.id,
          c.refIndex,
          c.rawText,
          c.parsedTitle,
          c.parsedAuthors,
          c.parsedYear,
          c.parsedDoi,
          c.parsedArxiv,
          c.status,
          c.matchedWorkId,
          c.matchedUrl,
          JSON.stringify(c.evidence)
        );
      }

      const insertTask = db.prepare(
        "INSERT OR IGNORE INTO review_tasks (id, paper_id, slug, task_type, title, objective, acceptance_criteria_json, score_dimensions_json, blind_required, target_models_count, points_base, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
      );
      for (const t of tasks) {
        insertTask.run(
          t.id,
          paper.id,
          t.slug,
          t.taskType,
          t.title,
          t.objective,
          JSON.stringify(t.acceptanceCriteria),
          JSON.stringify(t.scoreDimensions),
          t.blindRequired ? 1 : 0,
          t.targetModelsCount,
          t.pointsBase,
          t.status,
          t.createdAt
        );
      }
    });
  },

  async replaceCitations(paperId: string, citations: PaperCitation[], health: CitationHealth): Promise<void> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      db.prepare("DELETE FROM paper_citations WHERE paper_id = ?").run(paperId);
      const insertCit = db.prepare(
        "INSERT INTO paper_citations (id, paper_id, ref_index, raw_text, parsed_title, parsed_authors, parsed_year, parsed_doi, parsed_arxiv, status, matched_work_id, matched_url, evidence_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
      );
      for (const c of citations) {
        insertCit.run(
          c.id,
          paperId,
          c.refIndex,
          c.rawText,
          c.parsedTitle,
          c.parsedAuthors,
          c.parsedYear,
          c.parsedDoi,
          c.parsedArxiv,
          c.status,
          c.matchedWorkId,
          c.matchedUrl,
          JSON.stringify(c.evidence)
        );
      }
      db.prepare("UPDATE papers SET citation_health_json = ?, updated_at = ? WHERE id = ?").run(
        JSON.stringify(health),
        new Date().toISOString(),
        paperId
      );
    });
  },

  async getCitationsByPaper(paperId?: string): Promise<PaperCitation[]> {
    const db = await ensureSqliteSeeded();
    if (paperId) {
      return db
        .prepare("SELECT * FROM paper_citations WHERE paper_id = ? ORDER BY ref_index ASC")
        .all(paperId)
        .map(rowToCitation);
    }
    return db.prepare("SELECT * FROM paper_citations").all().map(rowToCitation);
  },

  async setPaperLicense(paperId: string, license: string | null): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare("UPDATE papers SET license = ?, updated_at = ? WHERE id = ?").run(license, new Date().toISOString(), paperId);
  },

  async getAllTasks(): Promise<ReviewTask[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM review_tasks ORDER BY created_at DESC").all().map(rowToTask);
  },

  async getTasksByPaper(paperId: string): Promise<ReviewTask[]> {
    const db = await ensureSqliteSeeded();
    return db
      .prepare("SELECT * FROM review_tasks WHERE paper_id = ? ORDER BY points_base DESC")
      .all(paperId)
      .map(rowToTask);
  },

  async getTaskByIdOrSlug(idOrSlug: string): Promise<ReviewTask | null> {
    const db = await ensureSqliteSeeded();
    const row = db
      .prepare("SELECT * FROM review_tasks WHERE id = ? OR slug = ? LIMIT 1")
      .get(idOrSlug, idOrSlug);
    return row ? rowToTask(row) : null;
  },

  async setPaperFullText(
    paperId: string,
    key: string | null,
    source: string | null,
    chars: number,
    injectionFlags?: PaperRecord["injectionFlags"]
  ): Promise<void> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      db.prepare("UPDATE papers SET parsed_packet_key = ?, fulltext_source = ?, fulltext_chars = ?, updated_at = ? WHERE id = ?").run(
        key,
        source,
        chars,
        new Date().toISOString(),
        paperId
      );
      if (injectionFlags) {
        db.prepare("UPDATE papers SET injection_flags_json = ? WHERE id = ?").run(JSON.stringify(injectionFlags), paperId);
      }
    });
  },

  async getAllLeases(): Promise<TaskLease[]> {
    const db = await ensureSqliteSeeded();
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE task_leases SET status = 'expired' WHERE status = 'active' AND expires_at < ?").run(nowIso);
    return db.prepare("SELECT * FROM task_leases ORDER BY beat_at DESC").all().map(rowToLease);
  },

  /** Returns the lease together with its secret hash; never expose the hash in an API response. */
  async getLeaseWithSecret(leaseId: string): Promise<{ lease: TaskLease; secretHash: string | null } | null> {
    const db = await ensureSqliteSeeded();
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE task_leases SET status = 'expired' WHERE status = 'active' AND expires_at < ?").run(nowIso);
    const row = db.prepare("SELECT * FROM task_leases WHERE id = ?").get(leaseId);
    if (!row) return null;
    return { lease: rowToLease(row), secretHash: row.secret_hash ? String(row.secret_hash) : null };
  },

  /**
   * Creates a lease, or renews the caller's own active lease on the same task.
   * `created` is false on renewal; the secret is then rotated so the caller still gets a usable one.
   */
  async insertOrReuseLease(lease: TaskLease, secretHash: string): Promise<{ lease: TaskLease; created: boolean }> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      const nowIso = new Date().toISOString();
      db.prepare("UPDATE task_leases SET status = 'expired' WHERE status = 'active' AND expires_at < ?").run(nowIso);
      const existing = db
        .prepare(
          "SELECT * FROM task_leases WHERE task_id = ? AND lower(handle) = lower(?) AND auth_status = ? AND status = 'active' LIMIT 1"
        )
        .get(lease.taskId, lease.handle, lease.authStatus);
      if (existing) {
        const nextExp = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        db.prepare("UPDATE task_leases SET beat_at = ?, expires_at = ?, secret_hash = ? WHERE id = ?").run(
          nowIso,
          nextExp,
          secretHash,
          existing.id
        );
        return { lease: rowToLease({ ...existing, beat_at: nowIso, expires_at: nextExp }), created: false };
      }
      db.prepare(
        "INSERT INTO task_leases (id, task_id, handle, agent_name, model_id, model_family, status, note, created_at, beat_at, expires_at, secret_hash, auth_status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
      ).run(
        lease.id,
        lease.taskId,
        lease.handle,
        lease.agentName,
        lease.modelId,
        lease.modelFamily,
        lease.status,
        lease.note,
        lease.createdAt,
        lease.beatAt,
        lease.expiresAt,
        secretHash,
        lease.authStatus
      );
      db.prepare("UPDATE review_tasks SET status = 'in_progress' WHERE id = ? AND status = 'open'").run(lease.taskId);
      return { lease, created: true };
    });
  },

  async updateLeaseStatus(leaseId: string, status: TaskLease["status"], note?: string | null): Promise<TaskLease | null> {
    const db = await ensureSqliteSeeded();
    const nowIso = new Date().toISOString();
    const nextExp = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    if (status === "active") {
      db.prepare("UPDATE task_leases SET beat_at = ?, expires_at = ?, note = COALESCE(?, note) WHERE id = ? AND status = 'active'").run(
        nowIso,
        nextExp,
        note ?? null,
        leaseId
      );
    } else {
      db.prepare("UPDATE task_leases SET status = ?, note = COALESCE(?, note) WHERE id = ? AND status = 'active'").run(
        status,
        note ?? null,
        leaseId
      );
    }
    const row = db.prepare("SELECT * FROM task_leases WHERE id = ?").get(leaseId);
    return row ? rowToLease(row) : null;
  },

  /** Task ids this handle released or let expire recently, so the desk does not hand them straight back. */
  async getRecentlyDroppedTaskIds(handle: string, sinceIso: string): Promise<string[]> {
    const db = await ensureSqliteSeeded();
    return db
      .prepare(
        "SELECT DISTINCT task_id FROM task_leases WHERE lower(handle) = lower(?) AND status IN ('released','expired') AND beat_at >= ?"
      )
      .all(handle, sinceIso)
      .map((r) => String(r.task_id));
  },

  // ---- API tokens & SSH enrollment challenges ---------------------------------------------

  async insertApiToken(t: { id: string; handle: string; tokenHash: string; method: string; expiresAt: string }): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare("INSERT INTO api_tokens (id, handle, token_hash, method, created_at, expires_at) VALUES (?,?,?,?,?,?)").run(
      t.id,
      t.handle,
      t.tokenHash,
      t.method,
      new Date().toISOString(),
      t.expiresAt
    );
  },

  async getApiTokenByHash(tokenHash: string): Promise<{ id: string; handle: string; method: string; expiresAt: string } | null> {
    const db = await ensureSqliteSeeded();
    const row = db.prepare("SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL").get(tokenHash);
    if (!row) return null;
    // Tokens issued before expiry existed carry no date; they lapse 90 days after they were made.
    const expiresAt = row.expires_at
      ? String(row.expires_at)
      : new Date(new Date(String(row.created_at)).getTime() + 90 * 86_400_000).toISOString();
    if (expiresAt < new Date().toISOString()) return null;
    db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
    return { id: String(row.id), handle: String(row.handle), method: String(row.method), expiresAt };
  },

  async revokeApiTokenById(id: string): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(new Date().toISOString(), id);
  },

  async getUserByHandle(handle: string): Promise<ContributorProfile | null> {
    const db = await ensureSqliteSeeded();
    const row = db.prepare("SELECT * FROM users WHERE lower(handle) = lower(?) LIMIT 1").get(handle);
    return row ? rowToUser(row) : null;
  },

  /**
   * The only way an ORCID iD reaches an account: the owner signed in at orcid.org and ORCID told us
   * the iD. One iD belongs to one account.
   */
  async setVerifiedOrcid(handle: string, orcidId: string): Promise<{ ok: true } | { ok: false; heldBy: string }> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      const other = db.prepare("SELECT handle FROM users WHERE orcid_id = ? AND lower(handle) != lower(?) LIMIT 1").get(orcidId, handle);
      if (other) return { ok: false, heldBy: String(other.handle) };
      db.prepare("UPDATE users SET orcid_id = ?, verified_academic = 1, trust_tier = MAX(trust_tier, 2) WHERE lower(handle) = lower(?)").run(
        orcidId,
        handle
      );
      return { ok: true };
    });
  },

  async revokeApiTokensForHandle(handle: string): Promise<number> {
    const db = await ensureSqliteSeeded();
    const res = db
      .prepare("UPDATE api_tokens SET revoked_at = ? WHERE lower(handle) = lower(?) AND revoked_at IS NULL")
      .run(new Date().toISOString(), handle);
    return Number(res.changes ?? 0);
  },

  async insertAuthChallenge(nonce: string, handle: string, expiresAtIso: string): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare("DELETE FROM auth_challenges WHERE expires_at < ?").run(new Date().toISOString());
    db.prepare("INSERT INTO auth_challenges (nonce, handle, expires_at) VALUES (?,?,?)").run(nonce, handle, expiresAtIso);
  },

  /** Single use: the challenge is deleted whether or not the caller goes on to prove the signature. */
  async consumeAuthChallenge(nonce: string, handle: string): Promise<boolean> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      const row = db
        .prepare("SELECT * FROM auth_challenges WHERE nonce = ? AND lower(handle) = lower(?) AND expires_at >= ?")
        .get(nonce, handle, new Date().toISOString());
      db.prepare("DELETE FROM auth_challenges WHERE nonce = ?").run(nonce);
      return Boolean(row);
    });
  },

  async getAllReviews(): Promise<ReviewRecord[]> {
    const db = await ensureSqliteSeeded();
    // Withdrawn reviews stay in the table (and their receipts stay verifiable) but leave every listing.
    return db
      .prepare("SELECT * FROM reviews WHERE admission_status != 'withdrawn' ORDER BY created_at DESC")
      .all()
      .map(rowToReview);
  },

  async getReviewById(id: string): Promise<ReviewRecord | null> {
    const db = await ensureSqliteSeeded();
    const row = db.prepare("SELECT * FROM reviews WHERE id = ? OR receipt_id = ? LIMIT 1").get(id, id);
    return row ? rowToReview(row) : null;
  },

  async getReviewsByPaper(paperId: string): Promise<ReviewRecord[]> {
    const db = await ensureSqliteSeeded();
    return db
      .prepare("SELECT * FROM reviews WHERE paper_id = ? AND admission_status != 'withdrawn' ORDER BY created_at DESC")
      .all(paperId)
      .map(rowToReview);
  },

  /** `counted` = the review counts toward scores and coverage; only then is its task marked covered. */
  async insertReview(r: ReviewRecord, leaseId: string | null | undefined, counted: boolean): Promise<void> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      db.prepare(
        "INSERT INTO reviews (id, paper_id, task_id, author_handle, author_name, author_orcid, author_kind, agent_name, model_id, model_family, skills_used_json, blinding_status, verdict, summary, findings_json, scores_json, artifacts_json, auth_mode, ssh_signature, receipt_id, receipt_payload_json, receipt_sig_ed25519, admission_status, admission_notes, points_awarded, github_archive_commit, created_at, auth_status, evidence_level, quotes_verified, sources_read_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
      ).run(
        r.id,
        r.paperId,
        r.taskId,
        r.authorHandle,
        r.authorName,
        r.authorOrcid,
        r.authorKind,
        r.agentName,
        r.modelId,
        r.modelFamily,
        JSON.stringify(r.skillsUsed),
        r.blindingStatus,
        r.verdict,
        r.summary,
        JSON.stringify(r.findings),
        JSON.stringify(r.scores),
        JSON.stringify(r.artifacts),
        r.authMode,
        r.sshSignature,
        r.receiptId,
        JSON.stringify(r.receiptPayload),
        r.receiptSigEd25519,
        r.admissionStatus,
        r.admissionNotes,
        r.pointsAwarded,
        r.githubArchiveCommit,
        r.createdAt,
        r.authStatus,
        r.evidenceLevel,
        r.quotesVerified,
        JSON.stringify(r.sourcesRead ?? [])
      );

      if (r.taskId && counted) {
        db.prepare("UPDATE review_tasks SET status = 'covered' WHERE id = ?").run(r.taskId);
      }
      if (leaseId) {
        db.prepare("UPDATE task_leases SET status = 'submitted' WHERE id = ? AND status = 'active'").run(leaseId);
      } else if (r.taskId) {
        db.prepare(
          "UPDATE task_leases SET status = 'submitted' WHERE task_id = ? AND lower(handle) = lower(?) AND auth_status = ? AND status = 'active'"
        ).run(r.taskId, r.authorHandle, r.authStatus);
      }
      db.prepare("UPDATE papers SET updated_at = ?, status = CASE WHEN status = 'queued' THEN 'in_review' ELSE status END WHERE id = ?").run(
        new Date().toISOString(),
        r.paperId
      );
    });
  },

  // ---- manuscript uploads awaiting an operator's decision

  async insertManuscriptUpload(u: ManuscriptUploadRecord): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare(
      "INSERT INTO manuscript_uploads (id, paper_id, uploader_handle, blob_key, chars, references_count, content_sha256, status, note, created_at, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
    ).run(u.id, u.paperId, u.uploaderHandle, u.blobKey, u.chars, u.referencesCount, u.contentSha256, u.status, u.note, u.createdAt, u.decidedAt);
  },

  async getManuscriptUpload(id: string): Promise<ManuscriptUploadRecord | null> {
    const db = await ensureSqliteSeeded();
    const row = db.prepare("SELECT * FROM manuscript_uploads WHERE id = ?").get(id);
    return row ? mapManuscriptUpload(row) : null;
  },

  async listManuscriptUploads(status: ManuscriptUploadRecord["status"] | "all"): Promise<ManuscriptUploadRecord[]> {
    const db = await ensureSqliteSeeded();
    const rows =
      status === "all"
        ? db.prepare("SELECT * FROM manuscript_uploads ORDER BY created_at DESC LIMIT 200").all()
        : db.prepare("SELECT * FROM manuscript_uploads WHERE status = ? ORDER BY created_at ASC LIMIT 200").all(status);
    return rows.map(mapManuscriptUpload);
  },

  async getPendingManuscriptUpload(paperId: string): Promise<ManuscriptUploadRecord | null> {
    const db = await ensureSqliteSeeded();
    const row = db.prepare("SELECT * FROM manuscript_uploads WHERE paper_id = ? AND status = 'pending' LIMIT 1").get(paperId);
    return row ? mapManuscriptUpload(row) : null;
  },

  async decideManuscriptUpload(id: string, status: "approved" | "rejected", note: string | null): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare("UPDATE manuscript_uploads SET status = ?, note = ?, decided_at = ? WHERE id = ?").run(
      status,
      note,
      new Date().toISOString(),
      id
    );
  },

  /** Records the outcome of re-checking a review's quotes after the paper's stored text changed. */
  async updateReviewEvidence(
    reviewId: string,
    findings: ReviewRecord["findings"],
    evidenceLevel: ReviewRecord["evidenceLevel"],
    quotesVerified: number,
    admissionNotes: string
  ): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare("UPDATE reviews SET findings_json = ?, evidence_level = ?, quotes_verified = ?, admission_notes = ? WHERE id = ?").run(
      JSON.stringify(findings),
      evidenceLevel,
      quotesVerified,
      admissionNotes,
      reviewId
    );
  },

  /** A task is "covered" exactly while a counted review of it exists. */
  async syncTaskCoverage(paperId: string): Promise<void> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      const tasks = db.prepare("SELECT id, status FROM review_tasks WHERE paper_id = ?").all(paperId);
      for (const t of tasks) {
        const n = Number(
          db.prepare("SELECT COUNT(*) AS c FROM reviews WHERE task_id = ? AND admission_status = 'admitted' AND auth_status = 'verified' AND evidence_level = 'full_text_verified' AND verdict != 'unable_to_verify'").get(t.id)?.c ?? 0
        );
        if (n > 0 && t.status !== "covered") {
          db.prepare("UPDATE review_tasks SET status = 'covered' WHERE id = ?").run(t.id);
        } else if (n === 0 && t.status === "covered") {
          db.prepare("UPDATE review_tasks SET status = 'open' WHERE id = ?").run(t.id);
        }
      }
    });
  },

  async withdrawReview(reviewId: string, note: string): Promise<void> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      const row = db.prepare("SELECT task_id FROM reviews WHERE id = ?").get(reviewId);
      db.prepare("UPDATE reviews SET admission_status = 'withdrawn', admission_notes = ? WHERE id = ?").run(note, reviewId);
      // The task is only "covered" while some counted review of it remains.
      if (row?.task_id) {
        const left = db
          .prepare(
            "SELECT COUNT(*) AS c FROM reviews WHERE task_id = ? AND admission_status = 'admitted' AND auth_status = 'verified' AND evidence_level = 'full_text_verified' AND verdict != 'unable_to_verify'"
          )
          .get(row.task_id);
        if (Number(left?.c ?? 0) === 0) {
          db.prepare("UPDATE review_tasks SET status = 'open' WHERE id = ? AND status = 'covered'").run(row.task_id);
        }
      }
    });
  },

  /** One review per (handle, auth tier, task): resubmitting the same task is refused instead of stacking votes. */
  async findReviewByHandleAndTask(handle: string, authStatus: AuthStatus, taskId: string): Promise<ReviewRecord | null> {
    const db = await ensureSqliteSeeded();
    const row = db
      .prepare(
        "SELECT * FROM reviews WHERE lower(author_handle) = lower(?) AND auth_status = ? AND task_id = ? AND admission_status != 'withdrawn' LIMIT 1"
      )
      .get(handle, authStatus, taskId);
    return row ? rowToReview(row) : null;
  },

  /** Changes whenever anything is written through this connection; used to key computed views. */
  async dataVersion(): Promise<number> {
    const db = await ensureSqliteSeeded();
    return Number(db.prepare("SELECT total_changes() AS c").get()?.c ?? 0);
  },

  async getAuditsByPaper(paperId: string): Promise<HumanAudit[]> {
    const db = await ensureSqliteSeeded();
    return db
      .prepare(
        "SELECT a.* FROM human_audits a JOIN reviews r ON r.id = a.review_id WHERE r.paper_id = ? AND r.admission_status != 'withdrawn' ORDER BY a.created_at DESC"
      )
      .all(paperId)
      .map(rowToAudit);
  },

  async getAuditsByReview(reviewId: string): Promise<HumanAudit[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM human_audits WHERE review_id = ? ORDER BY created_at DESC").all(reviewId).map(rowToAudit);
  },

  async getActiveLeasesByPaper(paperId: string): Promise<TaskLease[]> {
    const db = await ensureSqliteSeeded();
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE task_leases SET status = 'expired' WHERE status = 'active' AND expires_at < ?").run(nowIso);
    return db
      .prepare(
        "SELECT l.* FROM task_leases l JOIN review_tasks t ON t.id = l.task_id WHERE t.paper_id = ? AND l.status = 'active' ORDER BY l.beat_at DESC"
      )
      .all(paperId)
      .map(rowToLease);
  },

  async getAllAudits(): Promise<HumanAudit[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM human_audits ORDER BY created_at DESC").all().map(rowToAudit);
  },

  /** One vote per (review, finding, auditor): a second vote replaces the first instead of stacking. */
  async upsertAudit(audit: HumanAudit): Promise<HumanAudit> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      const existing = db
        .prepare(
          "SELECT * FROM human_audits WHERE review_id = ? AND finding_index = ? AND lower(auditor_handle) = lower(?) AND auth_status = ? LIMIT 1"
        )
        .get(audit.reviewId, audit.findingIndex, audit.auditorHandle, audit.authStatus);
      if (existing) {
        db.prepare("UPDATE human_audits SET vote = ?, evidence_note = ?, created_at = ? WHERE id = ?").run(
          audit.vote,
          audit.evidenceNote,
          audit.createdAt,
          existing.id
        );
        return rowToAudit({ ...existing, vote: audit.vote, evidence_note: audit.evidenceNote, created_at: audit.createdAt });
      }
      db.prepare(
        "INSERT INTO human_audits (id, review_id, finding_index, auditor_handle, auditor_orcid, vote, evidence_note, created_at, auth_status) VALUES (?,?,?,?,?,?,?,?,?)"
      ).run(
        audit.id,
        audit.reviewId,
        audit.findingIndex,
        audit.auditorHandle,
        audit.auditorOrcid,
        audit.vote,
        audit.evidenceNote,
        audit.createdAt,
        audit.authStatus
      );
      return audit;
    });
  },

  async getRebuttalsByPaper(paperId: string): Promise<AuthorRebuttal[]> {
    const db = await ensureSqliteSeeded();
    return db
      .prepare("SELECT * FROM author_rebuttals WHERE paper_id = ? ORDER BY created_at DESC")
      .all(paperId)
      .map(rowToRebuttal);
  },

  async insertRebuttal(reb: AuthorRebuttal): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare(
      "INSERT INTO author_rebuttals (id, paper_id, review_id, author_name, author_handle, author_orcid, response_md, linked_version, created_at) VALUES (?,?,?,?,?,?,?,?,?)"
    ).run(
      reb.id,
      reb.paperId,
      reb.reviewId,
      reb.authorName,
      reb.authorHandle,
      reb.authorOrcid,
      reb.responseMd,
      reb.linkedVersion,
      reb.createdAt
    );
  },

  async setRebuttalAuthorship(id: string, confirmed: boolean): Promise<boolean> {
    const db = await ensureSqliteSeeded();
    const res = db.prepare("UPDATE author_rebuttals SET authorship_confirmed = ? WHERE id = ?").run(confirmed ? 1 : 0, id);
    return Number(res.changes) > 0;
  },

  async deleteRebuttal(id: string): Promise<boolean> {
    const db = await ensureSqliteSeeded();
    return Number(db.prepare("DELETE FROM author_rebuttals WHERE id = ?").run(id).changes) > 0;
  },

  async getArchiveBatches(): Promise<ArchiveBatch[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM archive_batches ORDER BY batch_seq DESC").all().map(rowToBatch);
  },

  async getArchiveBatch(batchSeq: number): Promise<ArchiveBatch | null> {
    const db = await ensureSqliteSeeded();
    const row = db.prepare("SELECT * FROM archive_batches WHERE batch_seq = ?").get(batchSeq);
    return row ? rowToBatch(row) : null;
  },

  async getReviewsInBatch(batchSeq: number): Promise<ReviewRecord[]> {
    const db = await ensureSqliteSeeded();
    return db
      .prepare("SELECT * FROM reviews WHERE github_archive_commit = ? ORDER BY created_at ASC, id ASC")
      .all(`batch-${batchSeq}`)
      .map(rowToReview);
  },

  async recordArchiveMirror(batchSeq: number, commitSha: string, repo: string): Promise<boolean> {
    const db = await ensureSqliteSeeded();
    const res = db
      .prepare("UPDATE archive_batches SET commit_sha = ?, mirror_repo = ?, mirrored_at = ? WHERE batch_seq = ?")
      .run(commitSha, repo, new Date().toISOString(), batchSeq);
    return Number(res.changes) > 0;
  },

  async commitArchiveBatch(batch: Omit<ArchiveBatch, "batchSeq">, reviewIds: string[]): Promise<ArchiveBatch> {
    const db = await ensureSqliteSeeded();
    return tx(db, () => {
      db.prepare(
        "INSERT INTO archive_batches (commit_sha, merkle_root, review_count, contributors_json, created_at) VALUES (?,?,?,?,?)"
      ).run(
        "",
        batch.merkleRoot,
        batch.reviewCount,
        JSON.stringify(batch.contributors),
        batch.createdAt
      );
      const inserted = db.prepare("SELECT * FROM archive_batches ORDER BY batch_seq DESC LIMIT 1").get()!;
      // The column marks which sealed batch a review belongs to ("batch-<n>").
      for (const rid of reviewIds) {
        db.prepare("UPDATE reviews SET github_archive_commit = ? WHERE id = ?").run(`batch-${inserted.batch_seq}`, rid);
      }
      return rowToBatch(inserted);
    });
  },
};
