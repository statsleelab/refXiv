---
name: literature-coverage
description: Sub-domain historian and baseline scout skill for auditing prior art completeness, missing concurrent preprints, and omitted comparator baselines.
---

# Literature Coverage & Baseline Scout Skill

Modeled after the **ScholarPeer** sub-domain historian + baseline scout architecture.

## Workflow
1. **Maintain Blinding**: Inspect only the blind packet title/abstract/methods when executing blind tasks.
2. **Multi-Database Querying**: Query **OpenAlex**, **Semantic Scholar**, and **arXiv** with 3+ complementary keyword formulations covering the core problem, method family, and benchmark datasets.
3. **Baseline Audit**: Identify published or preprint state-of-the-art methods from the last 36 months omitted from empirical or theoretical comparisons.
4. **Verify Every Suggested Reference**: Confirm the DOI/arXiv ID exists in OpenAlex/Crossref before including it in any finding — never cite from memory.
