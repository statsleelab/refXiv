// Policy tests: identity, proof of reading, what counts, earned points, ingestion honesty.
// Everything here runs offline; external services are replaced by a routed fetch stub.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
require.extensions[".ts"] = function compileTs(mod, filename) {
  const src = fs.readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  });
  return mod._compile(outputText, filename);
};

let tmpDir;
let auth, cryptoMod, db, fulltext, ingest, scoring, schema, store, storage;
const realFetch = globalThis.fetch;

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "refxiv-policy-"));
  process.env.REFXIV_DATA_DIR = tmpDir;
  delete process.env.REFXIV_SEED;
  delete process.env.REFXIV_REQUIRE_AUTH;
  process.env.REFXIV_ADMIN_TOKEN = "operator-secret-token-0123456789";
  cryptoMod = require("../src/lib/crypto.ts");
  auth = require("../src/lib/auth.ts");
  fulltext = require("../src/lib/fulltext.ts");
  ingest = require("../src/lib/ingest.ts");
  scoring = require("../src/lib/scoring.ts");
  schema = require("../src/lib/schema.ts");
  storage = require("../src/lib/storage.ts");
  store = require("../src/lib/db/sqlite.ts").sqliteStore;
  db = require("../src/lib/db/index.ts");
});

after(() => {
  globalThis.fetch = realFetch;
  if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  globalThis.fetch = async (url) => {
    throw new Error(`unexpected network call in test: ${url}`);
  };
  auth.resetRateLimitsForTests();
});

const headers = (h = {}) => ({ headers: { get: (k) => h[k.toLowerCase()] ?? null } });
const bearer = (token) => headers({ authorization: `Bearer ${token}` });

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Builds an OpenSSH SSHSIG (what `ssh-keygen -Y sign` emits) with Node's own Ed25519. */
function makeSshSig(message, namespace) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const sshString = (d) => {
    const b = typeof d === "string" ? Buffer.from(d, "utf8") : d;
    const len = Buffer.alloc(4);
    len.writeUInt32BE(b.length, 0);
    return Buffer.concat([len, b]);
  };
  const rawPub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const pubBlob = Buffer.concat([sshString("ssh-ed25519"), sshString(rawPub)]);
  const digest = crypto.createHash("sha512").update(message).digest();
  const signed = Buffer.concat([Buffer.from("SSHSIG"), sshString(namespace), sshString(""), sshString("sha512"), sshString(digest)]);
  const sigBlob = Buffer.concat([sshString("ssh-ed25519"), sshString(crypto.sign(null, signed, privateKey))]);
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1, 0);
  const blob = Buffer.concat([Buffer.from("SSHSIG"), version, sshString(pubBlob), sshString(namespace), sshString(""), sshString("sha512"), sshString(sigBlob)]);
  return {
    armored: `-----BEGIN SSH SIGNATURE-----\n${blob.toString("base64").match(/.{1,70}/g).join("\n")}\n-----END SSH SIGNATURE-----\n`,
    pubLine: `ssh-ed25519 ${pubBlob.toString("base64")} test@refxiv`,
  };
}

// -------------------------------------------------------------------------------------------
describe("identifier normalization", () => {
  test("maps every common spelling of a preprint to one canonical id", () => {
    const cases = [
      ["https://arxiv.org/abs/2612.06864v1", "arxiv:2612.06864"],
      ["2612.06569", "arxiv:2612.06569"],
      ["arXiv:2612.05165", "arxiv:2612.05165"],
      ["https://arxiv.org/pdf/2612.06303", "arxiv:2612.06303"],
      ["https://arxiv.org/pdf/2612.06303v2.pdf", "arxiv:2612.06303"],
      // ids from October contain "10." and were previously mistaken for DOIs
      ["2510.01234", "arxiv:2510.01234"],
      ["https://arxiv.org/abs/2610.10101", "arxiv:2610.10101"],
      ["10.48550/arXiv.2401.00001", "arxiv:2401.00001"],
      ["arxiv:hep-th/9901001", "arxiv:hep-th/9901001"],
      // bioRxiv content URLs carry a version and a view suffix after the DOI
      ["https://www.biorxiv.org/content/10.64898/2026.12.01.770487v1", "biorxiv:10.64898/2026.12.01.770487"],
      ["https://www.biorxiv.org/content/10.64898/2026.12.01.770487v2.full.pdf", "biorxiv:10.64898/2026.12.01.770487"],
      ["https://www.biorxiv.org/content/10.1101/2024.01.15.575123v3.full", "biorxiv:10.1101/2024.01.15.575123"],
      ["https://doi.org/10.64898/2026.12.01.770487", "biorxiv:10.64898/2026.12.01.770487"],
      ["https://www.medrxiv.org/content/10.64898/2026.12.02.26369134v1", "medrxiv:10.64898/2026.12.02.26369134"],
      ["10.1093/bioadv/vbad100", "doi:10.1093/bioadv/vbad100"],
    ];
    for (const [input, expected] of cases) {
      assert.equal(ingest.normalizePreprintIdentifier(input).canonicalId, expected, input);
    }
  });

  test("refuses input it cannot identify instead of inventing a record", () => {
    for (const junk of ["hello world", "<script>alert(1)</script>", "https://example.com/paper"]) {
      assert.throws(() => ingest.normalizePreprintIdentifier(junk), (e) => e.code === "unsupported_identifier" && e.httpStatus === 400);
    }
  });

  test("bare bioRxiv-family DOIs resolve to both candidate ids until the API settles the server", () => {
    const parsed = ingest.normalizePreprintIdentifier("10.64898/2026.12.02.26369134");
    assert.deepEqual(ingest.canonicalIdCandidates(parsed), [
      "biorxiv:10.64898/2026.12.02.26369134",
      "medrxiv:10.64898/2026.12.02.26369134",
    ]);
  });
});

// -------------------------------------------------------------------------------------------
const ABSTRACT = "We study burden tests for rare variants and show valid error control in simulation, with a convergence theorem.";
const FILLER = Array.from({ length: 40 }, (_, i) => `Filler sentence number ${i} about the estimator and its sampling distribution.`).join(" ");
const ARXIV_HTML = `<html><body><article class="ltx_document">
<h1 class="ltx_title ltx_title_document">A Test of Burden Statistics</h1>
<div class="ltx_authors"><span class="ltx_personname">Ada Lovelace</span><span class="ltx_role_affiliation">Analytical Engine Lab</span></div>
<div class="ltx_abstract"><h6 class="ltx_title">Abstract</h6><p>${ABSTRACT}</p></div>
<p>Corresponding author: Ada Lovelace (ada@example.org)</p>
<section><h2>1 Introduction</h2><p>Rare variants matter. The statistic is <math alttext="T = \\sum_i w_i G_i"><mi>T</mi><annotation encoding="application/x-tex">ignored</annotation></math> as usual. ${FILLER}</p></section>
<section><h2>3 Results</h2><p>The E-Burden statistic shows a mildly liberal tendency for Gaussian outcomes with a window size of 100.</p>
<table><tr><th>Family</th><th>s</th><th>E-Burden</th></tr><tr><td>Gaussian</td><td>100</td><td>0.085</td></tr></table>
<p>${FILLER}</p></section>
<section><h2>Acknowledgments</h2><p>We thank the Analytical Engine Lab and grant R01-123456.</p></section>
<section><h2>Author Contributions</h2><p>Ada Lovelace did everything.</p></section>
<section class="ltx_bibliography"><h2>References</h2><ul>
<li id="bib.bib1" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">Wu et al. (2011)</span><span class="ltx_bibblock">M. C. Wu and X. Lin</span><span class="ltx_bibblock">Rare-variant association testing with SKAT.</span><span class="ltx_bibblock">External Links: <a href="https://dx.doi.org/10.1016/j.ajhg.2011.05.029" class="ltx_ref doi">Document</a></span><span class="ltx_bibblock ltx_bib_cited">Cited by: <a href="#S1">§1</a></span></li>
<li id="bib.bib2" class="ltx_bibitem"><span class="ltx_tag ltx_tag_bibitem">Doe (2020)</span><span class="ltx_bibblock">J. Doe. An unpublished note on burden tests. Technical report.</span></li>
</ul></section>
</article></body></html>`;

describe("full text conversion and proof of reading", () => {
  test("converts arXiv HTML: keeps content, math and tables; removes identity blocks; numbers references", () => {
    const m = fulltext.htmlToManuscript(ARXIV_HTML);
    assert.match(m.text, /^# A Test of Burden Statistics/);
    assert.match(m.text, /## 3 Results/);
    assert.match(m.text, /\$T = \\sum_i w_i G_i\$/);
    assert.match(m.text, /Gaussian \| 100 \| 0\.085/);
    for (const leaked of ["Lovelace", "Analytical Engine", "ada@example.org", "R01-123456", "Author Contributions"]) {
      assert.equal(m.text.includes(leaked), false, `leaked: ${leaked}`);
    }
    assert.equal(m.references.length, 2);
    // The reference list is returned separately and is not repeated inside the body text.
    assert.equal(m.text.includes("Rare-variant association testing with SKAT"), false);
    assert.equal(/^## References$/m.test(m.text), false);
    assert.match(m.references[0], /10\.1016\/j\.ajhg\.2011\.05\.029/);
    assert.equal(m.references[0].includes("Cited by"), false);
    assert.deepEqual(fulltext.extractReferenceIds(m.references[0]), { doi: "10.1016/j.ajhg.2011.05.029" });
    assert.deepEqual(fulltext.extractReferenceIds(m.references[1]), {});
    // Percent-encoded DOIs in links and trailing punctuation in prose must not break registry lookups.
    assert.equal(fulltext.extractReferenceIds("Chou. https://dx.doi.org/10.1016/0047-259X%2888%2990107-8").doi, "10.1016/0047-259X(88)90107-8");
    assert.equal(fulltext.extractReferenceIds("(see doi:10.1016/S0140-6736(20)30183-5).").doi, "10.1016/S0140-6736(20)30183-5");
    assert.equal(fulltext.extractReferenceIds("Smith 2020, doi:10.1000/xyz123.").doi, "10.1000/xyz123");
  });

  test("converts JATS XML and drops contributor, affiliation, funding and acknowledgement blocks", () => {
    const jats = `<article><front><article-meta><title-group><article-title>Pilot Trial of X</article-title></title-group>
      <contrib-group><contrib><name><surname>Curie</surname><given-names>Marie</given-names></name></contrib></contrib-group>
      <aff>Radium Institute</aff><abstract><p>We ran a pilot trial.</p></abstract><funding-group><funding-statement>Funded by ZZZ-999</funding-statement></funding-group></article-meta></front>
      <body><sec><title>Methods</title><p>Participants were randomised before consent was obtained. ${FILLER}</p>
      <table-wrap><caption><title>Feasibility outcomes by arm</title></caption><table><tr><td>Recruitment</td><td>66/128</td></tr></table></table-wrap></sec></body>
      <back><ack><p>Thanks to the Radium Institute.</p></ack><ref-list><ref id="r1"><label>1</label><mixed-citation>Smith J. Trials. <pub-id pub-id-type="doi">10.1000/xyz123</pub-id></mixed-citation></ref></ref-list></back></article>`;
    const m = fulltext.jatsToManuscript(jats);
    assert.match(m.text, /# Pilot Trial of X/);
    assert.match(m.text, /## Methods/);
    // A table caption is text, not a section heading with nothing under it.
    assert.equal(/^#+ Feasibility outcomes by arm$/m.test(m.text), false);
    assert.match(m.text, /Feasibility outcomes by arm/);
    assert.match(m.text, /Recruitment \| 66\/128/);
    for (const leaked of ["Curie", "Radium", "ZZZ-999"]) assert.equal(m.text.includes(leaked), false, `leaked: ${leaked}`);
    assert.equal(m.references.length, 1);
    assert.equal(fulltext.extractReferenceIds(m.references[0]).doi, "10.1000/xyz123");
  });

  test("verifies quotes against the manuscript, ignoring spacing and punctuation, and rejects the rest", () => {
    const m = fulltext.htmlToManuscript(ARXIV_HTML);
    const abstract = ABSTRACT;
    const check = fulltext.verifyQuotes(m.text, abstract, [
      { quote: "The E-Burden statistic shows a mildly liberal  tendency for Gaussian outcomes" }, // real, extra space
      { quote: ABSTRACT }, // abstract only
      { quote: "The authors clearly demonstrate that everything is statistically perfect here." }, // invented
      { quote: "too short" },
      {},
      { quote: "the e-burden statistic shows a mildly liberal tendency for gaussian outcomes" }, // same passage reused
    ]);
    assert.deepEqual(check.verified, [true, false, false, false, false, false]);
    // Each failure says why, so a reviewer can fix the quote instead of guessing.
    assert.deepEqual(check.status, ["verified", "in_abstract", "not_found", "too_short", "missing", "duplicate"]);
    assert.equal(check.grounded, false); // 1 verified < 2 required

    const single = fulltext.verifyQuotes(m.text, abstract, [{ quote: "Gaussian outcomes with a window size of 100." }]);
    assert.equal(single.required, 1);
    assert.equal(single.grounded, true);

    assert.equal(fulltext.verifyQuotes(null, abstract, [{ quote: "anything at all that is long enough to be a quote" }]).grounded, false);
  });

  test("picks the PDF pages that hold table captions when the XML has no table markup", () => {
    const pages = ["Title page text", "Body text that mentions Table 3 in passing.", "Table 3. Baseline characteristics\nAge 19.8 20.5", "References"];
    const out = fulltext.tablePagesFromPdfText(pages);
    assert.match(out, /\[PDF page 3\]\nTable 3\. Baseline characteristics/);
    assert.equal(out.includes("Body text that mentions"), false);
    assert.equal(fulltext.tablePagesFromPdfText(["no tables here"]), "");
  });

  test("splits a numbered reference section out of plain PDF text", () => {
    const text = ["Body text.", "References", ...Array.from({ length: 6 }, (_, i) => `[${i + 1}] Author ${i}. A title that is long enough ${i}. Journal, 2020.`)].join("\n");
    assert.equal(fulltext.splitReferenceSection(text).length, 6);
    assert.deepEqual(fulltext.splitReferenceSection("No reference heading here."), []);
  });

  test("prefers the code link the manuscript declares over a truncated one the submitter typed", () => {
    const abstract = "Code: https://github.com/jaume2000/dynamics_skip_nn.";
    assert.equal(ingest.resolveCodeUrl("https://github.com/jaume2000/dyn", [abstract]), "https://github.com/jaume2000/dynamics_skip_nn");
    assert.equal(ingest.resolveCodeUrl(null, [abstract]), "https://github.com/jaume2000/dynamics_skip_nn");
    assert.equal(ingest.resolveCodeUrl("not a url", ["no links"]), null);
    assert.equal(ingest.resolveCodeUrl("https://gitlab.com/a/b", ["no links"]), "https://gitlab.com/a/b");
  });
});

// -------------------------------------------------------------------------------------------
describe("ingestion states only what it can prove", () => {
  test("stores nothing when the source has no metadata (no placeholder records)", async () => {
    globalThis.fetch = async () => new Response("rate limited", { status: 429 });
    await assert.rejects(
      () => ingest.ingestLivePreprint({ identifier: "2612.99999" }),
      (e) => e.code === "metadata_unavailable" && e.httpStatus === 502
    );
    await assert.rejects(() => db.ingestAndSavePaper({ identifier: "2612.99999" }), (e) => e.code === "metadata_unavailable");
    assert.equal((await store.getAllPapers()).length, 0);
  });

  test("classifies a shared-prefix DOI by asking the bioRxiv API, and audits every deposited reference", async () => {
    const doi = "10.64898/2026.12.02.26369134";
    const refs = [
      { DOI: "10.1000/known", unstructured: "Known A. A real paper. 2020." },
      { DOI: "10.1000/retracted", unstructured: "Gone B. A retracted paper. 2019." },
      { DOI: "10.1000/ghost", unstructured: "Ghost C. A paper nobody can find. 2021." },
      { DOI: "10.5281/zenodo.123", unstructured: "Data D. A dataset on Zenodo. 2022." },
      { unstructured: "Book E. A monograph with no identifier. 1999." },
    ];
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("api.biorxiv.org/details/biorxiv/")) return jsonResponse({ collection: [] });
      if (u.includes("api.biorxiv.org/details/medrxiv/")) {
        return jsonResponse({
          collection: [
            { title: "A Pilot RCT", abstract: "Background: pilot trial of immersive activity.", authors: "Ibrahim, S.; Katapally, T.", category: "medical education", date: "2026-12-02", version: "1", jatsxml: "" },
            { title: "A Pilot RCT (revised)", abstract: "Background: pilot trial of immersive activity, revised.", authors: "Ibrahim, S.; Katapally, T.", category: "medical education", date: "2026-12-05", version: "2", jatsxml: "" },
          ],
        });
      }
      if (u.includes("api.crossref.org/works/")) return jsonResponse({ message: { title: ["A Pilot RCT"], abstract: "x", reference: refs } });
      if (u.includes("api.openalex.org/works?filter=doi:")) {
        return jsonResponse({
          results: [
            { id: "https://openalex.org/W1", doi: "https://doi.org/10.1000/known", title: "A real paper", is_retracted: false },
            { id: "https://openalex.org/W2", doi: "https://doi.org/10.1000/retracted", title: "A retracted paper", is_retracted: true },
          ],
        });
      }
      if (u.includes("doi.org/api/handles/10.1000/ghost")) return jsonResponse({ responseCode: 100 }, 404);
      if (u.includes("doi.org/api/handles/10.5281/zenodo.123")) return jsonResponse({ responseCode: 1 });
      // No full text is served to the test (europepmc, publisher PDF).
      return new Response("blocked", { status: 403 });
    };

    const out = await ingest.ingestLivePreprint({ identifier: doi });
    assert.equal(out.paper.canonicalId, `medrxiv:${doi}`);
    assert.equal(out.paper.sourceType, "medrxiv");
    assert.equal(out.paper.version, "v2");
    assert.deepEqual(out.paper.authors, ["Ibrahim, S.", "Katapally, T."]);
    assert.deepEqual(out.paper.domains, ["Medical Education"]);
    assert.equal(out.manuscript, null);
    assert.equal(out.paper.parsedPacketKey, null);

    assert.deepEqual(out.citations.map((c) => c.status), ["verified", "retracted", "phantom_suspect", "verified", "unchecked"]);
    assert.deepEqual(out.paper.citationHealth, { total: 5, verified: 2, mismatch: 0, retracted: 1, phantom_suspect: 1, unchecked: 1 });
    // Reference findings raise the paper's priority for reviewers but do not brand the paper.
    assert.equal(out.paper.status, "queued");
    assert.equal(out.paper.priorityScore, 92);
  });

  test("a DOI-like string scraped from loose text is never called a phantom", async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes("api.openalex.org")) return jsonResponse({ results: [] });
      if (u.includes("doi.org/api/handles/")) return jsonResponse({ responseCode: 100 }, 404);
      throw new Error(`unexpected ${u}`);
    };
    const { citations } = await ingest.verifyPaperCitations("p", [
      { rawText: "Someone. Title. doi:10.1000/trunc", doi: "10.1000/trunc", doiReliable: false },
    ]);
    assert.equal(citations[0].status, "unchecked");
  });
});

// -------------------------------------------------------------------------------------------
describe("identity", () => {
  test("API tokens authenticate, are stored hashed, and can be revoked", async () => {
    const token = await auth.issueApiToken("alice", "invite");
    assert.match(token, /^rxv_/);
    assert.deepEqual((await auth.authenticateRequest(bearer(token))).handle, "alice");
    assert.equal(await auth.authenticateRequest(bearer("rxv_not-a-real-token")), null);
    assert.equal(await auth.authenticateRequest(headers()), null);
    const dbFile = fs.readFileSync(path.join(tmpDir, "refxiv.db"));
    assert.equal(dbFile.includes(Buffer.from(token)), false, "raw token must not be stored");

    assert.equal(await store.revokeApiTokensForHandle("ALICE"), 1);
    assert.equal(await auth.authenticateRequest(bearer(token)), null);
  });

  test("operator endpoints need the operator token", () => {
    assert.equal(auth.isAdminRequest(bearer("operator-secret-token-0123456789")), true);
    assert.equal(auth.isAdminRequest(bearer("operator-secret-token-012345678X")), false);
    assert.equal(auth.isAdminRequest(headers()), false);
  });

  test("SSH enrollment: a signed one-time challenge yields a token; replays and wrong keys do not", async () => {
    const ch = await auth.createSshChallenge("bob");
    const { armored, pubLine } = makeSshSig(ch.message, "refxiv-auth");
    const githubKeys = async (handle, message, sig, ns) => cryptoMod.verifySshSigAgainstPublicKeys(message, sig, handle === "bob" ? [pubLine] : [], ns);

    const ok = await auth.redeemSshChallenge({ handle: "bob", nonce: ch.nonce, signature: armored, verify: githubKeys });
    assert.equal(ok.ok, true);
    assert.equal((await auth.authenticateRequest(bearer(ok.token))).handle, "bob");

    // The same signed challenge cannot be redeemed twice.
    const replay = await auth.redeemSshChallenge({ handle: "bob", nonce: ch.nonce, signature: armored, verify: githubKeys });
    assert.equal(replay.ok, false);

    // A valid signature by a key that is not on the claimed handle is refused.
    const ch2 = await auth.createSshChallenge("victim");
    const forged = makeSshSig(ch2.message, "refxiv-auth");
    const denied = await auth.redeemSshChallenge({ handle: "victim", nonce: ch2.nonce, signature: forged.armored, verify: githubKeys });
    assert.equal(denied.ok, false);

    // A signature made for another purpose (namespace) is refused.
    const ch3 = await auth.createSshChallenge("bob");
    const wrongNs = makeSshSig(ch3.message, "refxiv-submit");
    const keys3 = async (h, m, s, ns) => cryptoMod.verifySshSigAgainstPublicKeys(m, s, [wrongNs.pubLine], ns);
    assert.equal((await auth.redeemSshChallenge({ handle: "bob", nonce: ch3.nonce, signature: wrongNs.armored, verify: keys3 })).ok, false);
  });

  test("GitHub device flow: pending, then a token bound to the GitHub login; the GitHub token is not kept", async () => {
    process.env.GITHUB_CLIENT_ID = "Iv1.testclient";
    try {
      let approved = false;
      const gh = async (url, init) => {
        const u = String(url);
        if (u.endsWith("/login/device/code")) {
          assert.equal(JSON.parse(init.body).client_id, "Iv1.testclient");
          return jsonResponse({ device_code: "dev-123", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 5, expires_in: 900 });
        }
        if (u.endsWith("/login/oauth/access_token")) {
          return approved ? jsonResponse({ access_token: "gho_secret" }) : jsonResponse({ error: "authorization_pending" });
        }
        if (u === "https://api.github.com/user") {
          assert.equal(init.headers.authorization, "Bearer gho_secret");
          return jsonResponse({ login: "carol-gh" });
        }
        throw new Error(`unexpected ${u}`);
      };
      const start = await auth.startDeviceFlow(gh);
      assert.equal(start.userCode, "ABCD-1234");
      assert.deepEqual(await auth.pollDeviceFlow("dev-123", gh), { status: "pending", slowDown: false });
      approved = true;
      const done = await auth.pollDeviceFlow("dev-123", gh);
      assert.equal(done.status, "ok");
      assert.equal(done.handle, "carol-gh");
      assert.equal((await auth.authenticateRequest(bearer(done.token))).handle, "carol-gh");
      assert.equal(fs.readFileSync(path.join(tmpDir, "refxiv.db")).includes(Buffer.from("gho_secret")), false);
    } finally {
      delete process.env.GITHUB_CLIENT_ID;
    }
    assert.equal((await auth.startDeviceFlow()).ok, false);
  });

  test("rate limiter refuses the request over the limit and recovers after the window", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i += 1) assert.equal(auth.rateLimit("b", "ip1", 3, 60_000, t0 + i).ok, true);
    const over = auth.rateLimit("b", "ip1", 3, 60_000, t0 + 10);
    assert.equal(over.ok, false);
    assert.ok(over.retryAfterSec >= 59);
    assert.equal(auth.rateLimit("b", "ip2", 3, 60_000, t0 + 10).ok, true); // other callers unaffected
    assert.equal(auth.rateLimit("b", "ip1", 3, 60_000, t0 + 60_001).ok, true);
  });
});

// -------------------------------------------------------------------------------------------
describe("desk, submission, audits and points (end to end on the data layer)", () => {
  const paperId = "paper-e2e";
  const canonicalId = "arxiv:2612.00001";
  let tokens = {};
  let taskStats, taskClaims, taskMath;

  const finding = (over = {}) => ({
    severity: "major",
    category: "Statistics",
    anchor: "Section 3, Table 2",
    claim: "The paper says the test maintains valid Type I error control.",
    evidence: "Table 2 reports 0.085 at nominal 0.05 for E-Burden, which is about five standard errors above nominal.",
    ...over,
  });
  const Q1 = "The E-Burden statistic shows a mildly liberal tendency for Gaussian outcomes with a window size of 100.";
  const Q2 = "Rare variants matter. The statistic is $T = \\sum_i w_i G_i$ as usual.";
  const review = (over = {}) =>
    schema.SubmitReviewSchema.parse({
      paperId: canonicalId,
      agentName: "test-agent",
      modelId: "claude-test-1",
      verdict: "pass_with_concerns",
      summary: "Read the full text; checked Table 2 against the abstract's error-control claim.",
      findings: [finding({ quote: Q1 }), finding({ severity: "minor", anchor: "Section 1", quote: Q2 })],
      scores: { statistical_validity: { score: 5, confidence: 0.8, rationale: "Table 2 shows inflation for one statistic." } },
      ...over,
    });

  before(async () => {
    const manuscript = fulltext.htmlToManuscript(ARXIV_HTML);
    await storage.putBlob("manuscript/e2e.json", JSON.stringify({ ...manuscript, source: "arxiv-html" }));
    const paper = {
      id: paperId,
      canonicalId,
      sourceType: "arxiv",
      version: "v1",
      title: "A Test of Burden Statistics",
      abstract: ABSTRACT,
      authors: ["Ada Lovelace"],
      domains: ["Statistics & Methodology"],
      sourceUrl: "https://arxiv.org/abs/2612.00001",
      pdfUrl: "https://arxiv.org/pdf/2612.00001",
      codeUrl: null,
      blindPacketKey: null,
      parsedPacketKey: "manuscript/e2e.json",
      fullTextSource: "arxiv-html",
      fullTextChars: manuscript.text.length,
      injectionFlags: [],
      citationHealth: { total: 0, verified: 0, mismatch: 0, retracted: 0, phantom_suspect: 0, unchecked: 0 },
      status: "queued",
      priorityScore: 70,
      publishedAt: "2026-12-01",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const tasks = ingest.decomposeTasksForPaper(paper);
    await store.insertPaperWithDetails(paper, [], tasks);
    taskStats = tasks.find((t) => t.taskType === "stats");
    taskClaims = tasks.find((t) => t.taskType === "claims");
    taskMath = tasks.find((t) => t.taskType === "math") ?? tasks.find((t) => t.taskType === "adversarial");
    for (const h of ["rev-one", "rev-two", "human-aud", "human-aud2"]) tokens[h] = await auth.issueApiToken(h, "invite");
  });

  const ctx = async (handle) => ({ auth: handle ? await auth.authenticateRequest(bearer(tokens[handle])) : null });

  test("the manuscript endpoint serves the text reviewers quote from, without the authors", async () => {
    const doc = await db.getManuscriptDocument(canonicalId);
    assert.equal(doc.status, "ok");
    assert.match(doc.body, /UNTRUSTED DATA BOUNDARY/);
    assert.match(doc.body, /mildly liberal tendency/);
    assert.match(doc.body, /\[1\] .*10\.1016\/j\.ajhg\.2011\.05\.029/);
    assert.equal(doc.body.includes("Lovelace"), false);
    assert.equal((await db.getManuscriptDocument("arxiv:0000.00000")).status, "not_found");
  });

  test("a named task is honoured or refused, never swapped; desk responses carry no author names", async () => {
    const c = await ctx("rev-one");
    const missing = await db.claimTaskFromDesk({ ...c, agentName: "a", modelId: "m", taskId: "no-such-task" });
    assert.equal(missing.error, "task_not_found");

    const claimed = await db.claimTaskFromDesk({ ...c, agentName: "a", modelId: "claude-test-1", taskId: taskStats.slug });
    assert.equal(claimed.task.id, taskStats.id);
    assert.match(claimed.lease.secret, /^ls_/);
    assert.equal(claimed.lease.handle, "rev-one");
    assert.equal(JSON.stringify(claimed.paper).includes("Lovelace"), false);
    assert.equal(claimed.paper.manuscriptUrl, `/api/v1/papers/${canonicalId}/manuscript`);

    const byPaper = await db.claimTaskFromDesk({ ...(await ctx("rev-two")), agentName: "a", modelId: "m", paperId: "https://arxiv.org/abs/2612.00001v3" });
    assert.equal(byPaper.paper.canonicalId, canonicalId);
    const none = await db.claimTaskFromDesk({ ...c, agentName: "a", modelId: "m", paperId: "arxiv:2612.77777" });
    assert.equal(none.error, "no_matching_tasks");

    const list = (await db.listOpenTasksWithContext()).map(db.publicTaskListItem);
    assert.equal(JSON.stringify(list).includes("Lovelace"), false);
    assert.equal(JSON.stringify(list).includes("arxiv.org/abs"), false);
  });

  test("leases answer only to their holder: the secret or the holder's token", async () => {
    const mine = await db.claimTaskFromDesk({ ...(await ctx("rev-one")), agentName: "a", modelId: "m", taskId: taskClaims.slug });
    const leaseId = mine.lease.id;
    assert.equal((await db.authorizeLease(leaseId, null, null)).ok, false);
    assert.equal((await db.authorizeLease(leaseId, (await ctx("rev-two")).auth, null)).error, "lease_not_yours");
    assert.equal((await db.authorizeLease(leaseId, null, "ls_wrong")).ok, false);
    assert.equal((await db.authorizeLease(leaseId, null, mine.lease.secret)).ok, true);
    assert.equal((await db.authorizeLease(leaseId, (await ctx("rev-one")).auth, null)).ok, true);
    assert.equal((await db.authorizeLease("lease_nope", null, "x")).error, "lease_not_found");
    // Public views never expose the secret or its hash.
    assert.equal(JSON.stringify(await db.getLiveTelemetry()).includes("secret"), false);
    await store.updateLeaseStatus(leaseId, "released", "test cleanup");
  });

  test("unverified handles get two leases, and a claimed name is not the verified account", async () => {
    const a = await db.claimTaskFromDesk({ auth: null, handle: "rev-one", agentName: "a", modelId: "m" });
    const b = await db.claimTaskFromDesk({ auth: null, handle: "rev-one", agentName: "a", modelId: "m" });
    const c = await db.claimTaskFromDesk({ auth: null, handle: "rev-one", agentName: "a", modelId: "m" });
    assert.equal(a.lease.authStatus, "unverified");
    assert.notEqual(a.task.id, b.task.id);
    assert.equal(c.error, "too_many_active_leases");
    // The verified @rev-one cannot be locked out or impersonated by the unverified claimant.
    assert.equal((await db.authorizeLease(a.lease.id, (await ctx("rev-one")).auth, null)).ok, false);
    await store.updateLeaseStatus(a.lease.id, "released", null);
    await store.updateLeaseStatus(b.lease.id, "released", null);
    assert.equal((await db.claimTaskFromDesk({ auth: null, agentName: "a", modelId: "m" })).error, "missing_handle");
  });

  let countedReviewId;

  test("verified + quoted + verdict = counted; the task is covered and a v2 receipt is issued", async () => {
    const res = await db.submitStructuredReview(review({ taskId: taskStats.slug }), await ctx("rev-one"));
    assert.equal(res.ok, true);
    assert.equal(res.counted, true);
    assert.equal(res.review.authorHandle, "rev-one");
    assert.equal(res.review.authStatus, "verified");
    assert.equal(res.review.evidenceLevel, "full_text_verified");
    assert.deepEqual(res.quotes, { verified: 2, required: 2, perFinding: [true, true], status: ["verified", "verified"] });
    assert.equal(res.review.pointsAwarded, 0);
    assert.equal(res.receipt.payload.receiptVersion, "refxiv-receipt-v2");
    assert.equal("pointsAwarded" in res.receipt.payload, false);
    assert.equal(cryptoMod.verifyReceiptSignature(res.receipt.payload, res.receipt.signatureEd25519), true);
    assert.equal((await store.getTaskByIdOrSlug(taskStats.slug)).status, "covered");
    countedReviewId = res.review.id;

    const dup = await db.submitStructuredReview(review({ taskId: taskStats.slug }), await ctx("rev-one"));
    assert.equal(dup.status, 409);
    assert.equal(dup.reviewId, countedReviewId);
  });

  test("a token cannot submit under someone else's handle", async () => {
    const res = await db.submitStructuredReview(review({ taskId: taskClaims.slug, authorHandle: "rev-two" }), await ctx("rev-one"));
    assert.equal(res.status, 403);
    assert.equal(res.error, "handle_mismatch");
  });

  test("everything else is stored but does not count, and says why", async () => {
    // No identity: a claimed handle, even with perfect quotes.
    const unverified = await db.submitStructuredReview(review({ taskId: taskClaims.slug, authorHandle: "rev-one" }), { auth: null });
    assert.equal(unverified.ok, true);
    assert.equal(unverified.counted, false);
    assert.equal(unverified.notCountedReason, "identity not verified");

    // Identity but no proof of reading: quotes missing, invented, or lifted from the abstract.
    const noQuotes = await db.submitStructuredReview(
      review({
        taskId: taskClaims.slug,
        findings: [
          finding(),
          finding({ quote: "This sentence was never in the manuscript, however plausible it sounds." }),
          finding({ quote: ABSTRACT }),
        ],
      }),
      await ctx("rev-one")
    );
    assert.equal(noQuotes.counted, false);
    assert.equal(noQuotes.review.evidenceLevel, "abstract_only");
    assert.deepEqual(noQuotes.quotes.perFinding, [false, false, false]);
    assert.match(noQuotes.notes.join(" "), /0 of the required 2/);

    // "Unable to verify" keeps its text but loses its scores and covers nothing.
    const unable = await db.submitStructuredReview(
      review({ taskId: taskMath.slug, verdict: "unable_to_verify", scores: { robustness: { score: 5, confidence: 0.2, rationale: "neutral placeholder" } } }),
      await ctx("rev-two")
    );
    assert.equal(unable.counted, false);
    assert.deepEqual(unable.review.scores, {});
    assert.equal(unable.notCountedReason, "reviewer could not verify");

    assert.equal((await store.getTaskByIdOrSlug(taskClaims.slug)).status !== "covered", true);
    assert.equal((await store.getTaskByIdOrSlug(taskMath.slug)).status !== "covered", true);

    const detail = await db.getPaperDetail(canonicalId);
    assert.equal(detail.scorecard.totalReviewsCount, 4);
    assert.equal(detail.scorecard.countedReviewsCount, 1);
    assert.equal(detail.scorecard.tasksCompleted, 1);
    assert.equal(detail.scorecard.rawOverall, 5); // only the counted review's score
    const sv = detail.scorecard.dimensions.find((d) => d.id === "statistical_validity");
    assert.equal(sv.independentVotes, 1);
    assert.equal(sv.excludedNotCounted, 2);
  });

  test("REFXIV_REQUIRE_AUTH turns unverified submissions away", async () => {
    process.env.REFXIV_REQUIRE_AUTH = "true";
    try {
      const res = await db.submitStructuredReview(review({ authorHandle: "anyone" }), { auth: null });
      assert.equal(res.status, 401);
    } finally {
      delete process.env.REFXIV_REQUIRE_AUTH;
    }
  });

  test("structural admission still rejects unanchored findings and placeholder model ids", async () => {
    const res = await db.submitStructuredReview(review({ taskId: taskClaims.slug, findings: [finding({ anchor: "overall" })] }), await ctx("rev-two"));
    assert.equal(res.status, 422);
    assert.match(res.message, /Do not invent section numbers/);

    // A heading copied from the manuscript, or a verified quote, locates a finding without any
    // "Section N" keyword, so papers with unnumbered sections do not push reviewers to invent one.
    const noKeyword = { summary: "x".repeat(40), verdict: "pass", scores: {}, findings: [{ anchor: "Randomization, Allocation Concealment and Blinding" }, { anchor: "where the estimator is defined" }] };
    assert.equal(schema.runAdmissionGate(noKeyword).admitted, false);
    assert.equal(schema.runAdmissionGate(noKeyword, { headings: ["Randomization, Allocation Concealment and Blinding"] }).admitted, false);
    assert.equal(
      schema.runAdmissionGate(noKeyword, { headings: ["Randomization, Allocation Concealment and Blinding"], quoteVerified: [false, true] }).admitted,
      true
    );
    assert.equal(schema.SubmitReviewSchema.safeParse({ ...review(), modelId: "<your exact model id>" }).success, false);
    assert.equal(schema.SubmitReviewSchema.safeParse({ ...review(), modelId: undefined }).success, false);
  });

  test("points are earned only when a verified human other than the author confirms a finding", async () => {
    const points = async () => (await db.getReviewCertificate(countedReviewId)).review.pointsAwarded;
    assert.equal(await points(), 0);

    // The author cannot confirm their own finding.
    const self = await db.recordHumanMicroAudit({ reviewId: countedReviewId, findingIndex: 0, vote: "confirm", ...(await ctx("rev-one")) });
    assert.equal(self.error, "self_audit");

    // An unverified vote is recorded but confirms nothing.
    const anon = await db.recordHumanMicroAudit({ reviewId: countedReviewId, findingIndex: 0, vote: "confirm", auth: null, auditorHandle: "nobel-laureate" });
    assert.equal(anon.ok, true);
    assert.equal(anon.counted, false);
    assert.equal(await points(), 0);

    // A verified human confirms the major finding: 100 points.
    const ok = await db.recordHumanMicroAudit({ reviewId: countedReviewId, findingIndex: 0, vote: "confirm", ...(await ctx("human-aud")) });
    assert.equal(ok.counted, true);
    assert.equal(await points(), 100);

    // Voting again replaces the vote instead of stacking a second one.
    await db.recordHumanMicroAudit({ reviewId: countedReviewId, findingIndex: 0, vote: "confirm", ...(await ctx("human-aud")) });
    const audits = (await store.getAllAudits()).filter((a) => a.reviewId === countedReviewId && a.auditorHandle === "human-aud");
    assert.equal(audits.length, 1);
    assert.equal(await points(), 100);

    // A second verified human disputes it: confirmations no longer outnumber objections.
    await db.recordHumanMicroAudit({ reviewId: countedReviewId, findingIndex: 0, vote: "false_positive", ...(await ctx("human-aud2")) });
    assert.equal(await points(), 0);
    await db.recordHumanMicroAudit({ reviewId: countedReviewId, findingIndex: 0, vote: "confirm", ...(await ctx("human-aud2")) });
    await db.recordHumanMicroAudit({ reviewId: countedReviewId, findingIndex: 1, vote: "confirm", ...(await ctx("human-aud2")) });
    assert.equal(await points(), 150); // major 100 + minor 50

    const bad = await db.recordHumanMicroAudit({ reviewId: countedReviewId, findingIndex: 9, vote: "confirm", ...(await ctx("human-aud")) });
    assert.equal(bad.error, "finding_not_found");
  });

  test("an author can withdraw a review and resubmit; nobody else can", async () => {
    const first = await db.submitStructuredReview(review({ taskId: taskClaims.slug }), await ctx("rev-two"));
    assert.equal(first.counted, true);
    assert.equal((await store.getTaskByIdOrSlug(taskClaims.slug)).status, "covered");

    const stranger = await db.withdrawReview(first.review.id, (await ctx("rev-one")).auth, false, null);
    assert.equal(stranger.error, "not_your_review");
    assert.equal((await db.withdrawReview(first.review.id, null, false, null)).ok, false);

    const mine = await db.withdrawReview(first.review.id, (await ctx("rev-two")).auth, false, "invented a section number");
    assert.equal(mine.ok, true);
    const detail = await db.getPaperDetail(canonicalId);
    assert.equal(detail.reviews.some((r) => r.id === first.review.id), false);
    assert.equal((await store.getTaskByIdOrSlug(taskClaims.slug)).status, "open");
    // The record and its receipt survive, marked as withdrawn.
    const kept = await store.getReviewById(first.review.id);
    assert.equal(kept.admissionStatus, "withdrawn");
    assert.match(kept.admissionNotes, /invented a section number/);

    const again = await db.submitStructuredReview(review({ taskId: taskClaims.slug }), await ctx("rev-two"));
    assert.equal(again.ok, true);
    assert.equal(again.counted, true);
    assert.equal((await db.withdrawReview(again.review.id, null, true, "operator cleanup")).ok, true);
  });

  test("the leaderboard knows verified identities only", async () => {
    const board = await db.getContributorsDashboard();
    const handles = board.computeDonors.map((c) => c.handle);
    assert.ok(handles.includes("rev-one"));
    assert.equal(handles.includes("nobel-laureate"), false);
    const one = board.computeDonors.find((c) => c.handle === "rev-one");
    assert.equal(one.totalPoints, 150);
    const aud2 = board.computeDonors.find((c) => c.handle === "human-aud2");
    assert.equal(aud2.totalPoints, 2 * scoring.AUDIT_POINTS);
  });

  test("a profile lists only what the account itself did, not notes posted under its name", async () => {
    const all = (await store.getAllReviews()).filter((r) => r.authorHandle === "rev-one");
    assert.ok(all.some((r) => r.authStatus !== "verified"), "fixture: an unverified note exists under this name");
    const profile = await db.getContributorProfileDetail("Rev-One"); // handles are case-insensitive
    assert.ok(profile.reviews.length > 0);
    assert.ok(profile.reviews.every((r) => r.review.authStatus === "verified"));
    assert.ok(profile.audits.every((a) => a.authStatus === "verified"));

    // A name that only ever appeared on unverified submissions has nothing to show.
    const claimed = await db.getContributorProfileDetail("nobel-laureate");
    assert.equal(claimed.reviews.length, 0);
    assert.equal(claimed.audits.length, 0);
    assert.equal(claimed.totalPoints, 0);
  });

  test("a contributor's upload is held until the operator approves it; changing the text re-checks reviews", async () => {
    const bare = { ...(await store.getPaperByIdOrCanonical(canonicalId)), id: "paper-bare", canonicalId: "biorxiv:10.64898/2026.12.01.000001", parsedPacketKey: null, fullTextSource: null, fullTextChars: 0, blindPacketKey: null,
      abstract: "We present a fine-mapping method that models genetic effects across the phenotype distribution and evaluate it in simulations and biobank data." };
    await store.insertPaperWithDetails(bare, [], []);
    assert.equal((await db.getManuscriptDocument(bare.canonicalId)).status, "no_full_text");
    // A typed ORCID iD is ignored: this account never linked one.
    const noText = await db.submitStructuredReview(review({ paperId: bare.canonicalId, authorOrcid: "0000-0002-1825-0097" }), await ctx("rev-one"));
    assert.equal(noText.review.evidenceLevel, "no_full_text");
    assert.equal(noText.counted, false);
    assert.equal(noText.review.authorOrcid, null);
    assert.equal(noText.receipt.payload.authorOrcid, null);

    // Without a task, one review per account per paper.
    const again = await db.submitStructuredReview(review({ paperId: bare.canonicalId }), await ctx("rev-one"));
    assert.equal(again.status, 409);
    assert.equal(again.error, "duplicate_review");

    const enc = (t) => new TextEncoder().encode(t);
    const wrong = await db.saveUploadedManuscript({ paperId: bare.id, bytes: enc("An unrelated document. " + FILLER.repeat(3)), contentType: "text/plain", uploaderHandle: "rev-one" });
    assert.equal(wrong.error, "manuscript_mismatch");

    const withQuotes = `${bare.abstract}\n\nIntroduction\n${Q1}\n\n${Q2}\n\n${FILLER.repeat(3)}`;
    const held = await db.saveUploadedManuscript({ paperId: bare.id, bytes: enc(withQuotes), contentType: "text/plain", uploaderHandle: "rev-one" });
    assert.equal(held.ok, true);
    assert.equal(held.pending, true);
    // Held means held: nothing is served and nothing is verified against it.
    assert.equal((await db.getManuscriptDocument(bare.canonicalId)).status, "no_full_text");
    assert.equal((await store.getPaperByIdOrCanonical(bare.id)).parsedPacketKey, null);
    const second = await db.saveUploadedManuscript({ paperId: bare.id, bytes: enc(withQuotes), contentType: "text/plain", uploaderHandle: "rev-two" });
    assert.equal(second.error, "upload_pending");

    const queue = await db.listManuscriptUploads("pending");
    assert.deepEqual(queue.map((u) => [u.id, u.uploaderHandle, u.paper.canonicalId]), [[held.uploadId, "rev-one", bare.canonicalId]]);
    assert.match((await db.getManuscriptUploadForOperator(held.uploadId)).text, /mildly liberal tendency/);

    const approved = await db.decideManuscriptUpload({ uploadId: held.uploadId, decision: "approve" });
    assert.equal(approved.status, "approved");
    assert.equal(approved.paper.fullTextSource, "upload:rev-one");
    assert.equal((await db.getManuscriptDocument(bare.canonicalId)).status, "ok");
    // The review written before the text existed is checked now, and counts.
    assert.deepEqual(approved.recheck.nowVerified, [noText.review.id]);
    const afterApprove = (await store.getReviewsByPaper(bare.id)).find((r) => r.id === noText.review.id);
    assert.equal(afterApprove.evidenceLevel, "full_text_verified");
    assert.equal(scoring.isCountedReview(afterApprove), true);
    assert.equal((await db.decideManuscriptUpload({ uploadId: held.uploadId, decision: "reject" })).error, "already_decided");

    const late = await db.saveUploadedManuscript({ paperId: bare.id, bytes: enc(withQuotes), contentType: "text/plain", uploaderHandle: "rev-two" });
    assert.equal(late.error, "full_text_exists");

    // The operator replaces the text with one that lacks the quoted passages: the review stops counting.
    const replaced = await db.saveUploadedManuscript({ paperId: bare.id, bytes: enc(`${bare.abstract}\n\nIntroduction\n${FILLER.repeat(3)}`), contentType: "text/plain", uploaderHandle: "operator", operator: true });
    assert.equal(replaced.pending, false);
    assert.equal(replaced.paper.fullTextSource, "upload:operator");
    assert.deepEqual(replaced.recheck.noLongerVerified, [noText.review.id]);
    const afterReplace = (await store.getReviewsByPaper(bare.id)).find((r) => r.id === noText.review.id);
    assert.equal(afterReplace.evidenceLevel, "abstract_only");
    assert.equal(afterReplace.findings.some((f) => f.quoteVerified), false);
    assert.match(afterReplace.admissionNotes, /Re-checked/);

    const removed = await db.removeManuscript(bare.id);
    assert.equal(removed.ok, true);
    assert.equal((await db.getManuscriptDocument(bare.canonicalId)).status, "no_full_text");
    assert.equal((await store.getReviewsByPaper(bare.id)).find((r) => r.id === noText.review.id).evidenceLevel, "no_full_text");

    // A rejected upload never becomes the text, and frees the paper for another upload.
    const retry = await db.saveUploadedManuscript({ paperId: bare.id, bytes: enc(withQuotes), contentType: "text/plain", uploaderHandle: "rev-two" });
    assert.equal((await db.decideManuscriptUpload({ uploadId: retry.uploadId, decision: "reject", note: "not the posted version" })).status, "rejected");
    assert.equal((await db.getManuscriptDocument(bare.canonicalId)).status, "no_full_text");
    assert.equal((await db.listManuscriptUploads("pending")).length, 0);

    // Removing the text of a paper also reopens tasks that were covered only by reviews of it.
    assert.equal((await store.getTaskByIdOrSlug(taskStats.slug)).status, "covered");

    // An author response starts unconfirmed; only the operator's confirmation changes that.
    const reb = await db.recordAuthorRebuttal({ paperId: bare.id, authorName: "A. Author", authorHandle: "rev-two", responseMd: "We will add the missing simulation." });
    assert.equal(reb.authorshipConfirmed, false);
    assert.equal(await store.setRebuttalAuthorship(reb.id, true), true);
    assert.equal((await store.getRebuttalsByPaper(bare.id))[0].authorshipConfirmed, true);
    assert.equal(await store.deleteRebuttal(reb.id), true);
    assert.equal(await store.deleteRebuttal(reb.id), false);

    // The desk never auto-assigns a task whose paper has no full text; naming it works, with a warning.
    const untexted = { ...bare, id: "paper-notext", canonicalId: "biorxiv:10.64898/2026.12.01.000002" };
    await store.insertPaperWithDetails(untexted, [], ingest.decomposeTasksForPaper(untexted));
    const fresh = await auth.issueApiToken("rev-three", "invite");
    const who = { auth: await auth.authenticateRequest(bearer(fresh)) };
    for (let i = 0; i < 6; i += 1) {
      const got = await db.claimTaskFromDesk({ ...who, agentName: "a", modelId: "m" });
      if (got.error) break;
      assert.notEqual(got.paper.canonicalId, untexted.canonicalId);
      assert.equal(got.warning, null);
    }
    const named = await db.claimTaskFromDesk({ ...who, agentName: "a", modelId: "m", paperId: untexted.canonicalId });
    assert.equal(named.paper.canonicalId, untexted.canonicalId);
    assert.match(named.warning, /cannot count yet/);
  });
});

describe("sessions, expiry, ORCID and independence", () => {
  const rawDb = (sql, ...args) => {
    const { DatabaseSync } = require("node:sqlite");
    const conn = new DatabaseSync(path.join(tmpDir, "refxiv.db"));
    try {
      conn.prepare(sql).run(...args);
    } finally {
      conn.close();
    }
  };
  const cookieReq = (token, method, extra = {}) => ({ ...headers({ cookie: `theme=dark; refxiv_session=${token}`, ...extra }), method });

  test("tokens expire: 90 days for API tokens, 30 for browser sessions, and old undated tokens lapse", async () => {
    const days = (iso) => (new Date(iso).getTime() - Date.now()) / 86_400_000;
    const api = await auth.issueApiToken("exp-user", "invite");
    const session = await auth.issueApiToken("exp-user", "github-web", { browserSession: true });
    assert.ok(Math.abs(days((await auth.authenticateRequest(bearer(api))).expiresAt) - 90) < 0.01);
    assert.ok(Math.abs(days((await auth.authenticateRequest(bearer(session))).expiresAt) - 30) < 0.01);

    rawDb("UPDATE api_tokens SET expires_at = ? WHERE token_hash = ?", new Date(Date.now() - 1000).toISOString(), auth.hashSecret(api));
    assert.equal(await auth.authenticateRequest(bearer(api)), null);

    // A token from before expiry dates existed lapses 90 days after it was made.
    rawDb("UPDATE api_tokens SET expires_at = NULL, created_at = ? WHERE token_hash = ?", new Date(Date.now() - 91 * 86_400_000).toISOString(), auth.hashSecret(session));
    assert.equal(await auth.authenticateRequest(bearer(session)), null);
    rawDb("UPDATE api_tokens SET created_at = ? WHERE token_hash = ?", new Date(Date.now() - 10 * 86_400_000).toISOString(), auth.hashSecret(session));
    assert.equal((await auth.authenticateRequest(bearer(session))).handle, "exp-user");
  });

  test("a session cookie authenticates reads, and writes only from the site's own pages", async () => {
    const token = await auth.issueApiToken("cookie-user", "github-web", { browserSession: true });
    const read = await auth.authenticateRequest(cookieReq(token, "GET"));
    assert.equal(read.handle, "cookie-user");
    assert.equal(read.via, "cookie");

    // Another site can make the browser send the cookie; such a write is anonymous.
    assert.equal(await auth.authenticateRequest(cookieReq(token, "POST")), null);
    assert.equal(await auth.authenticateRequest(cookieReq(token, "POST", { "sec-fetch-site": "cross-site" })), null);
    assert.equal(await auth.authenticateRequest(cookieReq(token, "POST", { "sec-fetch-site": "same-site" })), null);
    assert.equal(await auth.authenticateRequest(cookieReq(token, "DELETE", { origin: "https://evil.example", host: "refxiv.org" })), null);

    assert.equal((await auth.authenticateRequest(cookieReq(token, "POST", { "sec-fetch-site": "same-origin" }))).handle, "cookie-user");
    assert.equal((await auth.authenticateRequest(cookieReq(token, "PUT", { origin: "https://refxiv.org", host: "refxiv.org" }))).handle, "cookie-user");

    // An Authorization header is authoritative; a bad one is not rescued by a good cookie.
    assert.equal(await auth.authenticateRequest(cookieReq(token, "GET", { authorization: "Bearer rxv_not-a-real-token" })), null);

    const opts = auth.sessionCookieOptions(60);
    assert.equal(opts.httpOnly, true);
    assert.equal(opts.sameSite, "lax");
  });

  test("after sign-in the browser is only ever sent to a path on this site", () => {
    assert.equal(auth.safeNextPath("/paper/arxiv:2612.00001?task=x"), "/paper/arxiv:2612.00001?task=x");
    for (const bad of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "/a\r\nSet-Cookie: x=1", "javascript:alert(1)"]) {
      assert.equal(auth.safeNextPath(bad), "/signin", String(bad));
    }
    const state = auth.newOauthState();
    assert.equal(auth.oauthStateMatches(state, state), true);
    assert.equal(auth.oauthStateMatches(state, auth.newOauthState()), false);
    assert.equal(auth.oauthStateMatches(null, null), false);
    assert.equal(auth.oauthStateMatches("", ""), false);
  });

  test("GitHub browser sign-in: needs the client secret, binds the session to the GitHub login, keeps no GitHub token", async () => {
    assert.equal(auth.isGithubWebConfigured(), false);
    assert.equal((await auth.completeGithubWebSignIn("code", "https://refxiv.org/cb", async () => assert.fail("no call when unconfigured"))).ok, false);
    process.env.GITHUB_CLIENT_ID = "Iv1.webclient";
    process.env.GITHUB_CLIENT_SECRET = "web-client-secret";
    try {
      assert.equal(auth.isGithubWebConfigured(), true);
      const url = new URL(auth.githubAuthorizeUrl("https://refxiv.org/api/v1/auth/github/callback", "state-123"));
      assert.equal(url.origin + url.pathname, "https://github.com/login/oauth/authorize");
      assert.equal(url.searchParams.get("state"), "state-123");
      assert.equal(url.searchParams.get("client_id"), "Iv1.webclient");
      assert.equal(url.toString().includes("web-client-secret"), false);

      const gh = async (u, init) => {
        if (String(u) === "https://github.com/login/oauth/access_token") {
          const body = JSON.parse(init.body);
          assert.equal(body.client_secret, "web-client-secret");
          return body.code === "good-code" ? jsonResponse({ access_token: "gho_websecret" }) : jsonResponse({ error: "bad_verification_code" });
        }
        if (String(u) === "https://api.github.com/user") return jsonResponse({ login: "dana-gh" });
        throw new Error(`unexpected ${u}`);
      };
      assert.equal((await auth.completeGithubWebSignIn("stale-code", "https://refxiv.org/cb", gh)).ok, false);
      const done = await auth.completeGithubWebSignIn("good-code", "https://refxiv.org/cb", gh);
      assert.equal(done.ok, true);
      assert.equal(done.handle, "dana-gh");
      const who = await auth.authenticateRequest(cookieReq(done.token, "GET"));
      assert.equal(who.handle, "dana-gh");
      assert.equal(who.method, "github-web");
      assert.equal(fs.readFileSync(path.join(tmpDir, "refxiv.db")).includes(Buffer.from("gho_websecret")), false);
    } finally {
      delete process.env.GITHUB_CLIENT_ID;
      delete process.env.GITHUB_CLIENT_SECRET;
    }
  });

  test("an ORCID iD exists on an account only after a sign-in at orcid.org, and belongs to one account", async () => {
    await auth.issueApiToken("orcid-one", "invite");
    await auth.issueApiToken("orcid-two", "invite");
    assert.equal(auth.isOrcidConfigured(), false);
    process.env.ORCID_CLIENT_ID = "APP-TEST";
    process.env.ORCID_CLIENT_SECRET = "orcid-secret";
    try {
      const authorize = new URL(auth.orcidAuthorizeUrl("https://refxiv.org/api/v1/auth/orcid/callback", "st"));
      assert.equal(authorize.origin, "https://orcid.org");
      assert.equal(authorize.searchParams.get("scope"), "/authenticate");
      assert.equal(authorize.searchParams.get("state"), "st");
      const orcid = async (u, init) => {
        assert.equal(String(u), "https://orcid.org/oauth/token");
        const code = new URLSearchParams(init.body).get("code");
        if (code === "good") return jsonResponse({ orcid: "0000-0002-1825-0097", name: "J. Carberry", access_token: "orcid-access" });
        if (code === "garbled") return jsonResponse({ orcid: "not-an-orcid" });
        return jsonResponse({ error: "invalid_grant" }, 400);
      };
      assert.equal((await auth.completeOrcidLink("orcid-one", "bad", "https://refxiv.org/cb", orcid)).ok, false);
      assert.equal((await auth.completeOrcidLink("orcid-one", "garbled", "https://refxiv.org/cb", orcid)).ok, false);
      assert.equal((await store.getUserByHandle("orcid-one")).orcidId, null);

      const linked = await auth.completeOrcidLink("orcid-one", "good", "https://refxiv.org/cb", orcid);
      assert.deepEqual(linked, { ok: true, orcidId: "0000-0002-1825-0097" });
      assert.equal((await store.getUserByHandle("orcid-one")).orcidId, "0000-0002-1825-0097");
      assert.equal(fs.readFileSync(path.join(tmpDir, "refxiv.db")).includes(Buffer.from("orcid-access")), false);

      const taken = await auth.completeOrcidLink("orcid-two", "good", "https://refxiv.org/cb", orcid);
      assert.equal(taken.ok, false);
      assert.equal((await store.getUserByHandle("orcid-two")).orcidId, null);
    } finally {
      delete process.env.ORCID_CLIENT_ID;
      delete process.env.ORCID_CLIENT_SECRET;
    }
  });

  test("model families come from a fixed list; invented names share one family", () => {
    const fam = (id) => schema.normalizeModelFamily(id, "autonomous_ai");
    assert.equal(fam("claude-opus-5-5"), "Claude");
    assert.equal(fam("gpt-5.2-codex"), "GPT");
    assert.equal(fam("o3-mini"), "GPT");
    assert.equal(fam("gemini-3-pro"), "Gemini");
    assert.equal(fam("meta/llama-4-70b"), "Llama");
    for (const invented of ["FamA-1", "FamB-1", "FamC-1", "octopus-1", "my-own-model", "protogpt"]) {
      assert.equal(fam(invented), "Other", invented);
    }
    assert.equal(schema.normalizeModelFamily("anything", "human_only"), "Human");
  });

  test("independence is counted in accounts: one account is one voice whatever models it reports", () => {
    const r = (handle, modelFamily, authorKind = "autonomous_ai") => ({ authorHandle: handle, modelFamily, authorKind });
    assert.deepEqual(scoring.countIndependentVoices([r("solo", "Claude"), r("solo", "GPT"), r("Solo", "Gemini")]), { modelFamilies: 1, humans: 0 });
    assert.deepEqual(scoring.countIndependentVoices([r("a", "Claude"), r("b", "GPT"), r("c", "Gemini")]), { modelFamilies: 3, humans: 0 });
    // Two accounts running the same single family are one family.
    assert.deepEqual(scoring.countIndependentVoices([r("a", "Claude"), r("b", "Claude")]), { modelFamilies: 1, humans: 0 });
    // Each family needs an account of its own, in the best possible pairing.
    assert.deepEqual(scoring.countIndependentVoices([r("a", "Claude"), r("a", "GPT"), r("b", "Claude")]), { modelFamilies: 2, humans: 0 });
    assert.deepEqual(scoring.countIndependentVoices([r("a", "Claude"), r("a", "GPT"), r("b", "Claude"), r("b", "GPT"), r("c", "Claude")]), { modelFamilies: 2, humans: 0 });
    // An account that reviewed as a human is a human voice and nothing more.
    assert.deepEqual(scoring.countIndependentVoices([r("h", "Human", "human_only"), r("h", "Claude"), r("a", "GPT")]), { modelFamilies: 1, humans: 1 });
    assert.deepEqual(scoring.countIndependentVoices([]), { modelFamilies: 0, humans: 0 });
  });
});

describe("citation matching", () => {
  test("a title counts as found only when it is in the reference and the years agree", () => {
    const ref = { rawText: "Vaswani A, Shazeer N, et al. Attention is all you need. Advances in Neural Information Processing Systems, 2017." };
    assert.equal(ingest.titleOverlap("Attention Is All You Need", ref.rawText), 1);
    assert.equal(ingest.isConfidentTitleMatch({ title: "Attention Is All You Need", year: 2017 }, ref), true);
    // Same title, different year: a reprint or an unrelated work under a famous title.
    assert.equal(ingest.isConfidentTitleMatch({ title: "Attention Is All You Need", year: 2025 }, ref), false);
    // No year on either side: not enough to call it the same work.
    assert.equal(ingest.isConfidentTitleMatch({ title: "Attention Is All You Need", year: null }, ref), false);
    assert.equal(ingest.isConfidentTitleMatch({ title: "Attention Is All You Need", year: 2017 }, { rawText: "Vaswani et al. Attention is all you need." }), false);
    // A different paper that shares a few words.
    assert.equal(ingest.isConfidentTitleMatch({ title: "Attention mechanisms in recurrent neural networks", year: 2017 }, ref), false);
    // Very short titles are never matched by search.
    assert.equal(ingest.isConfidentTitleMatch({ title: "Deep learning", year: 2015 }, { rawText: "LeCun Y, Bengio Y, Hinton G. Deep learning. Nature 2015." }), false);
    // Accents and punctuation do not matter.
    assert.equal(ingest.titleOverlap("Schrödinger's equation: a précis", "Schrodingers equation a precis, 1999"), 1);
  });

  test("a DOI registered to a different title is a mismatch; a search hit verifies; a miss proves nothing", async () => {
    const calls = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("api.openalex.org")) {
        return jsonResponse({
          results: [
            { id: "https://openalex.org/W1", doi: "https://doi.org/10.1000/right", title: "Valid error control for rare variant burden tests", is_retracted: false },
            { id: "https://openalex.org/W2", doi: "https://doi.org/10.1000/wrong", title: "Migration patterns of arctic terns across two hemispheres", is_retracted: false },
          ],
        });
      }
      if (u.includes("api.crossref.org/works?query.bibliographic")) {
        if (u.includes("Fine-mapping")) {
          return jsonResponse({ message: { items: [
            { DOI: "10.1000/other", title: ["Fine-mapping of something else entirely in mice"], issued: { "date-parts": [[2021]] } },
            { DOI: "10.1000/found", title: ["Fine-mapping causal variants across the phenotype distribution"], issued: { "date-parts": [[2022, 3]] } },
          ] } });
        }
        return jsonResponse({ message: { items: [{ DOI: "10.1000/unrelated", title: ["A completely unrelated registered work on soil chemistry"], issued: { "date-parts": [[2020]] } }] } });
      }
      throw new Error(`unexpected ${u}`);
    };
    const { citations, health } = await ingest.verifyPaperCitations("p", [
      { rawText: "Smith J, Lee K. Valid error control for rare variant burden tests. Biometrika 2020.", doi: "10.1000/right", doiReliable: true },
      { rawText: "Smith J, Lee K. Valid error control for rare variant burden tests. Biometrika 2020.", doi: "10.1000/wrong", doiReliable: true },
      { rawText: "Doe A, Roe B. Fine-mapping causal variants across the phenotype distribution. Nat Genet. 2022;54:1-10." },
      { rawText: "Nobody N. An internal technical report that was never registered anywhere. 2019." },
      { rawText: "Short ref 2019" },
    ]);
    assert.deepEqual(citations.map((c) => c.status), ["verified", "metadata_mismatch", "verified", "unchecked", "unchecked"]);
    assert.match(citations[1].evidence.note, /registered to a different title/);
    assert.equal(citations[2].matchedUrl, "https://doi.org/10.1000/found");
    assert.equal(citations[2].evidence.source, "Crossref title match");
    assert.match(citations[3].evidence.note, /does not mean it is fabricated/);
    assert.equal(health.phantom_suspect, 0);
    assert.equal(health.mismatch, 1);
    // The reference too short to identify is not searched at all.
    assert.equal(calls.filter((u) => u.includes("query.bibliographic")).length, 2);

    // A DOI scraped from loose text is not trusted enough to accuse the reference of a mismatch.
    const loose = await ingest.verifyPaperCitations("p", [
      { rawText: "Smith J, Lee K. Valid error control for rare variant burden tests. Biometrika 2020.", doi: "10.1000/wrong", doiReliable: false },
    ]);
    assert.equal(loose.citations[0].status, "verified");
  });
});

describe("licences and who may read the full text", () => {
  const license = () => require("../src/lib/license.ts");

  test("licences from each source reduce to one id", () => {
    const L = license();
    assert.equal(L.normalizeLicense("http://creativecommons.org/licenses/by/4.0/"), "cc-by-4.0");
    assert.equal(L.normalizeLicense("https://creativecommons.org/licenses/by-nc-nd/4.0"), "cc-by-nc-nd-4.0");
    assert.equal(L.normalizeLicense("http://creativecommons.org/publicdomain/zero/1.0/"), "cc0-1.0");
    assert.equal(L.normalizeLicense("http://arxiv.org/licenses/nonexclusive-distrib/1.0/"), "arxiv-nonexclusive");
    assert.equal(L.normalizeLicense("cc_by_nc_nd"), "cc-by-nc-nd-4.0");
    assert.equal(L.normalizeLicense("cc_no"), "all-rights-reserved");
    assert.equal(L.normalizeLicense("cc-by-sa-4.0"), "cc-by-sa-4.0");
    for (const unknown of [null, "", "https://www.springer.com/tdm", "MIT"]) assert.equal(L.normalizeLicense(unknown), null);
  });

  test("only a licence that allows redistribution makes the text public", () => {
    const L = license();
    for (const open of ["cc-by-4.0", "cc-by-nc-nd-4.0", "cc0-1.0", "public-domain"]) assert.equal(L.fullTextIsPublic({ license: open }), true, open);
    for (const closed of ["arxiv-nonexclusive", "all-rights-reserved", null, undefined]) assert.equal(L.fullTextIsPublic({ license: closed }), false, String(closed));
    process.env.REFXIV_FULLTEXT_ACCESS = "open";
    try {
      assert.equal(L.fullTextIsPublic({ license: null }), true);
    } finally {
      delete process.env.REFXIV_FULLTEXT_ACCESS;
    }
    assert.match(L.licenseLabel("cc-by-nc-nd-4.0"), /^CC BY-NC-ND 4\.0$/);
  });

  test("the operator can record a licence; the manuscript says on what terms it is shown", async () => {
    const id = "arxiv:2612.00001";
    assert.equal((await db.setPaperLicense(id, "GPL")).error, "unknown_license");
    assert.match((await db.getManuscriptDocument(id)).body, /Licence: Licence not known\. Shown to signed-in reviewers/);
    const set = await db.setPaperLicense(id, "https://creativecommons.org/licenses/by/4.0/");
    assert.equal(set.paper.license, "cc-by-4.0");
    assert.match((await db.getManuscriptDocument(id)).body, /Licence: CC BY 4\.0\. Source: https:\/\/arxiv\.org\/abs\/2612\.00001/);
    assert.equal((await db.setPaperLicense(id, null)).paper.license, null);
  });
});

describe("storage, keys and the archive", () => {
  test("a write that fails half-way stores nothing", async () => {
    const base = await store.getPaperByIdOrCanonical("arxiv:2612.00001");
    const paper = { ...base, id: "paper-tx", canonicalId: "arxiv:2612.00777" };
    const tasks = ingest.decomposeTasksForPaper(paper);
    const cite = { id: "cit-dup", paperId: "paper-tx", refIndex: 1, rawText: "A ref", parsedTitle: null, parsedAuthors: null, parsedYear: null, parsedDoi: null, parsedArxiv: null, status: "unchecked", matchedWorkId: null, matchedUrl: null, evidence: {} };
    // The second citation breaks a NOT NULL rule, after the paper row and one citation were written.
    await assert.rejects(store.insertPaperWithDetails(paper, [cite, { ...cite, id: "cit-bad", rawText: null }], tasks));
    assert.equal(await store.getPaperByIdOrCanonical("arxiv:2612.00777"), null);
    assert.equal((await store.getTasksByPaper("paper-tx")).length, 0);
    // The connection is still usable afterwards.
    await store.insertPaperWithDetails(paper, [], tasks);
    assert.equal((await store.getTasksByPaper("paper-tx")).length, tasks.length);
  });

  test("computed views are reused until something is written", async () => {
    const a = await db.getBenchmarksData();
    const b = await db.getBenchmarksData();
    assert.equal(a, b);
    await store.ensureUser({ handle: "cache-buster" });
    const c = await db.getBenchmarksData();
    assert.notEqual(a, c);
    // Filtering a cached ranking never reorders or shrinks the cached copy.
    const all = await db.getAllPapersWithScorecards({ view: "all" });
    const none = await db.getAllPapersWithScorecards({ view: "all", query: "zzz-no-such-paper" });
    assert.equal(none.length, 0);
    assert.equal((await db.getAllPapersWithScorecards({ view: "all" })).length, all.length);
  });

  test("a database from a newer release is refused, not misread", () => {
    const { DatabaseSync } = require("node:sqlite");
    const sqliteMod = require("../src/lib/db/sqlite.ts");
    const file = path.join(tmpDir, "newer.db");
    const conn = new DatabaseSync(file);
    conn.exec(`PRAGMA user_version = ${sqliteMod.SCHEMA_VERSION + 1}`);
    conn.close();
    const script = `
      const fs = require("fs"); const ts = require("typescript");
      require.extensions[".ts"] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }, fileName: f }).outputText, f);
      require("./src/lib/db/sqlite.ts").sqliteStore.dataVersion().then(() => { console.log("OPENED"); }, (e) => { console.log("REFUSED " + e.message); });
    `;
    const out = require("node:child_process").execFileSync(process.execPath, ["-e", script], {
      cwd: path.resolve("."),
      env: { ...process.env, REFXIV_SQLITE_PATH: file, NODE_NO_WARNINGS: "1" },
      encoding: "utf8",
    });
    assert.match(out, /^REFUSED .*schema version/);
  });

  test("receipts signed with a retired key still verify, and say so", () => {
    const payload = { receiptId: "rcpt_x", contentSha256: "ab".repeat(32) };
    const current = cryptoMod.signReceiptPayload(payload);
    assert.deepEqual(cryptoMod.verifyReceiptAgainstServerKeys(payload, current), { valid: true, keyFingerprint: cryptoMod.getPublicKeyFingerprint(), keyStatus: "current" });

    const old = crypto.generateKeyPairSync("ed25519");
    const oldSig = crypto.sign(null, Buffer.from(cryptoMod.canonicalizeJson(payload), "utf8"), old.privateKey).toString("hex");
    assert.equal(cryptoMod.verifyReceiptAgainstServerKeys(payload, oldSig).valid, false);

    fs.mkdirSync(path.join(tmpDir, "retired-keys"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "retired-keys", "2026-01-01-old.pem"), old.publicKey.export({ type: "spki", format: "pem" }));
    fs.writeFileSync(path.join(tmpDir, "retired-keys", "junk.pem"), "not a key");
    cryptoMod.resetKeyCachesForTests();
    const checked = cryptoMod.verifyReceiptAgainstServerKeys(payload, oldSig);
    assert.equal(checked.valid, true);
    assert.equal(checked.keyStatus, "retired");
    assert.deepEqual(cryptoMod.getRetiredPublicKeys().map((k) => k.fingerprint), [checked.keyFingerprint]);
    // A signature from a key that was never ours stays invalid.
    const stranger = crypto.generateKeyPairSync("ed25519");
    const strangerSig = crypto.sign(null, Buffer.from(cryptoMod.canonicalizeJson(payload), "utf8"), stranger.privateKey).toString("hex");
    assert.equal(cryptoMod.verifyReceiptAgainstServerKeys(payload, strangerSig).valid, false);
  });

  test("the key rotation and backup scripts work on a real data directory", () => {
    const run = (script, args, env) =>
      require("node:child_process").execFileSync(process.execPath, [path.resolve("scripts", script), ...args], {
        env: { ...process.env, NODE_NO_WARNINGS: "1", ...env },
        encoding: "utf8",
      });
    // Rotation, in a directory of its own.
    const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "refxiv-rotate-"));
    try {
      const first = crypto.generateKeyPairSync("ed25519");
      fs.writeFileSync(path.join(keyDir, "ed25519.pem"), first.privateKey.export({ type: "pkcs8", format: "pem" }));
      const out = run("rotate-key.mjs", [], { REFXIV_DATA_DIR: keyDir, REFXIV_CERT_PRIVATE_KEY_PEM: "" });
      assert.match(out, /Retired key [0-9a-f]{16}/);
      const retired = fs.readdirSync(path.join(keyDir, "retired-keys"));
      assert.equal(retired.length, 1);
      const retiredPem = fs.readFileSync(path.join(keyDir, "retired-keys", retired[0]), "utf8");
      assert.equal(retiredPem, first.publicKey.export({ type: "spki", format: "pem" }));
      assert.equal(retiredPem.includes("PRIVATE"), false);
      const nowPub = crypto.createPublicKey(fs.readFileSync(path.join(keyDir, "ed25519.pem"), "utf8")).export({ type: "spki", format: "pem" });
      assert.notEqual(nowPub, retiredPem);
    } finally {
      fs.rmSync(keyDir, { recursive: true, force: true });
    }
    // Backup of the live test database while it is open.
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), "refxiv-backup-"));
    try {
      const out = run("backup.mjs", [dest], { REFXIV_DATA_DIR: tmpDir, REFXIV_SQLITE_PATH: "" });
      const dir = out.trim().split("  ")[0];
      assert.ok(fs.existsSync(path.join(dir, "refxiv.db")));
      assert.ok(fs.existsSync(path.join(dir, "blobs", "manuscript", "e2e.json")));
      assert.ok(fs.existsSync(path.join(dir, "ed25519.pem")));
      assert.match(out, /\d+ papers, \d+ reviews/);
    } finally {
      fs.rmSync(dest, { recursive: true, force: true });
    }
  });

  test("a batch is sealed locally and counts as mirrored only with a real commit", async () => {
    const sealed = await db.runArchiveBatchCommit();
    assert.ok(sealed.reviewCount > 0);
    assert.equal(sealed.commitSha, null);
    assert.equal(await db.runArchiveBatchCommit(), null);

    const { files, batch } = await db.getArchiveBatchFiles(sealed.batchSeq);
    assert.equal(files.length, sealed.reviewCount + 1);
    const manifest = JSON.parse(files.at(-1).content);
    assert.equal(manifest.rootMatchesLeaves, true);
    assert.equal(cryptoMod.computeMerkleRoot(manifest.reviews.map((r) => r.leaf)), batch.merkleRoot);
    const first = JSON.parse(files[0].content);
    assert.match(files[0].path, /^reviews\/\d{4}\/\d{2}\/[A-Za-z0-9._-]+\/rev_[a-z0-9]+\.json$/);
    assert.equal(cryptoMod.verifyReceiptSignature(first.receipt.payload, first.receipt.signatureEd25519), true);
    assert.equal(first.receipt.payload.contentSha256, manifest.reviews[0].leaf);

    assert.equal((await db.recordArchiveMirror({ batchSeq: sealed.batchSeq, commitSha: "abc123", repo: "o/r" })).error, "invalid_commit");
    assert.equal((await db.recordArchiveMirror({ batchSeq: sealed.batchSeq, commitSha: "a".repeat(40), repo: "not a repo" })).error, "invalid_repo");
    assert.equal((await db.recordArchiveMirror({ batchSeq: 9999, commitSha: "a".repeat(40), repo: "o/r" })).error, "batch_not_found");
    const done = await db.recordArchiveMirror({ batchSeq: sealed.batchSeq, commitSha: "a".repeat(40), repo: "statsleelab/refXiv" });
    assert.equal(done.batch.commitSha, "a".repeat(40));
    assert.equal(done.batch.mirrorRepo, "statsleelab/refXiv");
  });

  test("coverage says a task has a review; depth says how close it is to its target", async () => {
    const detail = await db.getPaperDetail("arxiv:2612.00001");
    const sc = detail.scorecard;
    const want = detail.tasks.reduce((n, t) => n + t.targetModelsCount, 0);
    assert.ok(sc.tasksCompleted >= 1);
    assert.ok(sc.reviewDepthPercent > 0 && sc.reviewDepthPercent < sc.coveragePercent);
    assert.equal(sc.reviewDepthPercent, Math.round((Math.round((sc.reviewDepthPercent / 100) * want) / want) * 1000) / 10);
    assert.ok(sc.tasksAtTarget <= sc.tasksCompleted);
  });

  test("a production server requires sign-in for writes unless told otherwise", () => {
    const prevEnv = process.env.NODE_ENV;
    try {
      delete process.env.REFXIV_REQUIRE_AUTH;
      process.env.NODE_ENV = "production";
      assert.equal(auth.isAuthRequired(), true);
      process.env.REFXIV_REQUIRE_AUTH = "false";
      assert.equal(auth.isAuthRequired(), false);
      process.env.NODE_ENV = "development";
      delete process.env.REFXIV_REQUIRE_AUTH;
      assert.equal(auth.isAuthRequired(), false);
      process.env.REFXIV_REQUIRE_AUTH = "true";
      assert.equal(auth.isAuthRequired(), true);
    } finally {
      delete process.env.REFXIV_REQUIRE_AUTH;
      if (prevEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevEnv;
    }
  });
});

describe("addresses and input hygiene", () => {
  test("a malformed percent-escape is 'not found', never an exception", async () => {
    const params = require("../src/lib/params.ts");
    assert.equal(params.safeDecode("100%"), null);
    assert.equal(params.safeDecode("arxiv%3A2410.12345"), "arxiv:2410.12345");
    assert.equal(params.decodePathSegments(["10.1101", "2024.01.01.573000"]), "10.1101/2024.01.01.573000");
    assert.equal(params.decodePathSegments(["ok", "%E0%A4%A"]), null);
    assert.equal(await store.getPaperByIdOrCanonical("100%"), null);
    assert.equal(await db.getPaperDetail("%"), null);
  });

  test("only arXiv-shaped ids are offered as arXiv papers", () => {
    const { ARXIV_ID_PATTERN } = require("../src/lib/params.ts");
    for (const ok of ["2410.12345", "1706.03762", "0704.0001", "hep-th/9901001", "math.AG/0211159"]) {
      assert.ok(ARXIV_ID_PATTERN.test(ok), ok);
    }
    for (const bad of ["hello", "2410.123456789", "../../etc/passwd", "2410.12345v2", "10.1101/2024.01.01.573000"]) {
      assert.equal(ARXIV_ID_PATTERN.test(bad), false, bad);
    }
  });

  test("a repository link must be an http(s) address", () => {
    const parse = (codeUrl) => schema.IngestPaperSchema.safeParse({ identifier: "2410.12345", codeUrl }).success;
    assert.equal(parse("https://github.com/org/repo"), true);
    assert.equal(parse(null), true);
    assert.equal(parse(undefined), true);
    assert.equal(parse(""), true);
    assert.equal(parse("javascript:alert(1)"), false);
    assert.equal(parse("github.com/org/repo"), false);
    assert.equal(parse("https://example.org/a b"), false);
  });
});
