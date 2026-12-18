"""Tests for src/replay.py (helpers and the sample definition of analysis/cv_plan.md 2.2)."""

from fractions import Fraction

import pytest

from replay import (EARLY, SHIPPED_FULL, SHIPPED_LAST3, Case, Method, compare, complete_paired_set,
                    ms, predict, pval, sign_test_p, summarize, to_tenths)


def test_sign_test_exact_values():
    assert sign_test_p(0, 5) == 2 / 32
    assert sign_test_p(1, 9) == 2 * 11 / 1024
    assert sign_test_p(9, 1) == sign_test_p(1, 9)
    assert sign_test_p(3, 3) == 1.0
    assert sign_test_p(0, 0) == 1.0


def test_ms_rounds_half_away_from_zero():
    assert ms(Fraction(3375, 100), 2) == "3.38"    # 3.375 ms
    assert ms(Fraction(-3375, 100), 2) == "-3.38"
    assert ms(Fraction(2275, 100), 2) == "2.28"
    assert ms(-2) == "-0.2" and ms(79) == "7.9"
    assert ms(Fraction(-1, 1000), 2) == "0.00"     # no negative zero


def test_pval_two_significant_digits():
    assert pval(1.0) == "1" and pval(0.627) == "0.63" and pval(0.13) == "0.13"
    assert pval(0.0465) == "0.047" and pval(0.0167) == "0.017" and pval(0.0501) == "0.050"
    assert pval(0.0014) == "0.0014" and pval(0.0999) == "0.10" and pval(0.00999) == "0.010"


def test_to_tenths():
    assert to_tenths(20.3) == 203 and to_tenths(-0.2) == -2
    with pytest.raises(ValueError):
        to_tenths(20.35)


def test_summarize_uses_standard_median():
    s = summarize([-3, 1, 2, 10], ["S01", "S01", "S02", "S02"], [True, False, True, True])
    assert s.n == 4 and s.sessions == 2 and s.applied == 3
    assert s.median_abs == Fraction(5, 2) and s.max_abs == 10
    assert s.mean_abs == 4 and s.mean_signed == Fraction(10, 4)


def test_compare_counts_and_session_level():
    a = [1, 5, -2, 4, 0]     # |a|: 1 5 2 4 0
    b = [2, 5, 1, -9, 0]     # |b|: 2 5 1 9 0  -> d = -1 0 +1 -5 0
    r = compare(a, b, ["S01", "S01", "S02", "S02", "S03"], resamples=200, seed=1)
    assert (r.better, r.worse, r.tied) == (2, 1, 2)
    assert (r.better_band, r.worse_band, r.tied_band) == (0, 0, 5)
    assert (r.sessions_better, r.sessions_worse, r.sessions_tied) == (2, 0, 1)
    assert r.mean_diff == Fraction(-5, 5)
    assert r.ci is not None and r.ci[0] <= r.ci[1]
    assert compare(a, b, ["S01"] * 5).ci is None


def test_predict_fallback_and_methods():
    case = Case("S01", "A0", "direct", actual=21.0,
                early_offsets=(20.1, 19.8, 20.4, 20.0, 19.9, 20.2, 20.3, 20.6),
                late_offsets=(23.0, 22.0, 21.0, 20.9, 21.1), late_in_time=True)
    assert predict(case, EARLY).plan == 20.2 and predict(case, EARLY).drift == 8
    last3 = predict(case, SHIPPED_LAST3)       # last 3: 21.0 20.9 21.1 -> 21.0
    assert last3.applied and last3.plan == 21.0 and last3.drift == 0
    full = predict(case, SHIPPED_FULL)         # Hampel median 21.1, sigma_hat r1(1.4826*0.2)=0.3
    assert full.applied and full.plan == 21.1 and full.drift == -1
    late = predict(Case(**{**case.__dict__, "late_in_time": False}), SHIPPED_LAST3)
    assert not late.applied and late.plan == 20.2


def test_complete_paired_set_matches_plan():
    cases, excluded = complete_paired_set()
    assert len(cases) == 135 and len({c.session for c in cases}) == 38
    assert excluded == [("S39", "A1")]
    assert sum(c.fire_kind == "direct" for c in cases) == 132
    holdout = [c for c in cases if c.subset == "HOLDOUT"]
    assert len(holdout) == 129 and len({c.session for c in holdout}) == 36


def test_predict_with_correction_cap():
    case = Case("S01", "A0", "direct", actual=21.0,
                early_offsets=(20.1, 19.8, 20.4, 20.0, 19.9, 20.2, 20.3, 20.6),
                late_offsets=(23.0, 22.0, 21.0, 20.9, 21.1), late_in_time=True)
    inf = float("inf")
    assert Method("LASTN_CAP", n=3, s=15.0, c=inf).label == "LASTN_CAP(3, 15, inf)"
    assert predict(case, Method("LASTN_CAP", n=3, s=15.0, c=inf)).plan == 21.0   # = LASTN(3, 15)
    assert predict(case, Method("LASTN_CAP", n=3, s=15.0, c=0.8)).plan == 21.0   # |21.0 - 20.2| = 0.8
    capped = predict(case, Method("LASTN_CAP", n=3, s=15.0, c=0.5))
    assert not capped.applied and capped.plan == 20.2
