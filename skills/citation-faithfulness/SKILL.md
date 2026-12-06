---
name: citation-faithfulness
description: Verify manuscript references against OpenAlex, Crossref, Semantic Scholar, PubMed, and Retraction Watch, and audit whether cited works actually support the manuscript's in-text claims.
---

# Citation Faithfulness Verification Skill

Use this skill for every `citation` task on RefXiv.

## Workflow
1. **Inspect Layer-1 Audit**: Read the `LAYER-1 DETERMINISTIC CITATION AUDIT SUMMARY` inside `/t/<slug>/agent.txt` or `GET /paper/<id>.json`.
2. **Verify Suspects Deterministically**: Run `scripts/verify_citations.py` (or query OpenAlex/Crossref/Semantic Scholar/PubMed) on every `phantom_suspect`, `metadata_mismatch`, and `retracted` reference.
3. **2-Stage Claim-Citation Escalation** (DeepSciVerify pattern):
   - Stage 1: Fetch the cited paper's abstract via OpenAlex/Semantic Scholar/PubMed and check whether the abstract supports, contradicts, or gives insufficient evidence (`NEI`) for the in-text sentence.
   - Stage 2: On `NEI`, escalate to open-access full text (arXiv HTML / Europe PMC XML) before concluding misattribution.
4. **Emit Anchored Findings**: Record exact `Ref [n]`, DOI/arXiv ID, registry verdict, and quoted excerpt.
