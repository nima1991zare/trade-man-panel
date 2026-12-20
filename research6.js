/**
 * Research harness #6 — read-only. The sizing menu: how much of the wallet may a
 * single stop cost, and what does that do to return / drawdown / trade count?
 *
 *   node research6.js
 */
const fs = require('fs');
const path = require('path');
const agent = require('./agent');
const CACHE = process.env.RESEARCH_CACHE || 'C:/Users/nima1/AppData/Local/Temp/opencode/klines';
const COINS = (process.env.R_COINS || 'ETHUSDT,GRAMUSDT,DOTUSDT,XRPUSDT,XLMUSDT,ADAUSDT,SOLUSDT,ZECUSDT').split(',');
const DAYS = Number(process.env.R_DAYS || 1100);
const FEE = 0.0013, MARGIN_FEE_DAY = 0.0005, START = 10;

function applySlots(trades, lev, slots, riskPct) {
  const busy = new Array(slots).fill(0);
  let wallet = START, n = 0, wins = 0, peak = 1, eq = 1, dd = 0, worst = 0, blown = false;
  const gs = [];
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
    gs.push(g); worst = Math.min(worst, g);
    eq *= 1 + g; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak);
    busy[s] = t.bar + (t.sim.bars + 1) * 3600e3;
    if (wallet < 0.5) { blown = true; break; }
  }
  gs.sort((a, b) => a - b);
  return { n, win: n ? wins / n * 100 : 0, mult: wallet / START, dd: dd * 100, worst: worst * 100, p05: (gs[Math.floor(gs.length * 0.05)] || 0) * 100, blown };
}

function dipSignals(c, I) {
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
function shortSignals(c, I, btc, BI) {
  const out = [];
  for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
    const bd = agent.btcDownAt(btc, BI, c[i].t);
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

function main() {
  const data = {};
  for (const m of [...COINS, 'BTCUSDT']) { const f = path.join(CACHE, `${m}-${DAYS}.json`); if (fs.existsSync(f)) data[m] = JSON.parse(fs.readFileSync(f, 'utf8')); }
  const btc = data.BTCUSDT, BI = agent.dipIndicators(btc);
  const coins = Object.fromEntries(Object.entries(data).filter(([m]) => m !== 'BTCUSDT'));
  let dip = [], sh = [];
  for (const [m, c] of Object.entries(coins)) { const I = agent.dipIndicators(c); dip.push(...dipSignals(c, I).map(t => ({ ...t, market: m }))); sh.push(...shortSignals(c, I, btc, BI).map(t => ({ ...t, market: m }))); }
  dip.sort((a, b) => a.bar - b.bar); sh.sort((a, b) => a.bar - b.bar);
  const both = [...dip, ...sh].sort((a, b) => a.bar - b.bar);

  const row = (label, r) => console.log(`${label.padEnd(44)} n=${String(r.n).padStart(3)} x${r.mult.toFixed(2).padStart(7)} dd=-${r.dd.toFixed(0).padStart(3)}%  worst trade=${r.worst.toFixed(0).padStart(4)}%  p5=${r.p05.toFixed(1)}%${r.blown ? ' BLOWN' : ''}`);

  console.log('Per-trade stop width (4 ATR) percentiles:');
  const d = dip.map(t => Math.abs(t.sim.entry - t.sim.sl) / t.sim.entry).sort((a, b) => a - b);
  const pc = (q) => (d[Math.floor(d.length * q)] * 100).toFixed(1) + '%';
  console.log(`  p10 ${pc(0.1)}  p50 ${pc(0.5)}  p90 ${pc(0.9)}  max ${pc(0.99)}`);
  console.log('\nThat is why the panel\'s "whole wallet x5" loses this much of the wallet on ONE stop:');
  console.log(`  median stop: ${appLiveOne(d[Math.floor(d.length / 2)])}  p90 stop: ${appLiveOne(d[Math.floor(d.length * 0.9)])}`);

  console.log('\n=== sizing menu: max % of the wallet one stop may cost ===');
  console.log('--- 1 slot (what the panel does today) ---');
  row('no cap: whole wallet x5 (today)', applySlots(dip, 5, 1, null));
  for (const rp of [0.30, 0.20, 0.15, 0.12, 0.10, 0.08, 0.05, 0.03]) row(`cap ${(rp * 100).toFixed(0)}% of wallet / trade`, applySlots(dip, 5, 1, rp));
  console.log('--- 2 slots ---');
  row('no cap: whole wallet split x5', applySlots(dip, 5, 2, null));
  for (const rp of [0.15, 0.12, 0.10, 0.08, 0.05, 0.03]) row(`cap ${(rp * 100).toFixed(0)}% of wallet / trade`, applySlots(dip, 5, 2, rp));
  console.log('--- 3 slots ---');
  row('no cap: whole wallet split x5', applySlots(dip, 5, 3, null));
  for (const rp of [0.10, 0.08, 0.05, 0.03]) row(`cap ${(rp * 100).toFixed(0)}% of wallet / trade`, applySlots(dip, 5, 3, rp));

  console.log('\n=== same, with Rally Shorts ON (live today) ===');
  row('1 slot, no cap (live today)', applySlots(both, 5, 1, null));
  row('1 slot, cap 15%', applySlots(both, 5, 1, 0.15));
  row('2 slots, cap 10%', applySlots(both, 5, 2, 0.10));
  row('2 slots, cap 10%, short capped 2x', applySlots(both.map(t => t.setup === 'rally' ? { ...t, levMax: 2 } : t), 5, 2, 0.10));

  function appLiveOne(stopPct) {
    const at5 = -stopPct * 5 * 100;
    return `-${Math.min(90, Math.abs(at5)).toFixed(0)}% of the wallet at 5x`;
  }
}

main();
