"""Tests for src/cv.py: grids and tie order of analysis/cv_plan.md (Analysis C), and that the
selection of a fold never reads the held-out session."""

import math
import random

import pytest

from cv import FAMILIES, FIXED_CAPS, cross_validate, select
from replay import Method

INF = math.inf


def test_grid_sizes_and_tie_order():
    assert {f: len(g) for f, g in FAMILIES.items()} == {
        "FULL": 6, "LASTN": 30, "LASTN_CAP": 120, "LASTN_CAP10": 30, "LASTN_CAP15": 30,
        "LASTN_CAP20": 30}
    assert [m.g for m in FAMILIES["FULL"]] == [2, 3, 5, 8, 12, INF]
    lastn = FAMILIES["LASTN"]
    assert [(m.n, m.s) for m in lastn[:7]] == [(1, 5), (1, 10), (1, 15), (1, 20), (1, 30),
                                               (1, INF), (2, 5)]
    assert (lastn[-1].n, lastn[-1].s) == (5, INF)
    cap = FAMILIES["LASTN_CAP"]
    assert [(m.n, m.s, m.c) for m in cap[:5]] == [(1, 5, INF), (1, 5, 10), (1, 5, 15),
                                                  (1, 5, 20), (1, 10, INF)]
    for c in FIXED_CAPS:
        fam = FAMILIES[f"LASTN_CAP{int(c)}"]
        assert all(m.c == c for m in fam)
        assert [(m.n, m.s) for m in fam] == [(m.n, m.s) for m in lastn]
    assert Method("FULL", g=5.0) in FAMILIES["FULL"]          # shipped values are grid points
    assert Method("LASTN", n=3, s=15.0) in lastn


def test_equal_sums_go_to_the_first_grid_point():
    grid = FAMILIES["LASTN_CAP"]
    drifts = {m: [3, -3] for m in grid}
    m, total, n_min = select(grid, drifts, [0, 1])
    assert (m.n, m.s, m.c) == (1, 5, INF) and total == 6 and n_min == len(grid)
    a, b = Method("FULL", g=8.0), Method("FULL", g=INF)
    assert select((a, b), {a: [-2], b: [2]}, [0])[0] == a    # |drift| is compared, not drift


def test_select_reads_only_training_rows():
    a, b = Method("FULL", g=2.0), Method("FULL", g=3.0)
    drifts = {a: [1, 1, 100], b: [2, 2, 0]}
    assert select((a, b), drifts, [0, 1])[0] == a
    assert select((a, b), drifts, [0, 1, 2])[0] == b
    with pytest.raises(ValueError):
        select((a, b), drifts, [])


def test_each_fold_is_chosen_without_its_session():
    a, b = Method("FULL", g=2.0), Method("FULL", g=3.0)
    sessions = ["S1", "S2", "S3", "S3"]
    drifts = {a: [1, 1, 50, 50], b: [3, 3, 0, 0]}   # S3 would flip the choice if it leaked
    selections, chosen = cross_validate(sessions, drifts, {"FULL": (a, b)})
    by = {s.held_out: s for s in selections}
    assert by["S3"].method == a and by["S3"].train_n == 2 and by["S3"].train_sum == 2
    assert by["S1"].method == b and by["S2"].method == b
    assert chosen["FULL"] == [b, b, a, a]


def test_held_out_values_never_change_the_selection_of_their_fold():
    rng = random.Random(7)
    methods = sorted({m for g in FAMILIES.values() for m in g}, key=lambda m: m.label)
    sessions = [f"S{k}" for k in range(1, 6) for _ in range(3)]
    drifts = {m: [rng.randint(-60, 60) for _ in sessions] for m in methods}
    base, _ = cross_validate(sessions, drifts)
    base = {(s.held_out, s.family): s for s in base}
    for held in sorted(set(sessions)):
        scrambled = {m: [rng.randint(-600, 600) if s == held else d for s, d in zip(sessions, v)]
                     for m, v in drifts.items()}
        again, _ = cross_validate(sessions, scrambled)
        for s in again:
            if s.held_out == held:
                assert s == base[(held, s.family)]
