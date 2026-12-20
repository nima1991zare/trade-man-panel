"""Publish read-only research figures for the Backtest comparison panel."""
import json
from datetime import datetime, timezone
from pathlib import Path

import ema_vwap_backtest as bt

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
trend_new = json.loads((HERE / "trend-following-results.json").read_text(encoding="utf-8"))["8h_10_50_3atr_cross_exit"]["full_year"]["ETH"]
trend_old = json.loads((HERE / "eth-prior-trend-results.json").read_text(encoding="utf-8"))["full_year"]
vwap_new = json.loads((HERE / "ema-vwap-results.json").read_text(encoding="utf-8"))["symbols"]["ETH"]["tests"]["baseline"]

bt.ROOT = Path.home() / "AppData/Local/Temp/eth-trend-binance-202411-202510"
bt.START = int(datetime(2024, 11, 1, tzinfo=timezone.utc).timestamp() * 1000)
bt.END = int(datetime(2025, 11, 1, tzinfo=timezone.utc).timestamp() * 1000)
bars, funding = bt.load("ETH")
vwap_old = bt.backtest(bars, funding, bt.features(bars), period=(bt.START, bt.END))

def fields(x):
    return {"returnPct": round(x["return_pct"], 3), "trades": x["trades"],
            "winRate": round(x["win_rate"], 2),
            "profitFactor": round(x["profit_factor"], 3) if x["profit_factor"] is not None else None,
            "maxDrawdownPct": round(x["max_drawdown_pct"], 3),
            "avgUsedLeverage": round(x.get("avg_used_leverage", x.get("avg_leverage") or 0), 3),
            "commissionUsdt": round(x["commission"], 2),
            "slippageUsdt": round(x["slippage"], 2),
            "fundingUsdt": round(x["funding"], 2)}

payload = {"title": "ETH 8h Trend vs EMA 9 + Session VWAP", "venue": "Binance ETHUSDT USD-M perpetual",
           "startUsdt": 10000, "maxLeverage": 5, "riskPct": 0.5,
           "feePerSidePct": 0.05, "slippagePerSidePct": 0.05,
           "periods": [
               {"key": "2024-2025", "label": "Nov 2024 – Oct 2025", "trend": fields(trend_old), "emaVwap": fields(vwap_old)},
               {"key": "2025-2026", "label": "Nov 2025 – Oct 2026", "trend": fields(trend_new), "emaVwap": fields(vwap_new)},
           ],
           "notes": ["Historical research only. No connection to live or paper trading.",
                     "The main Backtest above uses Nobitex Dip rules and different market data; its returns are not directly comparable to this Binance ETH study.",
                     "5x is a ceiling; both strategies size to 0.5% planned account risk.",
                     "Trend: 8h EMA10/EMA50 with 3 ATR trailing stop. EMA/VWAP: 15m crossover, swing stop, fixed 2R target.",
                     "Includes modeled commission, slippage and historical Binance funding. No order-book fill or liquidation simulation."]}

out = ROOT / "public/research/eth-trend-comparison.json"
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(payload, indent=2), encoding="utf-8")
print(out)
