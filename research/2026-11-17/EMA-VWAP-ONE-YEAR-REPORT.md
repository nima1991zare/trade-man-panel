# EMA 9 + UTC Session VWAP: one-year research backtest

**Decision:** The specified baseline does not have a demonstrated profitable edge after assumed trading costs. Do not add it to the live agent. No live agent or panel files were changed.

## Data and test definition

- **Period:** 2025-11-01 00:00 through 2026-10-31 23:45 UTC (365 days). October 2025 supplied indicator warmup. Each symbol had exactly 35,040 test-period 15-minute candles with no timestamp gaps or invalid OHLC/zero-volume bars.
- **Market:** Binance USD-M USDT perpetual futures, not Nobitex. Candles and actual historical funding rates came from [Binance Public Data](https://github.com/binance/binance-public-data/blob/master/README.md) monthly archives. Results cannot be assumed to transfer to Nobitex prices, spread, fees, liquidity, funding, or allowed symbols.
- **Universe:** BTC, ETH, XRP, BNB, SOL, DOGE, TRX, ADA, HYPE, LINK: first ten non-stable assets in the [2025-10-01 market-cap snapshot](https://coinmarketcap.com/historical/20251001/), selected before the backtest year. Each symbol was tested **separately** from $10,000; returns are not a combined portfolio.
- **Core signal:** EMA(9) crossing UTC midnight-reset session VWAP of HLC3; signal candle closes beyond both, volume above 1.2 times the **previous** 20-candle average. Ignore a crossover on the first UTC session bar. Long/short mirror rules.
- **Execution:** signal at confirmed 15-minute close, entry at next open; last confirmed 3-left/3-right pivot with 0.2 ATR(14) stop buffer, maximum 3% stop, 2R target, stop priority when both stop and target appear inside one candle. No pyramiding. Daily halt after 2% drawdown or 3 consecutive losses; existing trades retain their bracket. Position quantity is the smaller of 0.5% account-equity risk divided by actual entry-to-stop distance and 5 times equity divided by entry price.
- **Costs:** assumed 0.05% commission on each entry and exit plus 0.05% adverse price slippage on each side. Historical exchange funding rates were charged/credited at settlement using the position notional approximated by the 15-minute open; funding intervals varied by symbol. These fees are scenario assumptions, not a claim about the user's account. [Binance explains funding direction and variable settlement intervals](https://www.binance.com/en/academy/articles/what-are-funding-rates-in-crypto-markets).

## Baseline result: fixed 2R exit, maximum 5x

| Coin | Net return | Trades | Win rate | Profit factor | Max drawdown | Final 20% return | Mean used leverage |
|---|---:|---:|---:|---:|---:|---:|---:|
| BTC | -10.14% | 198 | 35.9% | 0.86 | 19.0% | -3.34% | 0.57x |
| ETH | -12.58% | 228 | 34.2% | 0.84 | 16.3% | -3.42% | 0.47x |
| XRP | -20.70% | 223 | 31.4% | 0.74 | 22.2% | -5.06% | 0.48x |
| BNB | -26.44% | 212 | 29.7% | 0.65 | 31.6% | -0.01% | 0.59x |
| SOL | -24.72% | 255 | 30.2% | 0.71 | 27.2% | +0.11% | 0.42x |
| DOGE | -22.96% | 233 | 30.0% | 0.71 | 24.7% | -7.57% | 0.41x |
| TRX | -27.59% | 201 | 33.3% | 0.66 | 31.2% | -9.52% | 1.02x |
| ADA | -18.40% | 239 | 31.4% | 0.77 | 22.8% | -1.71% | 0.35x |
| HYPE | +4.80% | 194 | 38.1% | 1.07 | 6.6% | -0.97% | 0.30x |
| LINK | -7.50% | 209 | 34.9% | 0.89 | 14.5% | +4.05% | 0.39x |

There were 2,192 closed trades across ten **independent** tests; nine symbols lost money. HYPE's full-year gain had profit factor only 1.07 and a negative final 73-day result. No asset met the proposed profit-factor target of 1.5. **None produced 324%**. The 5x setting was a ceiling, not a requirement to use 5x on every order; most positions were smaller because the 0.5% risk cap bound first.

## Controlled alternatives

The following full-year figures are the arithmetic mean of ten separate account returns, **not** a tradable portfolio return. “Positive” is the number of symbols with a positive full-year return. Each experiment changed one rule relative to baseline.

| Rule | Mean return | Positive symbols | Total trades |
|---|---:|---:|---:|
| Baseline | -16.62% | 1/10 | 2,192 |
| EMA(9) early exit | -32.64% | 0/10 | 3,863 |
| VWAP early exit | -31.55% | 0/10 | 3,848 |
| Last completed 1H EMA(200) trend filter | -9.72% | 1/10 | 1,573 |
| Signal-candle range ≤ 2 ATR | -14.94% | 2/10 | 1,965 |
| Confirmed higher-high/higher-low structure filter | -9.20% | 0/10 | 826 |
| 1R target | -22.65% | 0/10 | 2,770 |
| 1.5R target | -20.13% | 0/10 | 2,457 |
| 2.5R target | -13.55% | 1/10 | 1,999 |
| 3R target | -13.55% | 2/10 | 1,897 |

Increasing exits and trade count with EMA/VWAP early exits made results worse after costs. The 1H and structure filters reduced average losses but did not create a reliable profitable strategy. These full-year alternatives were reviewed after the baseline, so their final-period figures must not be treated as independently selected out-of-sample proof.

## Train/validation sensitivity

The year was split chronologically: 219 training days (2025-11-01 to 2026-06-07), 73 validation days (2026-06-08 to 2026-08-19), and 73 final test days (2026-08-20 to 2026-10-31). Each slice starts a separate $10,000 account, with indicators warmed up on preceding data. One parameter at a time was changed on training and validation: EMA 8/10/12; volume multiplier 1.0/1.3/1.5/2.0; volume lookback 10/30/50; pivot length 2/4/5; ATR buffer 0.1/0.3/0.5; max stop 2%/4%; reward target 1/1.5/2.5/3R.

**No tested one-factor configuration had a positive mean return across the ten symbols in both training and validation.** The highest validation mean, a 2.0x volume threshold, remained -1.60% and had negative training mean (-5.87%). A more selective setting reduced losses by reducing trades; this is insufficient evidence of an edge. The final test was not used to pick a configuration. The [full sweep results](./ema-vwap-sweep.json) and [baseline/experiment results](./ema-vwap-results.json) preserve the per-symbol figures.

## Cost and execution sensitivity

Removing **all** assumed commission and slippage, but retaining funding, changed BTC from -10.14% to +16.76%, ETH from -12.58% to +7.42%, and HYPE from +4.80% to +17.33%. This shows the 15-minute signal is highly cost-sensitive, not that zero-cost trading is attainable. Raising slippage from 0.05% to 0.10% per side lowered BTC to -14.50% and HYPE to +1.18%.

Across the baseline, 402 of 2,192 trades lasted more than 24 hours, so the fixed stop/target rules do **not** reliably produce day trades. No forced daily close was added because the prompt did not specify one. Only three trades across all symbols had both stop and target inside a single 15-minute candle; they were scored as stops. There was no 5-minute reconstruction, order-book depth, mark-price liquidation simulation, symbol quantity/tick rounding, or exchange-specific margin tier model. Large gaps can exceed planned 0.5% risk. Daily Sharpe/Sortino figures in the JSON are approximate because the engine records one mark per day; do not use them as acceptance evidence.

## Recommendation and files

Do **not** deploy this version or select HYPE solely from its positive full-year result. HYPE failed the final test, and selecting it after seeing all ten results would introduce selection bias. A next research iteration should seek entry signals with larger expected movement relative to round-trip costs, include realistic Nobitex-specific fee/slippage and execution data when available, and test a clearly specified time exit if day trading is required. Keep any future candidate separate from the current live strategy until it survives an untouched period and paper trading.

The complete independent [backtest engine](./ema_vwap_backtest.py), [one-factor sweep](./ema_vwap_sweep.py), and [research Pine v6 strategy](./ema9_utc_vwap_strategy.pine) are in this folder. The Pine code has **not** been compiled or cross-checked in TradingView, and TradingView's strategy engine does not include the external funding adjustment used here. It should therefore not be presented as an exact replication of the Python figures.
