# Research-only decisions for 65 Nobitex USDT 5x buy-enabled markets

This list does not change the running agent. “Keep” means retain the existing live watchlist pending further evidence; “exclude” means remain outside that watchlist. The current live liquidity guard can still skip a kept market. Profit/drawdown deltas compare adding an excluded coin, or removing an existing coin, against the current eight-market portfolio over the cached one-year split. Positive profit delta favors the trial; positive drawdown delta means more risk. These are model results, not forecasts.

| Market | Decision | Older profit Δ | Recent profit Δ | Older DD Δ | Recent DD Δ | Signals | Current static gate | Reason |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 100K_FLOKIUSDT | EXCLUDE FROM LIVE | +65.08% | +0% | +0 pp | +0 pp | 12 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| 1B_BABYDOGEUSDT | EXCLUDE FROM LIVE | +25.69% | +10.97% | +0 pp | +0 pp | 4 | fail | Only four signals; current volume and spread fail live gates. |
| 1K_SHIBUSDT | EXCLUDE FROM LIVE | -50.58% | +0% | +1.88 pp | +0 pp | 5 | pass | Adding it increased modeled drawdown in at least one segment. |
| 1M_PEPEUSDT | EXCLUDE FROM LIVE | +0% | +12.43% | +0 pp | +0 pp | 5 | pass | Adding it did not improve modeled profit in both segments. |
| AAVEUSDT | EXCLUDE FROM LIVE | +25.96% | +0.46% | +0 pp | +0 pp | 8 | pass | Recent gain, but older three-year portfolio return and drawdown worsened. |
| ADAUSDT | KEEP (current; no confirmed removal) | -12.57% | -13.95% | +0 pp | +0 pp | 6 | pass | Removing it lowers profit in at least one tested segment; no stable removal case. |
| API3USDT | EXCLUDE FROM LIVE | +230.71% | +64.41% | +5.11 pp | +12.59 pp | 61 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| APTUSDT | EXCLUDE FROM LIVE | +51.68% | -49.91% | +0 pp | +22.45 pp | 9 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| ARBUSDT | EXCLUDE FROM LIVE | +37.82% | -107.16% | +0 pp | +42.44 pp | 11 | pass | Adding it increased modeled drawdown in at least one segment. |
| ASTERUSDT | EXCLUDE FROM LIVE | +14.15% | +0% | +0 pp | +0 pp | 4 | pass | Adding it did not improve modeled profit in both segments. |
| ATOMUSDT | EXCLUDE FROM LIVE | -28.87% | +10.35% | +0 pp | +0 pp | 7 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| AUSDT | EXCLUDE FROM LIVE | -48.82% | +50.59% | +11.14 pp | +0 pp | 32 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| AVAXUSDT | EXCLUDE FROM LIVE | -14.54% | +14.47% | +0 pp | +0 pp | 7 | pass | Adding it did not improve modeled profit in both segments. |
| AXSUSDT | EXCLUDE FROM LIVE | -224.83% | -50.53% | +39.12 pp | +20.61 pp | 28 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| BANKUSDT | EXCLUDE FROM LIVE | +0% | +3.64% | +0 pp | +0 pp | 2 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| BCHUSDT | EXCLUDE FROM LIVE | -10.32% | -43.32% | +1.11 pp | +1.17 pp | 9 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| BICOUSDT | EXCLUDE FROM LIVE | -198.73% | +427.15% | +42.85 pp | +0 pp | 83 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| BNBUSDT | EXCLUDE FROM LIVE | +4.48% | +0% | +0 pp | +0 pp | 4 | pass | Adding it did not improve modeled profit in both segments. |
| BTCUSDT | EXCLUDE FROM LIVE | -0.38% | +1.86% | +0 pp | +0 pp | 9 | pass | Adding it did not improve modeled profit in both segments. |
| CAKEUSDT | EXCLUDE FROM LIVE | -18.29% | -44.14% | +0 pp | +24.39 pp | 12 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| CHZUSDT | EXCLUDE FROM LIVE | +54.26% | -6.52% | +0 pp | +0 pp | 7 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| CRVUSDT | EXCLUDE FROM LIVE | +107.58% | -15.12% | +0 pp | +5.87 pp | 19 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| CVXUSDT | EXCLUDE FROM LIVE | +19.12% | -0.28% | +0 pp | +6.91 pp | 39 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| DASHUSDT | EXCLUDE FROM LIVE | +10.36% | -106.84% | +0 pp | +39.51 pp | 15 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| DEXEUSDT | EXCLUDE FROM LIVE | +57.29% | +25% | +16.05 pp | +0 pp | 42 | pass | Adding it increased modeled drawdown in at least one segment. |
| DOGEUSDT | EXCLUDE FROM LIVE | -85.12% | +0% | +6.55 pp | +0 pp | 6 | pass | Adding it increased modeled drawdown in at least one segment. |
| DOGSUSDT | EXCLUDE FROM LIVE | -182.38% | -55.99% | +30.69 pp | +28.53 pp | 7 | pass | Adding it increased modeled drawdown in at least one segment. |
| DOTUSDT | KEEP (current; no confirmed removal) | -4.58% | +20.74% | +0 pp | +0 pp | 2 | fail | Removing it lowers profit in at least one tested segment; no stable removal case. |
| DYDXUSDT | EXCLUDE FROM LIVE | -18.1% | +16.13% | +0 pp | +0 pp | 13 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| ENAUSDT | EXCLUDE FROM LIVE | +35.97% | +8.31% | +4.17 pp | +0 pp | 11 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| ENSUSDT | EXCLUDE FROM LIVE | -145.74% | +30.42% | +9.02 pp | +21.45 pp | 92 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| ETCUSDT | EXCLUDE FROM LIVE | +5.2% | -12.43% | +0 pp | +4.62 pp | 20 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| ETHUSDT | KEEP (current; no confirmed removal) | -31.27% | -0.37% | +0 pp | +0 pp | 13 | pass | Three-year removal helps; latest one-year removal hurts both tested segments. |
| FILUSDT | EXCLUDE FROM LIVE | -14.06% | -51.7% | +0 pp | +23.36 pp | 6 | pass | Adding it increased modeled drawdown in at least one segment. |
| GMTUSDT | EXCLUDE FROM LIVE | -51.79% | -54.61% | +1.94 pp | +10.47 pp | 28 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| GRAMUSDT | KEEP (current; no confirmed removal) | -60.15% | +14.41% | +0 pp | -1.8 pp | 9 | pass | Removing it lowers profit in at least one tested segment; no stable removal case. |
| HBARUSDT | EXCLUDE FROM LIVE | -23.25% | +33.55% | +0 pp | +0 pp | 10 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| HMSTRUSDT | EXCLUDE FROM LIVE | -223.33% | -15.95% | +35.52 pp | +0 pp | 13 | pass | Adding it increased modeled drawdown in at least one segment. |
| HYPEUSDT | EXCLUDE FROM LIVE | +171.78% | +0% | +0 pp | +0 pp | 10 | pass | Adding it did not improve modeled profit in both segments. |
| LDOUSDT | EXCLUDE FROM LIVE | -43.47% | +7.97% | +0.16 pp | +7.93 pp | 28 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| LINKUSDT | EXCLUDE FROM LIVE | +6.28% | +0% | +0 pp | +0 pp | 8 | pass | Adding it did not improve modeled profit in both segments. |
| LTCUSDT | EXCLUDE FROM LIVE | +2.43% | +0% | +0 pp | +0 pp | 2 | pass | Adding it did not improve modeled profit in both segments. |
| MAGICUSDT | EXCLUDE FROM LIVE | +148.21% | +77.49% | -2.28 pp | +0 pp | 29 | fail | Profitable model, but current volume and spread fail live gates. |
| NEARUSDT | EXCLUDE FROM LIVE | -42.22% | +48.38% | +1.36 pp | +0 pp | 11 | pass | Adding it increased modeled drawdown in at least one segment. |
| NOTUSDT | EXCLUDE FROM LIVE | +24.46% | +12.54% | +0 pp | +0 pp | 8 | fail | Only eight signals; current volume fails live gate. |
| ONDOUSDT | EXCLUDE FROM LIVE | +106.23% | -14.93% | +0 pp | +7.92 pp | 15 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| PENDLEUSDT | EXCLUDE FROM LIVE | +166.17% | +67.96% | +7.33 pp | +0 pp | 79 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| POLUSDT | EXCLUDE FROM LIVE | -3.49% | +14.13% | +0 pp | +0 pp | 7 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| PUMPUSDT | EXCLUDE FROM LIVE | +105.27% | -55.32% | +0 pp | +26.59 pp | 9 | pass | Adding it increased modeled drawdown in at least one segment. |
| RENDERUSDT | EXCLUDE FROM LIVE | -0.59% | +12.72% | +0 pp | +0 pp | 12 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| SKYUSDT | EXCLUDE FROM LIVE | -150.19% | -82.42% | +18.52 pp | +29.64 pp | 99 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| SLPUSDT | EXCLUDE FROM LIVE | +5.47% | -33.93% | +0 pp | +1.74 pp | 33 | pass | Adding it increased modeled drawdown in at least one segment. |
| SOLUSDT | KEEP (current; no confirmed removal) | +29.66% | +4.54% | +0 pp | +0 pp | 15 | pass | Recent removal helps, but older three-year removal sharply worsens return and drawdown. |
| SUIUSDT | EXCLUDE FROM LIVE; PAPER CANDIDATE | +19.53% | +16.32% | +0 pp | +0 pp | 6 | fail | Only one pre-2026 signal; spread crossed the 0.5% gate during checks. Paper candidate. |
| SUSDT | EXCLUDE FROM LIVE | -66% | -9.45% | +0 pp | +8.23 pp | 11 | pass | Adding it increased modeled drawdown in at least one segment. |
| TRXUSDT | EXCLUDE FROM LIVE | -55.47% | -4.61% | +9.91 pp | +3.47 pp | 5 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| TUSDT | EXCLUDE FROM LIVE | +6.41% | +37.52% | +3.12 pp | +5.99 pp | 91 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| UNIUSDT | EXCLUDE FROM LIVE | +30.36% | -49.03% | +0 pp | +21.68 pp | 9 | pass | Adding it increased modeled drawdown in at least one segment. |
| WLDUSDT | EXCLUDE FROM LIVE | -104.29% | +65.15% | +21.29 pp | +0 pp | 13 | pass | Adding it increased modeled drawdown in at least one segment. |
| WUSDT | EXCLUDE FROM LIVE | +489.94% | +72.22% | +0 pp | +9.53 pp | 89 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |
| XAUTUSDT | EXCLUDE FROM LIVE | +0% | -14.13% | +0 pp | +0 pp | 3 | pass | Adding it did not improve modeled profit in both segments. |
| XLMUSDT | KEEP (current; no confirmed removal) | -86.85% | +0% | +0 pp | +0 pp | 7 | pass | Removing it lowers profit in at least one tested segment; no stable removal case. |
| XRPUSDT | KEEP (current; no confirmed removal) | -55.7% | +0% | +0 pp | +0 pp | 5 | pass | Removing it lowers profit in at least one tested segment; no stable removal case. |
| ZECUSDT | KEEP (current; no confirmed removal) | +105% | -43.79% | -41.84 pp | +0 pp | 16 | pass | 2026 removal cuts drawdown, but older three-year removal sharply cuts profit and trades. |
| ZRXUSDT | EXCLUDE FROM LIVE | +9.69% | +53.87% | +1.44 pp | +4.88 pp | 108 | fail | Current volume/spread gate fails; historical result cannot justify live entry. |

Current static gate is volume ≥10,000 USDT and spread ≤0.5% at one snapshot; it excludes account borrowing limits, position-size/volume share, and future market changes. Older and recent one-year slices start independently at 74 USDT; they must not be added together. Review `long-review.json` for the multi-year removal tests.
