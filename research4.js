/**
 * Research harness #4 — read-only. Fair test of trend-continuation ideas with
 * NATIVE exits (no fixed R:R), because fixed TP/SL made every family negative.
 *
 *   node research4.js
 */
const fs = require('fs');
const path = require('path');
const agent = require('./agent');
const CACHE = process.env.RESEARCH_CACHE || 'C:/Users/nima1/AppData/Local/Temp/opencode/klines';
const COINS = (process.env.R_COINS || 'ETHUSDT,GRAMUSDT,DOTUSDT,XRPUSDT,XLMUSDT,ADAUSDT,SOLUSDT,ZECUSDT').split(',');
const DAYS = Number(process.env.R_DAYS || 1100);
const FEE = 0.0013, MARGIN_FEE_DAY = 0.0005, START = 10;

function ema(v, span) { const k = 2 / (span + 1); const o = new Array(v.length); let e = v[0]; for (let i = 0; i < v.length; i++) { e = v[i] * k + e * (1 - k); o[i] = e; } return o; }
function applySlots(trades, lev, slots, riskPct) {
  const busy = new Array(slots).fill(0);
  let wallet = START, n = 0, wins = 0, peak = 1, eq = 1, dd = 0;
  for (const t of [...trades].sort((a, b) => a.bar - b.bar)) {
    let s = -1;
    for (let k = 0; k < slots; k++) if (busy[k] <= t.bar) { s = k; break; }
    if (s < 0) continue;
    const L = Math.min(lev, t.levMax || lev);
    const dist = Math.abs(t.sim.entry - t.sim.sl) / t.sim.entry;
    let notional;
    if (riskPct) { if (!(dist > 0)) continue; notional = Math.min(wallet * riskPct / dist, wallet * L / slots * 0.995); }
    else notional = wallet / slots / (1 + 2 * FEE) * 0.995 * L;
    if (notional < 0.5) continue;
    const days = Math.max(1, Math.ceil(t.sim.bars / 24));
    const levUsed = notional / wallet;
    let pct = t.sim.pct - (levUsed > 1 ? MARGIN_FEE_DAY * days : 0);
    if (levUsed > 1 && pct * levUsed < -0.9) pct = -0.9 / levUsed;
    const g = levUsed * pct;
    wallet += notional * pct; n++; if (g > 0) wins++;
    eq *= 1 + g; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
    busy[s] = t.bar + (t.sim.bars + 1) * 3600e3;
    if (wallet < 0.5) break;
  }
  return { n, win: n ? wins / n * 100 : 0, mult: wallet / START, dd: dd * 100 };
}
function expect(trades) {
  if (!trades.length) return 'no trades';
  const p = trades.map(t => t.sim.pct).sort((a, b) => a - b);
  return `n=${trades.length} mean=${(p.reduce((a, b) => a + b, 0) / p.length * 100).toFixed(2)}% med=${(p[p.length >> 1] * 100).toFixed(2)}% win=${(trades.filter(t => t.sim.pct > 0).length / trades.length * 100).toFixed(0)}% worst=${(p[0] * 100).toFixed(1)}%`;
}

// Generic native-exit walker: entry next open, hard stop, exit signal on close, time stop.
function walk(c, i, atr, stopAtr, timeBars, exitAt) {
  if (i + 1 >= c.length) return null;
  const e = c[i + 1].o, sl = e - stopAtr * atr;
  for (let k = i + 1; k < c.length; k++) {
    const b = c[k];
    let x = null, why = '';
    if (b.l <= sl) { x = Math.min(b.o, sl); why = 'stop'; }
    else if (k > i + 1 && exitAt(k)) { x = b.c; why = 'exit'; }
    else if (k - i >= timeBars) { x = b.c; why = 'time'; }
    if (x !== null) return { pct: (x * (1 - FEE)) / (e * (1 + FEE)) - 1, out: why, bars: k - i, entry: e, sl };
  }
  return null;
}

function main() {
  const data = {};
  for (const m of [...COINS, 'BTCUSDT']) {
    const f = path.join(CACHE, `${m}-${DAYS}.json`);
    if (fs.existsSync(f)) data[m] = JSON.parse(fs.readFileSync(f, 'utf8'));
  }
  const coins = Object.fromEntries(Object.entries(data).filter(([m]) => m !== 'BTCUSDT'));
  const fams = { ema50: [], donch55: [], macd0: [], rsi2native: [] };
  for (const [m, c] of Object.entries(coins)) {
    const I = agent.dipIndicators(c);
    const cl = c.map(x => x.c), e20 = ema(cl, 20), e50 = ema(cl, 50), e5 = ema(cl, 5);
    const adxArr = adx(c, 14);
    const mcd = macd(cl);
    const r2 = rsi(cl, 2);
    for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
      const atr = I.atr[i], close = cl[i];
      // 1) trend continuation: close crosses above EMA50 while above EMA200
      if (close > I.e200[i] && cl[i - 1] <= e50[i - 1] && close > e50[i]) {
        const sim = walk(c, i, atr, 3, 72, k => cl[k] < e50[k]);
        if (sim) { fams.ema50.push({ bar: c[i].t, sim, levMax: 99 }); i += sim.bars; continue; }
      }
      // 2) Donchian-55 breakout with native exit below EMA20
      if (close > I.e200[i]) {
        let hh = -Infinity;
        for (let k = i - 55; k < i; k++) hh = Math.max(hh, c[k].h);
        if (close > hh) {
          const sim = walk(c, i, atr, 2.5, 120, k => cl[k] < e20[k]);
          if (sim) { fams.donch55.push({ bar: c[i].t, sim, levMax: 99 }); i += sim.bars; continue; }
        }
      }
      // 3) MACD(12,26,9) histogram turns up in an uptrend
      if (close > I.e200[i] && mcd.hist[i] > 0 && mcd.hist[i - 1] <= 0) {
        const sim = walk(c, i, atr, 2.5, 72, k => mcd.hist[k] < 0);
        if (sim) { fams.macd0.push({ bar: c[i].t, sim, levMax: 99 }); i += sim.bars; continue; }
      }
      // 4) Connors RSI(2) in an uptrend, native exit (close > EMA5 or RSI2 > 65)
      if (close > I.e200[i] && r2[i] < 10) {
        const sim = walk(c, i, atr, 3, 10, k => r2[k] > 65 || cl[k] > e5[k]);
        if (sim) { fams.rsi2native.push({ bar: c[i].t, sim, levMax: 99 }); i += sim.bars; continue; }
      }
    }
  }
  for (const [k, v] of Object.entries(fams)) {
    v.sort((a, b) => a.bar - b.bar);
    console.log(`\n${k}: ${expect(v)}`);
    console.log(`  1 slot whole wallet 5x : n=${v.length} end=x${applySlots(v, 5, 1, null).mult.toFixed(2)} dd=-${applySlots(v, 5, 1, null).dd.toFixed(0)}%`);
    console.log(`  2 slots whole wallet 5x: n=${v.length} end=x${applySlots(v, 5, 2, null).mult.toFixed(2)} dd=-${applySlots(v, 5, 2, null).dd.toFixed(0)}%`);
    console.log(`  2 slots risk 2%/trade  : end=x${applySlots(v, 5, 2, 0.02).mult.toFixed(2)} dd=-${applySlots(v, 5, 2, 0.02).dd.toFixed(0)}%`);
  }
}

function rsi(close, n) {
  const out = new Array(close.length).fill(50);
  let g = 0, l = 0;
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    if (i >= n) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
function macd(cl) { const f = ema(cl, 12), s = ema(cl, 26); const line = f.map((x, i) => x - s[i]); const sig = ema(line, 9); return { line, sig, hist: line.map((x, i) => x - sig[i]) }; }
function adx(candles, n = 14) {
  const len = candles.length, o = new Array(len).fill(0);
  const trs = [], pdms = [], ndms = [];
  for (let i = 1; i < len; i++) {
    const a = candles[i], b = candles[i - 1];
    trs.push(Math.max(a.h - a.l, Math.abs(a.h - b.c), Math.abs(a.l - b.c)));
    const up = a.h - b.h, dn = b.l - a.l;
    pdms.push(up > dn && up > 0 ? up : 0); ndms.push(dn > up && dn > 0 ? dn : 0);
  }
  const smooth = (arr) => { const r = new Array(arr.length).fill(0); let s = 0; for (let i = 0; i < arr.length; i++) { if (i < n) { s += arr[i]; if (i === n - 1) r[i] = s; } else { s = s - s / n + arr[i]; r[i] = s; } } return r; };
  const atrS = smooth(trs), pS = smooth(pdms), nS = smooth(ndms), dx = [];
  for (let i = 0; i < atrS.length; i++) { const p = atrS[i] > 0 ? 100 * pS[i] / atrS[i] : 0, m = atrS[i] > 0 ? 100 * nS[i] / atrS[i] : 0; dx.push(p + m > 0 ? 100 * Math.abs(p - m) / (p + m) : 0); }
  let s = 0;
  for (let i = 0; i < dx.length; i++) { if (i < n) { s += dx[i]; if (i === n - 1) o[i + 1] = s / n; } else { s = (s * (n - 1) + dx[i]) / n; o[i + 1] = s; } }
  return o;
}

main();
