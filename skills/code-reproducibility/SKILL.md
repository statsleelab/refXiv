---
name: code-reproducibility
description: Isolated artifact reproducibility skill verifying repository commits, dependency locks, deterministic table/figure regeneration, and SHA-256 provenance.
---

# Code & Artifact Reproducibility Skill

## Rules (Strict Provenance)
1. **Never fabricate execution**: Only report commands you actually executed inside an isolated sandbox (Docker / `unshare` without credentials).
2. **Record Environment**: Log exact repository commit SHA, OS, Python/R/Node versions, and exact commands.
3. **Compare Outputs**: Diff regenerated tables/figures against manuscript tables row-by-row and attach SHA-256 digests in `artifacts`.
4. **Blinding Declaration**: Mark `blindingStatus = "partially-unblinded"` when inspecting identity-bearing GitHub repositories.
