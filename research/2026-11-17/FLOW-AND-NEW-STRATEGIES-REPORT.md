# Order-flow proxy and additional strategies: one-year backtests

**Decision:** None of the three new rules improved both trade count and profit. All ten individual symbol tests lost money for every new rule after modeled costs. No live agent or panel changes were made.

## What was tested

The [microstructure paper](https://arxiv.org/abs/2602.00776) uses high-frequency L2 order-book and trade features plus a trained model and explicit maker/taker execution. **This is not an exact replication.** The available complete one-year Binance Vision 15-minute archive contains aggressive-buyer quote volume and total quote volume, which permit a bar-level **taker-flow proxy**: aggressive-buyer share = taker-buy quote volume / total quote volume. It does not contain bid/ask depth, spread, queue position, or 1-second book changes. A [free historical L2 provider](https://www.cryptohftdata.com/docs/rest-orderbook) was identified and an accessible sample file checked, but that file alone is 22.2 MB for one BTC hour and 5.2 MB for one LINK hour. A credible multi-coin, year-long replay of the paper's model and execution is not established by this proxy test.

The three **predefined, distinct** rules were:

1. **Taker-flow trend:** on a closed 15m candle, long when aggressive-buyer share ≥60%, close > EMA9, and the last complete 1h close is above 1h EMA200; short for ≤40% and opposite conditions. Current volume must exceed its previous 20-bar mean.
2. **Taker-flow breakout:** same 60%/40% imbalance and 1h trend, but require the close beyond the prior 20-bar high/low and volume >1.2 times the previous 20-bar mean.
3. **Bollinger trend reversion:** 15m close beyond a 20-bar, two-standard-deviation band against the last complete 1h trend; volume above its prior 20-bar mean.

Each rule entered at the following 15m open, used a 1.5 ATR(14) stop, 2R target, maximum 3% stop distance, 0.5% planned account risk, 5x maximum notional, 2% UTC daily loss halt, and three-loss daily halt. The cost model was 0.05% commission and 0.05% adverse slippage **per side**, plus historical funding. These are Binance USDT perpetual results, not Nobitex. All strategies use 2025-11-01 through 2026-10-31 UTC with October 2025 warmup, the same ten historically selected assets, and separate $10,000 accounts. See the [baseline report](./EMA-VWAP-ONE-YEAR-REPORT.md) for data validation and full method.

## Full-year results

Mean return is the arithmetic mean of ten **separate** account returns; it is not a tradable portfolio return.

| Strategy | Mean return | Positive symbols | Total trades | Mean max drawdown |
|---|---:|---:|---:|---:|
| EMA9/VWAP baseline | -16.62% | 1/10 | 2,192 | 21.6% |
| Taker-flow trend | -75.89% | 0/10 | 8,777 | 76.7% |
| Taker-flow breakout | -56.43% | 0/10 | 4,680 | 57.8% |
| Bollinger trend reversion | -70.14% | 0/10 | 7,128 | 71.4% |

| Coin | Taker-flow trend | Taker-flow breakout | Bollinger reversion |
|---|---:|---:|---:|
| BTC | -89.57% | -72.77% | -79.77% |
| ETH | -74.50% | -53.81% | -73.83% |
| XRP | -67.89% | -49.16% | -69.50% |
| BNB | -87.15% | -69.33% | -72.26% |
| SOL | -73.57% | -45.01% | -69.39% |
| DOGE | -67.09% | -32.37% | -69.28% |
| TRX | -98.46% | -90.56% | -94.91% |
| ADA | -56.26% | -43.26% | -55.00% |
| HYPE | -72.15% | -56.20% | -51.00% |
| LINK | -72.21% | -51.78% | -66.49% |

The final chronological 20% also lost on **all ten assets** for each strategy: mean -25.34% for taker-flow trend, -15.80% for taker-flow breakout, and -23.59% for Bollinger reversion. No candidate merits promotion to paper or live mode from these results. The complete [per-symbol results](./flow-and-reversion-results.json) and [reproducible trial script](./flow_and_reversion_trials.py) are saved here. Earlier separate VWAP reclaim, RSI rebound, and 1h/4h breakout tests are in [the prior research report](./MORE-TRADES-RESEARCH.md); those also failed training and validation.

## What the backtest does and does not establish

The proxy tests reject **these specific candle-level rules** under the stated cost model. They do **not** reject all possible order-book strategies or reproduce the paper's trained model. Historical L2 snapshots plus trades, latency and queue-aware fill simulation, fees for the actual venue, multiple market regimes, and untouched forward evaluation would be required for that claim. More trading alone amplified modeled losses in all three rules. The current live agent should remain unchanged.
