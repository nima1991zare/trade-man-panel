// Read-only download of an independent prior-year ETH futures dataset.
const fs=require('fs');
const path=require('path');
const os=require('os');
const BASE='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision/data/futures/um/monthly';
const DIR=path.join(os.tmpdir(),'eth-trend-binance-202411-202510');
const months=[];
for(let y=2024,m=10;y<2025||m<=10;m++){if(m>12){y++;m=1;}months.push(`${y}-${String(m).padStart(2,'0')}`);}
const jobs=[];
for(const month of months){for(const kind of ['klines','fundingRate']){
  const name=kind==='klines'?`ETHUSDT-15m-${month}.zip`:`ETHUSDT-fundingRate-${month}.zip`;
  const remote=kind==='klines'?`${BASE}/klines/ETHUSDT/15m/${name}`:`${BASE}/fundingRate/ETHUSDT/${name}`;
  jobs.push({name,kind,remote,local:path.join(DIR,kind,name)});
}}
async function get(job){
  fs.mkdirSync(path.dirname(job.local),{recursive:true});
  if(fs.existsSync(job.local)&&fs.statSync(job.local).size>200)return;
  let err;
  for(let retry=0;retry<5;retry++){
    try{const r=await fetch(job.remote,{signal:AbortSignal.timeout(60000)});
      if(!r.ok)throw new Error(`HTTP ${r.status}`);
      const b=Buffer.from(await r.arrayBuffer());
      if(b[0]!==0x50||b[1]!==0x4b)throw new Error('not a ZIP');
      fs.writeFileSync(job.local,b);return;
    }catch(e){err=e;await new Promise(resolve=>setTimeout(resolve,500*(retry+1)));}
  }
  throw new Error(`${job.name}: ${err}`);
}
(async()=>{let next=0,done=0;const errors=[];
  await Promise.all(Array.from({length:2},async()=>{while(next<jobs.length){const job=jobs[next++];
    try{await get(job);}catch(e){errors.push(String(e));}done++;}}));
  console.log(JSON.stringify({done,errors,dir:DIR}));
  if(errors.length)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1});
