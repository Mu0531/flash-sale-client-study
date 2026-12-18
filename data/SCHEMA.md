# Data schema

All files are UTF-8 CSV with a header row. An empty cell means "not available".
Times and durations are in milliseconds (ms).

The values were copied from the diagnostic logs of the original browser client by a
whitelist exporter: only the columns below were kept, everything else was dropped.
No request or response content, no account, shop or item identifiers, no network
addresses and no calendar dates or clock times are included.

## Pseudonymous codes

| Code | Meaning |
|---|---|
| `session` S01–S40 | One scheduled sale moment, numbered in time order. |
| `account` A0, A1, … | One client instance (one buyer account) within a session. Numbered per session, not linked across sessions. |
| `node_group` G1–G6 | Server-side network segment of the node that answered a probe (first two octets of its address), numbered by frequency. |
| `shop` K01, K02, … | A shop within a session. Numbered per session, not linked across sessions. |

Account and shop codes are local to their session: `A0` or `K01` in one session is unrelated
to `A0` or `K01` in another. Do not group, join or aggregate by these codes across sessions;
always use the pair (`session`, code).

An *account-session* is one account in one session.

## Terms

- **Probe**: a side-effect-free pre-check request sent before the sale to measure timing.
- **Stamp offset**: the server's receive timestamp minus the local send time of the same
  request. It combines one-way delay and the clock difference between the local machine
  and the server; the two parts are not separated. That is why values can be large or
  negative. The server receive timestamp is read from a response header, in the same
  spirit as the standard `Server-Timing` header.
- **Early batch**: up to 9 sequential probes, each sent 2.5 s after the previous response;
  the batch starts between 45 s and 18 s before the planned fire time. The original client
  discarded the first probe on the wire before logging (cold-start removal), so the logged
  early probes start at `seq` = 2.
- **Late batch**: up to 5 sequential probes, each sent 0.5 s after the previous response,
  starting about 6 s before the planned fire time and stopping at a hard cutoff before the
  shot. Nothing is discarded.
- **Rounding**: values marked "0.1 ms" were rounded by the client with JavaScript
  `Number(x.toFixed(1))`, i.e. half away from zero on the exact binary value.

## probes.csv — one row per logged probe

| Column | Definition |
|---|---|
| `session`, `account` | Codes, see above. |
| `batch` | `early` or `late`. |
| `seq` | Position of the probe on the wire within its batch (1-based). Early: 2–9. Late: 1–5. |
| `offset_ms` | Stamp offset of this probe, 0.1 ms. |
| `cost_ms` | Round-trip time of the probe measured by the client, 0.1 ms. |
| `node_group` | G code of the answering node; empty if not logged. |
| `has_cold` | 1 if the probe was the first request of its batch on the wire (a potential cold-start probe). Always 0 for early rows, because that probe was discarded before logging. 1 for `seq` = 1 of every late batch; the connection state of that request is unknown. |

## batches.csv — one row per batch, with the values the client logged

These recorded values are the reference ("golden") values for re-implementation tests.

| Column | Definition |
|---|---|
| `session`, `account`, `batch` | As above. |
| `n_samples` | Number of logged probes in the batch. |
| `rec_median_all_ms` | Early only: upper median of all logged offsets (element at index ⌊n/2⌋ after sorting). |
| `rec_estimate_ms` | Early: robust estimate, unrounded as logged. Late: the offset written back (0.1 ms) if the batch was applied, else empty. |
| `rec_sigma_hat_ms` | 1.4826 × median absolute deviation of the inliers about the estimate, 0.1 ms. Empty if not logged. |
| `rec_inliers`, `rec_outliers` | Counts kept / rejected by the outlier filter. Empty if not logged. |
| `rec_spread_ms` | Max − min of the logged offsets, 0.1 ms. Empty if not logged. |
| `rec_plan_offset_ms` | Early: the planned offset produced by the batch (estimate rounded to 0.1 ms), empty if rejected. Late: the plan in force before the batch (logged only when applied). |
| `rec_tail_used`, `rec_tail_estimate_ms`, `rec_tail_spread_ms`, `rec_full_hampel_estimate_ms` | Late only, logged by client version 9.9.1 and later: whether the last-N-probes estimator was used, its median, its spread, and the full-batch estimate kept for diagnostics. Empty otherwise. |
| `accepted` | Early: 1 if the batch produced a plan. Late: 1 if the result was written back. |
| `reason_class` | Why a batch was not accepted: `too_few_inliers`, `sigma_gate`, `rtt_deviation_gate`, `too_few_samples`, `no_estimate`, `tail_spread_gate`, `too_late`, `other`. |
| `late_in_time` | Late only: 1 if the batch finished early enough to be written back. This check is shared by every estimator variant in replay. |
| `late_in_time_source` | `logged`: the client evaluated the check (applied batches, or batches skipped as too late). `inferred`: the batch was skipped for another reason before the check ran; derived from the logged completion time and network cutoff (too late if completion before fire ≤ cutoff before fire − 350 ms). |
| `version` | Client version number (e.g. `9.8.8`) when known, else empty. |

## outcomes.csv — one row per account-session with a measured first shot

| Column | Definition |
|---|---|
| `session`, `account` | As above. |
| `fire_kind` | `direct` or `probe_triggered`, see below. |
| `planned_offset_ms` | Offset estimate used to schedule the shot (after late refinement if applied), 0.1 ms. |
| `actual_offset_ms` | Measured stamp offset of the shot, 0.1 ms. |
| `send_error_ms` | Actual minus planned local send time (`direct` only). |
| `target_stamp_ms` | Intended landing time of the shot on the server clock, relative to the nominal open (negative = before the open). |
| `early_estimate_ms` | Plan produced by the early batch; empty if the early batch was rejected. |
| `late_applied` | 1/0 whether the late batch was written back; empty if there was no late batch. |
| `version` | As above. |
| `clock_correction_ms` | `probe_triggered` only: the correction the client had applied to its local clock schedule at the shot, 0.1 ms. Empty for `direct`. See below. |

**`fire_kind`**

- `direct`: the account sent a pre-scheduled first order-submission request at the planned
  moment. `actual_offset_ms` is the client's logged stamp offset of that request.
- `probe_triggered`: the account had no pre-scheduled order; its first action at the
  planned moment was a pre-check probe, which, if positive, triggered order submissions.
  `actual_offset_ms` comes from that first pre-check request, **not** from an
  order-submission request. It is reconstructed from logged values on two time axes and
  is accurate to about ±0.5 ms: the landing time of that request is logged relative to the
  nominal open on the server clock (integer ms), its send time relative to the client's
  corrected local open time, which differs from the nominal open by `clock_correction_ms`.
  Hence `actual_offset_ms` = landing − send + `clock_correction_ms`, rounded to 0.1 ms.
  The landing and send times are those of the account's earliest pre-check in
  `attempts.csv` (`landing_rel_open_ms`, `send_rel_open_ms`), so the reconstruction can be
  repeated from the published files.

The two kinds of ground truth come from different request types, so results are reported
separately by `fire_kind`.

Analysis scripts derive *drift* = `actual_offset_ms` − `planned_offset_ms`.

## attempts.csv — requests around the open

Rows are order submissions and pre-checks whose landing time (or, if no landing time was
logged, send time) lies within −1 s to +60 s of the nominal open. Requests from one
later-stage retry mode are excluded by policy (7 requests).

| Column | Definition |
|---|---|
| `session`, `account` | As above. |
| `shop` | K code; empty for combined pre-checks that cover several shops. |
| `stage_class` | `first`: the account's first order submission to that shop in the session. `retry`: any later order submission. `precheck`: a pre-check request. |
| `landing_rel_open_ms` | Server receive timestamp relative to the nominal open (server clock, integer ms). Empty if not logged; older client versions did not log it for some request types. |
| `send_rel_open_ms` | Send time relative to the nominal open on the local clock (the client's corrected estimate of the open), 0.1 ms. For pre-checks from older client versions only the start time of the request batch is available and is used here. |
| `decision_cost_ms` | Time from send to response measured by the client, 0.1 ms. |
| `outcome` | Generic response class, see below. |

**Outcome classes**

| Class | Meaning |
|---|---|
| `success` | Order submissions: an order was created. Pre-checks: the request passed; this does not imply an order. |
| `fast_reject` | Load-shedding rejection that arrived less than 100 ms after the request started on the wire (the total cost is used when that timing was not logged). |
| `slow_reject` | Load-shedding rejection, 100 ms or later. |
| `sold_out` | Out of stock. |
| `not_open` | Sale not open yet. Not observed in this data. |
| `server_busy` | Backend timeout. |
| `param_stale` | Order parameters rejected because the price or gift had changed. |
| `network_error` | No HTTP response. |
| `other` | Anything else. |

Analyses of admission may use their own thresholds on `decision_cost_ms` (for example
150 ms and 1000 ms). Each analysis states its thresholds where it uses them.

## Not provided

- `ab_pairs.csv`: the surviving logs contain no paired-interface experiments, so this file
  is not provided.
- Per-request race tables: not present in the surviving log exports.
