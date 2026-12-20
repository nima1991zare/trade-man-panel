// Isolated, causal trial: SMC FVG on candle i is known at i+1 close; buy at i+2 open.
// Additional signal only; existing dip/short logic and live service are untouched.
const fs = require('fs');
const path = require('path');
const agent = require('../../agent');
const bt = require('../../backtest');
const cache = 'C:/Users/nima1/AppData/Local/Temp/nobitex-research-20261115';
const info = JSON.parse(fs.readFileSync(path.join(__dirname,'smc-fvg-signals.json')));
const watch = Object.keys(info);
const data = Object.fromEntries([...watch,'BTCUSDT'].map(m=>[m,JSON.parse(fs.readFileSync(path.join(cache,m+'.json')))]));
const base = watch.flatMap(m=>bt.replay({[m]:data[m]}, {strategy:'dip',btc:data.BTCUSDT,shorts:true}));
function generate(rsiMax) {
  const out=[];
  for(const m of watch){
    const c=data[m], I=agent.dipIndicators(c);
    let busy=-1;
    for(const i of info[m].bullConfirmedIndices){
      if(i<agent.DIP.minBars || i>=c.length-2 || i<=busy) continue;
      const atr=I.atr[i], close=c[i].c, rsi=I.rsi[i];
      if(!(atr>0 && close>I.e200[i] && close>I.e1200[i] && rsi<rsiMax)) continue;
      const A={setup:'fvg',strategy:'dip',bias:'Long',barT:c[i].t,entry:close,close,atr,
        sl:close-4*atr,tp2:close+atr,risk:4*atr,pattern:'confirmed-bull-fvg'};
      const sim=agent.simulateDip(c,i,A);
      if(!sim) continue;
      out.push({market:m,bar:c[i].t,A,sim});
      busy=i+sim.bars;
    }
  }
  return out;
}
function score(signals,lo=0,hi=Infinity){
  const all=signals.filter(t=>t.bar>=lo&&t.bar<hi);
  const trades=bt.applyLive(all,5,74);
  let eq=74,peak=74,dd=0,wins=0;
  for(const t of trades){eq*=1+t.frac*t.sim.pct;peak=Math.max(peak,eq);dd=Math.max(dd,1-eq/peak);if(t.sim.pct>0)wins++;}
  return {signals:all.length,trades:trades.length,wins,end:+eq.toFixed(2),profitPct:+((eq/74-1)*100).toFixed(2),maxDdPct:+(100*dd).toFixed(2)};
}
const split=Date.UTC(2026,7,1);
const periods={older:[0,split],newer:[split,Infinity],full:[0,Infinity]};
const sets={baseline:base};
for(const rsi of [40,50,60]){const fvg=generate(rsi);sets['fvgOnlyRsi'+rsi]=fvg;sets['withFvgRsi'+rsi]=[...base,...fvg];}
const out=Object.fromEntries(Object.entries(sets).map(([name,s])=>[name,Object.fromEntries(Object.entries(periods).map(([p,[lo,hi]])=>[p,score(s,lo,hi)]))]));
fs.writeFileSync(path.join(__dirname,'smc-trial.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify(out,null,2));
