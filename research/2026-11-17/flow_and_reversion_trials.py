"""One-year, costed proxy-flow and Bollinger trials; no live integration."""
import json
from pathlib import Path

import ema_vwap_backtest as bt

OUT = Path(__file__).with_name("flow-and-reversion-results.json")
CUT1 = bt.START + (bt.END - bt.START) * 6 // 10
CUT2 = bt.START + (bt.END - bt.START) * 8 // 10
IDEAS = {
    "taker_flow_trend": {"style": "flow_trend", "vol_multiple": 1.0},
    "taker_flow_breakout": {"style": "flow_breakout", "vol_multiple": 1.2},
    "bollinger_trend_reversion": {"style": "bb_reversion", "vol_multiple": 1.0},
}

results = {key: {"full_year": {}, "train": {}, "validation": {}, "test": {}} for key in IDEAS}
for symbol in bt.SYMBOLS:
    bars, funding = bt.load(symbol)
    ft = bt.features(bars, flow=bt.load_flow(symbol, bars))
    for name, variant in IDEAS.items():
        results[name]["full_year"][symbol] = bt.backtest(bars, funding, ft, variant)
        for label, period in (("train", (bt.START, CUT1)), ("validation", (CUT1, CUT2)), ("test", (CUT2, bt.END))):
            results[name][label][symbol] = bt.backtest(bars, funding, ft, variant, period)
    print(symbol, flush=True)
    OUT.write_text(json.dumps(results, indent=2), encoding="utf-8")
print("Saved", OUT)
