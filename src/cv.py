"""Leave-one-session-out cross-validation, as specified in analysis/cv_plan.md (Analysis C).

For every held-out session, each family chooses its hyperparameters on the account-sessions
of the other sessions only; the chosen configuration is then applied to the held-out session.
Selection sees nothing of the held-out session.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Mapping, Optional, Sequence

from replay import Method

INF = math.inf
G_GRID = (2.0, 3.0, 5.0, 8.0, 12.0, INF)     # FULL: sigma gate g, ms
N_GRID = (1, 2, 3, 4, 5)                      # LASTN: number of last probes N
S_GRID = (5.0, 10.0, 15.0, 20.0, 30.0, INF)   # LASTN: spread gate s, ms
C_GRID = (INF, 10.0, 15.0, 20.0)              # LASTN_CAP: cap c, ms (inf = no cap)
FIXED_CAPS = (10.0, 15.0, 20.0)               # LASTN_CAP families with c fixed


def family_grids() -> dict[str, tuple[Method, ...]]:
    """Grid of every family, in tie-break order.

    The order is lexicographic in (N, s, c), or in g for FULL, with N, s and g ascending
    and inf last, and c in the order inf, 10, 15, 20 (cv_plan.md, Analysis C).
    """
    grids = {
        "FULL": tuple(Method("FULL", g=g) for g in G_GRID),
        "LASTN": tuple(Method("LASTN", n=n, s=s) for n in N_GRID for s in S_GRID),
        "LASTN_CAP": tuple(Method("LASTN_CAP", n=n, s=s, c=c)
                           for n in N_GRID for s in S_GRID for c in C_GRID),
    }
    for c in FIXED_CAPS:
        grids[f"LASTN_CAP{int(c)}"] = tuple(Method("LASTN_CAP", n=n, s=s, c=c)
                                            for n in N_GRID for s in S_GRID)
    return grids


FAMILIES = family_grids()


@dataclass(frozen=True)
class Selection:
    """The configuration one family chose in one fold."""

    family: str
    held_out: str       # session of the fold
    method: Method
    train_n: int        # training account-sessions
    train_sum: int      # tenths of a ms: sum of |drift| of `method` over the training set
    n_at_min: int       # grid points that reach the same minimum (1 = no tie)


def select(grid: Sequence[Method], drifts: Mapping[Method, Sequence[int]],
           train: Sequence[int]) -> tuple[Method, int, int]:
    """Grid point with the smallest sum of |drift| over the rows ``train``.

    Equal sums go to the earliest grid point. Returns (method, sum, number of grid points
    at the minimum). Only rows listed in ``train`` are read.
    """
    if not grid or not train:
        raise ValueError("empty grid or training set")
    best: Optional[Method] = None
    best_sum, n_min = 0, 0
    for m in grid:
        d = drifts[m]
        total = sum(abs(d[i]) for i in train)
        if best is None or total < best_sum:
            best, best_sum, n_min = m, total, 1
        elif total == best_sum:
            n_min += 1
    return best, best_sum, n_min


def session_order(session: str) -> tuple[int, str]:
    tail = session[1:]
    return (int(tail), session) if tail.isdigit() else (0, session)


def cross_validate(sessions: Sequence[str], drifts: Mapping[Method, Sequence[int]],
                   families: Mapping[str, Sequence[Method]] = FAMILIES,
                   ) -> tuple[list[Selection], dict[str, list[Method]]]:
    """Leave-one-session-out selection.

    ``sessions[i]`` is the session of row i; ``drifts[m][i]`` the drift of method m on row i
    (tenths of a ms). Returns the selections of every fold and family, and per family the
    out-of-fold method of every row (the method chosen in the fold that held the row out).
    """
    folds = sorted(set(sessions), key=session_order)
    if len(folds) < 2:
        raise ValueError("need at least two sessions")
    chosen: dict[str, list[Optional[Method]]] = {f: [None] * len(sessions) for f in families}
    selections = []
    for held in folds:
        train = [i for i, s in enumerate(sessions) if s != held]
        test = [i for i, s in enumerate(sessions) if s == held]
        for family, grid in families.items():
            m, total, n_min = select(grid, drifts, train)
            selections.append(Selection(family, held, m, len(train), total, n_min))
            for i in test:
                chosen[family][i] = m
    return selections, chosen  # every row is in exactly one test fold, so no None is left
