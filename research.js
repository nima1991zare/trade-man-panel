/**
 * Offline strategy research harness (read-only, no orders, no DB writes).
 * Downloads Nobitex 1h history once into a temp cache, then compares variants
 * with the SAME wallet model as backtest.js (one position, whole wallet x lev).
 *
 *   node research.js fetch
 *   node research.js run
 */
const fs = require('fs');
const path = require('path');
const agent = require('./agent');
const { fetchHistory } = require('./backtest');

const CACHE = process.env.RESEARCH_CACHE || 'C:/Users/nima1/AppData/Local/Temp/opencode/klines';
const COINS = (process.env.R_COINS || 'ETHUSDT,GRAMUSDT,DOTUSDT,XRPUSDT,XLMUSDT,ADAUSDT,SOLUSDT,ZECUSDT').split(',');
const DAYS = Number(process.env.R_DAYS || 1100);
const FEE = 0.0013;
const MARGIN_FEE_DAY = 0.0005;

// ---------- indicators ----------
function ema(v, span) { const k = 2 / (span + 1); const o = new Array(v.length); let e = v[0]; for (let i = 0; i < v.length; i++) { e = v[i] * k + e * (1 - k); o[i] = e; } return o; }
function sma(v, span) { const o = new Array(v.length).fill(0); let s = 0; for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= span) s -= v[i - span]; if (i >= span - 1) o[i] = s / span; } return o; }
function stdev(v, span) { const o = new Array(v.length).fill(0); for (let i = span - 1; i < v.length; i++) { const m = v.slice(i - span + 1, i + 1).reduce((a, b) => a + b, 0) / span; o[i] = Math.sqrt(v.slice(i - span + 1, i + 1).reduce((a, b) => a + (b - m) ** 2, 0) / span); } return o; }
function rsiWilderN(close, n) {
  const out = new Array(close.length).fill(50);
  let g = 0, l = 0;
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    if (i >= n) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
function rsiWilder(c, n = 14) { return rsiWilderN(c, n); }
function atrWilder(candles, n = 14) { return agent.dipIndicators(candles).atr; }
function bollinger(c, span = 20, mult = 2) {
  const mid = sma(c, span), sd = stdev(c, span);
  return c.map((x, i) => {
    const up = mid[i] + mult * sd[i], lo = mid[i] - mult * sd[i];
    return { mid: mid[i], up, lo, pctB: up > lo ? (x - lo) / (up - lo) : 0.5, width: mid[i] > 0 ? (up - lo) / mid[i] : 0 };
  });
}
function stochK(candles, n = 14) {
  const o = new Array(candles.length).fill(50);
  for (let i = n - 1; i < candles.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let k = i - n + 1; k <= i; k++) { hi = Math.max(hi, candles[k].h); lo = Math.min(lo, candles[k].l); }
    o[i] = hi > lo ? (candles[i].c - lo) / (hi - lo) * 100 : 50;
  }
  return o;
}
function macd(c) { const f = ema(c, 12), s = ema(c, 26); const line = f.map((x, i) => x - s[i]); const sig = ema(line, 9); return { line, sig, hist: line.map((x, i) => x - sig[i]) }; }
function adx(candles, n = 14) {
  const len = candles.length, o = new Array(len).fill(0);
  let tr = 0, pdm = 0, ndm = 0;
  const trs = [], pdms = [], ndms = [];
  for (let i = 1; i < len; i++) {
    const a = candles[i], b = candles[i - 1];
    trs.push(Math.max(a.h - a.l, Math.abs(a.h - b.c), Math.abs(a.l - b.c)));
    const up = a.h - b.h, dn = b.l - a.l;
    pdms.push(up > dn && up > 0 ? up : 0); ndms.push(dn > up && dn > 0 ? dn : 0);
  }
  // Wilder smoothing of DIRECTIONAL INDEX
  const smooth = (arr) => { const r = new Array(arr.length).fill(0); let s = 0; for (let i = 0; i < arr.length; i++) { if (i < n) { s += arr[i]; if (i === n - 1) r[i] = s; } else { s = s - s / n + arr[i]; r[i] = s; } } return r; };
  const atrS = smooth(trs), pS = smooth(pdms), nS = smooth(ndms), dx = [];
  for (let i = 0; i < atrS.length; i++) {
    const p = atrS[i] > 0 ? 100 * pS[i] / atrS[i] : 0, m = atrS[i] > 0 ? 100 * nS[i] / atrS[i] : 0;
    dx.push(p + m > 0 ? 100 * Math.abs(p - m) / (p + m) : 0);
  }
  let s = 0;
  for (let i = 0; i < dx.length; i++) {
    if (i < n) { s += dx[i]; if (i === n - 1) o[i + 1] = s / n; }
    else { s = (s * (n - 1) + dx[i]) / n; o[i + 1] = s; }
  }
  return o;
}
function shift(arr, n) { return arr.map((_, i) => (i - n >= 0 ? arr[i - n] : arr[0])); }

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
  return { n: out.length, end: startUsdt * eq, dd: dd * 100, wins: out.filter(t => t.frac * t.sim.pct > 0).length, out, skipped };
}

// ---------- simulation ----------
// cfg: { tpAtr, slAtr, maxBars, trailStart, trailDist, partial: {at, frac} | null }
function simulate(candles, i, atr, cfg) {
  if (i + 1 >= candles.length) return null;
  const e = candles[i + 1].o;
  let sl = e - cfg.slAtr * atr, tp = e + cfg.tpAtr * atr;
  const risk = e - sl;
  let remaining = 1, realized = 0; // realized pct (fraction of full position)
  let partDone = false;
  const part = cfg.partial;
  for (let k = i + 1; k < candles.length; k++) {
    const b = candles[k];
    // stop first (pessimistic)
    if (b.l <= sl) {
      const x = Math.min(b.o, sl);
      realized += remaining * (x * (1 - FEE) / (e * (1 + FEE)) - 1);
      return { pct: realized, out: partDone ? 'stop-after-partial' : 'stop-loss', bars: k - i, entry: e, exit: x };
    }
    if (part && !partDone && b.h >= e + part.at * atr) {
      const x = e + part.at * atr;
      realized += part.frac * (x * (1 - FEE) / (e * (1 + FEE)) - 1);
      remaining -= part.frac; partDone = true;
      // after a partial, move stop to breakeven + fees
      sl = Math.max(sl, e * (1 + 2 * FEE));
    }
    if (b.h >= tp) {
      const x = Math.max(b.o, tp);
      if (!part || !partDone || remaining > 0) realized += remaining * (x * (1 - FEE) / (e * (1 + FEE)) - 1);
      return { pct: realized, out: partDone ? 'tp-after-partial' : 'take-profit', bars: k - i, entry: e, exit: x };
    }
    if (cfg.trailDist > 0 && k > i + 1) {
      const prev = candles[k - 1];
      if (prev.c > e + cfg.trailStart * atr) sl = Math.max(sl, prev.c - cfg.trailDist * atr);
    }
    if (k - i >= cfg.maxBars) {
      const x = b.c;
      realized += remaining * (x * (1 - FEE) / (e * (1 + FEE)) - 1);
      return { pct: realized, out: 'time-stop', bars: k - i, entry: e, exit: x };
    }
  }
  return null;
}

// ---------- signal generators ----------
// filters: array of fns (I, i, row) -> bool
function makeSignals(candles, I, cfg) {
  const out = [];
  for (let i = agent.DIP.minBars; i < candles.length - 2; i++) {
    const close = candles[i].c, atr = I.atr[i], rsi = I.rsi[i];
    if (!(atr > 0)) continue;
    let setup = null, levMax = 99;
    if (cfg.strategy === 'rsi2') {
      // Connors-style: buy short-term panic inside a long-term uptrend
      if (!(close > I.e200[i] && I.rsi2[i] < (cfg.r2Max ?? 10))) continue;
      setup = 'rsi2';
    } else if (cfg.strategy === 'pullback') {
      // buy the pullback to EMA20 inside a strong, trending market
      if (!(close > I.e200[i] && I.e50[i] > I.e200[i] && I.adx[i] >= (cfg.adxMin ?? 25)
        && candles[i].l <= I.e20[i] * 1.004 && close > I.e20[i] && rsi > 40 && rsi < 65)) continue;
      setup = 'pullback';
    } else if (cfg.strategy === 'donchian') {
      // breakout above the previous 20-bar high in an uptrend
      let hh = -Infinity;
      for (let k = i - 20; k < i; k++) hh = Math.max(hh, candles[k].h);
      if (!(close > hh && I.e50[i] > I.e200[i] && I.adx[i] >= (cfg.adxMin ?? 20))) continue;
      setup = 'donchian';
    } else {
      const up = close > I.e200[i] && close > I.e1200[i];
      const need = up ? (cfg.rsiMax ?? agent.DIP.rsiMax) : (cfg.rsiPanic ?? agent.DIP.rsiPanic);
      if (!(rsi < need)) continue;
      setup = up ? 'trend' : 'panic';
      levMax = up ? 99 : agent.DIP.panicLevMax;
    }
    const row = {
      up: setup === 'trend', close, atr, rsi, i,
      volRatio: I.volSma20[i] > 0 ? candles[i].v / I.volSma20[i] : 1,
      pctB: I.boll ? I.boll[i].pctB : 0.5,
      width: I.boll ? I.boll[i].width : 0,
      stoch: I.stoch ? I.stoch[i] : 50,
      stochPrev: I.stoch ? I.stoch[i - 1] : 50,
      macdHist: I.macd ? I.macd.hist[i] : 0,
      adx: I.adx ? I.adx[i] : 0,
      btcUp: cfg.btcUpAt ? cfg.btcUpAt(candles[i].t) : 1,
      rsi4h: I.rsi4 ? I.rsi4[i] : 50,
      atrReg: (() => { const a = I.atr.slice(Math.max(0, i - 20), i + 1).filter(x => x > 0).sort((x, y) => x - y); const m = a[Math.floor(a.length / 2)] || atr; return m > 0 ? atr / m : 1; })(),
    };
    if (cfg.filter && !cfg.filter(row, I, i, candles)) continue;
    const sim = simulate(candles, i, atr, cfg);
    if (!sim) break;
    out.push({ bar: candles[i].t, sim, levMax, setup, row });
    i += sim.bars; // own lock, matches replay()
  }
  return out;
}

function indicatorsFor(candles, cfg) {
  const I = agent.dipIndicators(candles);
  if (cfg.useBoll) I.boll = bollinger(I.c, cfg.bollSpan || 20, cfg.bollMult || 2);
  if (cfg.useStoch) I.stoch = stochK(candles, 14);
  if (cfg.useMacd) I.macd = macd(I.c);
  if (cfg.useAdx) I.adx = adx(candles, 14);
  if (cfg.strategy === 'rsi2') { I.rsi2 = rsiWilder(I.c, 2); I.e5 = ema(I.c, 5); }
  if (cfg.strategy === 'pullback') { I.e20 = ema(I.c, 20); I.e50 = ema(I.c, 50); if (!I.adx) I.adx = adx(candles, 14); }
  if (cfg.strategy === 'donchian') { I.e50 = ema(I.c, 50); if (!I.adx) I.adx = adx(candles, 14); }
  if (cfg.use4h) { // RSI of the 4h bars aligned to each 1h bar
    const c4 = []; const mapIdx = [];
    for (let i = 0; i + 4 <= candles.length; i += 4) { c4.push(candles[i + 3].c); mapIdx.push(i + 3); }
    const r4 = agent.dipIndicators(c4.map((x, k) => ({ t: k, o: x, h: x, l: x, c: x, v: 0 }))).rsi;
    const out = new Array(candles.length).fill(50);
    let j = 0;
    for (let i = 0; i < candles.length; i++) { while (j + 1 < mapIdx.length && mapIdx[j + 1] <= i) j++; out[i] = mapIdx[j] <= i ? r4[j] : 50; }
    I.rsi4 = out;
  }
  return I;
}

function monthKey(t) { return new Date(t).toISOString().slice(0, 7); }

function runVariant(name, data, btc, cfg, lev, startUsdt = 10) {
  const btcI = btc ? agent.dipIndicators(btc) : null;
  const btcUpAt = (t) => { if (!btc) return 1; let lo = 0, hi = btc.length - 1, k = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (btc[m].t <= t) { k = m; lo = m + 1; } else hi = m - 1; } if (k < 0) return 0.5; return btc[k].c > btcI.e200[k] && btc[k].c > btcI.e1200[k] ? 1 : 0; };
  const subCfg = cfg.strategies
    ? cfg.strategies.map(c => ({ ...c, btcUpAt }))
    : [{ ...cfg, btcUpAt }];
  const all = [];
  for (const [m, c] of Object.entries(data)) {
    for (const sc of subCfg) {
      const I = indicatorsFor(c, sc);
      all.push(...makeSignals(c, I, sc).map(t => ({ ...t, market: m })));
    }
  }
  all.sort((a, b) => a.bar - b.bar);
  const live = applyLive(all, lev, startUsdt);
  // per year
  const years = {};
  for (const t of all) (years[new Date(t.bar).getUTCFullYear()] ||= []).push(t);
  const byYear = Object.fromEntries(Object.entries(years).map(([y, X]) => { const r = applyLive(X, lev, startUsdt); return [y, `x${(r.end / startUsdt).toFixed(2)} dd${r.dd.toFixed(0)}% n${r.n}`]; }));
  // newest 30% split
  const from = Math.min(...all.map(t => t.bar)), to = Math.max(...all.map(t => t.bar));
  const split = from + (to - from) * 0.7;
  const oldR = applyLive(all.filter(t => t.bar < split), lev, startUsdt);
  const newR = applyLive(all.filter(t => t.bar >= split), lev, startUsdt);
  return {
    name, n: live.n, winRate: live.n ? live.wins / live.n * 100 : 0,
    end: live.end, mult: live.end / startUsdt, dd: live.dd,
    oldMult: oldR.end / startUsdt, newMult: newR.end / startUsdt,
    byYear, setupTrend: all.filter(t => t.setup === 'trend').length, setupPanic: all.filter(t => t.setup === 'panic').length,
  };
}

async function main() {
  const mode = process.argv[2] || 'run';
  fs.mkdirSync(CACHE, { recursive: true });
  const data = {};
  for (const m of [...COINS, 'BTCUSDT']) {
    const f = path.join(CACHE, `${m}-${DAYS}.json`);
    if (fs.existsSync(f)) { data[m] = JSON.parse(fs.readFileSync(f, 'utf8')); continue; }
    if (mode === 'fetch') {
      process.stderr.write(`fetch ${m}…\n`);
      const c = await fetchHistory(m, DAYS);
      fs.writeFileSync(f, JSON.stringify(c));
      data[m] = c;
    }
  }
  if (mode === 'fetch') { console.log('cached', Object.keys(data).map(k => `${k}:${data[k].length}`).join(' ')); return; }
  const btc = data.BTCUSDT;
  const coins = Object.fromEntries(Object.entries(data).filter(([m]) => m !== 'BTCUSDT'));
  const missing = [...COINS].filter(m => !coins[m]);
  if (missing.length) console.log('MISSING (run fetch first):', missing.join(', '));
  console.log(`data: ${Object.entries(coins).map(([m, c]) => `${m.replace('USDT', '')}:${c.length}`).join(' ')} bars, lev=${process.env.R_LEV || 5}`);

  const LEV = Number(process.env.R_LEV || 5);
  const btcUp = (row) => row.btcUp === 1;
  const base = { tpAtr: 1, slAtr: 4, maxBars: 48, levMax: 99 };

  const variants = [
    ['BASE dip (R<33 / panic<15, TP1 SL4)', {}],
    ['BASE @ fresh dip only', { filter: (r, I, i, c) => { const prevUp = c[i - 1].c > I.e200[i - 1] && c[i - 1].c > I.e1200[i - 1]; const prevNeed = prevUp ? agent.DIP.rsiMax : agent.DIP.rsiPanic; return !(I.rsi[i - 1] < prevNeed); } }],
    ['BTC uptrend hard filter', { filter: btcUp }],
    ['Volume >= 1.0x avg20', { filter: r => r.volRatio >= 1.0 }],
    ['Volume >= 0.8x avg20', { filter: r => r.volRatio >= 0.8 }],
    ['ATR not spiking (atrReg < 1.8)', { filter: r => r.atrReg < 1.8 }],
    ['Bollinger %B < 0.10', { useBoll: true, filter: r => r.pctB < 0.10 }],
    ['Bollinger %B < 0.05', { useBoll: true, filter: r => r.pctB < 0.05 }],
    ['Stoch %K < 20', { useStoch: true, filter: r => r.stoch < 20 }],
    ['Stoch %K < 20 AND rising', { useStoch: true, filter: r => r.stoch < 20 && r.stoch > r.stochPrev }],
    ['MACD hist turning up', { useMacd: true, filter: r => r.macdHist > 0 || true }],
    ['ADX < 45 (avoid crash trend)', { useAdx: true, filter: r => r.adx < 45 }],
    ['4h RSI < 45 (higher TF dip)', { use4h: true, filter: r => r.rsi4h < 45 }],
    ['RSI<30 trend, panic off', { rsiMax: 30, rsiPanic: 0 }],
    ['RSI<36 trend', { rsiMax: 36 }],
    ['Exit TP1.5/SL3', { tpAtr: 1.5, slAtr: 3 }],
    ['Exit TP2/SL3', { tpAtr: 2, slAtr: 3 }],
    ['Exit TP1/SL3', { tpAtr: 1, slAtr: 3 }],
    ['Exit TP1/SL4, 24h', { maxBars: 24 }],
    ['Trail 1.5ATR after +1ATR', { trailStart: 1, trailDist: 1.5 }],
    ['Trail 2ATR after +1.5ATR', { trailStart: 1.5, trailDist: 2 }],
    ['Partial 50% @ +1ATR, rest TP2/SL4', { tpAtr: 2, slAtr: 4, partial: { at: 1, frac: 0.5 } }],
    // ---- NEW strategy families (not dip variants) ----
    ['RSI(2)<10 uptrend · TP2/SL3 · 24h', { strategy: 'rsi2', tpAtr: 2, slAtr: 3, maxBars: 24 }],
    ['RSI(2)<15 uptrend · TP2/SL3 · 24h', { strategy: 'rsi2', r2Max: 15, tpAtr: 2, slAtr: 3, maxBars: 24 }],
    ['RSI(2)<10 uptrend · TP1.5/SL2.5 · 12h', { strategy: 'rsi2', tpAtr: 1.5, slAtr: 2.5, maxBars: 12 }],
    ['Pullback EMA20 ADX>25 · TP2/SL2 · 48h', { strategy: 'pullback', tpAtr: 2, slAtr: 2, maxBars: 48 }],
    ['Pullback EMA20 ADX>25 · trail1.5', { strategy: 'pullback', tpAtr: 4, slAtr: 2.5, maxBars: 72, trailStart: 1, trailDist: 1.5 }],
    ['Donchian20 breakout · TP3/SL2 · 72h', { strategy: 'donchian', tpAtr: 3, slAtr: 2, maxBars: 72 }],
    ['Donchian20 breakout · trail2', { strategy: 'donchian', tpAtr: 6, slAtr: 2, maxBars: 96, trailStart: 1.5, trailDist: 2 }],
    // ---- portfolios: new strategy alongside the live dip rules, ONE wallet / one slot ----
    ['PORTFOLIO dip + RSI(2)<10', { strategies: [{ strategy: 'dip', tpAtr: 1, slAtr: 4, maxBars: 48 }, { strategy: 'rsi2', tpAtr: 2, slAtr: 3, maxBars: 24 }] }],
    ['PORTFOLIO dip + pullback', { strategies: [{ strategy: 'dip', tpAtr: 1, slAtr: 4, maxBars: 48 }, { strategy: 'pullback', tpAtr: 2, slAtr: 2, maxBars: 48 }] }],
    ['PORTFOLIO dip + donchian', { strategies: [{ strategy: 'dip', tpAtr: 1, slAtr: 4, maxBars: 48 }, { strategy: 'donchian', tpAtr: 3, slAtr: 2, maxBars: 72 }] }],
  ];

  const rows = [];
  for (const [name, cfg] of variants) {
    const r = runVariant(name, coins, btc, { ...base, ...cfg }, LEV, 10);
    rows.push(r);
    console.log(`\n${name}\n  n=${r.n} win=${r.winRate.toFixed(0)}% end=${r.end.toFixed(2)} x${r.mult.toFixed(2)} dd=-${r.dd.toFixed(0)}%  old(70%)=x${r.oldMult.toFixed(2)} new(30%)=x${r.newMult.toFixed(2)}  years: ${Object.entries(r.byYear).map(([y, s]) => y + ' ' + s).join(' · ')}`);
  }
  // save JSON for comparison
  fs.writeFileSync(path.join(CACHE, `results-lev${LEV}.json`), JSON.stringify(rows, null, 1));
}

main().catch(e => { console.error('ERROR', e.message || e); process.exit(1); });
