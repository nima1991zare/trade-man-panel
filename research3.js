/**
 * Research harness #3 — read-only. Answers:
 *  - trend dips vs panic dips (which one actually earns)
 *  - do 2–3 slots take more trades without more risk?
 *  - does a stop-width cap help at 5x?
 *  - best low-risk combo
 *
 *   node research3.js
 */
const fs = require('fs');
const path = require('path');
const agent = require('./agent');

const CACHE = process.env.RESEARCH_CACHE || 'C:/Users/nima1/AppData/Local/Temp/opencode/klines';
const COINS = (process.env.R_COINS || 'ETHUSDT,GRAMUSDT,DOTUSDT,XRPUSDT,XLMUSDT,ADAUSDT,SOLUSDT,ZECUSDT').split(',');
const DAYS = Number(process.env.R_DAYS || 1100);
const FEE = 0.0013, MARGIN_FEE_DAY = 0.0005, START = 10, LEV = Number(process.env.R_LEV || 5);

function applySlots(trades, lev, slots, riskPct) {
  const busy = new Array(slots).fill(0);
  let wallet = START, n = 0, wins = 0, skipped = 0, peak = 1, eq = 1, dd = 0, blown = false;
  const out = [];
  for (const t of [...trades].sort((a, b) => a.bar - b.bar)) {
    let s = -1;
    for (let k = 0; k < slots; k++) if (busy[k] <= t.bar) { s = k; break; }
    if (s < 0) { skipped++; continue; }
    const L = Math.min(lev, t.levMax || lev);
    const dist = Math.abs(t.sim.entry - t.sim.sl) / t.sim.entry;
    let notional;
    if (riskPct) {
      if (!(dist > 0)) continue;
      notional = Math.min(wallet * riskPct / dist, wallet * L / slots * 0.995);
    } else {
      notional = wallet / slots / (1 + 2 * FEE) * 0.995 * L;
    }
    if (notional < 0.5) continue;
    const days = Math.max(1, Math.ceil(t.sim.bars / 24));
    const levUsed = notional / wallet;
    let pct = t.sim.pct - (levUsed > 1 ? MARGIN_FEE_DAY * days : 0);
    if (levUsed > 1 && pct * levUsed < -0.9) pct = -0.9 / levUsed;
    const g = levUsed * pct;
    wallet += notional * pct;
    n++; if (g > 0) wins++;
    eq *= 1 + g; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
    busy[s] = t.bar + (t.sim.bars + 1) * 3600e3;
    out.push({ ...t, g });
    if (wallet < 0.5) { blown = true; break; }
  }
  return { n, win: n ? wins / n * 100 : 0, mult: wallet / START, dd: dd * 100, skipped, blown, out };
}
const years = (trades, lev, slots, riskPct) => {
  const ys = {};
  for (const t of trades) (ys[new Date(t.bar).getUTCFullYear()] ||= []).push(t);
  return Object.entries(ys).map(([y, X]) => { const r = applySlots(X, lev, slots, riskPct); return `${y} x${r.mult.toFixed(2)}/-${r.dd.toFixed(0)}%n${r.n}`; }).join(' · ');
};

function dipSignals(c, I) {
  const out = [];
  for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
    const v = agent.dipVerdict(c, I, i, 'X');
    if (v.grade !== 'A+') continue;
    const sim = agent.simulateDip(c, i, { atr: I.atr[i], strategy: 'dip' });
    if (!sim) break;
    const stopPct = Math.abs(sim.entry - sim.sl) / sim.entry;
    out.push({ bar: c[i].t, sim, levMax: v.setup === 'trend' ? 99 : agent.DIP.panicLevMax, setup: v.setup, stopPct });
    i += sim.bars;
  }
  return out;
}
function shortSignals(c, I, btc, BI) {
  const out = [];
  for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
    const bd = agent.btcDownAt(btc, BI, c[i].t);
    if (bd !== 1) continue;
    const v = agent.shortVerdict(c, I, i, 'X', bd);
    if (v.grade !== 'A+') continue;
    const sim = agent.simulateShort(c, i, { atr: I.atr[i] });
    if (!sim) break;
    out.push({ bar: c[i].t, sim, levMax: 99, setup: 'rally', stopPct: Math.abs(sim.entry - sim.sl) / sim.entry });
    i += sim.bars;
  }
  return out;
}

function main() {
  const data = {};
  for (const m of [...COINS, 'BTCUSDT']) {
    const f = path.join(CACHE, `${m}-${DAYS}.json`);
    if (fs.existsSync(f)) data[m] = JSON.parse(fs.readFileSync(f, 'utf8'));
  }
  const btc = data.BTCUSDT, BI = agent.dipIndicators(btc);
  const coins = Object.fromEntries(Object.entries(data).filter(([m]) => m !== 'BTCUSDT'));
  let dip = [], sh = [];
  for (const [m, c] of Object.entries(coins)) {
    const I = agent.dipIndicators(c);
    dip.push(...dipSignals(c, I).map(t => ({ ...t, market: m })));
    sh.push(...shortSignals(c, I, btc, BI).map(t => ({ ...t, market: m })));
  }
  dip.sort((a, b) => a.bar - b.bar); sh.sort((a, b) => a.bar - b.bar);
  const line = (label, r) => console.log(`${label.padEnd(52)} n=${String(r.n).padStart(4)} win=${r.win.toFixed(0).padStart(3)}% x${r.mult.toFixed(2).padStart(8)} dd=-${r.dd.toFixed(0).padStart(3)}%${r.blown ? ' BLOWN' : ''}`);

  console.log('\n=== A. trend dips vs panic dips (per-trade expectancy, x = leveraged if traded alone) ===');
  for (const setup of ['trend', 'panic']) {
    const set = dip.filter(t => t.setup === setup);
    const p = set.map(t => t.sim.pct).sort((a, b) => a - b);
    const mean = p.reduce((a, b) => a + b, 0) / p.length;
    console.log(`${setup.padEnd(6)} signals=${String(set.length).padStart(3)}  mean=${(mean * 100).toFixed(2)}%  median=${(p[p.length >> 1] * 100).toFixed(2)}%  worst=${(p[0] * 100).toFixed(1)}%  win=${(set.filter(t => t.sim.pct > 0).length / set.length * 100).toFixed(0)}%  levMax=${set[0].levMax}`);
    line(`  ${setup} alone (slots=1)`, applySlots(set, LEV, 1, null));
    line(`  ${setup} alone @2x`, applySlots(set, 2, 1, null));
  }

  console.log('\n=== B. more slots = more trades (whole wallet split between slots) ===');
  for (const slots of [1, 2, 3, 4]) {
    const r = applySlots(dip, LEV, slots, null);
    line(`dip, ${slots} slot(s), whole wallet split, ${LEV}x/slot`, r);
    console.log(`   years: ${years(dip, LEV, slots, null)}`);
  }
  console.log('\n=== C. slots + risk-% sizing (the low-risk version) ===');
  for (const slots of [1, 2, 3]) {
    for (const rp of [0.03, 0.02]) {
      const r = applySlots(dip, LEV, slots, rp);
      line(`dip, ${slots} slot(s), risk ${(rp * 100).toFixed(0)}%/trade`, r);
      console.log(`   years: ${years(dip, LEV, slots, rp)}`);
    }
  }

  console.log('\n=== D. stop-width cap (skip dips whose 4-ATR stop is wider than X% of price) ===');
  for (const cap of [0.06, 0.08, 0.10, 0.12]) {
    const set = dip.filter(t => t.stopPct <= cap);
    line(`dip, stop <= ${(cap * 100).toFixed(0)}% of price (${LEV}x)`, applySlots(set, LEV, 1, null));
  }
  const all = dip.map(t => t.stopPct).sort((a, b) => a - b);
  console.log(`   stop width median ${(all[all.length >> 1] * 100).toFixed(2)}%  p90 ${(all[Math.floor(all.length * 0.9)] * 100).toFixed(2)}%  max ${(all[all.length - 1] * 100).toFixed(1)}%`);

  console.log('\n=== E. shorts: add or drop? (best long config = 2 slots, risk 2%) ===');
  const both = (slots, rp, sht) => applySlots([...dip, ...sht].sort((a, b) => a.bar - b.bar), LEV, slots, rp);
  line('dip only, 2 slots, risk 2%', both(2, 0.02, []));
  line('dip + short, 2 slots, risk 2%', both(2, 0.02, sh));
  line('dip + short capped @2x, 2 slots, risk 2%', both(2, 0.02, sh.map(t => ({ ...t, levMax: 2 }))));
  console.log('\n=== F. whole-wallet single slot reference (what the panel does today) ===');
  line(`dip only, 1 slot, whole wallet, ${LEV}x`, applySlots(dip, LEV, 1, null));
  line('dip + short, 1 slot, whole wallet, 5x', applySlots([...dip, ...sh].sort((a, b) => a.bar - b.bar), LEV, 1, null));
  console.log(`   unreachable dip signals left on the table with 1 slot: ${(applySlots(dip, LEV, 1, null).skipped)}`);
}

main();
