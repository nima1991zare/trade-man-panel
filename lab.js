/**
 * Paper Lab — virtual money only, never touches Nobitex orders.
 *  - Takes EVERY dip signal on all liquid Nobitex USDT margin coins (not just the watchlist),
 *    for several strategy VARIANTS side by side (the live rules + small changes).
 *  - Each closed lab trade becomes a REAL forward lesson for Trade Man (source='lab').
 *  - Before each trade it records the brain's win guess, so the brain can prove (or not) that
 *    it beats a plain base rate on trades it never saw.
 *  - Scoreboard: a variant counts as "clearly better" only after 50+ trades and a lead of more
 *    than 2 standard errors over the live rules. Promotion to live needs the owner's click.
 * Wired up by server.js (scan every 10 min, price check every minute).
 */
const FEE = 0.0013;            // Nobitex taker fee per side (lab = 1x, no margin fee)
const MIN_TRADES = 50;          // a variant needs this many closed trades before it can be "clearly better"
const MIN_VOL = 10000;          // lab coins: 24h volume >= 10k USDT (same as the live market check)
const MR15 = Object.freeze({ bbPeriod: 20, bbStdDev: 2, rsiPeriod: 14, rsiMax: 30,
  adxPeriod: 14, adxMax: 50, emaPeriod: 200, tpPct: 0.02, slPct: 0.05, maxBars: 32 });
const GRID15 = Object.freeze({ emaPeriod: 200, spacingAtr: 0.5, maxLevels: 20, capitalFraction: 0.02,
  takeProfitPct: 0.004, catastrophicStop: -0.25, portfolioStop: 0.25 });

// Fixed variants. 'base' always follows the CURRENT live rules (it changes after a promotion).
const VARIANTS = [
  { id: 'base', label: 'Live rules now' },
  { id: 't30', label: 'Trend Dip RSI < 30', trend: 30 },
  { id: 't36', label: 'Trend Dip RSI < 36', trend: 36 },
  { id: 'p12', label: 'Panic Dip RSI < 12', panic: 12 },
  { id: 'p18', label: 'Panic Dip RSI < 18', panic: 18 },
  { id: 'nopanic', label: 'No Panic Dip', panic: 0 },
  { id: 'bal', label: 'Exit TP 1.5 / SL 3', profile: 'dip_bal' },
  { id: 'wide', label: 'Exit TP 2 / SL 3', profile: 'dip_wide' },
  // separate SHORT track (not a version of the long rules, never promoted): Rally Short with BTC filter
  { id: 'short', label: 'Rally Short (separate, shorts)', short: true },
  // separate DOWNTREND long track: 85-91% wins in tests but lost money in the 2026 downtrend year,
  // so it only runs here (virtual money) until it proves itself on real prices
  { id: 'downdip', label: 'Down Dip RSI < 22 + BTC down (separate, TP 0.7 / SL 4, 12h)', downdip: true },
  { id: 'mr15', label: '15m Regime Mean Reversion (BB + RSI + ADX + EMA200)', meanReversion15: true },
  { id: 'grid15', label: '15m Regime ATR Grid (0.5 ATR · TP 0.4% · 20 levels)', grid15: true },
];
const DOWNDIP = { rsiMax: 22, tpAtr: 0.7, slAtr: 4, maxBars: 12 };

module.exports = function makeLab(ctx) {
  const { db, agent, getBrain, sendAdmin } = ctx;
  const fetchCandles = ctx.fetchCandles || ((m) => agent.fetchLongCandles(m, 3000));
  const fifteenCache = new Map();
  const fetch15m = ctx.fetch15m || (async (market) => {
    const hit = fifteenCache.get(market);
    if (hit && now() - hit.at < 60000) return hit.candles;
    const to = Math.floor(now() / 1000), from = to - 500 * 15 * 60;
    const r = await fetch(`${process.env.NOBITEX_BASE || 'https://apiv2.nobitex.ir'}/market/udf/history?symbol=${market}&resolution=15&from=${from}&to=${to}`,
      { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`Nobitex 15m HTTP ${r.status}`);
    const j = await r.json();
    if (j?.s !== 'ok' || !Array.isArray(j.t)) throw new Error('No Nobitex 15m candles');
    const candles = j.t.map((t, i) => ({ t: t * 1000, o: +j.o[i], h: +j.h[i], l: +j.l[i], c: +j.c[i], v: +(j.v?.[i] || 0) }));
    fifteenCache.set(market, { at: now(), candles });
    return candles;
  });
  const fetchStats = ctx.fetchStats || (async () => (await (await fetch((process.env.NOBITEX_BASE || 'https://apiv2.nobitex.ir') + '/market/stats?dstCurrency=usdt', { signal: AbortSignal.timeout(20000) })).json()).stats || {});
  const now = ctx.now || (() => Date.now());
  const setting = (k) => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value;
  const setSetting = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

  db.exec(`CREATE TABLE IF NOT EXISTS lab_trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT, variant TEXT, market TEXT, setup TEXT, profile TEXT,
    signal_bar INTEGER, signal_px REAL, entry REAL, tp REAL, sl REAL, atr REAL,
    opened_at INTEGER, closed_at INTEGER, status TEXT DEFAULT 'open', exit REAL, out TEXT, pct REAL,
    feat_json TEXT, ml_p REAL, UNIQUE(variant, market, signal_bar))`);
  try { db.exec("ALTER TABLE lab_trades ADD COLUMN side TEXT DEFAULT 'buy'"); } catch {}

  // ---------- rules of each variant (live thresholds come from agent.DIP) ----------
  function rulesOf(v) {
    if (v.short) return { timeframe: '1h', side: 'short', coinTrend: 'below EMA200 and EMA1200', btcTrend: 'below EMA200 and EMA1200', rsiAbove: 70, takeProfitAtr: 1.5, stopLossAtr: 1.5, maxHold: '24 hours' };
    if (v.downdip) return { timeframe: '1h', side: 'long', coinTrend: 'below EMA200 and EMA1200', btcTrend: 'below EMA200 and EMA1200', rsiFrom: agent.DIP.rsiPanic, rsiBelow: 22, takeProfitAtr: 0.7, stopLossAtr: 4, maxHold: '12 hours' };
    if (v.meanReversion15) return { timeframe: '15m', ema: 200, bollinger: '20, 2σ', rsiBelow: 30, adxBelow: 50, takeProfitPct: 2, stopLossPct: 5, maxHold: '32 bars / 8 hours', side: 'long' };
    if (v.grid15) return { timeframe: '15m', ema: 200, spacing: '0.5 ATR', maxLevels: 20, capitalPerLevelPct: 2,
      takeProfitPct: 0.4, catastrophicStopPct: 25, feeRoundTripPct: 0.26, portfolioStopPct: 25, regimeExit: 'close all below EMA200', side: 'long' };
    const live = { trend: agent.DIP.rsiMax, panic: agent.DIP.rsiPanic, profile: 'dip' };
    const profile = v.profile ?? live.profile, exit = agent.prof(profile);
    return { timeframe: '1h', side: 'long', trend: v.trend ?? live.trend, panic: v.panic ?? live.panic, profile,
      trendFilter: 'close above EMA200 and EMA1200', takeProfitAtr: exit.tpAtr, stopLossAtr: exit.slAtr, maxHold: `${exit.maxBars} hours` };
  }
  const label = (v) => v.id === 'base' ? `Live rules now (Trend < ${agent.DIP.rsiMax} · Panic < ${agent.DIP.rsiPanic || 'off'} · TP 1 / SL 4)` : v.label;

  // ---------- which coins ----------
  let coinCache = { t: 0, list: [], vol: {} };
  async function labCoins() {
    if (coinCache.list.length && now() - coinCache.t < 6 * 3600e3) return coinCache.list;
    try {
      const st = await fetchStats();
      // + extra lab-only coins (setting lab_extra_coins, e.g. spot-only LITUSDT): virtual trades only,
      // live can never trade them (live accepts Nobitex margin coins only)
      const extra = String(setting('lab_extra_coins') || '').split(',').map(x => x.trim().toUpperCase()).filter(x => /^[A-Z0-9_]+USDT$/.test(x));
      const list = [...new Set([...agent.MARKETS, ...extra])].filter(m => {
        const s = st[m.replace(/USDT$/, '').toLowerCase() + '-usdt'];
        return s && !s.isClosed && Number(s.volumeDst) >= MIN_VOL;
      });
      const vol = Object.fromEntries(list.map(m => [m, Number(st[m.replace(/USDT$/, '').toLowerCase() + '-usdt'].volumeDst) || 0]));
      if (list.length) coinCache = { t: now(), list, vol };
    } catch {}
    return coinCache.list.length ? coinCache.list : agent.CORE_MARKETS;
  }

  // ---------- brain guess (recorded BEFORE the outcome) ----------
  function brainGuess(profile, x) {
    const b = getBrain(profile);
    if (!b || !b.weights) return null;
    try { return agent.predictProba(x, { weights: b.weights, scaler: b.scaler }); } catch { return null; }
  }

  // ---------- exits ----------
  const pctOf = (e, x, side) => side === 'sell' ? (e * (1 - FEE) - x * (1 + FEE)) / e : (x * (1 - FEE)) / (e * (1 + FEE)) - 1;
  function close(t, x, out) {
    const pct = pctOf(t.entry, x, t.side);
    db.prepare("UPDATE lab_trades SET status='closed', closed_at=?, exit=?, out=?, pct=? WHERE id=?").run(now(), x, out, pct, t.id);
    // real forward lesson for Trade Man (same key as a replayed lesson of this bar: the real one wins)
    let x0 = null; try { x0 = JSON.parse(t.feat_json); } catch {}
    if (t.side !== 'sell' && agent.isDip(t.profile) && Array.isArray(x0) && x0.length === agent.ML_FEATURES.length) { // brains are for the dip exit profiles
      const risk = t.entry - t.sl;
      db.prepare(`INSERT INTO agent_lessons (key,feat_json,y,r,t,source,feat_ver,strategy) VALUES (?,?,?,?,?,'lab',?,?)
        ON CONFLICT(key) DO UPDATE SET feat_json=excluded.feat_json, y=excluded.y, r=excluded.r, t=excluded.t, source='lab', feat_ver=excluded.feat_ver, strategy=excluded.strategy`)
        .run(`${t.profile}|${t.market}|buy|${t.signal_bar}`, t.feat_json, pct > 0 ? 1 : 0, risk > 0 ? pct * t.entry / risk : 0, now(), agent.ML_FEAT_VER, t.profile);
    }
    return pct;
  }
  // bars: closed 1h candles; px: live price (optional). Stop counts first, like the backtest.
  function manageOne(t, bars, px) {
    const from = t.signal_bar + 3600e3; // the entry bar, like the backtest
    const S = t.side === 'sell';        // short: stop ABOVE, target BELOW
    for (const b of bars || []) {
      if (b.t < from) continue;
      if (S ? b.h >= t.sl : b.l <= t.sl) return close(t, S ? Math.max(b.o, t.sl) : Math.min(b.o, t.sl), 'stop-loss');
      if (S ? b.l <= t.tp : b.h >= t.tp) return close(t, t.tp, 'take-profit');
    }
    if (px > 0) {
      if (S ? px >= t.sl : px <= t.sl) return close(t, px, 'stop-loss');
      if (S ? px <= t.tp : px >= t.tp) return close(t, t.tp, 'take-profit');
    }
    const maxH = t.profile === 'downdip' ? DOWNDIP.maxBars : agent.prof(S ? 'rally' : t.profile).maxBars;
    if (now() - t.opened_at >= maxH * 3600e3 && px > 0) return close(t, px, 'time-stop');
    return null;
  }

  function meanReversionSignal(candles, cfg = MR15) {
    if (!candles || candles.length < cfg.emaPeriod + 2) return null;
    const n = candles.length, close = candles.map(x => x.c);
    const sma = new Array(n).fill(null), sd = new Array(n).fill(null), ema = new Array(n).fill(null), rsi = new Array(n).fill(null);
    for (let i = cfg.bbPeriod - 1; i < n; i++) {
      const w = close.slice(i - cfg.bbPeriod + 1, i + 1), m = w.reduce((s, x) => s + x, 0) / cfg.bbPeriod;
      sma[i] = m; sd[i] = Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / cfg.bbPeriod);
    }
    const k = 2 / (cfg.emaPeriod + 1);
    ema[cfg.emaPeriod - 1] = close.slice(0, cfg.emaPeriod).reduce((s, x) => s + x, 0) / cfg.emaPeriod;
    for (let i = cfg.emaPeriod; i < n; i++) ema[i] = close[i] * k + ema[i - 1] * (1 - k);
    let gain = 0, loss = 0;
    for (let i = 1; i <= MR15.rsiPeriod; i++) { const d = close[i] - close[i - 1]; gain += Math.max(d, 0); loss += Math.max(-d, 0); }
    let ag = gain / MR15.rsiPeriod, al = loss / MR15.rsiPeriod;
    rsi[MR15.rsiPeriod] = al ? 100 - 100 / (1 + ag / al) : 100;
    for (let i = MR15.rsiPeriod + 1; i < n; i++) { const d = close[i] - close[i - 1]; ag = (ag * 13 + Math.max(d, 0)) / 14; al = (al * 13 + Math.max(-d, 0)) / 14; rsi[i] = al ? 100 - 100 / (1 + ag / al) : 100; }
    const tr = new Array(n).fill(0), pdm = new Array(n).fill(0), mdm = new Array(n).fill(0), adx = new Array(n).fill(null);
    for (let i = 1; i < n; i++) { const up = candles[i].h - candles[i - 1].h, dn = candles[i - 1].l - candles[i].l; pdm[i] = up > dn && up > 0 ? up : 0; mdm[i] = dn > up && dn > 0 ? dn : 0; tr[i] = Math.max(candles[i].h - candles[i].l, Math.abs(candles[i].h - close[i - 1]), Math.abs(candles[i].l - close[i - 1])); }
    let st = 0, sp = 0, sm = 0, dxSeed = [];
    for (let i = 1; i < n; i++) {
      if (i <= 14) { st += tr[i]; sp += pdm[i]; sm += mdm[i]; } else { st = st - st / 14 + tr[i]; sp = sp - sp / 14 + pdm[i]; sm = sm - sm / 14 + mdm[i]; }
      if (i >= 14 && st > 0) { const p = 100 * sp / st, m = 100 * sm / st, dx = p + m ? 100 * Math.abs(p - m) / (p + m) : 0; dxSeed.push(dx); if (dxSeed.length === 14) adx[i] = dxSeed.reduce((s, x) => s + x, 0) / 14; else if (dxSeed.length > 14) adx[i] = (adx[i - 1] * 13 + dx) / 14; }
    }
    const i = n - 1, lower = sma[i] - cfg.bbStdDev * sd[i];
    return { bar: candles[i], rsi: rsi[i], adx: adx[i], ema: ema[i], lower,
      ok: close[i] > ema[i] && (cfg.useAdx === false || adx[i] < cfg.adxMax)
        && (cfg.useAdx === false ? close[i] <= lower : close[i] < lower)
        && (cfg.useAdx === false ? rsi[i] <= cfg.rsiMax : rsi[i] < cfg.rsiMax) };
  }

  function manageMeanReversion(t, bars) {
    const cfg = MR15;
    for (const b of bars || []) {
      if (b.t <= t.signal_bar) continue;
      const pnl = (b.c - t.entry) / t.entry;
      if (pnl >= cfg.tpPct) return close(t, b.c, 'take-profit');
      if (pnl <= -cfg.slPct) return close(t, b.c, 'stop-loss');
      if (b.t >= t.signal_bar + cfg.maxBars * 15 * 60e3) return close(t, b.c, 'time-stop');
    }
    return null;
  }

  // ---------- one scan: manage open lab trades, then open new ones ----------
  let busy = false;
  async function scan() {
    if (busy || setting('lab_enabled') === '0') return { skipped: true };
    busy = true;
    const res = { coins: 0, opened: 0, closed: 0, errors: 0 };
    try {
      const coins = await labCoins();
      let stats = {}; try { stats = await fetchStats(); } catch {}
      const priceOf = (m) => Number(stats[m.replace(/USDT$/, '').toLowerCase() + '-usdt']?.latest) || 0;
      const openRows = db.prepare("SELECT * FROM lab_trades WHERE status='open'").all();
      const openMarkets = [...new Set(['BTCUSDT', ...coins, ...openRows.map(r => r.market)])]; // BTC first (short filter)
      const btc = { c: null, I: null };
      for (const m of openMarkets) {
        let c;
        try { c = agent.closedOnly(await fetchCandles(m), 3600e3); } catch { res.errors++; continue; }
        if (!c || c.length < agent.DIP.minBars) continue;
        if (m === 'BTCUSDT') { btc.c = c; btc.I = agent.dipIndicators(c); }
        res.coins++;
        const px = priceOf(m);
        for (const t of openRows.filter(r => r.market === m && r.profile !== 'mr15' && r.profile !== 'grid15')) if (manageOne(t, c, px) != null) res.closed++;
        if (!coins.includes(m)) continue;
        let c15 = null, mr = null, grid = null;
        try {
          c15 = agent.closedOnly(await fetch15m(m), 15 * 60e3);
          mr = meanReversionSignal(c15);
          const GI = agent.dipIndicators(c15), gi = c15.length - 1; grid = { bar: c15[gi], atr: GI.atr[gi], up: c15[gi].c > GI.e200[gi] };
          for (const t of openRows.filter(r => r.market === m && r.profile === 'mr15')) if (manageMeanReversion(t, c15) != null) res.closed++;
          for (const t of openRows.filter(r => r.market === m && r.profile === 'grid15')) {
            const stopped = (grid.bar.c - t.entry) / t.entry <= GRID15.catastrophicStop;
            if (!grid.up || stopped || grid.bar.c >= t.tp) { close(t, grid.bar.c, stopped ? 'stop-loss' : grid.up ? 'grid-profit' : 'regime-exit'); res.closed++; }
          }
        } catch { res.errors++; }
        const I = m === 'BTCUSDT' ? btc.I : agent.dipIndicators(c);
        const i = c.length - 1, bar = c[i];
        if (now() - bar.t > 2 * 3600e3) continue;                         // only a fresh closed bar
        const close0 = bar.c, atr = I.atr[i], rsi = I.rsi[i];
        if (!(atr > 0) || !(px > 0) || Math.abs(px - close0) > atr) continue; // price ran away
        const up = close0 > I.e200[i] && close0 > I.e1200[i];
        for (const v of VARIANTS) {
          if (v.meanReversion15) {
            const cfg = MR15, signal = mr;
            if (!signal?.ok || now() - signal.bar.t > 30 * 60e3 || !(px > 0)) continue;
            if (db.prepare("SELECT 1 FROM lab_trades WHERE variant=? AND market=? AND status='open'").get(v.id, m)) continue;
            const r = db.prepare(`INSERT OR IGNORE INTO lab_trades (variant,market,setup,profile,side,signal_bar,signal_px,entry,tp,sl,atr,opened_at,feat_json,ml_p)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.id, m, 'mean-reversion', 'mr15', 'buy', signal.bar.t, signal.bar.c, px,
                px * (1 + cfg.tpPct), px * (1 - cfg.slPct), 0, now(), '[]', null);
            if (r.changes) res.opened++;
            continue;
          }
          if (v.grid15) {
            if (!grid?.up || now() - grid.bar.t > 30 * 60e3 || !(px > 0) || !(grid.atr > 0)) continue;
            const levels = db.prepare("SELECT entry FROM lab_trades WHERE variant=? AND market=? AND status='open'").all(v.id, m);
            if (levels.length >= GRID15.maxLevels || (levels.length && px > Math.min(...levels.map(x => x.entry)) - GRID15.spacingAtr * grid.atr)) continue;
            const r = db.prepare(`INSERT OR IGNORE INTO lab_trades (variant,market,setup,profile,side,signal_bar,signal_px,entry,tp,sl,atr,opened_at,feat_json,ml_p)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.id, m, 'grid-level', 'grid15', 'buy', grid.bar.t, grid.bar.c, px,
                px * (1 + GRID15.takeProfitPct), px * (1 + GRID15.catastrophicStop), grid.atr, now(), '[]', null);
            if (r.changes) res.opened++;
            continue;
          }
          if (v.downdip) { // coin AND BTC in a downtrend, RSI between 15 (Panic Dip below) and 22
            const dn = close0 < I.e200[i] && close0 < I.e1200[i], bd = btc.c ? agent.btcDownAt(btc.c, btc.I, bar.t) === 1 : false;
            if (!(dn && bd && rsi >= agent.DIP.rsiPanic && rsi < DOWNDIP.rsiMax)) continue;
            if (db.prepare("SELECT 1 FROM lab_trades WHERE variant=? AND market=? AND status='open'").get(v.id, m)) continue;
            const r = db.prepare(`INSERT OR IGNORE INTO lab_trades (variant,market,setup,profile,side,signal_bar,signal_px,entry,tp,sl,atr,opened_at,feat_json,ml_p)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.id, m, 'down', 'downdip', 'buy', bar.t, close0, px, px + DOWNDIP.tpAtr * atr, px - DOWNDIP.slAtr * atr, atr, now(), '[]', null);
            if (r.changes) res.opened++;
            continue;
          }
          if (v.short) { // Rally Short: coin AND BTC in a downtrend, RSI > 70
            if (db.prepare("SELECT 1 FROM lab_trades WHERE variant=? AND market=? AND status='open'").get(v.id, m)) continue;
            const AS = agent.shortVerdict(c, I, i, m.replace(/USDT$/, ''), btc.c ? agent.btcDownAt(btc.c, btc.I, bar.t) : null);
            if (AS.grade !== 'A+') continue;
            const SP = agent.prof('rally');
            const r = db.prepare(`INSERT OR IGNORE INTO lab_trades (variant,market,setup,profile,side,signal_bar,signal_px,entry,tp,sl,atr,opened_at,feat_json,ml_p)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.id, m, 'rally', 'rally', 'sell', bar.t, close0, px, px - SP.tpAtr * atr, px + SP.slAtr * atr, atr, now(), '[]', null);
            if (r.changes) res.opened++;
            continue;
          }
          const R = rulesOf(v);
          const need = up ? R.trend : R.panic;
          if (!(need > 0) || !(rsi < need)) continue;
          if (db.prepare("SELECT 1 FROM lab_trades WHERE variant=? AND market=? AND status='open'").get(v.id, m)) continue; // one per coin per variant
          // the verdict with THIS variant's thresholds (sync: restored before anything else runs)
          const keep = [agent.DIP.rsiMax, agent.DIP.rsiPanic];
          agent.DIP.rsiMax = R.trend; agent.DIP.rsiPanic = R.panic;
          let A; try { A = agent.dipVerdict(c, I, i, m.replace(/USDT$/, ''), R.profile); } finally { [agent.DIP.rsiMax, agent.DIP.rsiPanic] = keep; }
          if (A.grade !== 'A+') continue;
          A.btcUp = btc.c ? agent.btcUpAt(btc.c, btc.I, bar.t) : (A.btcUp ?? 0.5);
          const x = agent.extractFeatures(A, m);
          const P = agent.prof(R.profile);
          const r = db.prepare(`INSERT OR IGNORE INTO lab_trades (variant,market,setup,profile,signal_bar,signal_px,entry,tp,sl,atr,opened_at,feat_json,ml_p)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(v.id, m, A.setup, R.profile, bar.t, close0, px, px + P.tpAtr * atr, px - P.slAtr * atr, atr, now(), JSON.stringify(x), brainGuess(R.profile, x));
          if (r.changes) res.opened++;
        }
      }
      setSetting('lab_last_scan', JSON.stringify({ at: new Date(now()).toISOString(), ...res }));
      if (res.closed) await notifyLeaders();
    } finally { busy = false; }
    return res;
  }
  // every minute between scans: price check of open lab trades (no candle downloads)
  async function tick() {
    const openRows = db.prepare("SELECT * FROM lab_trades WHERE status='open'").all();
    if (!openRows.length || busy) return { closed: 0 };
    let stats; try { stats = await fetchStats(); } catch { return { closed: 0 }; }
    let closed = 0;
    for (const t of openRows) {
      if (t.profile === 'mr15' || t.profile === 'grid15') continue; // exits are evaluated only on their closed candles
      const px = Number(stats[t.market.replace(/USDT$/, '').toLowerCase() + '-usdt']?.latest) || 0;
      if (manageOne(t, null, px) != null) closed++;
    }
    return { closed };
  }

  // ---------- scoreboard ----------
  function statsOf(rows) {
    const p = rows.map(r => r.pct);
    const n = p.length, avg = n ? p.reduce((s, x) => s + x, 0) / n : 0;
    const sd = n > 1 ? Math.sqrt(p.reduce((s, x) => s + (x - avg) ** 2, 0) / (n - 1)) : 0;
    return { n, wins: p.filter(x => x > 0).length, winRate: n ? p.filter(x => x > 0).length / n * 100 : null, avgPct: avg * 100, sumPct: p.reduce((s, x) => s + x, 0) * 100, se: n > 1 ? sd / Math.sqrt(n) * 100 : null };
  }
  function scoreboard() {
    const rows = db.prepare("SELECT * FROM lab_trades WHERE status='closed'").all();
    const base = statsOf(rows.filter(r => r.variant === 'base'));
    const out = VARIANTS.map(v => {
      const s = statsOf(rows.filter(r => r.variant === v.id));
      const open = db.prepare("SELECT COUNT(*) n FROM lab_trades WHERE variant=? AND status='open'").get(v.id).n;
      let verdict, better = false;
      if (v.id === 'base') verdict = s.n < MIN_TRADES ? `collecting (${s.n}/${MIN_TRADES})` : 'the reference';
      else if (v.meanReversion15) verdict = s.n < MIN_TRADES ? `collecting (${s.n}/${MIN_TRADES})` : s.avgPct > 2 * (s.se || 0) ? 'profitable in Paper' : s.avgPct < 0 ? 'losing in Paper' : 'about break-even in Paper';
      else if (v.grid15) verdict = s.n < MIN_TRADES ? `collecting (${s.n}/${MIN_TRADES}) · Paper/Backtest` : s.avgPct > 2 * (s.se || 0) ? 'profitable in Paper' : s.avgPct < 0 ? 'losing in Paper' : 'about break-even in Paper';
      else if (v.downdip) verdict = s.n < MIN_TRADES ? `collecting (${s.n}/${MIN_TRADES})` : s.avgPct > 2 * (s.se || 0) ? 'Down Dip MAKES money' : s.avgPct < 0 ? 'Down Dip LOSES money' : 'Down Dip about break-even';
      else if (v.short) verdict = s.n < MIN_TRADES ? `collecting (${s.n}/${MIN_TRADES})` : s.avgPct > 2 * (s.se || 0) ? 'shorts MAKE money' : s.avgPct < 0 ? 'shorts LOSE money' : 'shorts about break-even';
      else if (s.n < MIN_TRADES || base.n < MIN_TRADES) verdict = `collecting (${s.n}/${MIN_TRADES})`;
      else {
        const diff = s.avgPct - base.avgPct, se = Math.sqrt((s.se || 0) ** 2 + (base.se || 0) ** 2);
        if (diff > 2 * se && s.avgPct > 0) { verdict = `CLEARLY BETTER (+${diff.toFixed(2)}%/trade)`; better = true; }
        else if (diff < -2 * se) verdict = `worse (${diff.toFixed(2)}%/trade)`;
        else verdict = `no clear difference yet (${diff >= 0 ? '+' : ''}${diff.toFixed(2)}%/trade)`;
      }
      return { id: v.id, label: label(v), rules: rulesOf(v), open, ...s, verdict, better };
    });
    return { variants: out, minTrades: MIN_TRADES, brain: brainForward() };
  }
  // the brain's guesses, made BEFORE each lab trade closed, scored against a running base rate
  function brainForward(profile) {
    const rows = db.prepare(`SELECT ml_p, pct, profile FROM lab_trades WHERE status='closed' AND ml_p IS NOT NULL ${profile ? 'AND profile=?' : ''} ORDER BY closed_at`).all(...(profile ? [profile] : []));
    let wins = 0, n = 0, llBase = 0, llBrain = 0;
    for (const r of rows) {
      const y = r.pct > 0 ? 1 : 0;
      const base = Math.min(0.99, Math.max(0.01, n ? (wins + 1) / (n + 2) : 0.5));
      const p = Math.min(0.99, Math.max(0.01, r.ml_p));
      llBase -= y ? Math.log(base) : Math.log(1 - base);
      llBrain -= y ? Math.log(p) : Math.log(1 - p);
      n++; wins += y;
    }
    const skill = n ? (llBase - llBrain) / n : 0;
    return { n, skill, proven: n >= MIN_TRADES && skill > 0 };
  }

  async function notifyLeaders() {
    for (const v of scoreboard().variants.filter(x => x.better)) {
      if (setting('lab_notified_' + v.id) === String(v.n >= 100 ? 100 : 50)) continue;
      setSetting('lab_notified_' + v.id, v.n >= 100 ? 100 : 50);
      if (sendAdmin) await sendAdmin(`🧪 Paper Lab: "${v.label}" has a promising paper average after ${v.n} trades (${v.avgPct.toFixed(2)}%/trade vs baseline). Open Paper Lab to stage a separate backtest. Live settings stay unchanged.`);
    }
  }

  // what the lab scans, per coin: live / margin (paper only) / lab-only, volume, lab results
  async function coinTable(watchlist = []) {
    const list = await labCoins();
    const rows = db.prepare(`SELECT market, COUNT(*) n, SUM(status='open') open, SUM(status='closed') closed,
      SUM(status='closed' AND pct > 0) wins, AVG(CASE WHEN status='closed' THEN pct END) avg FROM lab_trades WHERE variant='base' GROUP BY market`).all();
    const by = Object.fromEntries(rows.map(r => [r.market, r]));
    return list.map(m => {
      const r = by[m] || {};
      const kind = watchlist.includes(m) ? 'live' : agent.MARKETS.includes(m) ? 'margin' : 'lab-only';
      return { market: m, coin: m.replace(/USDT$/, ''), kind, vol: coinCache.vol[m] || null, trades: r.closed || 0, open: r.open || 0,
        winRate: r.closed ? r.wins / r.closed * 100 : null, avgPct: r.closed ? r.avg * 100 : null };
    }).sort((a, b) => ({ live: 0, margin: 1, 'lab-only': 2 }[a.kind] - { live: 0, margin: 1, 'lab-only': 2 }[b.kind]) || (b.vol || 0) - (a.vol || 0));
  }

  function recent(limit = 40) {
    return db.prepare('SELECT * FROM lab_trades ORDER BY id DESC LIMIT ?').all(limit).map(r => ({ ...r, feat_json: undefined }));
  }

  return { VARIANTS, MIN_TRADES, scan, tick, manageOne, scoreboard, brainForward, recent, labCoins, coinTable, rulesOf,
    _test: { meanReversionSignal, manageMeanReversion } };
};
