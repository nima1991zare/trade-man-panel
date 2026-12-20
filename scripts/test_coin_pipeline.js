// Run only against a disarmed copy made by make_test_copy.js.
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const copy = process.argv[2];
if (!copy || !path.resolve(copy).includes('nobitex-coin-pipeline-test-')) throw new Error('Pass a disarmed test-copy path.');
process.env.NODE_PATH = path.join(__dirname, '..', 'node_modules');
Module._initPaths();
process.chdir(copy); // dotenv must not read the real project's .env
const fakeMarkets = Object.fromEntries(['BTCUSDT', 'ETHUSDT', 'GRAMUSDT', 'DOTUSDT', 'XRPUSDT', 'XLMUSDT', 'ADAUSDT', 'SOLUSDT', 'ZECUSDT', 'TESTUSDT'].map(m => [m, { maxLeverage: '5', buyEnabled: true, sellEnabled: true }]));
global.fetch = async url => {
  if (!String(url).endsWith('/margin/markets/list')) throw new Error(`Blocked external call: ${url}`);
  return { json: async () => ({ markets: fakeMarkets }) };
};
const S = require(path.join(copy, 'server.js'));
const route = (method, name) => S.app._router.stack.find(x => x.route?.path === name && x.route.methods[method]).route.stack.at(-1).handle;
const run = async (method, name, body) => {
  const req = { body, user: { id: 1, role: 'admin' } };
  const res = { code: 200, status(n) { this.code = n; return this; }, json(value) { this.value = value; return this; } };
  await route(method, name)(req, res);
  return res;
};
const list = key => (S.db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value || '').split(',').filter(Boolean);
(async () => {
  const beforeLive = list('agent_watchlist');
  assert.ok(beforeLive.length >= 1);
  assert.equal((await run('put', '/api/settings', { agent_watchlist: 'TESTUSDT' })).code, 400);
  assert.equal((await run('post', '/api/coins/pipeline', { market: 'TESTUSDT', action: 'promote' })).code, 400);
  S.db.prepare("INSERT INTO backtests (days,risk_pct,status,result_json) VALUES (365,0,'done',?)").run(JSON.stringify({ days: 365, coins: ['TEST'], missing: [], byCoin: { TEST: { n: 3 } } }));
  assert.equal((await run('post', '/api/coins/pipeline', { market: 'TESTUSDT', action: 'stage' })).code, 200);
  assert.ok(list('agent_backtest_coins').includes('TESTUSDT'));
  assert.deepEqual(list('agent_watchlist'), beforeLive);
  assert.equal((await run('post', '/api/coins/pipeline', { market: 'TESTUSDT', action: 'promote' })).code, 400);
  S.db.prepare("INSERT INTO backtests (days,risk_pct,status,result_json) VALUES (365,0,'done',?)").run(JSON.stringify({ days: 365, coins: ['TEST'], missing: [], byCoin: { TEST: { n: 3 } } }));
  assert.equal((await run('post', '/api/coins/pipeline', { market: 'TESTUSDT', action: 'promote' })).code, 200);
  assert.ok(list('agent_watchlist').includes('TESTUSDT'));
  assert.equal((await run('post', '/api/coins/pipeline', { market: 'TESTUSDT', action: 'remove_backtest' })).code, 400);
  assert.equal((await run('post', '/api/coins/pipeline', { market: 'TESTUSDT', action: 'remove_live' })).code, 200);
  assert.equal((await run('post', '/api/coins/pipeline', { market: 'TESTUSDT', action: 'remove_backtest' })).code, 200);
  assert.deepEqual(list('agent_watchlist'), beforeLive);
  const legacy = beforeLive.find(m => !list('agent_backtest_coins').includes(m));
  if (legacy) {
    assert.equal((await run('post', '/api/coins/pipeline', { market: legacy, action: 'remove_live' })).code, 200);
    assert.ok(list('agent_backtest_coins').includes(legacy));
  }
  console.log('coin pipeline: stage, backtest gate, promote, remove, and live preservation PASS');
  S.db.close();
})().catch(e => { console.error(e); process.exitCode = 1; S.db.close(); });
