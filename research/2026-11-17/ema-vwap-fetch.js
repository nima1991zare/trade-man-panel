// Public market data only. Never imports server.js or uses account credentials.
const fs=require('fs');
const path=require('path');
const os=require('os');
const BASE='https://apiv2.nobitex.ir';
const MARKETS=['BTCUSDT','ETHUSDT','SOLUSDT','XRPUSDT','ADAUSDT','GRAMUSDT','DOTUSDT','ZECUSDT','XLMUSDT'];
const DIR=process.env.EMA_VWAP_CACHE||path.join(os.tmpdir(),'ema-vwap-20261117');
const STEP=900, CHUNK=440*STEP;
const to=Math.floor(Date.now()/STEP)*STEP-STEP; // latest fully closed bar
const from=to-367*86400; // one-year window plus two days of warm-up
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function chunk(symbol,start,end){
  let error='';
  for(let n=0;n<6;n++){
    try{
      const url=`${BASE}/market/udf/history?symbol=${symbol}&resolution=15&from=${start}&to=${end}`;
      const r=await fetch(url,{signal:AbortSignal.timeout(20000)});
      if(r.status===429){error='429';await wait(1500*(n+1));continue;}
      if(!r.ok){error='HTTP '+r.status;await wait(500*(n+1));continue;}
      const j=await r.json();
      if(j.s==='no_data')return [];
      if(j.s!=='ok'||!Array.isArray(j.t))throw new Error('bad reply '+j.s);
      return j.t.map((t,i)=>({t:t*1000,o:+j.o[i],h:+j.h[i],l:+j.l[i],c:+j.c[i],v:+(j.v?.[i]||0)}));
    }catch(e){error=String(e.message||e);await wait(500*(n+1));}
  }
  throw new Error(`${symbol} ${new Date(start*1000).toISOString()}: ${error}`);
}
async function one(symbol){
  const map=new Map();let n=0;
  for(let a=from;a<=to;a+=CHUNK){
    const b=Math.min(to,a+CHUNK-STEP);
    const rows=await chunk(symbol,a,b);for(const row of rows)map.set(row.t,row);
    n++;if(n%20===0)process.stderr.write(symbol+' '+n+' chunks\n');
  }
  const rows=[...map.values()].sort((a,b)=>a.t-b.t);
  fs.writeFileSync(path.join(DIR,symbol+'.json'),JSON.stringify(rows));
  const expected=Math.floor((to-from)/STEP)+1;
  const stats={symbol,bars:rows.length,expected,coveragePct:+(100*rows.length/expected).toFixed(2),first:rows[0]?.t,last:rows.at(-1)?.t,
    zeroVolume:rows.filter(x=>!(x.v>0)).length};
  console.log(JSON.stringify(stats));return stats;
}
(async()=>{fs.mkdirSync(DIR,{recursive:true});const stats=[];for(const m of MARKETS)stats.push(await one(m));
  fs.writeFileSync(path.join(DIR,'metadata.json'),JSON.stringify({from,to,markets:MARKETS,stats},null,2));
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
