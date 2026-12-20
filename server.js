/**
 * Nobitex Multi-Account Panel — Backend
 * Dark OLED premium dashboard backend.
 * Features: multi-account, admin/user roles, Nobitex proxy, Telegram alerts, missions.
 */
require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const agent = require('./agent');
const variants = require('./strategy_variants');
const svc = require('./agent_service');

const PORT = process.env.PORT || 3300;
const JWT_SECRET = process.env.JWT_SECRET || 'nobitex-panel-super-secret-change-me';
const NOBITEX_BASE = process.env.NOBITEX_BASE || 'https://apiv2.nobitex.ir';

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

// ---------- DB ----------
const DB_PATH = path.join(__dirname, 'nobitex-panel.db');
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  nobitex_token TEXT DEFAULT '',
  panel_username TEXT UNIQUE NOT NULL,
  panel_password_hash TEXT NOT NULL,
  panel_password_plain TEXT DEFAULT '',
  role TEXT DEFAULT 'user',
  is_active INTEGER DEFAULT 1,
  telegram_bot_token TEXT DEFAULT '',
  telegram_chat_id TEXT DEFAULT '',
  api_key TEXT DEFAULT '',
  api_secret TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  last_sync TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  symbol TEXT NOT NULL DEFAULT 'BTCIRT',
  cond TEXT NOT NULL DEFAULT 'above',
  price REAL NOT NULL DEFAULT 0,
  note TEXT DEFAULT '',
  is_active INTEGER DEFAULT 1,
  is_triggered INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS missions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  status TEXT DEFAULT 'todo',
  account_id INTEGER DEFAULT NULL,
  due_date TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER,
  message TEXT NOT NULL,
  channel TEXT DEFAULT 'telegram',
  status TEXT DEFAULT 'sent',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS agent_config (
  account_id INTEGER PRIMARY KEY,
  market TEXT DEFAULT 'BTCUSDT',
  stake_pct REAL DEFAULT 100,
  sl_pct REAL DEFAULT 2,
  tp_pct REAL DEFAULT 5,
  max_hold_h REAL DEFAULT 8,
  confidence REAL DEFAULT 0.55,
  paper_usdt REAL DEFAULT 4.86,
  paper_btc REAL DEFAULT 0,
  live_enabled INTEGER DEFAULT 0,
  live_btc_held REAL DEFAULT 0,
  day_key TEXT DEFAULT '',
  paper_day_pnl REAL DEFAULT 0,
  live_day_pnl REAL DEFAULT 0,
  day_start_paper REAL DEFAULT 4.86,
  day_start_live REAL DEFAULT 0,
  last_signal TEXT DEFAULT '',
  last_conf REAL DEFAULT 0,
  last_note TEXT DEFAULT '',
  last_run TEXT DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS agent_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  mode TEXT NOT NULL DEFAULT 'paper',
  side TEXT NOT NULL DEFAULT 'buy',
  size_btc REAL NOT NULL DEFAULT 0,
  entry_price REAL NOT NULL DEFAULT 0,
  sl REAL NOT NULL DEFAULT 0,
  tp REAL NOT NULL DEFAULT 0,
  opened_at TEXT DEFAULT (datetime('now')),
  closed_at TEXT DEFAULT '',
  close_reason TEXT DEFAULT '',
  pnl_usdt REAL DEFAULT 0,
  status TEXT DEFAULT 'open',
  order_info TEXT DEFAULT ''
);
`);

// Seed admin
(function seedAdmin() {
  const adminUser = process.env.ADMIN_USER || 'admin';
  const adminPass = process.env.ADMIN_PASS || 'admin123';
  const row = db.prepare('SELECT * FROM accounts WHERE panel_username = ?').get(adminUser);
  if (!row) {
    const hash = bcrypt.hashSync(adminPass, 10);
    db.prepare(`INSERT INTO accounts (name, nobitex_token, panel_username, panel_password_hash, panel_password_plain, role, is_active, telegram_bot_token, telegram_chat_id)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(
      'Admin — Main', '', adminUser, hash, adminPass, 'admin', 1,
      process.env.TELEGRAM_BOT_TOKEN || '', process.env.TELEGRAM_CHAT_ID || ''
    );
    console.log(`[seed] admin created -> ${adminUser} (password from ADMIN_PASS in .env)`);
  }
  if (!db.prepare('SELECT * FROM settings WHERE key=?').get('global_bot_token')) {
    db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)').run('global_bot_token', process.env.TELEGRAM_BOT_TOKEN || '');
    db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)').run('global_chat_id', process.env.TELEGRAM_CHAT_ID || '');
  }
})();

// ---------- Helpers ----------
function signToken(acc) {
  return jwt.sign({ id: acc.id, username: acc.panel_username, role: acc.role, name: acc.name }, JWT_SECRET, { expiresIn: '7d' });
}
function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Login first.' });
  try {
    const p = jwt.verify(token, JWT_SECRET);
    const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(p.id);
    if (!acc || !acc.is_active) return res.status(401).json({ error: 'Account is off.' });
    req.user = { id: acc.id, username: acc.panel_username, role: acc.role, name: acc.name, accountRow: acc };
    next();
  } catch { return res.status(401).json({ error: 'Session is bad. Login again.' }); }
}
function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only admin can do this.' });
  next();
}
function canResearch(user) { return user.role === 'admin' || Number(user.accountRow?.can_view_research) === 1; }
function canManageStrategies(user) { return user.role === 'admin' || (user.username === 'nima' && canResearch(user)); }
function requireStrategyManager(req, res, next) {
  if (!canManageStrategies(req.user)) return res.status(403).json({ error: 'Only admin or Nima can manage Live strategy availability.' });
  next();
}
function requireResearch(req, res, next) {
  if (!canResearch(req.user)) return res.status(403).json({ error: 'Research access is not enabled for this account.' });
  next();
}
function visibleAccounts(user) {
  if (user.role === 'admin') return db.prepare('SELECT * FROM accounts ORDER BY id').all();
  const me = db.prepare('SELECT * FROM accounts WHERE id = ?').get(user.id);
  return me ? [me] : [];
}
function maskKey(k) {
  k = String(k || '');
  return k ? k.slice(0, 6) + '…' + k.slice(-3) : '';
}
function sanitize(acc) {
  if (!acc) return acc;
  const { panel_password_hash, panel_password_plain, nobitex_token, api_key, api_secret, telegram_bot_token, telegram_chat_id, ...rest } = acc;
  return { ...rest, nobitex_token_masked: nobitex_token ? '••••' + String(nobitex_token).slice(-4) : '', api_key_masked: maskKey(api_key), api_secret_set: !!api_secret, telegram_bot_set: !!telegram_bot_token };
}
function sanitizeAdmin(acc) {
  if (!acc) return acc;
  const { panel_password_hash, api_secret, ...rest } = acc;
  // admin sees plain password + full token, but NEVER the api secret
  return { ...rest, api_key_masked: maskKey(acc.api_key), api_secret_set: !!api_secret };
}

// Simple English — every telegram message uses easy words.
function simpleMsg(name, body) {
  return `Hello ${name}! 👋\n${body}\n\nThis is from your Nobitex Panel. All is ok.`;
}
// ---------- Telegram ----------
// api.telegram.org is filtered in Iran (DNS -> 10.10.34.35), so Telegram calls go
// through an HTTP proxy (TELEGRAM_PROXY, e.g. http://127.0.0.1:10808 = local xray).
// Only Telegram uses it; Nobitex stays direct (it blocks foreign IPs).
const http = require('http'), tls = require('tls');
function tgProxy() {
  const v = String(process.env.TELEGRAM_PROXY || '').trim();
  const m = v.match(/^(?:https?:\/\/)?([^:/]+):(\d+)\/?$/);
  return m ? { host: m[1], port: Number(m[2]) } : null;
}
function tgBotToken() {
  return (db.prepare("SELECT value FROM settings WHERE key='global_bot_token'").get()?.value || process.env.TELEGRAM_BOT_TOKEN || '').trim();
}
// POST https://api.telegram.org/bot<token>/<method> (direct or via the proxy tunnel)
function tgCall(botToken, method, payload, timeoutMs = 15000) {
  const body = JSON.stringify(payload || {});
  const path = `/bot${botToken}/${method}`;
  const P = tgProxy();
  if (!P) {
    return fetch('https://api.telegram.org' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(timeoutMs) })
      .then(r => r.json());
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { reject(new Error('Telegram timeout (proxy)')); try { req.destroy(); } catch {} }, timeoutMs);
    const req = http.request({ host: P.host, port: P.port, method: 'CONNECT', path: 'api.telegram.org:443' });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) { clearTimeout(timer); socket.destroy(); return reject(new Error('proxy said ' + res.statusCode)); }
      const s2 = tls.connect({ socket, servername: 'api.telegram.org' }, () => {
        s2.write(`POST ${path} HTTP/1.1\r\nHost: api.telegram.org\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
      });
      const chunks = [];
      s2.on('data', d => chunks.push(d));
      s2.on('end', () => {
        clearTimeout(timer);
        const raw = Buffer.concat(chunks).toString('utf8');
        const head = raw.slice(0, raw.indexOf('\r\n\r\n'));
        let b = raw.slice(raw.indexOf('\r\n\r\n') + 4);
        if (/transfer-encoding:\s*chunked/i.test(head)) { // de-chunk
          let out = '', rest = b;
          for (;;) { const n = rest.indexOf('\r\n'); const len = parseInt(rest.slice(0, n), 16); if (!(len > 0)) break; out += rest.slice(n + 2, n + 2 + len); rest = rest.slice(n + 2 + len + 2); }
          b = out;
        }
        try { resolve(JSON.parse(b)); } catch { reject(new Error('bad Telegram reply')); }
      });
      s2.on('error', e => { clearTimeout(timer); reject(e); });
    });
    req.on('error', e => { clearTimeout(timer); reject(new Error('proxy unreachable: ' + e.message)); });
    req.end();
  });
}
async function sendTelegram(botToken, chatId, text) {
  if (!botToken || !chatId) return { ok: false, error: 'No bot or chat yet.' };
  try {
    const j = await tgCall(botToken, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true });
    return j.ok ? { ok: true } : { ok: false, error: j.description || 'Telegram said no.' };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}
// The owner is known by Telegram USERNAME (settings.telegram_username). A bot can only
// message someone who wrote to it first, so until we have the chat id we look for
// that user's message (e.g. /start) in getUpdates every minute, then save it.
db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES ('telegram_username',?)").run(String(process.env.TELEGRAM_USERNAME || '').replace(/^@/, ''));
let tgLink = { checkedAt: 0, bot: '', error: '' };
async function linkTelegramUser() {
  const token = tgBotToken();
  const user = String(db.prepare("SELECT value FROM settings WHERE key='telegram_username'").get()?.value || '').replace(/^@/, '').toLowerCase();
  if (!token) { tgLink = { ...tgLink, error: 'no bot token' }; return; }
  try {
    if (!tgLink.bot) { const me = await tgCall(token, 'getMe', {}); tgLink.bot = me.ok ? me.result.username : ''; if (!me.ok) throw new Error(me.description); }
    tgLink.error = ''; tgLink.checkedAt = Date.now();
    if (!user || db.prepare("SELECT value FROM settings WHERE key='global_chat_id'").get()?.value) return;
    const up = await tgCall(token, 'getUpdates', { limit: 100, allowed_updates: ['message'] });
    const hit = (up.result || []).map(u => u.message).filter(Boolean).find(m => String(m.from?.username || '').toLowerCase() === user);
    if (!hit) return;
    db.prepare("INSERT INTO settings (key,value) VALUES ('global_chat_id',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(hit.chat.id));
    await sendTelegram(token, hit.chat.id, `Connected ✓ Hello @${hit.from.username}!\nYou will get your Nobitex Panel LIVE agent and price alert messages here.`);
    console.log('[telegram] linked @' + user);
  } catch (e) { tgLink.error = String(e.message || e).slice(0, 120); }
}
function logNotif(account_id, message, channel = 'telegram', status = 'sent') {
  db.prepare('INSERT INTO notifications (account_id,message,channel,status) VALUES (?,?,?,?)').run(account_id, message, channel, status);
}
// Telegram gets LIVE agent, alert and account messages. Paper (virtual money) news
// stays in the panel only — it would flood the chat.
async function notifyAccount(accountId, body) {
  const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(accountId);
  if (!acc) return;
  const msg = simpleMsg(acc.name, body);
  if (/^Paper /.test(String(body))) { logNotif(accountId, msg, 'panel', 'panel only (paper)'); return { ok: true, panelOnly: true }; }
  const bot = acc.telegram_bot_token || tgBotToken();
  const chat = acc.telegram_chat_id || db.prepare('SELECT value FROM settings WHERE key=?').get('global_chat_id')?.value || '';
  const res = await sendTelegram(bot, chat, msg);
  logNotif(accountId, msg, 'telegram', res.ok ? 'sent' : 'fail: ' + (res.error || ''));
  return res;
}

async function nobitexFetch(nobitexToken, p, options = {}) {
  const url = NOBITEX_BASE + p;
  const headers = { 'Authorization': `Token ${nobitexToken}`, 'Content-Type': 'application/json', 'User-Agent': 'TraderBot/NobitexPanel' };
  const r = await fetch(url, { ...options, headers, signal: AbortSignal.timeout(12000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j?.status === 'failed' || j?.status === 'error') {
    const err = new Error(j?.message || j?.code || j?.detail || `Nobitex error ${r.status}`);
    err.httpStatus = r.status;
    throw err;
  }
  return j;
}

// ---------- Progress pipelines (what the server is doing right now) ----------
// In-memory, one entry per long job: backtest, cycle (5-min scan), guard
// (1-min stop check), train (brain). The panel polls /api/progress to draw them.
const jobs = {};
function jobStart(name, title, steps) {
  jobs[name] = {
    name, title, status: 'running', startedAt: Date.now(), finishedAt: 0, error: '', note: '',
    steps: steps.map(s => ({ ...s, status: 'pending', detail: '', pct: 0, t0: 0, t1: 0 })),
  };
}
function jobStep(name, key, status, detail, pct) {
  const s = jobs[name]?.steps.find(x => x.key === key);
  if (!s) return;
  // entering a step closes any earlier step still marked active
  if (status === 'active') for (const o of jobs[name].steps) {
    if (o === s) break;
    if (o.status === 'active' || o.status === 'pending') { o.status = 'done'; o.t1 = o.t1 || Date.now(); o.pct = 1; }
  }
  if (status === 'active' && !s.t0) s.t0 = Date.now();
  if (status === 'done' || status === 'failed' || status === 'skipped') { s.t0 = s.t0 || Date.now(); s.t1 = Date.now(); if (status === 'done') s.pct = 1; }
  s.status = status;
  if (detail !== undefined) s.detail = String(detail).slice(0, 140);
  if (pct !== undefined) s.pct = Math.max(0, Math.min(1, pct));
}
function jobEnd(name, ok, error, note) {
  const j = jobs[name];
  if (!j) return;
  for (const s of j.steps) {
    if (s.status === 'active') { s.status = ok ? 'done' : 'failed'; s.t1 = Date.now(); if (ok) s.pct = 1; if (!ok && error) s.detail = String(error).slice(0, 140); }
    else if (s.status === 'pending') s.status = 'skipped';
  }
  j.status = ok ? 'done' : 'failed';
  j.finishedAt = Date.now();
  j.error = ok ? '' : String(error || 'failed').slice(0, 200);
  if (note) j.note = String(note).slice(0, 200);
}
const CYCLE_MS = 5 * 60 * 1000;
let nextCycleAt = Date.now() + 30000;

// ---------- Nobitex API-key auth (Ed25519, per official docs) ----------
// signature = base64(Ed25519(timestamp + method + url + body))
function edKeyFromSecret(secretB64) {
  const seed = Buffer.from(String(secretB64 || '').trim(), 'base64');
  if (seed.length !== 32) throw new Error('bad secret length');
  return crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der', type: 'pkcs8',
  });
}
async function keyFetch(acc, method, path, bodyObj) {
  const m = String(method || 'GET').toUpperCase();
  const bodyStr = bodyObj ? JSON.stringify(bodyObj) : '';
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = crypto.sign(null, Buffer.from(ts + m + path + bodyStr, 'utf8'), edKeyFromSecret(acc.api_secret)).toString('base64');
  const r = await fetch(NOBITEX_BASE + path, {
    method: m,
    headers: {
      'Nobitex-Key': acc.api_key, 'Nobitex-Signature': sig, 'Nobitex-Timestamp': ts,
      'Content-Type': 'application/json', 'User-Agent': 'TraderBot/NobitexPanel',
    },
    body: m === 'GET' ? undefined : bodyStr,
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j?.status === 'failed' || j?.status === 'error') {
    const err = new Error([j?.code, j?.message].filter(Boolean).join(': ') || `Nobitex error ${r.status}`);
    err.httpStatus = r.status;
    throw err;
  }
  return j;
}
function hasKey(acc) { return !!(acc && acc.api_key && acc.api_secret); }
function hasAnyAuth(acc) { return hasKey(acc) || !!(acc && acc.nobitex_token); }
// unified authed GET/POST: API key first, Token fallback
async function authedGet(acc, path) {
  try {
    return hasKey(acc) ? await keyFetch(acc, 'GET', path) : await nobitexFetch(acc.nobitex_token, path);
  } catch (e) { throw asAuthErr(e); }
}
async function authedPost(acc, path, body) {
  try {
    return hasKey(acc) ? await keyFetch(acc, 'POST', path, body) : await nobitexFetch(acc.nobitex_token, path, { method: 'POST', body: JSON.stringify(body || {}) });
  } catch (e) { throw asAuthErr(e); }
}
function asAuthErr(e) {
  if (e.httpStatus === 401 || e.httpStatus === 403)
    return Object.assign(new Error('Key is wrong or has no right. Check Access.'), { code: 'BAD_TOKEN' });
  return e.code ? e : Object.assign(new Error(e.httpStatus || /fetch failed|timeout|abort/i.test(e.message) ? (e.message || 'Nobitex is busy.') : 'Nobitex is busy.'), { code: 'NET' });
}

// ---------- REAL market data (public, no login) ----------
// shape verified live: {status:'ok', stats:{'btc-rls':{latest, dayChange, ...}}}
const statCache = new Map(); // key -> {px, change, t}
async function marketStat(src, dst, maxAgeMs = 60000) {
  const key = `${src}-${dst}`.toLowerCase();
  const c = statCache.get(key);
  if (c && Date.now() - c.t < maxAgeMs) return c;
  const r = await fetch(`${NOBITEX_BASE}/market/stats?srcCurrency=${src.toLowerCase()}&dstCurrency=${dst.toLowerCase()}`, { signal: AbortSignal.timeout(10000) });
  const j = await r.json();
  const s = j?.stats?.[key];
  const px = Number(s?.latest);
  if (!(px > 0)) throw new Error('No price for ' + key);
  const v = { px, change: Number(s?.dayChange ?? 0), t: Date.now(),
    vol: Number(s?.volumeDst ?? 0), bid: Number(s?.bestBuy ?? 0), ask: Number(s?.bestSell ?? 0), closed: !!s?.isClosed };
  statCache.set(key, v);
  return v;
}
// IRT value of 1 unit of a currency (RLS/IRT = 1, USDT via usdt-rls pair)
async function priceIRT(currency) {
  const c = String(currency || '').toUpperCase();
  if (c === 'RLS' || c === 'IRT' || c === 'TMN') return 1;
  const dst = 'rls';
  try { return (await marketStat(c, dst)).px; }
  catch { return 0; }
}

// Normalize any Nobitex wallet shape -> [{currency, balance, price_irt, value_irt}]
// Handles: array shapes AND the {BTC:{...},...} object map from /v2/wallets.
function normalizeWallets(raw) {
  let src = raw?.wallets || raw?.wallet || raw?.data?.wallets || raw?.data || [];
  if (!Array.isArray(src) && src && typeof src === 'object') {
    src = Object.entries(src).map(([cur, w]) => ({ currency: cur, ...((w && typeof w === 'object') ? w : {}) }));
  }
  return (Array.isArray(src) ? src : []).map(w => ({
    currency: String(w.currency || w.symbol || '').toUpperCase(),
    balance: Number(w.balance ?? w.activeBalance ?? w.available ?? w.free ?? 0),
    locked: Number(w.blockedBalance ?? w.blocked ?? w.locked ?? w.inOrder ?? 0),
  })).filter(w => w.currency && isFinite(w.balance));
}

// Normalize any Nobitex order shape -> [{id, symbol, side, price, amount, filled, status, time}]
// market looks like 'BTC-RLS' or 'BTC-USDT'; we show code 'BTCIRT' / 'BTCUSDT'
function normalizeOrders(raw) {
  const arr = raw?.orders || raw?.data?.orders || raw?.data || [];
  return (Array.isArray(arr) ? arr : []).map(o => {
    const market = String(o.market || o.symbol || '');
    const [s = '', d = ''] = market.split('-');
    const dst = d.toUpperCase() === 'RLS' ? 'IRT' : d.toUpperCase();
    return {
      id: o.id,
      symbol: (s + dst).toUpperCase(),
      pair: s.toUpperCase() + '/' + dst,
      side: String(o.type || o.side || '').toLowerCase(),
      price: Number(o.price ?? 0),
      amount: Number(o.amount ?? o.value ?? 0),
      filled: Number(o.matchedAmount ?? o.executed ?? 0),
      status: o.status || 'Active',
      time: o.createdAt || o.created_at || o.time || '',
    };
  }).filter(o => o.id != null);
}

// ---------- Auth ----------
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Write username and password.' });
  const acc = db.prepare('SELECT * FROM accounts WHERE panel_username = ?').get(String(username).trim());
  if (!acc) return res.status(401).json({ error: 'Wrong username or password.' });
  if (!acc.is_active) return res.status(403).json({ error: 'This account is off. Ask admin.' });
  if (!bcrypt.compareSync(String(password), acc.panel_password_hash)) return res.status(401).json({ error: 'Wrong username or password.' });
  const token = signToken(acc);
  const isAdmin = acc.role === 'admin';
  res.json({ token, user: { id: acc.id, name: acc.name, username: acc.panel_username, role: acc.role, canResearch: isAdmin || !!acc.can_view_research, canManageStrategies: isAdmin || (acc.panel_username === 'nima' && !!acc.can_view_research) }, accounts: (isAdmin ? visibleAccounts({ role: 'admin' }) : [acc]).map(a => isAdmin ? sanitizeAdmin(a) : sanitize(a)) });
});
app.get('/api/auth/me', requireAuth, (req, res) => {
  const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(req.user.id);
  res.json({ user: { id: acc.id, name: acc.name, username: acc.panel_username, role: acc.role, canResearch: canResearch(req.user), canManageStrategies: canManageStrategies(req.user) } });
});
app.get('/api/version', (req, res) => res.json({ v: 'sys-1h', at: new Date().toISOString() }));
app.get('/api/telegram/status', requireAuth, requireAdmin, (req, res) => {
  const chat = db.prepare("SELECT value FROM settings WHERE key='global_chat_id'").get()?.value || '';
  res.json({ bot: tgLink.bot, botToken: !!tgBotToken(), proxy: process.env.TELEGRAM_PROXY || '', username: db.prepare("SELECT value FROM settings WHERE key='telegram_username'").get()?.value || '',
    linked: !!chat, error: tgLink.error, checkedAt: tgLink.checkedAt });
});
app.get('/api/progress', requireAuth, (req, res) => {
  const nOpen = canResearch(req.user)
    ? db.prepare("SELECT COUNT(*) c FROM agent_positions WHERE status='open'").get().c
    : db.prepare("SELECT COUNT(*) c FROM agent_positions WHERE account_id=? AND status='open' AND mode='live'").get(req.user.id).c;
  res.json({ serverTime: Date.now(), nextCycleAt, cycleEveryMs: CYCLE_MS, openPositions: nOpen, jobs: canResearch(req.user) ? jobs : {} });
});
app.post('/api/auth/change-password', requireAuth, (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 4) return res.status(400).json({ error: 'New password must be 4+ letters.' });
  const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(req.user.id);
  if (req.user.role !== 'admin' && !bcrypt.compareSync(String(oldPassword || ''), acc.panel_password_hash))
    return res.status(400).json({ error: 'Old password is wrong.' });
  const hash = bcrypt.hashSync(String(newPassword), 10);
  db.prepare('UPDATE accounts SET panel_password_hash=?, panel_password_plain=? WHERE id=?').run(hash, String(newPassword), req.user.id);
  notifyAccount(req.user.id, `Your panel password is changed. If this was not you, tell admin now.`);
  res.json({ ok: true, message: 'Password is changed.' });
});

// ---------- Accounts ----------
app.get('/api/accounts', requireAuth, (req, res) => {
  const list = visibleAccounts(req.user);
  res.json(list.map(a => req.user.role === 'admin' ? sanitizeAdmin(a) : sanitize(a)));
});
app.put('/api/accounts/:id/research-access', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const target = db.prepare('SELECT id,role FROM accounts WHERE id=?').get(id);
  if (!target) return res.status(404).json({ error: 'No account.' });
  if (target.role === 'admin' || typeof req.body?.enabled !== 'boolean') return res.status(400).json({ error: 'Choose a regular account and on/off.' });
  db.prepare('UPDATE accounts SET can_view_research=? WHERE id=?').run(req.body.enabled ? 1 : 0, id);
  res.json({ ok: true, accountId: id, canResearch: !!req.body.enabled });
});

// Admin creates a new panel user from Nobitex API token + name
app.post('/api/accounts', requireAuth, requireAdmin, async (req, res) => {
  let { name, nobitexToken, apiKey, apiSecret, panelUsername, panelPassword, telegramBotToken, telegramChatId } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Write a name for this account.' });
  name = String(name).trim();
  nobitexToken = String(nobitexToken || '').trim();
  apiKey = String(apiKey || '').trim();
  apiSecret = String(apiSecret || '').trim();
  panelUsername = String(panelUsername || name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'user').slice(0, 32);
  if (db.prepare('SELECT id FROM accounts WHERE panel_username=?').get(panelUsername))
    panelUsername = panelUsername + '_' + Math.floor(Math.random() * 900 + 100);
  if (!panelPassword) panelPassword = 'Nx' + Math.random().toString(36).slice(2, 8) + '!';
  const hash = bcrypt.hashSync(String(panelPassword), 10);
  const info = db.prepare(`INSERT INTO accounts (name,nobitex_token,api_key,api_secret,panel_username,panel_password_hash,panel_password_plain,role,is_active,telegram_bot_token,telegram_chat_id)
    VALUES (?,?,?,?,?,?,?,'user',1,?,?)`).run(name, nobitexToken, apiKey, apiSecret, panelUsername, hash, String(panelPassword), String(telegramBotToken || ''), String(telegramChatId || ''));
  const created = db.prepare('SELECT * FROM accounts WHERE id=?').get(info.lastInsertRowid);
  await notifyAccount(created.id, `Welcome! Your panel is ready.\nUsername: ${panelUsername}\nPassword: ${panelPassword}\nLogin and see your money. Good luck!`);
  res.json({ ok: true, account: sanitizeAdmin(created), oncePassword: String(panelPassword), message: 'New user is made.' });
});

app.put('/api/accounts/:id', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const target = db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
  if (!target) return res.status(404).json({ error: 'No account.' });
  const isSelf = req.user.id === id;
  if (req.user.role !== 'admin' && !isSelf) return res.status(403).json({ error: 'You can only change your own.' });
  const { name, nobitexToken, apiKey, apiSecret, telegramBotToken, telegramChatId, is_active, panelPassword } = req.body || {};
  if (req.user.role !== 'admin' && (typeof is_active !== 'undefined')) return res.status(403).json({ error: 'Only admin.' });
  const next = {
    name: typeof name !== 'undefined' ? String(name) : target.name,
    nobitex_token: typeof nobitexToken !== 'undefined' ? String(nobitexToken) : target.nobitex_token,
    api_key: typeof apiKey !== 'undefined' ? String(apiKey).trim() : (target.api_key || ''),
    telegram_bot_token: typeof telegramBotToken !== 'undefined' ? String(telegramBotToken) : target.telegram_bot_token,
    telegram_chat_id: typeof telegramChatId !== 'undefined' ? String(telegramChatId) : target.telegram_chat_id,
    is_active: typeof is_active !== 'undefined' ? (is_active ? 1 : 0) : target.is_active,
  };
  db.prepare('UPDATE accounts SET name=?, nobitex_token=?, api_key=?, telegram_bot_token=?, telegram_chat_id=?, is_active=? WHERE id=?')
    .run(next.name, next.nobitex_token, next.api_key, next.telegram_bot_token, next.telegram_chat_id, next.is_active, id);
  // secret is write-only: only replace when a new one is actually sent
  if (typeof apiSecret !== 'undefined' && String(apiSecret).trim())
    db.prepare('UPDATE accounts SET api_secret=? WHERE id=?').run(String(apiSecret).trim(), id);
  if (typeof panelPassword !== 'undefined' && String(panelPassword)) {
    if (req.user.role !== 'admin' && !isSelf) return res.status(403).json({ error: 'No.' });
    // admin can reset anyone; user can change own (already checked old pass on dedicated route, but allow here too)
    db.prepare('UPDATE accounts SET panel_password_hash=?, panel_password_plain=? WHERE id=?')
      .run(bcrypt.hashSync(String(panelPassword), 10), String(panelPassword), id);
  }
  const updated = db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
  await notifyAccount(id, `News about your account "${updated.name}": info is updated. If this was not you, tell admin.`);
  res.json({ ok: true, account: req.user.role === 'admin' ? sanitizeAdmin(updated) : sanitize(updated) });
});

app.delete('/api/accounts/:id', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'You cannot delete yourself.' });
  db.prepare('DELETE FROM alerts WHERE account_id=?').run(id);
  db.prepare('DELETE FROM accounts WHERE id=?').run(id);
  res.json({ ok: true });
});

app.post('/api/accounts/:id/test-telegram', requireAuth, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (req.user.role !== 'admin' && req.user.id !== id) return res.status(403).json({ error: 'No.' });
  const r = await notifyAccount(id, `Test is ok! You will get news here. Thank you.`);
  res.json({ ok: !!r?.ok, detail: r });
});

// Shared: real wallets for an account (API key first, Token fallback).
// Throws BAD_TOKEN / NET errors.
async function fetchLiveWallets(acc, accountId) {
  let raw = null;
  if (hasKey(acc)) {
    try { raw = await keyFetch(acc, 'GET', '/v2/wallets'); }
    catch (e) {
      if (e.httpStatus === 401 || e.httpStatus === 403) throw Object.assign(new Error('Key is wrong or has no right.'), { code: 'BAD_TOKEN' });
      try { raw = await keyFetch(acc, 'GET', '/users/wallets/list'); }
      catch (e2) {
        if (e2.httpStatus === 401 || e2.httpStatus === 403) throw Object.assign(new Error('Key is wrong or has no right.'), { code: 'BAD_TOKEN' });
        throw Object.assign(new Error('Nobitex is busy.'), { code: 'NET' });
      }
    }
  } else {
    const token = acc.nobitex_token;
    try { raw = await nobitexFetch(token, `/v2/wallets`); }
    catch (e) {
      if (e.httpStatus === 401 || e.httpStatus === 403) throw Object.assign(new Error('Token is wrong.'), { code: 'BAD_TOKEN' });
      try { raw = await nobitexFetch(token, `/users/wallets/list`); }
      catch (e2) {
        if (e2.httpStatus === 401 || e2.httpStatus === 403) throw Object.assign(new Error('Token is wrong.'), { code: 'BAD_TOKEN' });
        throw Object.assign(new Error('Nobitex is busy.'), { code: 'NET' });
      }
    }
  }
  let wallets = normalizeWallets(raw);
  await Promise.all(wallets.map(async w => {
    w.price_irt = await priceIRT(w.currency).catch(() => 0);
    w.value_irt = Math.round(w.balance * (w.price_irt || 0));
  }));
  wallets = wallets.filter(w => w.balance > 0 || w.locked > 0).sort((a, b) => b.value_irt - a.value_irt);
  if (accountId) db.prepare('UPDATE accounts SET last_sync=? WHERE id=?').run(new Date().toISOString(), accountId);
  return wallets;
}

// Nobitex market rules from the public /v2/options (cached 6h): every market
// has an amount step and a price step (ADAUSDT: amount 0.1, price 0.0001).
// Orders off-step or under the minimum are refused by Nobitex.
let mktRules = { t: 0, amount: {}, price: {}, minUsdt: 0.5, minRls: 500000 };
async function marketRules() {
  if (mktRules.t && Date.now() - mktRules.t < 6 * 3600e3) return mktRules;
  try {
    const r = await fetch(NOBITEX_BASE + '/v2/options', { signal: AbortSignal.timeout(15000) });
    const n = (await r.json())?.nobitex || {};
    if (n.amountPrecisions) {
      mktRules = { t: Date.now(), amount: n.amountPrecisions, price: n.pricePrecisions || {},
        minUsdt: Number(n.minOrders?.usdt) || 0.5, minRls: Number(n.minOrders?.rls) || 500000 };
    }
  } catch {}
  return mktRules;
}
function toStep(x, step, mode = 'round') {
  const st = Number(step);
  if (!(st > 0)) return x;
  const k = mode === 'down' ? Math.floor(x / st + 1e-9) : Math.round(x / st);
  const dec = (String(step).split('.')[1] || '').length;
  return +(k * st).toFixed(dec);
}

// Shared: REAL spot order on Nobitex. Returns {ok, raw, amount, price} — never throws API failure.
app.get('/api/accounts/:id/wallets', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (req.user.role !== 'admin' && req.user.id !== id) return res.status(403).json({ error: 'No.' });
  const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
  if (!acc) return res.status(404).json({ error: 'No account.' });
  if (!hasAnyAuth(acc)) return res.json({ connected: false, error: 'NO_TOKEN', message: 'No Nobitex link yet. Add token or API key in Access.', wallets: [] });
  try {
    const wallets = await fetchLiveWallets(acc, id);
    res.json({ connected: true, via: hasKey(acc) ? 'key' : 'token', wallets });
  } catch (e) {
    if (e.code === 'BAD_TOKEN') return res.json({ connected: false, error: 'BAD_TOKEN', message: 'Key is wrong or has no right. Fix it in Access.', wallets: [] });
    res.json({ connected: false, error: 'NET', message: 'Nobitex is busy. Try refresh.', wallets: [] });
  }
});

app.get('/api/accounts/:id/orders', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (req.user.role !== 'admin' && req.user.id !== id) return res.status(403).json({ error: 'No.' });
  const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
  if (!acc) return res.status(404).json({ error: 'No account.' });
  if (!hasAnyAuth(acc)) return res.json({ connected: false, error: 'NO_TOKEN', message: 'No Nobitex link yet.', orders: [] });
  try {
    const j = await authedGet(acc, `/market/orders/list?details=2`);
    const orders = normalizeOrders(j).sort((a, b) => (b.id || 0) - (a.id || 0)).slice(0, 100);
    res.json({ connected: true, orders });
  } catch (e) {
    if (e.code === 'BAD_TOKEN') return res.json({ connected: false, error: 'BAD_TOKEN', message: 'Key is wrong or has no right. Fix it in Access.', orders: [] });
    res.json({ connected: false, error: 'NET', message: 'Nobitex is busy. Try refresh.', orders: [] });
  }
});

app.get('/api/accounts/:id/profile', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (req.user.role !== 'admin' && req.user.id !== id) return res.status(403).json({ error: 'No.' });
  const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(id);
  if (!hasAnyAuth(acc)) return res.json({ connected: false, error: 'NO_TOKEN', message: 'No Nobitex link yet.' });
  try {
    const j = await authedGet(acc, `/users/profile`);
    res.json({ connected: true, profile: j?.profile || j });
  } catch (e) {
    if (e.code === 'BAD_TOKEN') return res.json({ connected: false, error: 'BAD_TOKEN', message: 'Key is wrong.' });
    res.json({ connected: false, error: 'NET', message: 'Nobitex is busy.' });
  }
});

// Public market ticker (real, no login) — dst IRT is mapped to rls for Nobitex
app.get('/api/market/ticker', async (req, res) => {
  let { src = 'BTC', dst = 'IRT' } = req.query;
  if (String(dst).toUpperCase() === 'IRT') dst = 'rls';
  try {
    const s = await marketStat(String(src), String(dst));
    res.json({ ok: true, src: String(src).toUpperCase(), price: s.px, dayChange: s.change });
  } catch (e) { res.status(502).json({ error: 'Market is busy. Try again.' }); }
});

// ---------- TRADING AGENT (paper + live, per account) ----------
const AGENT_FEE = 0.0013;       // Nobitex USDT taker 0.13% (market orders) — paper mirrors real costs
const AGENT_MIN_USDT = 3;       // skip live trades smaller than this (dust guard)
const AGENT_MAX_DAILY_LOSS = 0.05;
const FEE_ROUNDTRIP = 0.0026;   // 2 x taker: a trade must beat this to matter

function ensureAgentConfig(accountId) {
  let c = db.prepare('SELECT * FROM agent_config WHERE account_id=?').get(accountId);
  if (!c) {
    db.prepare("INSERT INTO agent_config (account_id, paper_usdt, live_lev, live_strategy) VALUES (?, 50, 3, 'auto')").run(accountId);
    try { db.prepare("UPDATE agent_config SET paper_reset_at=datetime('now') WHERE account_id=?").run(accountId); } catch {} // paper record starts now // new accounts start on the live rules
    c = db.prepare('SELECT * FROM agent_config WHERE account_id=?').get(accountId);
  }
  return c;
}
function getOpenPos(accountId, mode, market) {
  if (market) return db.prepare("SELECT * FROM agent_positions WHERE account_id=? AND mode=? AND market=? AND status='open' ORDER BY id DESC LIMIT 1").get(accountId, mode, market);
  return db.prepare("SELECT * FROM agent_positions WHERE account_id=? AND mode=? AND status='open' ORDER BY id DESC LIMIT 1").get(accountId, mode);
}
function getOpenListMarket(accountId, mode, market) {
  return db.prepare("SELECT * FROM agent_positions WHERE account_id=? AND mode=? AND market=? AND status='open' ORDER BY id").all(accountId, mode, market);
}
// LIVE + PAPER rules (user's choice, 3y tests): LONG only, ONE position at a time,
// each trade = the WHOLE wallet x leverage (user picks 1/2/3x, default 3x; Panic Dip
// trades at most 2x), strategy 'auto' = Trade Man picks the exit profile.
//   3y, 7 coins, from 10 USDT: Trend Dip 3x 82 (worst drop -29%) · + Panic Dip 2x 109 (-28%)
addCol('agent_config', 'live_strategy', "TEXT DEFAULT ''");
addCol('agent_config', 'live_lev', 'REAL DEFAULT 3');
addCol('agent_config', 'live_strategy_settings', "TEXT DEFAULT ''");
addCol('agent_config', 'coin_leverage_caps', "TEXT DEFAULT '{}'");
addCol('agent_positions', 'variant', "TEXT DEFAULT ''");
// kill switch (ops.js): new live trades pause at -30% from the live equity peak
addCol('agent_config', 'live_paused', 'INTEGER DEFAULT 0');
addCol('agent_config', 'live_paused_why', "TEXT DEFAULT ''");
addCol('agent_config', 'live_paused_at', "TEXT DEFAULT ''");
addCol('agent_config', 'live_peak', 'REAL DEFAULT 0');
addCol('agent_positions', 'signal_px', 'REAL DEFAULT 0'); // signal bar close: entry slippage for the tracker
// Existing global Dip thresholds remain unchanged when a Lab strategy is staged.
function applyThresholds() {
  const g = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
  const t = Number(g('dip_rsi_trend')), p = g('dip_rsi_panic');
  agent.DIP.rsiMax = t > 0 && t < 100 ? t : 33;
  agent.DIP.rsiPanic = p != null && p !== '' && Number(p) >= 0 && Number(p) < 100 ? Number(p) : 15;
}
applyThresholds();
const btEnv = (markets = getWatchlist()) => ({ ...process.env, BT_MARKETS: markets.join(','), BT_DIP: `${agent.DIP.rsiMax},${agent.DIP.rsiPanic}` });
// SHORT positions (Rally Short) — the owner's switch on the Live page, default OFF; paper follows it
addCol('agent_config', 'live_shorts', 'INTEGER DEFAULT 0');
function liveShortsOn(cfg) { return Number(cfg?.live_shorts) === 1; }
// Paper page: when the virtual wallet was last reset (its trades are counted from then)
addCol('agent_config', 'paper_reset_at', "TEXT DEFAULT ''");
// one-time: paper records start at the Oct 21 rebuild (older trades used removed strategies)
if (!db.prepare("SELECT 1 FROM settings WHERE key='paper_since_rebuild'").get()) {
  db.prepare("UPDATE agent_config SET paper_reset_at='2026-10-21 12:00:00' WHERE paper_reset_at='' OR paper_reset_at IS NULL").run();
  db.prepare("INSERT INTO settings (key,value) VALUES ('paper_since_rebuild','1')").run();
}
// Activity log (paper + live): every open / close / skip with its reason, newest first on the Paper page
db.exec(`CREATE TABLE IF NOT EXISTS agent_activity (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER, at TEXT DEFAULT (datetime('now')), text TEXT)`);
function logActivity(accId, text) {
  const t = String(text || '').trim().slice(0, 400);
  if (!t || /\bholds\b|^waiting —/.test(t)) return;                        // routine "still holding / waiting" lines stay out
  const last = db.prepare('SELECT text FROM agent_activity WHERE account_id=? ORDER BY id DESC LIMIT 1').get(accId)?.text;
  if (last === t) return;                                                   // same message as last time: no spam
  db.prepare('INSERT INTO agent_activity (account_id, text) VALUES (?,?)').run(accId, t);
  db.prepare('DELETE FROM agent_activity WHERE account_id=? AND id NOT IN (SELECT id FROM agent_activity WHERE account_id=? ORDER BY id DESC LIMIT 400)').run(accId, accId);
}
function liveStrategy(cfg) { const v = cfg?.live_strategy || 'auto'; return ['auto', 'dip', 'dip_bal', 'dip_wide'].includes(v) ? v : 'auto'; }
const LIVE_LEV_CAP = 3;
const LIVE_LEV_ALLOWED = [1, 2, 3, 5]; // Nobitex margin max is 5x
function liveLev(cfg) { const v = Number(cfg?.live_lev) || LIVE_LEV_CAP; return LIVE_LEV_ALLOWED.includes(v) ? v : LIVE_LEV_CAP; }
const LIVE_DIP_KEYS = ['auto', 'dip', 'dip_bal', 'dip_wide'];
db.exec(`CREATE TABLE IF NOT EXISTS strategy_pipeline (
  variant_id TEXT PRIMARY KEY, strategy_key TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
  rules_json TEXT NOT NULL, staged_at TEXT DEFAULT (datetime('now')),
  backtest_id INTEGER DEFAULT 0, live_ready INTEGER DEFAULT 0,
  allowed_account_ids TEXT DEFAULT '[]', approved_at TEXT DEFAULT ''
);`);
// Removed research strategy: hide it from Backtest/Live without deleting its historical Paper rows.
db.prepare("DELETE FROM strategy_pipeline WHERE variant_id='mr15fast' OR strategy_key='lab_mr15fast'").run();
db.prepare("DELETE FROM strategy_pipeline WHERE variant_id='rsi2' OR strategy_key='lab_rsi2'").run();
db.prepare("DELETE FROM strategy_pipeline WHERE variant_id='micro1' OR strategy_key='lab_micro1'").run();
const gridSpecNow = variants.snapshot('grid15'), gridRulesNow = JSON.stringify(gridSpecNow);
db.prepare("UPDATE strategy_pipeline SET label=?,rules_json=?,backtest_id=0,live_ready=0,allowed_account_ids='[]',approved_at='' WHERE variant_id='grid15' AND rules_json<>?")
  .run('15m Regime ATR Grid (0.5 ATR · TP 0.4% · 20 levels)', gridRulesNow, gridRulesNow);
for (const row of db.prepare('SELECT account_id,live_strategy_settings FROM agent_config').all()) {
  let saved; try { saved = JSON.parse(row.live_strategy_settings || 'null'); } catch { continue; }
  if (saved && Object.prototype.hasOwnProperty.call(saved, 'lab_mr15fast')) { delete saved.lab_mr15fast; db.prepare('UPDATE agent_config SET live_strategy_settings=? WHERE account_id=?').run(JSON.stringify(saved), row.account_id); }
  if (saved && Object.prototype.hasOwnProperty.call(saved, 'lab_rsi2')) { delete saved.lab_rsi2; db.prepare('UPDATE agent_config SET live_strategy_settings=? WHERE account_id=?').run(JSON.stringify(saved), row.account_id); }
  if (saved && Object.prototype.hasOwnProperty.call(saved, 'lab_micro1')) { delete saved.lab_micro1; db.prepare('UPDATE agent_config SET live_strategy_settings=? WHERE account_id=?').run(JSON.stringify(saved), row.account_id); }
}
function stagedStrategies() {
  return db.prepare('SELECT * FROM strategy_pipeline ORDER BY staged_at, variant_id').all().map(r => {
    let spec = null, allowed = []; try { spec = JSON.parse(r.rules_json); } catch {}
    try { allowed = JSON.parse(r.allowed_account_ids); } catch {}
    return { ...r, spec, allowed };
  });
}
function gridOwnerId() { return db.prepare("SELECT id FROM accounts WHERE panel_username='nima' AND is_active=1").get()?.id || 0; }
function availableCustom(accountId) { return stagedStrategies().filter(r => r.live_ready && r.allowed.includes(accountId) && variants.validSpec(r.spec)); }
function customSpec(key) { return stagedStrategies().find(r => r.strategy_key === key && variants.validSpec(r.spec))?.spec || null; }
function gridSpecFor(x) { const key = x?.variant || x?.strategy; const spec = customSpec(key); return spec?.kind === 'grid15' ? spec : null; }
function liveStrategySettings(cfg) {
  let saved = null;
  try { saved = JSON.parse(cfg?.live_strategy_settings || 'null'); } catch {}
  const oldKey = liveStrategy(cfg), oldLev = liveLev(cfg);
  const out = {};
  for (const key of LIVE_DIP_KEYS) {
    const row = saved && typeof saved === 'object' && saved[key];
    out[key] = { enabled: row && typeof row.enabled === 'boolean' ? row.enabled : (!saved && key === oldKey),
      leverage: LIVE_LEV_ALLOWED.includes(Number(row?.leverage)) ? Number(row.leverage) : oldLev };
  }
  const shortRow = saved && typeof saved === 'object' && saved.rally_short;
  out.rally_short = { enabled: liveShortsOn(cfg), leverage: LIVE_LEV_ALLOWED.includes(Number(shortRow?.leverage)) ? Number(shortRow.leverage) : oldLev };
  for (const r of availableCustom(cfg?.account_id)) {
    const row = saved?.[r.strategy_key];
    out[r.strategy_key] = { enabled: row?.enabled === true, leverage: r.spec?.kind === 'grid15' ? 1 : LIVE_LEV_ALLOWED.includes(Number(row?.leverage)) ? Number(row.leverage) : oldLev };
  }
  return out;
}
function enabledLiveStrategies(cfg) {
  const settings = liveStrategySettings(cfg);
  return Object.keys(settings).filter(key => key !== 'rally_short' && settings[key].enabled);
}
function strategyLeverage(cfg, key) {
  const settings = liveStrategySettings(cfg);
  return (settings[key] || settings[liveStrategy(cfg)]).leverage;
}
// one-time move to these rules (old default live_lev=1 / empty strategy)
if (!db.prepare("SELECT 1 FROM settings WHERE key='rules_v5'").get()) {
  db.prepare("UPDATE agent_config SET live_lev=3, live_strategy='auto'").run();
  db.prepare("INSERT INTO settings (key,value) VALUES ('rules_v5','1')").run();
}
function getOpenList(accountId, mode) {
  return db.prepare("SELECT * FROM agent_positions WHERE account_id=? AND mode=? AND status='open' ORDER BY id").all(accountId, mode);
}
function getHold(accId, mode, coin) {
  return db.prepare('SELECT qty FROM agent_holdings WHERE account_id=? AND mode=? AND coin=?').get(accId, mode, coin)?.qty || 0;
}
function addHold(accId, mode, coin, dq) {
  db.prepare('INSERT INTO agent_holdings (account_id,mode,coin,qty) VALUES (?,?,?,?) ON CONFLICT(account_id,mode,coin) DO UPDATE SET qty=qty+excluded.qty').run(accId, mode, coin, dq);
}
function allHolds(accId, mode) {
  return db.prepare('SELECT coin, qty FROM agent_holdings WHERE account_id=? AND mode=? AND ABS(qty)>1e-12').all(accId, mode);
}
function addCol(t, c, def) {
  const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(x => x.name);
  if (!cols.includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
}
addCol('agent_config', 'risk_pct', 'REAL DEFAULT 1');
addCol('accounts', 'api_key', "TEXT DEFAULT ''");
addCol('accounts', 'api_secret', "TEXT DEFAULT ''");
addCol('accounts', 'can_view_research', 'INTEGER DEFAULT 0');
if (!db.prepare("SELECT 1 FROM settings WHERE key='research_access_seeded'").get()) {
  db.prepare("UPDATE accounts SET can_view_research=1 WHERE lower(panel_username)='nima' AND role<>'admin'").run();
  db.prepare("INSERT INTO settings (key,value) VALUES ('research_access_seeded','1')").run();
}
addCol('agent_positions', 'tp1', 'REAL DEFAULT 0');
addCol('agent_positions', 'tp2', 'REAL DEFAULT 0');
addCol('agent_positions', 'remaining_btc', 'REAL DEFAULT 0');
addCol('agent_positions', 'tp1_done', 'INTEGER DEFAULT 0');
addCol('agent_positions', 'risk_dist', 'REAL DEFAULT 0');
addCol('agent_positions', 'market', "TEXT DEFAULT 'BTCUSDT'");
addCol('agent_positions', 'feat_json', 'TEXT DEFAULT \'\'');
addCol('agent_positions', 'ml_pwin', 'REAL DEFAULT NULL');
addCol('agent_positions', 'ml_said', 'INTEGER DEFAULT NULL');
addCol('agent_positions', 'signal_bar', 'INTEGER DEFAULT 0'); // open time (ms) of the 1h bar that gave the A+
addCol('agent_positions', 'close_fail', 'INTEGER DEFAULT 0'); // live close attempts that Nobitex refused
db.exec(`CREATE TABLE IF NOT EXISTS agent_holdings (
  account_id INTEGER NOT NULL, mode TEXT NOT NULL, coin TEXT NOT NULL,
  qty REAL DEFAULT 0, PRIMARY KEY (account_id, mode, coin)
);`);
// one-time: old single-coin balances -> per-coin holdings
try {
  for (const c of db.prepare('SELECT account_id, paper_btc, live_btc_held FROM agent_config WHERE paper_btc<>0 OR live_btc_held<>0').all()) {
    if (c.paper_btc) db.prepare('INSERT INTO agent_holdings (account_id,mode,coin,qty) VALUES (?,?,\'BTC\',?) ON CONFLICT(account_id,mode,coin) DO UPDATE SET qty=qty+excluded.qty').run(c.account_id, 'paper', c.paper_btc);
    if (c.live_btc_held) db.prepare('INSERT INTO agent_holdings (account_id,mode,coin,qty) VALUES (?,?,\'BTC\',?) ON CONFLICT(account_id,mode,coin) DO UPDATE SET qty=qty+excluded.qty').run(c.account_id, 'live', c.live_btc_held);
  }
  db.exec('UPDATE agent_config SET paper_btc=0, live_btc_held=0');
} catch {}
const AGENT_DEFAULT_WL = 'BTCUSDT,ETHUSDT,GRAMUSDT,DOTUSDT,XRPUSDT,XLMUSDT,ADAUSDT';
try {
  const w = db.prepare("SELECT value FROM settings WHERE key='agent_watchlist'").get();
  if (w && w.value === 'BTCUSDT,ETHUSDT,SOLUSDT')
    db.prepare("UPDATE settings SET value=? WHERE key='agent_watchlist'").run(AGENT_DEFAULT_WL);
  if (!w) db.prepare("INSERT INTO settings (key,value) VALUES ('agent_watchlist',?)").run(AGENT_DEFAULT_WL);
} catch {}
db.exec(`CREATE TABLE IF NOT EXISTS agent_brain (
  key TEXT PRIMARY KEY, weights TEXT DEFAULT '', scaler TEXT DEFAULT '',
  n INTEGER DEFAULT 0, acc REAL DEFAULT 0, mean_r REAL DEFAULT 0,
  version INTEGER DEFAULT 0, trained_upto INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS agent_learn_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT DEFAULT (datetime('now')),
  n_samples INTEGER DEFAULT 0, acc REAL DEFAULT 0, mean_r REAL DEFAULT 0,
  promoted INTEGER DEFAULT 0, note TEXT DEFAULT ''
);`);
db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES ('retrain_every','50')").run();
// Strategy changed 15m scalps -> 1h trend: old weights multiply different
// features, so the old head is retired, not padded. New strategy, new head.
addCol('agent_brain', 'feat_ver', 'INTEGER DEFAULT 0');
addCol('agent_brain', 'avg_win_r', 'REAL DEFAULT 0');
addCol('agent_brain', 'avg_loss_r', 'REAL DEFAULT 0');
// Replayed history (seed-brain.js) so the brain does not start empty.
// One row per unique setup; real closed trades override a seed with the same key.
db.exec(`CREATE TABLE IF NOT EXISTS agent_lessons (
  key TEXT PRIMARY KEY, feat_json TEXT NOT NULL, y INTEGER NOT NULL, r REAL NOT NULL,
  t INTEGER NOT NULL, source TEXT DEFAULT 'backtest', feat_ver INTEGER DEFAULT 0
);`);
try {
  const b = db.prepare('SELECT feat_ver FROM agent_brain WHERE key=?').get('main');
  if (b && Number(b.feat_ver) !== agent.ML_FEAT_VER) {
    db.prepare('DELETE FROM agent_brain WHERE key=?').run('main');
    db.prepare("INSERT INTO agent_learn_log (n_samples,acc,mean_r,promoted,note) VALUES (0,0,0,0,'new 1h strategy — brain restarted fresh')").run();
    console.log('[brain] strategy changed — restarted fresh');
  }
} catch {}
db.prepare("UPDATE agent_positions SET remaining_btc=size_btc WHERE status='open' AND remaining_btc=0").run();
// Which strategy each position / lesson / brain belongs to (old rows = the 1h trend strategy).
addCol('agent_positions', 'strategy', "TEXT DEFAULT 'trend1h'");
addCol('agent_lessons', 'strategy', "TEXT DEFAULT 'trend1h'");
// long only now: old SHORT backtest lessons would teach the dip brains a side they never trade
if (!db.prepare("SELECT 1 FROM settings WHERE key='lessons_long_only'").get()) {
  db.prepare("DELETE FROM agent_lessons WHERE source='backtest' AND strategy LIKE 'dip%' AND key LIKE '%|sell|%'").run();
  db.prepare("INSERT INTO settings (key,value) VALUES ('lessons_long_only','1')").run();
}
// Base strategy for the panel's signal card and brain defaults (paper + live follow each account's live settings).
function getStrategy() { return 'dip'; }
function strategyInfo(key = getStrategy()) { const st = agent.STRATEGIES[key]; return { key: st.key, name: st.name, rules: st.rules }; }
const brainKey = (strat) => (strat === 'trend1h' ? 'main' : strat); // old brain row keeps its key
// BTC trend for Trade Man's "BTC in uptrend" input (cached 10 min)
let btcCtx = { t: 0, c: null, I: null };
async function btcContext() {
  if (btcCtx.c && Date.now() - btcCtx.t < 600e3) return btcCtx;
  try { const c = await agent.fetchLongCandles('BTCUSDT', 3000); btcCtx = { t: Date.now(), c, I: agent.dipIndicators(c) }; } catch {}
  return btcCtx;
}
async function withBtc(A) { const b = await btcContext(); if (A && A.barT) A.btcUp = agent.btcUpAt(b.c, b.I, A.barT); return A; }
// Analysis of one market (closed 1h bars only): Python Trade Man, JS twin if Python is down.
async function analyzeWith(market, strat = getStrategy()) {
  const c = await agent.fetchLongCandles(market, 3000);
  const r = await svc.analyze(market, c, null, strat);
  await withBtc(r.analysis);
  return r;
}
function validMarket(m) { return agent.MARKETS.includes(m) ? m : 'BTCUSDT'; }
function coinOf(market) { return market.replace('USDT', ''); }
// Admin-editable watchlist (repo's paper_watchlist idea, working version).
// Cycle trades only these markets; BTC is always fetched for bias alignment.
function getWatchlist() {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get('agent_watchlist');
  const list = String(row?.value || AGENT_DEFAULT_WL).split(',')
    .map(s => agent.normalizeMarket(s)).filter(s => agent.MARKETS.includes(s));
  return [...new Set(list)].length ? [...new Set(list)] : ['BTCUSDT'];
}
function getBacktestCoins() {
  const row = db.prepare("SELECT value FROM settings WHERE key='agent_backtest_coins'").get();
  const staged = String(row?.value || '').split(',').map(s => agent.normalizeMarket(s)).filter(s => agent.MARKETS.includes(s));
  return [...new Set([...getWatchlist(), ...staged])];
}
if (!db.prepare("SELECT 1 FROM settings WHERE key='agent_backtest_coins'").get()) saveInitialBacktestCoins();
function saveInitialBacktestCoins() {
  db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES ('agent_backtest_coins',?)").run(getWatchlist().join(','));
}
function saveCoinList(key, markets) {
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, [...new Set(markets)].join(','));
}
function coinStageAfter() {
  try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key='agent_backtest_coin_after'").get()?.value || '{}'); }
  catch { return {}; }
}
function testedBacktestCoins() {
  const tested = {};
  const after = coinStageAfter();
  for (const row of db.prepare("SELECT id,result_json FROM backtests WHERE status='done' ORDER BY id DESC LIMIT 80").all()) {
    let result; try { result = JSON.parse(row.result_json || '{}'); } catch { continue; }
    const missing = new Set((result.missing || []).map(x => `${x.coin}USDT`));
    for (const market of (result.coins || []).map(x => `${x}USDT`)) {
      const trades = result.byCoin?.[coinOf(market)]?.n || 0;
      if (row.id > (Number(after[market]) || 0) && !missing.has(market) && result.days >= 90 && trades > 0 && !tested[market]) tested[market] = { id: row.id, trades };
    }
  }
  return tested;
}
function coinLeverageCaps(cfg) {
  try {
    const caps = JSON.parse(cfg?.coin_leverage_caps || '{}');
    return caps && typeof caps === 'object' && !Array.isArray(caps) ? caps : {};
  } catch { return {}; }
}
function coinLeverageCap(cfg, market) {
  const v = Number(coinLeverageCaps(cfg)[market]);
  return v >= 1 && v <= 5 && Number.isInteger(v * 2) ? v : 5;
}
function tradesToday(accountId, mode, market) {
  if (market) return db.prepare("SELECT COUNT(*) c FROM agent_positions WHERE account_id=? AND mode=? AND market=? AND date(opened_at)=date('now')").get(accountId, mode, market).c;
  return db.prepare("SELECT COUNT(*) c FROM agent_positions WHERE account_id=? AND mode=? AND date(opened_at)=date('now')").get(accountId, mode).c;
}
function coinPriceFromMap(map, coin) {
  const m = coin + 'USDT';
  return (map[m] && map[m].close) || 0;
}
function freshCash(accId) {
  return db.prepare('SELECT paper_usdt FROM agent_config WHERE account_id=?').get(accId)?.paper_usdt ?? 0;
}
// SQLite datetime('now') is UTC without a zone marker; parse it as UTC, not local time.
function hrsSince(iso) {
  const s = String(iso || '');
  const utc = /Z$|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z';
  return (Date.now() - new Date(utc).getTime()) / 3600e3;
}
// Latest traded USDT price (<=20s old). Stops/targets are judged on THIS,
// never on the last closed 1h candle (that can be up to an hour stale).
async function livePrice(coin) {
  try { return (await marketStat(coin.toLowerCase(), 'usdt', 20000)).px; } catch { return 0; }
}
// An A+ is judged on a closed bar; by the time we act, price has moved.
// Enter at the live price only while the setup still makes sense.
const MAX_ENTRY_DRIFT_R = 0.3;
function freshSetup(A, px) {
  const L = A.bias === 'Long';
  if (!(px > 0)) return { skip: 'no live price' };
  if (A.timeframe === '15m' && A.barT && Date.now() > A.barT + 30 * 60e3) return { skip: '15m signal bar too old' };
  if (A.timeframe === '1m' && A.barT && Date.now() > A.barT + 3 * 60e3) return { skip: '1m signal bar too old' };
  if (A.barT && Date.now() > A.barT + 2 * 3600e3) return { skip: 'signal bar too old' };
  if (agent.isAgentStrategy(A.strategy)) {
    const PF = agent.prof(A.strategy);
    // backtest buys at the next bar's open and sets TP/SL from THAT price
    if (L) {
      if (px > A.close + 0.5 * A.atr) return { skip: 'price already bounced (+0.5 ATR)' };
      if (px < A.close - 2 * A.atr) return { skip: 'price fell too far (-2 ATR) — wait' };
    } else {
      if (px < A.close - 0.5 * A.atr) return { skip: 'price already dropped (-0.5 ATR)' };
      if (px > A.close + 2 * A.atr) return { skip: 'price rose too far (+2 ATR) — wait' };
    }
    const sl = L ? px - PF.slAtr * A.atr : px + PF.slAtr * A.atr, tp = L ? px + PF.tpAtr * A.atr : px - PF.tpAtr * A.atr;
    return { A: { ...A, entry: px, sl, tp1: tp, tp2: tp, risk: Math.abs(px - sl) } };
  }
  if (L ? (px <= A.sl || px >= A.tp1) : (px >= A.sl || px <= A.tp1)) return { skip: 'price already left the setup' };
  const drift = (L ? px - A.entry : A.entry - px) / A.risk;
  if (drift > MAX_ENTRY_DRIFT_R) return { skip: `price ran ${drift.toFixed(1)}R away` };
  return { A: { ...A, entry: px, risk: Math.abs(px - A.sl) } };
}
// Market (liquidity) check before ANY entry, paper and live — protects the fill:
//   24h traded volume on Nobitex >= 10,000 USDT, trade <= 1% of that volume,
//   bid/ask spread <= 0.5%, market not closed. (Volume as a signal filter was
//   tested: too little Nobitex volume history to prove an edge, so it guards fills only.)
const LIQ = { minVol24: 10000, maxShareOfVol: 0.01, maxSpread: 0.005 };
async function liquidityCheck(coin, notional) {
  let st;
  try { st = await marketStat(coin.toLowerCase(), 'usdt', 20000); } catch { return { ok: false, why: 'no market data from Nobitex' }; }
  const mid = st.bid > 0 && st.ask > 0 ? (st.bid + st.ask) / 2 : st.px;
  const spread = st.bid > 0 && st.ask > 0 ? (st.ask - st.bid) / mid : null;
  const checks = [
    { name: 'Market open on Nobitex', ok: !st.closed },
    { name: `24h volume ${Math.round(st.vol).toLocaleString('en-US')} USDT (min ${LIQ.minVol24.toLocaleString('en-US')})`, ok: st.vol >= LIQ.minVol24 },
    { name: `Trade ${notional.toFixed(2)} USDT = ${(st.vol > 0 ? notional / st.vol * 100 : 100).toFixed(3)}% of 24h volume (max ${LIQ.maxShareOfVol * 100}%)`, ok: st.vol > 0 && notional <= st.vol * LIQ.maxShareOfVol },
    { name: spread == null ? 'Spread unknown (no order book)' : `Spread ${(spread * 100).toFixed(3)}% (max ${LIQ.maxSpread * 100}%)`, ok: spread != null && spread <= LIQ.maxSpread },
  ];
  const bad = checks.find(c => !c.ok);
  return { ok: !bad, why: bad ? bad.name : '', checks, vol: st.vol, spread };
}
// 'auto': for THIS setup, Trade Man estimates each exit profile's expected profit from
// what it learned (its brain per profile: win chance x avg win - loss chance x avg loss,
// in % of the position) and uses the best one. No brain yet -> TP 1 / SL 4 (best 3y profile).
function chooseExit(A, market) {
  if (A.strategy !== 'auto' || A.grade !== 'A+') return { A, why: '' };
  const x = agent.extractFeatures(A, market);
  let best = null; const parts = [];
  for (const k of agent.EXIT_PROFILES) {
    const r = db.prepare('SELECT * FROM agent_brain WHERE key=?').get(brainKey(k));
    if (!r || !r.weights || (r.n || 0) < BRAIN_MIN_SAMPLES) continue;
    let model; try { model = { weights: JSON.parse(r.weights), scaler: JSON.parse(r.scaler) }; } catch { continue; }
    if (model.weights.length !== agent.ML_FEATURES.length + 1) continue;
    const p = agent.predictProba(x, model);
    const W = Number(r.avg_win_r) || 0, L = Number(r.avg_loss_r) || 0;
    // only a brain that beat the base rate on unseen trades may move the exit away from TP1/SL4
    // (TP1/SL4 frees the wallet fastest: best end result in the 3y whole-wallet test)
    const skilled = (Number(r.skill) || 0) > 0 && labProven(k);
    if (!skilled && k !== 'dip') { parts.push(`${k === 'dip_bal' ? 'TP1.5/SL3' : 'TP2/SL3'} still learning (${r.n} lessons)`); continue; }
    const evR = skilled ? p * W - (1 - p) * L : Number(r.mean_r) || 0;
    const evPct = evR * agent.prof(k).slAtr * A.atr / A.close * 100;
    parts.push(`${k === 'dip' ? 'TP1/SL4' : k === 'dip_bal' ? 'TP1.5/SL3' : 'TP2/SL3'} ${evPct >= 0 ? '+' : ''}${evPct.toFixed(2)}%${skilled ? '' : ' avg'}`);
    if (!best || evPct > best.ev) best = { k, ev: evPct, p };
  }
  const key = best ? best.k : 'dip';
  const P = agent.prof(key), c = A.close, atr = A.atr;
  const sl = c - P.slAtr * atr, tp = c + P.tpAtr * atr;
  const why = best ? `Trade Man picked ${agent.STRATEGIES[key].name} (expected ${parts.join(' · ')})` : `Trade Man has not learned the exits yet → TP 1 / SL 4${parts.length ? ' (' + parts.join(' · ') + ')' : ''}`;
  return { A: { ...A, strategy: key, sl, tp1: tp, tp2: tp, risk: Math.abs(c - sl) }, why, key };
}
// One entry per signal bar per account+mode+market: the 5-min loop re-reads the
// same closed bar 12x an hour and must not re-enter after a quick stop-out.
function tookBar(accId, mode, market, barT) {
  if (!barT) return false;
  return !!db.prepare('SELECT 1 FROM agent_positions WHERE account_id=? AND mode=? AND market=? AND signal_bar=? LIMIT 1').get(accId, mode, market, barT);
}

// ---------- ML brain ----------
// Lessons = unique setups (real closed trades + replayed history), label = net R > 0.
// The brain only vetoes once it has 30+ lessons AND beat the plain base rate on
// held-out newest trades. Veto line = break-even win chance from the real
// avg win/loss size, so a 40%-win / 2R setup is not thrown away.
const BRAIN_MIN_SAMPLES = 30;   // brain stays silent until it saw this many lessons
const BRAIN_VETO_P = 0.45;      // fallback veto line before avg win/loss is known
addCol('agent_brain', 'skill', 'REAL DEFAULT 0'); // held-out log-loss gain vs base rate (>0 = useful)
function getBrain(strat = getStrategy()) {
  const r = db.prepare('SELECT * FROM agent_brain WHERE key=?').get(brainKey(strat));
  if (!r || !r.weights) return { ready: false, n: 0 };
  try {
    const need = agent.ML_FEATURES.length;
    const w = JSON.parse(r.weights);
    const sc = JSON.parse(r.scaler);
    if (w.length !== need + 1 || sc.mean.length !== need) return { ready: false, n: r.n || 0 };
    const W = Number(r.avg_win_r) || 0, Lr = Number(r.avg_loss_r) || 0;
    return {
      // a say in live trades only after BOTH: beats the base rate on held-out lessons AND on
      // 50+ real Paper Lab trades it guessed before they closed
      ready: (r.n || 0) >= BRAIN_MIN_SAMPLES && Number(r.skill) > 0 && labProven(strat),
      n: r.n, acc: r.acc, meanR: r.mean_r, version: r.version, skill: Number(r.skill) || 0,
      trainedUpto: r.trained_upto, updatedAt: r.updated_at,
      vetoBelow: W > 0 && Lr > 0 ? Lr / (W + Lr) : BRAIN_VETO_P,
      weights: w, scaler: sc,
    };
  } catch { return { ready: false, n: r.n || 0 }; }
}
async function brainPredict(A, market) {
  const b = getBrain(A.strategy || 'dip');
  if (!b.ready) return { p: null, brain: b, veto: false };
  const r = await svc.predict(agent.extractFeatures(A, market), b);
  return { p: r.p, brain: b, veto: r.p < b.vetoBelow };
}
// Same setup taken by several accounts = ONE lesson (copies would fake confidence).
function lessonKey(market, side, bar, strat = 'dip') { return `${strat === 'trend1h' ? '' : strat + '|'}${market}|${side}|${bar}`; }
function labeledTrades(strat = getStrategy()) {
  const out = new Map();
  for (const s of db.prepare('SELECT * FROM agent_lessons WHERE feat_ver=? AND strategy=? ORDER BY t').all(agent.ML_FEAT_VER, strat)) {
    let x = null; try { x = JSON.parse(s.feat_json); } catch {}
    if (x && x.length === agent.ML_FEATURES.length) out.set(s.key, { x, y: s.y, said: null, r: s.r, t: s.t, real: false });
  }
  // ml_said = the brain's call recorded at open, BEFORE the outcome (prequential honesty).
  const rows = db.prepare(`SELECT market, side, signal_bar, opened_at, entry_price, feat_json, ml_pwin, ml_said,
      pnl_usdt, risk_dist, size_btc, closed_at FROM agent_positions
    WHERE status='closed' AND close_reason<>'reset' AND feat_json<>'' AND closed_at<>'' AND strategy=? ORDER BY closed_at`).all(strat);
  for (const r of rows) {
    let x = null; try { x = JSON.parse(r.feat_json); } catch {}
    if (!x || x.length !== agent.ML_FEATURES.length) continue;
    const key = r.signal_bar ? lessonKey(r.market, r.side, r.signal_bar, strat) : `${r.market}|${r.side}|${r.entry_price}|${String(r.opened_at).slice(0, 16)}`;
    if (out.has(key) && out.get(key).real) continue; // first account's copy wins
    const riskUsdt = Number(r.risk_dist) * Number(r.size_btc);
    const R = riskUsdt > 0 ? Number(r.pnl_usdt) / riskUsdt : 0;
    const said = r.ml_said ?? (r.ml_pwin == null ? null : (Number(r.ml_pwin) >= 0.5 ? 1 : 0));
    out.set(key, { x, y: R > 0 ? 1 : 0, said, r: R, t: new Date(String(r.closed_at).replace(' ', 'T') + 'Z').getTime(), real: true });
  }
  return [...out.values()].sort((a, b) => a.t - b.t);
}
// ONE brain, warm-started on the recent window after every new lesson.
// Skill test first: a cold model fit on the oldest 80% must beat the base rate
// on the newest 20%, or the brain keeps learning but is not allowed to veto.
async function trainBrain(manual, strat = getStrategy()) {
  jobStart('train', `Brain training · ${agent.STRATEGIES[strat].name}`, [
    { key: 'lessons', label: 'Collect lessons' }, { key: 'skill', label: 'Skill test (unseen trades)' },
    { key: 'refine', label: 'Trade Man learns' }, { key: 'save', label: 'Save brain' },
  ]);
  try {
    const r = await trainBrainSteps(manual, strat);
    jobEnd('train', true, '', r.ok ? `brain #${r.version} · ${r.n} lessons · ${r.vetoActive ? 'may block weak setups' : 'watch-only'}` : r.error);
    return r;
  } catch (e) { jobEnd('train', false, e.message || e); throw e; }
}
async function trainBrainSteps(manual, strat) {
  jobStep('train', 'lessons', 'active', 'reading closed trades + backtest lessons');
  const rows = labeledTrades(strat);
  jobStep('train', 'lessons', 'done', `${rows.length} unique lessons (${rows.filter(r => r.real).length} real)`);
  if (rows.length < 10)
    return { ok: false, error: `Not enough lessons yet (${rows.length}/10). Close real trades or run a Backtest.` };
  const prev = getBrain(strat);
  jobStep('train', 'skill', 'active', rows.length >= 150 ? 'fit on oldest 80%, score newest 20%' : '');
  // A fair skill test needs 30+ held-out trades (newest 20%) — fewer and a
  // "pass" is just luck, so the brain stays watch-only until 150 lessons.
  let skill = 0, skillNote = `skill test needs 150 lessons (has ${rows.length}) — watch-only`;
  if (rows.length >= 150) {
    const cut = Math.floor(rows.length * 0.8);
    const train = rows.slice(0, cut), test = rows.slice(cut);
    const cand = await svc.refine(train.slice(-300), null);
    if (cand.ok) {
      const base = Math.min(0.99, Math.max(0.01, train.filter(r => r.y).length / train.length));
      const naive = { weights: [Math.log(base / (1 - base)), ...new Array(agent.ML_FEATURES.length).fill(0)], scaler: { mean: new Array(agent.ML_FEATURES.length).fill(0), std: new Array(agent.ML_FEATURES.length).fill(1) } };
      skill = agent.logLoss(test, naive) - agent.logLoss(test, cand.model);
      skillNote = skill > 0 ? `beats base rate on newest ${test.length} (+${skill.toFixed(3)})` : `no better than base rate on newest ${test.length} — veto OFF`;
    }
  }
  jobStep('train', 'skill', rows.length >= 150 ? 'done' : 'skipped', skillNote);
  jobStep('train', 'refine', 'active', `warm-start on newest ${Math.min(300, rows.length)} lessons`);
  const ev = await svc.refine(rows.slice(-300), prev.weights || null, prev.scaler || null);
  if (!ev.ok) return { ok: false, error: ev.error || 'Learning failed.' };
  jobStep('train', 'refine', 'done', `via ${ev.via || 'trade-man'}`);
  jobStep('train', 'save', 'active');
  const judged = rows.filter(r => r.real && r.said !== null);
  const preq = judged.length ? judged.filter(r => r.said === r.y).length / judged.length : null;
  const wins = rows.filter(r => r.y), losses = rows.filter(r => !r.y);
  const avgWin = wins.length ? wins.reduce((s, r) => s + r.r, 0) / wins.length : 0;
  const avgLoss = losses.length ? -losses.reduce((s, r) => s + r.r, 0) / losses.length : 0;
  const meanR = rows.reduce((s, r) => s + r.r, 0) / rows.length;
  const v = (prev.version || 0) + 1;
  db.prepare(`INSERT INTO agent_brain (key,weights,scaler,n,acc,mean_r,version,trained_upto,feat_ver,avg_win_r,avg_loss_r,skill,updated_at)
    VALUES (?,?,?,?,?,?,?,?,${agent.ML_FEAT_VER},?,?,?,datetime('now'))
    ON CONFLICT(key) DO UPDATE SET weights=excluded.weights, scaler=excluded.scaler, n=excluded.n,
    acc=excluded.acc, mean_r=excluded.mean_r, version=agent_brain.version+1, trained_upto=excluded.trained_upto,
    feat_ver=${agent.ML_FEAT_VER}, avg_win_r=excluded.avg_win_r, avg_loss_r=excluded.avg_loss_r, skill=excluded.skill, updated_at=datetime('now')`)
    .run(brainKey(strat), JSON.stringify(ev.model.weights), JSON.stringify(ev.model.scaler), rows.length, preq, meanR, v, rows.length, avgWin, avgLoss, skill);
  const nReal = rows.filter(r => r.real).length;
  db.prepare('INSERT INTO agent_learn_log (n_samples,acc,mean_r,promoted,note) VALUES (?,?,?,?,?)')
    .run(rows.length, preq, meanR, skill > 0 ? 1 : 0, `[${strat}] refine #${v}: ${rows.length} lessons (${nReal} real), avg ${meanR >= 0 ? '+' : ''}${meanR.toFixed(2)}R, ${skillNote}` + (judged.length ? `, past calls right ${Math.round(preq * 100)}%` : ''));
  jobStep('train', 'save', 'done', `brain #${v} saved`);
  return { ok: true, refined: true, version: v, acc: preq, n: rows.length, real: nReal, skill, vetoActive: rows.length >= BRAIN_MIN_SAMPLES && skill > 0 };
}
async function maybeRetrain() {
  // every new lesson teaches its strategy's brain a little — cheap, always on
  for (const strat of Object.keys(agent.STRATEGIES)) {
    try {
      const n = labeledTrades(strat).length;
      const upto = db.prepare('SELECT trained_upto FROM agent_brain WHERE key=?').get(brainKey(strat))?.trained_upto || 0;
      if (n >= 10 && n !== upto) await trainBrain(false, strat);
    } catch (e) { console.log('[brain]', strat, String(e.message || e).slice(0, 100)); }
  }
}
async function btcUsdtPrice() {
  return (await marketStat('btc', 'usdt')).px;
}
async function freeUsdt(acc) {
  const w = await fetchLiveWallets(acc);
  return Number((w.find(x => x.currency === 'USDT') || {}).balance || 0);
}
function todayKey() { return new Date().toISOString().slice(0, 10); }
const r1 = (n) => Math.round(Number(n) || 0).toLocaleString('en-US'); // whole USDT
// Prices must be readable: "at 1" for GRAM 1.141 is impossible to check on Nobitex.
const r6 = (n) => {
  const v = Number(n) || 0, a = Math.abs(v);
  const d = a >= 1000 ? 2 : a >= 1 ? 4 : a >= 0.01 ? 6 : 8;
  return v.toLocaleString('en-US', { maximumFractionDigits: d });
};
const sgn = (n) => (Number(n) >= 0 ? '+' : '') + Number(n).toFixed(3);
function entryBlock(trades, dayPnl, dayStart) {
  if (trades >= 3) return '3 trades done today';
  if (dayStart > 0 && dayPnl <= -0.03 * dayStart) return 'day -3% stop';
  return null;
}
// Settle qty (coin units) of a position, paper or live. Returns realized pnl.
function settleClose(accId, mode, coin, pos, qty, exitPrice, why, isFull, orderInfo) {
  const fee = AGENT_FEE;
  const dayCol = mode === 'paper' ? 'paper_day_pnl' : 'live_day_pnl';
  let pnl;
  if (pos.side === 'buy') {
    const proceeds = qty * exitPrice * (1 - fee);
    pnl = proceeds - qty * pos.entry_price * (1 + fee);
    if (mode === 'paper') db.prepare('UPDATE agent_config SET paper_usdt=paper_usdt+? WHERE account_id=?').run(proceeds, accId);
    addHold(accId, mode, coin, -qty);
  } else {
    const cost = qty * exitPrice * (1 + fee);
    pnl = qty * pos.entry_price * (1 - fee) - cost;
    if (mode === 'paper') db.prepare('UPDATE agent_config SET paper_usdt=paper_usdt-? WHERE account_id=?').run(cost, accId);
    addHold(accId, mode, coin, qty);
  }
  const rem = Math.max(0, (pos.remaining_btc || pos.size_btc) - qty);
  if (isFull) {
    db.prepare("UPDATE agent_positions SET status='closed', closed_at=datetime('now'), close_reason=?, pnl_usdt=pnl_usdt+?, remaining_btc=0, order_info=? WHERE id=?").run(why, pnl, orderInfo || '', pos.id);
  } else {
    db.prepare('UPDATE agent_positions SET remaining_btc=?, tp1_done=1, sl=?, pnl_usdt=pnl_usdt+?, order_info=? WHERE id=?').run(rem, pos.entry_price, pnl, orderInfo || '', pos.id);
  }
  db.prepare(`UPDATE agent_config SET ${dayCol}=${dayCol}+? WHERE account_id=?`).run(pnl, accId);
  return pnl;
}
function managePaper(acc, pos, price, coin) {
  const rem = pos.remaining_btc || pos.size_btc;
  if (agent.isAgentStrategy(pos.strategy)) {
    const S = pos.side === 'sell'; // short: stop ABOVE, target BELOW
    const why = (S ? price >= pos.sl : price <= pos.sl) ? 'stop-loss' : (S ? price <= pos.tp2 : price >= pos.tp2) ? 'take-profit'
      : hrsSince(pos.opened_at) >= agent.prof(pos.strategy).maxBars ? 'time-stop' : null;
    if (!why) return { done: `paper holds ${rem.toFixed(6)} (entry ${r6(pos.entry_price)}, TP ${r6(pos.tp2)}, SL ${r6(pos.sl)})` };
    let pnl = settleClose(acc.id, 'paper', coin, pos, rem, price, why, true);
    if ((pos.leverage || 1) > 1 || S) { // margin fee 0.05%/day on the position, like Nobitex (a short always borrows)
      const fee = rem * pos.entry_price * 0.0005 * Math.max(1, Math.ceil(hrsSince(pos.opened_at) / 24));
      db.prepare('UPDATE agent_config SET paper_usdt=paper_usdt-?, paper_day_pnl=paper_day_pnl-? WHERE account_id=?').run(fee, fee, acc.id);
      db.prepare('UPDATE agent_positions SET pnl_usdt=pnl_usdt-? WHERE id=?').run(fee, pos.id);
      pnl -= fee;
    }
    const word = why === 'take-profit' ? 'WIN' : why === 'stop-loss' ? 'STOP-LOSS' : `closed after ${agent.prof(pos.strategy).maxBars}h`;
    return { done: `paper ${why} (${sgn(pnl)})`, notify: `Paper ${coin}: ${word} at ${r6(price)} (${sgn(pnl)} USDT). No real money.` };
  }
  // old non-dip paper position (from removed strategies): close it at market
  const pnl = settleClose(acc.id, 'paper', coin, pos, rem, price, 'retired-strategy', true);
  return { done: `paper closed old-strategy trade (${sgn(pnl)})` };
}
async function openPaper(acc, cfg, A0, action, price, coin, market, equity, budget) {
  if (tookBar(acc.id, 'paper', market, A0.barT)) return { done: 'paper waits (this signal bar already traded)' };
  const selectedStrategy = A0.variant || A0.strategy;
  const pick = chooseExit(A0, market);
  A0 = pick.A;
  const fs0 = freshSetup(A0, price);
  if (fs0.skip) return { done: `paper skips (${fs0.skip})` };
  const A = fs0.A;
  const bv = await brainPredict(A, market);
  if (bv.veto)
    return { done: `brain veto (${Math.round(bv.p * 100)}% win chance, needs ${Math.round(bv.brain.vetoBelow * 100)}%)` };
  // paper = live rules: whole wallet x leverage (Panic Dip max 2x; cash may go negative = borrowed, like margin)
  const plev = Math.min(agent.setupLev(A, strategyLeverage(cfg, A0.variant || (agent.isShort(A0.strategy) ? 'rally_short' : A0.strategy))), coinLeverageCap(cfg, market));
  const use = Math.min(budget * plev / (A.entry * (1 + AGENT_FEE)), Math.max(0, freshCash(acc.id)) * plev / (A.entry * (1 + AGENT_FEE)));
  const notional = use * A.entry;
  if (notional < 0.5) return { done: 'paper waits (not enough virtual USDT)' };
  const LQ = await liquidityCheck(coin, notional);
  if (!LQ.ok) return { done: `paper skips — market check failed: ${LQ.why}` };
  const side = action === 'sell' ? 'sell' : 'buy';
  const feat = JSON.stringify(agent.extractFeatures(A, market));
  const mlSaid = (bv.p === null || bv.p === undefined) ? null : (bv.p >= 0.5 ? 1 : 0);
  db.prepare("INSERT INTO agent_positions (account_id,mode,market,side,size_btc,remaining_btc,entry_price,sl,tp1,tp2,risk_dist,feat_json,ml_pwin,ml_said,signal_bar,strategy,leverage,signal_px,variant) VALUES (?,'paper',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(acc.id, market, side, use, use, A.entry, A.sl, A.tp1, A.tp2, A.risk, feat, bv.p, mlSaid, A.barT || 0, A.strategy || 'dip', plev, A.close || 0, selectedStrategy === 'auto' ? 'auto' : (A0.variant || ''));
  if (side === 'buy') {
    db.prepare('UPDATE agent_config SET paper_usdt=paper_usdt-? WHERE account_id=?').run(notional * (1 + AGENT_FEE), acc.id);
    db.prepare('UPDATE agent_config SET paper_usdt=0 WHERE account_id=? AND ABS(paper_usdt)<1e-9').run(acc.id);
    addHold(acc.id, 'paper', coin, use);
  } else { // virtual short: sale proceeds in, coin owed (negative holding) until bought back
    db.prepare('UPDATE agent_config SET paper_usdt=paper_usdt+? WHERE account_id=?').run(notional * (1 - AGENT_FEE), acc.id);
    addHold(acc.id, 'paper', coin, -use);
  }
  return {
    done: `paper opened ${side} ${use.toFixed(6)} ${coin} (${notional.toFixed(2)} USDT, x${plev}) — ${pick.why || A.strategy}`,
    notify: `Paper ${coin}: ${side === 'sell' ? 'SHORTED' : 'BOUGHT'} ${use.toFixed(6)} at ${r6(A.entry)} (x${plev}, ${A.setup === 'panic' ? 'Panic Dip' : A.setup === 'rally' ? 'Rally Short' : 'Trend Dip'}).\nStop: ${r6(A.sl)} / Target: ${r6(A.tp2)}.\n${pick.why || ''}\nNo real money. Just test.`,
  };
}


// ---------- LIVE = Nobitex MARGIN wallet only (never the spot wallet) ----------
// Every live trade is a margin BUY position opened from the margin wallet's USDT.
// Right after it opens, the stop and the target are placed ON NOBITEX as one OCO
// close order (take-profit limit + stop-limit), so they work even if this panel
// is off. If the OCO cannot be placed, the position is closed at once: a live
// position is never left without a stop.
//   stop-limit price = stop - 1 ATR: in 100 historic 4-ATR stop hits the price
//   closed above that level in >=87% of cases by the end of the hour; the bot
//   also market-closes if price falls past it while the position is still open.
const LIVE_STOP_LIMIT_ATR = 1;
addCol('agent_positions', 'wallet', "TEXT DEFAULT 'spot'");
addCol('agent_positions', 'exch_pos_id', 'INTEGER DEFAULT NULL');
addCol('agent_positions', 'oco_ids', "TEXT DEFAULT ''");
addCol('agent_positions', 'sl_limit', 'REAL DEFAULT 0');
addCol('agent_positions', 'atr', 'REAL DEFAULT 0');
addCol('agent_positions', 'leverage', 'REAL DEFAULT 1');
addCol('agent_positions', 'exch_json', "TEXT DEFAULT ''");      // Nobitex's own record of a closed live trade (entry, exit, PNL, fills, fees)
addCol('agent_positions', 'wallet_before', 'REAL DEFAULT 0');    // margin wallet right before the live buy
addCol('agent_positions', 'wallet_after', 'REAL DEFAULT 0');     // margin wallet when the close was seen on Nobitex
db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES ('live_pos_usdt','0.5')").run();
db.prepare("INSERT OR IGNORE INTO settings (key,value) VALUES ('live_max_positions','1')").run();
function liveTargetUsdt() { return Math.max(0.5, Number(db.prepare("SELECT value FROM settings WHERE key='live_pos_usdt'").get()?.value) || 0.5); } // minimum trade size
// Nobitex margin market rules (public, cached 6h): max leverage, buy allowed, daily fee
let marginMkts = { t: 0, m: {} };
// Nobitex's app advertises 10x for these markets, while /margin/markets/list
// currently reports 5x. Keep the API limit for live orders; allow the app's
// advertised ceiling in research simulations with an explicit source label.
const APP_TEN_X_USDT = new Set(['BTCUSDT', 'ETHUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'SOLUSDT', '1K_SHIBUSDT', 'CHZUSDT', 'ZECUSDT', 'XAUTUSDT']);
function advertisedMaxLeverage(market, apiMax) { return Math.max(apiMax, APP_TEN_X_USDT.has(market) ? 10 : apiMax); }
async function marginMarket(sym) {
  if (!marginMkts.t || Date.now() - marginMkts.t > 6 * 3600e3) {
    try {
      const j = await (await fetch(NOBITEX_BASE + '/margin/markets/list', { signal: AbortSignal.timeout(15000) })).json();
      if (j?.markets) {
        marginMkts = { t: Date.now(), m: Object.fromEntries(Object.entries(j.markets).map(([k, v]) => [k.toUpperCase(), v])) };
        for (const key of Object.keys(marginMkts.m)) if (/USDT$/.test(key) && !agent.MARKETS.includes(key)) agent.MARKETS.push(key);
      }
    } catch {}
  }
  return marginMkts.m[sym] || null;
}
// What Nobitex still lets this user borrow at each leverage (buy side = max order value in USDT)
async function delegationLimits(acc, sym) {
  try {
    const j = await authedGet(acc, `/margin/v2/delegation-limit?market=${sym}`);
    const conv = (arr) => (arr || []).map(x => ({ lev: num(x.leverage), limit: num(x.limit) })).filter(x => x.lev > 0);
    return Object.assign(conv(j?.limits?.buy), { sell: conv(j?.limits?.sell) }); // buy limit in USDT, sell limit in coin
  } catch { return null; }
}
function liveMaxPositions() { return Math.max(1, Math.floor(Number(db.prepare("SELECT value FROM settings WHERE key='live_max_positions'").get()?.value) || 1)); }
const num = (v) => Number(v) || 0;
function stepUp(x, step) { const st = Number(step); if (!(st > 0)) return x; const dec = (String(step).split('.')[1] || '').length; return +(Math.ceil(x / st - 1e-9) * st).toFixed(dec); }

async function marginWallet(acc) {
  const j = await authedGet(acc, '/users/wallets/list?type=margin');
  const list = Array.isArray(j?.wallets) ? j.wallets : [];
  const u = list.find(w => String(w.currency).toLowerCase() === 'usdt') || {};
  return { balance: num(u.balance), active: num(u.activeBalance ?? u.balance), blocked: num(u.blockedBalance) };
}
async function nbPost(acc, path, body) {
  try { return { ok: true, j: await authedPost(acc, path, body) }; }
  catch (e) { return { ok: false, error: String(e.message || e).slice(0, 160) }; }
}
async function positionStatus(acc, id) {
  try { return (await authedGet(acc, `/positions/${id}/status`))?.position || null; } catch { return null; }
}
// The exchange's own fills for a live trade (READ-ONLY): every partial execution of the open
// order and of the OCO legs, with its trade id, time and fee. This is what the owner can
// match in the Nobitex app — the panel book alone is not proof.
async function liveFills(acc, coin, orderIds = []) {
  try {
    const ids = new Set((orderIds || []).map(String).filter(Boolean));
    if (!ids.size) return []; // no order ids = cannot tell which fills are ours
    const j = await authedGet(acc, `/market/trades/list?srcCurrency=${encodeURIComponent(String(coin).toLowerCase())}&dstCurrency=usdt`);
    return (j?.trades || [])
      .filter(t => ids.has(String(t.orderId)) || ids.has(String(t.id)))
      .map(t => {
        const px = num(t.price), raw = num(t.fee), total = num(t.total) || num(t.amount) * px;
        // Nobitex reports a fill's fee in the currency it was actually charged in: a BUY is
        // charged in the coin received (raw × price → USDT), a SELL is charged in USDT already.
        // Multiplying both by price inflated ETH sells ~2000× (153 USDT of fee on a 75 USDT
        // trade). If the chosen reading implies a >1% fee, use the other one.
        const sell = String(t.type || '').toLowerCase() === 'sell';
        let feeUsdt = sell ? raw : raw * px;
        if (total > 0 && feeUsdt / total > 0.01) feeUsdt = sell ? raw * px : raw;
        return { id: t.id, orderId: t.orderId, at: t.timestamp, side: t.type, px, amount: num(t.amount), total, fee: raw, feeUsdt: +feeUsdt.toFixed(6) };
      });
  } catch { return []; }
}
function safeJson(s) { try { return JSON.parse(s || '{}'); } catch { return {}; } }
function orderIdsOf(pos) {
  const ids = String(pos?.oco_ids || '').split(',').map(s => s.trim()).filter(Boolean);
  const oid = safeJson(pos?.order_info)?.order?.id;
  if (oid) ids.push(String(oid));
  return ids;
}
// The margin order returns an order, not the position: find the new position.
async function findNewPosition(acc, coin, sinceMs, side = 'buy') {
  for (let k = 0; k < 6; k++) {
    try {
      const j = await authedGet(acc, '/positions/list?status=active');
      const p = (j?.positions || [])
        .filter(x => String(x.srcCurrency).toLowerCase() === coin.toLowerCase() && x.side === side && new Date(x.createdAt).getTime() >= sinceMs - 120e3)
        .sort((a, b) => b.id - a.id)[0];
      if (p && num(p.liability) > 0) return p;
    } catch {}
    await new Promise(r => setTimeout(r, 1500));
  }
  return null;
}
async function placeProtection(acc, posId, liability, tp, stop, stopLimit) {
  const r = await nbPost(acc, `/positions/${posId}/close`, {
    mode: 'oco', execution: 'limit', amount: String(liability),
    price: String(tp), stopPrice: String(stop), stopLimitPrice: String(stopLimit),
    clientOrderId: 'oco-' + posId + '-' + Date.now().toString(36),
  });
  if (!r.ok) return r;
  const ids = (r.j?.orders || []).map(o => o.id).filter(Boolean);
  return ids.length ? { ok: true, ids } : { ok: false, error: r.j?.message || 'Nobitex returned no OCO orders' };
}
async function cancelOrders(acc, ids) {
  let ok = true;
  for (const id of ids) {
    const r = await nbPost(acc, '/market/orders/update-status', { order: Number(id), status: 'canceled' }); // one leg cancels its OCO pair
    if (!r.ok) ok = false;
  }
  return ok;
}
async function marketClosePosition(acc, posId, liability) {
  return nbPost(acc, `/positions/${posId}/close`, { execution: 'market', amount: String(liability), clientOrderId: 'mc-' + posId + '-' + Date.now().toString(36) });
}

async function openLiveMargin(acc, A0, price, coin, market) {
  if (tookBar(acc.id, 'live', market, A0.barT)) return { done: 'live waits (this signal bar already traded)' };
  const selectedStrategy = A0.variant || A0.strategy;
  const gridSpec = gridSpecFor(A0);
  const pick = chooseExit(A0, market);
  A0 = pick.A;
  const fresh = await livePrice(coin);
  if (!(fresh > 0)) return { done: 'live waits (no live price from Nobitex right now)' };
  price = fresh;
  const fs0 = freshSetup(A0, price);
  if (fs0.skip) return { done: `live skips (${fs0.skip})` };
  const A = fs0.A;
  const bv = await brainPredict(A, market);
  if (bv.veto) return { done: `brain veto (${Math.round(bv.p * 100)}% win chance) — no real money spent` };
  let W;
  try { W = await marginWallet(acc); } catch { return { done: 'live waits (margin wallet not readable)' }; }
  const R = await marketRules();
  const sym = coin.toUpperCase() + 'USDT';
  const atr = A.atr || (A.risk / agent.prof(A.strategy).slAtr);
  const MM = await marginMarket(sym);
  if (!MM) return { done: `live skips (${sym} is not on Nobitex margin, or the margin list is unreachable)` };
  const cfgL = ensureAgentConfig(acc.id);
  const isShort = A.bias === 'Short';
  if (isShort && !liveShortsOn(cfgL)) return { done: 'live skips (short positions are OFF on the Live page)' };
  if (!isShort && MM.buyEnabled === false) return { done: `live skips (Nobitex margin buy closed on ${sym})` };
  if (isShort && MM.sellEnabled === false) return { done: `live skips (Nobitex margin SELL closed on ${sym})` };
  const levCap = gridSpec ? 1 : Math.min(agent.setupLev(A, strategyLeverage(cfgL, A0.variant || (agent.isShort(A0.strategy) ? 'rally_short' : A0.strategy))), num(MM?.maxLeverage) || 5, coinLeverageCap(cfgL, sym)); // Grid mirrors Paper at 1x; Panic Dip max 2x
  const allocated = gridSpec ? Math.min(W.active, W.balance * gridSpec.capitalFraction) : W.active;
  const wallet = allocated * 0.98;                         // keep a little for the open fee
  if (!(wallet > 0)) return { done: 'live waits (margin wallet is empty)' };
  const stopDist = (Math.abs(A.entry - A.sl) + LIVE_STOP_LIMIT_ATR * atr) / A.entry; // worst fill: the stop-limit price
  // the whole free wallet x leverage (compounding); big enough that the STOP leg still
  // passes Nobitex's minimum order
  let notional = Math.min(allocated / (1 + 2 * AGENT_FEE) * 0.995 * levCap, wallet * levCap);
  const minNotional = Math.max(gridSpec ? 0 : liveTargetUsdt(), (R.minUsdt / (1 - stopDist)) * 1.02);
  if (notional < minNotional) return { done: `live waits (margin wallet ${W.active.toFixed(2)} USDT too small for a ${minNotional.toFixed(2)} USDT trade)` };
  // 4) Nobitex's own borrowing limit for this user, per leverage
  const lims = await delegationLimits(acc, sym);
  let lev = Math.min(levCap, Math.max(1, Math.ceil(notional / wallet * 2) / 2));
  if (!isShort && lims && lims.length) { // buy limit in USDT
    const at = (L) => lims.filter(x => x.lev <= L + 1e-9).sort((a, b) => b.lev - a.lev)[0];
    const row = at(lev);
    if (row && row.limit > 0 && notional > row.limit) notional = row.limit * 0.98;
  }
  if (isShort && lims && lims.sell && lims.sell.length) { // sell limit in COIN units
    const row = lims.sell.filter(x => x.lev <= lev + 1e-9).sort((a, b) => b.lev - a.lev)[0];
    if (row && row.limit > 0 && notional / price > row.limit) notional = row.limit * price * 0.98;
  }
  if (notional < minNotional) return { done: `live waits (margin wallet ${W.active.toFixed(2)} USDT too small for a ${minNotional.toFixed(2)} USDT trade)` };
  const aStep = R.amount[sym] || '0.00000001';
  let amount = toStep(notional / price, aStep, 'down');
  if (amount * price < minNotional) amount = stepUp(minNotional / price, aStep);
  notional = amount * price;
  // leverage = the smallest Nobitex step (1, 1.5, 2 ...) whose margin + open fee fits the wallet
  lev = 1;
  while (lev < levCap && notional / lev * (1 + 2 * AGENT_FEE) > W.active) lev += 0.5;
  if (notional / lev * (1 + 2 * AGENT_FEE) > W.active) return { done: `live waits (not enough margin for ${notional.toFixed(2)} USDT at ${lev}x)` };
  const LQ = await liquidityCheck(coin, notional);
  if (!LQ.ok) return { done: `live skips — market check failed: ${LQ.why}` };
  const since = Date.now();
  const res = await nbPost(acc, '/margin/orders/add', {
    execution: 'market', srcCurrency: coin.toLowerCase(), dstCurrency: 'usdt', type: isShort ? 'sell' : 'buy',
    leverage: String(lev), amount: String(amount), clientOrderId: 'open-' + since.toString(36),
  });
  if (!res.ok) return { done: 'LIVE open FAILED', notify: `LIVE ${coin}: I tried to open a margin ${isShort ? 'SHORT (sell)' : 'BUY'} but Nobitex said no.\nProblem: ${res.error}.\nNo money spent.` };
  const P = await findNewPosition(acc, coin, since, isShort ? 'sell' : 'buy');
  if (!P) {
    // keep it on the books: the 1-minute guard finds it on Nobitex and puts the OCO on it
    const pendingRow = db.prepare(`INSERT INTO agent_positions (account_id,mode,wallet,market,side,size_btc,remaining_btc,entry_price,sl,tp1,tp2,risk_dist,
        order_info,feat_json,signal_bar,strategy,exch_pos_id,oco_ids,sl_limit,atr,leverage,signal_px,wallet_before)
      VALUES (?,'live','margin',?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,'',?,?,?,?,?)`)
      .run(acc.id, market, isShort ? 'sell' : 'buy', amount, amount, price, A.sl, A.tp2, A.tp2, A.risk, JSON.stringify(res.j).slice(0, 500),
        JSON.stringify(agent.extractFeatures(A, market)), A.barT || 0, A.strategy || 'dip', isShort ? A.sl + LIVE_STOP_LIMIT_ATR * atr : A.sl - LIVE_STOP_LIMIT_ATR * atr, atr, lev, A.close || 0, W.active);
    if (selectedStrategy === 'auto' || A0.variant) db.prepare('UPDATE agent_positions SET variant=? WHERE id=?').run(selectedStrategy, pendingRow.lastInsertRowid);
    return { done: `LIVE opened ${coin} x${lev} ≈ ${notional.toFixed(2)} USDT @ ${r6(price)} — waiting for Nobitex to list the position`, cost: notional / lev,
      notify: `LIVE ${coin}: margin ${isShort ? 'SHORT' : 'BUY'} sent (≈ ${notional.toFixed(2)} USDT x${lev} @ ${r6(price)}). Nobitex has not listed the position yet — I will attach the stop/target within a minute.` };
  }
  // levels from the REAL fill (same as the backtest: next-bar entry, levels from it)
  const entry = num(P.entryPrice) || price;
  const pStep = R.price[sym];
  const PF = agent.prof(A.strategy);
  const dir = isShort ? -1 : 1; // short: target BELOW, stop ABOVE (closed by an OCO buy-back)
  const lv = gridSpec
    ? { tp: entry * (1 + gridSpec.takeProfitPct), sl: entry * (1 + gridSpec.catastrophicStop) }
    : { tp: entry + dir * PF.tpAtr * atr, sl: entry - dir * PF.slAtr * atr };
  const tp = pStep ? toStep(lv.tp, pStep) : lv.tp;
  const sl = pStep ? toStep(lv.sl, pStep) : lv.sl;
  const slLimit = pStep ? toStep(lv.sl - dir * LIVE_STOP_LIMIT_ATR * atr, pStep) : lv.sl - dir * LIVE_STOP_LIMIT_ATR * atr;
  const liq = num(P.liquidationPrice);
  // liquidation must sit BEYOND the stop-limit (below it for a long, above it for a short)
  const prot = liq > 0 && (isShort ? liq <= slLimit : liq >= slLimit)
    ? { ok: false, error: `liquidation price ${liq} is ${isShort ? 'below' : 'above'} the stop ${slLimit}` }
    : await placeProtection(acc, P.id, P.liability, tp, sl, slLimit);
  const feat = JSON.stringify(agent.extractFeatures(A, market));
  const mlSaid = bv.p == null ? null : (bv.p >= 0.5 ? 1 : 0);
  const row = db.prepare(`INSERT INTO agent_positions (account_id,mode,wallet,market,side,size_btc,remaining_btc,entry_price,sl,tp1,tp2,risk_dist,
      order_info,feat_json,ml_pwin,ml_said,signal_bar,strategy,exch_pos_id,oco_ids,sl_limit,atr,leverage,signal_px,wallet_before)
    VALUES (?,'live','margin',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(acc.id, market, isShort ? 'sell' : 'buy', num(P.liability), num(P.liability), entry, sl, tp, tp, Math.abs(entry - sl),
      JSON.stringify(res.j).slice(0, 500), feat, bv.p, mlSaid, A.barT || 0, A.strategy || 'dip', P.id, prot.ok ? prot.ids.join(',') : '', slLimit, atr, lev, A.close || 0, W.active);
  if (selectedStrategy === 'auto' || A0.variant) db.prepare('UPDATE agent_positions SET variant=? WHERE id=?').run(selectedStrategy, row.lastInsertRowid);
  if (!prot.ok) {
    // never keep a live position without its stop: close it right away
    const c = await marketClosePosition(acc, P.id, P.liability);
    db.prepare("UPDATE agent_positions SET close_reason='no-protection', close_fail=close_fail+? WHERE id=?").run(c.ok ? 0 : 1, row.lastInsertRowid);
    return {
      done: 'LIVE protection FAILED → closed', cost: 0,
      notify: c.ok
        ? `LIVE ${coin}: position opened but Nobitex refused the stop/target (${prot.error}).\nI closed it at market right away to keep you safe.`
        : `LIVE ${coin}: DANGER — Nobitex refused the stop/target (${prot.error}) AND the safety close failed (${c.error}).\nClose margin position #${P.id} on Nobitex BY HAND NOW.`,
    };
  }
  return {
    done: `LIVE margin ${isShort ? 'SHORT' : 'BUY'} ${coin} x${lev} #${P.id} · ${notional.toFixed(2)} USDT @ ${r6(entry)} · target ${r6(tp)} / stop ${r6(sl)} · ${gridSpec ? 'Grid level' : A.setup === 'panic' ? 'Panic Dip' : isShort ? 'Rally Short' : 'Trend Dip'}`, cost: notional / lev,
    notify: `LIVE ${coin}: ${isShort ? 'SHORTED (sold)' : 'BOUGHT'} on margin x${lev} ≈ ${notional.toFixed(2)} USDT at ${r6(entry)} (${gridSpec ? '2% Grid level' : 'whole margin wallet'}).\nNobitex margin position #${P.id}.\nOn Nobitex now (OCO): target ${r6(tp)} · stop ${r6(sl)} (${isShort ? 'buys back up to' : 'sells down to'} ${r6(slLimit)})${liq ? ` · liquidation ${r6(liq)}` : ''}.`,
  };
}

// Sync one live margin position with Nobitex; back-up actions if needed.
async function manageLiveMargin(acc, pos, price, coin, context = null) {
  if (!pos.exch_pos_id) {
    // adopt the position the open order created (newest untracked open BUY on this coin)
    const since = new Date(String(pos.opened_at).replace(' ', 'T') + 'Z').getTime();
    const P0 = await findNewPosition(acc, coin, since, pos.side === 'sell' ? 'sell' : 'buy');
    const taken = P0 && db.prepare('SELECT 1 FROM agent_positions WHERE exch_pos_id=?').get(P0.id);
    if (!P0 || taken) {
      if (hrsSince(pos.opened_at) > 0.25) {
        db.prepare("UPDATE agent_positions SET status='closed', closed_at=datetime('now'), close_reason='not-filled' WHERE id=?").run(pos.id);
        return { done: 'live: open order never became a position (not filled)', notify: `LIVE ${coin}: the margin ${pos.side === 'sell' ? 'SHORT' : 'BUY'} never showed up as a position on Nobitex after 15 min. Please check Nobitex once.` };
      }
      return { done: 'live: waiting for Nobitex to list the position' };
    }
    const entry = num(P0.entryPrice) || pos.entry_price, atr = pos.atr;
    const R = await marketRules(), st = R.price[coin.toUpperCase() + 'USDT'];
    const q = (x) => (st ? toStep(x, st) : x);
    const PF = agent.prof(pos.strategy), gridSpec = gridSpecFor(pos);
    const dir = pos.side === 'sell' ? -1 : 1;
    const tp = q(gridSpec ? entry * (1 + gridSpec.takeProfitPct) : entry + dir * PF.tpAtr * atr);
    const sl = q(gridSpec ? entry * (1 + gridSpec.catastrophicStop) : entry - dir * PF.slAtr * atr);
    const slL = q(gridSpec ? sl - LIVE_STOP_LIMIT_ATR * atr : entry - dir * (PF.slAtr + LIVE_STOP_LIMIT_ATR) * atr);
    db.prepare('UPDATE agent_positions SET exch_pos_id=?, entry_price=?, size_btc=?, remaining_btc=?, sl=?, tp1=?, tp2=?, sl_limit=?, risk_dist=? WHERE id=?')
      .run(P0.id, entry, num(P0.liability), num(P0.liability), sl, tp, tp, slL, Math.abs(entry - sl), pos.id);
    pos = db.prepare('SELECT * FROM agent_positions WHERE id=?').get(pos.id);
  }
  const P = await positionStatus(acc, pos.exch_pos_id);
  if (!P) return { done: 'live: Nobitex busy (status later)' };
  if (P.status && P.status !== 'Open') {
    const exit = num(P.exitPrice) || price;
    const pnl = num(P.PNL);
    const why = pos.close_reason && /time-stop|backup|no-protection|manual-close/.test(pos.close_reason) ? pos.close_reason
      : P.status === 'Liquidated' ? 'liquidated' : P.status === 'Expired' ? 'expired'
      : pos.side === 'sell'
        ? (exit <= pos.tp2 * 1.002 ? 'take-profit' : exit >= pos.sl * 0.998 ? 'stop-loss' : 'closed')
        : (exit >= pos.tp2 * 0.998 ? 'take-profit' : exit <= pos.sl * 1.002 ? 'stop-loss' : 'closed');
    // Ask Nobitex for its own record of this trade: the real closedAt, every fill and its fee,
    // and the margin wallet after. Stored on the row so the proof survives even if the panel
    // book is reset or Nobitex pages change.
    const coinL = coinOf(pos.market || 'BTCUSDT').toLowerCase();
    const fills = await liveFills(acc, coinL, orderIdsOf(pos));
    const fees = +fills.reduce((s2, f) => s2 + f.feeUsdt, 0).toFixed(6);
    let after = 0;
    try { after = (await marginWallet(acc)).active; } catch {}
    const receipt = {
      posId: P.id, status: P.status, entry: num(P.entryPrice), exit, pnl, pnlPct: num(P.PNLPercent),
      collateral: num(P.collateral), leverage: num(P.leverage), marginType: P.marginType || '',
      openedAt: P.openedAt || '', closedAt: P.closedAt || '', fees, walletAfter: after, fills,
    };
    const closedUtc = /^\d{4}-\d{2}-\d{2}T/.test(String(P.closedAt)) ? String(P.closedAt).slice(0, 19).replace('T', ' ') : null;
    db.prepare(`UPDATE agent_positions SET status='closed', closed_at=COALESCE(?, datetime('now')), close_reason=?, pnl_usdt=?,
        remaining_btc=0, exch_json=?, wallet_after=? WHERE id=?`)
      .run(closedUtc, why, pnl, JSON.stringify({ ...receipt, fills: fills.slice(-40) }), after, pos.id);
    db.prepare('UPDATE agent_config SET live_day_pnl=live_day_pnl+? WHERE account_id=?').run(pnl, acc.id);
    const word = why === 'take-profit' ? 'WIN' : why === 'stop-loss' ? 'STOP-LOSS' : why.toUpperCase();
    const pctTxt = receipt.pnlPct ? ` (${receipt.pnlPct > 0 ? '+' : ''}${receipt.pnlPct}%)` : '';
    const feeTxt = fees > 0 ? ` · fees ${fees.toFixed(3)}` : '';
    const wTxt = pos.wallet_before > 0 && after > 0 ? ` · wallet ${Number(pos.wallet_before).toFixed(2)} → ${after.toFixed(2)} USDT` : '';
    return {
      done: `LIVE ${why} #${P.id} · in ${r6(receipt.entry)} → out ${r6(exit)} · ${sgn(pnl)} USDT${pctTxt}${feeTxt}${wTxt}`,
      closed: true,
      notify: `LIVE ${coinOf(pos.market || 'BTCUSDT')}: ${word} — Nobitex margin position #${P.id}\nin ${r6(receipt.entry)} → out ${r6(exit)}. Result ${sgn(pnl)} USDT${pctTxt}, fees included${feeTxt}.${wTxt}\nCheck it: panel → Live Agent → Real history → 🔍 on that trade.`,
    };
  }
  if (gridSpecFor(pos) && context?.regimeUp === false) {
    const ids = String(pos.oco_ids || '').split(',').map(x => x.trim()).filter(Boolean);
    const canceled = !ids.length || await cancelOrders(acc, ids.slice(0, 1));
    if (canceled) db.prepare("UPDATE agent_positions SET oco_ids='' WHERE id=?").run(pos.id);
    const c = await marketClosePosition(acc, pos.exch_pos_id, P.liability);
    if (!c.ok) return { done: 'LIVE grid regime-exit FAILED', notify: `LIVE ${coin}: Grid fell below EMA200 but position #${pos.exch_pos_id} could not close (${c.error}). Check Nobitex now.` };
    db.prepare("UPDATE agent_positions SET close_reason='regime-exit' WHERE id=?").run(pos.id);
    return { done: 'LIVE grid regime-exit: market close sent' };
  }
  const liability = P.liability;
  // Only OCO close-order IDs prove the position is protected. The opening order
  // ID in order_info is useful for receipts, but is not a stop or target.
  const ids = String(pos.oco_ids || '').split(',').map(x => x.trim()).filter(Boolean);
  // protection missing (e.g. placement failed earlier): put it back now
  if (!ids.length) {
    const prot = await placeProtection(acc, pos.exch_pos_id, liability, pos.tp2, pos.sl, pos.sl_limit);
    if (prot.ok) { db.prepare('UPDATE agent_positions SET oco_ids=? WHERE id=?').run(prot.ids.join(','), pos.id); return { done: 'live: stop/target re-placed on Nobitex' }; }
    return { done: 'live: stop/target missing', notify: (pos.close_fail || 0) % 10 === 0 ? `LIVE ${coin}: stop/target not on Nobitex (${prot.error}). I keep trying every minute — check position #${pos.exch_pos_id}.` : undefined };
  }
  const pastStop = pos.side === 'sell' ? price >= pos.sl_limit : price <= pos.sl_limit;
  const backup = price > 0 && pastStop ? 'backup-stop' : !gridSpecFor(pos) && hrsSince(pos.opened_at) >= agent.prof(pos.strategy).maxBars ? 'time-stop' : null;
  if (backup) {
    const canceled = await cancelOrders(acc, ids.slice(0, 1));
    if (canceled) db.prepare("UPDATE agent_positions SET oco_ids='' WHERE id=?").run(pos.id);
    const c = await marketClosePosition(acc, pos.exch_pos_id, liability);
    if (!c.ok) {
      db.prepare('UPDATE agent_positions SET close_fail=close_fail+1 WHERE id=?').run(pos.id); // re-protect next minute when OCO was canceled
      return { done: `LIVE ${backup} close FAILED`, notify: (pos.close_fail || 0) % 10 === 0 ? `LIVE ${coin}: ${backup} market close failed (${c.error}). Check position #${pos.exch_pos_id} on Nobitex.` : undefined };
    }
    db.prepare('UPDATE agent_positions SET close_reason=? WHERE id=?').run(backup, pos.id);
    return { done: `LIVE ${backup}: market close sent` };
  }
  return { done: `live holds #${pos.exch_pos_id} (pnl ${num(P.unrealizedPNL).toFixed(3)} USDT, OCO on Nobitex)` };
}

// Short guard: after 10+ live shorts, if their combined result is negative, the Short switch turns
// itself OFF and the owner is told — shorts must not eat the long strategy's profit.
const SHORT_GUARD_MIN = 10;
function shortStats(accId, mode = 'live') {
  const rows = db.prepare(`SELECT pnl_usdt FROM agent_positions WHERE account_id=? AND mode=? AND side='sell' AND status='closed'
    AND close_reason NOT IN ('reset','not-filled','no-protection')`).all(accId, mode);
  return { n: rows.length, pnl: rows.reduce((s, r) => s + Number(r.pnl_usdt || 0), 0), wins: rows.filter(r => r.pnl_usdt > 0).length };
}
async function shortGuard(acc) {
  const st = shortStats(acc.id);
  if (st.n < SHORT_GUARD_MIN || st.pnl >= 0) return null;
  db.prepare('UPDATE agent_config SET live_shorts=0 WHERE account_id=?').run(acc.id);
  await notifyAccount(acc.id, `SHORT GUARD: your last ${st.n} live shorts lost ${st.pnl.toFixed(3)} USDT in total, so short positions are now OFF (longs keep trading). Turn them on again on the Live page if you want.`);
  return st;
}
async function cycleAccount(acc, map, mapL = map, mapS = null) {
  const cfg = ensureAgentConfig(acc.id);
  if (liveShortsOn(cfg) && await shortGuard(acc)) cfg.live_shorts = 0; // shorts that lose money switch themselves off first
  const markets = [...new Set([...Object.keys(map), ...Object.keys(mapL), ...Object.keys(mapS || {})])];
  const today = todayKey();
  // fresh reads every time: cfg snapshot goes stale as the cycle spends
  const freshUsdt = () => db.prepare('SELECT paper_usdt FROM agent_config WHERE account_id=?').get(acc.id)?.paper_usdt ?? cfg.paper_usdt;
  const paperEq = () => freshUsdt() + allHolds(acc.id, 'paper').reduce((s, h) => s + h.qty * coinPriceFromMap(map, h.coin), 0);
  let liveFree = null, liveBal = null, spentLive = 0;
  const liveOn = !!(cfg.live_enabled && hasAnyAuth(acc));
  let kill = { paused: false };
  if (liveOn) { // margin wallet ONLY
    try { const W = await marginWallet(acc); liveFree = W.active; liveBal = W.balance; kill = await ops.killSwitch(acc, cfg, W); }
    catch { liveFree = 0; }
  }
  // Day start = total margin equity (balance, collateral included), not free cash: with a
  // position open at midnight "active" is only the leftovers, so a normal loss would look
  // like a −3% day and silently block every new trade until the next day.
  const liveEq = () => (liveBal ?? liveFree ?? 0) - spentLive + allHolds(acc.id, 'live').reduce((s, h) => s + h.qty * coinPriceFromMap(map, h.coin), 0);
  if (cfg.day_key !== today) {
    const paperTotal = paperEq();
    const liveTotal = liveOn ? liveEq() : 0;
    db.prepare('UPDATE agent_config SET day_key=?, paper_day_pnl=0, live_day_pnl=0, day_start_paper=?, day_start_live=? WHERE account_id=?')
      .run(today, paperTotal, liveTotal, acc.id);
    Object.assign(cfg, { day_key: today, paper_day_pnl: 0, live_day_pnl: 0, day_start_paper: paperTotal, day_start_live: liveTotal });
  }
  if (!markets.length) {
    db.prepare("UPDATE agent_config SET last_signal='hold', last_conf=0, last_note=?, last_run=datetime('now') WHERE account_id=?").run('no market candles', acc.id);
    return;
  }
  const notes = [];
  let firstAction = 'hold', anyAplus = false;
  for (const m of markets) {
    const coin = coinOf(m);
    const AL = mapL[m];                          // live strategy's verdict for this coin
    const A = map[m] || { grade: 'Skip', close: AL?.close }; // paper strategy's verdict
    const price = (await livePrice(coin)) || A.close || AL?.close; // stale bar close only if the ticker is down
    const action = A.grade === 'A+' && A.bias === 'Long' ? 'buy' : 'hold';   // long only
    const actionL = AL && AL.grade === 'A+' && AL.bias === 'Long' ? 'buy' : 'hold';
    const feeEatenL = !!AL && AL.grade === 'A+' && (AL.entry > 0 ? Math.abs(AL.tp2 - AL.entry) / AL.entry - FEE_ROUNDTRIP : -1) <= 0.00005;
    if (action !== 'hold') { anyAplus = true; if (firstAction === 'hold') firstAction = action; }
    const tag = `[${coin}]`;
    // Even a perfect TP2 must beat round-trip taker fees, or the "win" loses.
    const tpNet = A.entry > 0 ? Math.abs(A.tp2 - A.entry) / A.entry - FEE_ROUNDTRIP : -1;
    const feeEaten = A.grade === 'A+' && tpNet <= 0.00005;

  // ----- PAPER (virtual money, test) -----
  for (const pos of getOpenListMarket(acc.id, 'paper', m)) {
    const r = managePaper(acc, pos, price, coin);
    notes.push(`${tag} ${r.done}`);
    if (r.notify) await notifyAccount(acc.id, r.notify);
  }
  if (action === 'buy') { // paper = live rules
    const nPaperOpen = getOpenList(acc.id, 'paper').filter(p => p.side !== 'sell').length; // longs across ALL coins
    const slot = nPaperOpen ? `already in a long (whole wallet, 1 at a time)` : null;
    const blocked = slot || entryBlock(tradesToday(acc.id, 'paper', m), cfg.paper_day_pnl, cfg.day_start_paper);
    if (blocked) notes.push(`${tag} paper waits (${blocked})`);
    else if (feeEaten) notes.push(`${tag} paper rests (fees eat it)`);
    else {
      const budget = paperEq(); // whole wallet (x leverage inside openPaper)
      const r = await openPaper(acc, cfg, A, action, price, coin, m, paperEq(), budget);
      notes.push(`${tag} ${r.done}`);
      if (r.notify) await notifyAccount(acc.id, r.notify);
    }
  }

  // ----- LIVE (REAL money, only when toggle is ON) -----
  if (liveOn) {
    for (const pos of getOpenListMarket(acc.id, 'live', m)) {
      const r = await manageLiveMargin(acc, pos, price, coin, AL);
      notes.push(`${tag} ${r.done}`);
      if (r.notify) await notifyAccount(acc.id, r.notify);
    }
    if (actionL === 'buy') {
      const nLive = getOpenList(acc.id, 'live').filter(p => p.side !== 'sell').length; // longs across ALL coins
      const gridSpec = gridSpecFor(AL), gridOpen = gridSpec ? getOpenListMarket(acc.id, 'live', m).filter(p => gridSpecFor(p)) : [];
      const gridSpacingBlocked = gridSpec && gridOpen.length && price > Math.min(...gridOpen.map(p => p.entry_price)) - gridSpec.spacingAtr * AL.atr;
      const blocked = kill.paused ? `⏸ ${kill.why || 'paused'} — /resume on Telegram or the Live page`
        : gridSpec && gridOpen.length >= gridSpec.maxLevels ? `Grid has ${gridOpen.length}/${gridSpec.maxLevels} levels`
        : gridSpacingBlocked ? `Grid waits for another ${gridSpec.spacingAtr} ATR drop`
        : !gridSpec && nLive >= liveMaxPositions() ? `${nLive} live position open (max ${liveMaxPositions()})`
        : entryBlock(gridSpec ? 0 : tradesToday(acc.id, 'live', m), cfg.live_day_pnl, cfg.day_start_live);
      if (blocked) notes.push(`${tag} live waits (${blocked})`);
      else if (feeEatenL) notes.push(`${tag} live rests (fees eat it)`);
      else {
        const r = await openLiveMargin(acc, AL, price, coin, m);
        if (r.cost) spentLive += r.cost;
        notes.push(`${tag} ${r.done}`);
        if (r.notify) await notifyAccount(acc.id, r.notify);
      }
    }
  }

  // ----- SHORTS (Rally Short) — only when this account's Short switch is ON; paper follows it -----
  const AS = mapS && mapS[m];
  if (liveShortsOn(cfg) && AS && AS.grade === 'A+' && AS.bias === 'Short') {
    anyAplus = true; if (firstAction === 'hold') firstAction = 'sell';
    const pShort = getOpenList(acc.id, 'paper').some(p => p.side === 'sell');
    const pBlock = pShort ? 'already in a short' : entryBlock(tradesToday(acc.id, 'paper', m), cfg.paper_day_pnl, cfg.day_start_paper);
    if (pBlock) notes.push(`${tag} paper short waits (${pBlock})`);
    else {
      const r = await openPaper(acc, cfg, AS, 'sell', price, coin, m, paperEq(), paperEq());
      notes.push(`${tag} ${r.done}`);
      if (r.notify) await notifyAccount(acc.id, r.notify);
    }
    if (liveOn) {
      const lShort = getOpenList(acc.id, 'live').some(p => p.side === 'sell');
      const blocked = kill.paused ? `⏸ ${kill.why || 'paused'} — /resume on Telegram or the Live page`
        : lShort ? 'already in a live short' : entryBlock(tradesToday(acc.id, 'live', m), cfg.live_day_pnl, cfg.day_start_live);
      if (blocked) notes.push(`${tag} live short waits (${blocked})`);
      else {
        const r = await openLiveMargin(acc, AS, price, coin, m);
        if (r.cost) spentLive += r.cost;
        notes.push(`${tag} ${r.done}`);
        if (r.notify) await notifyAccount(acc.id, r.notify);
      }
    }
  }
  } // end market loop

  if (!liveOn && cfg.live_enabled && !hasAnyAuth(acc)) {
    db.prepare('UPDATE agent_config SET live_enabled=0 WHERE account_id=?').run(acc.id);
    notes.push('live auto-OFF (no API)');
  }

  // nothing happened: say WHY each coin is waiting instead of a bare "all calm"
  for (const n of notes) logActivity(acc.id, n);
  const note = (notes.join(' | ') || `waiting — ${marketSummary(liveOn ? mapL : map)}`).slice(0, 900);
  db.prepare('UPDATE agent_config SET last_signal=?, last_conf=?, last_note=?, last_run=datetime(\'now\') WHERE account_id=?')
    .run(firstAction, anyAplus ? 1 : 0, note, acc.id);
}

// Nobitex reachability: one clear log line per scan, and a Telegram warning to the
// admin if the panel cannot see Nobitex for 15+ minutes (and when it is back).
let nbDown = { since: 0, warned: false, why: '' };
function noteNobitexHealth(failed, total) {
  if (failed.length) {
    const why = [...new Set(failed.map(f => f.why))].join(' / ');
    console.log(`[agent] Nobitex candles failed for ${failed.length}/${total} coins (${failed.map(f => coinOf(f.m)).join(', ')}): ${why}`);
  }
  const allDown = failed.length === total && total > 0;
  if (allDown) {
    if (!nbDown.since) nbDown = { since: Date.now(), warned: false, why: failed[0].why };
    if (!nbDown.warned && Date.now() - nbDown.since >= 15 * 60e3) {
      nbDown.warned = true;
      const admin = db.prepare("SELECT id FROM accounts WHERE role='admin' AND is_active=1 ORDER BY id LIMIT 1").get();
      if (admin) notifyAccount(admin.id, `⚠ Panel cannot reach Nobitex for ${Math.round((Date.now() - nbDown.since) / 60e3)} min (${nbDown.why}).\nNo new trades until it is back. Open live positions keep their stop/target on Nobitex.\nIf your VPN is ON, let nobitex.ir go DIRECT (not through the VPN).`).catch(() => {});
    }
  } else if (nbDown.since) {
    const mins = Math.round((Date.now() - nbDown.since) / 60e3);
    if (nbDown.warned) {
      const admin = db.prepare("SELECT id FROM accounts WHERE role='admin' AND is_active=1 ORDER BY id LIMIT 1").get();
      if (admin) notifyAccount(admin.id, `✅ Nobitex is reachable again (was down ~${mins} min). Agent scanning normally.`).catch(() => {});
    }
    console.log(`[agent] Nobitex reachable again after ~${mins} min`);
    nbDown = { since: 0, warned: false, why: '' };
  }
}
// One short reason per coin for the scan note ("why no trade?")
function waitReason(A) {
  if (!A) return 'no data';
  if (A.grade === 'A+') return 'A+ setup';
  const r = String(A.reason || '');
  if (/^RSI/.test(r) && A.rsi != null) return A.setup === 'panic'
    ? `no uptrend, waiting for a panic (RSI ${Number(A.rsi).toFixed(0)}, Panic Dip needs <${agent.DIP.rsiPanic})`
    : `uptrend, waiting for dip (RSI ${Number(A.rsi).toFixed(0)}, needs <${agent.DIP.rsiMax})`;
  return r.slice(0, 60) || 'no setup';
}
function marketSummary(map) {
  return Object.entries(map).map(([m, A]) => `${coinOf(m)}: ${waitReason(A)}`).join(' · ');
}
let agentRunning = false;
async function runAgentCycle(reason) {
  if (agentRunning) return { skipped: true };
  agentRunning = true;
  const strat = getStrategy();
  const liveCfgs = db.prepare('SELECT c.* FROM agent_config c JOIN accounts a ON a.id=c.account_id WHERE a.is_active=1').all();
  const strats = [...new Set([strat, ...liveCfgs.map(liveStrategy), ...liveCfgs.flatMap(enabledLiveStrategies)])];
  jobStart('cycle', `Agent scan · ${strats.map(x => agent.STRATEGIES[x]?.name || stagedStrategies().find(r => r.strategy_key === x)?.label || x).join(' + ')}`, [
    { key: 'candles', label: 'Get 1h candles' }, { key: 'analyze', label: 'Check strategy rules' },
    { key: 'accounts', label: 'Manage + open trades' }, { key: 'brain', label: 'Brain learns' },
  ]);
  try {
    const accounts = db.prepare('SELECT * FROM accounts WHERE is_active=1').all();
    const watchlist = getWatchlist();
    // every account scans every watchlist coin, every cycle. Only CLOSED 1h bars are
    // judged (forming bar trimmed inside analyze); the dip rules need ~3000 bars per coin.
    const candles = {};
    const failed = [];
    let k = 0;
    for (const m of watchlist) {
      jobStep('cycle', 'candles', 'active', `${coinOf(m)} · ${++k}/${watchlist.length}`, (k - 1) / watchlist.length);
      try { candles[m] = await agent.fetchLongCandles(m, 3000); }
      catch (e) { failed.push({ m, why: String(e.message || e).replace(m + ': ', '') }); }
    }
    noteNobitexHealth(failed, watchlist.length);
    if (!Object.keys(candles).length) throw new Error('Nobitex unreachable: ' + (failed[0]?.why || 'no candles') + ' — no trades this scan');
    const nC = Object.keys(candles).length;
    jobStep('cycle', 'candles', 'done', `${nC}/${watchlist.length} coins`);
    const btc = await btcContext();
    const maps = Object.fromEntries(strats.map(x => [x, {}]));
    let pyN = 0, nDone = 0;
    const jobsN = strats.length * nC;
    jobStep('cycle', 'analyze', 'active', `0/${jobsN}`, 0);
    for (const x of strats) {
      await mapLimit(Object.keys(candles), 4, async (m) => {
        const custom = stagedStrategies().find(r => r.strategy_key === x && variants.validSpec(r.spec));
        const r = custom?.spec?.kind === 'grid15' ? await (async () => {
          const closed = agent.closedOnly(await agent.fetch15mCandles(m, 500), 15 * 60e3);
          if (closed.length < custom.spec.emaPeriod + 20) return { via: 'rules', analysis: { grade: 'Skip', bias: 'No Trade', reason: 'Not enough 15m candles' } };
          const i = closed.length - 1, I = agent.dipIndicators(closed);
          return { via: 'rules', analysis: { ...variants.grid15Verdict(closed, i, m.replace('USDT', ''), custom.spec, I), variant: x } };
        })() : custom?.spec?.kind === 'mr15' ? await (async () => {
          const closed = agent.closedOnly(await agent.fetch15mCandles(m, 500), 15 * 60e3);
          if (closed.length < 210) return { via: 'rules', analysis: { grade: 'Skip', bias: 'No Trade', reason: 'Not enough 15m candles' } };
          const i = closed.length - 1;
          return { via: 'rules', analysis: { ...variants.verdict(closed, null, i, m.replace('USDT', ''), custom.spec, null), variant: x } };
        })() : custom ? (() => {
          const closed = agent.closedOnly(candles[m], 3600e3);
          if (closed.length < agent.DIP.minBars) return { via: 'rules', analysis: { grade: 'Skip', bias: 'No Trade', reason: 'Not enough candles' } };
          const I = agent.dipIndicators(closed), i = closed.length - 1;
          return { via: 'rules', analysis: { ...variants.verdict(closed, I, i, m.replace('USDT', ''), custom.spec, agent.btcDownAt(btc.c, btc.I, closed[i].t)), variant: x } };
        })() : await svc.analyze(m, candles[m], null, x);
        if (r.via === 'trade-man') pyN++;
        r.analysis.btcUp = agent.btcUpAt(btc.c, btc.I, r.analysis.barT);
        maps[x][m] = r.analysis;
        nDone++;
        jobStep('cycle', 'analyze', 'active', `${coinOf(m)} · ${nDone}/${jobsN}`, nDone / Math.max(1, jobsN));
      });
    }
    const map = maps[strat];
    if (!Object.keys(map).length) throw new Error('No market candles.');
    // Rally Short verdicts (JS) for accounts with the Short switch ON
    const shortMap = {};
    if (liveCfgs.some(liveShortsOn)) for (const m of Object.keys(candles)) {
      try { const AS = agent.analyzeShort(candles[m], coinOf(m), agent.btcDownAt(btc.c, btc.I, map[m]?.barT || Date.now())); AS.btcUp = agent.btcUpAt(btc.c, btc.I, AS.barT); shortMap[m] = AS; } catch {}
    }
    const shortsA = Object.entries(shortMap).filter(([, a]) => a.grade === 'A+').map(([m]) => `${coinOf(m)} (Rally Short)`);
    const aplus = Object.entries(map).filter(([, a]) => a.grade === 'A+').map(([m, a]) => `${coinOf(m)} (${a.setup === 'panic' ? 'Panic Dip' : 'Trend Dip'})`);
    jobStep('cycle', 'analyze', 'done', `${pyN}/${nDone} via Trade Man · ${aplus.length || shortsA.length ? 'A+: ' + [...aplus, ...shortsA].join(', ') : 'no A+ setup'}`);
    let ai = 0;
    for (const acc of accounts) {
      jobStep('cycle', 'accounts', 'active', `${acc.name} · ${++ai}/${accounts.length}`, (ai - 1) / Math.max(1, accounts.length));
      const cfgA = ensureAgentConfig(acc.id);
      const enabled = enabledLiveStrategies(cfgA);
      const mA = {};
      for (const m of Object.keys(candles)) {
        const openGrid = getOpenListMarket(acc.id, 'live', m).find(p => gridSpecFor(p));
        if (openGrid && maps[openGrid.variant]?.[m]) { mA[m] = maps[openGrid.variant][m]; continue; }
        const candidates = enabled.map(key => maps[key]?.[m]).filter(Boolean);
        if (candidates.length) mA[m] = candidates.find(a => a.grade === 'A+' && a.bias === 'Long') || candidates[0];
      }
      // The existing whole-wallet slot still applies. First enabled profile wins
      // when multiple exit profiles signal on the same candle.
      const paperMap = maps[liveStrategy(cfgA)] || map;
      try { await cycleAccount(acc, paperMap, mA, liveShortsOn(cfgA) ? shortMap : null); }
      catch (e) { console.log('[agent]', acc.panel_username, String(e.message || e).slice(0, 120)); }
    }
    jobStep('cycle', 'accounts', 'done', `${accounts.length} account(s)`);
    const summary = {};
    for (const [m, a] of Object.entries(map)) summary[m] = { bias: a.bias, grade: a.grade, price: Math.round(a.close || 0) };
    jobStep('cycle', 'brain', 'active', 'new lessons?');
    const trainedBefore = jobs.train?.startedAt || 0;
    await maybeRetrain();
    const retrained = (jobs.train?.startedAt || 0) > trainedBefore;
    jobStep('cycle', 'brain', retrained ? 'done' : 'skipped', retrained ? (jobs.train.note || 'retrained') : 'no new lessons');
    jobEnd('cycle', true, '', aplus.length ? `A+ on ${aplus.join(', ')}` : `no A+ setup this scan — ${marketSummary(map)}`);
    return { ok: true, reason, strategy: strat, accounts: accounts.length, watchlist, engine: pyN + '/' + Object.keys(map).length + ' by trade-man (' + strat + ')', markets: summary };
  } catch (e) {
    console.log('[agent] market fail:', String(e.message || e).slice(0, 120));
    jobEnd('cycle', false, e.message || e);
    return { ok: false, error: String(e.message || e).slice(0, 120) };
  } finally { agentRunning = false; }
}

// ----- agent API -----
function agentGuard(req, res) {
  const accountId = Number(req.query.accountId || req.body?.account_id || req.user.id);
  if (req.user.role !== 'admin' && accountId !== req.user.id) { res.status(403).json({ error: 'No.' }); return null; }
  const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(accountId);
  if (!acc) { res.status(404).json({ error: 'No account.' }); return null; }
  return acc;
}
app.get('/api/agent/signal', requireAuth, requireResearch, async (req, res) => {
  const market = validMarket(agent.normalizeMarket(req.query.market || 'BTCUSDT'));
  try {
    const r = await analyzeWith(market);
    const a = r.analysis;
    res.json({ ok: true, market, strategy: getStrategy(), via: r.via, bias: a.bias, grade: a.grade, reason: a.reason, entry: a.entry, sl: a.sl, tp1: a.tp1, tp2: a.tp2, pattern: a.pattern, atr: a.atr, rsi: a.rsi, close: a.close, checks: a.checks || [] });
  } catch (e) { res.status(502).json({ error: 'Market is busy. Try again.' }); }
});
app.get('/api/agent/status', requireAuth, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const cfg = ensureAgentConfig(acc.id);
  const wl = getWatchlist();
  const focus = validMarket(agent.normalizeMarket(req.query.market || cfg.market || 'BTCUSDT'));
  const market = wl.includes(focus) ? focus : (wl[0] || 'BTCUSDT');
  const coin = coinOf(market);
  let price = 0, analysis = { bias: cfg.last_signal || 'hold', grade: 'Skip', reason: cfg.last_note || '', checks: [] };
  try {
    const r = await analyzeWith(market);
    const a = r.analysis;
    price = a.close || 0; analysis = a;
  } catch {}
  let free = null, marginW = null;
  if (hasAnyAuth(acc)) { try { marginW = await marginWallet(acc); free = marginW.active; } catch {} }
  async function holdsValue(mode) {
    let total = 0;
    const out = [];
    for (const h of allHolds(acc.id, mode)) {
      let px = h.coin === coin ? price : 0;
      if (!px) { try { px = (await marketStat(h.coin.toLowerCase(), 'usdt')).px; } catch {} }
      out.push({ coin: h.coin, qty: h.qty, value: h.qty * px });
      total += h.qty * px;
    }
    return { out, total };
  }
  const ph = await holdsValue('paper');
  const lh = await holdsValue('live');
  const paperTotal = cfg.paper_usdt + ph.total;
  const liveTotal = free ?? 0; // margin wallet; open position value sits inside Nobitex's position
  async function withPx(rows) {
    const out = [];
    for (const o of rows) {
      let px = (o.market === market) ? price : 0;
      if (!px) { try { px = (await marketStat(coinOf(o.market).toLowerCase(), 'usdt')).px; } catch {} }
      out.push({ ...o, px });
    }
    return out;
  }
  const paperOpens = await withPx(getOpenList(acc.id, 'paper'));
  const liveOpens = await withPx(getOpenList(acc.id, 'live'));
  const _b = getBrain();
  let _pwin = null;
  try { if (_b.ready && analysis.grade === 'A+') _pwin = (await svc.predict(agent.extractFeatures(analysis, market), _b)).p; } catch {}
  const payload = {
    config: cfg,
    forceCloseReady: req.user.role === 'admin',
    market, coin,
    strategy: { ...strategyInfo(liveStrategy(cfg)), lev: liveLev(cfg) },
    liveStrategySettings: liveStrategySettings(cfg),
    liveStrategyLabels: Object.fromEntries(availableCustom(acc.id).map(r => [r.strategy_key, r.label])),
    strategies: Object.values(agent.STRATEGIES).map(x => ({ key: x.key, name: x.name })),
    watchlist: getWatchlist(),
    brain: { ready: _b.ready, n: _b.n || 0, acc: (_b.acc ?? null), skill: _b.skill || 0, vetoBelow: _b.vetoBelow ?? null, version: _b.version || 0, updatedAt: _b.updatedAt || '' },
    pwin: _pwin,
    price,
    analysis,
    paper: { usdt: cfg.paper_usdt, holdings: ph.out, total: paperTotal, opens: paperOpens, dayPnl: cfg.paper_day_pnl, today: tradesToday(acc.id, 'paper', market) },
    live: { enabled: !!cfg.live_enabled, wallet: 'margin', freeUsdt: free, marginBalance: marginW ? marginW.balance : null,
      marginActive: marginW ? marginW.active : null, dayStart: cfg.day_start_live || 0, dayKey: cfg.day_key || '',
      posUsdt: liveTargetUsdt(), maxPositions: liveMaxPositions(),
      sizing: 'whole', lev: liveLev(cfg), panicLev: agent.setupLev({ setup: 'panic' }, liveLev(cfg)), paused: !!cfg.live_paused, pausedWhy: cfg.live_paused_why || '', peak: cfg.live_peak || 0, killDd: 30, shorts: liveShortsOn(cfg), shortStats: shortStats(acc.id), shortGuardMin: SHORT_GUARD_MIN, strategy: liveStrategy(cfg), strategyName: agent.STRATEGIES[liveStrategy(cfg)].name, strategyRules: agent.STRATEGIES[liveStrategy(cfg)].rules, holdings: lh.out, total: liveTotal, opens: liveOpens, dayPnl: cfg.live_day_pnl, today: tradesToday(acc.id, 'live', market) },
    hasApi: hasAnyAuth(acc),
  };
  if (!canResearch(req.user)) {
    delete payload.config;
    delete payload.paper;
    delete payload.brain;
    delete payload.pwin;
    delete payload.strategies;
  }
  res.json(payload);
});
// Everything Trade Man checks before opening a position, for one coin, right now
app.get('/api/agent/checklist', requireAuth, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const market = validMarket(agent.normalizeMarket(req.query.market || 'BTCUSDT'));
  const cfg = ensureAgentConfig(acc.id);
  const strat = liveStrategy(cfg);
  try {
    const r = await analyzeWith(market, strat);
    const A = r.analysis;
    const W = hasAnyAuth(acc) ? await marginWallet(acc).catch(() => null) : null;
    const size = W ? W.active * 0.99 * agent.setupLev(A, liveLev(cfg)) : 1;
    const LQ = await liquidityCheck(coinOf(market), size);
    const b = getBrain(strat);
    const nLive = getOpenList(acc.id, 'live').length;
    res.json({ market, strategy: strat, strategyName: agent.STRATEGIES[strat].name, via: r.via, grade: A.grade,
      groups: [
        { title: `1 · Strategy rules — ${A.setup === 'panic' ? 'Panic Dip (no uptrend)' : 'Trend Dip (uptrend)'} · long only · leverage ${agent.setupLev(A, liveLev(cfg))}x (closed 1h candle, Trade Man / Python)`, checks: A.checks || [] },
        { title: '2 · Market check (Nobitex, live)', checks: LQ.checks || [{ name: LQ.why, ok: false }] },
        { title: '3 · Trade Man brain', checks: [
          ...(strat === 'auto' ? [{ name: A.grade === 'A+' ? chooseExit(A, market).why : `Exit choice for a setup: ${chooseExit({ ...A, grade: 'A+', atr: A.atr || A.close * 0.004 }, market).why}`, ok: true }] : []),{ name: b.ready ? `Brain may veto: blocks setups under ${Math.round(b.vetoBelow * 100)}% win chance` : `Brain watching (${b.n || 0} lessons, not yet better than a base rate) — no veto`, ok: true }] },
        { title: '4 · Safety', checks: [
          { name: `Signal is fresh (closed bar < 2h old) and price has not run away (> +0.5 ATR)`, ok: true },
          { name: `Not already traded this signal bar`, ok: true },
          { name: `Positions open: ${nLive} (max ${liveMaxPositions()})`, ok: nLive < liveMaxPositions() },
          { name: `Day loss limit −3% and max 3 new trades/day per coin`, ok: entryBlock(tradesToday(acc.id, 'live', market), cfg.live_day_pnl, cfg.day_start_live) === null },
          { name: W ? `Margin wallet ${W.active.toFixed(2)} USDT free (min ~0.52 for a trade)` : 'Margin wallet not readable', ok: !!W && W.active >= 0.52 },
          { name: `Live price available (never enters on a stale price)`, ok: (await livePrice(coinOf(market))) > 0 },
        ] },
        { title: '5 · After the buy (on Nobitex)', checks: [
          { name: `OCO placed immediately: target +${agent.prof(strat).tpAtr} ATR, stop −${agent.prof(strat).slAtr} ATR (sells down to −${agent.prof(strat).slAtr + 1} ATR)`, ok: true },
          { name: 'Liquidation price must be beyond the stop, else closed at once', ok: true },
          { name: `Bot backups every minute: gap past stop → market close · ${agent.prof(strat).maxBars}h → close`, ok: true },
        ] },
      ] });
  } catch (e) { res.status(502).json({ error: 'Market is busy. Try again.' }); }
});
// All watchlist coins at once: what the strategy sees right now + the market check
async function mapLimit(items, n, fn) {
  const out = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const k = next++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
app.get('/api/agent/watch', requireAuth, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const cfg = ensureAgentConfig(acc.id);
  const strat = liveStrategy(cfg);
  const rows = await mapLimit(getWatchlist(), 4, async (m) => {
    try {
      const A = (await analyzeWith(m, strat, false)).analysis;
      const LQ = await liquidityCheck(coinOf(m), 5);
      let short = null;
      if (liveShortsOn(cfg)) {
        try { const b = await btcContext(); const c = await agent.fetchLongCandles(m, 3000); const AS = agent.analyzeShort(c, coinOf(m), agent.btcDownAt(b.c, b.I, A.barT));
          short = AS.grade === 'A+' ? 'SHORT signal' : (A.close < A.ema200 && A.close < A.ema1200 ? (AS.checks?.find(x => !x.ok)?.name || 'waiting') : 'no downtrend'); } catch {}
      }
      return { coin: coinOf(m), price: A.close, grade: A.grade, rsi: A.rsi, up200: A.close > A.ema200, up1200: A.close > A.ema1200, why: waitReason(A), short, market: LQ.ok ? 'ok' : LQ.why };
    } catch (e) { return { coin: coinOf(m), grade: 'error', why: 'no data from Nobitex', market: '-' }; }
  });
  res.json({ strategy: strat, strategyName: agent.STRATEGIES[strat].name, lev: liveLev(cfg), shorts: liveShortsOn(cfg), rows });
});
// Paper page summary: wallet now vs the 50 USDT start, trades, open trade with live P&L, wallet curve
const PAPER_START = 50, REBUILD_AT = '2026-10-21 12:00:00'; // trades before this used the old (removed) strategies
app.get('/api/agent/paper/summary', requireAuth, requireResearch, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const cfg = ensureAgentConfig(acc.id);
  const since = cfg.paper_reset_at || '';
  const pxOf = {};
  const price = async (m) => (pxOf[m] ??= (await livePrice(coinOf(m))) || 0);
  const opens = [];
  for (const o of getOpenList(acc.id, 'paper')) {
    const px = (await price(o.market)) || o.entry_price, rem = o.remaining_btc || o.size_btc, dir = o.side === 'sell' ? -1 : 1;
    const pnl = dir * rem * (px - o.entry_price);
    opens.push({ id: o.id, coin: coinOf(o.market), side: o.side, setup: o.strategy === 'rally' ? 'Rally Short' : 'Dip', lev: o.leverage || 1,
      entry: o.entry_price, now: px, tp: o.tp2, sl: o.sl, size: rem * o.entry_price, pnl, pnlPct: dir * (px / o.entry_price - 1) * 100 * (o.leverage || 1), openedAt: o.opened_at });
  }
  let holdsVal = 0;
  for (const h of allHolds(acc.id, 'paper')) holdsVal += h.qty * ((await price(h.coin + 'USDT')) || 0);
  const equity = cfg.paper_usdt + holdsVal;
  const rows = db.prepare(`SELECT * FROM agent_positions WHERE account_id=? AND mode='paper' AND status='closed' AND close_reason<>'reset'
    AND opened_at >= ? ORDER BY closed_at`).all(acc.id, since);
  const cur = rows.filter(r => r.opened_at >= REBUILD_AT);
  const pctOf = (r) => { const n = r.size_btc * r.entry_price; return n > 0 ? r.pnl_usdt / n * 100 * (r.leverage || 1) : 0; };
  const P = cur.map(pctOf);
  let eq = PAPER_START + 0; const curve = [];
  const base = rows.length ? equity - rows.reduce((s2, r) => s2 + Number(r.pnl_usdt || 0), 0) - opens.reduce((s2, o) => s2 + o.pnl, 0) : equity;
  eq = base;
  for (const r of rows) { eq += Number(r.pnl_usdt || 0); curve.push({ t: r.closed_at, eq: +eq.toFixed(4) }); }
  res.json({
    start: PAPER_START, cash: cfg.paper_usdt, equity, pnl: equity - PAPER_START, pnlPct: (equity / PAPER_START - 1) * 100,
    resetAt: since, lev: liveLev(cfg), shorts: liveShortsOn(cfg),
    trades: { n: cur.length, wins: cur.filter(r => r.pnl_usdt > 0).length, winRate: cur.length ? cur.filter(r => r.pnl_usdt > 0).length / cur.length * 100 : null,
      pnl: cur.reduce((s2, r) => s2 + Number(r.pnl_usdt || 0), 0), avgPct: P.length ? P.reduce((a2, b2) => a2 + b2, 0) / P.length : null,
      best: P.length ? Math.max(...P) : null, worst: P.length ? Math.min(...P) : null,
      old: db.prepare("SELECT COUNT(*) n FROM agent_positions WHERE account_id=? AND mode='paper' AND status='closed' AND close_reason<>'reset' AND opened_at < ?").get(acc.id, since || REBUILD_AT).n },
    opens, curve: [{ t: since || (rows[0]?.opened_at ?? null), eq: +base.toFixed(4) }, ...curve],
    lastRun: cfg.last_run, nextScanAt: nextCycleAt, lastNote: cfg.last_note,
  });
});
// REAL money summary for the Live page: the margin wallet over time + profit per trade.
// Everything is built from the closed live rows (PNL straight from Nobitex) so the curve cannot lie.
app.get('/api/agent/live/summary', requireAuth, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const cfg = ensureAgentConfig(acc.id);
  let wallet = null, blocked = null;
  try { const w = await marginWallet(acc); wallet = w.active; blocked = w.blocked; } catch {}
  const rows = db.prepare(`SELECT id, market, side, entry_price, size_btc, leverage, pnl_usdt, close_reason, opened_at, closed_at, exch_pos_id, exch_json
    FROM agent_positions WHERE account_id=? AND mode='live' AND status='closed'
    AND close_reason NOT IN ('reset','not-filled','no-protection') ORDER BY closed_at, id`).all(acc.id);
  const opens = [];
  for (const o of getOpenList(acc.id, 'live')) {
    const px = (await livePrice(coinOf(o.market))) || o.entry_price;
    const rem = o.remaining_btc || o.size_btc, dir = o.side === 'sell' ? -1 : 1;
    const pnl = dir * rem * (px - o.entry_price);
    opens.push({ id: o.id, coin: coinOf(o.market), side: o.side, lev: o.leverage || 1, entry: o.entry_price, now: px,
      size: rem * o.entry_price, pnl, pnlPct: o.entry_price > 0 ? dir * (px / o.entry_price - 1) * 100 * (o.leverage || 1) : 0,
      target: o.tp2, stop: o.sl, openedAt: o.opened_at, exch_pos_id: o.exch_pos_id });
  }
  const pnlOf = (r) => Number(r.pnl_usdt || 0);
  const feesOf = (r) => { try { return Number(JSON.parse(r.exch_json || '{}').fees) || 0; } catch { return 0; } };
  const sumPnl = rows.reduce((s, r) => s + pnlOf(r), 0);
  const sumOpen = opens.reduce((s, o) => s + o.pnl, 0);
  const fees = rows.reduce((s, r) => s + feesOf(r), 0);
  // capital before the first live trade: the wallet now, minus everything earned since
  const start = wallet != null && wallet > 0 ? +(wallet - sumPnl - sumOpen).toFixed(6) : null;
  let eq = start == null ? 0 : start, cum = 0;
  const curve = [{ t: rows[0]?.opened_at || null, eq: +eq.toFixed(4), cum: 0, market: '', reason: 'start' }];
  for (const r of rows) {
    cum += pnlOf(r); eq += pnlOf(r);
    curve.push({ t: r.closed_at, eq: +eq.toFixed(4), cum: +cum.toFixed(4), pnl: +pnlOf(r).toFixed(4), market: coinOf(r.market || 'BTCUSDT'), reason: r.close_reason || '', posId: r.exch_pos_id || null, tradeId: r.id });
  }
  if (opens.length) curve.push({ t: new Date().toISOString(), eq: +(eq + sumOpen).toFixed(4), cum: +(cum + sumOpen).toFixed(4), market: '', reason: 'open', open: true });
  const pcts = rows.map(r => { const n = Number(r.size_btc) * Number(r.entry_price); return n > 0 ? pnlOf(r) / n * 100 * (Number(r.leverage) || 1) : 0; });
  res.json({
    wallet, blocked, dayStart: Number(cfg.day_start_live) || 0, dayPnl: Number(cfg.live_day_pnl) || 0,
    start, pnl: +(sumPnl + sumOpen).toFixed(6),
    pnlPct: start > 0 ? (sumPnl + sumOpen) / start * 100 : null, fees: +fees.toFixed(6), realized: +sumPnl.toFixed(6), unrealized: +sumOpen.toFixed(6),
    n: rows.length, wins: rows.filter(r => pnlOf(r) > 0).length,
    winRate: rows.length ? rows.filter(r => pnlOf(r) > 0).length / rows.length * 100 : null,
    avgPct: pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null,
    best: pcts.length ? Math.max(...pcts) : null, worst: pcts.length ? Math.min(...pcts) : null,
    bestPnl: rows.length ? Math.max(...rows.map(pnlOf)) : null, worstPnl: rows.length ? Math.min(...rows.map(pnlOf)) : null,
    peak: Number(cfg.live_peak) || 0, paused: !!cfg.live_paused, pausedWhy: cfg.live_paused_why || '',
    lev: liveLev(cfg), curve, opens, firstTradeAt: rows[0]?.opened_at || null,
    lastRun: cfg.last_run || '', nextScanAt: nextCycleAt,
  });
});
app.get('/api/agent/activity', requireAuth, requireResearch, (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  res.json(db.prepare('SELECT at, text FROM agent_activity WHERE account_id=? ORDER BY id DESC LIMIT ?').all(acc.id, Math.min(200, Number(req.query.limit) || 60)));
});
app.get('/api/agent/trades', requireAuth, (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const mode = req.query.mode === 'live' ? 'live' : 'paper';
  if (mode === 'paper' && !canResearch(req.user)) return res.status(403).json({ error: 'Paper research is not available for this account.' });
  res.json(db.prepare('SELECT * FROM agent_positions WHERE account_id=? AND mode=? ORDER BY id DESC LIMIT 50').all(acc.id, mode));
});
app.get('/api/agent/margin-markets', requireAuth, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  await marginMarket('BTCUSDT');
  if (!Object.keys(marginMkts.m).length) return res.status(503).json({ error: 'Nobitex margin limits are unavailable. Current settings remain unchanged.' });
  const selected = new Set(getWatchlist());
  const backtestCoins = new Set(getBacktestCoins());
  const tested = req.user.role === 'admin' ? testedBacktestCoins() : {};
  res.json({ markets: Object.entries(marginMkts.m).filter(([key, item]) => /USDT$/.test(key) && (item.buyEnabled !== false || item.sellEnabled !== false)).map(([market, item]) => ({
    market, maxLeverage: num(item.maxLeverage) || 1, advertisedMaxLeverage: advertisedMaxLeverage(market, num(item.maxLeverage) || 1), buyEnabled: item.buyEnabled !== false,
    sellEnabled: item.sellEnabled !== false, selected: selected.has(market), backtestSelected: backtestCoins.has(market), tested: tested[market] || null,
  })).sort((a, b) => a.market.localeCompare(b.market)), coinCaps: coinLeverageCaps(ensureAgentConfig(acc.id)) });
});
app.post('/api/coins/pipeline', requireAuth, requireAdmin, async (req, res) => {
  const market = String(req.body?.market || '').toUpperCase();
  const action = String(req.body?.action || '');
  await marginMarket('BTCUSDT');
  const item = marginMkts.m[market];
  if (!/^[A-Z0-9_]+USDT$/.test(market) || !agent.MARKETS.includes(market) || !item || (item.buyEnabled === false && item.sellEnabled === false))
    return res.status(400).json({ error: 'Choose an available Nobitex USDT margin coin.' });
  const live = getWatchlist(), staged = getBacktestCoins();
  if (action === 'stage') {
    if (!staged.includes(market)) {
      const after = coinStageAfter();
      after[market] = db.prepare('SELECT MAX(id) id FROM backtests').get()?.id || 0;
      db.prepare("INSERT INTO settings (key,value) VALUES ('agent_backtest_coin_after',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(after));
    }
    saveCoinList('agent_backtest_coins', [...staged, market]);
  } else if (action === 'promote') {
    if (!staged.includes(market)) return res.status(400).json({ error: 'Add this coin to Backtest first.' });
    if (!testedBacktestCoins()[market]) return res.status(400).json({ error: 'Run a completed backtest with this coin before promoting it to Live.' });
    saveCoinList('agent_watchlist', [...live, market]);
  } else if (action === 'remove_live') {
    if (!live.includes(market) || live.length <= 1) return res.status(400).json({ error: 'Keep at least one live coin.' });
    if (db.prepare("SELECT 1 FROM agent_positions WHERE market=? AND mode='live' AND status='open' LIMIT 1").get(market))
      return res.status(409).json({ error: 'Close the open live position before removing this coin from Live.' });
    saveCoinList('agent_backtest_coins', [...staged, market]);
    saveCoinList('agent_watchlist', live.filter(m => m !== market));
  } else if (action === 'remove_backtest') {
    if (live.includes(market)) return res.status(400).json({ error: 'Remove this coin from Live first.' });
    saveCoinList('agent_backtest_coins', staged.filter(m => m !== market));
  } else return res.status(400).json({ error: 'Unknown coin action.' });
  res.json({ ok: true, live: getWatchlist(), backtest: getBacktestCoins() });
});
app.put('/api/agent/live/coin-leverage', requireAuth, async (req, res) => {
  const accountId = req.user.role === 'admin' ? Number(req.body?.account_id || req.user.id) : req.user.id;
  if (req.user.role !== 'admin' && req.body?.account_id != null && Number(req.body.account_id) !== req.user.id) return res.status(403).json({ error: 'You can change only your own caps.' });
  const acc = db.prepare('SELECT id FROM accounts WHERE id=? AND is_active=1').get(accountId);
  if (!acc) return res.status(404).json({ error: 'No account.' });
  const caps = req.body?.caps;
  if (!caps || typeof caps !== 'object' || Array.isArray(caps)) return res.status(400).json({ error: 'Send coin caps as an object.' });
  await marginMarket('BTCUSDT');
  if (!Object.keys(marginMkts.m).length) return res.status(503).json({ error: 'Exchange limits unavailable. No settings changed.' });
  const valid = {};
  for (const [market, raw] of Object.entries(caps)) {
    if (raw === null) { if (!getWatchlist().includes(market)) return res.status(400).json({ error: `Invalid coin ${market}.` }); valid[market] = null; continue; }
    const item = marginMkts.m[market], cap = Number(raw);
    if (!/^[A-Z0-9_]+USDT$/.test(market) || !item || !getWatchlist().includes(market) || !Number.isInteger(cap * 2) || cap < 1 || cap > Math.min(5, num(item.maxLeverage) || 1))
      return res.status(400).json({ error: `Invalid leverage cap for ${market}.` });
    valid[market] = cap;
  }
  const cfg = ensureAgentConfig(acc.id);
  const next = { ...coinLeverageCaps(cfg), ...valid };
  for (const [market, cap] of Object.entries(next)) if (cap === null) delete next[market];
  db.prepare("UPDATE agent_config SET coin_leverage_caps=?, updated_at=datetime('now') WHERE account_id=?").run(JSON.stringify(next), acc.id);
  logActivity(acc.id, `coin leverage caps updated: ${Object.entries(valid).map(([m, v]) => `${m} ${v}x`).join(', ')}`);
  res.json({ ok: true, caps: coinLeverageCaps(ensureAgentConfig(acc.id)) });
});
// Proof of a live trade, straight from Nobitex (READ-ONLY): the position as Nobitex has it now,
// every fill with its trade id / time / fee, and the margin wallet. The panel's own book is not
// proof — this is.
app.get('/api/agent/receipt/:id', requireAuth, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const row = db.prepare('SELECT * FROM agent_positions WHERE id=? AND account_id=?').get(Number(req.params.id), acc.id);
  if (!row) return res.status(404).json({ error: 'No such trade.' });
  if (row.mode !== 'live' || !row.exch_pos_id) return res.status(400).json({ error: 'Only live margin trades have a Nobitex record.' });
  const out = {
    trade: {
      id: row.id, market: row.market, side: row.side, entry: row.entry_price, sl: row.sl, tp: row.tp2,
      leverage: row.leverage, pnl: row.pnl_usdt, reason: row.close_reason, status: row.status,
      opened_at: row.opened_at, closed_at: row.closed_at, wallet_before: row.wallet_before, wallet_after: row.wallet_after,
      exch_pos_id: row.exch_pos_id, oco_ids: row.oco_ids,
    },
    stored: safeJson(row.exch_json), // what Nobitex said when the close was seen
    live: null, exchange: null, wallet: null, fills: [], feeTotal: 0, at: new Date().toISOString(),
  };
  try { out.live = await positionStatus(acc, row.exch_pos_id); } catch {}
  try { out.wallet = (await marginWallet(acc)).active; } catch {}
  out.fills = await liveFills(acc, coinOf(row.market || 'BTCUSDT').toLowerCase(), orderIdsOf(row));
  if (out.fills.length) out.feeTotal = +out.fills.reduce((s2, f) => s2 + f.feeUsdt, 0).toFixed(6);
  const src = out.live || null;
  if (src) out.exchange = {
    id: src.id, status: src.status, entry: num(src.entryPrice), exit: num(src.exitPrice), pnl: num(src.PNL),
    pnlPct: num(src.PNLPercent), collateral: num(src.collateral), leverage: num(src.leverage),
    openedAt: src.openedAt || '', closedAt: src.closedAt || '', liquidationPrice: num(src.liquidationPrice),
  };
  res.json(out);
});
app.put('/api/agent/config', requireAuth, requireAdmin, (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const cfg = ensureAgentConfig(acc.id);
  const body = req.body || {};
  const market = body.market ? agent.normalizeMarket(body.market) : (cfg.market || 'BTCUSDT');
  if (body.market && !agent.MARKETS.includes(market))
    return res.status(400).json({ error: 'Market must be one of the watchlist coins.' });
  const strategy = body.live_strategy === undefined ? liveStrategy(cfg) : body.live_strategy;
  if (!LIVE_DIP_KEYS.includes(strategy)) return res.status(400).json({ error: 'Select a built-in primary strategy; staged strategies use their own switches.' });
  const lev = body.live_lev === undefined ? cfg.live_lev : Number(body.live_lev);
  if (!LIVE_LEV_ALLOWED.includes(lev)) return res.status(400).json({ error: 'Leverage must be 1, 2, 3 or 5.' });
  const shorts = body.live_shorts === undefined ? cfg.live_shorts : body.live_shorts;
  if (![0, 1, false, true].includes(shorts)) return res.status(400).json({ error: 'Short positions must be on or off.' });
  let settings = liveStrategySettings(cfg);
  if (body.live_strategy_settings === undefined && (body.live_strategy !== undefined || body.live_lev !== undefined)) {
    if (body.live_strategy !== undefined) for (const key of LIVE_DIP_KEYS) settings[key].enabled = key === strategy;
    if (body.live_lev !== undefined) settings[strategy].leverage = lev;
  }
  if (body.live_strategy_settings !== undefined) {
    const rows = body.live_strategy_settings;
    const permitted = Object.keys(settings);
    if (!rows || typeof rows !== 'object' || Array.isArray(rows) || Object.keys(rows).some(k => !permitted.includes(k)))
      return res.status(400).json({ error: 'Invalid strategy settings.' });
    settings = {};
    for (const key of permitted) {
      const row = rows[key];
      if (!row || typeof row.enabled !== 'boolean' || !LIVE_LEV_ALLOWED.includes(row.leverage))
        return res.status(400).json({ error: `Invalid ${key} switch or leverage.` });
      settings[key] = { enabled: key === 'rally_short' ? !!shorts : row.enabled, leverage: gridSpecFor({ variant: key }) ? 1 : row.leverage };
    }
  }
  // Validate the entire request before changing any live setting.
  const primary = settings[strategy]?.enabled ? strategy : (LIVE_DIP_KEYS.find(key => settings[key].enabled) || strategy);
  const primaryLev = body.live_strategy_settings === undefined ? lev : settings[primary].leverage;
  db.prepare("UPDATE agent_config SET market=?, live_strategy=?, live_lev=?, live_shorts=?, live_strategy_settings=?, updated_at=datetime('now') WHERE account_id=?")
    .run(market, primary, primaryLev, shorts ? 1 : 0, JSON.stringify(settings), acc.id);
  res.json({ ok: true, config: ensureAgentConfig(acc.id) });
});
// Regular users can change only the leverage of strategies already enabled by admin.
app.put('/api/agent/live/leverage', requireAuth, (req, res) => {
  const acc = db.prepare('SELECT id FROM accounts WHERE id=? AND is_active=1').get(req.user.id);
  if (!acc) return res.status(404).json({ error: 'No account.' });
  const body = req.body || {};
  if (Object.keys(body).some(key => key !== 'leverages') || !body.leverages || typeof body.leverages !== 'object' || Array.isArray(body.leverages))
    return res.status(400).json({ error: 'Send leverage values only.' });
  const entries = Object.entries(body.leverages);
  if (!entries.length) return res.status(400).json({ error: 'Choose an enabled strategy.' });
  const cfg = ensureAgentConfig(acc.id);
  const settings = liveStrategySettings(cfg);
  for (const [key, raw] of entries) {
    if (!Object.hasOwn(settings, key) || !settings[key].enabled || !LIVE_LEV_ALLOWED.includes(Number(raw)))
      return res.status(400).json({ error: 'Only enabled strategies may use 1x, 2x, 3x, or 5x.' });
    if (gridSpecFor({ variant: key }) && Number(raw) !== 1)
      return res.status(400).json({ error: 'Live Grid mirrors Paper and is fixed at 1x.' });
  }
  for (const [key, raw] of entries) settings[key].leverage = Number(raw);
  const primary = liveStrategy(cfg);
  const primaryLev = settings[primary]?.leverage || liveLev(cfg);
  db.prepare("UPDATE agent_config SET live_lev=?, live_strategy_settings=?, updated_at=datetime('now') WHERE account_id=?")
    .run(primaryLev, JSON.stringify(settings), acc.id);
  logActivity(acc.id, `live leverage updated for ${entries.map(([key, lev]) => `${key} ${lev}x`).join(', ')}`);
  res.json({ ok: true, leverages: Object.fromEntries(entries.map(([key, lev]) => [key, Number(lev)])) });
});
// Emergency close is deliberately scoped to this account's agent-owned margin positions.
// Manual positions on Nobitex are never included. The owner confirms exact local row IDs.
function openAgentMarginRows(accountId) {
  return db.prepare("SELECT * FROM agent_positions WHERE account_id=? AND mode='live' AND status='open' AND wallet='margin' ORDER BY id").all(accountId);
}
app.get('/api/agent/live/open-counts', requireAuth, requireAdmin, (req, res) => {
  const rows = db.prepare("SELECT account_id, COUNT(*) AS n FROM agent_positions WHERE mode='live' AND status='open' AND wallet='margin' GROUP BY account_id").all();
  res.json({ counts: Object.fromEntries(rows.map(r => [r.account_id, r.n])) });
});
app.get('/api/agent/live/open', requireAuth, (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  res.json({ accountId: acc.id, accountName: acc.name, positions: openAgentMarginRows(acc.id)
    .map(p => ({ id: p.id, market: p.market, side: p.side, exchangePositionId: p.exch_pos_id || null })) });
});
app.post('/api/agent/live/force-close', requireAuth, requireAdmin, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const ids = req.body?.position_ids;
  if (req.body?.confirm !== 'CLOSE' || !Array.isArray(ids) || ids.length < 1 || ids.length > 20
    || ids.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length)
    return res.status(400).json({ error: 'Confirm CLOSE for the listed agent positions.' });
  if (agentRunning) return res.status(409).json({ error: 'The agent is managing positions now. Try again in a moment.' });
  agentRunning = true;
  const results = [];
  try {
    // Stop new entries first. Open positions remain managed by the minute guard.
    ops.setPaused([acc.id], true, 'paused after emergency close request');
    for (const id of ids) {
      const pos = openAgentMarginRows(acc.id).find(p => p.id === id);
      if (!pos) { results.push({ id, status: 'already-closed' }); continue; }
      if (!pos.exch_pos_id) { results.push({ id, market: pos.market, status: 'pending-exchange-id' }); continue; }
      const P = await positionStatus(acc, pos.exch_pos_id);
      if (!P) { results.push({ id, market: pos.market, status: 'exchange-unavailable' }); continue; }
      if (P.status && P.status !== 'Open') { results.push({ id, market: pos.market, status: 'already-closed' }); continue; }
      if (!(num(P.liability) > 0)) { results.push({ id, market: pos.market, status: 'invalid-liability' }); continue; }
      const oco = String(pos.oco_ids || '').split(',').map(x => x.trim()).filter(Boolean);
      let canceled = !oco.length;
      if (oco.length) {
        const c = await nbPost(acc, '/market/orders/update-status', { order: Number(oco[0]), status: 'canceled' });
        canceled = c.ok;
        if (canceled) db.prepare("UPDATE agent_positions SET oco_ids='' WHERE id=?").run(id);
      }
      const close = await marketClosePosition(acc, pos.exch_pos_id, P.liability);
      if (close.ok) {
        db.prepare("UPDATE agent_positions SET close_reason='manual-close' WHERE id=?").run(id);
        results.push({ id, market: pos.market, status: canceled ? 'submitted' : 'submitted-check-oco', ocoCanceled: canceled });
      } else {
        results.push({ id, market: pos.market, status: 'failed', error: close.error, ocoCanceled: canceled });
      }
    }
    logActivity(acc.id, 'Emergency margin close requested: ' + results.map(r => `${r.market || r.id} ${r.status}`).join(', '));
    res.json({ ok: results.every(r => r.status === 'submitted' || r.status === 'already-closed'), paused: true, results });
  } catch (e) {
    res.status(502).json({ error: 'Emergency close could not finish. Check the positions on Nobitex.', paused: true, results });
  } finally { agentRunning = false; }
});
app.post('/api/agent/live/toggle', requireAuth, requireAdmin, async (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  const enable = !!req.body.enabled;
  if (enable && !hasAnyAuth(acc)) return res.status(400).json({ error: 'Add Nobitex API first. Real needs real link.' });
  if (enable) {
    try {
      const W = await marginWallet(acc);
      if (!(W.active >= 0.5)) return res.status(400).json({ error: `Margin wallet has ${W.active.toFixed(2)} USDT. Move at least 0.5 USDT to the margin wallet on Nobitex first.` });
    } catch (e) {
      if (e.code === 'BAD_TOKEN') return res.status(400).json({ error: 'That API token is wrong. Fix it in Access first.' });
      // NET: market may nap — allow, cycle will retry safely
    }
  }
  db.prepare('UPDATE agent_config SET live_enabled=? WHERE account_id=?').run(enable ? 1 : 0, acc.id);
  const nOpen = getOpenList(acc.id, 'live').length;
  await notifyAccount(acc.id, enable
    ? `LIVE agent is now ON for "${acc.name}". I trade ONLY your Nobitex MARGIN wallet: whole wallet x${liveLev(ensureAgentConfig(acc.id))} (Panic Dip max 2x), LONG only, 1 position at a time. Stop + target are placed on Nobitex (OCO) right after each trade opens.`
    : `LIVE agent is now OFF — no NEW trades.${nOpen ? ` Your ${nOpen} open margin position keeps its stop/target on Nobitex, and I keep watching it until it closes (48h max).` : ' No open trade. All calm.'}`);
  res.json({ ok: true, enabled: enable, openTradeLeft: nOpen > 0 });
});
app.post('/api/agent/paper/reset', requireAuth, requireAdmin, (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  db.prepare("UPDATE agent_positions SET status='closed', closed_at=datetime('now'), close_reason='reset' WHERE account_id=? AND mode='paper' AND status='open'").run(acc.id);
  db.prepare('DELETE FROM agent_holdings WHERE account_id=? AND mode=?').run(acc.id, 'paper');
  db.prepare("UPDATE agent_config SET paper_usdt=50, paper_day_pnl=0, paper_reset_at=datetime('now') WHERE account_id=?").run(acc.id);
  logActivity(acc.id, 'paper wallet reset to 50 virtual USDT');
  res.json({ ok: true, config: ensureAgentConfig(acc.id) });
});
app.post('/api/agent/run-now', requireAuth, requireAdmin, async (req, res) => {
  res.json(await runAgentCycle('manual'));
});
app.get('/api/agent/brain', requireAuth, requireResearch, (req, res) => {
  const b = getBrain(agent.isDip(req.query.strategy) ? req.query.strategy : 'dip');
  const recent = db.prepare('SELECT id, note FROM agent_learn_log ORDER BY id DESC LIMIT 5').all();
  res.json({ ready: b.ready, n: b.n || 0, acc: (b.acc ?? null), meanR: b.meanR || 0, skill: b.skill || 0, vetoBelow: b.vetoBelow ?? null, version: b.version || 0, updatedAt: b.updatedAt || '', retrainEvery: Number(db.prepare("SELECT value FROM settings WHERE key='retrain_every'").get()?.value || 50), log: recent });
});
app.post('/api/agent/train', requireAuth, requireAdmin, async (req, res) => {
  res.json(await trainBrain(true, agent.STRATEGIES[req.body?.strategy] ? req.body.strategy : getStrategy()));
});

// ----- backtest: replay the CURRENT strategy over history (child process) -----
db.exec(`CREATE TABLE IF NOT EXISTS backtests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT DEFAULT (datetime('now')), days INTEGER DEFAULT 200,
  risk_pct REAL DEFAULT 1, status TEXT DEFAULT 'running', result_json TEXT DEFAULT '', error TEXT DEFAULT '',
  finished_at TEXT DEFAULT ''
);`);
db.prepare("UPDATE backtests SET status='failed', error='server restarted mid-run' WHERE status='running'").run();
let backtestChild = null;
async function learnFromBacktest(lessons, featVer, strat, onSaved) {
  if (featVer !== agent.ML_FEAT_VER) return { saved: 0, note: 'feature version changed — lessons skipped' };
  const put = db.prepare(`INSERT INTO agent_lessons (key,feat_json,y,r,t,source,feat_ver,strategy) VALUES (?,?,?,?,?,'backtest',?,?)
    ON CONFLICT(key) DO UPDATE SET feat_json=excluded.feat_json, y=excluded.y, r=excluded.r, t=excluded.t, feat_ver=excluded.feat_ver, strategy=excluded.strategy
    WHERE agent_lessons.source <> 'lab'`); // a real Paper Lab outcome beats a replayed one
  const count = () => db.prepare('SELECT COUNT(*) c FROM agent_lessons WHERE feat_ver=? AND strategy=?').get(agent.ML_FEAT_VER, strat).c;
  const before = count();
  db.transaction(() => {
    for (const l of lessons)
      if (Array.isArray(l.x) && l.x.length === agent.ML_FEATURES.length)
        put.run(l.key, JSON.stringify(l.x), l.y ? 1 : 0, Number(l.r) || 0, Number(l.t) || 0, agent.ML_FEAT_VER, strat);
  })();
  const after = count();
  if (onSaved) onSaved();
  const br = await trainBrain(true, strat);
  return {
    saved: lessons.length, added: after - before,
    brain: br.ok ? { n: br.n, real: br.real, version: br.version, skill: br.skill, vetoActive: br.vetoActive } : { error: br.error },
  };
}
app.get('/api/backtest/capabilities', requireAuth, requireResearch, (req, res) => {
  res.json({ version: 2, strategies: ['auto', 'dip', 'dip_bal', 'dip_wide', 'rally_short', ...stagedStrategies().map(r => r.strategy_key)],
    staged: stagedStrategies().map(r => { const run = r.backtest_id ? db.prepare("SELECT result_json FROM backtests WHERE id=? AND status='done'").get(r.backtest_id) : null;
      let result = null; try { const x = JSON.parse(run?.result_json || 'null'); if (x) result = { trades: x.n, returnPct: x.returnPct, maxDdPct: x.maxDdPct, days: x.days, missing: x.missing?.length || 0 }; } catch {}
      return { id: r.variant_id, key: r.strategy_key, label: r.label, timeframe: r.spec?.timeframe === 1 ? '1 min' : r.spec?.timeframe === 15 ? '15 min' : '1 hour', paperBacktestOnly: false, accountOnly: r.spec?.kind === 'grid15' ? gridOwnerId() : null, backtestId: r.backtest_id, result, liveReady: !!r.live_ready, accounts: r.allowed }; }),
    perStrategyLeverage: true, researchOnly: true });
});
app.post('/api/backtest/run', requireAuth, requireResearch, async (req, res) => {
  if (backtestChild) return res.status(409).json({ error: 'A backtest is already running. Wait for it.' });
  const requestedDays = Number(req.body?.days) || 200;
  const requested = Array.isArray(req.body?.strategies) ? req.body.strategies : [req.body?.strategy];
  const keys = [...new Set(requested)];
  if (req.body?.shorts && !keys.includes('rally_short')) keys.push('rally_short');
  const staged = stagedStrategies();
  const days = Math.min(1100, Math.max(30, requestedDays));
  const allowed = ['auto', 'dip', 'dip_bal', 'dip_wide', 'rally_short', ...staged.map(r => r.strategy_key)];
  if (!keys.length || keys.length > allowed.length || keys.some(k => !allowed.includes(k)))
    return res.status(400).json({ error: 'Select one or more runnable Nobitex strategies.' });
  const strat = keys.join(',');
  const validResearchLev = v => Number.isFinite(v) && v >= 1 && v <= 10 && Number.isInteger(v * 2);
  const btLev = validResearchLev(Number(req.body?.lev)) ? Number(req.body.lev) : 5;
  const leverages = {};
  for (const key of keys) {
    const value = req.body?.leverages?.[key] === undefined ? btLev : Number(req.body.leverages[key]);
    if (!validResearchLev(value)) return res.status(400).json({ error: `${key} backtest leverage must be between 1x and 10x in 0.5x steps.` });
    leverages[key] = value;
  }
  const submittedCoinLeverages = req.body?.coin_leverages || {};
  if (typeof submittedCoinLeverages !== 'object' || Array.isArray(submittedCoinLeverages)) return res.status(400).json({ error: 'Coin leverage choices must be an object.' });
  await marginMarket('BTCUSDT');
  const watchedMarkets = getBacktestCoins();
  if (watchedMarkets.some(market => !num(marginMkts.m[market]?.maxLeverage)))
    return res.status(503).json({ error: 'Nobitex margin limits are unavailable for some watched coins. No backtest was started.' });
  const marketMaxes = Object.fromEntries(watchedMarkets.map(market => [market, advertisedMaxLeverage(market, num(marginMkts.m[market].maxLeverage))]));
  const coinLeverages = {};
  for (const [market, raw] of Object.entries(submittedCoinLeverages)) {
    const apiMax = num(marginMkts.m[market]?.maxLeverage);
    const value = Number(raw);
    if (!watchedMarkets.includes(market) || !apiMax || !validResearchLev(value) || value > marketMaxes[market])
      return res.status(400).json({ error: `Invalid backtest leverage for ${market}.` });
    coinLeverages[market] = value;
  }
  const startUsdt = Number(req.body?.start_usdt);
  if (!(startUsdt >= 1 && startUsdt <= 1e7)) return res.status(400).json({ error: 'Start amount must be 1 – 10,000,000 USDT.' });
  const id = db.prepare('INSERT INTO backtests (days, risk_pct) VALUES (?,?)').run(days, 0).lastInsertRowid;
  const { spawn } = require('child_process');
  const custom = Object.fromEntries(staged.filter(r => keys.includes(r.strategy_key) && variants.validSpec(r.spec)).map(r => [r.strategy_key, { ...r.spec, label: r.label }]));
  const child = spawn(process.execPath, [path.join(__dirname, 'backtest.js'), '--json', String(days), strat, String(btLev), String(startUsdt), 'longs'], { cwd: __dirname, env: { ...btEnv(watchedMarkets), BT_LEVERAGES: JSON.stringify(leverages), BT_COIN_LEVERAGES: JSON.stringify(coinLeverages), BT_MARKET_MAXES: JSON.stringify(marketMaxes), BT_CUSTOM_STRATEGIES: JSON.stringify(custom) } });
  backtestChild = child;
  jobStart('backtest', `Backtest · ${startUsdt} USDT · ${keys.map(k => k === 'rally_short' ? 'Rally Short' : agent.STRATEGIES[k]?.name || staged.find(r => r.strategy_key === k)?.label || k).join(' + ')} · per-strategy leverage (Panic Dip ≤2x), 1 position · ${days} days · ${watchedMarkets.length} coins`, [
    { key: 'fetch', label: 'Download Nobitex history' }, { key: 'replay', label: 'Replay strategy bar by bar' },
    { key: 'wallet', label: 'Simulate shared wallet and leverage' }, { key: 'save', label: 'Save research result' },
  ]);
  let out = '', err = '', errBuf = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => {
    errBuf += d;
    const lines = errBuf.split('\n');
    errBuf = lines.pop(); // keep a partial line for the next chunk
    for (const line of lines) {
      if (!line.startsWith('PROGRESS ')) { err += line + '\n'; continue; }
      try { const p = JSON.parse(line.slice(9)); jobStep('backtest', p.step, p.pct >= 1 ? 'done' : 'active', p.detail, p.pct); } catch {}
    }
  });
  const timer = setTimeout(() => { try { child.kill(); } catch {} }, 20 * 60 * 1000);
  let finished = false;
  const finish = (ok, msg) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer); backtestChild = null;
    if (ok) jobStep('backtest', 'save', 'active', 'Saving result', 0.5);
    db.prepare("UPDATE backtests SET status=?, result_json=?, error=?, finished_at=datetime('now') WHERE id=?")
      .run(ok ? 'done' : 'failed', ok ? out : '', ok ? '' : String(msg || '').slice(-300), id);
    if (ok) jobStep('backtest', 'save', 'done', 'Saved', 1);
    jobEnd('backtest', ok, msg, ok ? 'result saved; live brain unchanged' : '');
  };
  child.on('error', e => finish(false, e.message));
  child.on('close', code => {
    err += errBuf;
    if (code !== 0) return finish(false, err.split('ERROR ').pop().trim() || `exit ${code}`);
    let result;
    try { result = JSON.parse(out); } catch { return finish(false, 'bad backtest output'); }
    result.learned = { note: 'Research-only backtest. No lessons imported and the live brain was not retrained.' };
    delete result.lessons;
    out = JSON.stringify(result);
    finish(true);
    if (keys.length === 1 && staged.some(r => r.strategy_key === keys[0]) && !result.missing?.length && result.n > 0)
      db.prepare('UPDATE strategy_pipeline SET backtest_id=? WHERE strategy_key=?').run(id, keys[0]);
  });
  res.json({ ok: true, id, days, leverages, strategy: strat });
});
app.get('/api/backtest/latest', requireAuth, requireResearch, (req, res) => {
  const row = db.prepare('SELECT * FROM backtests ORDER BY id DESC LIMIT 1').get();
  if (!row) return res.json({ status: 'none' });
  const step = row.status === 'running' && backtestChild ? 'fetching history + replaying…' : '';
  // keep showing the newest finished result while a new run is going or after one failed
  const done = row.status === 'done' ? row : db.prepare("SELECT * FROM backtests WHERE status='done' ORDER BY id DESC LIMIT 1").get();
  res.json({ id: row.id, at: row.at, finishedAt: row.finished_at, days: row.days, riskPct: row.risk_pct, status: row.status, step, error: row.error,
    result: done ? JSON.parse(done.result_json) : null });
});
// Fast guard: between full 5-min scans, re-check every open position each
// minute at the live price so stops/targets react in ~1 min, not ~5.
async function manageOpenPositions() {
  if (agentRunning) return { skipped: true };
  agentRunning = true;
  let closed = 0;
  jobStart('guard', 'Stop guard', [{ key: 'check', label: 'Check open trades at live price' }]);
  try {
    const opens = db.prepare(`SELECT p.* FROM agent_positions p JOIN accounts a ON a.id=p.account_id
      WHERE p.status='open' AND a.is_active=1 ORDER BY p.id`).all();
    let gi = 0;
    for (const pos of opens) {
      jobStep('guard', 'check', 'active', `${coinOf(pos.market || 'BTCUSDT')} ${pos.mode} · ${++gi}/${opens.length}`, (gi - 1) / opens.length);
      try {
        const acc = db.prepare('SELECT * FROM accounts WHERE id=?').get(pos.account_id);
        const coin = coinOf(pos.market || 'BTCUSDT');
        const px = await livePrice(coin);
        if (!px) continue;
        let r;
        if (pos.mode === 'paper') r = managePaper(acc, pos, px, coin);
        else {
          // margin positions are ALWAYS watched until closed (stop/target sync, backups, 48h);
          // live OFF only stops NEW trades.
          if (pos.wallet !== 'margin' || !hasAnyAuth(acc)) continue;
          r = await manageLiveMargin(acc, pos, px, coin);
        }
        if (db.prepare('SELECT status FROM agent_positions WHERE id=?').get(pos.id)?.status === 'closed') { closed++; logActivity(acc.id, `[${coinOf(pos.market || 'BTCUSDT')}] ${r.done}`); }
        if (r.notify) await notifyAccount(acc.id, r.notify);
      } catch (e) { console.log('[guard]', pos.id, String(e.message || e).slice(0, 120)); }
    }
    jobStep('guard', 'check', 'done', opens.length ? `${opens.length} open checked · ${closed} closed` : 'no open trades');
    jobEnd('guard', true);
  } catch (e) { jobEnd('guard', false, e.message || e); throw e; }
  finally { agentRunning = false; }
  if (closed) await maybeRetrain();
  return { ok: true, checked: true, closed };
}

// Make sure Trade Man has learned all 3 exit profiles (needed by 'auto'): replay 3 years
// for any profile with too few lessons, at boot and then weekly to add new market days.
function runBacktestChild(args) {
  return new Promise((resolve) => {
    const { spawn } = require('child_process');
    const ch = spawn(process.execPath, [path.join(__dirname, 'backtest.js'), '--json', ...args.map(String)], { cwd: __dirname, env: { ...btEnv(), BT_INCLUDE_LESSONS: '1' } });
    let out = '';
    ch.stdout.on('data', d => { out += d; });
    ch.stderr.on('data', () => {});
    ch.on('error', () => resolve(null));
    ch.on('close', (code) => { try { resolve(code === 0 ? JSON.parse(out) : null); } catch { resolve(null); } });
    setTimeout(() => { try { ch.kill(); } catch {} }, 10 * 60e3);
  });
}
let profilesLearning = false;
async function learnExitProfiles(force) {
  if (profilesLearning || backtestChild) return;
  profilesLearning = true;
  try {
    for (const k of agent.EXIT_PROFILES) {
      const have = labeledTrades(k).length;
      const last = Number(db.prepare('SELECT value FROM settings WHERE key=?').get('learned_' + k)?.value || 0);
      if (!force && have >= 100 && Date.now() - last < 7 * 86400e3) continue;
      console.log(`[trade-man] learning exit profile ${k} from 3 years of history (${have} lessons now)…`);
      const r = await runBacktestChild([1100, k, 1, 100]);
      if (r && r.lessons?.length) {
        const L = await learnFromBacktest(r.lessons, r.featVer, k);
        console.log(`[trade-man] ${k}: ${L.saved} lessons, brain #${L.brain?.version} (${L.brain?.n} lessons)`);
        db.prepare("INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run('learned_' + k, String(Date.now()));
      }
    }
  } finally { profilesLearning = false; }
}

// ---------- operations: kill switch, Telegram commands, backups, reports, git sync ----------
const ops = require('./ops')({ db, agent, tgCall, tgBotToken, sendTelegram, marginWallet, positionStatus, cancelOrders,
  marketClosePosition, liveLev, liveStrategy, ensureAgentConfig, hasAnyAuth, authedGet, getBrain, num, root: __dirname });
// ---------- Paper Lab: every signal on all liquid coins, strategy variants, real lessons ----------
const lab = require('./lab')({ db, agent, getBrain, applyThresholds,
  sendAdmin: (t) => sendTelegram(tgBotToken(), db.prepare("SELECT value FROM settings WHERE key='global_chat_id'").get()?.value || '', t) });
function labProven(profile) { try { return lab.brainForward(profile).proven; } catch { return false; } }
ops.getLab = () => lab;
app.get('/api/lab', requireAuth, requireResearch, async (req, res) => {
  const g = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
  let last = null; try { last = JSON.parse(g('lab_last_scan') || 'null'); } catch {}
  let coins = []; try { coins = await lab.coinTable(getWatchlist()); } catch {}
  res.json({ enabled: g('lab_enabled') !== '0', last, ...lab.scoreboard(), pipeline: stagedStrategies().map(r => ({ id: r.variant_id, key: r.strategy_key, backtestId: r.backtest_id, liveReady: !!r.live_ready })), recent: lab.recent(40), coins,
    totals: db.prepare("SELECT COUNT(*) n, SUM(status='open') open, SUM(status='closed') closed FROM lab_trades").get(),
    lessons: db.prepare("SELECT COUNT(*) n FROM agent_lessons WHERE source='lab'").get().n });
});
app.post('/api/lab/stage', requireAuth, requireAdmin, (req, res) => {
  const id = String(req.body?.variant || '');
  const v = lab.VARIANTS.find(x => x.id === id), spec = variants.snapshot(id);
  if (!v || !spec) return res.status(400).json({ error: 'Unknown Paper Lab strategy.' });
  if (!variants.CUSTOM_IDS.has(id)) return res.status(400).json({ error: 'This strategy is already available in Backtest and Live settings.' });
  const existing = db.prepare('SELECT * FROM strategy_pipeline WHERE variant_id=?').get(id);
  if (existing) {
    const changed = existing.rules_json !== JSON.stringify(spec) || existing.label !== v.label;
    if (changed) db.prepare('UPDATE strategy_pipeline SET strategy_key=?,label=?,rules_json=?,backtest_id=0,live_ready=0,allowed_account_ids=?,approved_at=? WHERE variant_id=?')
      .run(spec.key, v.label, JSON.stringify(spec), '[]', '', id);
    return res.json({ ok: true, key: spec.key, label: v.label, alreadyStaged: true, rulesUpdated: changed });
  }
  db.prepare('INSERT INTO strategy_pipeline (variant_id,strategy_key,label,rules_json) VALUES (?,?,?,?)')
    .run(id, spec.key, v.label, JSON.stringify(spec));
  res.json({ ok: true, key: spec.key, label: v.label });
});
app.post('/api/lab/promote', requireAuth, requireAdmin, (req, res) =>
  res.status(410).json({ error: 'Direct global promotion was retired. Stage in Paper, run a standalone Backtest, then make available to selected accounts.' }));
app.post('/api/backtest/promote', requireAuth, requireStrategyManager, (req, res) => {
  const key = String(req.body?.strategy || '');
  const row = db.prepare('SELECT * FROM strategy_pipeline WHERE strategy_key=?').get(key);
  let rowSpec = null; try { rowSpec = JSON.parse(row?.rules_json || 'null'); } catch {}
  if (!row || !row.backtest_id) return res.status(400).json({ error: 'Run this staged strategy alone in Backtest first.' });
  const run = db.prepare("SELECT * FROM backtests WHERE id=? AND status='done'").get(row.backtest_id);
  if (!run) return res.status(400).json({ error: 'A completed standalone Backtest is required.' });
  let result; try { result = JSON.parse(run.result_json); } catch {}
  if (result?.strategies?.length !== 1 || result.strategies[0] !== key || result.missing?.length || !(result.n > 0))
    return res.status(400).json({ error: 'This backtest has incomplete data or no closed trades.' });
  const ids = [...new Set(Array.isArray(req.body?.accountIds) ? req.body.accountIds.map(Number) : [])];
  if (!ids.length || ids.some(id => !Number.isInteger(id) || !db.prepare('SELECT 1 FROM accounts WHERE id=? AND is_active=1').get(id)))
    return res.status(400).json({ error: 'Select at least one active account.' });
  if (req.user.role !== 'admin' && (ids.length !== 1 || ids[0] !== req.user.id))
    return res.status(403).json({ error: 'Nima can make strategies available only for the Nima account.' });
  if (rowSpec?.kind === 'grid15' && (ids.length !== 1 || ids[0] !== gridOwnerId()))
    return res.status(403).json({ error: 'The Live Grid strategy is restricted to the Nima account.' });
  let oldAllowed = []; try { oldAllowed = JSON.parse(row.allowed_account_ids || '[]'); } catch {}
  db.transaction(() => {
    for (const id of ids.filter(x => !oldAllowed.includes(x))) {
      const cfg = db.prepare('SELECT * FROM agent_config WHERE account_id=?').get(id);
      let saved = null; try { saved = JSON.parse(cfg?.live_strategy_settings || 'null'); } catch {}
      if (saved?.[key]?.enabled === true) {
        saved[key].enabled = false;
        db.prepare('UPDATE agent_config SET live_strategy_settings=? WHERE account_id=?').run(JSON.stringify(saved), id);
      }
    }
    db.prepare("UPDATE strategy_pipeline SET live_ready=1, allowed_account_ids=?, approved_at=datetime('now') WHERE strategy_key=?")
      .run(JSON.stringify(ids), key);
  })();
  res.json({ ok: true, key, accounts: ids, enabled: false, backtestId: row.backtest_id,
    result: { trades: result.n, returnPct: result.returnPct, maxDdPct: result.maxDdPct, missing: result.missing } });
});
app.delete('/api/backtest/promote/:key', requireAuth, requireStrategyManager, (req, res) => {
  const key = String(req.params.key || '');
  const row = db.prepare('SELECT * FROM strategy_pipeline WHERE strategy_key=?').get(key);
  if (!row) return res.status(404).json({ error: 'Staged strategy not found.' });
  if (req.user.role !== 'admin') {
    let allowed = []; try { allowed = JSON.parse(row.allowed_account_ids || '[]'); } catch {}
    allowed = allowed.filter(id => id !== req.user.id);
    const cfg = db.prepare('SELECT live_strategy_settings FROM agent_config WHERE account_id=?').get(req.user.id);
    let saved = null; try { saved = JSON.parse(cfg?.live_strategy_settings || 'null'); } catch {}
    if (saved?.[key]) { saved[key].enabled = false; db.prepare('UPDATE agent_config SET live_strategy_settings=? WHERE account_id=?').run(JSON.stringify(saved), req.user.id); }
    db.prepare('UPDATE strategy_pipeline SET live_ready=?,allowed_account_ids=?,approved_at=? WHERE strategy_key=?')
      .run(allowed.length ? 1 : 0, JSON.stringify(allowed), allowed.length ? row.approved_at : '', key);
    return res.json({ ok: true, key, accounts: allowed, liveReady: !!allowed.length, note: 'Removed from Nima Live availability; existing positions keep their exchange protection.' });
  }
  db.transaction(() => {
    for (const cfg of db.prepare('SELECT account_id,live_strategy_settings FROM agent_config').all()) {
      let saved = null; try { saved = JSON.parse(cfg.live_strategy_settings || 'null'); } catch {}
      if (saved?.[key]?.enabled === true) {
        saved[key].enabled = false;
        db.prepare('UPDATE agent_config SET live_strategy_settings=? WHERE account_id=?').run(JSON.stringify(saved), cfg.account_id);
      }
    }
    db.prepare("UPDATE strategy_pipeline SET live_ready=0,allowed_account_ids='[]',approved_at='' WHERE strategy_key=?").run(key);
  })();
  res.json({ ok: true, key, liveReady: false, note: 'New entries disabled; existing positions keep their exchange protection.' });
});
app.delete('/api/lab/stage/:id', requireAuth, requireAdmin, (req, res) => {
  const id = String(req.params.id || '');
  const row = db.prepare('SELECT * FROM strategy_pipeline WHERE variant_id=?').get(id);
  if (!row) return res.status(404).json({ error: 'Staged strategy not found.' });
  if (row.live_ready) return res.status(409).json({ error: 'Remove Live availability first.' });
  db.prepare('DELETE FROM strategy_pipeline WHERE variant_id=?').run(id);
  res.json({ ok: true, id, note: 'Removed from Backtest choices. Saved historical runs remain.' });
});
app.post('/api/lab/toggle', requireAuth, requireAdmin, (req, res) => {
  db.prepare("INSERT INTO settings (key,value) VALUES ('lab_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(req.body?.enabled ? '1' : '0');
  res.json({ ok: true, enabled: !!req.body?.enabled });
});
app.get('/api/agent/tracker', requireAuth, requireResearch, (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  res.json(ops.tracker(acc.id));
});
app.post('/api/agent/live/pause', requireAuth, requireAdmin, (req, res) => {
  const acc = agentGuard(req, res); if (!acc) return;
  ops.setPaused([acc.id], !!req.body.paused, 'paused by you in the panel');
  res.json({ ok: true, config: ensureAgentConfig(acc.id) });
});
app.get('/api/ops/status', requireAuth, requireAdmin, (req, res) => {
  const g = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value || '';
  let git = null; try { git = JSON.parse(g('last_git_sync') || 'null'); } catch {}
  const encrypted = path.join(__dirname, 'data', 'db-backup.enc');
  res.json({ lastBackup: g('last_backup'), encryptedBackupAt: fs.existsSync(encrypted) ? fs.statSync(encrypted).mtime.toISOString() : null,
    git, syncEveryMs: 6 * 3600e3, bootAt: g('running_since'), telegramCommands: !!g('global_chat_id') });
});
app.post('/api/ops/git-sync', requireAuth, requireAdmin, async (req, res) => {
  const result = await ops.gitSync();
  res.status(result.ok ? 200 : 502).json(result);
});

if (require.main === module) {
  // Safety net: a broken pipe / dropped socket (Python child, Nobitex, Telegram proxy) must not
  // take the panel down while it manages live positions. Anything else is logged and stops the
  // process as before, so real bugs are not hidden.
  const NET_ERR = new Set(['EOF', 'EPIPE', 'ECONNRESET', 'ECONNABORTED', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END', 'ETIMEDOUT']);
  process.on('uncaughtException', (e) => {
    if (NET_ERR.has(e?.code)) { console.log(`[safety] ignored ${e.code} on ${e.syscall || 'stream'} — panel keeps running`); return; }
    console.error('[fatal]', e); process.exit(1);
  });
  process.on('unhandledRejection', (e) => console.log('[warn] unhandled promise:', String(e?.message || e).slice(0, 200)));
  const syncMarginCoins = async () => {
    try {
      const j = await (await fetch(NOBITEX_BASE + '/margin/markets/list', { signal: AbortSignal.timeout(15000) })).json();
      const add = Object.keys(j?.markets || {}).map(k => k.toUpperCase()).filter(k => /USDT$/.test(k) && !agent.MARKETS.includes(k));
      if (add.length) { agent.MARKETS.push(...add); console.log('[coins] new Nobitex margin coins:', add.join(', ')); }
    } catch {}
  };
  syncMarginCoins(); setInterval(syncMarginCoins, 24 * 3600e3);
  // boot notice: tells the owner when the panel came back (and whether it had crashed)
  const prevBoot = db.prepare("SELECT value FROM settings WHERE key='running_since'").get()?.value;
  const crashed = prevBoot && db.prepare("SELECT value FROM settings WHERE key='clean_exit'").get()?.value !== '1';
  db.prepare("INSERT INTO settings (key,value) VALUES ('running_since',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(new Date().toISOString());
  db.prepare("INSERT INTO settings (key,value) VALUES ('clean_exit','0') ON CONFLICT(key) DO UPDATE SET value='0'").run();
  const cleanExit = () => { try { db.prepare("UPDATE settings SET value='1' WHERE key='clean_exit'").run(); } catch {} process.exit(0); };
  process.on('SIGINT', cleanExit); process.on('SIGTERM', cleanExit);
  setTimeout(() => sendTelegram(tgBotToken(), db.prepare("SELECT value FROM settings WHERE key='global_chat_id'").get()?.value || '',
    crashed ? `🟠 Panel restarted after a crash or power cut (last start ${prevBoot.slice(0, 16)} UTC). Open trades kept their stop/target on Nobitex; I am watching them again.`
      : '🟢 Panel started. Send /help for commands.').catch(() => {}), 20000);
  setInterval(() => ops.pollCommands(), 15000);                       // Telegram commands from the owner
  // the lab waits while a backtest / learning run downloads history (Nobitex rate limit)
  const labScan = () => (backtestChild || profilesLearning) ? Promise.resolve() : lab.scan().then(r => r && !r.skipped && (r.opened || r.closed) && console.log(`[lab] ${r.coins} coins · +${r.opened} opened · ${r.closed} closed`)).catch(e => console.log('[lab]', String(e.message || e).slice(0, 100)));
  setTimeout(labScan, 3 * 60e3); setInterval(labScan, 10 * 60e3);     // Paper Lab: all liquid coins, every signal
  setInterval(() => lab.tick().catch(() => {}), 60e3);
  setInterval(() => ops.warnForeign().catch(() => {}), 30 * 60e3);    // positions the agent did not open
  setTimeout(() => ops.warnForeign().catch(() => {}), 120e3);
  setInterval(() => ops.weeklyTick().catch(() => {}), 30 * 60e3);     // Friday weekly report
  const backup = () => ops.backupDb().then(r => r.ok && console.log('[backup]', path.basename(r.file))).catch(e => console.log('[backup] failed:', e.message));
  setTimeout(backup, 5 * 60e3); setInterval(backup, 3600e3);          // once a day (skips if today's exists)
  let gitRetryTimer = null;
  const gitSync = () => ops.gitSync().then(r => {
    console.log('[git]', r.state === 'pushed' ? `verified push ${r.head.slice(0, 8)} (${r.files} files)` : r.state === 'up-to-date' ? `remote verified at ${r.head.slice(0, 8)}` : `${r.state}: ${r.error}`);
    if (!r.ok && !gitRetryTimer) gitRetryTimer = setTimeout(() => { gitRetryTimer = null; gitSync(); }, 10 * 60e3);
    return r;
  }).catch(e => {
    console.log('[git] failed:', e.message);
    if (!gitRetryTimer) gitRetryTimer = setTimeout(() => { gitRetryTimer = null; gitSync(); }, 10 * 60e3);
  });
  setTimeout(gitSync, 2 * 60e3); setInterval(gitSync, 6 * 3600e3);   // encrypted database and code, while panel runs
  setTimeout(() => learnExitProfiles(false), 90e3);
  setInterval(() => learnExitProfiles(false), 24 * 3600e3);
  const bootAt = Date.now();
  setInterval(() => { nextCycleAt = Date.now() + CYCLE_MS; runAgentCycle('timer'); }, CYCLE_MS);
  setInterval(() => manageOpenPositions(), 60 * 1000);
  setTimeout(() => { nextCycleAt = bootAt + CYCLE_MS; runAgentCycle('boot'); }, 30000);
}

// ---------- Alerts ----------
app.get('/api/alerts', requireAuth, (req, res) => {
  const { accountId } = req.query;
  let rows;
  if (req.user.role === 'admin') {
    rows = accountId ? db.prepare('SELECT * FROM alerts WHERE account_id=? ORDER BY id DESC').all(Number(accountId))
      : db.prepare('SELECT * FROM alerts ORDER BY id DESC').all();
  } else {
    rows = db.prepare('SELECT * FROM alerts WHERE account_id=? ORDER BY id DESC').all(req.user.id);
  }
  res.json(rows);
});
app.post('/api/alerts', requireAuth, async (req, res) => {
  let { account_id, symbol, cond, price, note } = req.body || {};
  account_id = Number(account_id || req.user.id);
  if (req.user.role !== 'admin' && account_id !== req.user.id) return res.status(403).json({ error: 'No.' });
  if (!price || Number(price) <= 0) return res.status(400).json({ error: 'Write a good price.' });
  symbol = String(symbol || 'BTCIRT').toUpperCase();
  cond = cond === 'below' ? 'below' : 'above';
  const info = db.prepare('INSERT INTO alerts (account_id,symbol,cond,price,note) VALUES (?,?,?,?,?)')
    .run(account_id, symbol, cond, Number(price), String(note || ''));
  await notifyAccount(account_id, `New alert is on!\nCoin: ${symbol}\nTell me when price is ${cond} ${Number(price).toLocaleString()}.\nWe watch it for you.`);
  res.json({ ok: true, alert: db.prepare('SELECT * FROM alerts WHERE id=?').get(info.lastInsertRowid) });
});
app.put('/api/alerts/:id', requireAuth, (req, res) => {
  const a = db.prepare('SELECT * FROM alerts WHERE id=?').get(Number(req.params.id));
  if (!a) return res.status(404).json({ error: 'No alert.' });
  if (req.user.role !== 'admin' && a.account_id !== req.user.id) return res.status(403).json({ error: 'No.' });
  const { symbol, cond, price, note, is_active } = req.body || {};
  db.prepare('UPDATE alerts SET symbol=?,cond=?,price=?,note=?,is_active=?,is_triggered=0 WHERE id=?').run(
    String(symbol ?? a.symbol).toUpperCase(), cond ?? a.cond, Number(price ?? a.price), String(note ?? a.note),
    typeof is_active !== 'undefined' ? (is_active ? 1 : 0) : a.is_active, a.id);
  res.json({ ok: true, alert: db.prepare('SELECT * FROM alerts WHERE id=?').get(a.id) });
});
app.delete('/api/alerts/:id', requireAuth, (req, res) => {
  const a = db.prepare('SELECT * FROM alerts WHERE id=?').get(Number(req.params.id));
  if (!a) return res.status(404).json({ error: 'No alert.' });
  if (req.user.role !== 'admin' && a.account_id !== req.user.id) return res.status(403).json({ error: 'No.' });
  db.prepare('DELETE FROM alerts WHERE id=?').run(a.id);
  res.json({ ok: true });
});

// ---------- Missions (placeholder ready for your future info) ----------
app.get('/api/missions', requireAuth, (req, res) => {
  const { accountId } = req.query;
  let rows;
  if (req.user.role === 'admin') {
    rows = accountId ? db.prepare('SELECT * FROM missions WHERE account_id=? OR account_id IS NULL ORDER BY id DESC').all(Number(accountId))
      : db.prepare('SELECT * FROM missions ORDER BY id DESC').all();
  } else {
    rows = db.prepare('SELECT * FROM missions WHERE (account_id=? OR account_id IS NULL) ORDER BY id DESC').all(req.user.id);
  }
  res.json(rows);
});
app.post('/api/missions', requireAuth, requireAdmin, async (req, res) => {
  const { title, description, status, account_id, due_date } = req.body || {};
  if (!title) return res.status(400).json({ error: 'Write a title.' });
  const info = db.prepare('INSERT INTO missions (title,description,status,account_id,due_date) VALUES (?,?,?,?,?)')
    .run(String(title), String(description || ''), String(status || 'todo'), account_id ? Number(account_id) : null, String(due_date || ''));
  const m = db.prepare('SELECT * FROM missions WHERE id=?').get(info.lastInsertRowid);
  if (m.account_id) await notifyAccount(m.account_id, `New mission for you: "${m.title}". Open Missions page to see. Good luck!`);
  res.json({ ok: true, mission: m });
});
app.put('/api/missions/:id', requireAuth, requireAdmin, (req, res) => {
  const m = db.prepare('SELECT * FROM missions WHERE id=?').get(Number(req.params.id));
  if (!m) return res.status(404).json({ error: 'No mission.' });
  const { title, description, status, account_id, due_date } = req.body || {};
  db.prepare('UPDATE missions SET title=?,description=?,status=?,account_id=?,due_date=? WHERE id=?').run(
    String(title ?? m.title), String(description ?? m.description), String(status ?? m.status),
    typeof account_id !== 'undefined' ? (account_id ? Number(account_id) : null) : m.account_id,
    String(due_date ?? m.due_date), m.id);
  res.json({ ok: true, mission: db.prepare('SELECT * FROM missions WHERE id=?').get(m.id) });
});
app.delete('/api/missions/:id', requireAuth, requireAdmin, (req, res) => {
  db.prepare('DELETE FROM missions WHERE id=?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---------- Notifications + settings ----------
app.get('/api/notifications', requireAuth, (req, res) => {
  const rows = req.user.role === 'admin'
    ? db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 100').all()
    : db.prepare('SELECT * FROM notifications WHERE account_id=? ORDER BY id DESC LIMIT 100').all(req.user.id);
  res.json(rows);
});
app.get('/api/settings', requireAuth, requireAdmin, (req, res) => {
  res.json({ ...Object.fromEntries(db.prepare('SELECT * FROM settings').all().map(s => [s.key, s.value])), all_markets: agent.MARKETS, core_markets: agent.CORE_MARKETS });
});
app.put('/api/settings', requireAuth, requireAdmin, (req, res) => {
  if (Object.keys(req.body || {}).some(k => k === 'agent_watchlist' || k === 'agent_backtest_coins' || k === 'agent_backtest_coin_after'))
    return res.status(400).json({ error: 'Manage coins through the Backtest → Live coin pipeline.' });
  for (const [k, v] of Object.entries(req.body || {})) {
    db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v ?? ''));
  }
  res.json({ ok: true });
});

// ---------- Alert checker (every 45s, real prices) ----------
async function checkAlerts() {
  try {
    const actives = db.prepare('SELECT * FROM alerts WHERE is_active=1 AND is_triggered=0').all();
    if (!actives.length) return;
    const bySym = {};
    for (const a of actives) (bySym[a.symbol] = bySym[a.symbol] || []).push(a);
    for (const [symbol, list] of Object.entries(bySym)) {
      // symbol like BTCIRT -> src BTC dst rls | BTCUSDT -> src BTC dst usdt
      const m = symbol.match(/^([A-Z]+)(IRT|USDT)$/);
      if (!m) continue;
      const src = m[1];
      const dst = m[2] === 'IRT' ? 'rls' : 'usdt';
      let lastTrade = null;
      try { const s = await marketStat(src, dst); lastTrade = { px: s.px }; } catch {}
      if (!lastTrade) continue;
      for (const a of list) {
        const hit = (a.cond === 'above' && lastTrade.px >= a.price) || (a.cond === 'below' && lastTrade.px <= a.price);
        if (hit) {
          db.prepare('UPDATE alerts SET is_triggered=1 WHERE id=?').run(a.id);
          await notifyAccount(a.account_id, `Alert! ${a.symbol} price is now ${Math.round(lastTrade.px).toLocaleString()}.\nYour rule: ${a.cond} ${Number(a.price).toLocaleString()}.\n${a.note || 'Good time to check!'}`);
        }
      }
    }
  } catch (e) { console.log('[alerts]', e.message); }
}
if (require.main === module) {
  setInterval(checkAlerts, 45000);
  setTimeout(linkTelegramUser, 3000);
  setInterval(linkTelegramUser, 60000); // until the owner's chat is known (cheap afterwards)
}

// ---------- Static ----------
app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  if (req.method !== 'GET') return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`\n  Nobitex Panel is ON  ->  http://localhost:${PORT}`);
    if (!process.env.ADMIN_PASS || process.env.ADMIN_PASS === 'admin123' || !process.env.JWT_SECRET || /change-me|super-secret/i.test(process.env.JWT_SECRET))
      console.log('  ⚠ SECURITY: change ADMIN_PASS and JWT_SECRET in .env (defaults are public) — this panel controls real money.\n');
  });
}

// Exposed for integration tests (require('./server.js')) — no listen, no timers.
module.exports = { app, db, ops, lab, applyThresholds, logActivity, shortGuard, shortStats, liveShortsOn, authedGet, chooseExit, learnExitProfiles, runBacktestChild, liveLev, liveStrategySettings, enabledLiveStrategies, strategyLeverage, liquidityCheck, liveStrategy, noteNobitexHealth, btcContext, mapLimit, tgCall, sendTelegram, linkTelegramUser, notifyAccount, marginMarket, delegationLimits, openLiveMargin, manageLiveMargin, marginWallet, liveTargetUsdt, liveMaxPositions, marketRules, toStep, getOpenListMarket, cycleAccount, openPaper, managePaper, manageOpenPositions, freshSetup, tookBar, getBrain, ensureAgentConfig, getOpenPos, getOpenList, trainBrain, labeledTrades, lessonKey, fetchLiveWallets, freeUsdt };
