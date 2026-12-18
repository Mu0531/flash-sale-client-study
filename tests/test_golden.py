"""Golden tests: re-compute every published batch from its probe offsets with the original
rules and compare with the values the original client logged for it.

Sources: data/probes.csv (inputs), data/batches.csv and data/outcomes.csv (logged values).
All published batches come from client versions 9.7.3 and later (rows with an unknown
version are 9.7.3 or later by date order), i.e. after the shared estimator was introduced
in 9.6.13, so a single rule set must reproduce all of them. Floating-point values are
compared exactly. Mismatches are reported grouped by client version.
"""

from collections import Counter

from dataset import load_attempts, load_batches, load_outcomes
from estimators import FULL_BATCH, LAST_THREE, early_plan, final_plan, late_refine, r1

BATCHES = load_batches()
OUTCOMES = load_outcomes()


class Checker:
    def __init__(self):
        self.mismatches = []
        self.checked = Counter()

    def eq(self, version, where, field, got, logged):
        """Compare one value; values the client did not log (None) are skipped."""
        if logged is None:
            return
        self.checked[field] += 1
        if got != logged:
            self.mismatches.append((version or "unknown", where, field, got, logged))

    def report(self):
        by = Counter((v, f) for v, _, f, _, _ in self.mismatches)
        lines = [f"{len(self.mismatches)} mismatches"]
        lines += [f"  version {v}, {f}: {n}" for (v, f), n in sorted(by.items())]
        lines += [f"  e.g. {w} {f}: got {g!r}, logged {e!r}"
                  for _, w, f, g, e in self.mismatches[:10]]
        return "\n".join(lines)


def late_config(b):
    """Last-N mode iff the client logged last-N fields (version 9.9.1 and later)."""
    return LAST_THREE if b.rec_tail_used is not None else FULL_BATCH


def test_early_batches_match_logged_values():
    c = Checker()
    early = [b for b in BATCHES.values() if b.batch == "early"]
    for b in early:
        res = early_plan(b.offsets)
        e, where = res.est, f"{b.session}/{b.account}/early"
        c.eq(b.version, where, "median_all", e.median_all, b.rec_median_all)
        c.eq(b.version, where, "estimate", e.estimate, b.rec_estimate)
        c.eq(b.version, where, "sigma_hat", e.sigma_hat, b.rec_sigma_hat)
        c.eq(b.version, where, "inliers", len(e.inliers), b.rec_inliers)
        c.eq(b.version, where, "outliers", e.outliers, b.rec_outliers)
        c.eq(b.version, where, "spread", e.spread, b.rec_spread)
        c.eq(b.version, where, "plan", res.plan, b.rec_plan_offset)
        c.eq(b.version, where, "decision", (res.accepted, res.reason), (b.accepted, b.reason_class))
    assert not c.mismatches, c.report()
    with_samples = sum(1 for b in early if b.offsets)
    assert c.checked["decision"] == len(early) > 0
    assert c.checked["estimate"] == c.checked["sigma_hat"] == with_samples > 0


def test_late_batches_match_logged_values():
    c = Checker()
    late = [b for b in BATCHES.values() if b.batch == "late"]
    for b in late:
        assert b.late_in_time is not None, f"{b.key}: in-time flag missing"
        res = late_refine(b.offsets, in_time=b.late_in_time, config=late_config(b))
        where = f"{b.session}/{b.account}/late"
        c.eq(b.version, where, "decision", (res.applied, res.reason), (b.accepted, b.reason_class))
        if b.accepted:  # value fields are logged for applied batches only
            c.eq(b.version, where, "new_plan", res.new_plan, b.rec_estimate)
            c.eq(b.version, where, "sigma_hat", res.full.sigma_hat, b.rec_sigma_hat)
            c.eq(b.version, where, "inliers", len(res.full.inliers), b.rec_inliers)
            c.eq(b.version, where, "outliers", res.full.outliers, b.rec_outliers)
            c.eq(b.version, where, "spread", res.full.spread, b.rec_spread)
        c.eq(b.version, where, "tail_used", res.tail_used, b.rec_tail_used)
        c.eq(b.version, where, "tail_estimate", res.tail_estimate, b.rec_tail_estimate)
        c.eq(b.version, where, "tail_spread", res.tail_spread, b.rec_tail_spread)
        c.eq(b.version, where, "full_hampel_estimate", res.full.estimate, b.rec_full_hampel_estimate)
    assert not c.mismatches, c.report()
    assert c.checked["decision"] == len(late) > 0
    assert c.checked["new_plan"] == sum(1 for b in late if b.accepted) > 0
    assert c.checked["tail_estimate"] == sum(1 for b in late if b.rec_tail_used is not None) > 0


def test_shot_plans_match_recomputed_plans():
    """The plan logged with each first shot equals the plan re-computed from its batches."""
    c = Checker()
    for key, o in OUTCOMES.items():
        eb, lb = BATCHES.get((*key, "early")), BATCHES.get((*key, "late"))
        early = early_plan(eb.offsets).plan if eb else None
        late = late_refine(lb.offsets, in_time=lb.late_in_time, config=late_config(lb)) if lb else None
        plan = final_plan(early, late)
        if plan is None:
            continue  # no estimate-based plan (no usable batch in the published logs)
        where = f"{key[0]}/{key[1]}/shot"
        c.eq(o.version, where, "planned_offset", plan, o.planned_offset)
        c.eq(o.version, where, "early_estimate", early, o.early_estimate)
        c.eq(o.version, where, "late_applied", None if late is None else late.applied, o.late_applied)
    assert not c.mismatches, c.report()
    assert c.checked["planned_offset"] > 0


def test_probe_triggered_truth_is_reconstructible():
    """actual_offset_ms of a probe_triggered row = landing - send + clock_correction_ms of the
    account's earliest pre-check in attempts.csv, rounded like the client (data/SCHEMA.md)."""
    attempts = load_attempts()
    checked = 0
    for o in OUTCOMES.values():
        if o.fire_kind != "probe_triggered":
            assert o.clock_correction is None
            continue
        pre = [a for a in attempts if (a.session, a.account) == o.key and a.stage_class == "precheck"
               and a.send_rel_open is not None and a.landing_rel_open is not None]
        first = min(pre, key=lambda a: a.send_rel_open)
        assert r1(first.landing_rel_open - first.send_rel_open + o.clock_correction) == o.actual_offset, o.key
        checked += 1
    assert checked == 4
