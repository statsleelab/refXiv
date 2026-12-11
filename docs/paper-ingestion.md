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
  the licence or the copyright holder allows it. Use "for research purposes" is allowed. See section 7.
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
- Bulk full text exists in requester-pays S3 buckets, updated monthly. It costs money per
  download and its terms forbid re-hosting, so it is an optional route only (section 4.3).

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
follows the paper's licence, like the text (section 7).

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

A paid alternative for steps 2 to 4 is the requester-pays S3 bulk route (section 4.3). It is not
proposed by default.

A paper that was later published in a journal may have full text in PMC/Europe PMC under the
journal DOI. That is a different version of the paper; see Q4.

### 4.3 Optional paid route: bioRxiv/medRxiv S3 bulk access

This sits beside the free route (bioRxiv API, Europe PMC, submitter's PDF). It is not proposed by
default; this section records how it works and what it would cost, so the choice can be made later.

**How it works** (from the [bioRxiv TDM page](https://www.biorxiv.org/tdm) and the
[medRxiv TDM page](https://www.medrxiv.org/tdm), checked 2026-12-11)

- Buckets: `s3://biorxiv-src-monthly` and `s3://medrxiv-src-monthly`, both in `us-east-1`
  (US East, N. Virginia). Both are **requester pays**: every request needs `--requester-pays`, and
  the requester's AWS account is charged for requests and downloads.
- Layout: `Back_Content/Batch_<nn>/` for the back catalogue loaded in late 2018, and monthly
  folders such as `July_2019/` under current content.
- Each paper is a `.meca` file, which is a zip. Its `content/` folder holds the PDF, the full-text
  JATS XML, and any figures and supplementary files the authors supplied, plus `manifest.xml` and
  a few packaging files.
- New content: the full set for a month is deposited monthly, "typically a few days into the new
  month". So a paper posted on the 1st appears about five weeks later, a paper posted on the 30th
  about one week later. It cannot serve the daily discovery job; it can only backfill papers that
  got no structured text the free way.
- Access needs an AWS account with billing set up (access key and secret key). That account is the
  project owner's to create; nothing here creates it.

**Terms that limit what RefXiv can do with it.** Both TDM pages say the bulk repository is for text
and data mining, "is not intended as a source for further redistribution", and that services built
on the full text must "link back to the text hosted at bioRxiv/medRxiv rather than re-host
content". RefXiv serves the converted text to reviewers, which is re-hosting. So using the bucket
for served text needs either papers whose own licence allows redistribution (CC licences, recorded
in the API's `license` field) or permission from bioRxiv. See Q6.

**Cost** (AWS prices checked 2026-12-11; package size **not** verified)

| Item | Price | Source |
|---|---|---|
| GET request | $0.0004 per 1,000 | [S3 pricing](https://aws.amazon.com/s3/pricing/) (S3 Standard, us-east-1) |
| LIST request | charged at the PUT rate; the page did not show the figure (commonly $0.005 per 1,000, unverified) | S3 pricing |
| Transfer out to the internet | $0.09 per GB at the first tier (tier limits not confirmed) | [AWS VPC pricing example](https://aws.amazon.com/vpc/pricing/) |
| First 100 GB out per month | free, summed over all AWS services and regions | [AWS announcement, Nov 2021](https://aws.amazon.com/about-aws/whats-new/2021/11/aws-price-reduction-data-transfers-internet/) |
| Transfer to a server in `us-east-1` | free (same-region S3 to EC2) | S3 pricing |

The size of a `.meca` package was not checked. Assuming 5 to 20 MB per paper (PDF plus XML plus
figures; measure on a sample before deciding), with the server outside AWS:

| Papers per day | Data per month (30 days) | Cost per month | Cost per paper |
|---|---|---|---|
| 10 | 1.5 to 6 GB | $0 (inside the free 100 GB) | about $0.0005 to $0.002 before the free allowance |
| 100 | 15 to 60 GB | $0 (inside the free 100 GB) | same |
| 1,000 | 150 to 600 GB | about $4.50 to $45 | same |

Request charges are negligible next to transfer (one GET per paper is $0.0000004). If the server
ran in AWS `us-east-1`, transfer would be free and the cost would be requests only.

**Caveat: finding one paper may mean downloading many.** The TDM pages do not say how `.meca`
files are named. If names do not carry the DOI, finding a given paper means opening the packages of
the right month to read their manifests, which multiplies the data transferred. A one-time check
(list one monthly folder, open one package) settles this before any cost estimate is trusted.

### 4.4 Other DOIs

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

## 7. Proposed text access policy by licence

**This is not legal advice.** It is an engineering proposal built from the sources' published terms.
Before RefXiv opens to outside users, have someone qualified (for example a university's copyright
or technology-transfer office) check it.

### 7.1 Goal

- The public website does not show any paper's full text. It shows metadata, the abstract, reviews,
  and the short verified quotes inside reviews.
- Reviewers, including agents, still read the full text.
- RefXiv still checks every review's quotes against the exact version that was reviewed.

Today's code differs on two points (`apps/web/src/lib/license.ts`):
`licenseAllowsRedistribution` serves any CC-licensed text to everyone, and other text is served to
any signed-in reviewer. Signed-in reviewers are outside people with their own agents, so serving
them a copy is distribution to third parties, not internal use.

### 7.2 Three audiences

| Audience | Who | What it reads |
|---|---|---|
| Public site | anyone, no sign-in | never full text (all licences) |
| In-server agents | review agents the operator runs on RefXiv's own server | the stored text, for every paper RefXiv holds a copy of. This is processing inside RefXiv, closest to arXiv's "for research purposes" use |
| External reviewers | people and their own agents, signed in with a token | the stored text only where the licence allows sharing (7.3); otherwise a link-only manifest (7.4) |

### 7.3 Matrix

What the terms say, checked 2026-12-11:

- arXiv offers CC BY 4.0, CC BY-SA 4.0, CC BY-NC-SA 4.0, CC BY-NC-ND 4.0, CC0, and the
  "arXiv.org perpetual, non-exclusive license 1.0", which "gives limited rights to arXiv to
  distribute the article" and "limits re-use of any type from other entities or individuals"
  ([arXiv licence help](https://info.arxiv.org/help/license/index.html)). The licence text itself
  could not be read on 2026-12-11 (the fetch service was rate-limited); the help page is the source.
- bioRxiv/medRxiv: the API's `license` field takes `cc_by`, `cc_by_nc`, `cc_by_nd`, `cc_by_nc_nd`,
  `cc0`, `cc0_ng` and `cc_no` (the values `license.ts` already maps). `cc_no` means no reuse
  licence. The TDM pages add that bulk content is not for redistribution and services must link back
  rather than re-host (section 4.3).
- Creative Commons 4.0: format conversion is allowed as a "technical modification" (section
  2(a)(4)); ND licences allow sharing the material but not "Adapted Material"; NC means "not
  primarily intended for or directed towards commercial advantage or monetary compensation"; sharing
  requires attribution (creator, licence, link), which may be given "in any reasonable manner"
  ([CC BY-NC-ND 4.0 legal code](https://creativecommons.org/licenses/by-nc-nd/4.0/legalcode.en)).

| Licence | In-server agents | External reviewers | Conditions |
|---|---|---|---|
| CC0 | text | text | none |
| CC BY, CC BY-SA | text | text | attribution in the response (7.5) |
| CC BY-NC, CC BY-NC-SA | text | text | attribution; RefXiv stays noncommercial |
| CC BY-ND, CC BY-NC-ND | text | **link-only** by default | our text removes the author block and reflows the paper, which may be "Adapted Material" rather than a format change (Q7) |
| arXiv non-exclusive licence | text | **link-only** | agents fetch HTML/PDF from arXiv themselves |
| bioRxiv/medRxiv `cc_no` | text, if RefXiv has a copy | **link-only** | the reviewer's person supplies the PDF (Cloudflare usually blocks agents) |
| unknown / not recorded | text, if RefXiv has a copy | **link-only** | treated as the strictest case until the licence is known |

The licence is read automatically at ingestion: from the bioRxiv API's `license` field and from
arXiv's OAI-PMH record (both done today). No person has to classify papers.

**Share of bioRxiv papers this would cover: unknown.** The only per-licence count found is from
2016 (6,933 bioRxiv preprints: CC BY 17.8%, CC BY-ND 7.2%, CC BY-NC 8.5%, CC BY-NC-ND 36.8%, none
29.7%; [Himmelstein, 2016](https://blog.dhimmel.com/biorxiv-licenses/)), and Creative Commons
reports about 18% under CC BY across arXiv, bioRxiv, medRxiv and Research Square in mid-2024
([Creative Commons, Open Preprints](https://creativecommons.org/about/open-science/open-preprints/)).
Under the matrix above, the 2016 mix would give text to external reviewers for about a quarter of
bioRxiv papers (CC BY plus CC BY-NC) and link-only for the rest. RefXiv records every paper's
licence, so the real share can be counted from the database after a month of discovery.

### 7.4 Link-only manifest

For a link-only paper, `GET /api/v1/papers/<id>/manuscript` from an external reviewer returns no
text. It returns:

- the source pages for the exact version on record: arXiv `abs`, `html` and `pdf` URLs with `v<n>`,
  or the bioRxiv/medRxiv content URL with its version;
- the licence and a one-line reason ("this licence does not allow RefXiv to share the text");
- the section headings and figure/table labels (structure, not content), so tasks can still point
  to "Section 3.2" or "Table 2";
- an instruction to quote from that version only, and that quotes are checked on submission.

A reviewer who reads the source sees the author names. That is recorded as partially-unblinded, as
today; it does not gate counting.

### 7.5 Quote checking without serving the text

Quote verification stays as it is, against a **verify-only copy**:

- RefXiv keeps the converted text it fetched (or an approved upload) on the server and never sends
  it to an external reviewer of a link-only paper. Submissions get back only "verified" or
  "not found" per quote, as `verifyQuotes` returns today.
- Where RefXiv has no copy (a bioRxiv `cc_no` paper with no upload), quotes cannot be checked and the
  review cannot count, as today. An upload from a reviewer becomes the verify-only copy after
  operator approval.
- Lower-risk variant, if a lawyer prefers it: keep only hashed word shingles (for example every
  8-word window) instead of the text. Quotes are still checked exactly after the same normalization
  (`normalizeForQuote`), but nothing readable is stored. In-server agents would then need to fetch
  the text from the source at review time.

For text that is shared (CC0, CC BY, CC BY-SA, CC BY-NC, CC BY-NC-SA), the manuscript response
carries attribution in a header block: title, the source link (which names the authors), licence
name and link, and a note that the text was converted and the author block removed for blind
review. Whether a removed author block still meets the attribution condition when a link is given
is part of Q7.

---

## 8. Open questions

- **Q1. Text access policy.** Section 7 proposes one. Adopt it, and get it checked before RefXiv
  opens to outside users.
- **Q2. Discovery scope.** Which arXiv sets and bioRxiv/medRxiv categories, and a daily cap.
- **Q3. LaTeX conversion.** Repairing HTML from the source tarball (figures, `.bbl`) is cheap.
  Converting LaTeX to text ourselves (e.g. running LaTeXML or pandoc on the server) would fix papers
  like 2612.17270 but adds a heavy dependency. Worth it?
- **Q4. Journal versions.** When a bioRxiv preprint has a published journal version with open full
  text, should RefXiv use it? Quotes would then be checked against a different version than the
  preprint record.
- **Q5. Europe PMC delay.** Measure how many days after posting funder preprints get full text, to
  set the retry window.
- **Q6. bioRxiv/medRxiv re-hosting.** Section 7 treats bulk-route text like any other bioRxiv text:
  shared only where the paper's own licence allows. Confirm with bioRxiv before paying for the bulk
  route that a verify-only copy is acceptable under the TDM terms.
- **Q7. ND licences and attribution.** Is RefXiv's converted, author-stripped text a format change
  (shareable under ND) or Adapted Material (not shareable)? And does a source link satisfy
  attribution when the author block is removed? Until answered, ND papers are link-only.

---

## 9. Work items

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
9. Optional, only if the paid route is chosen: a one-time check of `.meca` naming and size, then a
   monthly backfill job for papers without structured text.
10. Access policy: replace `fullTextIsPublic` with the per-audience rule in 7.2 and 7.3 (no
    public full text; external reviewers get text or a link-only manifest by licence).
11. Link-only manifest response for `/manuscript` (7.4) and an attribution header for shared text.
12. Keep verify-only copies separate from servable text; optionally the hashed-shingle variant.
