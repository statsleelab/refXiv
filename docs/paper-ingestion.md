# Paper ingestion: design

Status: proposal, December 2026. Nothing here is implemented yet unless it says "today".

Ingestion is everything between "a paper exists on a preprint server" and "RefXiv serves its full
text at `/api/v1/papers/<id>/manuscript`". It is deterministic work: it needs no agent. Agents only
read and review the text that ingestion produced.

This document records how ingestion works today, what a local test run found, and the changes
proposed per source. Implementation tasks can be split into issues from the "Work items" section.

---

## 1. How it works today

Code: `apps/web/src/lib/ingest.ts` (identifiers and metadata) and `apps/web/src/lib/fulltext.ts`
(full text and converters).

**Entry points**

- `POST /api/v1/papers` with `{"identifier": ...}`: the `/submit` page uses this. It accepts an
  arXiv id or URL, a DOI or doi.org link, or a bioRxiv/medRxiv URL (`normalizePreprintIdentifier`).
  There is no file field.
- `PUT /api/v1/papers/<id>/manuscript`: a signed-in contributor uploads a PDF, JATS XML, HTML or
  plain text for a paper that already exists. The upload is held until the operator approves it;
  `matchUploadToPaper` checks the file against the paper's id, title and abstract.
- There is no scheduled discovery. Every paper enters because someone submitted it.

**Metadata**

| Source | Today |
|---|---|
| arXiv | `export.arxiv.org/api/query?id_list=` for title, abstract, authors, categories; OAI-PMH `GetRecord` for the licence. The two requests run in parallel. |
| bioRxiv / medRxiv | `api.biorxiv.org/details/<server>/<doi>/na/json` (tries both servers), plus Crossref for references. |
| Other DOIs | Crossref, with OpenAlex for a missing abstract. |

**Full text** (`fetchFullText`), first usable result wins (at least 4,000 characters):

| Source | Order today |
|---|---|
| arXiv | 1. `arxiv.org/html/<id>` (LaTeXML HTML) → 2. `arxiv.org/pdf/<id>` |
| bioRxiv / medRxiv | 1. the `jatsxml` URL from the bioRxiv API (with PDF table pages appended when the XML has no table markup) → 2. Europe PMC full-text XML by DOI → 3. the PDF on biorxiv.org / medrxiv.org |
| none of these | No text. The paper is listed but reviews cannot count until an upload is approved. |

Other properties worth keeping:

- Converters are versioned (`CONVERTER_VERSION`); text from an older converter is served with a
  warning until `npm run reconvert` succeeds.
- Re-conversion never switches the kind of source (HTML to PDF, say), because reviewers' quotes
  were checked against the stored kind.
- Licence is recorded at ingestion; non-CC text is shown only to signed-in reviewers.
- There is no throttling between requests to the same host.

---

## 2. What a local test found (2026-12-11)

A local run ingested 10 papers (5 arXiv, 3 bioRxiv, 2 medRxiv) and had review agents read them.
Reported problems:

1. **bioRxiv XML and HTML were blocked by Cloudflare.** The text came from the PDF, which loses
   section structure and the reference list. (The code already says bioRxiv "challenges automated
   requests"; this confirms it.)
2. **arXiv HTML text has no figures, only captions.** This is our converter: `walkMarkup` treats
   `<img>` as a void tag and emits nothing for it, so a figure becomes its `<figcaption>`.
3. **arXiv 2612.17270 came out about 92% LaTeX macro residue.** The HTML conversion was poor for
   this paper (unexpanded author macros are a common cause), and nothing checks text quality beyond
   the 4,000-character minimum, so the bad text was accepted.

---

## 3. Constraints from the sources (checked 2026-12-11)

**arXiv** ([Terms of Use for arXiv APIs](https://info.arxiv.org/help/api/tou.html))

- Legacy APIs (the query API, OAI-PMH, RSS): "make no more than one request every three seconds,
  and limit requests to a single connection at a time", counted across all machines you control.
  The terms set no separate figure for `arxiv.org/html`, `/pdf` or `/e-print`; this design applies
  the same limit to every arXiv host to be safe.
- Metadata is CC0. E-prints are not: arXiv is not the copyright holder, and the terms say not to
  "store and serve arXiv e-prints (PDFs, source files, or other content) from your servers" unless
  the licence or the copyright holder allows it. Use "for research purposes" is allowed. See open
  question Q1.
- Source files: `arxiv.org/e-print/<id>` returns a gzipped tar (multi-file) or a single gzipped
  file; `arxiv.org/src/<id>` always returns a gzipped tar; a PDF-only submission has no TeX source
  ([media types](https://info.arxiv.org/help/mimetypes.html)).
- New papers by date: OAI-PMH `ListRecords` with `from`/`until` and a set, under the same limits.

**bioRxiv / medRxiv** ([API summary](https://api.biorxiv.org/))

- `api.biorxiv.org/details/<server>/<doi>/na/json`: one paper, all versions, including `jatsxml`
  and `license`.
- `api.biorxiv.org/details/<server>/<from>/<to>/<cursor>/json`: papers posted in a date range,
  30 per page, with an optional `?category=` filter. This is the discovery feed.
- The API page states no rate limit. In the local test the `api.` host answered; the `www.` hosts
  that serve XML and PDF were the ones that Cloudflare blocked.
- Bulk full text exists in S3 bucket `s3://biorxiv-src-monthly` (MECA zips with PDF, JATS XML and
  author figures), updated monthly, **requester pays** ([TDM page](https://www.biorxiv.org/tdm)).
  It costs money per download, so it is an optional route only (section 4.2).

**Europe PMC** ([Enabling preprint discovery, evaluation, and analysis with Europe PMC](https://pmc.ncbi.nlm.nih.gov/articles/PMC11426508/))

- Indexes metadata for bioRxiv and medRxiv preprints broadly, but has **full text for two subsets
  only**:
  - COVID-19 preprints posted before 1 November 2023 (initiative ended);
  - "Europe PMC funder" preprints from bioRxiv, medRxiv and Research Square posted on or after
    1 April 2022, selected by funding acknowledgement, and only those with a Creative Commons
    licence.
- CC-licensed COVID-19 full text was released after a 14-day author review window. The paper
  gives no general processing delay for funder preprints. **Unverified:** how long after posting a
  funder preprint's full text usually appears; measure this on real papers.
- So for a typical bioRxiv paper without a Europe PMC funder, Europe PMC will have no full text.

---

## 4. Proposed pipeline per source

Every fetch goes through one per-host queue (section 6). Every converted text passes a quality gate
before it is accepted:

- at least 4,000 characters (today's rule);
- **new:** macro residue below a threshold, measured as the share of characters inside
  `ltx_ERROR` / `ltx_undefined` spans plus TeX control sequences (`\word`) outside math. Start with
  "reject above 20%" and tune on real papers;
- **new:** a reference list was found when the source normally has one (arXiv HTML, JATS). A
  missing list does not reject the text, but the next source is tried and the better one kept.

A text that fails the gate is recorded with the reason (`fullTextAttempts` on the paper), and the
next source is tried. The operator can see why a paper has no text or only PDF text.

### 4.1 arXiv

| Order | Source | Gives | Notes |
|---|---|---|---|
| 1 | `arxiv.org/html/<id>v<n>` | structure, math as LaTeX, references, figure images | Fix the converter to keep figures (below). Not every paper has HTML. |
| 2 | `arxiv.org/e-print/<id>v<n>` (TeX source) | figure files; the `.bbl` reference list | Used **to repair**, not as the main text: when HTML failed the quality gate, or to fetch figure files HTML did not have. Converting arbitrary LaTeX to text ourselves is out of scope for now (Q3). |
| 3 | `arxiv.org/pdf/<id>v<n>` | page text | Last resort; free by id. |
| 4 | upload | whatever the contributor has | Held for operator approval, as today. |

**Figures.** Change `htmlToManuscript` so that a `<figure>` emits a marker such as
`[Figure 3: <caption>] (image: /api/v1/papers/<id>/figures/3)` instead of the caption alone, and
store the image files the HTML references (`<img src>`, relative to the HTML page; confirm the
layout on a sample). Bump `CONVERTER_VERSION` and reconvert. Whether figure images can be served
publicly follows the paper's licence, like the text (Q1).

**Versions.** Fetch the version the metadata reports (`v<n>`), not the unversioned URL, so the text,
the version on record and later re-conversion agree.

### 4.2 bioRxiv and medRxiv

| Order | Source | Gives | Notes |
|---|---|---|---|
| 1 | `api.biorxiv.org/details/...` | metadata, version, licence, `jatsxml` URL | Always; this host is reachable. |
| 2 | `jatsxml` URL | full structure and references | Try once. Expect Cloudflare to block bioRxiv; medRxiv may still work. Recognise a challenge page and record "blocked" instead of "unavailable". |
| 3 | Europe PMC full-text XML (by DOI → PPR id) | full structure and references, JATS | Only for the subsets in section 3. When it is not there yet for a recent CC-licensed paper, retry later (section 5) rather than giving up. |
| 4 | publisher PDF | page text | Usually blocked like the XML for bioRxiv. |
| 5 | upload (PDF from the submitter) | page text, or XML if they have it | The expected route for most bioRxiv papers. |

Optional, not proposed by default because it costs money: the requester-pays S3 bucket gives JATS
XML for all bioRxiv papers once a month. If the project later has a budget, a monthly job could
fetch only the MECA files for papers RefXiv already lists without structured text.

A paper that was later published in a journal may have full text in PMC/Europe PMC under the
journal DOI. That is a different version of the paper; see Q4.

### 4.3 Other DOIs

Unchanged: Crossref and OpenAlex metadata; full text only from Europe PMC or an upload.

---

## 5. Submission flow (PDF and DOI/link)

One form at `/submit` with two inputs; at least one is required.

1. **Identifier only** (arXiv id/URL, DOI, bioRxiv/medRxiv link): as today. If the pipeline finds
   no usable text, the response says so and offers the file input on the same page.
2. **Identifier and PDF**: ingest by identifier first. If the pipeline got structured text (HTML or
   JATS), keep it and store the PDF as the original for figures and tables only. If it got nothing
   or only PDF text, treat the file as an upload for this paper: `matchUploadToPaper` checks it,
   and it is held for the operator as today.
3. **PDF only**: read the front matter for an arXiv stamp or a DOI. If one is found, continue as
   case 2. If not, look up the title on Crossref and ask the submitter to confirm the match. With
   no identifier the paper is not ingested: RefXiv needs a source of record to check the file
   against.

Uploads stay behind operator approval in every case. The submit form never makes uploaded text
public on its own.

---

## 6. Scheduling and throttling

Ingestion runs as a script, not an agent.

**Per-host queue.** A small module (`lib/fetchQueue.ts`) that every fetch goes through: one
connection at a time per host group, at least 3 seconds between requests to any arXiv host,
a polite fixed gap (1 second) for `api.biorxiv.org` and Europe PMC, a descriptive User-Agent, and
backoff on 429/503. The submit endpoint uses the same queue, so a burst of submissions cannot break
the arXiv limit.

**Daily discovery job** (`npm run discover`, run by cron or a systemd timer on the server, since the
database is local; or by a GitHub Actions workflow calling an operator endpoint, like
`batch-archive.yml` does):

1. arXiv: OAI-PMH `ListRecords` for the previous day in the configured sets.
2. bioRxiv/medRxiv: `details/<server>/<yesterday>/<today>/<cursor>` in the configured categories,
   paging by 30.
3. For each new paper: ingest metadata, then full text through the pipeline above.
4. Retry pass: papers from the last 30 days with no structured text are tried again at Europe PMC
   (weekly is enough).
5. Write a summary: counts per source and per failure reason.

Scope (which categories, how many papers a day) is configuration, not code (Q2).

---

## 7. Open questions

- **Q1. Serving text under arXiv's default licence.** The terms say not to store and serve e-print
  content without permission unless the licence allows it. Today non-CC text is shown only to
  signed-in reviewers. Is that acceptable as "research purposes", or should non-CC arXiv papers be
  served as links only (reviewers fetch from arXiv themselves)? This also decides whether figure
  images from non-CC papers can be stored.
- **Q2. Discovery scope.** Which arXiv sets and bioRxiv/medRxiv categories, and a daily cap.
- **Q3. LaTeX conversion.** Repairing HTML from the source tarball (figures, `.bbl`) is cheap.
  Converting LaTeX to text ourselves (e.g. running LaTeXML or pandoc on the server) would fix papers
  like 2612.17270 but adds a heavy dependency. Worth it?
- **Q4. Journal versions.** When a bioRxiv preprint has a published journal version with open full
  text, should RefXiv use it? Quotes would then be checked against a different version than the
  preprint record.
- **Q5. Europe PMC delay.** Measure how many days after posting funder preprints get full text, to
  set the retry window.

---

## 8. Work items

Each can become one issue.

1. Per-host fetch queue with the arXiv 3-second rule; route all fetches through it.
2. Quality gate (length, macro residue, reference list) and recorded fetch attempts per paper.
3. arXiv HTML converter: keep figures as markers and store figure images; bump the converter
   version.
4. arXiv source tarball: fetch figures and `.bbl` when HTML is missing or fails the gate.
5. Versioned arXiv URLs (`v<n>`) for HTML, source and PDF.
6. bioRxiv: detect a Cloudflare challenge and record "blocked"; Europe PMC retry pass.
7. Submit form: optional PDF alongside the identifier, and PDF-only submission with identifier
   lookup.
8. `npm run discover` daily job and its configuration.
