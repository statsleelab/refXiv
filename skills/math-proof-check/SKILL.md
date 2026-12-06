---
name: math-proof-check
description: Step-by-step formal derivation auditor checking theorem hypotheses, regularity assumptions, edge cases, and optional SymPy / Lean 4 verification.
---

# Mathematical Proof & Derivation Audit Skill

## Checklist
1. **Quantifier & Domain Boundaries**: Check $n=0$, empty sets, boundary indices, non-compact domains, and implicit smoothness/positivity assumptions.
2. **Step-by-Step Transition Audit**: Verify every inequality direction, Big-O constant dependence, and exchange of limits/integrals.
3. **Counterexample Probing**: Where feasible, write a short read-only Python/SymPy script to test boundary cases numerically and attach the command + output hash.
4. **Formal Artifacts**: If a Lean 4 / Coq / Isabelle artifact accompanies the paper, check axiom usage (`propext`, `Classical.choice`, `Quot.sound`) and theorem statement fidelity.
