// Research-only decision sheet. Never edits the running watchlist or agent code.
const fs=require('fs');
const path=require('path');
const dir=__dirname;
const x=JSON.parse(fs.readFileSync(path.join(dir,'coin-review.json')));
const liq=JSON.parse(fs.readFileSync(path.join(dir,'current-liquidity.json')));
const byMarket=Object.fromEntries(liq.rows.map(r=>[r.market,r]));
const notes={
  AAVEUSDT:'Recent gain, but older three-year portfolio return and drawdown worsened.',
  SUIUSDT:'Only one pre-2026 signal; spread crossed the 0.5% gate during checks. Paper candidate.',
  MAGICUSDT:'Profitable model, but current volume and spread fail live gates.',
  '1B_BABYDOGEUSDT':'Only four signals; current volume and spread fail live gates.',
  NOTUSDT:'Only eight signals; current volume fails live gate.',
  SOLUSDT:'Recent removal helps, but older three-year removal sharply worsens return and drawdown.',
  ETHUSDT:'Three-year removal helps; latest one-year removal hurts both tested segments.',
  ZECUSDT:'2026 removal cuts drawdown, but older three-year removal sharply cuts profit and trades.',
};
function status(r){
  if(r.inWatch) return 'KEEP (current; no confirmed removal)';
  if(r.market==='SUIUSDT') return 'EXCLUDE FROM LIVE; PAPER CANDIDATE';
  return 'EXCLUDE FROM LIVE';
}
function reason(r){
  if(notes[r.market]) return notes[r.market];
  if(r.inWatch) return 'Removing it lowers profit in at least one tested segment; no stable removal case.';
  const q=byMarket[r.market];
  if(!q?.passesStaticGate) return 'Current volume/spread gate fails; historical result cannot justify live entry.';
  if(r.oldDeltaDdPct>0 || r.recentDeltaDdPct>0) return 'Adding it increased modeled drawdown in at least one segment.';
  if(r.oldDeltaProfitPct<=0 || r.recentDeltaProfitPct<=0) return 'Adding it did not improve modeled profit in both segments.';
  return 'Too few independent trades or insufficient longer-period evidence.';
}
const rows=x.coinReview.map(r=>({market:r.market, decision:status(r), oldProfitDeltaPct:r.oldDeltaProfitPct,
  recentProfitDeltaPct:r.recentDeltaProfitPct, oldDrawdownDeltaPct:r.oldDeltaDdPct,
  recentDrawdownDeltaPct:r.recentDeltaDdPct, signals:r.signals, currentGate:!!byMarket[r.market]?.passesStaticGate, reason:reason(r)}));
const h=['# Research-only decisions for 65 Nobitex USDT 5x buy-enabled markets','','This list does not change the running agent. “Keep” means retain the existing live watchlist pending further evidence; “exclude” means remain outside that watchlist. The current live liquidity guard can still skip a kept market. Profit/drawdown deltas compare adding an excluded coin, or removing an existing coin, against the current eight-market portfolio over the cached one-year split. Positive profit delta favors the trial; positive drawdown delta means more risk. These are model results, not forecasts.','','| Market | Decision | Older profit Δ | Recent profit Δ | Older DD Δ | Recent DD Δ | Signals | Current static gate | Reason |','| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |'];
for(const r of rows)h.push(`| ${r.market} | ${r.decision} | ${r.oldProfitDeltaPct>=0?'+':''}${r.oldProfitDeltaPct}% | ${r.recentProfitDeltaPct>=0?'+':''}${r.recentProfitDeltaPct}% | ${r.oldDrawdownDeltaPct>=0?'+':''}${r.oldDrawdownDeltaPct} pp | ${r.recentDrawdownDeltaPct>=0?'+':''}${r.recentDrawdownDeltaPct} pp | ${r.signals} | ${r.currentGate?'pass':'fail'} | ${r.reason} |`);
h.push('','Current static gate is volume ≥10,000 USDT and spread ≤0.5% at one snapshot; it excludes account borrowing limits, position-size/volume share, and future market changes. Older and recent one-year slices start independently at 74 USDT; they must not be added together. Review `long-review.json` for the multi-year removal tests.');
fs.writeFileSync(path.join(dir,'coin-decisions.json'),JSON.stringify(rows,null,2));
fs.writeFileSync(path.join(dir,'COIN-DECISIONS.md'),h.join('\n')+'\n');
console.log(JSON.stringify({total:rows.length,keep:rows.filter(r=>r.decision.startsWith('KEEP')).length,exclude:rows.filter(r=>r.decision.startsWith('EXCLUDE')).length,paper:rows.filter(r=>r.decision.includes('PAPER')).map(r=>r.market)},null,2));
