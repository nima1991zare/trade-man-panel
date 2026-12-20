/**
 * Research harness #2 — read-only, no orders, no DB writes.
 * Focus: the Rally Short (the live loss), short sizing, and native-exit
 * mean-reversion strategies, plus robustness of the whole-wallet x lev model.
 *
 *   node research2.js run
 */
const fs = require('fs');
const path = require('path');
const agent = require('./agent');

const CACHE = process.env.RESEARCH_CACHE || 'C:/Users/nima1/AppData/Local/Temp/opencode/klines';
const COINS = (process.env.R_COINS || 'ETHUSDT,GRAMUSDT,DOTUSDT,XRPUSDT,XLMUSDT,ADAUSDT,SOLUSDT,ZECUSDT').split(',');
const DAYS = Number(process.env.R_DAYS || 1100);
const FEE = 0.0013;
const MARGIN_FEE_DAY = 0.0005;
const ONLY = process.env.R_ONLY || '';

// ---------- indicators ----------
function ema(v, span) { const k = 2 / (span + 1); const o = new Array(v.length); let e = v[0]; for (let i = 0; i < v.length; i++) { e = v[i] * k + e * (1 - k); o[i] = e; } return o; }
function rsiN(close, n) {
  const out = new Array(close.length).fill(50);
  let g = 0, l = 0;
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    if (i >= n) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

// ---------- wallet model (identical to backtest.applyLive) ----------
function applyLive(trades, lev, startUsdt) {
  const out = []; let busy = 0, wallet = startUsdt, skipped = 0;
  for (const t of [...trades].sort((a, b) => a.bar - b.bar)) {
    if (t.bar < busy) continue;
    const L = Math.min(lev, t.levMax || lev);
    const notional = wallet / (1 + 2 * FEE) * 0.995 * L;
    if (notional < 0.5) { skipped++; continue; }
    const days = Math.max(1, Math.ceil(t.sim.bars / 24));
    let pct = t.sim.pct - (L > 1 ? MARGIN_FEE_DAY * days : 0);
    const levUsed = notional / wallet;
    if (levUsed > 1 && pct * levUsed < -0.9) pct = -0.9 / levUsed;
    out.push({ ...t, frac: levUsed, lev: L, sim: { ...t.sim, pct } });
    wallet += notional * pct;
    busy = t.bar + (t.sim.bars + 1) * 3600e3;
    if (wallet < 0.5) break;
  }
  let eq = 1, peak = 1, dd = 0;
  for (const t of out) { eq *= 1 + t.frac * t.sim.pct; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); }
  return { n: out.length, end: startUsdt * eq, dd: dd * 100, wins: out.filter(t => t.frac * t.sim.pct > 0).length, out, skipped, blown: wallet < 0.5 };
}

// risk-% sizing: risk `riskPct` of the wallet on the stop distance, capped by lev
function applyRisk(trades, lev, startUsdt, riskPct) {
  const out = []; let busy = 0, wallet = startUsdt, skipped = 0;
  for (const t of [...trades].sort((a, b) => a.bar - b.bar)) {
    if (t.bar < busy) continue;
    const L = Math.min(lev, t.levMax || lev);
    // stop distance as a fraction of price, from the simulated levels
    const dist = Math.abs(t.sim.entry - t.sim.sl) / t.sim.entry;
    if (!(dist > 0)) { skipped++; continue; }
    const riskUsd = wallet * riskPct;
    let notional = riskUsd / dist;
    notional = Math.min(notional, wallet * L * 0.995);
    if (notional < 0.5) { skipped++; continue; }
    const days = Math.max(1, Math.ceil(t.sim.bars / 24));
    let pct = t.sim.pct - (notional / wallet > 1 ? MARGIN_FEE_DAY * days : 0);
    const levUsed = notional / wallet;
    if (levUsed > 1 && pct * levUsed < -0.9) pct = -0.9 / levUsed;
    out.push({ ...t, frac: levUsed, lev: L, sim: { ...t.sim, pct } });
    wallet += notional * pct;
    busy = t.bar + (t.sim.bars + 1) * 3600e3;
    if (wallet < 0.5) break;
  }
  let eq = 1, peak = 1, dd = 0;
  for (const t of out) { eq *= 1 + t.frac * t.sim.pct; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); }
  return { n: out.length, end: startUsdt * eq, dd: dd * 100, wins: out.filter(t => t.frac * t.sim.pct > 0).length, out, skipped, blown: wallet < 0.5 };
}

// ---------- signal scan ----------
function dipSignals(c, I, btcUpAt) {
  const out = [];
  for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
    const v = agent.dipVerdict(c, I, i, 'X');
    if (v.grade !== 'A+') continue;
    const sim = agent.simulateDip(c, i, { atr: I.atr[i], strategy: 'dip' });
    if (!sim) break;
    out.push({ bar: c[i].t, sim, levMax: v.setup === 'trend' ? 99 : agent.DIP.panicLevMax, setup: v.setup });
    i += sim.bars;
  }
  return out;
}
function shortSignals(c, I, btcDownAt) {
  const out = [];
  for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
    const bd = btcDownAt(c[i].t);
    if (bd !== 1) continue;
    const v = agent.shortVerdict(c, I, i, 'X', bd);
    if (v.grade !== 'A+') continue;
    const sim = agent.simulateShort(c, i, { atr: I.atr[i] });
    if (!sim) break;
    out.push({ bar: c[i].t, sim, levMax: 99, setup: 'rally' });
    i += sim.bars;
  }
  return out;
}

// RSI(2) with native Connors exits: exit on close > EMA5 or RSI(2) > 65, hard stop, time stop
function rsi2Signals(c, I, hardAtr = 3, timeBars = 10, rExit = 65) {
  const out = [];
  for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
    if (!(c[i].c > I.e200[i] && I.r2[i] < 10)) continue;
    const e = c[i + 1].o, sl = e - hardAtr * I.atr[i];
    let done = null;
    for (let k = i + 1; k < c.length; k++) {
      const b = c[k];
      let x = null, why = '';
      if (b.l <= sl) { x = Math.min(b.o, sl); why = 'stop-loss'; }
      else if (k > i + 1 && (I.r2[k] > rExit || b.c > I.e5[k])) { x = b.c; why = 'native-exit'; }
      else if (k - i >= timeBars) { x = b.c; why = 'time-stop'; }
      if (x !== null) { done = { pct: (x * (1 - FEE)) / (e * (1 + FEE)) - 1, out: why, bars: k - i, entry: e, sl }; break; }
    }
    if (!done) break;
    out.push({ bar: c[i].t, sim: done, levMax: 99, setup: 'rsi2' });
    i += done.bars;
  }
  return out;
}

function stats(r, start) {
  return { n: r.n, win: r.n ? r.wins / r.n * 100 : 0, mult: r.end / start, dd: r.dd, blown: r.blown };
}

function main() {
  const data = {};
  for (const m of [...COINS, 'BTCUSDT']) {
    const f = path.join(CACHE, `${m}-${DAYS}.json`);
    if (fs.existsSync(f)) data[m] = JSON.parse(fs.readFileSync(f, 'utf8'));
  }
  const btc = data.BTCUSDT;
  const coins = Object.fromEntries(Object.entries(data).filter(([m]) => m !== 'BTCUSDT'));
  const BI = agent.dipIndicators(btc);
  const btcDownAt = (t) => agent.btcDownAt(btc, BI, t);
  console.log(`coins: ${Object.keys(coins).join(',')} | bars: ${coins[COINS[0]].length}`);

  const fond = {};
  for (const [m, c] of Object.entries(coins)) {
    const I = agent.dipIndicators(c);
    I.r2 = rsiN(c.map(x => x.c), 2);
    I.e5 = ema(c.map(x => x.c), 5);
    fond[m] = { I, dip: dipSignals(c, I, null), short: shortSignals(c, I, btcDownAt), rsi2: rsi2Signals(c, I) };
  }
  const collect = (k) => Object.entries(fond).flatMap(([m, v]) => v[k].map(t => ({ ...t, market: m }))).sort((a, b) => a.bar - b.bar);
  const DIP = collect('dip'), SHT = collect('short'), R2 = collect('rsi2');
  console.log(`signals: dip=${DIP.length} short=${SHT.length} rsi2=${R2.length}`);

  const START = 10;
  const desc = (t) => `${t.setup}`;
  const show = (label, r) => {
    const s = stats(r, START);
    console.log(`${label.padEnd(46)} n=${String(s.n).padStart(4)} win=${s.win.toFixed(0).padStart(3)}% x${s.mult.toFixed(2).padStart(9)} dd=-${s.dd.toFixed(0).padStart(3)}%${s.blown ? ' BLOWN' : ''}`);
    return s;
  };
  const byYear = (trades, lev, fn = applyLive) => {
    const ys = {};
    for (const t of trades) (ys[new Date(t.bar).getUTCFullYear()] ||= []).push(t);
    return Object.entries(ys).map(([y, X]) => { const r = fn(X, lev, START); return `${y} x${(r.end / START).toFixed(2)}/-${r.dd.toFixed(0)}%n${r.n}`; }).join(' · ');
  };

  console.log('\n=== 1. the Rally Short on its own ===');
  const shRows = [];
  for (const lev of [5, 3, 2]) {
    const levArg = lev;
    const cap = lev === 3 ? 3 : lev === 2 ? 2 : 99;
    const trades = SHT.map(t => ({ ...t, levMax: Math.min(cap, 99) }));
    const label = lev === 5 && cap === 99 ? 'short whole-wallet @5x (live settings)' : `short whole-wallet @${cap}x`;
    shRows.push([label, show(label, applyLive(trades, levArg, START)), byYear(trades, levArg)]);
  }
  shRows.forEach(([l, s, y]) => console.log(`   ${l}: ${y}`));
  console.log('   short trade sample:', SHT.slice(0, 4).map(t => `${new Date(t.bar).toISOString().slice(0, 10)} ${(t.sim.pct * 100).toFixed(1)}%/${t.sim.out}`).join(' '));
  const shPcts = SHT.map(t => t.sim.pct).sort((a, b) => a - b);
  const avg = shPcts.reduce((a, b) => a + b, 0) / shPcts.length;
  console.log(`   short per-trade: mean ${(avg * 100).toFixed(2)}%  median ${(shPcts[SHT.length >> 1] * 100).toFixed(2)}%  worst ${(shPcts[0] * 100).toFixed(1)}%  best ${(shPcts[shPcts.length - 1] * 100).toFixed(1)}%`);
  console.log(`   short win% = ${(SHT.filter(t => t.sim.pct > 0).length / SHT.length * 100).toFixed(0)}`);

  console.log('\n=== 2. LONG dip (live strategy) at different leverage ===');
  for (const lev of [5, 3, 2, 1]) {
    const r = applyLive(DIP, lev, START);
    show(`dip whole-wallet @${lev}x`, r);
  }
  console.log('\n=== 3. long + short together (live config: both on, 5x) ===');
  const both = [...DIP, ...SHT].sort((a, b) => a.bar - b.bar);
  show('dip + short @5x (one slot, whole wallet)', applyLive(both, 5, START));
  for (const cap of [3, 2]) {
    const t = both.map(x => x.setup === 'rally' ? { ...x, levMax: cap } : x);
    const r = applyLive(t, 5, START);
    show(`dip @5x + short capped @${cap}x`, r);
    console.log(`   years: ${byYear(t, 5)}`);
  }
  console.log('\n=== 4. risk-% sizing (risk a fixed % of the wallet per trade) ===');
  for (const rp of [0.05, 0.03, 0.02, 0.01]) {
    show(`dip, risk ${(rp * 100).toFixed(0)}%/trade, lev<=5`, applyRisk(DIP, 5, START, rp));
  }
  for (const rp of [0.02, 0.01]) {
    show(`dip+short, risk ${(rp * 100).toFixed(0)}%/trade, lev<=5`, applyRisk(both, 5, START, rp));
  }
  console.log('\n=== 5. RSI(2) with native Connors exits (extra trades, no fixed R:R) ===');
  show('rsi2 native exit, stop 3ATR, 10 bars @5x', applyLive(R2, 5, START));
  show('rsi2 native exit, stop 3ATR, 10 bars @3x', applyLive(R2, 3, START));
  show('rsi2 native exit, stop 3ATR, 10 bars @2x', applyLive(R2, 2, START));
  show('rsi2 native exit (risk 2%/trade)', applyRisk(R2, 5, START, 0.02));
  const rp2 = R2.map(t => t.sim.pct).sort((a, b) => a - b);
  console.log(`   rsi2 per-trade: mean ${(rp2.reduce((a, b) => a + b, 0) / rp2.length * 100).toFixed(2)}%  win ${(R2.filter(t => t.sim.pct > 0).length / R2.length * 100).toFixed(0)}%`);
  console.log(`   rsi2 years: ${byYear(R2, 2)}`);
  console.log('\n=== 6. dip + rsi2 portfolio (one slot shared) @5x ===');
  const pr = [...DIP, ...R2].sort((a, b) => a.bar - b.bar);
  show('dip + rsi2 @5x', applyLive(pr, 5, START));
  show('dip + rsi2, risk 2%/trade', applyRisk(pr, 5, START, 0.02));
  console.log(`   years: ${byYear(pr, 5)}`);
}

main();
