# Partial reproduction of the original record (original rules)

See analysis/cv_plan.md, Analysis A. The original record covers 12 account-sessions
in 4 sessions; 6 of them are in the surviving logs (sessions S37 and S38). Values in ms.
These 6 account-sessions are in-sample: the 15 ms spread gate was fit on the 12.

| session | account | fire_kind | actual | early plan | FULL(5) plan | applied | FULL(5) drift | LASTN(3, 15) plan | applied | LASTN(3, 15) drift | \|drift\| change |
|---|---|---|---|---|---|---|---|---|---|---|---|
| S37 | A0 | direct | -146.0 | -152.1 | -152.7 | 1 | 6.7 | -152.7 | 1 | 6.7 | tied |
| S37 | A2 | direct | 854.9 | 855.9 | 855.9 | 0 | -1.0 | 855.9 | 0 | -1.0 | tied |
| S37 | A3 | direct | 852.2 | 856.0 | 852.2 | 1 | 0.0 | 852.2 | 1 | 0.0 | tied |
| S38 | A0 | probe_triggered | 39.4 | 40.9 | 38.8 | 1 | 0.6 | 38.8 | 1 | 0.6 | tied |
| S38 | A1 | probe_triggered | 48.1 | 38.7 | 38.4 | 1 | 9.7 | 38.3 | 1 | 9.8 | worse (+0.1) |
| S38 | A2 | probe_triggered | 39.5 | 38.8 | 40.7 | 1 | -1.2 | 39.4 | 1 | 0.1 | better (-1.1) |

## Paired comparison LASTN(3, 15) vs FULL(5) on these 6

- better / worse / tied: 1 / 1 / 4 (band 0.5 ms: 1 / 0 / 5); sign test p = 1
- mean |drift|: FULL(5) 3.20 -> LASTN(3, 15) 3.03
- max |drift|: FULL(5) 9.7 -> LASTN(3, 15) 9.8

## Check 1: FULL(5) drifts of S38 against the record

| account | record | replay | difference | within +-0.5 ms |
|---|---|---|---|---|
| A0 | -0.2 | 0.6 | 0.8 | NO |
| A1 | 7.9 | 9.7 | 1.8 | NO |
| A2 | -2.4 | -1.2 | 1.2 | NO |

Result: DOES NOT AGREE.

## Check 2: compatibility with the 12-account aggregates of the record

| item | record (12) | these 6 | compatible |
|---|---|---|---|
| better / worse / tied | 5 / 2 / 5 | 1 / 1 / 4 | yes |
| each worse case | +0.1 | +0.1 | yes |
| max \|drift\| FULL(5) | 9.7 | 9.7 | yes (attained here) |
| max \|drift\| LASTN(3, 15) | 9.8 | 9.8 | yes (attained here) |
| sum \|drift\| FULL(5) | 40.5 to 40.6 (from mean 3.38) | 19.2; the other 6 would sum to 21.3 to 21.4 | yes |
| sum \|drift\| LASTN(3, 15) | 27.3 to 27.4 (from mean 2.28) | 18.2; the other 6 would sum to 9.1 to 9.2 | yes |

The 12-account means and counts themselves cannot be recomputed: original analysis
record, only partially reproducible from the surviving logs (6 of 12). Values of the
record that belong to sessions missing from the surviving logs (a -8 ms drift of one
account; send errors of 0.40 to 0.70 ms) are not reproducible.

## Diagnostic for Check 1 (not pre-registered)

Added after Check 1 failed, by decision of the author; it does not change the result of
Check 1. Three definitions of the FULL(5) drift of S38, computed from data/
(`actual_offset_ms`, `clock_correction_ms`, FULL(5) plan). Values in ms.

| account | record | (1) actual - plan, pre-registered | (2) (1) without the clock correction | (3) (2) - 0.5 |
|---|---|---|---|---|
| A0 | -0.2 | 0.6 | 0.3 | -0.2 |
| A1 | 7.9 | 9.7 | 7.9 | 7.4 |
| A2 | -2.4 | -1.2 | -1.9 | -2.4 |

Residuals, definition minus record (A0 / A1 / A2): (1) +0.8 / +1.8 / +1.2; (2) +0.5 / 0.0 / +0.5; (3) 0.0 / -0.5 / 0.0.

- The record's values equal definition (3) for A0 and A2: a decomposition of the landing
  time that leaves out the clock correction and counts the 0.5 ms send compensation as drift.
- For A1, (3) is 0.5 ms below the record. In the record itself, the components it lists for
  A1 add up to 0.5 ms more than the landing time it states (original record; not
  reproducible from data/).
- Definition (1) is the client's own offset definition (server receive timestamp minus local
  send time); the clock correction is needed because the two times are logged on different
  axes (data/SCHEMA.md). Under (1), S38 A1 has FULL(5) and LASTN(3, 15) drifts of 9.7 and 9.8 ms,
  the maximum pair reported by the record's back-test; under (2) the pair would be 7.9 and 8.0 ms.
- Check 1 therefore stays "does not agree" under the pre-registered definition; the
  disagreement is explained by a different drift definition in that part of the record.
