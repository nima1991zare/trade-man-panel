# Search for more profitable trades at lower risk

**Status:** No tested separate candidate has yet demonstrated the combination of more trades, positive net profit, and lower drawdown. Keep the live agent unchanged.

This follows the [one-year EMA/VWAP baseline](./EMA-VWAP-ONE-YEAR-REPORT.md). I tested three new 15-minute entry ideas and a slower trend-breakout idea on 1-hour and 4-hour candles. They were separate strategies, not additions to the existing live agent. Data, per-trade risk, funding, next-bar entry, commission, slippage, and daily trading halt are described in the baseline report. Results below are the arithmetic mean of ten separate $10,000 symbol accounts, not a single portfolio return. The periods are Nov 2025–Jun 2026 training and Jun–Aug 2026 validation. The final Aug–Oct 2026 period was not used to choose these candidates.

The 15m VWAP reclaim kept the confirmed swing stop and 3% maximum stop distance. The 15m breakout and RSI ideas used 1.5 ATR stops with the same 3% maximum. The 1h/4h breakouts used 1.5 ATR stops and a 5% maximum distance; all retained 0.5% planned account risk and the 5x notional ceiling. Funding events within a 4h bar were summed at the bar boundary, so the 4h funding timing is approximate.

| Separate entry strategy | Training mean | Training trades | Validation mean | Validation trades | Positive symbols in validation |
|---|---:|---:|---:|---:|---:|
| EMA9/VWAP crossover baseline | -9.19% | 1,360 | -5.67% | 398 | 2/10 |
| 15m price reclaim of session VWAP, 1h EMA200 trend | -21.12% | 1,829 | -12.97% | 619 | 0/10 |
| 15m 20-bar breakout, 1h trend | -54.27% | 5,024 | -27.60% | 1,621 | 0/10 |
| 15m RSI(2) rebound in 1h trend | -42.32% | 2,982 | -22.01% | 1,067 | 0/10 |
| 1h 20-bar breakout above/below EMA200 | -5.71% | 1,819 | -6.12% | 592 | 3/10 |
| 4h 20-bar breakout above/below EMA200 | -1.31% | 427 | -0.84% | 122 | 4/10 |

The 15m candidates gave more trades but substantially larger losses. Slower breakouts reduced losses but also reduced opportunities, and their mean validation returns remained negative. Those results do not justify adding any candidate to backtest menus, paper mode, or live trading. Detailed per-symbol metrics are in [15m trials](./separate-strategy-trials.json) and [1h/4h trials](./slower-breakout-trials.json). The reproducible scripts are [15m trials](./separate_strategy_trials.py) and [slower trials](./slower_breakout_trials.py).

## Concrete next research path

The dominant obstacle is execution cost. The baseline assumed 0.05% commission **plus** 0.05% adverse slippage on each side. Removing both made BTC change from -10.14% to +16.76% and HYPE from +4.80% to +17.33% for the full year; that zero-cost scenario is **not** an achievable result. More frequent market entries compound the same drag.

A measurable next candidate is a **cost-aware passive pullback strategy**: use a confirmed 1h trend and 15m pullback signal, submit a post-only limit order near the bid for longs or ask for shorts, cancel after one or two bars, and enter only when the planned reward exceeds at least three times the estimated complete round-trip cost. Keep the 0.5% risk cap and 5x maximum, plus a portfolio cap for correlated coins. Record every signal, posted order, cancellation, fill, adverse move, fee, funding payment, and missed trade. A limit touched by an OHLC candle must **not** count as filled without queue/quote evidence. Test this in a paper order book simulator using actual Nobitex quotes and fee schedule; then require a forward paper sample with positive net expectancy, lower max drawdown than the current reference, and higher executed trade count before considering it for live use. This is a research proposal, **not a verified profitable strategy**.

Historical 15m candles cannot prove maker fill probability or adverse selection. [TradingView Bar Magnifier](https://www.tradingview.com/support/solutions/43000669285-what-is-bar-magnifier-backtesting-mode/) can improve intrabar price-path assumptions but does not supply order-book queue positions. The current Nobitex research baseline also showed that two earlier 1h breakout/reclaim ideas failed after costs; see [previous separate-strategy tests](./ALTERNATIVES.md). Do not increase leverage to compensate for the observed losses: it increases both upside and drawdown without creating an entry edge.
