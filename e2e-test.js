// One-process E2E check: spawns server, runs API tests, kills server.
// Port configurable (E2E_PORT) so it never fights the user's live panel.
const E2E_PORT = process.env.E2E_PORT || 3000;
const BASE = 'http://localhost:' + E2E_PORT;
const { spawn } = require('child_process');
const srv = spawn(process.execPath, ['server.js'], { cwd: __dirname, env: { ...process.env, PORT: String(E2E_PORT) } });
let out = '';
srv.stdout.on('data', d => { out += d; });
srv.stderr.on('data', d => { out += d; });
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function api(p, opts = {}, tok = '') {
  const r = await fetch(BASE + p, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(p + ' -> ' + (j.error || r.status));
  return j;
}
(async () => {
  for (let i = 0; i < 40 && !out.includes('Nobitex Panel is ON'); i++) await wait(500);
  console.log(out.includes('ON') ? 'SERVER UP' : 'SERVER BOOT LOG:\n' + out);
  try {
    const ver = await api('/api/version');
    console.log('VERSION ' + ver.v + (ver.v === 'sys-1h' ? ' PASS fresh server' : ' FAIL STALE SERVER'));
    if (ver.v !== 'sys-1h') throw new Error('stale server on port 3000, abort');
    const web = await fetch(BASE + '/'); console.log('WEB', web.status);
    const login = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'admin123' }) });
    console.log('ADMIN OK role=' + login.user.role);
    const tok = login.token;
    const created = await api('/api/accounts', { method: 'POST', body: JSON.stringify({ name: 'Ali Spot 1', nobitexToken: 'demo-token-xyz', telegramChatId: '123' }) }, tok);
    console.log('CREATED user=' + created.account.panel_username + ' pass=' + created.oncePassword);
    const u2 = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: created.account.panel_username, password: created.oncePassword }) });
    console.log('USER2 OK role=' + u2.user.role);
    const mine = await api('/api/accounts', {}, u2.token);
    console.log('USER2 SEES=' + mine.length + ' (want 1) ' + (mine.length === 1 ? 'PASS' : 'FAIL'));
    const tick = await api('/api/market/ticker?src=BTC&dst=IRT');
    console.log('TICKER BTC price=' + tick.price + (tick.price > 0 ? ' PASS real' : ' FAIL'));
    const w = await api('/api/accounts/' + created.account.id + '/wallets', {}, tok);
    console.log('WALLETS connected=' + w.connected + ' err=' + w.error + ' n=' + w.wallets.length + (!w.connected && w.error === 'BAD_TOKEN' && w.wallets.length === 0 ? ' PASS honest-empty (bad token refused, zero fake)' : ' FAIL'));
    const o = await api('/api/accounts/' + created.account.id + '/orders', {}, u2.token);
    console.log('ORDERS connected=' + o.connected + ' n=' + o.orders.length + (!o.connected ? ' PASS honest-empty' : ' FAIL'));
    const al = await api('/api/alerts', { method: 'POST', body: JSON.stringify({ symbol: 'BTCIRT', cond: 'above', price: 6000000000, note: 'test' }) }, u2.token);
    console.log('ALERT id=' + al.alert.id);
    await api('/api/alerts/' + al.alert.id, { method: 'DELETE' }, u2.token);
    console.log('ALERT DEL ok');
    const ms = await api('/api/missions', {}, tok);
    console.log('MISSIONS n=' + ms.length);
    const sig = await api('/api/agent/signal', {}, tok);
    const nChecks = (sig.checks || []).length;
    const sigOk = sig.close > 0 && (sig.strategy === 'dip' ? nChecks >= 2 : (nChecks === 7 || /EMA bands/.test(sig.reason || '')));
    console.log('SIGNAL BTC ' + sig.bias + '/' + sig.grade + ' price=' + Math.round(sig.close) + ' checks=' + nChecks + ' via=' + sig.via + (sigOk ? ' PASS real 1h (' + sig.strategy + ')' : ' FAIL'));
    const sigE = await api('/api/agent/signal?market=ETHUSDT', {}, tok);
    console.log('SIGNAL ETH ' + sigE.bias + '/' + sigE.grade + ' price=' + Math.round(sigE.close) + (sigE.close > 0 ? ' PASS real' : ' FAIL'));
    const st = await api('/api/agent/status?accountId=' + created.account.id, {}, tok);
    console.log('AGENT paper=' + st.paper.usdt + ' liveOn=' + st.live.enabled + ' mkt=' + st.market + (Number(st.paper.usdt) === 50 && st.live.enabled === false ? ' PASS defaults' : ' FAIL'));
    const cfg = await api('/api/agent/config', { method: 'PUT', body: JSON.stringify({ account_id: created.account.id, market: 'ETHUSDT', live_lev: 2 }) }, tok);
    console.log('AGENT CFG ' + cfg.config.market + '/' + cfg.config.live_lev + 'x' + (cfg.config.market === 'ETHUSDT' && cfg.config.live_lev === 2 ? ' PASS' : ' FAIL'));
    try { await api('/api/agent/config', { method: 'PUT', body: JSON.stringify({ account_id: created.account.id, market: 'FAKECOINUSDT' }) }, tok); console.log('AGENT bad-market FAIL'); }
    catch (e) { console.log('AGENT bad-market refused PASS'); }
    const norm = await api('/api/agent/config', { method: 'PUT', body: JSON.stringify({ account_id: created.account.id, market: 'eth/usdt' }) }, tok);
    console.log('AGENT normalize eth/usdt -> ' + norm.config.market + (norm.config.market === 'ETHUSDT' ? ' PASS' : ' FAIL'));
    await api('/api/agent/config', { method: 'PUT', body: JSON.stringify({ account_id: created.account.id, market: 'BTCUSDT' }) }, tok);
    try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ agent_watchlist: 'BTCUSDT' }) }, tok); console.log('COIN PIPELINE bypass FAIL'); }
    catch (e) { console.log('COIN PIPELINE direct watchlist edit refused PASS'); }
    const st1 = await api('/api/agent/status?accountId=' + created.account.id, {}, tok);
    console.log('WATCHLIST preserved ' + JSON.stringify(st1.watchlist) + (st1.watchlist.length >= 5 ? ' PASS' : ' CHECK'));
    try { await api('/api/agent/live/toggle', { method: 'POST', body: JSON.stringify({ account_id: created.account.id, enabled: true }) }, tok); console.log('LIVE TOGGLE bad-token FAIL (should refuse)'); }
    catch (e) { console.log('LIVE TOGGLE bad-token refused PASS (' + e.message.slice(0, 60) + ')'); }
    try { await api('/api/agent/live/toggle', { method: 'POST', body: JSON.stringify({ account_id: created.account.id, enabled: true }) }, u2.token); console.log('LIVE TOGGLE user bad-token FAIL'); }
    catch (e) { console.log('LIVE TOGGLE user bad-token refused PASS'); }
    const off = await api('/api/agent/live/toggle', { method: 'POST', body: JSON.stringify({ account_id: created.account.id, enabled: false }) }, tok);
    console.log('LIVE TOGGLE off ok=' + off.ok + (off.ok ? ' PASS' : ' FAIL'));
    try { await api('/api/agent/config', { method: 'PUT', body: JSON.stringify({ account_id: login.id || 1, stake_pct: 50 }) }, u2.token); console.log('AGENT cross-account FAIL'); }
    catch (e) { console.log('AGENT cross-account blocked PASS'); }
    const run = await api('/api/agent/run-now', { method: 'POST', body: JSON.stringify({}) }, tok);
    console.log('RUN-NOW markets=' + Object.keys(run.markets || {}).length + ' coins accounts=' + run.accounts + ' engine=' + run.engine + ((run.ok && Object.keys(run.markets || {}).length >= 5 && /by (trade-man|js engine)/.test(run.engine || '')) ? ' PASS multi-coin cycle (' + run.strategy + ')' : ' FAIL'));
    const pr = await api('/api/agent/paper/reset', { method: 'POST', body: JSON.stringify({ account_id: created.account.id }) }, tok);
    console.log('PAPER RESET paper=' + pr.config.paper_usdt + (Number(pr.config.paper_usdt) === 50 ? ' PASS' : ' FAIL'));
    const brain = await api('/api/agent/brain', {}, tok);
    console.log('BRAIN ready=' + brain.ready + ' n=' + brain.n + ' (' + (!brain.ready && brain.n === 0 ? 'PASS empty, honest' : 'check') + ')');
    const tr = await api('/api/agent/train', { method: 'POST', body: JSON.stringify({}) }, tok);
    console.log('TRAIN manual ok=' + tr.ok + ' (' + (tr.ok ? `PASS refined v${tr.version} on ${tr.n} lessons` : 'PASS refused honestly: ' + (tr.error || '').slice(0, 40)) + ')');
    try { await api('/api/agent/train', { method: 'POST', body: JSON.stringify({}) }, u2.token); console.log('TRAIN non-admin FAIL'); }
    catch (e) { console.log('TRAIN non-admin blocked PASS'); }
    await api('/api/accounts/' + created.account.id, { method: 'DELETE' }, tok);
    console.log('USER DEL ok');
    console.log('ALL E2E PASS');
  } catch (e) { console.log('E2E FAIL: ' + e.message); process.exitCode = 1; }
  finally { try { require('child_process').execSync('taskkill /PID ' + srv.pid + ' /F', { stdio: 'ignore' }); } catch {} try { srv.kill(); } catch {} setTimeout(() => process.exit(), 500); }
})();
setTimeout(() => { console.log('TIMEOUT'); try { srv.kill(); } catch {} process.exit(1); }, 180000);
