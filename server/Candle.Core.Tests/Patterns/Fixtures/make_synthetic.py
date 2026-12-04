"""Writes synthetic_ascending_triangle.json: flat highs, rising lows, then a breakout (no real series in the
fixtures has an ascending triangle). Closes follow straight lines between the turning points."""
import json
from pathlib import Path

# (bar, close): rise to a first high, then highs at 100 / 99.9 / 99.8 and lows at 80 / 85 / 90, then the breakout.
turns = [(0, 85), (6, 100), (12, 80), (18, 99.9), (24, 85), (30, 99.8), (36, 90), (46, 112), (60, 108)]
start = 1704067200  # Monday 1 January 2024
bars, previous = [], turns[0][1]
for (b0, c0), (b1, c1) in zip(turns, turns[1:]):
    for b in range(b0, b1):
        close = c0 + (c1 - c0) * (b - b0) / (b1 - b0)
        bars.append([start + 7 * 86400 * b, round(previous, 6), round(max(previous, close) * 1.002, 6),
                     round(min(previous, close) * 0.998, 6), round(close, 6)])
        previous = close
Path(__file__).with_name("synthetic_ascending_triangle.json").write_text(
    json.dumps({"symbol": "SYNTH", "interval": "1w", "bars": bars}, separators=(",", ":")), encoding="utf-8")
print(len(bars), "bars")
