# flash-sale-client-study

A measurement and scheduling study of a browser client under flash-sale contention.

Status: phase 1 (timing estimators, log replay, cross-validation) and phase 2 (a TypeScript
model of the client's request scheduler: defects B1–B4 and B6 reproduced with a fake clock,
then fixed) are complete; phase 2 is described in the Phase 2 section below.

## Disclaimer

- The code in this repository is a clean re-implementation of the core logic of a retired
  browser userscript. It has never been run in production.
- All measured numbers come from the original script's logs from real sales, exported
  through a whitelist and pseudonymized. They are not results of running the code in
  this repository.

## Main findings

Both can be reproduced from `data/` with the scripts in this repository. A *session* is one
scheduled sale; an *account-session* is one client instance (one buyer account) in one session.

1. **Cross-validation drops the configuration that had been fit in-sample, and re-measuring
   just before the shot was not observed to beat the early measurement.** The original
   client switched its late estimator to "median of the last 3 probes, skipped if their
   spread exceeds 15 ms"; the 15 ms gate had been fit on 12 account-sessions. In a
   pre-registered leave-one-session-out cross-validation (38 folds, 135 account-sessions),
   tuning on the training sessions chose all 5 late probes without a gate in 36 of 38 folds
   and never chose 3 probes. Neither tuned late estimator was observed to be better than
   the early batch alone: better / worse / tied 64 / 65 / 6 and 65 / 64 / 6
   account-sessions, sign test p = 1 for both.
2. **"A fast answer means a rejection" held in S35, not in general** (exploratory, not
   pre-registered). In S35, the heavily contended session described by the original
   record, 0 of 45 pre-checks answered in under 150 ms passed. In the other 31 sessions
   taken together, 417 of 447 passed.

## Problem

A client wants a request to reach the server at a chosen moment relative to the nominal
opening time of a sale. It cannot read the server clock, but each response carries the
server's receive timestamp (in the spirit of the standard `Server-Timing` response header).
Before the sale the client therefore sends side-effect-free probe requests and measures,
for each one,

    offset = server receive timestamp - local send time

which combines one-way delay and clock difference; the two are never separated. The shot
is then scheduled at

    local fire time = nominal open + target landing time - offset estimate - 0.5 ms

where 0.5 ms compensates the local cost of sending. Without a usable estimate the client
fell back to an RTT/2 model, then to a fixed lead time.

The estimate comes from two probe batches. The **early batch** (up to 9 probes, 2.5 s
apart, starting 45 to 18 s before the shot; the first probe on the wire is dropped as a
cold start) gives a robust estimate: a Hampel filter (offsets further than max(3σ, 4 ms)
from the median are dropped; σ = 1.4826 × MAD, the median absolute deviation), then the
median of the rest, accepted with at least 5 inliers and σ̂ ≤ 25 ms (σ̂: σ recomputed over
the kept offsets). The **late batch** (up to 5 probes, 0.5 s apart, from about 6 s before
the shot) may replace it. The client used two late estimators:

- FULL(5): Hampel median of the whole late batch, skipped if σ̂ > 5 ms (client 9.7.1 to 9.9.0);
- LASTN(3, 15): median of the last 3 probes, skipped if their spread exceeds 15 ms (9.9.1 and later).

The error of a plan is |drift|, where drift = actual offset of the shot - planned offset.
The questions, fixed in advance in [analysis/cv_plan.md](analysis/cv_plan.md): did the
switch to LASTN(3, 15) help on data it was not fit on? With every hyperparameter tuned on
training sessions only, which late estimator is better, and does either beat the early
batch alone?

## Data and pseudonymization

`data/` holds four CSV files, described column by column in [data/SCHEMA.md](data/SCHEMA.md):
`probes.csv` (every logged probe), `batches.csv` (the values the client logged per batch),
`outcomes.csv` (planned and actual offset of each first shot) and `attempts.csv` (requests
from -1 to +60 s around the open).

- A private whitelist exporter copied only these columns from the client's diagnostic logs
  and dropped everything else. Sessions are numbered S01–S40 in time order; accounts
  (A0, A1, …) and shops (K01, …) are numbered within each session; network segments are G1–G6.
- Not published: dates and clock times, account, shop and item identifiers, network
  addresses, request and response contents, error codes and messages.
- A private leak scanner (a deny-list built from the raw logs, plus patterns for addresses,
  dates, clock times, long numeric identifiers, URLs, email addresses and phone numbers)
  checked every commit and the full history. The exporter and the deny-list stay private.
- The surviving logs are incomplete: 6 of the 12 account-sessions of the original
  back-test survive, there are no paired-interface batches (hence no `ab_pairs.csv`), and
  the S35 pre-checks have no landing times.

## Methods

- **Estimators** ([src/estimators.py](src/estimators.py)): a faithful port with two rule
  sets. *Original*: as shipped, including defects E1 (when MAD = 0 the threshold is
  infinite, so nothing is rejected) and E2 (an even count takes the upper median).
  *Corrected*: the 4 ms floor also applies when MAD = 0, and the median is the standard
  one. The client's rounding, JavaScript `Number(x.toFixed(1))` (half away from zero on the
  exact binary value), is reproduced with decimal arithmetic; Python's `round` differs.
- **Golden tests** ([tests/test_golden.py](tests/test_golden.py)): re-computing every
  published batch from its probes with the original rules reproduces every value the
  client logged (estimates, σ̂, inlier counts, spreads, plans, accept/skip decisions) exactly.
- **Replay** ([src/replay.py](src/replay.py)): every method computes its plan from the
  published probes and keeps the early plan when its late checks fail. Drift is exact on
  the 0.1 ms grid.
- **Methods and grids** (ms):

  | Method | Plan | Grid (shipped value in bold) |
  |---|---|---|
  | EARLY | early plan only | – |
  | FULL(g) | Hampel median of the late batch; skipped if fewer than 3 inliers or σ̂ > g | g ∈ {2, 3, **5**, 8, 12, ∞} |
  | LASTN(N, s) | median of the last N late probes; skipped if their spread > s | N ∈ {1, 2, **3**, 4, 5}, s ∈ {5, 10, **15**, 20, 30, ∞} |
  | LASTN_CAP(N, s, c) | LASTN, also skipped if the correction exceeds c (E3, exploratory) | c ∈ {∞, 10, 15, 20} |

- **Sample**: the complete paired set, 135 account-sessions in 38 sessions with an accepted
  early batch, a late batch and a measured shot (132 `direct`; 3 `probe_triggered`, all in
  S38; results/ also reports them separately). One account-session is excluded because its
  early probes are missing. FIT = S37 and S38, the 6 surviving account-sessions of the 12
  the 15 ms gate was fit on (in-sample). HOLDOUT = the other 129 account-sessions in 36
  sessions.
- **Pre-registration**: [analysis/cv_plan.md](analysis/cv_plan.md) fixed the sample,
  methods, grids, selection rule, metrics and tests. It was committed before any drift was
  computed (see `git log`) and has not been changed since.
- **Analyses**: A, partial reproduction of the original record. B, replay of the two shipped
  configurations, with the original and with the corrected rules. C, leave-one-session-out
  cross-validation: in each of 38 folds every family takes the grid point with the lowest
  mean |drift| on the other 37 sessions (ties go to the first grid point) and is scored on
  the held-out session. The main run uses the original rules; the corrected rules are a
  sensitivity analysis.
- **Statistics**: per account-session, better / worse / tied on exact |drift| (a change of
  +0.1 ms counts as worse; results/ also reports a 0.5 ms tie band); exact two-sided sign
  tests over account-sessions and over sessions; 95% session-cluster bootstrap intervals
  for the difference of mean |drift| (10,000 resamples, fixed seed). p-values are
  descriptive and not adjusted for multiple comparisons.

## Results

Every number below is read from [results/](results/), which the scripts generate from
`data/`. Units: ms; n = account-sessions / sessions.

### 1. Cross-validation (original rules; out-of-fold; 135 / 38)

From [results/cv/summary.md](results/cv/summary.md). Tuning on the training sessions chose
FULL(8) in 37 of 38 folds (the shipped FULL(5) once) and LASTN(5, ∞) in 36 (LASTN(4, 10)
and LASTN(4, 15) once each); LASTN(3, 15) was never chosen. Every late batch in the sample
has 5 probes, so LASTN(5, ∞) is the plain median of the whole late batch without a gate. It
is the last grid point in the tie order, so these 36 choices were strict minima.

Mean |drift|: EARLY 5.29, FULL 5.13, LASTN 5.24.

| A vs B | better / worse / tied | sign p | sessions b / w / t | session p | mean diff A - B [95% CI] |
|---|---|---|---|---|---|
| LASTN vs EARLY | 64 / 65 / 6 | 1 | 21 / 17 / 0 | 0.63 | -0.05 [-0.54, 0.50] |
| FULL vs EARLY | 65 / 64 / 6 | 1 | 21 / 16 / 1 | 0.51 | -0.16 [-0.63, 0.36] |
| LASTN vs FULL | 7 / 7 / 121 | 1 | 6 / 6 / 26 | 1 | 0.11 [-0.03, 0.32] |

- No difference between either late estimator and the early batch was observed. This is
  not evidence that they are equal; see the intervals.
- Corrected rules (sensitivity): LASTN chose (4, ∞) in 24 folds and (5, ∞) in 14, again
  without a gate; FULL chose FULL(8) in 37. LASTN vs EARLY 62 / 69 / 4 (p = 0.60), FULL vs
  EARLY 65 / 63 / 7 (p = 0.93), LASTN vs FULL 36 / 54 / 45 (p = 0.073; sessions
  10 / 22 / 6, p = 0.050).
- Correction cap (E3; exploratory, every variant reported): with caps of 10 or 20 ms,
  |drift| matched LASTN's in all 135 account-sessions; the tuned cap and the 15 ms cap
  were worse in 1 and tied in 134.

### 2. Shipped configurations: in-sample vs. strict hold-out

Mean |drift| of each method and the paired comparison LASTN(3, 15) vs FULL(5), from
[results/original/](results/original/) and [results/fixed/](results/fixed/):

| Subset | n | EARLY | FULL(5) | LASTN(3, 15) | better / worse / tied (p) | sessions b / w / t (p) | mean diff [95% CI] |
|---|---|---|---|---|---|---|---|
| Original record¹ | 12 / 4 | – | 3.38 | 2.28 | 5 / 2 / 5 | – | – |
| FIT, in-sample | 6 / 2 | 3.75 | 3.20 | 3.03 | 1 / 1 / 4 (1) | 1 / 0 / 1 (1) | -0.17 [-0.33, 0.00] |
| HOLDOUT, out-of-sample | 129 / 36 | 5.36 | 5.22 | 5.45 | 27 / 57 / 45 (0.0014) | 10 / 25 / 1 (0.017) | 0.23 [-0.07, 0.49] |
| HOLDOUT, corrected rules | 129 / 36 | 5.47 | 5.24 | 5.46 | 34 / 62 / 33 (0.0056) | 13 / 23 / 0 (0.13) | 0.21 [-0.02, 0.44] |

¹ Original analysis record, only partially reproducible from the surviving logs: 6 of its
12 account-sessions survive, and they form FIT.

- On the 129 account-sessions the gate was not fit on, LASTN(3, 15) was worse than FULL(5)
  in 57 and better in 27. The mean difference (+0.23 ms) is not distinguishable from zero
  at this n.
- FIT reproduces the record's largest |drift| (9.7 for FULL(5) and 9.8 for LASTN(3, 15),
  both in S38 A1) and is compatible with its counts. The plan's agreement check against
  the three FULL(5) drifts the record lists for S38 fails: the replay differs by
  0.8 / 1.8 / 1.2 ms, more than the 0.5 ms allowed. A later diagnostic, not pre-registered
  ([results/original/r1_partial.md](results/original/r1_partial.md)), traces this to a
  different drift definition in the record: without the clock correction and with the
  0.5 ms send compensation counted as drift, two of the three values match exactly and the
  third to within 0.5 ms.

### 3. What a fast answer meant (exploratory, not pre-registered)

The original record, from one session with 149 pre-checks, read fast answers as
rejections: 0 of the 135 answered in under 150 ms passed. S35 is that session; 58 of its
pre-checks fall in the published window (-1 to +60 s around the open). From
[results/claims/summary.md](results/claims/summary.md):

| Decision cost | S35 pre-checks | passed | Other 31 sessions: pre-checks | passed |
|---|---|---|---|---|
| < 150 ms | 45 | 0 | 447 | 417 |
| 150–1000 ms | 6 | 0 | 186 | 172 |
| > 1000 ms | 7 | 1 | 10 | 9 |
| all | 58 | 1 | 643 | 598 |

Across the other sessions a fast answer was not a rejection in general; what it meant
depended on the session.

Median decision cost in S35 by send time after the open. Landing times were not logged for
these pre-checks, and the send time is the start of the pre-check batch. The record binned
by landing time, so its column is not directly comparable:

| Send time | n | Median decision cost | Record, by landing time¹ |
|---|---|---|---|
| 0–1 s | 6 | 1462.95 | 2802 |
| 1–3 s | 6 | 218.85 | 363 |
| 3–6 s | 8 | 63.20 | 65 |
| 6–15 s | 14 | 81.85 | 91 |
| 15–60 s | 24 | 74.30 | 75 |

¹ Original analysis record, not reproducible from the surviving logs.

### 4. Other claims of the original record

| ID | Claim (original record) | Status | In this repository |
|---|---|---|---|
| R2 | Sandwich pairing of two request types: -2.7 and +0.2 ms in two sessions | Not reproducible: no paired batches survive | [tests/test_sandwich.py](tests/test_sandwich.py), synthetic data: linear drift cancels exactly; quadratic drift c·t² leaves -c·gap² |
| R3 | The first probe of a batch is 48–62 ms slower (cold start) | Not reproducible: every surviving client version dropped that probe before logging | Background only, cannot test R3: first late probe minus the median of the other four, median +2.20 ms, more than 20 ms in 6 of 147 late batches |
| R4 | Send-to-wire time with a pre-opened vs. a freshly created request (n = 3 each) | Not reproducible: no surviving session used the fresh variant | – |
| R5 | Fast pre-checks were rejections; decision cost by landing time; submissions that landed earlier lost | Partly reproducible (section 3); the ordering part is not | Section 3 |

## Intuitions the data did not support

- *A gate fit on recent sessions carries over.* On the strict hold-out (129 / 36),
  LASTN(3, 15) was worse than FULL(5) in 57 and better in 27 account-sessions
  (p = 0.0014), and cross-validation never chose 3 probes (0 of 38 folds).
- *Re-measuring just before the shot improves the plan.* Not observed: out-of-fold over
  135 / 38, better / worse / tied 64 / 65 / 6 (LASTN) and 65 / 64 / 6 (FULL) against the
  early batch, p = 1. This does not show that they are equal.
- *A fast answer means a rejection.* It did in S35 (0 of 45 passed), not in the other 31
  sessions taken together (417 of 447 passed). Exploratory; pre-checks only.
- *A cap on the correction guards against bad late batches.* Caps of 10 to 20 ms changed
  |drift| in at most 1 of 135 account-sessions, and made it worse. Exploratory.

## Limitations

- **Replay assumption**: the actual offset of a shot is assumed not to depend on the
  millisecond-level change of fire time that a different plan would have caused. The data
  cannot test this.
- **Dependence**: account-sessions of one session share network conditions, and one session
  contributes 14 of the 135. The session-level test and the cluster bootstrap address this
  only partly.
- **Two kinds of truth**: `probe_triggered` truth comes from a pre-check, not an order
  submission, and is reconstructed to about ±0.5 ms; all 3 `probe_triggered`
  account-sessions come from one session (S38).
- **Grids** were chosen with knowledge of the original record, whose back-test includes the
  FIT sessions; their values are round numbers bracketing the shipped ones.
- **Incomplete logs**: the client kept a bounded diagnostic store; see the data section and
  section 4.
- **One setting**: one client on the author's own machines and networks; other networks,
  servers or sale formats may behave differently.
- **Admission tables** (section 3) are exploratory and descriptive; they cover pre-checks
  only, with the 150 and 1000 ms thresholds of the original record.

## Reproduce

Python 3.12. The analysis uses only the standard library; the tests need pytest (versions
pinned in `requirements.txt`).

```sh
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python -m pytest -q                # estimators, golden tests, replay, cross-validation, sandwich pairing

python analysis/replay_original.py # results/original/  Analyses A and B, original rules
python analysis/replay_fixed.py    # results/fixed/     Analysis B, corrected rules
python analysis/loso_cv.py         # results/cv/        Analysis C
python analysis/claims.py          # results/claims/    R2-R5 and the exploratory tables
git status --short results/        # no output: every file is regenerated byte for byte
```

The scripts are deterministic (the bootstrap uses a fixed seed) and finish in seconds.

The scheduler model (phase 2) is tested with Node.js 24 and npm. It has no runtime
dependencies; its development dependencies (TypeScript, Vitest, Node types) are pinned in
`scheduler/package-lock.json`.

```sh
cd scheduler
npm ci
npm test                           # type check (tsc --noEmit), then every test (vitest run)
```

The tests drive a fake clock and a scripted transport, so every run gives the same result.

## Defect evidence table

The defects below were identified by static review of the original client. Each is graded
by the evidence available: static review, test reproduction, and log measurement.

| ID | Defect in the original client | Static review | Test | Logs¹ |
|---|---|---|---|---|
| B1 | At-most-once submission per shop can break: an in-flight flag is released before the result is recorded, so a second retry path can submit to the same shop again | confirmed | reproduced and fixed in the scheduler model (`b1-at-most-once.test.ts`) | No confirmed case. 8 cases of two orders by one account at one shop in one session; no logged field tells a duplicate from a split order; not checked against order records |
| B2 | Two locks are taken in opposite orders on two paths (ABBA); only a watchdog timeout would break the deadlock | confirmed | reproduced and fixed (`b2-lock-order.test.ts`) | Not observed: no forced release in 117 account-sessions that log it |
| B3 | The probe gate has no owner: any successful request releases it, and so can a non-network error of a request that does not hold it | confirmed | reproduced and fixed (`b3-gate-owner.test.ts`) | Not observable in the logs |
| B4 | A combined pre-check that gets a success status with an unparseable body keeps its lock until the watchdog fires | confirmed | reproduced and fixed (`b4-unparseable-body.test.ts`) | Not observed: 0 of 1007 combined pre-check batches |
| B5 | The browser's Resource Timing buffer (250 entries by default) is never cleared; once it is full, new requests get no timing entry | confirmed | not tested (needs a real browser); known limitation, see phase 2 | Not observed: timing present for all 445 logged requests |
| B6 | Potential: a refresh that holds the gate can sleep and then wait for that same gate until the watchdog fires. In the extracted model with the default constants it can be triggered when a refresh starts within 200 ms after a partial fill is booked (the original main loop's sleep that pads each round to a minimum duration is not modeled and may prevent this); once B4 is fixed, the 300 ms refresh-spacing path exposes it too (see phase 2). Whether the original client could reach it in a real sale is not established | confirmed (potential) | reproduced with a longer refresh spacing and, in the model, with the default constants; fixed (`b6-reentrant-gate.test.ts`) | Not applicable |
| E1 | Hampel filter: when MAD = 0 the threshold is infinite and nothing is rejected | confirmed | reproduced (C1), fixed (C2) | MAD = 0 in 0 of 146 early and 0 of 147 late batches |
| E2 | An even number of samples takes the upper median | confirmed | reproduced (C1), fixed (C2) | – |
| E3 | Last-N mode has no cap on the size of the correction | confirmed | reproduced (C1); cap evaluated as a variant | No improvement observed (section 1, exploratory) |
| E4 | Cold-start removal drops the first sample by position; if the first request failed, a warmed sample is dropped | confirmed | reproduced (C1); not fixed | 0 of 146 early batches affected |

¹ B1, B2, B4, B5, E1 and E4 were counted on the complete, unpublished logs; no script in
this repository reproduces these counts (B1–B5 need events that are not in `data/`). E3
comes from [results/cv/](results/cv/). C1 and C2 are the commits with these prefixes. The Test
column of B1–B4 and B6 refers to the scheduler model in `scheduler/test/` (phase 2); a
reproduction there shows that the code path exists and leaves the Logs column unchanged.

## Phase 2: scheduler model

`scheduler/` is a TypeScript model of the client's request scheduler, extracted to reproduce
and fix the scheduling defects of the evidence table (B1–B4 and B6). It has no runtime
dependencies; the clock, the network transport and the random source are injected, and the
tests drive them with a fake clock and a scripted transport.

**What is modeled.** The circuit breaker with its probe gate and the gate's watchdog; the
priority mutex of the single check slot; the shared refresh with one batched check; the
re-check of a target right before it is submitted; and two submission paths for a target, the
batch path and a second retry path. Not extracted, because no defect runs through them: the
order submission queue and its pacing, the main loop and its round timing, the in-memory log
buffer for the critical window, and the reading of resource timings (B5). The defaults are the
original constants: gate lease 7000 ms, soft cooldown 800–1200 ms after a network failure, 2
consecutive network failures to open the breaker, check spacing 350 ms and timeout 5000 ms,
submit timeout 8000 ms, refresh spacing 300 ms, settle wait 200 ms after a partial fill.

**Method.** As in phase 1: first a faithful port with its defects, then the fixes. The port
keeps the original's awaits, timers and callbacks at the same points; its fidelity rests on
this structural comparison with the original code, not on replaying logged traces.
Characterization tests run the original behavior and pin each defect to the millisecond (for
example, B2's two paths wait for each other until the watchdog forces the gate open 7000 ms
later). Each fix sits behind its own switch (`fixes: ['B1', …]`) and came in its own commit,
which turned its own specification tests from failing to passing and left the result of every
other test unchanged. An ablation test runs every specification with fixes taken away: leaving
out one fix fails its own specifications and no others, and each fix alone passes its own. The
one exception, both ways, is the default-constants B6 scenario, which needs B4 fixed (see
below).

**The fixes.**

- B1: on the batch path, a success is booked before the target's in-flight flag is cleared.
- B2: every check passes the gate before it takes the slot mutex, the order the refresh
  already used.
- B3: the gate has an owner. Admission hands out a ticket; only the holder's ticket, the
  watchdog or opening the breaker release the gate, while a success reported by anyone else
  still clears the failure count. Ownership exposes a case the original got away with: a
  refresh that gets the gate and then finds another refresh in flight returns that one's
  result. It now releases its own gate first; the original waited for someone else's success
  to free it.
- B4: the shared refresh's check reports a non-network failure (such as a 2xx with an
  unparseable body) to the breaker like every other caller does, so a holder releases the
  gate.
- B6: a refresh that already holds the gate keeps it instead of asking for it again. B3's
  ownership relies on this: without it, a refresh that asks again after the failure count was
  cleared goes on as healthy and leaves its hold to the watchdog.

**How B6 can be reached.** Static review had judged B6 unreachable with the original
constants. In the extracted model with the default constants it can be triggered: during
recovery from a network failure, a refresh that starts within 200 ms after a partial fill is
booked (in the original, booking waits for the end of the batch, see B1) holds the gate
through the settle wait and then waits for itself. The model does not include the original
main loop's sleep that pads each round to a minimum duration, which may prevent this. Once B4
is fixed, a second route opens: after a gate-holding refresh got an unparseable body and
released the gate, a refresh that starts within the 300 ms refresh spacing (counted from the
earlier refresh's start) takes the gate, sleeps out the spacing and waits for itself. Without
the B4 fix the earlier refresh keeps the gate, so this route needs B4 fixed; that is the
dependency in the ablation. Whether the original client could reach B6 in a real sale is not
established.

**B5** stays a known limitation and is not tested here (it needs a real browser). Static
evidence: the client reads timing entries by name only, never clears the buffer, and does not
listen for the buffer-full event. The standard remedies are to call
`performance.clearResourceTimings()` after reading, to raise the limit with
`performance.setResourceTimingBufferSize()`, to handle the `resourcetimingbufferfull` event,
or to collect entries with a `PerformanceObserver`.

**Limits of the fake clock.** Each timer callback runs as one task and all microtasks run
before the next one, as in the browser's event loop. The clock does not model minimum timer
delays or nesting clamps, background-tab throttling, or fractional delays; the tests use whole
milliseconds. A reproduction in the model shows that a code path exists, not how often it
occurred.

## License

MIT License; see [LICENSE](LICENSE).
