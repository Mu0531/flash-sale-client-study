"""Load the published CSV files in data/ (see data/SCHEMA.md)."""

from __future__ import annotations

import csv
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

DATA_DIR = Path(__file__).resolve().parents[1] / "data"

Key = tuple[str, str]  # (session, account): one account-session


def _float(s: str) -> Optional[float]:
    return float(s) if s != "" else None


def _int(s: str) -> Optional[int]:
    return int(s) if s != "" else None


def _flag(s: str) -> Optional[bool]:
    if s == "":
        return None
    if s not in ("0", "1"):
        raise ValueError(f"expected 0/1, got {s!r}")
    return s == "1"


def _rows(name: str, data_dir: Path) -> list[dict[str, str]]:
    with open(data_dir / name, encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


@dataclass(frozen=True)
class Batch:
    """One probe batch: the logged offsets plus the values the client logged for it."""

    session: str
    account: str
    batch: str                       # "early" | "late"
    offsets: tuple[float, ...]       # logged probe offsets in wire order (probes.csv)
    rec_median_all: Optional[float]
    rec_estimate: Optional[float]
    rec_sigma_hat: Optional[float]
    rec_inliers: Optional[int]
    rec_outliers: Optional[int]
    rec_spread: Optional[float]
    rec_plan_offset: Optional[float]
    rec_tail_used: Optional[bool]
    rec_tail_estimate: Optional[float]
    rec_tail_spread: Optional[float]
    rec_full_hampel_estimate: Optional[float]
    accepted: bool
    reason_class: Optional[str]
    late_in_time: Optional[bool]
    late_in_time_source: Optional[str]
    version: Optional[str]

    @property
    def key(self) -> Key:
        return (self.session, self.account)


@dataclass(frozen=True)
class Outcome:
    """The measured first shot of one account-session (outcomes.csv)."""

    session: str
    account: str
    fire_kind: str                   # "direct" | "probe_triggered"
    planned_offset: Optional[float]
    actual_offset: Optional[float]
    send_error: Optional[float]
    target_stamp: Optional[float]
    early_estimate: Optional[float]
    late_applied: Optional[bool]
    version: Optional[str]
    clock_correction: Optional[float]  # probe_triggered only

    @property
    def key(self) -> Key:
        return (self.session, self.account)


@dataclass(frozen=True)
class Attempt:
    """One request around the open (attempts.csv)."""

    session: str
    account: str
    shop: Optional[str]
    stage_class: str                 # "first" | "retry" | "precheck"
    landing_rel_open: Optional[float]
    send_rel_open: Optional[float]
    decision_cost: Optional[float]
    outcome: str


def load_probe_offsets(data_dir: Path = DATA_DIR) -> dict[tuple[str, str, str], tuple[float, ...]]:
    """Offsets per (session, account, batch), ordered by ``seq``."""
    grouped: dict[tuple[str, str, str], list[tuple[int, float]]] = defaultdict(list)
    for r in _rows("probes.csv", data_dir):
        grouped[(r["session"], r["account"], r["batch"])].append((int(r["seq"]), float(r["offset_ms"])))
    out = {}
    for k, items in grouped.items():
        items.sort()
        seqs = [s for s, _ in items]
        if len(set(seqs)) != len(seqs):
            raise ValueError(f"duplicate seq in {k}")
        out[k] = tuple(o for _, o in items)
    return out


def load_batches(data_dir: Path = DATA_DIR) -> dict[tuple[str, str, str], Batch]:
    """All batches keyed by (session, account, batch)."""
    offsets = load_probe_offsets(data_dir)
    out = {}
    for r in _rows("batches.csv", data_dir):
        k = (r["session"], r["account"], r["batch"])
        offs = offsets.get(k, ())
        if len(offs) != int(r["n_samples"]):
            raise ValueError(f"{k}: {len(offs)} probes in probes.csv, n_samples={r['n_samples']}")
        out[k] = Batch(
            session=r["session"], account=r["account"], batch=r["batch"], offsets=offs,
            rec_median_all=_float(r["rec_median_all_ms"]),
            rec_estimate=_float(r["rec_estimate_ms"]),
            rec_sigma_hat=_float(r["rec_sigma_hat_ms"]),
            rec_inliers=_int(r["rec_inliers"]),
            rec_outliers=_int(r["rec_outliers"]),
            rec_spread=_float(r["rec_spread_ms"]),
            rec_plan_offset=_float(r["rec_plan_offset_ms"]),
            rec_tail_used=_flag(r["rec_tail_used"]),
            rec_tail_estimate=_float(r["rec_tail_estimate_ms"]),
            rec_tail_spread=_float(r["rec_tail_spread_ms"]),
            rec_full_hampel_estimate=_float(r["rec_full_hampel_estimate_ms"]),
            accepted=bool(_flag(r["accepted"])),
            reason_class=r["reason_class"] or None,
            late_in_time=_flag(r["late_in_time"]),
            late_in_time_source=r["late_in_time_source"] or None,
            version=r["version"] or None,
        )
    stray = set(offsets) - set(out)
    if stray:
        raise ValueError(f"probes without a batch row: {sorted(stray)[:3]}")
    return out


def load_outcomes(data_dir: Path = DATA_DIR) -> dict[Key, Outcome]:
    """First-shot outcomes keyed by (session, account)."""
    out = {}
    for r in _rows("outcomes.csv", data_dir):
        o = Outcome(
            session=r["session"], account=r["account"], fire_kind=r["fire_kind"],
            planned_offset=_float(r["planned_offset_ms"]),
            actual_offset=_float(r["actual_offset_ms"]),
            send_error=_float(r["send_error_ms"]),
            target_stamp=_float(r["target_stamp_ms"]),
            early_estimate=_float(r["early_estimate_ms"]),
            late_applied=_flag(r["late_applied"]),
            version=r["version"] or None,
            clock_correction=_float(r["clock_correction_ms"]),
        )
        if o.key in out:
            raise ValueError(f"duplicate outcome {o.key}")
        out[o.key] = o
    return out


def load_attempts(data_dir: Path = DATA_DIR) -> list[Attempt]:
    """Requests around the open, in file order."""
    return [Attempt(session=r["session"], account=r["account"], shop=r["shop"] or None,
                    stage_class=r["stage_class"],
                    landing_rel_open=_float(r["landing_rel_open_ms"]),
                    send_rel_open=_float(r["send_rel_open_ms"]),
                    decision_cost=_float(r["decision_cost_ms"]), outcome=r["outcome"])
            for r in _rows("attempts.csv", data_dir)]
