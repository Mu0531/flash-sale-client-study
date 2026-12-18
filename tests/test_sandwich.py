"""Synthetic tests for src/sandwich.py: linear drift cancels exactly in sandwich pairing."""

import random
from fractions import Fraction

import pytest

from sandwich import CANDIDATE, REFERENCE, sandwich, schedule


def _batch(kinds, offset_at, delta):
    """(kind, offset) items for requests sent at t = 0, 1, 2, ... gaps; C carries +delta."""
    return [(k, offset_at(t) + (delta if k == CANDIDATE else 0)) for t, k in enumerate(kinds)]


def _exact_deltas(items):
    return [c - (r0 + r1) / 2 for (_, r0), (_, c), (_, r1) in zip(items[0::2], items[1::2], items[2::2])]


def test_schedule():
    assert schedule(3) == ["R", "C", "R", "C", "R", "C", "R"]
    with pytest.raises(ValueError):
        schedule(0)


def test_linear_drift_cancels_exactly_in_exact_arithmetic():
    rng = random.Random(4242)
    for _ in range(500):
        level = Fraction(rng.randint(-10**6, 10**6), 1000)    # ms
        slope = Fraction(rng.randint(-5000, 5000), 1000)      # ms per gap (any sign, any size)
        delta = Fraction(rng.randint(-200, 200), 10)
        gap = Fraction(rng.randint(1, 3000), 1000)
        items = _batch(schedule(rng.randint(1, 8)), lambda t: level + slope * gap * t, delta)
        assert all(d == delta for d in _exact_deltas(items))   # zero error, not small error


def test_linear_drift_cancels_in_the_client_rules():
    rng = random.Random(1729)
    for _ in range(500):
        level, slope = rng.uniform(-500, 500), rng.uniform(-5, 5)
        delta = rng.randint(-200, 200) / 10                    # a value on the 0.1 ms grid
        n = rng.randint(1, 8)
        res = sandwich(_batch(schedule(n), lambda t: level + slope * t, delta))
        assert res.deltas == (delta,) * n
        assert res.interface_delta == delta and res.mad == 0


def test_unpaired_difference_is_biased_when_a_batch_is_cut_short():
    slope, delta = 1.2, 0.0                                    # pure drift, no interface effect
    items = _batch(schedule(3)[:-1], lambda t: slope * t, delta)  # cut before the last R
    res = sandwich(items)
    assert res.deltas == (0.0, 0.0)                            # two complete triples, exact
    c = [o for k, o in items if k == CANDIDATE]
    r = [o for k, o in items if k == REFERENCE]
    assert sum(c) / len(c) - sum(r) / len(r) == pytest.approx(slope)   # biased by one gap


def test_quadratic_drift_does_not_cancel():
    curv, gap = Fraction(3, 10), Fraction(12, 10)
    items = _batch(schedule(4), lambda t: curv * (gap * t) ** 2, Fraction(0))
    assert all(d == -curv * gap ** 2 for d in _exact_deltas(items))


def test_failed_requests_drop_their_triples():
    items = _batch(schedule(3), lambda t: 2.0 * t, 1.0)
    items[2] = None                                            # the R between C0 and C1
    assert sandwich(items).deltas == (1.0,)                    # only (R2, C2, R3) is left
    items = _batch(schedule(3), lambda t: 2.0 * t, 1.0)
    items[3] = None                                            # C1
    assert sandwich(items).deltas == (1.0, 1.0)
    assert sandwich([None, None, None]).interface_delta is None


def test_summary_uses_upper_median_and_rounds_like_the_client():
    items = []
    for d in (-2.7, 0.2, -0.5, 1.0):
        items += [(REFERENCE, 0.0), (CANDIDATE, d)]
    items.append((REFERENCE, 0.0))
    res = sandwich(items)
    assert res.deltas == (-2.7, 0.2, -0.5, 1.0)
    assert res.interface_delta == 0.2 and res.mad == 0.8       # upper medians of 4 values
    assert sandwich([(REFERENCE, 0.0), (CANDIDATE, 0.25), (REFERENCE, 0.0)]).deltas == (0.3,)
