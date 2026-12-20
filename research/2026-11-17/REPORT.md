# Trade Man research review — 17 November 2026

## Safety and scope

No live strategy code, live settings, watchlist setting, account, position, or running service was changed. These scripts read cached public Nobitex candles and public market data. They do not import `server.js` or use account credentials. External Python packages were installed in an isolated temporary environment only.

The owner chose **separate selectable strategies** for future research. The SMC FVG trial was run both standalone and alongside the existing rules to answer whether it should be independent or additive; neither tested version passed. `COIN-DECISIONS.md` contains an explicit research-only keep/exclude decision for all 65 eligible markets. The 57 excluded markets were already outside the live eight-coin watchlist; this review did not remove anything from live settings.

This is a research backtest, **not** a replication of every live condition. It uses the current dip entry and Rally Short rules, the existing one-position whole-wallet model, 5x selected leverage (Panic Dip capped at 2x), 0.13% fee per side, and margin interest. It omits live spread/volume gating over history, order book depth, actual fill slippage, the daily stop, kill switch, Trade Man's trained exit selection/veto, outages, and liquidation fills. The cached 1h candle set ends 14 November 2026 21:30 UTC. It is not an untouched holdout because coin ideas have previously been inspected on part of this history.

## External repositories, tested one at a time

1. [tvdatafeed](https://github.com/rongardF/tvdatafeed): installed in an isolated environment. An unauthenticated 100-bar ETHUSDT 1h request returned **0 Nobitex bars** and **100 Binance bars**. It therefore supplied no matching Nobitex data for a strategy comparison. Binance candles would introduce a data/execution mismatch. No backtest or live integration recommended.
2. [ta4j](https://github.com/ta4j/ta4j): reviewed its current Java backtesting/indicator API. The installed Java is 11; the current ta4j README requires Java 25+. It is a framework, not an entry rule; it cannot by itself add profitable trades. No runtime integration or claimed profit test.
3. [smart-money-concepts](https://github.com/joshyattridge/smart-money-concepts): installed and ran on all eight watchlist markets. Its FVG calculation uses candle `i+1` to label candle `i`; this trial made the signal available only at `i+1` close, then entered at `i+2` open. The added long rule required an uptrend and RSI below 40, 50, or 60 and used the current TP 1/SL 4 ATR exit. The RSI 40 add-on raised trades **53 → 57** but lowered return **+317% → +249%**. RSI 50 raised trades **53 → 103** but returned **−85%** with **97%** maximum drawdown. RSI 60 was worse. **Reject these FVG variants**. This does not prove every SMC rule is bad; it rejects only these explicit trials.

## Current margin market and coin comparison

The public Nobitex margin list had **65 USDT markets** with buy enabled and max leverage at least 5x when checked. IRT markets are outside this agent's USDT margin-wallet scope. At the separate current market-stats snapshot, **30/65** passed the static volume ≥10,000 USDT and spread ≤0.5% gates; position-size share and account borrowing limits were not checked. This can change at any time.

The current watchlist is ETH, GRAM, DOT, XRP, XLM, ADA, SOL, ZEC. On the cached one-year replay, it took **53 trades**, returned **+317%**, and had **54.48%** maximum drawdown from 74 USDT. Using all 65 eligible coins took **427 trades** but returned **−61%** with **99.94%** drawdown. More eligible coins did not mean more safe profit.

| Trial against current eight | Older period through 2025 | 2026 through cached end | Decision |
| --- | --- | --- | --- |
| Current eight | 146 trades, +6,358%, 39.15% drawdown | 52 trades, +269%, 54.48% drawdown | Reference only; historical compounding is not a forecast |
| Remove SOL | 127, +2,534%, 45.25% | 48, +331%, 54.48% | **Keep SOL**: removal damages older period and cuts trades |
| Add AAVE | 154, +3,460%, 44.99% | 55, +308%, 54.48% | Reject: older period worse |
| Add SUI | 146, +6,711%, 39.15% | 55, +337%, 54.48% | Research candidate only: listed history starts Aug 2025, very few earlier trades, live spread crossed the 0.5% gate during checks |
| Add MAGIC, one-year only | 56 older and 23 newer trades; both periods improved | — | Reject for live: current volume below 10,000 USDT and spread above 0.5% |

Leave-one-out results are in `long-review.json` and `coin-review.json`. No existing coin passed a stable, convincing removal test across the longer and recent windows. ETH removal helped the older multi-year replay but hurt both parts of the latest one-year replay and reduced trade count. ZEC removal sharply reduced 2026 drawdown but cut older multi-year profit and trades. These conflicting results are insufficient for an automatic live removal.

## Recommendation

Keep the live agent and its watchlist unchanged. Keep SUI as a **backtest/paper candidate only** until it gathers a larger forward sample with the live liquidity gate. Reject the tested SMC FVG add-ons. Revisit coin selection using a prospective period and exchange-realistic costs before proposing a live change; no historical result can guarantee more profit or lower risk.

## Reproduce

`node research/2026-11-17/coin-review.js`

`node research/2026-11-17/long-review.js`

`PYTHONIOENCODING=utf-8 <isolated-python> research/2026-11-17/trial-packages.py smc`

`node research/2026-11-17/smc-trial.js`

The scripts require the public candle cache from the 15 November research run. No real order endpoint is called.
