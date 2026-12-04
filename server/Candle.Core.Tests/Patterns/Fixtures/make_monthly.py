"""Writes monthly series (*_1mo.json) from the weekly ones: the app has no monthly bars, but the detector has
monthly settings. Each month opens with its first week and closes with its last."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

here = Path(__file__).parent
for name in ["MC-PA", "FCHI", "AAPL"]:
    weekly = json.loads((here / f"{name}_1w.json").read_text(encoding="utf-8"))
    months = {}
    for time, open_, high, low, close in weekly["bars"]:
        # Bars are stamped at midnight on the exchange's clock: their day is taken 12 hours later in UTC.
        day = datetime.fromtimestamp(time, timezone.utc) + timedelta(hours=12)
        month = months.setdefault((day.year, day.month), [time, open_, high, low, close])
        month[2], month[3], month[4] = max(month[2], high), min(month[3], low), close
    bars = list(months.values())
    (here / f"{name}_1mo.json").write_text(
        json.dumps({"symbol": weekly["symbol"], "interval": "1mo", "bars": bars}, separators=(",", ":")), encoding="utf-8")
    print(name, len(bars), "months")
