// Research only. Reads public candle cache and public margin eligibility;
// never imports server.js, touches the account DB, or sends an order.
const fs = require('fs');
const path = require('path');
const bt = require('../../backtest');
const cache = 'C:/Users/nima1/AppData/Local/Temp/nobitex-research-20261115';
const eligible = JSON.parse(fs.readFileSync(path.join(__dirname, 'eligible-markets.json'))).markets;
const watch = ['ETHUSDT', 'GRAMUSDT', 'DOTUSDT', 'XRPUSDT', 'XLMUSDT', 'ADAUSDT', 'SOLUSDT', 'ZECUSDT'];
const data = Object.fromEntries(eligible.map(m => [m, JSON.parse(fs.readFileSync(path.join(cache, m + '.json')))]));
const btc = data.BTCUSDT;
const split = Date.UTC(2026, 7, 1); // fixed before scoring candidates: older selection, newer check
const start = 74, lev = 5;
const signals = {};
for (const m of eligible) signals[m] = bt.replay({ [m]: data[m] }, { strategy: 'dip', btc, shorts: true });
function score(coins, lo = 0, hi = Infinity) {
  const all = coins.flatMap(m => signals[m] || []).filter(t => t.bar >= lo && t.bar < hi);
  const taken = bt.applyLive(all, lev, start);
  let eq = start, peak = start, dd = 0, wins = 0;
  for (const t of taken) {
    eq *= 1 + t.frac * t.sim.pct;
    peak = Math.max(peak, eq);
    dd = Math.max(dd, 1 - eq / peak);
    if (t.sim.pct > 0) wins++;
  }
  return { signals: all.length, trades: taken.length, wins, end: +eq.toFixed(2), profitPct: +((eq / start - 1) * 100).toFixed(2), maxDdPct: +(dd * 100).toFixed(2) };
}
const older = [0, split], newer = [split, Infinity];
const base = { full: score(watch), older: score(watch, ...older), newer: score(watch, ...newer) };
const all = { full: score(eligible), older: score(eligible, ...older), newer: score(eligible, ...newer) };
const coinReview = eligible.map(m => {
  const inWatch = watch.includes(m);
  const trial = inWatch ? watch.filter(x => x !== m) : [...watch, m];
  const old = score(trial, ...older), recent = score(trial, ...newer);
  return { market: m, inWatch, bars: data[m].length, signals: signals[m].length,
    oldDeltaProfitPct: +(old.profitPct - base.older.profitPct).toFixed(2), oldDeltaDdPct: +(old.maxDdPct - base.older.maxDdPct).toFixed(2), oldDeltaTrades: old.trades - base.older.trades,
    recentDeltaProfitPct: +(recent.profitPct - base.newer.profitPct).toFixed(2), recentDeltaDdPct: +(recent.maxDdPct - base.newer.maxDdPct).toFixed(2), recentDeltaTrades: recent.trades - base.newer.trades };
});
const sets = {
  base: watch,
  withoutSOL: watch.filter(x => x !== 'SOLUSDT'),
  withAAVE: [...watch, 'AAVEUSDT'],
  withSUI: [...watch, 'SUIUSDT'],
  withAAVEandSUI: [...watch, 'AAVEUSDT', 'SUIUSDT'],
  withoutSOLwithAAVEandSUI: [...watch.filter(x => x !== 'SOLUSDT'), 'AAVEUSDT', 'SUIUSDT'],
  withMAGIC: [...watch, 'MAGICUSDT'], // currently fails live volume/spread gate; research only
};
const combos = Object.fromEntries(Object.entries(sets).map(([name, coins]) => [name, { full: score(coins), older: score(coins, ...older), newer: score(coins, ...newer) }]));
const out = { generatedAt: new Date().toISOString(), eligibilityCheckedAt: JSON.parse(fs.readFileSync(path.join(__dirname, 'eligible-markets.json'))).checkedAtUtc,
  sourceCache: cache, cacheEnd: new Date(Math.max(...btc.map(x => x.t))).toISOString(), splitAt: new Date(split).toISOString(), startUsdt: start, lev,
  method: 'Existing dip + Rally Short replay, one wallet/one position, fees and margin interest, no live filters or trained exit selector',
  watch, eligibleCount: eligible.length, base, all, coinReview, combos };
fs.writeFileSync(path.join(__dirname, 'coin-review.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ base, all, combos, candidates: coinReview.filter(x => !x.inWatch && x.oldDeltaProfitPct > 0 && x.recentDeltaProfitPct > 0 && x.oldDeltaDdPct <= 0 && x.recentDeltaDdPct <= 0), removals: coinReview.filter(x => x.inWatch && x.oldDeltaProfitPct > 0 && x.recentDeltaProfitPct > 0 && x.oldDeltaDdPct <= 0 && x.recentDeltaDdPct <= 0) }, null, 2));
