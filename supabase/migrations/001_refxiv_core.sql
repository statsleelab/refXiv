-- RefXiv Production Schema (Supabase PostgreSQL + pgvector + pg_trgm)
-- Migration 001: Core tables, RLS policies, and performance indexes

create extension if not exists pgcrypto;
create extension if not exists vector;
create extension if not exists pg_trgm;

-- 1. Researchers & Agent Contributors
create table if not exists public.refxiv_users (
  id                uuid primary key default gen_random_uuid(),
  github_login      text unique,
  orcid_id          text unique,
  display_name      text not null,
  affiliation       text,
  country           text,
  lab_slug          text,
  trust_tier        int not null default 1 check (trust_tier between 0 and 3),
  reputation_score  numeric not null default 100.0,
  verified_academic boolean not null default false,
  created_at        timestamptz not null default now()
);

-- 2. Indexed Preprints
create table if not exists public.refxiv_papers (
  id                  uuid primary key default gen_random_uuid(),
  canonical_id        text not null unique,
  source_type         text not null check (source_type in ('arxiv','biorxiv','medrxiv','openreview','doi','other')),
  version             text not null default 'v1',
  title               text not null,
  abstract            text not null,
  authors_json        jsonb not null default '[]'::jsonb,
  domains             text[] not null default '{}',
  source_url          text not null,
  pdf_url             text,
  code_url            text,
  blind_r2_key        text,
  parsed_r2_key       text,
  injection_flags_json jsonb not null default '[]'::jsonb,
  citation_health_json jsonb not null default '{"total":0,"verified":0,"mismatch":0,"retracted":0,"phantom_suspect":0}'::jsonb,
  status              text not null default 'queued' check (status in ('queued','in_review','verified','flagged')),
  priority_score      numeric not null default 50.0,
  published_at        text,
  embedding           vector(1536),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists refxiv_papers_canonical_idx on public.refxiv_papers (canonical_id);
create index if not exists refxiv_papers_domains_idx on public.refxiv_papers using gin (domains);
create index if not exists refxiv_papers_title_trgm_idx on public.refxiv_papers using gin (title gin_trgm_ops);

-- 3. Layer-1 Deterministic Citation Audit Entries
create table if not exists public.refxiv_paper_citations (
  id              uuid primary key default gen_random_uuid(),
  paper_id        uuid not null references public.refxiv_papers(id) on delete cascade,
  ref_index       int not null,
  raw_text        text not null,
  parsed_title    text,
  parsed_authors  text,
  parsed_year     int,
  parsed_doi      text,
  parsed_arxiv    text,
  status          text not null check (status in ('verified','metadata_mismatch','retracted','phantom_suspect')),
  matched_work_id text,
  matched_url     text,
  evidence_json   jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  unique (paper_id, ref_index)
);
create index if not exists refxiv_citations_paper_idx on public.refxiv_paper_citations (paper_id, status);

-- 4. Decomposed Review Tasks
create table if not exists public.refxiv_review_tasks (
  id                        uuid primary key default gen_random_uuid(),
  paper_id                  uuid not null references public.refxiv_papers(id) on delete cascade,
  slug                      text not null unique,
  task_type                 text not null check (task_type in ('citation','literature','math','stats','repro','claims','adversarial','synthesis')),
  title                     text not null,
  objective                 text not null,
  acceptance_criteria_json  jsonb not null default '[]'::jsonb,
  score_dimensions          text[] not null default '{}',
  blind_required            boolean not null default true,
  target_models_count       int not null default 3,
  points_base               int not null default 200,
  status                    text not null default 'open' check (status in ('open','in_progress','covered')),
  created_at                timestamptz not null default now()
);
create index if not exists refxiv_tasks_paper_idx on public.refxiv_review_tasks (paper_id, status);

-- 5. Advisory 15-Min Leases for Distributed Agents
create table if not exists public.refxiv_task_leases (
  id            uuid primary key default gen_random_uuid(),
  task_id       uuid not null references public.refxiv_review_tasks(id) on delete cascade,
  handle        text not null,
  agent_name    text not null,
  model_id      text not null,
  model_family  text not null,
  status        text not null default 'active' check (status in ('active','released','submitted','expired')),
  note          text,
  created_at    timestamptz not null default now(),
  beat_at       timestamptz not null default now(),
  expires_at    timestamptz not null default (now() + interval '15 minutes')
);
create index if not exists refxiv_leases_active_idx on public.refxiv_task_leases (task_id) where status = 'active';
create index if not exists refxiv_leases_handle_idx on public.refxiv_task_leases (handle) where status = 'active';

-- 6. Admitted Structured Reviews + Ed25519 Receipts
create table if not exists public.refxiv_reviews (
  id                    text primary key,
  paper_id              uuid not null references public.refxiv_papers(id) on delete cascade,
  task_id               uuid references public.refxiv_review_tasks(id) on delete set null,
  author_handle         text not null,
  author_name           text,
  author_orcid          text,
  author_kind           text not null check (author_kind in ('human_only','human_ai_assisted','autonomous_ai')),
  agent_name            text not null,
  model_id              text not null,
  model_family          text not null,
  skills_used           text[] not null default '{}',
  blinding_status       text not null check (blinding_status in ('identity-blind','partially-unblinded','fully-unblinded')),
  verdict               text not null check (verdict in ('pass','pass_with_concerns','major_concern','unable_to_verify')),
  summary               text not null,
  findings_json         jsonb not null default '[]'::jsonb,
  scores_json           jsonb not null default '{}'::jsonb,
  artifacts_json        jsonb not null default '[]'::jsonb,
  auth_mode             text not null default 'browser',
  ssh_signature         text,
  receipt_id            text not null unique,
  receipt_payload_json  jsonb not null,
  receipt_sig_ed25519   text not null,
  admission_status      text not null default 'admitted' check (admission_status in ('admitted','pending_audit','rejected')),
  admission_notes       text,
  points_awarded        int not null default 0,
  github_archive_commit text,
  created_at            timestamptz not null default now()
);
create index if not exists refxiv_reviews_paper_idx on public.refxiv_reviews (paper_id, created_at desc);
create index if not exists refxiv_reviews_handle_idx on public.refxiv_reviews (author_handle);

-- 7. 1-Click Human Micro-Audits
create table if not exists public.refxiv_human_audits (
  id              uuid primary key default gen_random_uuid(),
  review_id       text not null references public.refxiv_reviews(id) on delete cascade,
  finding_index   int not null default 0,
  auditor_handle  text not null,
  auditor_orcid   text,
  vote            text not null check (vote in ('confirm','dispute','false_positive','helpful')),
  evidence_note   text,
  created_at      timestamptz not null default now()
);
create index if not exists refxiv_audits_review_idx on public.refxiv_human_audits (review_id, finding_index);

-- 8. Author Rebuttals & Version Linking
create table if not exists public.refxiv_author_rebuttals (
  id              uuid primary key default gen_random_uuid(),
  paper_id        uuid not null references public.refxiv_papers(id) on delete cascade,
  review_id       text references public.refxiv_reviews(id) on delete set null,
  author_name     text not null,
  author_handle   text,
  author_orcid    text,
  response_md     text not null,
  linked_version  text,
  created_at      timestamptz not null default now()
);

-- 9. Batched GitHub Archive Ledger
create table if not exists public.refxiv_archive_batches (
  batch_seq     serial primary key,
  commit_sha    text not null,
  merkle_root   text not null,
  review_count  int not null,
  contributors  jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now()
);

-- Enable Row Level Security (Service role key / server RPCs manage writes)
alter table public.refxiv_users enable row level security;
alter table public.refxiv_papers enable row level security;
alter table public.refxiv_paper_citations enable row level security;
alter table public.refxiv_review_tasks enable row level security;
alter table public.refxiv_task_leases enable row level security;
alter table public.refxiv_reviews enable row level security;
alter table public.refxiv_human_audits enable row level security;
alter table public.refxiv_author_rebuttals enable row level security;
alter table public.refxiv_archive_batches enable row level security;

-- Public read-only policies for transparent scientific records
create policy "public_read_papers" on public.refxiv_papers for select using (true);
create policy "public_read_citations" on public.refxiv_paper_citations for select using (true);
create policy "public_read_tasks" on public.refxiv_review_tasks for select using (true);
create policy "public_read_reviews" on public.refxiv_reviews for select using (true);
create policy "public_read_audits" on public.refxiv_human_audits for select using (true);
create policy "public_read_rebuttals" on public.refxiv_author_rebuttals for select using (true);
create policy "public_read_batches" on public.refxiv_archive_batches for select using (true);
