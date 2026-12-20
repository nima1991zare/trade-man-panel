/**
 * Trade Man operations (wired up by server.js):
 *  - kill switch: pause NEW live trades at -30% from the live equity peak
 *  - warning about Nobitex margin positions the agent did not open (no stop from us)
 *  - Telegram commands from the owner: /status /pause /resume /close /report /help
 *  - daily database backup (SQLite online backup, never blocks the panel)
 *  - live vs backtest tracker + weekly Telegram report
 *  - every 6h: push an encrypted online database snapshot and code to GitHub
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile } = require('child_process');

const KILL_DD = 0.30;                 // pause new live trades at -30% from the peak (user's choice)
const BACKUP_KEEP = 14;               // daily backups kept
const GIT_EVERY_MS = 6 * 3600e3;      // data + code push to GitHub every 6h

module.exports = function makeOps(ctx) {
  const { db, agent, tgCall, tgBotToken, sendTelegram, marginWallet, positionStatus, cancelOrders,
    marketClosePosition, liveLev, liveStrategy, ensureAgentConfig, hasAnyAuth, authedGet, getBrain, num } = ctx;
  const ROOT = ctx.root || __dirname;
  const setting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
  const setSetting = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
  const adminChat = () => setting('global_chat_id') || '';
  const sendAdmin = (text) => sendTelegram(tgBotToken(), adminChat(), text);
  const r2 = (x) => (Number(x) || 0).toFixed(2);
  const liveAccounts = () => db.prepare(`SELECT a.* FROM accounts a JOIN agent_config c ON c.account_id=a.id
    WHERE a.is_active=1 AND c.live_enabled=1`).all();
  const openLive = (accId) => db.prepare("SELECT * FROM agent_positions WHERE account_id=? AND mode='live' AND status='open' AND wallet='margin'").all(accId);

  // ---------- kill switch ----------
  // equity = margin wallet total (incl. collateral in use) + unrealized P&L of OUR open positions.
  // If a position's status can't be read, skip the check this time (never pause on missing data).
  async function liveEquity(acc, W) {
    let eq = num(W.balance);
    for (const p of openLive(acc.id)) {
      if (!p.exch_pos_id) return null;
      const P = await positionStatus(acc, p.exch_pos_id);
      if (!P) return null;
      if (!P.status || P.status === 'Open') eq += num(P.unrealizedPNL);
    }
    return eq;
  }
  async function killSwitch(acc, cfg, W) {
    if (cfg.live_paused) return { paused: true, why: `paused${cfg.live_paused_why ? ' — ' + cfg.live_paused_why : ''}` };
    const eq = await liveEquity(acc, W);
    if (eq == null || !(eq > 0)) return { paused: false };
    const peak = Math.max(Number(cfg.live_peak) || 0, eq);
    if (peak !== Number(cfg.live_peak)) db.prepare('UPDATE agent_config SET live_peak=? WHERE account_id=?').run(peak, acc.id);
    const dd = 1 - eq / peak;
    if (dd >= KILL_DD) {
      const why = `kill switch: live equity ${r2(eq)} USDT is −${(dd * 100).toFixed(0)}% from its peak ${r2(peak)}`;
      db.prepare("UPDATE agent_config SET live_paused=1, live_paused_why=?, live_paused_at=datetime('now') WHERE account_id=?").run(why, acc.id);
      await sendAdmin(`⛔ ${acc.name}: ${why}.\nNEW live trades are PAUSED. An open trade keeps its stop/target on Nobitex.\nThe 3-year test's worst drop was −28%, so check what happened (also: did you withdraw money?).\nSend /resume to trade again (the peak restarts from now).`);
      return { paused: true, why };
    }
    return { paused: false, dd };
  }
  function setPaused(accIds, paused, why) {
    for (const id of accIds) {
      if (paused) db.prepare("UPDATE agent_config SET live_paused=1, live_paused_why=?, live_paused_at=datetime('now') WHERE account_id=?").run(why, id);
      else db.prepare("UPDATE agent_config SET live_paused=0, live_paused_why='', live_peak=0 WHERE account_id=?").run(id); // peak restarts
    }
  }

  // ---------- positions on Nobitex the agent did not open ----------
  async function foreignPositions(acc) {
    const j = await authedGet(acc, '/positions/list?status=active');
    const ours = new Set(db.prepare("SELECT exch_pos_id FROM agent_positions WHERE account_id=? AND exch_pos_id IS NOT NULL").all(acc.id).map(r => String(r.exch_pos_id)));
    return (j?.positions || []).filter(p => !ours.has(String(p.id)));
  }
  async function warnForeign() {
    for (const acc of liveAccounts()) {
      if (!hasAnyAuth(acc)) continue;
      try {
        const warned = new Set(String(setting('warned_pos_' + acc.id) || '').split(',').filter(Boolean));
        for (const p of await foreignPositions(acc)) {
          if (warned.has(String(p.id))) continue;
          warned.add(String(p.id));
          await sendAdmin(`⚠ ${acc.name}: a margin position the agent did NOT open is on Nobitex: ${String(p.srcCurrency).toUpperCase()} ${p.side} x${p.leverage} (#${p.id}), entry ${p.entryPrice}, liquidation ${p.liquidationPrice || '–'}.\nThe agent does not manage it (no stop/target from me) and it blocks margin money, so the agent may not be able to trade. Close it or protect it on Nobitex.`);
        }
        setSetting('warned_pos_' + acc.id, [...warned].slice(-50).join(','));
      } catch {}
    }
  }

  // ---------- live vs backtest tracker ----------
  function stats(accId, mode) {
    const rows = db.prepare(`SELECT * FROM agent_positions WHERE account_id=? AND mode=? AND status='closed'
      AND close_reason NOT IN ('reset','retired-strategy','no-protection','not-filled') ORDER BY closed_at`).all(accId, mode);
    const R = rows.map(r => { const risk = Number(r.risk_dist) * Number(r.size_btc); return risk > 0 ? Number(r.pnl_usdt) / risk : 0; });
    const slip = rows.filter(r => r.signal_px > 0).map(r => (r.entry_price / r.signal_px - 1) * 100);
    const n = rows.length;
    return { n, wins: R.filter(x => x > 0).length, winRate: n ? R.filter(x => x > 0).length / n * 100 : null,
      avgR: n ? R.reduce((s, x) => s + x, 0) / n : null, pnl: rows.reduce((s, r) => s + Number(r.pnl_usdt || 0), 0),
      slipPct: slip.length ? slip.reduce((s, x) => s + x, 0) / slip.length : null };
  }
  function expected() {
    const row = db.prepare("SELECT * FROM backtests WHERE status='done' ORDER BY id DESC LIMIT 1").get();
    let r = null; try { r = row && JSON.parse(row.result_json); } catch {}
    return r ? { winRate: r.winRate, avgR: r.avgR, n: r.n, days: r.days, at: row.finished_at } : { winRate: 89, avgR: 0.07, n: 141, days: 1100, at: 'built-in 3y test' };
  }
  function tracker(accId) {
    const live = stats(accId, 'live'), paper = stats(accId, 'paper'), exp = expected();
    const judge = (s) => {
      if (s.n < 10) return `too few trades to judge (${s.n}/10)`;
      if (s.avgR < 0 || s.winRate < exp.winRate - 15) return `WORSE than the backtest (${s.winRate.toFixed(0)}% vs ${exp.winRate.toFixed(0)}% wins, ${s.avgR.toFixed(2)}R vs ${exp.avgR.toFixed(2)}R per trade)`;
      return `in line with the backtest (${s.winRate.toFixed(0)}% vs ${exp.winRate.toFixed(0)}% wins)`;
    };
    return { live, paper, expected: exp, liveVerdict: judge(live), paperVerdict: judge(paper) };
  }

  // ---------- weekly report ----------
  function week(accId, mode) {
    const rows = db.prepare(`SELECT * FROM agent_positions WHERE account_id=? AND mode=? AND status='closed' AND closed_at >= datetime('now','-7 days')
      AND close_reason NOT IN ('reset','retired-strategy')`).all(accId, mode);
    return { n: rows.length, wins: rows.filter(r => r.pnl_usdt > 0).length, pnl: rows.reduce((s, r) => s + Number(r.pnl_usdt || 0), 0) };
  }
  async function reportText() {
    const lines = ['📊 Trade Man weekly report'];
    for (const acc of db.prepare('SELECT * FROM accounts WHERE is_active=1').all()) {
      const cfg = ensureAgentConfig(acc.id);
      const L = week(acc.id, 'live'), P = week(acc.id, 'paper');
      if (!cfg.live_enabled && !P.n) continue;
      let wallet = '';
      if (cfg.live_enabled && hasAnyAuth(acc)) { try { const W = await marginWallet(acc); wallet = ` · margin wallet ${r2(W.balance)} USDT`; } catch {} }
      const T = tracker(acc.id);
      lines.push(`\n${acc.name}${cfg.live_enabled ? ` — LIVE ${cfg.live_paused ? 'PAUSED' : 'on'} (${liveStrategy(cfg)}, ${liveLev(cfg)}x)` : ''}${wallet}`,
        `• Live 7 days: ${L.n} trades, ${L.wins} wins, ${L.pnl >= 0 ? '+' : ''}${r2(L.pnl)} USDT`,
        `• Paper 7 days: ${P.n} trades, ${P.wins} wins, ${P.pnl >= 0 ? '+' : ''}${r2(P.pnl)} USDT`,
        `• Live vs backtest: ${T.liveVerdict}` + (T.live.slipPct != null ? ` · avg entry slippage ${T.live.slipPct.toFixed(2)}%` : ''));
    }
    const b = getBrain('dip');
    lines.push(`\n🧠 Trade Man: ${b.n || 0} lessons · ${b.ready ? 'beats the base rate — may block weak setups' : 'watch-only (not yet better than a base rate)'}`);
    if (api.getLab) lines.push('', labText(api.getLab()));
    return lines.join('\n');
  }
  async function weeklyTick() {
    const now = new Date();
    const key = `${now.getUTCFullYear()}-W${Math.floor((now - new Date(Date.UTC(now.getUTCFullYear(), 0, 1))) / (7 * 86400e3))}`;
    if (now.getDay() !== 5 || now.getHours() < 9 || setting('weekly_sent') === key) return; // Fridays 09:00 local (Iran weekend)
    setSetting('weekly_sent', key);
    await sendAdmin(await reportText());
  }

  // ---------- daily DB backup (online, page-by-page: the panel keeps running) ----------
  async function backupDb() {
    const dir = path.join(ROOT, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const file = path.join(dir, `nobitex-panel-${day}.db`);
    if (fs.existsSync(file)) return { skipped: true, file };
    await db.backup(file, { progress: () => 50 }); // 50 pages per step, yields between steps
    const old = fs.readdirSync(dir).filter(f => /^nobitex-panel-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - BACKUP_KEEP))) fs.unlinkSync(path.join(dir, f));
    setSetting('last_backup', new Date().toISOString());
    return { ok: true, file, kept: Math.min(old.length, BACKUP_KEEP) };
  }

  // ---------- local readable export + encrypted Git backup every 6h ----------
  const SECRET_KEY = /token|secret|pass|key|chat|cookie|session|auth|user/i;
  function exportData() {
    const dir = path.join(ROOT, 'data');
    fs.mkdirSync(dir, { recursive: true });
    const w = (f, v) => fs.writeFileSync(path.join(dir, f), JSON.stringify(v, null, 1) + '\n');
    w('trades.json', db.prepare(`SELECT id, account_id, mode, market, side, strategy, leverage, entry_price, signal_px, sl, tp2, size_btc,
      opened_at, closed_at, status, close_reason, pnl_usdt, ml_pwin FROM agent_positions ORDER BY id`).all());
    w('brains.json', db.prepare('SELECT key, weights, scaler, n, mean_r, avg_win_r, avg_loss_r, skill, version, feat_ver, updated_at FROM agent_brain').all());
    w('lessons.json', db.prepare('SELECT key, feat_json, y, r, t, source, feat_ver, strategy FROM agent_lessons WHERE feat_ver=? ORDER BY t').all(agent.ML_FEAT_VER));
    w('learn-log.json', db.prepare('SELECT * FROM agent_learn_log ORDER BY id DESC LIMIT 200').all());
    const bt = db.prepare("SELECT id, finished_at, result_json FROM backtests WHERE status='done' ORDER BY id DESC LIMIT 1").get();
    let btr = null; try { btr = bt && JSON.parse(bt.result_json); if (btr) { delete btr.curve; delete btr.lessons; } } catch {}
    w('backtest-latest.json', btr ? { id: bt.id, finishedAt: bt.finished_at, ...btr } : null);
    w('settings.json', Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().filter(s => !SECRET_KEY.test(s.key) && !/^warned_pos_/.test(s.key)).map(s => [s.key, s.value])));
    if (api.getLab) w('lab-trades.json', db.prepare('SELECT id, variant, market, setup, profile, signal_bar, entry, tp, sl, opened_at, closed_at, status, out, pct, ml_p FROM lab_trades ORDER BY id').all());
    w('tracker.json', db.prepare('SELECT id FROM accounts WHERE is_active=1').all().map(a => ({ account_id: a.id, ...tracker(a.id) })));
    return dir;
  }
  async function encryptedDbBackup() {
    const keyHex = String(process.env.GIT_BACKUP_KEY || '').trim();
    if (!/^[0-9a-f]{64}$/i.test(keyHex)) throw new Error('GIT_BACKUP_KEY is missing or invalid (needs 64 hex characters in .env).');
    const dir = path.join(ROOT, 'data');
    fs.mkdirSync(dir, { recursive: true });
    const tempDb = path.join(dir, `.git-sync-${process.pid}.db`);
    const tempOut = path.join(dir, `.git-sync-${process.pid}.enc`);
    const dest = path.join(dir, 'db-backup.enc');
    try {
      await db.backup(tempDb, { progress: () => 50 });
      const zipped = zlib.gzipSync(fs.readFileSync(tempDb), { level: 9 });
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv);
      const encrypted = Buffer.concat([cipher.update(zipped), cipher.final()]);
      fs.writeFileSync(tempOut, Buffer.concat([Buffer.from('NXDB1'), iv, cipher.getAuthTag(), encrypted]));
      fs.renameSync(tempOut, dest);
      return { file: dest, bytes: fs.statSync(dest).size };
    } finally {
      for (const f of [tempDb, tempOut]) if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  }
  const gitRun = (args, env) => {
    // A background process must never open Git's interactive credential prompt.
    // On Windows, use Credential Manager directly; a stale `gh` helper can fail
    // after resume and otherwise falls back to /dev/tty, which the panel has not got.
    const safeEnv = { ...env, GIT_TERMINAL_PROMPT: '0' };
    const safeArgs = process.platform === 'win32'
      ? ['-c', 'credential.helper=', '-c', 'credential.helper=manager', ...args]
      : args;
    return new Promise((resolve) => execFile('git', safeArgs, { cwd: ROOT, timeout: 120000, windowsHide: true, env: safeEnv },
    (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || err?.message || '').trim() })));
  };
  async function git(args) {
    let result = await gitRun(args, process.env);
    const direct = { ...process.env };
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete direct[key];
    if (!result.ok && /127\.0\.0\.1.*10808/.test(result.err)) {
      result = await gitRun(args, direct);
    }
    if (!result.ok && /SSL_ERROR_SYSCALL|connection reset|Could not resolve host|Failed to connect/i.test(result.err)
      && ['push', 'ls-remote', 'fetch'].includes(args[0])) {
      await new Promise(resolve => setTimeout(resolve, 900));
      result = await gitRun(args, direct);
    }
    if (!result.ok && /Resource temporarily unavailable|\/dev\/tty|failed to execute prompt script/i.test(result.err)
      && ['push', 'ls-remote', 'fetch'].includes(args[0])) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      result = await gitRun(args, direct);
    }
    return result;
  }
  // never let a database, .env or backup into git, whatever .gitignore says
  const FORBIDDEN = /(^|\/)\.env(?:\..*)?$|\.db(-wal|-shm)?$|(^|\/)backups\/|\.sqlite$|\.pem$|\.key$/i;
  let gitSyncBusy = false;
  async function gitSync() {
    if (gitSyncBusy) return { ok: false, state: 'busy', error: 'Git sync is already running.' };
    gitSyncBusy = true;
    const at = new Date().toISOString();
    let files = 0;
    const finish = (state, error = '', head = '') => {
      const result = { at, ok: state === 'pushed' || state === 'up-to-date', state, files, head, error: String(error).slice(0, 300) };
      setSetting('last_git_sync', JSON.stringify(result));
      return result;
    };
    try {
      if (!fs.existsSync(path.join(ROOT, '.git'))) return finish('failed', 'Not a Git repository.');
      exportData();
      await encryptedDbBackup();
      // Earlier versions tracked readable data/ JSON despite .gitignore. Stop publishing it.
      const trackedData = await git(['ls-files', '--', 'data']);
      if (!trackedData.ok) return finish('failed', 'Cannot inspect tracked data: ' + trackedData.err);
      const readable = trackedData.out.split('\n').filter(f => f && f !== 'data/db-backup.enc');
      if (readable.length) {
        const untrack = await git(['rm', '--cached', '-q', '--', ...readable]);
        if (!untrack.ok) return finish('failed', 'Cannot untrack readable data: ' + untrack.err);
      }
      const add = await git(['add', '-A']);
      if (!add.ok) return finish('failed', 'Git stage failed: ' + add.err);
      // data/ stays ignored so raw readable exports never reach GitHub.
      const addEncrypted = await git(['add', '-f', '--', 'data/db-backup.enc']);
      if (!addEncrypted.ok) return finish('failed', 'Encrypted backup stage failed: ' + addEncrypted.err);
      const diff = await git(['diff', '--cached', '--name-only']);
      if (!diff.ok) return finish('failed', 'Git staged-file check failed: ' + diff.err);
      const staged = diff.out.split('\n').filter(Boolean);
      files = staged.length;
      const bad = staged.filter(f => f !== '.env.example' && FORBIDDEN.test(f));
      if (bad.length) {
        await git(['reset', '-q', '--', ...bad]);
        await sendAdmin(`⚠ Git sync stopped: these files must never go to GitHub: ${bad.join(', ')}. Nothing was pushed.`);
        return finish('failed', 'Forbidden files staged: ' + bad.join(', '));
      }
      if (files) {
        // Use the repository's configured identity, including its GitHub noreply email.
        const c = await git(['commit', '-q', '-m', `auto: data + code sync ${at.slice(0, 16)}Z`]);
        if (!c.ok) return finish('failed', 'Git commit failed: ' + c.err);
      }
      const branch = await git(['branch', '--show-current']);
      if (!branch.ok || !branch.out) return finish('failed', 'No current Git branch.');
      const head = await git(['rev-parse', 'HEAD']);
      if (!head.ok) return finish('failed', 'Cannot read local commit: ' + head.err);
      const push = await git(['push', '-q', 'origin', `HEAD:refs/heads/${branch.out}`]);
      if (!push.ok) return finish('failed', 'Git push failed: ' + push.err, head.out);
      const remote = await git(['ls-remote', 'origin', `refs/heads/${branch.out}`]);
      if (!remote.ok) return finish('unverified', 'Push returned success, but remote verification failed: ' + remote.err, head.out);
      const remoteHead = remote.out.split(/\s+/)[0];
      if (remoteHead !== head.out) return finish('unverified', 'Remote branch does not match local commit.', head.out);
      return finish(files ? 'pushed' : 'up-to-date', '', head.out);
    } catch (e) {
      return finish('failed', e.message || String(e));
    } finally { gitSyncBusy = false; }
  }

  // ---------- Telegram commands (owner only) ----------
  let closeConfirm = 0;
  async function statusText() {
    const lines = ['📟 Trade Man status'];
    for (const acc of db.prepare('SELECT * FROM accounts WHERE is_active=1').all()) {
      const cfg = ensureAgentConfig(acc.id);
      if (!cfg.live_enabled) continue;
      let w = 'wallet ?';
      try { const W = await marginWallet(acc); w = `margin ${r2(W.balance)} USDT (${r2(W.active)} free)`; } catch {}
      lines.push(`\n${acc.name}: LIVE ${cfg.live_paused ? '⏸ PAUSED' : '▶ on'} · ${liveStrategy(cfg)} ${liveLev(cfg)}x · ${w} · peak ${r2(cfg.live_peak)}`);
      for (const p of openLive(acc.id)) {
        const P = p.exch_pos_id ? await positionStatus(acc, p.exch_pos_id) : null;
        lines.push(`• ${p.market} entry ${p.entry_price} · target ${p.tp2} · stop ${p.sl} · P&L ${P ? r2(P.unrealizedPNL) : '?'} USDT · opened ${p.opened_at} UTC`);
      }
      if (!openLive(acc.id).length) lines.push('• no open trade');
    }
    if (lines.length === 1) lines.push('No account has LIVE on.');
    return lines.join('\n');
  }
  async function closeAll() {
    const out = [];
    const accounts = db.prepare(`SELECT DISTINCT a.* FROM accounts a JOIN agent_positions p ON p.account_id=a.id
      WHERE p.mode='live' AND p.status='open' AND p.wallet='margin'`).all();
    setPaused(accounts.map(a => a.id), true, 'paused after emergency close command');
    for (const acc of accounts) for (const p of openLive(acc.id)) {
      if (!p.exch_pos_id) { out.push(`${p.market}: not listed on Nobitex yet — try again in a minute`); continue; }
      const P = await positionStatus(acc, p.exch_pos_id);
      if (!P || (P.status && P.status !== 'Open')) { out.push(`${p.market}: already closed`); continue; }
      const ids = String(p.oco_ids || '').split(',').filter(Boolean);
      const canceled = ids.length ? await cancelOrders(acc, ids.slice(0, 1)) : true;
      if (canceled && ids.length) db.prepare("UPDATE agent_positions SET oco_ids='' WHERE id=?").run(p.id);
      const c = await marketClosePosition(acc, p.exch_pos_id, P.liability);
      if (c.ok) db.prepare("UPDATE agent_positions SET close_reason='manual-close' WHERE id=?").run(p.id);
      out.push(`${p.market}: ${c.ok ? 'market close sent ✓' : 'FAILED — ' + c.error + ' (close it on Nobitex!)'}${canceled ? '' : ' · OCO cancellation failed — check it on Nobitex'}`);
    }
    return out.length ? out.join('\n') : 'No open live trade.';
  }
  async function handle(text) {
    const cmd = String(text || '').trim().split(/\s+/);
    const c = cmd[0].toLowerCase().replace(/@\w+$/, '');
    const ids = liveAccounts().map(a => a.id);
    if (c === '/status') return statusText();
    if (c === '/pause') { setPaused(ids, true, 'paused by you on Telegram'); return `⏸ NEW live trades paused (${ids.length} account). Open trades keep their stop/target on Nobitex. /resume to continue.`; }
    if (c === '/resume') { setPaused(db.prepare('SELECT account_id FROM agent_config WHERE live_paused=1').all().map(r => r.account_id), false); return '▶ Live trading resumed. The kill-switch peak restarts from the current wallet.'; }
    if (c === '/report') return reportText();
    if (c === '/lab') return api.getLab ? labText(api.getLab()) : 'Paper Lab not running.';
    if (c === '/close') {
      if ((cmd[1] || '').toUpperCase() === 'YES' && Date.now() - closeConfirm < 120e3) { closeConfirm = 0; return '🛑 Emergency close:\n' + await closeAll(); }
      closeConfirm = Date.now();
      const n = db.prepare("SELECT COUNT(*) AS n FROM agent_positions WHERE mode='live' AND status='open' AND wallet='margin'").get().n;
      return n ? `This closes ${n} live position(s) AT MARKET now. Send "/close YES" within 2 minutes to confirm.` : 'No open live trade.';
    }
    return 'Commands:\n/lab — Paper Lab scoreboard\n/status — wallet, open trade, pause state\n/pause — stop NEW live trades\n/resume — trade again (resets the kill-switch peak)\n/close — emergency close all live trades at market (asks to confirm)\n/report — the weekly report now';
  }
  let polling = false;
  async function pollCommands() {
    const token = tgBotToken(), chat = adminChat();
    const owner = String(setting('telegram_username') || '').replace(/^@/, '').toLowerCase();
    if (polling || !token || !chat) return;
    polling = true;
    try {
      const offset = Number(setting('tg_offset') || 0);
      const up = await tgCall(token, 'getUpdates', { offset, limit: 20, timeout: 0, allowed_updates: ['message'] });
      for (const u of up.result || []) {
        setSetting('tg_offset', u.update_id + 1);
        const m = u.message;
        if (!m || !m.text || !m.text.startsWith('/')) continue;
        // owner only: the linked chat AND (when set) the owner's username
        if (String(m.chat?.id) !== String(chat) || (owner && String(m.from?.username || '').toLowerCase() !== owner)) continue;
        let reply;
        try { reply = await handle(m.text); } catch (e) { reply = 'Error: ' + String(e.message || e).slice(0, 150); }
        await sendTelegram(token, chat, reply);
      }
    } catch {} finally { polling = false; }
  }

  function labText(lab) {
    const S = lab.scoreboard();
    const top = S.variants.map(v => `• ${v.label}: ${v.n} trades${v.n ? `, ${v.winRate.toFixed(0)}% wins, ${v.avgPct >= 0 ? '+' : ''}${v.avgPct.toFixed(2)}%/trade` : ''} — ${v.verdict}`);
    return ['🧪 Paper Lab (virtual money, every signal on all liquid coins)', ...top,
      `🧠 Brain on lab trades: ${S.brain.n} guesses, ${S.brain.proven ? 'PROVEN better than plain guessing' : `not proven yet (skill ${S.brain.skill.toFixed(3)})`}`].join('\n');
  }
  const api = { killSwitch, setPaused, warnForeign, foreignPositions, tracker, reportText, weeklyTick, backupDb, encryptedDbBackup, exportData, gitSync, handle, pollCommands, KILL_DD, labText };
  return api;
};
