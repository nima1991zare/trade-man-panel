// Diagnose API connectivity and learning pipeline. Deleted after run.
const db = require('better-sqlite3')('nobitex-panel.db');
console.log('=== BRAIN ===');
console.log(JSON.stringify(db.prepare('SELECT * FROM agent_brain').all()));
console.log('\n=== LEARN LOG ===');
console.log(JSON.stringify(db.prepare('SELECT * FROM agent_learn_log ORDER BY id DESC LIMIT 5').all()));
console.log('\n=== CLOSED TRADES WITH PREDICTIONS ===');
const judged = db.prepare("SELECT id,market,side,pnl_usdt,ml_pwin,ml_said,feat_json FROM agent_positions WHERE status='closed' AND feat_json<>'' AND ml_said IS NOT NULL ORDER BY closed_at DESC LIMIT 10").all();
console.log('Count:', judged.length);
for (const r of judged) console.log(JSON.stringify(r).slice(0,200));
console.log('\n=== OPEN POSITIONS ===');
console.log(JSON.stringify(db.prepare("SELECT * FROM agent_positions WHERE status='open'").all()));
console.log('\n=== AGENT CONFIG ===');
console.log(JSON.stringify(db.prepare('SELECT account_id,live_enabled,last_run,last_note FROM agent_config').all()));
console.log('\n=== RECENT ERRORS FROM LOGS (if any) ===');
try {
  const fs = require('fs');
  const log = fs.readFileSync('agent.log','utf8').slice(-2000);
  console.log(log);
} catch(e) { console.log('no agent.log'); }
process.exit(0);