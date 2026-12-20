# Best positive historical candidate: ETH 8-hour trend with ATR trailing stop

This is the first researched separate rule that returned a net gain in **two consecutive independent one-year ETH backtests**, after the assumed execution costs and historical funding. It is a **historically positive candidate**, not proof of future profitability or a recommendation to change the live agent.

## Fixed rule

- Binance ETHUSDT USD-M perpetual, 8-hour candles, long and short.
- Calculate EMA(10), EMA(50), and ATR(14) from closed 8-hour bars. Enter at the next bar's open when EMA10 is above EMA50, EMA10 is rising, and close is above EMA50; short for the opposite conditions.
- Initial stop is 3 × ATR below/above the actual entry. Trail the stop only after a completed candle; never widen it. Exit at the next bar open if EMA10 crosses back across EMA50. No fixed take-profit; a trend can run.
- Size to at most 0.5% planned account equity loss at the initial stop, subject to a 5x notional ceiling and an 8% maximum stop distance. One position at a time. No new entries after the 2% daily loss or three-loss daily halt. No averaging down.
- Assumed 0.05% commission **plus** 0.05% adverse price slippage on both entry and exit. Actual historical Binance funding applied at 8-hour settlement boundaries, using bar-open notional as an approximation. Start each independent year with $10,000.

## Results

| Period (UTC) | Net return | Net dollars on $10k | Trades | Win rate | Profit factor | Max marked drawdown | Average used leverage |
|---|---:|---:|---:|---:|---:|---:|---:|
| 2024-11-01–2025-10-31 | +0.85% | +$85 | 20 | 20.0% | 1.19 | 2.91% | 0.066x |
| 2025-11-01–2026-10-31 | +8.69% | +$869 | 23 | 47.8% | 3.68 | 1.71% | 0.082x |

The second year was positive in each chronological slice: +4.87% training (13 trades), +1.65% validation (8), and +1.24% final test (4). The earlier year was less consistent: -0.37% training, +2.20% validation, and -0.95% final test. Compounding the two separate full-year returns would be +9.62% across 24 months. That is a hypothetical linked calculation, not a separately simulated continuous account.

Doubling **both** assumed commission and slippage to 0.10% per side still gave +0.59% in the earlier year and +8.28% in the later year. The 5x setting was a ceiling; the ATR stop and 0.5% risk rule resulted in average notional exposure well below 1x. The low drawdown partly reflects this low exposure. It is incorrect to describe this result as trading at 5x on every order.

## Selection and execution limits

ETH and the exit rule were identified after examining multiple strategies and coins in the later year. The earlier year was then checked without changing the rule, but this **does not** remove selection bias or provide a prospective forward record. Only 43 trades across two years are available; four of them were in the later final-test slice. A small number of large trend wins drives the result. The older year's final slice lost money. Results are from Binance, **not Nobitex**, so Nobitex prices, fees, spread, eligible leverage, margin interest, and fill quality could change them.

The simulation uses OHLC bars, scores a stop touched within a bar as filled at the stop (or worse at a gap), and updates the trailing stop only after bar close. It does not model order-book depth, quantity rounding, liquidation/mark-price rules, or intrabar drawdown between closes. The prior-year archive had four zero-volume 15-minute candles in October 2024 warmup only; the full test year passed candle continuity and positive-volume checks. The year-long data contains 35,040 valid test candles and 1,095 historical funding events for ETH in each year. [Binance describes its public archive here](https://github.com/binance/binance-public-data/blob/master/README.md).

The [8-hour and other trend trial results](./trend-following-results.json), [earlier ETH result](./eth-prior-trend-results.json), [backtest code](./trend_following_trials.py), and [prior-year runner](./eth_prior_trend.py) are saved in this folder. Do not activate this rule live based on these historical results alone; use a separate paper period with recorded fills and Nobitex-specific costs first.
