/**
 * Research harness #5 — read-only. Which extra indicator (used as a filter on the
 * live Trend/Panic Dip) actually raises EXPECTANCY per trade (sizing-independent)?
 *
 *   node research5.js
 */
const fs = require('fs');
const path = require('path');
const agent = require('./agent');
const CACHE = process.env.RESEARCH_CACHE || 'C:/Users/nima1/AppData/Local/Temp/opencode/klines';
const COINS = (process.env.R_COINS || 'ETHUSDT,GRAMUSDT,DOTUSDT,XRPUSDT,XLMUSDT,ADAUSDT,SOLUSDT,ZECUSDT').split(',');
const DAYS = Number(process.env.R_DAYS || 1100);
const FEE = 0.0013;

function ema(v, span) { const k = 2 / (span + 1); const o = new Array(v.length); let e = v[0]; for (let i = 0; i < v.length; i++) { e = v[i] * k + e * (1 - k); o[i] = e; } return o; }
function sma(v, span) { const o = new Array(v.length).fill(0); let s = 0; for (let i = 0; i < v.length; i++) { s += v[i]; if (i >= span) s -= v[i - span]; if (i >= span - 1) o[i] = s / span; } return o; }
function stdev(v, span) { const o = new Array(v.length).fill(0); for (let i = span - 1; i < v.length; i++) { const sl = v.slice(i - span + 1, i + 1); const m = sl.reduce((a, b) => a + b, 0) / span; o[i] = Math.sqrt(sl.reduce((a, b) => a + (b - m) ** 2, 0) / span); } return o; }
function stochK(c, n = 14) { const o = new Array(c.length).fill(50); for (let i = n - 1; i < c.length; i++) { let hi = -Infinity, lo = Infinity; for (let k = i - n + 1; k <= i; k++) { hi = Math.max(hi, c[k].h); lo = Math.min(lo, c[k].l); } o[i] = hi > lo ? (c[i].c - lo) / (hi - lo) * 100 : 50; } return o; }
function adx(cd, n = 14) {
  const len = cd.length, o = new Array(len).fill(0); const trs = [], pdms = [], ndms = [];
  for (let i = 1; i < len; i++) { const a = cd[i], b = cd[i - 1]; trs.push(Math.max(a.h - a.l, Math.abs(a.h - b.c), Math.abs(a.l - b.c))); const up = a.h - b.h, dn = b.l - a.l; pdms.push(up > dn && up > 0 ? up : 0); ndms.push(dn > up && dn > 0 ? dn : 0); }
  const sm = (arr) => { const r = new Array(arr.length).fill(0); let s = 0; for (let i = 0; i < arr.length; i++) { if (i < n) { s += arr[i]; if (i === n - 1) r[i] = s; } else { s = s - s / n + arr[i]; r[i] = s; } } return r; };
  const A = sm(trs), P = sm(pdms), N = sm(ndms), dx = [];
  for (let i = 0; i < A.length; i++) { const p = A[i] > 0 ? 100 * P[i] / A[i] : 0, m = A[i] > 0 ? 100 * N[i] / A[i] : 0; dx.push(p + m > 0 ? 100 * Math.abs(p - m) / (p + m) : 0); }
  let s = 0; for (let i = 0; i < dx.length; i++) { if (i < n) { s += dx[i]; if (i === n - 1) o[i + 1] = s / n; } else { s = (s * (n - 1) + dx[i]) / n; o[i + 1] = s; } }
  return o;
}

function main() {
  const data = {};
  for (const m of [...COINS, 'BTCUSDT']) { const f = path.join(CACHE, `${m}-${DAYS}.json`); if (fs.existsSync(f)) data[m] = JSON.parse(fs.readFileSync(f, 'utf8')); }
  const btc = data.BTCUSDT, BI = agent.dipIndicators(btc);
  const coins = Object.fromEntries(Object.entries(data).filter(([m]) => m !== 'BTCUSDT'));

  const rows = [];
  for (const [m, c] of Object.entries(coins)) {
    const I = agent.dipIndicators(c);
    const cl = c.map(x => x.c);
    const mid = sma(cl, 20), sd = stdev(cl, 20);
    const st = stochK(c, 14);
    const ax = adx(c, 14);
    const e50 = ema(cl, 50);
    // 4h RSI mapped back to 1h
    const c4 = [], mapIdx = [];
    for (let i = 0; i + 4 <= c.length; i += 4) { c4.push(c[i + 3].c); mapIdx.push(i + 3); }
    const r4 = agent.dipIndicators(c4.map(x => ({ t: 0, o: x, h: x, l: x, c: x, v: 0 }))).rsi;
    const rsi4 = new Array(c.length).fill(50);
    { let j = 0; for (let i = 0; i < c.length; i++) { while (j + 1 < mapIdx.length && mapIdx[j + 1] <= i) j++; if (mapIdx[j] <= i) rsi4[i] = r4[j]; } }
    for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
      const v = agent.dipVerdict(c, I, i, m);
      if (v.grade !== 'A+') continue;
      const sim = agent.simulateDip(c, i, { atr: I.atr[i], strategy: 'dip' });
      if (!sim) break;
      const up = v.setup === 'trend';
      const btcUp = agent.btcUpAt(btc, BI, c[i].t);
      const btcDown = agent.btcDownAt(btc, BI, c[i].t);
      const up20 = mid[i] + 2 * sd[i], lo20 = mid[i] - 2 * sd[i];
      rows.push({
        market: m, bar: c[i].t, sim, setup: v.setup, levMax: up ? 99 : agent.DIP.panicLevMax,
        pct: sim.pct, up, btcUp, btcDown,
        pctB: up20 > lo20 ? (cl[i] - lo20) / (up20 - lo20) : 0.5,
        stoch: st[i], stochRising: st[i] > st[i - 1],
        adx: ax[i], rsi4: rsi4[i],
        vol: v.volRatio, atrReg: v.atrReg, extAtr: v.extAtr, drop24: v.drop24,
        aboveE50: cl[i] > e50[i],
      });
      i += sim.bars;
    }
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const rep = (label, sel) => {
    const s = rows.filter(sel);
    if (s.length < 10) { console.log(`${label.padEnd(42)} n=${s.length} (too few)`); return; }
    const p = s.map(t => t.pct).sort((a, b) => a - b);
    const pl = s.map(t => t.pct * Math.min(5, t.levMax)); // per-trade wallet impact if whole-wallet at its own lev cap
    console.log(`${label.padEnd(42)} n=${String(s.length).padStart(3)} mean=${(mean(s.map(t => t.pct)) * 100).toFixed(2).padStart(6)}% med=${(p[p.length >> 1] * 100).toFixed(2).padStart(6)}% win=${(s.filter(t => t.pct > 0).length / s.length * 100).toFixed(0).padStart(3)}% worst=${(p[0] * 100).toFixed(1).padStart(6)}%  avgWallet@lev=${(mean(pl) * 100).toFixed(1)}%`);
  };
  console.log(`dip signals: ${rows.length}\n`);
  rep('ALL (live rules)', () => true);
  rep('trend only', r => r.up);
  rep('panic only', r => !r.up);
  console.log('');
  rep('BTC up', r => r.btcUp === 1);
  rep('BTC down', r => r.btcDown === 1);
  console.log('');
  rep('Stoch < 20', r => r.stoch < 20);
  rep('Stoch < 20 and rising', r => r.stoch < 20 && r.stochRising);
  rep('Stoch >= 20', r => r.stoch >= 20);
  console.log('');
  rep('%B < 0.05', r => r.pctB < 0.05);
  rep('%B < 0.15', r => r.pctB < 0.15);
  rep('%B >= 0.15', r => r.pctB >= 0.15);
  console.log('');
  rep('ADX < 25 (quiet)', r => r.adx < 25);
  rep('ADX 25-45', r => r.adx >= 25 && r.adx < 45);
  rep('ADX >= 45 (crash trend)', r => r.adx >= 45);
  console.log('');
  rep('4h RSI < 40', r => r.rsi4 < 40);
  rep('4h RSI < 50', r => r.rsi4 < 50);
  rep('4h RSI >= 50', r => r.rsi4 >= 50);
  console.log('');
  rep('volume >= 1.0x', r => r.vol >= 1.0);
  rep('volume < 1.0x', r => r.vol < 1.0);
  rep('ATR reg < 1.5', r => r.atrReg < 1.5);
  rep('ATR reg >= 1.5', r => r.atrReg >= 1.5);
  rep('close above EMA50', r => r.aboveE50);
  rep('close below EMA50', r => !r.aboveE50);
  console.log('\nCOMBOS');
  rep('trend + BTC up + Stoch<20 rising', r => r.up && r.btcUp === 1 && r.stoch < 20 && r.stochRising);
  rep('trend + BTC up', r => r.up && r.btcUp === 1);
  rep('(trend & BTC up) or panic', r => (r.up && r.btcUp === 1) || !r.up);
  rep('Stoch<20 rising OR panic', r => (r.stoch < 20 && r.stochRising) || !r.up);
  rep('BTC up + %B<0.15', r => r.btcUp === 1 && r.pctB < 0.15);
}

main();
