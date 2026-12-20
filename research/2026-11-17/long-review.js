// Research-only three-year check of the current watchlist and SOL removal.
const fs = require('fs');
const path = require('path');
const bt = require('../../backtest');
const cache = 'C:/Users/nima1/AppData/Local/Temp/nobitex-research-20261115';
const watch = ['ETHUSDT','GRAMUSDT','DOTUSDT','XRPUSDT','XLMUSDT','ADAUSDT','SOLUSDT','ZECUSDT'];
const candidates = ['AAVEUSDT','SUIUSDT'];
const data = Object.fromEntries([...watch, ...candidates, 'BTCUSDT'].map(m => [m, JSON.parse(fs.readFileSync(path.join(cache, m + '-3y.json')))]));
const cutoff = data.BTCUSDT.at(-1).t;
const signals = Object.fromEntries([...watch,...candidates].map(m => [m, bt.replay({[m]:data[m].filter(b=>b.t<=cutoff)}, {strategy:'dip', btc:data.BTCUSDT, shorts:true})]));
function score(coins, lo, hi) {
  const all = coins.flatMap(m => signals[m]).filter(t => t.bar >= lo && t.bar < hi);
  const taken = bt.applyLive(all, 5, 74);
  let eq = 74, peak = 74, dd = 0;
  for (const t of taken) { eq *= 1 + t.frac*t.sim.pct; peak = Math.max(peak,eq); dd = Math.max(dd, 1-eq/peak); }
  return {signals:all.length,trades:taken.length,end:+eq.toFixed(2),profitPct:+((eq/74-1)*100).toFixed(2),maxDdPct:+(dd*100).toFixed(2)};
}
const sets = {base:watch, ...Object.fromEntries(watch.map(m=>['without'+m.replace('USDT',''),watch.filter(x=>x!==m)])), withAAVE:[...watch,'AAVEUSDT'], withSUI:[...watch,'SUIUSDT'], withAAVEandSUI:[...watch,...candidates], withoutSOLwithAAVEandSUI:[...watch.filter(x=>x!=='SOLUSDT'),...candidates]};
const periods = {selection:[0,Date.UTC(2026,0,1)],year2026:[Date.UTC(2026,0,1),Infinity],full:[0,Infinity]};
const out = Object.fromEntries(Object.entries(sets).map(([name,coins])=>[name,Object.fromEntries(Object.entries(periods).map(([period,[lo,hi]])=>[period,score(coins,lo,hi)]))]));
fs.writeFileSync(path.join(__dirname,'long-review.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify(out,null,2));
