"""Unit tests for src/estimators.py.

* ``test_original_*`` pin the original client's rules, including the known quirks E1-E4
  (see the evidence table in the README). They pass.
* ``test_fixed_*`` specify the corrected rules: E1 (keep the 4 ms rejection radius when the
  MAD is 0) and E2 (standard median for an even count). They were written first and failed
  until the corrected rules were implemented.
* ``test_cap_*`` cover the optional correction cap (E3 variant).
"""

import math

import pytest

from estimators import (
    FIXED,
    FULL_BATCH,
    LAST_THREE,
    ORIGINAL,
    LateConfig,
    early_plan,
    drop_cold_start,
    final_plan,
    js_to_fixed,
    late_refine,
    r1,
    stamp_estimate,
    standard_median,
    upper_median,
)

# x.toFixed(digits) as printed by Node.js 24 (V8).
V8_TO_FIXED = [
    (0.25, 1, "0.3"), (-0.25, 1, "-0.3"), (0.35, 1, "0.3"), (0.15, 1, "0.1"),
    (0.05, 1, "0.1"), (-0.05, 1, "-0.1"), (1.45, 1, "1.4"), (-0.04, 1, "-0.0"),
    (-0.0, 1, "0.0"), (2.5, 0, "3"), (-2.5, 0, "-3"), (0.5, 0, "1"), (1.005, 2, "1.00"),
    (20.15, 1, "20.1"), (-20.15, 1, "-20.1"), (20.25, 1, "20.3"),
    (1.4826 * 0.3, 1, "0.4"), (1.4826 * 1.5, 1, "2.2"),
]


# --- rounding -------------------------------------------------------------------------

@pytest.mark.parametrize("x,digits,expected", V8_TO_FIXED)
def test_js_to_fixed_matches_v8(x, digits, expected):
    assert js_to_fixed(x, digits) == expected


def test_js_to_fixed_is_not_python_round():
    # Exact ties: JavaScript rounds half away from zero, Python half to even.
    assert r1(0.25) == 0.3 and round(0.25, 1) == 0.2
    assert r1(20.25) == 20.3 and round(20.25, 1) == 20.2
    assert js_to_fixed(2.5, 0) == "3" and round(2.5) == 2


@pytest.mark.parametrize("bad", [math.nan, math.inf, -math.inf, 1e21, True, "1.0"])
def test_js_to_fixed_rejects_unsupported_input(bad):
    with pytest.raises((TypeError, ValueError)):
        js_to_fixed(bad, 1)


# --- shared estimator -----------------------------------------------------------------

def test_original_upper_median():
    assert upper_median([]) is None
    assert upper_median([3.0, 1.0, 2.0]) == 2.0
    assert upper_median([4.0, 1.0, 3.0, 2.0]) == 3.0  # E2: upper of the two middle values


def test_original_stamp_estimate_worked_example():
    offsets = [20.1, 19.8, 20.4, 35.0, 20.0, 19.9, 20.2, 20.3]
    e = stamp_estimate(offsets)
    assert e.median_all == 20.2          # sorted[4] of 8 values
    assert e.inliers == (20.1, 19.8, 20.4, 20.0, 19.9, 20.2, 20.3)  # 35.0 is > 4 ms away
    assert e.outliers == 1
    assert e.estimate == 20.1            # sorted[3] of the 7 inliers
    assert e.sigma_hat == 0.3            # r1(1.4826 x 0.2)
    assert e.spread == 15.2


def test_original_stamp_estimate_empty():
    e = stamp_estimate([])
    assert (e.median_all, e.estimate, e.sigma_hat, e.inliers, e.outliers, e.spread) == (
        None, None, None, (), 0, None)


def test_original_e1_mad_zero_disables_rejection():
    # More than half of the values are identical -> MAD = 0 -> threshold = infinity.
    e = stamp_estimate([10.0, 10.0, 10.0, 10.0, 50.0])
    assert e.outliers == 0 and len(e.inliers) == 5
    assert e.estimate == 10.0 and e.sigma_hat == 0.0


def test_original_e2_even_count_takes_upper_median():
    e = stamp_estimate([1.0, 2.0, 3.0, 4.0])
    assert e.median_all == 3.0 and e.estimate == 3.0


# --- early batch ----------------------------------------------------------------------

def test_original_early_plan_accepted():
    res = early_plan([20.1, 19.8, 20.4, 35.0, 20.0, 19.9, 20.2, 20.3])
    assert res.accepted and res.reason is None and res.plan == 20.1


def test_original_early_plan_too_few_inliers():
    res = early_plan([20.0, 20.1, 19.9, 20.2])
    assert not res.accepted and res.reason == "too_few_inliers" and res.plan is None


def test_original_early_plan_sigma_gate():
    res = early_plan([0.0, 20.0, 40.0, 60.0, 80.0, 100.0, 120.0, 140.0])
    assert res.est.sigma_hat == 59.3
    assert not res.accepted and res.reason == "sigma_gate"


def test_original_e4_cold_start_drop_is_positional():
    # Wire order: cold probe failed (no entry), then three warm probes succeeded.
    successful = [20.0, 20.1, 19.9]
    assert drop_cold_start(successful) == [20.1, 19.9]  # a warm probe is dropped
    assert drop_cold_start([70.0, 20.0]) == [70.0, 20.0]  # two or fewer: nothing dropped


# --- late batch -----------------------------------------------------------------------

GOOD_LATE = [20.0, 20.4, 19.8, 20.1, 20.2]


@pytest.mark.parametrize("config", [FULL_BATCH, LAST_THREE])
def test_original_late_applied(config):
    res = late_refine(GOOD_LATE, in_time=True, config=config)
    assert res.applied and res.reason is None and res.new_plan == 20.1
    assert res.tail_used == (config is LAST_THREE)


@pytest.mark.parametrize("config", [FULL_BATCH, LAST_THREE])
def test_original_late_too_few_samples(config):
    res = late_refine([20.0, 20.1], in_time=True, config=config)
    assert not res.applied and res.reason == "too_few_samples"


def test_original_late_full_batch_sigma_gate_precedes_too_late():
    res = late_refine([10.0, 20.0, 30.0, 40.0, 50.0], in_time=False, config=FULL_BATCH)
    assert res.full.sigma_hat == 14.8
    assert not res.applied and res.reason == "sigma_gate"


def test_original_late_tail_spread_gate():
    res = late_refine([10.0, 20.0, 30.0, 40.0, 50.0], in_time=True, config=LAST_THREE)
    assert res.tail_spread == 20.0
    assert not res.applied and res.reason == "tail_spread_gate"


@pytest.mark.parametrize("config", [FULL_BATCH, LAST_THREE])
def test_original_late_too_late(config):
    res = late_refine(GOOD_LATE, in_time=False, config=config)
    assert not res.applied and res.reason == "too_late"


def test_original_e3_tail_mode_has_no_correction_cap():
    # The last three probes agree, so a +100 ms correction is applied without any limit.
    res = late_refine([20.0, 20.1, 120.0, 120.2, 120.1], in_time=True, config=LAST_THREE)
    assert res.applied and res.new_plan == 120.1
    assert final_plan(20.0, res) == 120.1


def test_final_plan_falls_back_to_early_plan():
    skipped = late_refine([20.0, 20.1], in_time=True)
    assert final_plan(20.0, skipped) == 20.0
    assert final_plan(20.0, None) == 20.0
    assert final_plan(None, skipped) is None


# --- corrected rules (expected to fail until implemented) -----------------------------

def test_fixed_e1_floor_applies_when_mad_is_zero():
    e = stamp_estimate([10.0, 10.0, 10.0, 10.0, 50.0], rules=FIXED)
    assert e.outliers == 1, "50.0 is 40 ms from the median; the 4 ms radius should reject it"
    assert e.inliers == (10.0, 10.0, 10.0, 10.0)


def test_fixed_e1_floor_keeps_values_within_radius():
    e = stamp_estimate([10.0, 10.0, 10.0, 10.0, 13.0, 50.0], rules=FIXED)
    assert e.inliers == (10.0, 10.0, 10.0, 10.0, 13.0) and e.outliers == 1


def test_fixed_e2_even_count_takes_mean_of_middle_two():
    e = stamp_estimate([1.0, 2.0, 3.0, 4.0], rules=FIXED)
    assert e.median_all == 2.5
    assert e.estimate == 2.5


def test_fixed_e2_early_batch_of_eight():
    offsets = [20.1, 19.8, 20.4, 20.0, 19.9, 20.2, 20.3, 20.6]
    res = early_plan(offsets, rules=FIXED)
    assert res.est.estimate == pytest.approx(20.15)  # (20.1 + 20.2) / 2, not 20.2
    assert res.plan == r1(res.est.estimate)


def test_original_rules_unchanged_by_fixed_rules():
    # The original rule set must stay available for the golden tests and the replay.
    assert ORIGINAL.name == "original"
    assert stamp_estimate([1.0, 2.0, 3.0, 4.0], rules=ORIGINAL).estimate == 3.0


def test_standard_median():
    assert standard_median([]) is None
    assert standard_median([3.0, 1.0, 2.0]) == 2.0
    assert standard_median([4.0, 1.0, 3.0, 2.0]) == 2.5


def test_fixed_sigma_hat_uses_standard_median():
    original = stamp_estimate([0.0, 1.0, 5.0, 6.0], rules=ORIGINAL)
    fixed = stamp_estimate([0.0, 1.0, 5.0, 6.0], rules=FIXED)
    assert (original.median_all, original.estimate, original.sigma_hat) == (5.0, 5.0, 5.9)
    assert (fixed.median_all, fixed.estimate, fixed.sigma_hat) == (3.0, 3.0, 3.7)


def test_fixed_e1_can_reject_an_early_batch_the_original_accepts():
    # Consequence of the E1 fix: with 4 identical values and 3 far ones, the 4 ms radius
    # leaves 4 inliers, fewer than the 5 the early batch needs.
    offsets = [10.0, 10.0, 10.0, 10.0, 30.0, 40.0, 50.0]
    assert early_plan(offsets, rules=ORIGINAL).plan == 10.0
    res = early_plan(offsets, rules=FIXED)
    assert not res.accepted and res.reason == "too_few_inliers"


def test_fixed_last_n_with_even_n():
    cfg = LateConfig(tail_count=4)
    assert late_refine([1.0, 2.0, 3.0, 4.0, 5.0], in_time=True, config=cfg).new_plan == 4.0
    assert late_refine([1.0, 2.0, 3.0, 4.0, 5.0], in_time=True, config=cfg, rules=FIXED).new_plan == 3.5


CAP10 = LateConfig(max_correction_ms=10.0)


def test_cap_skips_large_correction():
    res = late_refine([20.0, 20.1, 120.0, 120.2, 120.1], in_time=True, config=CAP10, early=20.0)
    assert not res.applied and res.reason == "correction_cap"
    assert final_plan(20.0, res) == 20.0


def test_cap_boundary_is_inclusive_on_the_grid():
    # 30.1 - 20.1 is 10.000000000000002 in binary floating point; on the 0.1 ms grid it is 10.0
    res = late_refine([30.0, 30.1, 30.2, 30.1, 30.0], in_time=True, config=CAP10, early=20.1)
    assert res.applied and res.new_plan == 30.1


def test_cap_needs_early_plan():
    with pytest.raises(ValueError):
        late_refine(GOOD_LATE, in_time=True, config=CAP10)


def test_cap_none_is_the_original_behaviour():
    a = late_refine([20.0, 20.1, 120.0, 120.2, 120.1], in_time=True, early=20.0)
    b = late_refine([20.0, 20.1, 120.0, 120.2, 120.1], in_time=True)
    assert a == b and a.applied
