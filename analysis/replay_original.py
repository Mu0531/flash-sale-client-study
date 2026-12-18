"""Analyses A and B of analysis/cv_plan.md with the original rules -> results/original/.

Run from anywhere:  python analysis/replay_original.py
"""

from __future__ import annotations

import sys
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "analysis")]

import shipped  # noqa: E402
from dataset import load_outcomes  # noqa: E402
from estimators import ORIGINAL  # noqa: E402
from replay import FIT_SESSIONS, compare, complete_paired_set, ms, pval, to_tenths  # noqa: E402

OUT = ROOT / "results" / "original"

# Original record: version notes of the original client (12 account-sessions, 4 sessions).
RECORD_MEAN = {"full5": "3.38", "last3": "2.28"}
RECORD_COUNTS = (5, 2, 5)          # better / worse / tied, LASTN(3, 15) vs FULL(5)
RECORD_WORSE_EACH_TENTHS = 1       # each worse case +0.1 ms
RECORD_MAX_TENTHS = {"full5": 97, "last3": 98}
RECORD_S38_FULL5 = {"A0": -2, "A1": 79, "A2": -24}   # tenths of a ms
TOLERANCE_TENTHS = 5               # +-0.5 ms, truth reconstruction accuracy


def _sum_range_tenths(mean_text: str, n: int) -> tuple[int, int]:
    """Possible sums (tenths) of n values on the 0.1 grid whose mean rounds to mean_text."""
    m, half = Decimal(mean_text), Decimal("0.005")
    lo, hi = (m - half) * n * 10, (m + half) * n * 10       # [lo, hi)
    lo_i = int(lo) if lo == int(lo) else int(lo) + 1
    hi_i = int(hi) - 1 if hi == int(hi) else int(hi)
    return lo_i, hi_i


def analysis_a(cases, pred) -> str:
    fit = [i for i, c in enumerate(cases) if c.session in FIT_SESSIONS]
    lines = ["# Partial reproduction of the original record (original rules)", "",
             "See analysis/cv_plan.md, Analysis A. The original record covers 12 account-sessions",
             "in 4 sessions; 6 of them are in the surviving logs (sessions S37 and S38). Values in ms.",
             "These 6 account-sessions are in-sample: the 15 ms spread gate was fit on the 12.", "",
             "| session | account | fire_kind | actual | early plan | FULL(5) plan | applied | FULL(5) drift "
             "| LASTN(3, 15) plan | applied | LASTN(3, 15) drift | \\|drift\\| change |",
             "|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for i in fit:
        c, f, t = cases[i], pred["full5"][i], pred["last3"][i]
        d = abs(t.drift) - abs(f.drift)
        verdict = "tied" if d == 0 else ("better" if d < 0 else "worse") + f" ({'+' if d > 0 else ''}{ms(d)})"
        lines.append(f"| {c.session} | {c.account} | {c.fire_kind} | {c.actual:.1f} | {f.early:.1f} "
                     f"| {f.plan:.1f} | {int(f.applied)} | {ms(f.drift)} | {t.plan:.1f} | {int(t.applied)} "
                     f"| {ms(t.drift)} | {verdict} |")

    full = [pred["full5"][i].drift for i in fit]
    last = [pred["last3"][i].drift for i in fit]
    r = compare(last, full, [cases[i].session for i in fit])
    sum_full, sum_last = sum(abs(x) for x in full), sum(abs(x) for x in last)
    max_full, max_last = max(abs(x) for x in full), max(abs(x) for x in last)
    worse_d = [abs(a) - abs(b) for a, b in zip(last, full) if abs(a) > abs(b)]

    lines += ["", "## Paired comparison LASTN(3, 15) vs FULL(5) on these 6", "",
              f"- better / worse / tied: {r.better} / {r.worse} / {r.tied} "
              f"(band 0.5 ms: {r.better_band} / {r.worse_band} / {r.tied_band}); sign test p = {pval(r.p_sign)}",
              f"- mean |drift|: FULL(5) {ms(Fraction(sum_full, len(fit)), 2)}"
              f" -> LASTN(3, 15) {ms(Fraction(sum_last, len(fit)), 2)}",
              f"- max |drift|: FULL(5) {ms(max_full)} -> LASTN(3, 15) {ms(max_last)}", ""]

    lines += ["## Check 1: FULL(5) drifts of S38 against the record", "",
              "| account | record | replay | difference | within +-0.5 ms |", "|---|---|---|---|---|"]
    s38 = {cases[i].account: pred["full5"][i].drift for i in fit if cases[i].session == "S38"}
    ok_ordered = True
    for acc, rec in RECORD_S38_FULL5.items():
        got = s38.get(acc)
        diff = None if got is None else got - rec
        ok = diff is not None and abs(diff) <= TOLERANCE_TENTHS
        ok_ordered &= ok
        lines.append(f"| {acc} | {ms(rec)} | {'' if got is None else ms(got)} | "
                     f"{'' if diff is None else ms(diff)} | {'yes' if ok else 'NO'} |")
    unordered = sorted(s38.values()), sorted(RECORD_S38_FULL5.values())
    ok_unordered = len(unordered[0]) == len(unordered[1]) and all(
        abs(a - b) <= TOLERANCE_TENTHS for a, b in zip(*unordered))
    lines += ["", f"Result: {'agrees in account order' if ok_ordered else ('agrees only as unordered values' if ok_unordered else 'DOES NOT AGREE')}.", ""]

    rb, rw, rt = RECORD_COUNTS
    lines += ["## Check 2: compatibility with the 12-account aggregates of the record", "",
              "| item | record (12) | these 6 | compatible |", "|---|---|---|---|",
              f"| better / worse / tied | {rb} / {rw} / {rt} | {r.better} / {r.worse} / {r.tied} | "
              f"{'yes' if (r.better <= rb and r.worse <= rw and r.tied <= rt) else 'NO'} |",
              f"| each worse case | +0.1 | {', '.join('+' + ms(x) for x in worse_d) or 'none'} | "
              f"{'yes' if all(x == RECORD_WORSE_EACH_TENTHS for x in worse_d) else 'NO'} |"]
    for key, label in (("full5", "FULL(5)"), ("last3", "LASTN(3, 15)")):
        mx = max_full if key == "full5" else max_last
        rec = RECORD_MAX_TENTHS[key]
        lines.append(f"| max \\|drift\\| {label} | {ms(rec)} | {ms(mx)} | "
                     f"{'yes' if mx <= rec else 'NO'}{' (attained here)' if mx == rec else ' (not attained here)'} |")
    for key, label, s in (("full5", "FULL(5)", sum_full), ("last3", "LASTN(3, 15)", sum_last)):
        lo, hi = _sum_range_tenths(RECORD_MEAN[key], 12)
        rem_lo, rem_hi = lo - s, hi - s
        cap = 6 * RECORD_MAX_TENTHS[key]
        feasible = rem_hi >= 0 and rem_lo <= cap
        lines.append(f"| sum \\|drift\\| {label} | {ms(lo)} to {ms(hi)} (from mean {RECORD_MEAN[key]}) "
                     f"| {ms(s)}; the other 6 would sum to {ms(max(rem_lo, 0))} to {ms(rem_hi)} | "
                     f"{'yes' if feasible else 'NO'} |")
    lines += ["", "The 12-account means and counts themselves cannot be recomputed: original analysis",
              "record, only partially reproducible from the surviving logs (6 of 12). Values of the",
              "record that belong to sessions missing from the surviving logs (a -8 ms drift of one",
              "account; send errors of 0.40 to 0.70 ms) are not reproducible."]
    return "\n".join(lines) + "\n"


def diagnostic_check1(cases, pred) -> str:
    """Not pre-registered: added after Check 1 failed, by decision of the author."""
    outcomes = load_outcomes()
    lines = ["", "## Diagnostic for Check 1 (not pre-registered)", "",
             "Added after Check 1 failed, by decision of the author; it does not change the result of",
             "Check 1. Three definitions of the FULL(5) drift of S38, computed from data/",
             "(`actual_offset_ms`, `clock_correction_ms`, FULL(5) plan). Values in ms.", "",
             "| account | record | (1) actual - plan, pre-registered | (2) (1) without the clock correction "
             "| (3) (2) - 0.5 |", "|---|---|---|---|---|"]
    resid = {1: [], 2: [], 3: []}
    pair_2 = {}
    for i, c in enumerate(cases):
        if c.session != "S38":
            continue
        corr = to_tenths(outcomes[(c.session, c.account)].clock_correction)
        d1 = pred["full5"][i].drift
        d2, d3 = d1 - corr, d1 - corr - 5
        rec = RECORD_S38_FULL5[c.account]
        for k, v in ((1, d1), (2, d2), (3, d3)):
            resid[k].append(v - rec)
        pair_2[c.account] = (d2, pred["last3"][i].drift - corr)
        lines.append(f"| {c.account} | {ms(rec)} | {ms(d1)} | {ms(d2)} | {ms(d3)} |")
    sign = lambda v: ("+" if v > 0 else "") + ms(v)
    lines += ["", "Residuals, definition minus record (A0 / A1 / A2): " + "; ".join(
        f"({k}) {' / '.join(sign(v) for v in resid[k])}" for k in (1, 2, 3)) + ".", "",
        "- The record's values equal definition (3) for A0 and A2: a decomposition of the landing",
        "  time that leaves out the clock correction and counts the 0.5 ms send compensation as drift.",
        "- For A1, (3) is 0.5 ms below the record. In the record itself, the components it lists for",
        "  A1 add up to 0.5 ms more than the landing time it states (original record; not",
        "  reproducible from data/).",
        "- Definition (1) is the client's own offset definition (server receive timestamp minus local",
        "  send time); the clock correction is needed because the two times are logged on different",
        "  axes (data/SCHEMA.md). Under (1), S38 A1 has FULL(5) and LASTN(3, 15) drifts of "
        f"{ms(pred_pair(cases, pred, 'S38', 'A1')[0])} and {ms(pred_pair(cases, pred, 'S38', 'A1')[1])} ms,",
        "  the maximum pair reported by the record's back-test; under (2) the pair would be "
        f"{ms(pair_2['A1'][0])} and {ms(pair_2['A1'][1])} ms.",
        "- Check 1 therefore stays \"does not agree\" under the pre-registered definition; the",
        "  disagreement is explained by a different drift definition in that part of the record."]
    return "\n".join(lines) + "\n"


def pred_pair(cases, pred, session, account):
    i = next(j for j, c in enumerate(cases) if (c.session, c.account) == (session, account))
    return pred["full5"][i].drift, pred["last3"][i].drift


def main() -> None:
    cases, excluded = complete_paired_set()
    pred = shipped.run(cases, ORIGINAL, "original", OUT)
    (OUT / "r1_partial.md").write_text(analysis_a(cases, pred) + diagnostic_check1(cases, pred),
                                       encoding="utf-8")
    print(f"cases={len(cases)} sessions={len({c.session for c in cases})} excluded={len(excluded)} -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
