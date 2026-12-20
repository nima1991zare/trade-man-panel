// Read-only download of Binance Vision public USDT perpetual monthly archives.
// Period tested: 2025-11-01 through 2026-10-31 UTC, October 2025 warm-up.
const fs=require('fs');
const path=require('path');
const os=require('os');
const BASE='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision/data/futures/um/monthly';
const COINS=['BTC','ETH','XRP','BNB','SOL','DOGE','TRX','ADA','HYPE','LINK'];
const DIR=process.env.EMA_VWAP_BINANCE_CACHE||path.join(os.tmpdir(),'ema-vwap-binance-202511-202610');
const MONTHS=[];for(let y=2025,m=10;y<2026||m<=10;m++){if(m>12){y++;m=1;}MONTHS.push(`${y}-${String(m).padStart(2,'0')}`);}
const jobs=[];
for(const coin of COINS){const s=coin+'USDT';for(const month of MONTHS){
  for(const kind of ['klines','fundingRate']){
    const name=kind==='klines'?`${s}-15m-${month}.zip`:`${s}-fundingRate-${month}.zip`;
    const remote=kind==='klines'?`${BASE}/klines/${s}/15m/${name}`:`${BASE}/fundingRate/${s}/${name}`;
    jobs.push({coin,month,kind,name,remote,local:path.join(DIR,kind,name)});
  }
}}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function download(j){
  fs.mkdirSync(path.dirname(j.local),{recursive:true});
  if(fs.existsSync(j.local)&&fs.statSync(j.local).size>200)return;
  let reason='';for(let n=0;n<5;n++){
    try{const r=await fetch(j.remote,{signal:AbortSignal.timeout(20000)});
      if(r.status===404)throw new Error('missing 404');
      if(!r.ok)throw new Error('HTTP '+r.status);
      const b=Buffer.from(await r.arrayBuffer());if(b.length<100||b[0]!==0x50||b[1]!==0x4b)throw new Error('not a ZIP');
      fs.writeFileSync(j.local,b);return;
    }catch(e){reason=String(e.message||e);await sleep(500*(n+1));}
  }throw new Error(j.name+' '+reason);
}
(async()=>{fs.mkdirSync(DIR,{recursive:true});let next=0,done=0;const errors=[];
  await Promise.all(Array.from({length:5},async()=>{while(next<jobs.length){const j=jobs[next++];try{await download(j);}catch(e){errors.push(String(e.message));}
    done++;if(done%20===0)console.log(`done ${done}/${jobs.length} errors ${errors.length}`);}}));
  const manifest={source:BASE,rankingDate:'2025-10-01',testFrom:'2025-11-01T00:00:00Z',testToExclusive:'2026-11-01T00:00:00Z',coins:COINS,months:MONTHS,jobs:jobs.length,errors};
  fs.writeFileSync(path.join(DIR,'manifest.json'),JSON.stringify(manifest,null,2));
  console.log(JSON.stringify({done,errors,dir:DIR}));if(errors.length)process.exitCode=1;
})().catch(e=>{console.error(e.stack||e);process.exitCode=1});
