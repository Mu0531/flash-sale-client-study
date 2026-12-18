"""Replay of plan estimators on the published data, as specified in analysis/cv_plan.md.

Drift = actual offset of the shot - plan of a method. Both lie on the 0.1 ms grid, so all
drifts are handled as exact integers in tenths of a millisecond ("tenths").
"""

from __future__ import annotations

import math
import random
from collections import defaultdict
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal, localcontext
from fractions import Fraction
from typing import Optional, Sequence

from dataset import load_batches, load_outcomes
from estimators import ORIGINAL, LateConfig, Rules, early_plan, final_plan, late_refine

FIT_SESSIONS = ("S37", "S38")  # surviving sessions of the original 12-account fit
BOOTSTRAP_RESAMPLES = 10_000
BOOTSTRAP_SEED = 271828
TIE_BAND_TENTHS = 5            # secondary tie band: |d| <= 0.5 ms


# --------------------------------------------------------------------------------------
# Sample

@dataclass(frozen=True)
class Case:
    """One account-session of the complete paired set."""

    session: str
    account: str
    fire_kind: str
    actual: float
    early_offsets: tuple[float, ...]
    late_offsets: tuple[float, ...]
    late_in_time: bool

    @property
    def subset(self) -> str:
        return "FIT" if self.session in FIT_SESSIONS else "HOLDOUT"


def complete_paired_set(batches=None, outcomes=None) -> tuple[list[Case], list[tuple[str, str]]]:
    """Cases of the complete paired set (cv_plan.md 2.2), and the keys excluded by its rule
    (late batch and measured shot present, but no published accepted early batch)."""
    batches = load_batches() if batches is None else batches
    outcomes = load_outcomes() if outcomes is None else outcomes
    cases, excluded = [], []
    for key in sorted(outcomes, key=_order):
        o = outcomes[key]
        eb, lb = batches.get((*key, "early")), batches.get((*key, "late"))
        has_late = lb is not None and len(lb.offsets) > 0
        if not has_late or o.actual_offset is None:
            continue
        if eb is None or not early_plan(eb.offsets).accepted:
            excluded.append(key)
            continue
        if lb.late_in_time is None:
            raise ValueError(f"{key}: in-time flag missing")
        cases.append(Case(o.session, o.account, o.fire_kind, o.actual_offset,
                          eb.offsets, lb.offsets, lb.late_in_time))
    return cases, excluded


def _order(key: tuple[str, str]) -> tuple[int, int]:
    return int(key[0][1:]), int(key[1][1:])


# --------------------------------------------------------------------------------------
# Methods

def _num(x: Optional[float]) -> str:
    if x is None:
        return ""
    if math.isinf(x):
        return "inf"
    return str(int(x)) if float(x).is_integer() else repr(x)


@dataclass(frozen=True)
class Method:
    family: str                  # "EARLY" | "FULL" | "LASTN" | "LASTN_CAP"
    g: Optional[float] = None    # FULL: sigma gate
    n: Optional[int] = None      # LASTN, LASTN_CAP: number of last probes
    s: Optional[float] = None    # LASTN, LASTN_CAP: spread gate
    c: Optional[float] = None    # LASTN_CAP: cap on |late plan - early plan| (inf = no cap)

    @property
    def label(self) -> str:
        if self.family == "EARLY":
            return "EARLY"
        if self.family == "FULL":
            return f"FULL({_num(self.g)})"
        if self.family == "LASTN_CAP":
            return f"LASTN_CAP({self.n}, {_num(self.s)}, {_num(self.c)})"
        return f"LASTN({self.n}, {_num(self.s)})"

    def late_config(self) -> LateConfig:
        if self.family == "FULL":
            return LateConfig(tail_count=0, max_sigma_ms=self.g)
        if self.family == "LASTN":
            return LateConfig(tail_count=self.n, tail_max_spread_ms=self.s)
        if self.family == "LASTN_CAP":
            return LateConfig(tail_count=self.n, tail_max_spread_ms=self.s, max_correction_ms=self.c)
        raise ValueError(f"{self.label} does not use the late batch")


EARLY = Method("EARLY")
SHIPPED_FULL = Method("FULL", g=5.0)
SHIPPED_LAST3 = Method("LASTN", n=3, s=15.0)


@dataclass(frozen=True)
class Prediction:
    early: float          # early plan used as fallback
    early_substituted: bool  # corrected rules rejected the early batch; original plan used
    plan: float
    applied: bool         # the late estimate replaced the early plan
    drift: int            # tenths of a ms


def to_tenths(x: float) -> int:
    t = round(x * 10)
    if abs(x * 10 - t) > 1e-6:
        raise ValueError(f"{x!r} is not on the 0.1 ms grid")
    return t


def predict(case: Case, method: Method, rules: Rules = ORIGINAL) -> Prediction:
    early = early_plan(case.early_offsets, rules=rules)
    substituted = not early.accepted
    early_value = early.plan if early.accepted else early_plan(case.early_offsets).plan
    if method.family == "EARLY":
        plan, applied = early_value, False
    else:
        late = late_refine(case.late_offsets, in_time=case.late_in_time,
                           config=method.late_config(), rules=rules, early=early_value)
        plan, applied = final_plan(early_value, late), late.applied
    return Prediction(early_value, substituted, plan, applied,
                      to_tenths(case.actual) - to_tenths(plan))


# --------------------------------------------------------------------------------------
# Metrics

@dataclass(frozen=True)
class Summary:
    n: int
    sessions: int
    mean_abs: Fraction     # tenths
    median_abs: Fraction   # tenths
    max_abs: int           # tenths
    mean_signed: Fraction  # tenths
    applied: int


def summarize(drifts: Sequence[int], sessions: Sequence[str], applied: Sequence[bool]) -> Summary:
    n = len(drifts)
    a = sorted(abs(d) for d in drifts)
    median = Fraction(a[n // 2]) if n % 2 else Fraction(a[n // 2 - 1] + a[n // 2], 2)
    return Summary(n, len(set(sessions)), Fraction(sum(a), n), median, a[-1],
                   Fraction(sum(drifts), n), sum(applied))


def sign_test_p(k1: int, k2: int) -> float:
    """Exact two-sided sign test: min(1, 2 P(X <= min(k1, k2))), X ~ Binomial(k1 + k2, 0.5)."""
    n = k1 + k2
    if n == 0:
        return 1.0
    tail = sum(math.comb(n, i) for i in range(min(k1, k2) + 1))
    return float(min(Fraction(1), Fraction(2 * tail, 2 ** n)))


@dataclass(frozen=True)
class Comparison:
    n: int
    better: int
    worse: int
    tied: int
    better_band: int
    worse_band: int
    tied_band: int
    p_sign: float
    sessions_better: int
    sessions_worse: int
    sessions_tied: int
    p_session: float
    mean_diff: Fraction                       # tenths, mean |drift_A| - mean |drift_B|
    ci: Optional[tuple[Fraction, Fraction]]   # tenths; None with fewer than 2 sessions


def compare(drift_a: Sequence[int], drift_b: Sequence[int], sessions: Sequence[str],
            resamples: int = BOOTSTRAP_RESAMPLES, seed: int = BOOTSTRAP_SEED) -> Comparison:
    """Paired comparison of methods A and B (cv_plan.md 4.2). Negative d: A better."""
    d = [abs(a) - abs(b) for a, b in zip(drift_a, drift_b, strict=True)]
    per_session: dict[str, list[int]] = defaultdict(list)
    for s, v in zip(sessions, d, strict=True):
        per_session[s].append(v)
    names = sorted(per_session, key=lambda s: int(s[1:]))
    s_sum = [sum(per_session[s]) for s in names]
    s_cnt = [len(per_session[s]) for s in names]
    s_better = sum(1 for t in s_sum if t < 0)
    s_worse = sum(1 for t in s_sum if t > 0)

    ci = None
    if len(names) >= 2:
        rng = random.Random(seed)
        k = len(names)
        means = []
        for _ in range(resamples):
            idx = [rng.randrange(k) for _ in range(k)]
            means.append(Fraction(sum(s_sum[i] for i in idx), sum(s_cnt[i] for i in idx)))
        means.sort()
        lo = means[math.ceil(0.025 * resamples) - 1]   # nearest-rank percentiles
        hi = means[math.ceil(0.975 * resamples) - 1]
        ci = (lo, hi)

    better, worse = sum(1 for v in d if v < 0), sum(1 for v in d if v > 0)
    bb = sum(1 for v in d if v < -TIE_BAND_TENTHS)
    wb = sum(1 for v in d if v > TIE_BAND_TENTHS)
    return Comparison(
        n=len(d), better=better, worse=worse, tied=len(d) - better - worse,
        better_band=bb, worse_band=wb, tied_band=len(d) - bb - wb,
        p_sign=sign_test_p(better, worse),
        sessions_better=s_better, sessions_worse=s_worse,
        sessions_tied=len(names) - s_better - s_worse,
        p_session=sign_test_p(s_better, s_worse),
        mean_diff=Fraction(sum(d), len(d)), ci=ci,
    )


# --------------------------------------------------------------------------------------
# Formatting

def ms(tenths, places: int = 1) -> str:
    """Tenths of a ms -> ms string, rounded half away from zero (exact for rationals)."""
    x = Fraction(tenths) / 10
    with localcontext() as ctx:
        ctx.prec = 60
        q = (Decimal(x.numerator) / Decimal(x.denominator)).quantize(
            Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    s = f"{q:f}"
    return "0" + s[2:] if s.startswith("-0") and q == 0 else s


def pval(p: float) -> str:
    """Descriptive p-value with two significant digits, rounded half away from zero."""
    if p >= 1:
        return "1"
    if p <= 0:
        raise ValueError(f"p-value out of range: {p!r}")
    d = Decimal(repr(p))
    for _ in range(2):  # a second pass if rounding added a digit (0.0999 -> 0.10)
        d = d.quantize(Decimal(1).scaleb(d.adjusted() - 1), rounding=ROUND_HALF_UP)
    return f"{d:f}"
