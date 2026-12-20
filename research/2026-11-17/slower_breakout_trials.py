"""Separately test 1h and 4h Donchian/EMA200 trend continuation."""
import json
from pathlib import Path

import ema_vwap_backtest as bt

OUT = Path(__file__).with_name("slower-breakout-trials.json")
CUT1 = bt.START + (bt.END - bt.START) * 6 // 10
CUT2 = bt.START + (bt.END - bt.START) * 8 // 10


def aggregate(bars, funding, multiple):
    result = []
    for i in range(0, len(bars), multiple):
        chunk = bars[i:i + multiple]
        if len(chunk) != multiple:
            break
        result.append((chunk[0][0], chunk[0][1], max(x[2] for x in chunk),
                       min(x[3] for x in chunk), chunk[-1][4], sum(x[5] for x in chunk)))
    width = multiple * 900000
    mapped = {}
    for t, rate in funding.items():
        key = t - t % width
        mapped[key] = mapped.get(key, 0) + rate
    return result, mapped


results = {"one_hour": {"train": {}, "validation": {}}, "four_hour": {"train": {}, "validation": {}}}
for symbol in bt.SYMBOLS:
    original, fund = bt.load(symbol)
    for name, multiple in (("one_hour", 4), ("four_hour", 16)):
        bars, funding = aggregate(original, fund, multiple)
        ft = bt.features(bars)
        variant = {"style": "slow_breakout", "max_stop": 0.05}
        results[name]["train"][symbol] = bt.backtest(bars, funding, ft, variant, (bt.START, CUT1))
        results[name]["validation"][symbol] = bt.backtest(bars, funding, ft, variant, (CUT1, CUT2))
    print(symbol, flush=True)
    OUT.write_text(json.dumps(results, indent=2), encoding="utf-8")
print("Saved", OUT)
