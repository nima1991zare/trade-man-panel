// Isolated separate-strategy trials on public Nobitex 1h candles.
// These rules never import server.js or touch live config/positions.
const fs=require('fs');
const path=require('path');
const agent=require('../../agent');
const bt=require('../../backtest');
const cache='C:/Users/nima1/AppData/Local/Temp/nobitex-research-20261115';
const watch=['ETHUSDT','GRAMUSDT','DOTUSDT','XRPUSDT','XLMUSDT','ADAUSDT','SOLUSDT','ZECUSDT'];
const data=Object.fromEntries([...watch,'BTCUSDT'].map(m=>[m,JSON.parse(fs.readFileSync(path.join(cache,m+'-3y.json')))]));
const end=data.BTCUSDT.at(-1).t;
for(const m of Object.keys(data))data[m]=data[m].filter(b=>b.t<=end);
const baseline=watch.flatMap(m=>bt.replay({[m]:data[m]}, {strategy:'dip',btc:data.BTCUSDT,shorts:true}));
const RULES={
  breakout20:{name:'20-hour uptrend breakout',maxBars:48,tpAtr:2,slAtr:2,
    signal:(c,I,i,hi20)=>c[i].c>hi20 && c[i].c>I.e200[i] && c[i].c>I.e1200[i] && I.rsi[i]>=55 && I.rsi[i]<=75},
  ema50Reclaim:{name:'EMA50 reclaim after pullback',maxBars:36,tpAtr:1.5,slAtr:2,
    signal:(c,I,i)=>c[i-1].c<=I.e50[i-1] && c[i].c>I.e50[i] && c[i].c>I.e200[i] && c[i].c>I.e1200[i] && I.rsi[i]>=45 && I.rsi[i]<=65},
};
function simulate(c,i,atr,R){
  if(i+1>=c.length)return null;
  const entry=c[i+1].o,stop=entry-R.slAtr*atr,target=entry+R.tpAtr*atr;
  if(!(entry>0&&stop>0&&target>entry))return null;
  for(let k=i+1;k<c.length;k++){
    const b=c[k];let exit=null,out='';
    if(b.l<=stop){exit=Math.min(b.o,stop);out='stop-loss';}
    else if(b.h>=target){exit=Math.max(b.o,target);out='take-profit';}
    else if(k-i>=R.maxBars){exit=b.c;out='time-stop';}
    if(exit!==null){const pct=(exit*(1-0.0013)-entry*(1+0.0013))/entry;
      return {pct,r:pct*entry/(entry-stop),out,bars:k-i,entry,tp:target,sl:stop};}
  }
  return null;
}
function generate(key,R){
  const all=[];
  for(const m of watch){const c=data[m],I=agent.dipIndicators(c);let until=-1;
    for(let i=agent.DIP.minBars;i<c.length-2;i++){
      if(i<=until)continue;
      let hi20=-Infinity;
      for(let j=i-20;j<i;j++)hi20=Math.max(hi20,c[j].h);
      if(!R.signal(c,I,i,hi20))continue;
      const sim=simulate(c,i,I.atr[i],R);if(!sim)continue;
      all.push({market:m,bar:c[i].t,A:{setup:key,strategy:key,bias:'Long',atr:I.atr[i]},sim});
      until=i+sim.bars;
    }
  }
  return all;
}
function score(signals,lo,hi,lev=5){
  const all=signals.filter(t=>t.bar>=lo&&t.bar<hi);
  const taken=bt.applyLive(all,lev,74);let eq=74,peak=74,dd=0,wins=0;
  for(const t of taken){eq*=1+t.frac*t.sim.pct;peak=Math.max(peak,eq);dd=Math.max(dd,1-eq/peak);if(t.sim.pct>0)wins++;}
  return {signals:all.length,trades:taken.length,wins,endUsdt:+eq.toFixed(2),returnPct:+((eq/74-1)*100).toFixed(2),maxDdPct:+(100*dd).toFixed(2)};
}
const periods={older:[0,Date.UTC(2026,0,1)],year2026:[Date.UTC(2026,0,1),Infinity],lastYear:[Date.UTC(2025,10,15),Infinity]};
const sets={currentDipAndShort:baseline};for(const [key,R] of Object.entries(RULES))sets[key]=generate(key,R);
const results=Object.fromEntries(Object.entries(sets).map(([key,s])=>[key,Object.fromEntries(Object.entries(periods).map(([period,[lo,hi]])=>[period,score(s,lo,hi)]))]));
const lowerLeverage=Object.fromEntries(Object.entries(sets).map(([key,s])=>[key,Object.fromEntries([1,2,3].map(lev=>[lev,{older:score(s,...periods.older,lev),year2026:score(s,...periods.year2026,lev)}]))]));
const out={generatedAt:new Date().toISOString(),dataEnds:new Date(end).toISOString(),leverage:5,startUsdt:74,fees:'0.13% each side plus model margin interest',rules:RULES,results,lowerLeverage};
fs.writeFileSync(path.join(__dirname,'alternative-strategies.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify(results,null,2));
