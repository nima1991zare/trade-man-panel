# Trade Man ? Nobitex trading panel

A self-hosted trading panel for the Nobitex exchange with an automated paper + live margin agent and a Python machine-learning helper that learns from backtests and closed trades.

> Not financial advice ? trading with leverage can lose more than expected. Past backtest results do not promise future profit. Run in paper mode first and keep API keys in `.env` (never committed).

## What it does

- One panel for several Nobitex accounts ? wallets, open orders, live prices, alerts and notifications.
- Agent scans the watchlist on 1-hour candles and trades one setup at a time in paper or live margin mode using identical rules.
- Logistic-regression exit-profile model trained on replayed history and closed trades; stays watch-only until it beats a simple base rate on unseen trades.
- Backtest page, risk controls, Docker support and Telegram alerts.

## Run locally

```bash
npm install
cp .env.example .env   # fill your own keys
node server.js         # http://localhost:3000
```

Node.js 20+ recommended. SQLite state stays in local `data/`.

## Structure

- `server.js`, `agent.js`, `agent_service.js`, `backtest.js`, `strategy_*.js` ? backend, agent, backtests and strategies
- `public/` ? dashboard UI
- `trademan/` ? Python ML helper
- `research/` ? strategy research notes and scripts

Part of the Nima portfolio: https://nimabuild.podu.dev/

---

### Built by Nima Zare

**Nima Zare** — Full-Stack Developer & Product Builder · Shiraz, Iran · remote worldwide

- Portfolio: [nimabuild.podu.dev](https://nimabuild.podu.dev/)
- GitHub: [@nima1991zare](https://github.com/nima1991zare)
- LinkedIn: [nima-zare-dev](https://www.linkedin.com/in/nima-zare-dev/)
- Email: nima1991zare@gmail.com
