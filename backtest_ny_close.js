/** Standalone 5-minute research backtest. Never places orders or writes the DB.
 *  node backtest_ny_close.js BTCUSDT 30
 *  node backtest_ny_close.js --file candles.json
 */
'use strict';
const fs = require('node:fs');
const { replay, BAR } = require('./strategy_ny_close');
const BASE = process.env.NOBITEX_BASE || 'https://apiv2.nobitex.ir';

async function fetchHistory(symbol, days) {
  if (!/^[A-Z0-9_]+USDT$/.test(symbol)) throw new Error('Expected a Nobitex USDT symbol');
  const end = Math.floor(Date.now() / 300_000) * 300;
  const start = end - days * 86_400;
  const bars = new Map();
  // Stay below the UDF per-request candle limit. All timestamps are UTC seconds.
  for (let from = start; from < end; from += 450 * 300) {
    const to = Math.min(end, from + 449 * 300);
    const url = `${BASE}/market/udf/history?symbol=${symbol}&resolution=5&from=${from}&to=${to}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`Nobitex HTTP ${res.status}`);
    const j = await res.json();
    if (j.s === 'no_data') continue;
    if (j.s !== 'ok' || !Array.isArray(j.t)) throw new Error(`Bad Nobitex reply: ${j.s || 'missing candles'}`);
    for (let i = 0; i < j.t.length; i++) {
      const b = { t: j.t[i] * 1000, o: +j.o[i], h: +j.h[i], l: +j.l[i], c: +j.c[i], v: +(j.v?.[i] || 0) };
      if (b.t < end * 1000) bars.set(b.t, b);
    }
  }
  return [...bars.values()].sort((a, b) => a.t - b.t);
}

function summary(trades) {
  const n = trades.length, wins = trades.filter(t => t.pct > 0).length;
  return { trades: n, wins, winRate: n ? wins / n : null,
    averagePct: n ? trades.reduce((s, t) => s + t.pct, 0) / n * 100 : null,
    averageR: n ? trades.reduce((s, t) => s + t.r, 0) / n : null,
    bySide: Object.fromEntries(['buy', 'sell'].map(side => [side, trades.filter(t => t.side === side).length])) };
}

async function main() {
  const file = process.argv[2] === '--file';
  const symbol = file ? 'file' : String(process.argv[2] || 'BTCUSDT').toUpperCase();
  const days = Number(process.argv[3] || 30);
  if (!file && (!Number.isInteger(days) || days < 2 || days > 90)) throw new Error('Days must be 2–90');
  const bars = file ? JSON.parse(fs.readFileSync(process.argv[3], 'utf8')) : await fetchHistory(symbol, days);
  if (!Array.isArray(bars) || bars.some((b, i) => i && b.t - bars[i - 1].t < BAR))
    throw new Error('Expected ordered 5-minute OHLC candles with millisecond timestamps');
  const trades = replay(bars);
  process.stdout.write(JSON.stringify({ strategy: 'ny-close', mode: 'research-only', symbol,
    bars: bars.length, from: bars[0]?.t || null, to: bars.at(-1)?.t || null,
    ...summary(trades), trades }, null, 2) + '\n');
}
if (require.main === module) main().catch(e => { process.stderr.write(`${e.message}\n`); process.exitCode = 1; });
module.exports = { fetchHistory, summary };
