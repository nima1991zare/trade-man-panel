"""Predeclared separate 15-minute ideas, evaluated on train/validation first."""
import json
from pathlib import Path

import ema_vwap_backtest as bt

OUT = Path(__file__).with_name("separate-strategy-trials.json")
CUT1 = bt.START + (bt.END - bt.START) * 6 // 10
CUT2 = bt.START + (bt.END - bt.START) * 8 // 10
IDEAS = {
    "vwap_price_reclaim": {"style": "vwap_reclaim", "trend": True},
    "donchian20_trend_breakout": {"style": "breakout20"},
    "rsi2_trend_rebound": {"style": "rsi2_rebound"},
}

results = {key: {"train": {}, "validation": {}} for key in IDEAS}
for symbol in bt.SYMBOLS:
    bars, funding = bt.load(symbol)
    ft = bt.features(bars)
    for name, variant in IDEAS.items():
        results[name]["train"][symbol] = bt.backtest(bars, funding, ft, variant, (bt.START, CUT1))
        results[name]["validation"][symbol] = bt.backtest(bars, funding, ft, variant, (CUT1, CUT2))
    print(symbol, flush=True)
    OUT.write_text(json.dumps(results, indent=2), encoding="utf-8")
print("Saved", OUT)
