"""Offset estimators of the original browser client, re-implemented in Python.

An *offset* is the server receive timestamp of a request minus its local send time, in ms.
It combines one-way delay and the clock difference between the two machines; the parts are
not separated. A *plan* is the offset value used to schedule the shot:

    fire time (local clock) = nominal open + target landing time - plan - 0.5 ms

where 0.5 ms compensates the local cost between the timer callback and the send call.

Two rule sets are available:

* `ORIGINAL` reproduces the original client's rules value for value, including four known
  quirks (see the evidence table in the README):

  - E1: when the median absolute deviation (MAD) of a batch is 0, the outlier threshold is
    infinite, so nothing is rejected (the 4 ms minimum radius is skipped).
  - E2: the median of an even number of values is the upper one (index n // 2).
  - E3: the last-N-probes mode has no cap on the size of the correction.
  - E4: cold-start removal drops the first *successful* probe by position. If the first
    probe on the wire failed, a probe on an already warm connection is dropped instead.

* `FIXED` (named "corrected") changes E1 (the 4 ms radius also applies when MAD = 0) and E2
  (standard median: mean of the two middle values for an even count), everywhere a median
  or the rejection threshold is used. E3 is available separately as an optional cap
  (`LateConfig.max_correction_ms`); E4 is documented, not changed.

Rounding: the client rounded with JavaScript ``Number(x.toFixed(1))``. `r1` reproduces that
(see `js_to_fixed`); Python's ``round`` rounds half to even and gives different results.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, localcontext
from typing import Callable, Optional, Sequence

__all__ = [
    "js_to_fixed", "r1", "upper_median", "standard_median",
    "Rules", "ORIGINAL", "FIXED",
    "HAMPEL_K", "HAMPEL_MIN_ABS_MS", "MAD_TO_SIGMA",
    "StampEstimate", "stamp_estimate",
    "drop_cold_start",
    "EarlyConfig", "EarlyResult", "early_plan",
    "LateConfig", "LateResult", "FULL_BATCH", "LAST_THREE", "late_refine", "final_plan",
]


# --------------------------------------------------------------------------------------
# JavaScript rounding

def js_to_fixed(x: float, digits: int = 1) -> str:
    """Return the string that JavaScript's ``x.toFixed(digits)`` produces.

    ECMAScript rounds the *exact binary value* of ``x`` to ``digits`` decimals; when that
    value lies exactly halfway between two candidates it takes the one with the larger
    magnitude (the sign is handled separately), i.e. half away from zero. Examples:
    ``(0.25).toFixed(1) == "0.3"`` (0.25 is exact, a true tie) but
    ``(0.35).toFixed(1) == "0.3"`` (0.35 is stored as 0.34999...), and
    ``(-0.04).toFixed(1) == "-0.0"``.

    Only finite values with ``abs(x) < 1e21`` are supported; JavaScript switches to
    exponential notation above that.
    """
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        raise TypeError(f"expected a number, got {type(x).__name__}")
    if not 0 <= digits <= 100:
        raise ValueError("digits must be between 0 and 100")
    x = float(x)
    if not math.isfinite(x) or abs(x) >= 1e21:
        raise ValueError(f"unsupported value: {x!r}")
    if x == 0:
        x = 0.0  # JavaScript prints (-0).toFixed(1) as "0.0"
    with localcontext() as ctx:
        ctx.prec = 200  # enough for every double below 1e21 at up to 100 decimals
        q = Decimal(x).quantize(Decimal(1).scaleb(-digits), rounding=ROUND_HALF_UP)
    return f"{q:f}"


def r1(x: float) -> float:
    """``Number(x.toFixed(1))``: round to 0.1 ms the way the client did."""
    return float(js_to_fixed(x, 1))


# --------------------------------------------------------------------------------------
# Medians

def upper_median(values: Sequence[float]) -> Optional[float]:
    """The client's median: element ``n // 2`` of the sorted values (E2); None if empty."""
    if not values:
        return None
    s = sorted(values)
    return s[len(s) // 2]


def standard_median(values: Sequence[float]) -> Optional[float]:
    """Standard median: the middle value, or the mean of the two middle values; None if empty."""
    if not values:
        return None
    s = sorted(values)
    n = len(s)
    return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2


# --------------------------------------------------------------------------------------
# Rule sets

@dataclass(frozen=True)
class Rules:
    """Estimator rule set."""

    name: str = "original"
    median: str = "upper"         # "upper" (original, E2) or "standard"
    mad_zero_floor: bool = False  # True: the minimum radius also applies when MAD = 0 (E1 fix)


ORIGINAL = Rules()
FIXED = Rules(name="corrected", median="standard", mad_zero_floor=True)


def _median_fn(rules: Rules) -> Callable[[Sequence[float]], Optional[float]]:
    if rules.median == "upper":
        return upper_median
    if rules.median == "standard":
        return standard_median
    raise ValueError(f"unknown median rule {rules.median!r}")


# --------------------------------------------------------------------------------------
# Shared batch estimator (Hampel filter + median)

HAMPEL_K = 3.0           # rejection threshold in robust standard deviations
HAMPEL_MIN_ABS_MS = 4.0  # minimum rejection radius, so normal jitter of +-4 ms is kept
MAD_TO_SIGMA = 1.4826    # MAD -> standard deviation for normally distributed noise


@dataclass(frozen=True)
class StampEstimate:
    """Result of `stamp_estimate`. Units: ms."""

    median_all: Optional[float]  # median of all offsets
    estimate: Optional[float]    # median of the inliers (median_all if there are none)
    sigma_hat: Optional[float]   # 1.4826 x median |inlier - estimate|, rounded to 0.1
    inliers: tuple[float, ...]   # kept offsets, in input order
    outliers: int                # number of rejected offsets
    spread: Optional[float]      # max - min of all offsets, rounded to 0.1


def stamp_estimate(offsets: Sequence[float], rules: Rules = ORIGINAL) -> StampEstimate:
    """Robust offset estimate of one batch: Hampel filter around the median, then median.

    Threshold = max(3 x 1.4826 x MAD, 4 ms). Original rules: infinite if MAD = 0 (E1), and
    every median is the upper median (E2). Corrected rules: the 4 ms radius also applies
    when MAD = 0, and every median is the standard median.
    """
    median = _median_fn(rules)
    xs = [float(o) for o in offsets]
    spread = r1(max(xs) - min(xs)) if xs else None
    median_all = median(xs)
    if median_all is None:
        return StampEstimate(None, None, None, (), 0, spread)
    sigma0 = MAD_TO_SIGMA * median([abs(o - median_all) for o in xs])
    if sigma0 > 0 or rules.mad_zero_floor:
        thresh = max(HAMPEL_K * sigma0, HAMPEL_MIN_ABS_MS)
    else:
        thresh = math.inf
    inliers = tuple(o for o in xs if abs(o - median_all) <= thresh)
    estimate = median(inliers) if inliers else median_all
    sigma_hat = (r1(MAD_TO_SIGMA * median([abs(o - estimate) for o in inliers]))
                 if inliers else None)
    return StampEstimate(median_all, estimate, sigma_hat, inliers, len(xs) - len(inliers), spread)


# --------------------------------------------------------------------------------------
# Early batch (about 45 s to 18 s before the shot)

def drop_cold_start(successful: Sequence[float]) -> list[float]:
    """Cold-start removal of the early batch, as in the client.

    ``successful`` holds the offsets of the probes that returned a usable timestamp, in
    send order (failed probes leave no entry). With more than two entries the first entry
    is dropped, assumed to be the probe that paid for the cold connection. E4: the drop is
    by position among successful probes, so if the first probe on the wire failed, the
    dropped entry is a probe on an already warm connection.
    """
    return list(successful[1:]) if len(successful) > 2 else list(successful)


@dataclass(frozen=True)
class EarlyConfig:
    min_inliers: int = 5        # fewer inliers: batch rejected
    max_sigma_ms: float = 25.0  # larger sigma_hat: batch rejected


@dataclass(frozen=True)
class EarlyResult:
    accepted: bool
    plan: Optional[float]  # estimate rounded to 0.1 ms if accepted
    reason: Optional[str]  # "too_few_inliers" | "sigma_gate" | None
    est: StampEstimate


def early_plan(offsets: Sequence[float], config: EarlyConfig = EarlyConfig(),
               rules: Rules = ORIGINAL) -> EarlyResult:
    """Plan from the early batch (offsets after cold-start removal).

    The client also rejected a plan whose fire time deviated by more than 1500 ms from its
    round-trip-time based plan. That input is not part of the published data and the gate
    never fired in it, so it is not modelled here.
    """
    est = stamp_estimate(offsets, rules)
    if len(est.inliers) < config.min_inliers:
        return EarlyResult(False, None, "too_few_inliers", est)
    if est.sigma_hat is not None and est.sigma_hat > config.max_sigma_ms:
        return EarlyResult(False, None, "sigma_gate", est)
    return EarlyResult(True, r1(est.estimate), None, est)


# --------------------------------------------------------------------------------------
# Late batch (starts about 6 s before the shot, at most 5 probes)

@dataclass(frozen=True)
class LateConfig:
    tail_count: int = 3               # N of the last-N mode; 0 = full-batch mode
    tail_max_spread_ms: float = 15.0  # last-N mode: larger spread of the N probes -> skip
    min_inliers: int = 3              # minimum number of probes (both modes) and of inliers
    max_sigma_ms: float = 5.0         # full-batch mode: larger sigma_hat -> skip
    max_correction_ms: Optional[float] = None  # optional cap (E3 variant); None = no cap


FULL_BATCH = LateConfig(tail_count=0)  # client 9.7.1 to 9.9.0: Hampel estimate + sigma gate
LAST_THREE = LateConfig()              # client 9.9.1 and later: median of the last 3 probes


@dataclass(frozen=True)
class LateResult:
    applied: bool                 # the new plan replaces the early plan
    reason: Optional[str]         # why not applied, None if applied
    new_plan: Optional[float]     # estimate rounded to 0.1 ms if applied
    full: StampEstimate           # full-batch estimate (always computed, for diagnostics)
    tail_used: bool               # the last-N estimate was the candidate
    tail_estimate: Optional[float]  # median of the last N (of all probes if not tail_used)
    tail_spread: Optional[float]    # spread of the same probes, rounded to 0.1


def late_refine(offsets: Sequence[float], in_time: bool, config: LateConfig = LAST_THREE,
                rules: Rules = ORIGINAL, early: Optional[float] = None) -> LateResult:
    """Late re-estimate; if any check fails the early plan stays in force.

    The checks run in the client's order: too few probes, no estimate, (last-N mode) spread
    of the last N, (full-batch mode) too few inliers, sigma gate, and finally whether the
    batch finished early enough (``in_time``, measured by the client). The client had no cap
    on the size of the correction (E3). With ``config.max_correction_ms`` set, the batch is
    also skipped if |new plan - early plan| exceeds it (checked before ``in_time``); this
    variant needs the early plan as ``early``.
    """
    if config.max_correction_ms is not None and early is None:
        raise ValueError("a correction cap needs the early plan")
    median = _median_fn(rules)
    xs = [float(o) for o in offsets]
    full = stamp_estimate(xs, rules)
    tail_used = config.tail_count > 0 and len(xs) >= config.tail_count
    tail = xs[-config.tail_count:] if tail_used else xs
    tail_spread = r1(max(tail) - min(tail)) if tail else None
    tail_estimate = median(tail)
    estimate = tail_estimate if tail_used else full.estimate

    if len(xs) < config.min_inliers:
        reason = "too_few_samples"
    elif estimate is None:
        reason = "no_estimate"
    elif tail_used and tail_spread is not None and tail_spread > config.tail_max_spread_ms:
        reason = "tail_spread_gate"
    elif not tail_used and len(full.inliers) < config.min_inliers:
        reason = "too_few_inliers"
    elif not tail_used and full.sigma_hat is not None and full.sigma_hat > config.max_sigma_ms:
        reason = "sigma_gate"
    elif (config.max_correction_ms is not None
          and abs(r1(r1(estimate) - early)) > config.max_correction_ms):  # exact on the 0.1 grid
        reason = "correction_cap"
    elif not in_time:
        reason = "too_late"
    else:
        reason = None

    applied = reason is None
    return LateResult(applied, reason, r1(estimate) if applied else None, full,
                      tail_used, tail_estimate, tail_spread)


def final_plan(early: Optional[float], late: Optional[LateResult]) -> Optional[float]:
    """Plan in force at the shot: the late plan if it was applied, else the early plan."""
    if late is not None and late.applied:
        return late.new_plan
    return early
