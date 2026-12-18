"""Sandwich pairing: compare the stamp offsets of two request types (re-implementation).

A batch alternates a reference request R and a candidate request C at equal gaps:

    R, C, R, C, ..., C, R        (N candidates, N + 1 references)

and pairs every candidate with the mean of its two neighbouring references:

    d_i = C_i - (R_i + R_{i+1}) / 2

If the offsets change linearly in time (local clock drift, or a slow change of path delay)
and the requests are equally spaced, the change cancels exactly in every delta: the
neighbours sit at equal distances before and after the candidate. A change that is not
linear does not cancel; quadratic drift c * t^2 leaves -c * gap^2 in every delta.

Client rules, reproduced here: each delta is rounded to 0.1 ms (`r1`); a failed request
leaves a gap (None) that drops every triple it belongs to; a batch cut short keeps the
triples completed so far; the summary is the upper median of the deltas (E2) and the
upper median of their absolute deviations from it (MAD, rounded to 0.1 ms).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Sequence

from estimators import r1, upper_median

REFERENCE, CANDIDATE = "R", "C"


def schedule(n_candidates: int) -> list[str]:
    """Send order of one batch: R, C, R, ..., C, R."""
    if n_candidates < 1:
        raise ValueError("need at least one candidate")
    return [REFERENCE, CANDIDATE] * n_candidates + [REFERENCE]


@dataclass(frozen=True)
class SandwichResult:
    deltas: tuple[float, ...]        # one per complete R-C-R triple, in send order, 0.1 ms
    interface_delta: Optional[float]  # upper median of the deltas; None without a triple
    mad: Optional[float]             # upper median of |delta - interface_delta|, 0.1 ms


def sandwich(ordered: Sequence[Optional[tuple[str, float]]]) -> SandwichResult:
    """Pair a batch given in send order as (kind, offset_ms) items, None for a failed request."""
    deltas = []
    for i in range(1, len(ordered) - 1):
        prev, cur, nxt = ordered[i - 1], ordered[i], ordered[i + 1]
        if prev is None or cur is None or nxt is None:
            continue
        if cur[0] != CANDIDATE or prev[0] != REFERENCE or nxt[0] != REFERENCE:
            continue
        deltas.append(r1(cur[1] - (prev[1] + nxt[1]) / 2))
    center = upper_median(deltas)
    mad = r1(upper_median([abs(d - center) for d in deltas])) if deltas else None
    return SandwichResult(tuple(deltas), center, mad)
