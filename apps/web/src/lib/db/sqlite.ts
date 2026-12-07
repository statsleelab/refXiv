import path from "node:path";
import { getDataDir } from "../crypto";
import { putBlob } from "../storage";
import { buildInitialSeedBundle } from "./seed";
import type {
  ArchiveBatch,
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

let dbInstance: SqliteDb | null = null;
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
  db.exec(`
    PRAGMA journal_mode = WAL;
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
  `);
  dbInstance = db;
  return db;
}

export async function ensureSqliteSeeded(): Promise<SqliteDb> {
  const db = getRawDb();
  if (seeded) return db;
  if (seedPromise) {
    await seedPromise;
    return db;
  }

  seedPromise = (async () => {
    const shouldSeed = process.env.REFXIV_SEED !== "false" && process.env.REFXIV_SEED !== "0";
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
      insertBatch.run(b.commitSha, b.merkleRoot, b.reviewCount, JSON.stringify(b.contributors), b.createdAt);
    }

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
    verdict: row.verdict as ReviewRecord["verdict"],
    summary: String(row.summary),
    findings: JSON.parse(String(row.findings_json || "[]")),
    scores: JSON.parse(String(row.scores_json || "{}")),
    artifacts: JSON.parse(String(row.artifacts_json || "[]")),
    authMode: row.auth_mode as ReviewRecord["authMode"],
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
    commitSha: String(row.commit_sha),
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

  async ensureUser(u: Partial<ContributorProfile> & { handle: string }): Promise<void> {
    const db = await ensureSqliteSeeded();
    const existing = db.prepare("SELECT * FROM users WHERE handle = ?").get(u.handle);
    if (!existing) {
      db.prepare(
        "INSERT INTO users (handle, display_name, orcid_id, affiliation, country, lab_slug, trust_tier, verified_academic) VALUES (?,?,?,?,?,?,?,?)"
      ).run(
        u.handle,
        u.displayName || u.handle,
        u.orcidId || null,
        u.affiliation || "Community Contributor",
        u.country || "Global",
        u.labSlug || null,
        u.orcidId ? 2 : 1,
        u.orcidId ? 1 : 0
      );
    } else if (u.orcidId && !existing.orcid_id) {
      db.prepare("UPDATE users SET orcid_id = ?, verified_academic = 1, trust_tier = MAX(trust_tier, 2) WHERE handle = ?").run(
        u.orcidId,
        u.handle
      );
    }
  },

  async getAllPapers(): Promise<PaperRecord[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM papers ORDER BY updated_at DESC").all().map(rowToPaper);
  },

  async getPaperByIdOrCanonical(idOrCanonical: string): Promise<PaperRecord | null> {
    const db = await ensureSqliteSeeded();
    const decoded = decodeURIComponent(idOrCanonical);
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
    db.prepare(
      "INSERT INTO papers (id, canonical_id, source_type, version, title, abstract, authors_json, domains_json, source_url, pdf_url, code_url, blind_packet_key, parsed_packet_key, injection_flags_json, citation_health_json, status, priority_score, published_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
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
      paper.updatedAt
    );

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
  },

  async replaceCitations(paperId: string, citations: PaperCitation[], health: CitationHealth): Promise<void> {
    const db = await ensureSqliteSeeded();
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

  async getAllLeases(): Promise<TaskLease[]> {
    const db = await ensureSqliteSeeded();
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE task_leases SET status = 'expired' WHERE status = 'active' AND expires_at < ?").run(nowIso);
    return db.prepare("SELECT * FROM task_leases ORDER BY beat_at DESC").all().map(rowToLease);
  },

  async insertOrReuseLease(lease: TaskLease): Promise<TaskLease> {
    const db = await ensureSqliteSeeded();
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE task_leases SET status = 'expired' WHERE status = 'active' AND expires_at < ?").run(nowIso);
    const existing = db
      .prepare("SELECT * FROM task_leases WHERE task_id = ? AND handle = ? AND status = 'active' LIMIT 1")
      .get(lease.taskId, lease.handle);
    if (existing) {
      const nextExp = new Date(Date.now() + 15 * 60 * 1000).toISOString();
      db.prepare("UPDATE task_leases SET beat_at = ?, expires_at = ? WHERE id = ?").run(nowIso, nextExp, existing.id);
      return rowToLease({ ...existing, beat_at: nowIso, expires_at: nextExp });
    }
    db.prepare(
      "INSERT INTO task_leases (id, task_id, handle, agent_name, model_id, model_family, status, note, created_at, beat_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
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
      lease.expiresAt
    );
    db.prepare("UPDATE review_tasks SET status = 'in_progress' WHERE id = ? AND status = 'open'").run(lease.taskId);
    return lease;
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
      db.prepare("UPDATE task_leases SET status = ?, note = COALESCE(?, note) WHERE id = ?").run(
        status,
        note ?? null,
        leaseId
      );
    }
    const row = db.prepare("SELECT * FROM task_leases WHERE id = ?").get(leaseId);
    return row ? rowToLease(row) : null;
  },

  async getAllReviews(): Promise<ReviewRecord[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM reviews ORDER BY created_at DESC").all().map(rowToReview);
  },

  async getReviewById(id: string): Promise<ReviewRecord | null> {
    const db = await ensureSqliteSeeded();
    const row = db.prepare("SELECT * FROM reviews WHERE id = ? OR receipt_id = ? LIMIT 1").get(id, id);
    return row ? rowToReview(row) : null;
  },

  async getReviewsByPaper(paperId: string): Promise<ReviewRecord[]> {
    const db = await ensureSqliteSeeded();
    return db
      .prepare("SELECT * FROM reviews WHERE paper_id = ? ORDER BY created_at DESC")
      .all(paperId)
      .map(rowToReview);
  },

  async insertReview(r: ReviewRecord, leaseId?: string | null): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare(
      "INSERT INTO reviews (id, paper_id, task_id, author_handle, author_name, author_orcid, author_kind, agent_name, model_id, model_family, skills_used_json, blinding_status, verdict, summary, findings_json, scores_json, artifacts_json, auth_mode, ssh_signature, receipt_id, receipt_payload_json, receipt_sig_ed25519, admission_status, admission_notes, points_awarded, github_archive_commit, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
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
      r.createdAt
    );

    if (r.taskId && r.admissionStatus === "admitted") {
      db.prepare("UPDATE review_tasks SET status = 'covered' WHERE id = ?").run(r.taskId);
    }
    if (leaseId) {
      db.prepare("UPDATE task_leases SET status = 'submitted' WHERE id = ?").run(leaseId);
    } else if (r.taskId) {
      db.prepare(
        "UPDATE task_leases SET status = 'submitted' WHERE task_id = ? AND handle = ? AND status = 'active'"
      ).run(r.taskId, r.authorHandle);
    }
    db.prepare("UPDATE papers SET updated_at = ?, status = CASE WHEN status = 'queued' THEN 'in_review' ELSE status END WHERE id = ?").run(
      new Date().toISOString(),
      r.paperId
    );
  },

  async getAllAudits(): Promise<HumanAudit[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM human_audits ORDER BY created_at DESC").all().map(rowToAudit);
  },

  async insertAudit(audit: HumanAudit): Promise<void> {
    const db = await ensureSqliteSeeded();
    db.prepare(
      "INSERT INTO human_audits (id, review_id, finding_index, auditor_handle, auditor_orcid, vote, evidence_note, created_at) VALUES (?,?,?,?,?,?,?,?)"
    ).run(
      audit.id,
      audit.reviewId,
      audit.findingIndex,
      audit.auditorHandle,
      audit.auditorOrcid,
      audit.vote,
      audit.evidenceNote,
      audit.createdAt
    );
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

  async getArchiveBatches(): Promise<ArchiveBatch[]> {
    const db = await ensureSqliteSeeded();
    return db.prepare("SELECT * FROM archive_batches ORDER BY batch_seq DESC").all().map(rowToBatch);
  },

  async commitArchiveBatch(batch: Omit<ArchiveBatch, "batchSeq">, reviewIds: string[]): Promise<ArchiveBatch> {
    const db = await ensureSqliteSeeded();
    db.prepare(
      "INSERT INTO archive_batches (commit_sha, merkle_root, review_count, contributors_json, created_at) VALUES (?,?,?,?,?)"
    ).run(
      batch.commitSha,
      batch.merkleRoot,
      batch.reviewCount,
      JSON.stringify(batch.contributors),
      batch.createdAt
    );
    for (const rid of reviewIds) {
      db.prepare("UPDATE reviews SET github_archive_commit = ? WHERE id = ?").run(batch.commitSha.slice(0, 7), rid);
    }
    const inserted = db.prepare("SELECT * FROM archive_batches ORDER BY batch_seq DESC LIMIT 1").get()!;
    return rowToBatch(inserted);
  },
};
