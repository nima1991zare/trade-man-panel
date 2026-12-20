"""Fixed 8h ETH trend rule on the independent Nov 2024–Oct 2025 year."""
import json
from datetime import datetime, timezone
from pathlib import Path

import ema_vwap_backtest as bt
from trend_following_trials import aggregate, run

bt.ROOT = Path.home() / "AppData/Local/Temp/eth-trend-binance-202411-202510"
bt.START = int(datetime(2024, 11, 1, tzinfo=timezone.utc).timestamp() * 1000)
bt.END = int(datetime(2025, 11, 1, tzinfo=timezone.utc).timestamp() * 1000)
cut1 = bt.START + (bt.END-bt.START)*6//10
cut2 = bt.START + (bt.END-bt.START)*8//10
source, fund = bt.load("ETH")
bars, funding = aggregate(source, fund, 32)
results = {label: run(bars, funding, fast=10, slow=50, stop_atr=3.0, period=period, slope_exit=False)
           for label, period in (("train",(bt.START,cut1)),("validation",(cut1,cut2)),
                                 ("test",(cut2,bt.END)),("full_year",(bt.START,bt.END)))}
results["bar_count"] = len(source)
results["funding_count"] = len(fund)
out = Path(__file__).with_name("eth-prior-trend-results.json")
out.write_text(json.dumps(results,indent=2),encoding="utf-8")
print(json.dumps(results,indent=2))
