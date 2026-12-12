"""Writes the weekly bars, with volume, that BreakoutsTests reads: python make_breakouts_fixture.py GLE.PA

Weekly bars from Yahoo, adjusted like the app's, up to the end of May 2025."""
import json
import sys
from pathlib import Path

import yfinance as yf

symbol = sys.argv[1]
data = yf.Ticker(symbol).history(start="2015-01-01", end="2025-06-01", interval="1wk", auto_adjust=True)
bars = [[int(t.timestamp()), round(r.Open, 4), round(r.High, 4), round(r.Low, 4), round(r.Close, 4), int(r.Volume)]
        for t, r in data.iterrows()]
path = Path(__file__).parent / f"{symbol.replace('.', '-')}_1w.json"
path.write_text(json.dumps({"symbol": symbol, "interval": "1w", "bars": bars}, separators=(",", ":")), encoding="utf-8")
print(path.name, len(bars), "weeks")
