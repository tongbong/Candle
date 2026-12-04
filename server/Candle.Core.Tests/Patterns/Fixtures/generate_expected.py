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

# Each series is read with the calibrated settings of its unit (figures.py PROFILS), over the whole series, over
# the bars the ProRealTime indicator analyses, and with a wider zigzag.
UNITS = {"1d": "J", "1w": "S", "1mo": "M"}
INDICATOR_LOOKBACK = {"J": 1000, "S": 520, "M": 520}
WIDER_ZIGZAG = {"J": 0.07, "S": 0.10, "M": 0.20}


def cases(unit):
    return {"all": dict(lookback=None), "lookback": dict(lookback=INDICATOR_LOOKBACK[unit]),
            "zigzag": dict(lookback=None, seuil=WIDER_ZIGZAG[unit])}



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
    series = json.loads(fixture.read_text(encoding="utf-8"))
    unit = UNITS[series["interval"]]
    bars = np.array(series["bars"], dtype=float)
    h, l, c = bars[:, 2], bars[:, 3], bars[:, 4]
    expected = {name: plain(figures.detecter_toutes(h, l, c, unite=unit, **args)) for name, args in cases(unit).items()}
    fixture.with_suffix(".expected.json").write_text(json.dumps(expected, ensure_ascii=False, indent=1), encoding="utf-8")
    print(fixture.stem, {name: len(found) for name, found in expected.items()})
