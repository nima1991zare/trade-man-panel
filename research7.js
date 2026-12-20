/**
 * Research harness #7 — read-only. Bootstrap the dip edge to separate skill from
 * a lucky trade order, and find the sizing that survives bad luck.
 *
 *   node research7.js
 */
const fs = require('fs');
const path = require('path');
const agent = require('./agent');
const CACHE = process.env.RESEARCH_CACHE || 'C:/Users/nima1/AppData/Local/Temp/opencode/klines';
const COINS = (process.env.R_COINS || 'ETHUSDT,GRAMUSDT,DOTUSDT,XRPUSDT,XLMUSDT,ADAUSDT,SOLUSDT,ZECUSDT').split(',');
const DAYS = Number(process.env.R_DAYS || 1100);
const FEE = 0.0013, MARGIN_FEE_DAY = 0.0005;

function dipSignals(c, I) {
  const out = [];
  for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
    const v = agent.dipVerdict(c, I, i, 'X');
    if (v.grade !== 'A+') continue;
    const sim = agent.simulateDip(c, i, { atr: I.atr[i], strategy: 'dip' });
    if (!sim) break;
    out.push({ bar: c[i].t, sim, setup: v.setup });
    i += sim.bars;
  }
  return out;
}

// deterministic RNG so the numbers are reproducible
function mulberry(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

function main() {
  const data = {};
  for (const m of COINS) { const f = path.join(CACHE, `${m}-${DAYS}.json`); if (fs.existsSync(f)) data[m] = JSON.parse(fs.readFileSync(f, 'utf8')); }
  let dip = [];
  for (const [m, c] of Object.entries(data)) { const I = agent.dipIndicators(c); dip.push(...dipSignals(c, I)); }
  const pcts = dip.map(t => {
    const days = Math.max(1, Math.ceil(t.sim.bars / 24));
    return t.sim.pct - MARGIN_FEE_DAY * days; // assume leverage > 1 => margin fee
  });
  const n = pcts.length;
  const mean = pcts.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(pcts.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
  console.log(`dip trades: n=${n}  mean=${(mean * 100).toFixed(2)}%/trade  sd=${(sd * 100).toFixed(2)}%  worst=${(Math.min(...pcts) * 100).toFixed(1)}%`);

  // Kelly: maximise E[log(1 + f*pct)] over f = notional / wallet
  let bestF = 0, bestG = -Infinity;
  for (let f = 0.1; f <= 12; f += 0.05) {
    let g = 0, ok = true;
    for (const p of pcts) { const r = 1 + f * p; if (r <= 0) { ok = false; break; } g += Math.log(r); }
    if (!ok) continue;
    g /= n; if (g > bestG) { bestG = g; bestF = f; }
  }
  console.log(`Kelly-optimal notional = ${bestF.toFixed(2)}x the wallet (today = 5.00x => ${(5 / bestF * 100).toFixed(0)}% of Kelly)`);
  console.log('\nsizing        median x     p5 x    p95 x   P(-50% DD)  P(lose money)  P(-80% DD)');

  const rnd = mulberry(42);
  const N = 164, PATHS = 4000;
  for (const f of [5, 3, 2.4, 2, 1.6, 1.2, 1, 0.8, 0.5, 0.35, 0.25]) {
    const ends = [], dds = []; let loss = 0, half = 0, deep = 0;
    for (let p = 0; p < PATHS; p++) {
      let eq = 1, peak = 1, dd = 0;
      for (let k = 0; k < N; k++) {
        const r = pcts[Math.floor(rnd() * n)];
        eq *= 1 + f * r; if (eq <= 0.02) { eq = 0.02; }
        peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
      }
      ends.push(eq); dds.push(dd);
      if (eq < 1) loss++;
      if (dd >= 0.5) half++;
      if (dd >= 0.8) deep++;
    }
    ends.sort((a, b) => a - b);
    console.log(`${f.toFixed(2)}x wallet  x${ends[PATHS >> 1].toFixed(2).padStart(8)}  x${ends[Math.floor(PATHS * 0.05)].toFixed(2).padStart(6)}  x${ends[Math.floor(PATHS * 0.95)].toFixed(2).padStart(7)}   ${(half / PATHS * 100).toFixed(0).padStart(6)}%     ${(loss / PATHS * 100).toFixed(0).padStart(6)}%      ${(deep / PATHS * 100).toFixed(0).padStart(5)}%`);
  }
  console.log('\n(one stop at each size, for reference, at the p50/p90 stop width of 6.3% / 14.8%)');
  for (const f of [5, 2.4, 1, 0.5]) console.log(`  ${f}x: p50 stop = -${(f * 0.063 * 100).toFixed(0)}% of wallet, p90 stop = -${Math.min(95, f * 0.148 * 100).toFixed(0)}% of wallet`);
}

main();
