"""One-factor-at-a-time training/validation sensitivity; never selects on test."""
import json
from pathlib import Path

import ema_vwap_backtest as bt

OUT = Path(__file__).with_name("ema-vwap-sweep.json")
cut1 = bt.START + (bt.END - bt.START) * 6 // 10
cut2 = bt.START + (bt.END - bt.START) * 8 // 10
variants = {"baseline": ({}, {})}
for n in (8, 10, 12):
    variants[f"ema_{n}"] = ({"ema_len": n}, {})
for n in (1.0, 1.3, 1.5, 2.0):
    variants[f"vol_multiple_{n}"] = ({}, {"vol_multiple": n})
for n in (10, 30, 50):
    variants[f"volume_lookback_{n}"] = ({"vol_len": n}, {})
for n in (2, 4, 5):
    variants[f"pivot_{n}"] = ({"pivot_len": n}, {})
for n in (0.1, 0.3, 0.5):
    variants[f"atr_buffer_{n}"] = ({}, {"atr_buffer": n})
for n in (0.02, 0.04):
    variants[f"max_stop_{n}"] = ({}, {"max_stop": n})
for n in (1, 1.5, 2.5, 3):
    variants[f"rr_{n}"] = ({}, {"rr": n})

results = {name: {"train": {}, "validation": {}} for name in variants}
for symbol in bt.SYMBOLS:
    bars, funding = bt.load(symbol)
    feature_cache = {}
    for name, (fpar, vpar) in variants.items():
        key = tuple(sorted(fpar.items()))
        if key not in feature_cache:
            feature_cache[key] = bt.features(bars, **fpar)
        ft = feature_cache[key]
        results[name]["train"][symbol] = bt.backtest(bars, funding, ft, vpar, (bt.START, cut1))["return_pct"]
        results[name]["validation"][symbol] = bt.backtest(bars, funding, ft, vpar, (cut1, cut2))["return_pct"]
    print(symbol, flush=True)
    OUT.write_text(json.dumps(results, indent=2), encoding="utf-8")

print("Saved", OUT)
