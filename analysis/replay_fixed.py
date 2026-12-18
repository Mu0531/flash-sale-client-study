"""Analysis B of analysis/cv_plan.md with the corrected rules (E1, E2) -> results/fixed/.

Run from anywhere:  python analysis/replay_fixed.py
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "src"), str(ROOT / "analysis")]

import shipped  # noqa: E402
from estimators import FIXED  # noqa: E402
from replay import complete_paired_set  # noqa: E402

OUT = ROOT / "results" / "fixed"


def main() -> None:
    cases, excluded = complete_paired_set()  # the sample is defined with the original rules
    shipped.run(cases, FIXED, "corrected", OUT)
    print(f"cases={len(cases)} sessions={len({c.session for c in cases})} excluded={len(excluded)} -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
