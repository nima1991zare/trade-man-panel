# Separate strategy search — 17 November 2026

No live agent files, settings, watchlist, or service were changed. `alternative-strategies.js` reads cached public Nobitex 1h candles and scores each candidate as a **separate** strategy with the existing one-position wallet model. Closed-bar signals enter at the next bar's open; stop counts first if stop and target touch in one bar. The comparison starts each period at 74 USDT and includes 0.13% fees per side and modeled margin interest. Historical spread, order depth, live safety gates, and actual fill quality are absent.

The candidates were chosen as simple trend ideas, not because a paper proves they work on Nobitex. General [time-series momentum research](https://www.sciencedirect.com/science/article/pii/S0304405X11002613) is motivation to test, not evidence of this implementation's profitability. [Cryptocurrency technical-rule research](https://www.sciencedirect.com/science/article/pii/S1042443122000816) also studies how transaction costs affect results.

| Separate strategy, 5x | Older through 2025 | 2026 through 14 Nov | Decision |
| --- | --- | --- | --- |
| Current Dip + Rally Short reference | 146 trades, +6,358%, 39% max drawdown | 52 trades, +269%, 54% drawdown | Reference, historical only |
| 20-hour high breakout in EMA200/EMA1200 uptrend, RSI 55–75; TP 2 ATR, SL 2 ATR, max 48h | 138 taken trades, −99%, 99% drawdown | 207 taken trades, −99%, 100% drawdown | Reject |
| EMA50 reclaim in uptrend, RSI 45–65; TP 1.5 ATR, SL 2 ATR, max 36h | 149 taken trades, −99%, 99% drawdown | 94 taken trades, −99%, 99% drawdown | Reject |

The result is not just a 5x problem. At **1x**, the breakout lost 81% in the older period and 44% in 2026; the EMA50 reclaim lost 91% and 71%. Their extra signals were mostly costly. Details for 1x, 2x, 3x, and 5x are in `alternative-strategies.json`.

The current strategy's 2026 3x run returned +178% with 35% modeled drawdown, compared with +269% and 54% drawdown at 5x. Lower leverage reduced risk but did not increase modeled profit or trade count. This is a risk tradeoff, not a recommendation to change live settings.

**Conclusion:** neither tested separate strategy meets the owner's more-trades-and-more-profit requirement. Do not add either to the main Backtest page, Paper Lab, or live agent. The existing separate 5-minute New York close idea still lacks a comparable multi-coin, whole-wallet validation and should remain research-only. Any further candidate needs a fixed rule, Nobitex history, realistic costs, older-period selection, and a prospective paper test; repeated tuning on the same 2026 history would overfit it.
