/**
 * Backtest — replays the EXACT live rules on Nobitex 1h history:
 * Dip strategy (Trend Dip + Panic Dip, long only), closed bars, entry at the next
 * bar's open, ONE position at a time, whole margin wallet x leverage, compounding,
 * 0.13% taker fee each side + 0.05%/day margin fee.
 *
 *   node backtest.js --json <days> <strategy> <lev> <startUsdt>   (used by the server)
 *   node backtest.js [days]                                        (quick console report)
 * Coins = BT_MARKETS env (the server passes the watchlist), default the 7 core coins.
 */
const agent = require('./agent');
const variants = require('./strategy_variants');
const NOBITEX_BASE = process.env.NOBITEX_BASE || 'https://apiv2.nobitex.ir';

// Nobitex UDF returns at most ~500 bars per call: walk back in 480h chunks.
async function fetchHistory(symbol, days = 200, onChunk, resolution = 60) {
  const bars = new Map();
  let to = Math.floor(Date.now() / 1000);
  const stop = to - days * 86400;
  const chunkSeconds = 480 * resolution * 60;
  const chunks = Math.ceil(days * 86400 / chunkSeconds);
  let done = 0;
  // one chunk with retries: rate limits (429), timeouts and bad replies are retried with a growing
  // wait; only Nobitex's own "no_data" (before the coin was listed) ends the history early
  const chunk = async (from, to) => {
    let last = '';
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await new Promise(z => setTimeout(z, 1500 * 2 ** (attempt - 1)));
      try {
        const r = await fetch(`${NOBITEX_BASE}/market/udf/history?symbol=${symbol}&resolution=${resolution}&from=${from}&to=${to}`, { signal: AbortSignal.timeout(20000) });
        if (!r.ok) { last = `HTTP ${r.status}`; continue; }
        const j = await r.json();
        if (j?.s === 'ok' && Array.isArray(j.t)) return j;
        if (j?.s === 'no_data') return null;
        last = 'bad reply ' + String(j?.s || j?.status || '').slice(0, 30);
      } catch (e) { last = String(e?.name === 'TimeoutError' ? 'timeout' : e?.message || e).slice(0, 60); }
    }
    throw new Error(`${symbol}: Nobitex history failed after 5 tries (${last})`);
  };
  while (to > stop) {
    if (onChunk) onChunk(done++ / chunks);
    const from = Math.max(stop, to - chunkSeconds);
    const j = await chunk(from, to);
    if (!j || !j.t.length) break;
    j.t.forEach((t, i) => bars.set(t, { t: t * 1000, o: +j.o[i], h: +j.h[i], l: +j.l[i], c: +j.c[i], v: +(j.v?.[i] || 0) }));
    to = from;
  }
  return agent.closedOnly([...bars.values()].sort((a, b) => a.t - b.t), resolution * 60e3);
}

// Every signal on every coin, one trade per coin at a time (the wallet filter comes later).
// btc = BTC candles for Trade Man's "BTC in uptrend" input (also when BTC is not traded).
// onProgress(market, coinIndex, coinCount, fractionOfThisCoin) feeds the panel's pipeline.
function replay(data, { onProgress, strategy = 'dip', btc = data.BTCUSDT, shorts = false, shortsOnly = false, custom = {} } = {}) {
  const spec = custom[strategy];
  const BI = btc && btc.length ? agent.dipIndicators(btc) : null;
  const out = [];
  const coins = Object.entries(data);
  for (const [ci, [m, c]] of coins.entries()) {
    if (spec?.kind === 'mr15') {
      const MI = variants.meanReversionIndicators(c, spec); let openUntil = -1;
      for (let i = spec.emaPeriod; i < c.length - 2; i++) { if (i <= openUntil) continue;
        const A = variants.meanReversionVerdict(c, i, m.replace('USDT', ''), spec, MI); if (A.grade !== 'A+') continue;
        A.variant = strategy; const sim = variants.simulateMeanReversion(c, i, A, spec); if (!sim) break;
        out.push({ market: m, bar: c[i].t, A: { ...A, entry: sim.entry }, sim }); openUntil = i + sim.bars;
      }
      continue;
    }
    if (spec?.kind === 'grid15') {
      const I = agent.dipIndicators(c), levels = [];
      for (let i = spec.emaPeriod; i < c.length; i++) { const b = c[i], up = b.c > I.e200[i], spacing = spec.spacingAtr * I.atr[i];
        for (let z = levels.length - 1; z >= 0; z--) { const L = levels[z], regimeExit = !up, stopped = (b.c - L.entry) / L.entry <= spec.catastrophicStop, target = b.c >= L.entry * (1 + spec.takeProfitPct); if (!regimeExit && !stopped && !target) continue;
          const pct = (b.c * (1 - 0.0013)) / (L.entry * (1 + 0.0013)) - 1;
          out.push({ market: m, bar: L.bar, A: { strategy: 'grid15', variant: strategy, setup: 'grid-level', bias: 'Long', timeframe: '15m', pattern: 'ema200-atr-grid', capitalFraction: spec.capitalFraction, portfolioStop: spec.portfolioStop, entry: L.entry }, sim: { entry: L.entry, tp: L.entry * (1 + spec.takeProfitPct), sl: L.entry * (1 + spec.catastrophicStop), pct, r: pct / Math.abs(spec.catastrophicStop), out: stopped ? 'stop-loss' : regimeExit ? 'regime-exit' : 'grid-profit', bars: i - L.i, barMs: 15 * 60e3 } }); levels.splice(z, 1); }
        if (!up || !(spacing > 0) || levels.length >= spec.maxLevels) continue;
        if (!levels.length || b.c <= Math.min(...levels.map(x => x.entry)) - spacing) levels.push({ entry: b.c, spacing, i, bar: b.t });
      }
      continue;
    }
    const I = agent.dipIndicators(c);
    let openUntil = -1;
    // start where EMA1200 is warmed up (live also needs DIP.minBars candles)
    for (let i = agent.DIP.minBars; !shortsOnly && i < c.length - 2; i++) {
      if (onProgress && i % 2000 === 0) onProgress(m, ci, coins.length, i / c.length);
      if (i <= openUntil) continue;
      const A = spec ? variants.verdict(c, I, i, m.replace('USDT', ''), spec, agent.btcDownAt(btc, BI, c[i].t))
        : agent.dipVerdict(c, I, i, m.replace('USDT', ''), strategy);
      if (A.grade !== 'A+') continue;
      if (spec) A.variant = strategy;
      A.btcUp = agent.btcUpAt(btc, BI, c[i].t);
      const sim = agent.simulateDip(c, i, A);
      if (!sim) break; // still open at data end
      out.push({ market: m, bar: c[i].t, A: { ...A, entry: sim.entry }, sim });
      openUntil = i + sim.bars;
    }
    if (!shorts) continue;
    // Rally Short signals on the same coin (own lock: downtrend rallies never overlap a dip signal bar)
    let shortUntil = -1;
    for (let i = agent.DIP.minBars; i < c.length - 2; i++) {
      if (i <= shortUntil) continue;
      const A = agent.shortVerdict(c, I, i, m.replace('USDT', ''), agent.btcDownAt(btc, BI, c[i].t));
      if (A.grade !== 'A+') continue;
      A.btcUp = agent.btcUpAt(btc, BI, c[i].t);
      const sim = agent.simulateShort(c, i, A);
      if (!sim) break;
      out.push({ market: m, bar: c[i].t, A: { ...A, entry: sim.entry }, sim });
      shortUntil = i + sim.bars;
    }
  }
  return out.sort((a, b) => a.bar - b.bar);
}
function replayMany(data, { strategies, btc = data.BTCUSDT, shorts = false, custom = {}, onProgress = () => {} }) {
  const seen = new Set(), out = [];
  for (const [index, key] of strategies.entries()) {
    const found = replay(data, { strategy: key === 'rally_short' ? 'dip' : key, btc, custom,
      shorts: key === 'rally_short' || (shorts && index === 0), shortsOnly: key === 'rally_short',
      onProgress: (m, ci, n, f) => onProgress(key, m, (index + (ci + f) / n) / strategies.length) });
    for (const t of found) {
      const id = `${t.market}|${t.bar}|${t.A.bias}`;
      if (!seen.has(id)) { seen.add(id); out.push(t); }
    }
  }
  return out.sort((a, b) => a.bar - b.bar);
}

function summarize(trades, key) {
  const g = {};
  for (const t of trades) {
    const k = key(t);
    const s = (g[k] = g[k] || { n: 0, wins: 0, netR: 0 });
    s.n++; s.netR += t.sim.r; if (t.sim.r > 0) s.wins++;
    if (t.pnlUsdt != null) s.netUsdt = (s.netUsdt || 0) + t.pnlUsdt;
  }
  for (const s of Object.values(g)) { s.winRate = +(s.wins / s.n * 100).toFixed(1); s.avgR = +(s.netR / s.n).toFixed(3); s.netR = +s.netR.toFixed(2); }
  return g;
}

// LIVE wallet model: ONE position at a time, the whole wallet x lev (compounding),
// 0.05%/day margin fee per started day; a leveraged loss can't exceed its collateral
// (Nobitex liquidates first) -> loss capped at ~90% of the margin used.
const MARGIN_FEE_DAY = 0.0005;
const MIN_ORDER_USDT = 0.5;
function applyLive(trades, lev = 3, startUsdt = 100, leverages = {}, coinLeverages = {}, marketMaxes = {}) {
  const out = [];
  let busy = 0, wallet = startUsdt, peakWallet = startUsdt, skippedSmall = 0;
  for (const t of [...trades].sort((a, b) => a.bar - b.bar)) {
    const grid = t.A.strategy === 'grid15';
    if (!grid && t.bar < busy) continue;
    if (grid && wallet < peakWallet * (1 - (t.A.portfolioStop || 0.25))) break;
    const key = t.A.variant || (agent.isShort(t.A.strategy) ? 'rally_short' : t.A.strategy);
    const chosen = Number(leverages[key]) || lev;
    const coinCap = Number(coinLeverages[t.market]) || 5;
    const L = Math.min(agent.setupLev(t.A, chosen), coinCap, Number(marketMaxes[t.market]) || 5); // Panic Dip: at most DIP.panicLevMax
    const notional = wallet / (1 + 2 * 0.0013) * 0.995 * L * (grid ? (t.A.capitalFraction || 0.02) : 1);
    if (notional < MIN_ORDER_USDT) { skippedSmall++; continue; }
    const days = Math.max(1, Math.ceil(t.sim.bars * (t.sim.barMs || 3600e3) / 86400e3));
    // margin interest: longs only when borrowing (lev > 1); a short ALWAYS borrows the coin
    let pct = t.sim.pct - (L > 1 || t.A.bias === 'Short' ? MARGIN_FEE_DAY * days : 0);
    const levUsed = notional / wallet;
    if (levUsed > 1 && pct * levUsed < -0.9) pct = -0.9 / levUsed;
    out.push({ ...t, frac: levUsed, lev: L, sim: { ...t.sim, pct, r: t.sim.r * (pct / (t.sim.pct || 1e-12)) } });
    wallet += notional * pct;
    peakWallet = Math.max(peakWallet, wallet);
    if (!grid) busy = t.bar + (t.sim.bars + 1) * (t.sim.barMs || 3600e3);
    if (wallet <= MIN_ORDER_USDT) break;
  }
  out.skippedSmall = skippedSmall;
  return out;
}

// Every strategy signal -> one Trade Man lesson (independent of wallet size).
function toLessons(trades, strategy) {
  return trades.filter(t => t.A.bias !== 'Short').map(t => ({ // Trade Man's brains are for the long dip rules
    key: `${strategy}|${t.market}|buy|${t.bar}`,
    x: agent.extractFeatures(t.A, t.market), y: t.sim.r > 0 ? 1 : 0, r: t.sim.r,
    t: t.bar + t.sim.bars * 3600e3,
  }));
}

// Wallet path of trades already sized by applyLive (frac x pct per trade).
function walletPath(trades, startUsdt) {
  let eq = 1, peak = 1, dd = 0;
  for (const t of trades) { eq *= 1 + t.frac * t.sim.pct; peak = Math.max(peak, eq); dd = Math.max(dd, 1 - eq / peak); }
  const w = trades.filter(t => t.sim.pct > 0).length;
  return { n: trades.length, winRate: trades.length ? w / trades.length * 100 : 0, returnPct: (eq - 1) * 100, endUsdt: startUsdt * eq, maxDdPct: dd * 100 };
}
// Unseen-data view: the same rules judged per year and on the newest 30% of the period
// (a strategy that only worked on old data shows up here), plus a "how bad can it get"
// drop: the same trades in 1000 random orders, 95th-percentile worst drop.
function robustness(trades, lev, startUsdt, from, to, leverages = {}, coinLeverages = {}, marketMaxes = {}) {
  const byYear = {};
  for (const t of trades) (byYear[new Date(t.bar).getUTCFullYear()] ||= []).push(t);
  const years = Object.fromEntries(Object.entries(byYear).map(([y, X]) => [y, walletPath(applyLive(X, lev, startUsdt, leverages, coinLeverages, marketMaxes), startUsdt)]));
  const split = from + (to - from) * 0.7;
  const older = walletPath(applyLive(trades.filter(t => t.bar < split), lev, startUsdt, leverages, coinLeverages, marketMaxes), startUsdt);
  const newest = walletPath(applyLive(trades.filter(t => t.bar >= split), lev, startUsdt, leverages, coinLeverages, marketMaxes), startUsdt);
  const taken = applyLive(trades, lev, startUsdt, leverages, coinLeverages, marketMaxes);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const dds = [];
  for (let k = 0; k < 1000; k++) {
    const X = [...taken];
    for (let i = X.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [X[i], X[j]] = [X[j], X[i]]; }
    dds.push(walletPath(X, 1).maxDdPct);
  }
  dds.sort((a, b) => a - b);
  return { years, splitAt: split, older, newest, mcDd50: dds[500] || 0, mcDd95: dds[950] || 0 };
}

// Full report for the panel's Backtest page. R = multiples of the planned risk, net of fees.
function report(trades, { days, from, to, strategy = 'dip', startUsdt = 100, lev = 3 }) {
  const byClose = [...trades].sort((a, b) => (a.bar + a.sim.bars * (a.sim.barMs || 3600e3)) - (b.bar + b.sim.bars * (b.sim.barMs || 3600e3)));
  let cumR = 0, peakR = 0, maxDdR = 0, eq = 1, peakEq = 1, maxDdPct = 0, streak = 0, worstStreak = 0, maxDdUsdt = 0;
  const curve = [];
  for (const t of byClose) {
    cumR += t.sim.r; peakR = Math.max(peakR, cumR); maxDdR = Math.max(maxDdR, peakR - cumR);
    const before = eq;
    const g = t.frac * t.sim.pct;
    eq *= 1 + g; peakEq = Math.max(peakEq, eq); maxDdPct = Math.max(maxDdPct, (peakEq - eq) / peakEq * 100);
    maxDdUsdt = Math.max(maxDdUsdt, (peakEq - eq) * startUsdt);
    t.pnlUsdt = startUsdt * before * g;          // this trade's profit in USDT
    t.sizeUsdt = startUsdt * before * t.frac;    // position size in USDT
    if (t.sim.r <= 0) { streak++; worstStreak = Math.max(worstStreak, streak); } else streak = 0;
    curve.push({ t: t.bar + t.sim.bars * (t.sim.barMs || 3600e3), r: +cumR.toFixed(3), eq: +((eq - 1) * 100).toFixed(2), usdt: +(startUsdt * eq).toFixed(4) });
  }
  const wins = trades.filter(t => t.sim.r > 0), losses = trades.filter(t => t.sim.r <= 0);
  const gw = wins.reduce((s, t) => s + t.sim.r, 0), gl = -losses.reduce((s, t) => s + t.sim.r, 0);
  const n = trades.length;
  return {
    strategy, strategyName: agent.STRATEGIES[strategy]?.name || strategy, rules: agent.STRATEGIES[strategy]?.rules || '',
    days, from, to, usableFrom: from, feePerSide: 0.0013, n, lev,
    winRate: n ? wins.length / n * 100 : 0,
    netR: cumR, avgR: n ? cumR / n : 0,
    avgWinR: wins.length ? gw / wins.length : 0, avgLossR: losses.length ? gl / losses.length : 0,
    profitFactor: gl > 0 ? gw / gl : (gw > 0 ? null : 0),
    returnPct: (eq - 1) * 100, maxDdR, maxDdPct, worstStreak,
    startUsdt, endUsdt: startUsdt * eq, profitUsdt: startUsdt * (eq - 1), maxDdUsdt,
    perWeek: n / Math.max(1, (to - from) / (7 * 86400e3)),
    bySetup: summarize(trades, t => (t.A.setup === 'panic' ? 'Panic Dip' : t.A.setup === 'rally' ? 'Rally Short' : t.A.setup === 'mean-reversion' ? '15m Mean Reversion' : t.A.setup === 'grid-level' ? '15m Grid Level' : 'Trend Dip')),
    byStrategy: summarize(trades, t => t.A.variant || (agent.isShort(t.A.strategy) ? 'rally_short' : t.A.strategy || strategy)),
    byCoin: summarize(trades, t => t.market.replace('USDT', '')),
    byExit: summarize(trades, t => t.sim.out),
    curve,
    featVer: agent.ML_FEAT_VER,
    trades: byClose.slice(-300).reverse().map(t => ({
      coin: t.market.replace('USDT', ''), strategy: t.A.variant || (agent.isShort(t.A.strategy) ? 'rally_short' : t.A.strategy || strategy), timeframe: t.A.timeframe || '1h', setup: t.A.setup, t: t.bar, pattern: t.A.pattern,
      // the levels the trade really used (set from the actual next-bar entry)
      entry: t.sim.entry ?? t.A.entry, sl: t.sim.sl ?? t.A.sl, tp2: t.sim.tp ?? t.A.tp2, out: t.sim.out, bars: t.sim.bars, r: +t.sim.r.toFixed(3),
      lev: t.lev || null, size: t.sizeUsdt == null ? null : +t.sizeUsdt.toFixed(4), pnl: +(t.pnlUsdt || 0).toFixed(4),
    })),
  };
}

// Run a whole backtest (fetch + replay + wallet + report). Used by the CLI below.
async function runBacktest({ days, strategy, lev, startUsdt, markets, shorts = false, leverages = {}, coinLeverages = {}, marketMaxes = {}, custom = {}, includeLessons = false, progress = () => {} }) {
  const strategies = String(strategy || 'dip').split(',').filter(k => agent.isDip(k) || k === 'rally_short' || variants.validSpec(custom[k]));
  if (!strategies.length) throw new Error('Select at least one strategy.');
  const data = {};
  const needs15m = strategies.some(k => ['mr15', 'grid15'].includes(custom[k]?.kind)), data15 = {};
  const only15m = needs15m && strategies.every(k => ['mr15', 'grid15'].includes(custom[k]?.kind));
  const M = markets.length ? markets : agent.CORE_MARKETS;
  const missing = [];
  for (const [k, m] of M.entries()) {
    const coin = m.replace('USDT', '');
    try { data[m] = await fetchHistory(m, days, f => progress('fetch', `${coin} · coin ${k + 1}/${M.length} · ${Math.round(f * 100)}%`, (k + f) / M.length)); }
    catch (e) { missing.push({ coin, why: String(e.message || e).replace(m + ': ', '') }); progress('fetch', `${coin} FAILED — ${String(e.message || e).slice(0, 60)}`, (k + 1) / M.length); }
    if (!only15m && data[m] && data[m].length < agent.DIP.minBars + 24) missing.push({ coin, why: `only ${data[m].length} hourly bars (needs ${agent.DIP.minBars}+ to start)` });
    if (needs15m) try { data15[m] = await fetchHistory(m, days, null, 15); } catch (e) { missing.push({ coin, why: `15m: ${String(e.message || e).replace(m + ': ', '')}` }); }
  }
  // never show a misleading result: too many coins missing = fail loudly
  const primaryData = only15m ? data15 : data;
  if (!Object.values(primaryData).some(c => c.length) || missing.length > M.length / 3)
    throw new Error(`Nobitex history missing for ${missing.map(x => x.coin).join(', ') || 'all coins'} (${missing[0]?.why || 'no data'}) — try again in a minute`);
  const btc = data.BTCUSDT || await fetchHistory('BTCUSDT', days).catch(() => []); // Trade Man input only
  progress('fetch', `${Object.values(data).reduce((s, c) => s + c.length, 0).toLocaleString('en-US')} candles`, 1);
  const trades = [], seen = new Set();
  for (const [si, key] of strategies.entries()) {
    const source = ['mr15', 'grid15'].includes(custom[key]?.kind) ? data15 : data;
    const found = replayMany(source, { strategies: [key], btc, shorts: shorts && si === 0, custom,
      onProgress: (_key, m, f) => progress('replay', `${key} · ${m.replace('USDT', '')} · ${Math.round(f * 100)}%`, (si + f) / strategies.length) });
    for (const t of found) { const id = `${t.market}|${t.bar}|${t.A.bias}`; if (!seen.has(id)) { seen.add(id); trades.push(t); } }
  }
  trades.sort((a, b) => a.bar - b.bar);
  progress('replay', `${trades.length} trades found`, 1);
  const sources = only15m ? data15 : data;
  const warm = only15m ? 200 : agent.DIP.minBars;
  const from = Math.min(...Object.values(sources).filter(c => c.length).map(c => c[warm]?.t ?? c[c.length - 1].t));
  const to = Math.max(...Object.values(sources).filter(c => c.length).map(c => c[c.length - 1].t));
  progress('wallet', 'Apply strategy and coin leverage in one shared wallet', 0.1);
  const taken = applyLive(trades, lev, startUsdt, leverages, coinLeverages, marketMaxes);
  const out = report(taken, { days, from, to, strategy, startUsdt, lev });
  out.skippedSmall = taken.skippedSmall || 0;
  out.signals = trades.length; // skipped = signals - n (already in a trade)
  out.coins = M.map(m => m.replace('USDT', ''));
  out.missing = missing;
  out.shorts = !!shorts || strategies.includes('rally_short'); // coins left out of this result (shown as a warning on the page)
  out.robust = robustness(trades, lev, startUsdt, from, to, leverages, coinLeverages, marketMaxes);
  progress('wallet', `${taken.length} trades taken; result after costs ${out.returnPct.toFixed(2)}%`, 1);
  out.strategies = strategies;
  out.leverages = leverages;
  out.coinLeverages = coinLeverages;
  out.marketMaxes = marketMaxes;
  out.strategyName = strategies.map(k => k === 'rally_short' ? 'Rally Short' : custom[k]?.label || agent.STRATEGIES[k]?.name || k).join(' + ');
  out.rules = strategies.map(k => k === 'auto' ? 'Auto entries replayed with fixed TP 1 / SL 4; historical brain choices are unavailable'
    : k === 'rally_short' ? 'Rally Short: coin and BTC downtrend, RSI > 70, TP 1.5 ATR, SL 1.5 ATR, 24h limit'
      : custom[k] ? `${custom[k].label || k}: ${JSON.stringify(custom[k])}` : `${k}: ${agent.STRATEGIES[k]?.rules || ''}`).join(' · ');
  out.lessons = includeLessons && strategies.length === 1 && agent.isDip(strategy) ? toLessons(trades, strategy) : [];
  return out;
}

module.exports = { fetchHistory, replay, replayMany, summarize, report, applyLive, toLessons, robustness, runBacktest };

if (require.main === module) {
  // live thresholds from the server (promoted Paper Lab variant): BT_DIP="trend,panic"
  const th = String(process.env.BT_DIP || '').split(',').map(Number);
  if (th.length === 2 && th.every(x => x >= 0 && x < 100)) { agent.DIP.rsiMax = th[0]; agent.DIP.rsiPanic = th[1]; }
  const json = process.argv[2] === '--json';
  const a = process.argv.slice(json ? 3 : 2);
  const days = Math.min(1100, Math.max(7, Number(a[0]) || 200));
  let custom = {}; try { custom = JSON.parse(process.env.BT_CUSTOM_STRATEGIES || '{}'); } catch {}
  const strategy = String(a[1] || 'dip').split(',').filter(k => agent.isDip(k) || k === 'rally_short' || variants.validSpec(custom[k])).join(',') || 'dip';
  const lev = Number(a[2]) >= 1 && Number(a[2]) <= 10 && Number.isInteger(Number(a[2]) * 2) ? Number(a[2]) : 3;
  const startUsdt = Math.min(1e7, Math.max(1, Number(a[3]) || 100));
  const shorts = a[4] === 'shorts' || process.env.BT_SHORTS === '1';
  const markets = String(process.env.BT_MARKETS || '').split(',').map(x => agent.normalizeMarket(x)).filter(x => agent.MARKETS.includes(x));
  // progress lines for the server's pipeline: PROGRESS {"step","detail","pct"}
  const progress = json ? (step, detail, pct) => process.stderr.write('PROGRESS ' + JSON.stringify({ step, detail, pct }) + '\n') : () => {};
  let leverages = {}; try { leverages = JSON.parse(process.env.BT_LEVERAGES || '{}'); } catch {}
  let coinLeverages = {}; try { coinLeverages = JSON.parse(process.env.BT_COIN_LEVERAGES || '{}'); } catch {}
  let marketMaxes = {}; try { marketMaxes = JSON.parse(process.env.BT_MARKET_MAXES || '{}'); } catch {}
  runBacktest({ days, strategy, lev, startUsdt, markets, shorts, leverages, coinLeverages, marketMaxes, custom, includeLessons: process.env.BT_INCLUDE_LESSONS === '1', progress }).then(out => {
    if (json) return process.stdout.write(JSON.stringify(out));
    console.log(`${out.n} trades, ${out.winRate.toFixed(0)}% win, ${startUsdt} -> ${out.endUsdt.toFixed(2)} USDT, worst drop -${out.maxDdPct.toFixed(0)}% (x${lev})`);
    console.table(out.bySetup); console.table(out.byCoin); console.table(out.robust.years);
  }).catch(e => { process.stderr.write('ERROR ' + (e.message || e)); process.exit(1); });
}
