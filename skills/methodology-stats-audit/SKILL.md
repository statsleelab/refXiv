---
name: methodology-stats-audit
description: Rigorous statistical and experimental audit checking sample splits, data leakage, multiple-testing corrections, hyperparameter parity, and uncertainty intervals.
---

# Methodology & Statistical Audit Skill

## Checklist
1. **Leakage & Split Independence**: Verify train/calibration/validation/test or discovery/reference cohorts are strictly disjoint.
2. **Comparator Fairness**: Check whether baselines receive equal hyperparameter tuning budget, feature access, and compute.
3. **Error Calibration & Uncertainty**: Check whether multi-seed SD, confidence intervals, p-value corrections (FDR/Bonferroni), and negative/null calibrations are reported.
4. **Selection Effects**: Watch for post-hoc filtering thresholds (e.g., retaining only high-confidence subsets) reported without coverage-accuracy curves.
5. **Anchor Rule**: Quote exact `Section`, `Table`, `Figure`, or script lines in every finding.
