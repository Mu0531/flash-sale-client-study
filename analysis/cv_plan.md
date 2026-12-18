# Evaluation plan (pre-registered, version 1)

This plan fixes the sample, the methods, the hyperparameter grids, the selection rule, the
metrics and the tests for every replay and cross-validation result in this repository.

It was written and committed **before** any replay or cross-validation result was computed
with this repository's code. The only computations on the data before this commit were
sample counts and the golden tests, which compare re-computed estimator values with the
values the client logged; no drift (actual minus planned offset) was computed by them.
The original analysis by the author of the client (the "original record", 12 account-sessions,
see Analysis A) had seen drifts for its sessions; that is why those sessions are treated as
in-sample below.

After results exist this file is not edited. A necessary change goes into a new file
(`cv_plan_v2.md`) that states what changed and why, and the README says so.

## 1. Questions

1. **Shipped configuration.** The client replaced its full-batch late estimator (Hampel
   median of the late batch, skipped if sigma_hat > 5 ms) with the median of the last 3
   probes (skipped if their spread > 15 ms). The 15 ms gate was fit on 12 account-sessions.
   Does the replacement reduce the error of the plan on account-sessions it was not fit on?
2. **Tuned methods.** When every hyperparameter is chosen on training sessions only
   (leave-one-session-out), does a last-N estimator beat a full-batch estimator, and does
   either beat using the early batch alone?
3. **Correction cap (E3, exploratory).** Does a cap on the size of the late correction help?

## 2. Data and sample

### 2.1 Unit, truth, plan, drift

- Unit: the account-session (one account in one session). Inputs come from
  `data/probes.csv`, `data/batches.csv` and `data/outcomes.csv`.
- Truth: `actual_offset_ms` of the first shot. For `fire_kind` = `probe_triggered` it comes
  from the first pre-check request, not from an order submission, and is accurate to about
  +-0.5 ms (see `data/SCHEMA.md`).
- Plan of a method: the offset the method would have scheduled the shot with, rounded to
  0.1 ms the way the client did (`r1`, JavaScript `Number(x.toFixed(1))`).
- Drift of a method: `actual_offset_ms - plan`. Both terms lie on the 0.1 ms grid; drift is
  computed exactly in integer tenths of a ms. The error is |drift|.
- Replay assumption: the actual offset of the shot does not depend on the millisecond-level
  change of the fire time that a different plan would cause. This is not testable with the
  data and is listed as a limitation.

### 2.2 Complete paired set and exclusion rule

An account-session is in the sample if and only if all three hold:

1. its early batch is in the published data and produced a plan (accepted);
2. its late batch is in the published data with at least one probe;
3. its first shot has a measured `actual_offset_ms`.

This gives **135 account-sessions in 38 sessions** (132 `direct`, 3 `probe_triggered`).

Excluded by this rule although it has a late batch and a measured shot: **one
account-session (S39 A1)**. Its early batch is missing from the surviving log export (the
client did have an early plan, because the late batch only runs after an accepted early
batch, but its probes are not available). Reason for the exclusion: every method falls back
to the early plan whenever its late checks fail, so the early plan must be re-computable for
every method from published probes (the corrected median rule, for example, changes the
early estimate). Excluding it keeps all methods on exactly the same account-sessions with
exactly the same inputs.

Outside the replay by definition: account-sessions with batches but no measured shot, and
account-sessions with a shot but no late batch.

### 2.3 Subsets and strata

| Name | Definition | Size |
|---|---|---|
| ALL | complete paired set | 135 account-sessions, 38 sessions |
| FIT | sessions S37 and S38: the 6 surviving account-sessions of the 12 on which the 15 ms gate was fit (in-sample) | 6 / 2 |
| HOLDOUT | ALL without S37 and S38 (strict hold-out for the shipped configuration) | 129 / 36 |
| DIRECT, PROBE | ALL split by `fire_kind` | 132 / 3 |

All `probe_triggered` account-sessions are in S38. Every table is reported for ALL, and for
DIRECT and PROBE separately; the shipped-configuration tables are also reported for FIT and
HOLDOUT. Conclusions about question 1 are drawn from HOLDOUT.

## 3. Methods

### 3.1 Shared parts

- Early plan: the client's early-batch estimate (Hampel filter + median over the published
  early probes; accepted with at least 5 inliers and sigma_hat <= 25 ms), rounded with `r1`.
  It is not tuned.
- Late checks common to every method that uses the late batch: at least 3 probes, an
  estimate exists, and the batch finished in time (`late_in_time`, logged or inferred, see
  `data/SCHEMA.md`). If any check of a method fails, its plan is the early plan.
- Rule sets: `original` (the client's rules, including E1 and E2) and `corrected` (E1: the
  4 ms rejection radius also applies when MAD = 0; E2: standard median, mean of the two
  middle values for an even count). A rule set applies to the early plan and to the late
  estimator alike. Under the corrected rules the early plan is re-computed; if that rejects
  an early batch of the sample, the account-session stays in the sample and every method
  uses its original-rule early plan as fallback; the number of such cases is reported.

### 3.2 Methods

| Method | Plan | Hyperparameters (grid; shipped value in bold) |
|---|---|---|
| EARLY | early plan only, late batch ignored | none |
| FULL(g) | Hampel median of the whole late batch; skipped if fewer than 3 inliers or sigma_hat > g | g in {2, 3, **5**, 8, 12, inf} ms |
| LASTN(N, s) | median of the last N late probes; skipped if their spread (max - min) > s | N in {1, 2, **3**, 4, 5}; s in {5, 10, **15**, 20, 30, inf} ms |
| LASTN_CAP(N, s, c) | LASTN, additionally skipped if the correction exceeds c: \|r1(estimate) - early plan\| > c | N, s as LASTN; c in {inf, 10, 15, 20} ms |

Shipped configurations: FULL(5) (client 9.7.1 to 9.9.0) and LASTN(3, 15) (client 9.9.1
and later). LASTN_CAP with c = inf is LASTN. "Skipped" means the method keeps the early plan.
If a late batch had fewer than N probes, LASTN would behave as the client did and use the
full-batch estimate with the 5 ms sigma gate; this cannot occur in the sample, where every
late batch has 5 probes.

## 4. Metrics and tests

### 4.1 Per method and subset

n (account-sessions, sessions), mean |drift| (the main metric), median |drift|, maximum
|drift|, mean signed drift, and the number of account-sessions in which the late estimate
was applied. Means are computed exactly and rounded half away from zero to 2 decimals;
other values are reported with 1 decimal.

### 4.2 Paired comparison of methods A and B (same account-sessions)

- Per account-session: d = |drift_A| - |drift_B| (exact, 0.1 ms grid). A is **better** if
  d < 0, **worse** if d > 0, **tied** if d = 0. This is the convention of the original record
  (a change of +0.1 ms counted as worse).
- Secondary tie band: |d| <= 0.5 ms counts as tied (the reconstruction accuracy of
  `probe_triggered` truth). Reported next to the exact counts.
- Exact two-sided sign test on better vs worse, ties excluded:
  p = min(1, 2 P(X <= min(better, worse))), X ~ Binomial(better + worse, 0.5).
- Session-level sign test: the account-sessions of one session share network conditions and
  are not independent. Per session take the mean of d; count sessions with a negative and a
  positive mean (zero excluded); exact two-sided sign test on those counts.
- Difference of mean |drift| (A - B) with a 95 % percentile interval from a session-cluster
  bootstrap (sessions resampled with replacement, 10 000 resamples, seed 271828). Descriptive.
- p-values are not adjusted for multiple comparisons and are descriptive. "No difference
  observed" is never reported as equivalence.

## 5. Analyses

### A. Partial reproduction of the original record (original rules)

The original record reports, for 12 account-sessions in 4 sessions: mean |drift|
3.38 -> 2.28 ms (FULL(5) -> LASTN(3, 15)), 5 better / 2 worse (each +0.1 ms) / 5 tied,
maximum |drift| 9.7 -> 9.8 ms. Only 6 of the 12 are in the surviving logs (S37, S38).

- Compute FULL(5) and LASTN(3, 15) drift for the 6 account-sessions of FIT and the paired
  comparison of 4.2.
- Check against the record: the FULL(5) drifts of S38 A0, A1, A2 are recorded as -0.2, +7.9,
  -2.4 ms. Agreement criterion: each within +-0.5 ms (truth reconstruction accuracy); exact
  differences are reported. Order: by account code; if only the unordered values agree this
  is reported as such.
- Consistency with the 12-account aggregates: report the 6-account counts and maxima and
  whether they are compatible with the record (counts within 5 / 2 / 5, every worse case
  +0.1 ms, maxima not above 9.7 / 9.8 ms and whether they are attained).
- The 12-account means and counts themselves cannot be recomputed; they are labelled
  "original analysis record, only partially reproducible from the surviving logs (6 of 12)".
  Other values of the record that belong to sessions missing from the surviving logs are
  labelled "not reproducible".
- If a check fails, no definition is changed to make it fit: the tried definitions and the
  residuals are recorded and the author decides.

### B. Shipped-configuration replay

Methods EARLY, FULL(5), LASTN(3, 15); subsets ALL, DIRECT, PROBE, FIT, HOLDOUT; paired
comparisons LASTN(3, 15) vs FULL(5) (question 1), FULL(5) vs EARLY, LASTN(3, 15) vs EARLY.
Run once with the original rules (`results/original/`) and once with the corrected rules
(`results/fixed/`), reported separately.

### C. Leave-one-session-out cross-validation (`results/cv/`)

- Folds: one per session of ALL (38). Training set: all account-sessions of the other 37
  sessions. Test set: the account-sessions of the held-out session.
- Selection: within each family (FULL, LASTN, LASTN_CAP, and LASTN_CAP with c fixed at each
  of 10, 15, 20 ms) choose the grid point with the smallest mean |drift| over the training
  account-sessions (all fire kinds pooled). Ties (equal sums in tenths of a ms) go to the
  first grid point in lexicographic order of (N, s, c), or of g for FULL, where N, s and g
  run in ascending order with inf last and c runs inf, 10, 15, 20.
- Predictions: each family's selected configuration is applied to the held-out session.
  The out-of-fold predictions of all folds are pooled into one prediction per
  account-session and method; EARLY needs no selection.
- Comparisons (paired, 4.2): LASTN vs FULL (question 2, main); LASTN vs EARLY; FULL vs
  EARLY; LASTN_CAP vs LASTN and each fixed-c variant vs LASTN (question 3, exploratory: all
  variants are reported, not only the best).
- Rule sets: the main run uses the original rules, so that it is comparable with Analyses
  A and B; the same procedure with the corrected rules is reported as a sensitivity analysis.
- Reported per fold: the selected hyperparameters of every family and the training mean
  |drift|; per account-session: session, account, `fire_kind`, plan and drift of every
  method. Also how often each configuration was selected.
- The shipped configurations are not part of the cross-validation; their results come from
  Analysis B (FIT labelled in-sample, HOLDOUT out-of-sample).

## 6. Reporting rules

- Every number states its n (account-sessions and sessions), its subset and whether it is
  in-sample or out-of-sample.
- Every number in the README is generated by a script in `analysis/` from `data/` and is
  read from `results/`.
- All scripts are deterministic (the bootstrap uses the seed above) and can be re-run.

## 7. Known limitations (stated in advance)

- Replay assumption (2.1).
- Account-sessions within a session are not independent; one session contributes 14 of the
  135 account-sessions. The session-level test and the cluster bootstrap address this only
  partly.
- The two kinds of truth come from different request types; PROBE has 3 account-sessions,
  all in one session.
- The grids were written by people who had seen the original record (FIT sessions); the
  values are round numbers chosen to bracket the shipped values.
