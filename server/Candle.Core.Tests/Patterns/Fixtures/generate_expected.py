"""Writes the figures that the reference detector (figures.py, detecter_toutes) finds in each fixture.

    python generate_expected.py C:/code/perso/trading/figures.py

ChartPatternDetectorTests checks that the C# port finds exactly the same ones. Run again after changing
a fixture or the reference.
"""
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np

spec = importlib.util.spec_from_file_location("figures", sys.argv[1])
figures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(figures)

# Settings of the ProRealTime indicator in weekly; lookback None = the whole series.
CASES = {"all": dict(lookback=None), "lookback520": dict(lookback=520), "zz10": dict(lookback=None, seuil=0.10)}


def plain(value):
    if isinstance(value, dict):
        return {k: plain(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [plain(v) for v in value]
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.floating):
        return float(value)
    return value


here = Path(__file__).parent
for fixture in sorted(here.glob("*.json")):
    if fixture.name.endswith(".expected.json"):
        continue
    bars = np.array(json.loads(fixture.read_text(encoding="utf-8"))["bars"], dtype=float)
    h, l, c = bars[:, 2], bars[:, 3], bars[:, 4]
    expected = {name: plain(figures.detecter_toutes(h, l, c, **args)) for name, args in CASES.items()}
    fixture.with_suffix(".expected.json").write_text(json.dumps(expected, ensure_ascii=False, indent=1), encoding="utf-8")
    print(fixture.stem, {name: len(found) for name, found in expected.items()})
