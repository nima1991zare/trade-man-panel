/**
 * Trade Man engine — strategies, indicators, simulation and the ML brain (JS twin of trademan/).
 *
 * Strategy = DIP (long only, 1h closed bars, Nobitex margin):
 *  - Trend Dip: price above EMA200 AND EMA1200 (uptrend) and RSI(14) < 33.
 *  - Panic Dip: NOT in that uptrend and RSI(14) < 15 (panic sell-off bounce).
 *  - Exit: take-profit +1 ATR, stop -4 ATR, or close after 48h (Trade Man may pick a
 *    wider exit profile, see DIP_PROFILES / 'auto').
 * The old trend1h / Williams strategies and short trades were removed (they lost money).
 */
const NOBITEX_BASE = process.env.NOBITEX_BASE || 'https://apiv2.nobitex.ir';
// Every USDT market Nobitex allows on MARGIN (/margin/markets/list, Oct 2026; the server adds new
// ones at boot). The first 7 = the default watchlist (best tested); the rest can be ticked in Settings.
const CORE_MARKETS = ['BTCUSDT', 'ETHUSDT', 'GRAMUSDT', 'DOTUSDT', 'XRPUSDT', 'XLMUSDT', 'ADAUSDT'];
const MARKETS = [...CORE_MARKETS,
  '100K_FLOKIUSDT', '1B_BABYDOGEUSDT', '1K_SHIBUSDT', '1M_PEPEUSDT', 'AAVEUSDT', 'API3USDT', 'APTUSDT',
  'ARBUSDT', 'ASTERUSDT', 'ATOMUSDT', 'AUSDT', 'AVAXUSDT', 'AXSUSDT', 'BANKUSDT', 'BCHUSDT', 'BICOUSDT',
  'BNBUSDT', 'CAKEUSDT', 'CHZUSDT', 'CRVUSDT', 'CVXUSDT', 'DEXEUSDT', 'DOGEUSDT', 'DOGSUSDT', 'DYDXUSDT',
  'ENAUSDT', 'ENSUSDT', 'ETCUSDT', 'FILUSDT', 'GMTUSDT', 'HBARUSDT', 'HMSTRUSDT', 'HYPEUSDT', 'LDOUSDT',
  'LINKUSDT', 'LTCUSDT', 'MAGICUSDT', 'NEARUSDT', 'NOTUSDT', 'ONDOUSDT', 'PENDLEUSDT', 'POLUSDT',
  'RENDERUSDT', 'SKYUSDT', 'SLPUSDT', 'SOLUSDT', 'SUIUSDT', 'SUSDT', 'TRXUSDT', 'TUSDT', 'UNIUSDT',
  'WLDUSDT', 'XAUTUSDT', 'ZECUSDT', 'ZRXUSDT'];

// Like the repo's _normalize_symbol, but maps to Nobitex UDF names.
// Accepts 'BTC', 'BTC/USDT', 'BTCUSDT', 'btc-usdt', 'Stellar', ...
function normalizeMarket(m) {
  const s = String(m || '').toUpperCase().replace(/[\s\/\-_]/g, '');
  if (s === 'BTC' || s === 'BTCUSDT' || s === 'XBTUSDT') return 'BTCUSDT';
  if (s === 'ETH' || s === 'ETHUSDT') return 'ETHUSDT';
  if (s === 'GRAM' || s === 'GRAMUSDT') return 'GRAMUSDT';
  if (s === 'DOT' || s === 'DOTUSDT') return 'DOTUSDT';
  if (s === 'XRP' || s === 'XRPUSDT' || s === 'RIPPLE') return 'XRPUSDT';
  if (s === 'XLM' || s === 'XLMUSDT' || s === 'STELLAR' || s === 'STELLARLUMENS') return 'XLMUSDT';
  if (s === 'ADA' || s === 'ADAUSDT' || s === 'CARDANO') return 'ADAUSDT';
  // names like 1K_SHIB / 1M_PEPE keep their underscore on Nobitex: match ignoring it
  const bare = (x) => x.replace(/_/g, '');
  const hit = MARKETS.find(x => bare(x) === s || bare(x) === s + 'USDT');
  return hit || s;
}

// Repaint guard: the last candle is still forming — entries judge only CLOSED bars.
function closedOnly(candles, barMs) {
  if (!candles || !candles.length) return candles;
  const last = candles[candles.length - 1];
  if (last && last.t + barMs > Date.now()) return candles.slice(0, -1);
  return candles;
}
function emaArr(values, span) {
  const k = 2 / (span + 1);
  const out = new Array(values.length);
  let e = values[0];
  for (let i = 0; i < values.length; i++) { e = values[i] * k + e * (1 - k); out[i] = e; }
  return out;
}
function mean(a) { return a.reduce((s, x) => s + x, 0) / (a.length || 1); }

// ---------- Trend Dip strategy (high win-rate) ----------
// Long only. Buy a short RSI dip while the coin is in an up-trend on two
// timeframes; take a small fixed profit, give the trade a wide stop.
//   Uptrend: close > EMA200 (1h, ~8 days) AND close > EMA1200 (1h, ~50 days)
//   Dip:     RSI(14, Wilder) < 33
//   Exit:    TP = entry + 1 ATR (all), SL = entry - 4 ATR, or close after 48h
// 3y Nobitex backtest (Oct 2023 - Oct 2026, 0.13% fee/side, next-bar entry):
// 161 trades, 90.7% win, +0.72%/trade, positive in every year. A loss costs
// about 4-5 wins, so the stop must never be skipped.
// Panic Dip (added Oct 2026): when the coin is NOT in the uptrend, buy only a real panic
// (RSI < 15). Picked on Oct 2023-Sep 2025, checked once on the unseen year after; every
// neighbour setting and every year positive, also on 36 other coins it was never tuned on
// (+1.7%/trade alone). 7 core coins: 60 signals, 88% win, +2.0%/trade before leverage.
// Panic trades are riskier: at most 2x leverage. 3y, 7 coins, whole wallet: Trend 3x alone
// x8.2 (worst drop -29%) · + Panic 3x x12.5 (-40%) · + Panic 2x x10.9 (-28%, picked).
const DIP = { rsiMax: 33, rsiPanic: 15, panicLevMax: 2, tpAtr: 1, slAtr: 4, maxBars: 48, minBars: 1300 };
// leverage for a setup: the user's leverage, Panic Dip capped at panicLevMax
function setupLev(A, lev) { return A && A.setup === 'panic' ? Math.min(lev, DIP.panicLevMax) : lev; }
const DIP_PROFILES = { dip: { tpAtr: 1, slAtr: 4 }, dip_bal: { tpAtr: 1.5, slAtr: 3 }, dip_wide: { tpAtr: 2, slAtr: 3 }, downdip: { tpAtr: 0.7, slAtr: 4, maxBars: 12 }, mr15: { tpAtr: 2, slAtr: 5, maxBars: 8 },
  // 'auto': same entry; at open time Trade Man picks dip / dip_bal / dip_wide from what it
  // learned (expected profit of each exit profile for THIS setup). Default levels = dip.
  auto: { tpAtr: 1, slAtr: 4 } };
const EXIT_PROFILES = ['dip', 'dip_bal', 'dip_wide']; // what 'auto' chooses between
function isDip(key) { return Object.prototype.hasOwnProperty.call(DIP_PROFILES, key); }
// ---------- Rally Short (owner's choice, Oct 2026: live shorts at full size) ----------
// Coin in a downtrend (close below EMA200 AND EMA1200) AND BTC in a downtrend + RSI(14) > 70 =
// a relief rally into a falling market -> SELL on margin; target -1.5 ATR, stop +1.5 ATR, 24 h.
// Picked from 675 short rules by a PORTFOLIO test (must add to the long strategy's result):
// 9 live coins, whole wallet: long only 3y x41.8 -> + this short x45.6 (1x) / x49.2 (2x) / x52.4 (3x),
// unseen year x4.04 -> x4.37..x5.00, worst drop unchanged (-35%); 36 other coins +0.23%/trade.
// Thin edge (picking period ~neutral) -> live has a short guard (auto-off if live shorts lose).
// JS only (the Python twin covers the long dip rules).
const SHORT = { rsiMin: 70, tpAtr: 1.5, slAtr: 1.5, maxBars: 24 };
function isShort(key) { return key === 'rally'; }
function isAgentStrategy(key) { return isDip(key) || isShort(key); }
function prof(key) { return isShort(key) ? { ...DIP, ...SHORT } : { ...DIP, ...(DIP_PROFILES[key] || DIP_PROFILES.dip) }; }
function rsiWilder(close, n = 14) {
  const out = new Array(close.length).fill(50);
  let g = 0, l = 0;
  for (let i = 1; i < close.length; i++) {
    const d = close[i] - close[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    if (i >= n) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}
function atrWilder(candles, n = 14) {
  const out = [];
  let a = 0, sum = 0;
  for (let i = 0; i < candles.length; i++) {
    const b = candles[i];
    const tr = i ? Math.max(b.h - b.l, Math.abs(b.h - candles[i - 1].c), Math.abs(b.l - candles[i - 1].c)) : b.h - b.l;
    if (i < n) { sum += tr; a = sum / (i + 1); } else a = (a * (n - 1) + tr) / n;
    out.push(a);
  }
  return out;
}
function dipIndicators(candles) {
  const c = candles.map(x => x.c), v = candles.map(x => x.v);
  return {
    c, e50: emaArr(c, 50), e200: emaArr(c, 200), e1200: emaArr(c, 1200),
    rsi: rsiWilder(c, 14), atr: atrWilder(candles, 14),
    volSma20: v.map((_, i) => (i >= 19 ? mean(v.slice(i - 19, i + 1)) : 0)),
  };
}
// Extra indicator context for the LAST closed bar (display only — it does not
// change any entry/exit rule). Same numbers the research harness measured:
// 3-year test on the 8 live coins showed volume >= 1x and 4h RSI < 50 raise the
// dip's average profit per trade, but filtering on them also removes trades, so
// they are shown, not enforced.
function contextReadout(candles, I) {
  const n = candles.length;
  if (!n || n < 60) return null;
  const c = I && I.c ? I.c : candles.map(x => x.c);
  const close = c[n - 1];
  // Stochastic %K(14)
  let hi = -Infinity, lo = Infinity;
  for (let k = n - 14; k < n; k++) { hi = Math.max(hi, candles[k].h); lo = Math.min(lo, candles[k].l); }
  const stoch = hi > lo ? (close - lo) / (hi - lo) * 100 : 50;
  // Bollinger %B(20, 2)
  const w = c.slice(-20), mid = mean(w);
  const sd = Math.sqrt(w.reduce((a, b) => a + (b - mid) ** 2, 0) / w.length);
  const pctB = sd > 0 ? (close - (mid - 2 * sd)) / (4 * sd) : 0.5;
  // ADX(14) on the last 120 bars (Wilder)
  const S = candles.slice(-120), trs = [], pdm = [], ndm = [];
  for (let i = 1; i < S.length; i++) {
    const a = S[i], b = S[i - 1];
    trs.push(Math.max(a.h - a.l, Math.abs(a.h - b.c), Math.abs(a.l - b.c)));
    const up = a.h - b.h, dn = b.l - a.l;
    pdm.push(up > dn && up > 0 ? up : 0); ndm.push(dn > up && dn > 0 ? dn : 0);
  }
  const sm = (arr) => { let s = 0; arr.forEach((x, i) => { s = i < 14 ? s + x : s - s / 14 + x; }); return s; };
  const tS = sm(trs), pS = sm(pdm), nS = sm(ndm);
  const pDI = tS > 0 ? 100 * pS / tS : 0, nDI = tS > 0 ? 100 * nS / tS : 0;
  const adx = pDI + nDI > 0 ? 100 * Math.abs(pDI - nDI) / (pDI + nDI) : 0;
  // 4h RSI(14): williams-style, one close per 4h bucket
  const c4 = [];
  for (let k = n - 1; k >= 0 && c4.length < 80; k -= 4) c4.unshift(c[k]);
  const r4 = rsiWilder(c4, 14);
  const rsi4 = r4[r4.length - 1];
  const volRatio = I && I.volSma20 && I.volSma20[n - 1] > 0 ? candles[n - 1].v / I.volSma20[n - 1] : 1;
  const atr = I && I.atr ? I.atr[n - 1] : 0;
  return { stoch, pctB, adx, rsi4, volRatio, atr };
}
// Verdict for closed bar i (indicators precomputed once — the backtest calls this per bar).
// Which RSI line applies on bar k: uptrend -> Trend Dip (33), otherwise Panic Dip (15).
function dipNeed(I, k) { return I.c[k] > I.e200[k] && I.c[k] > I.e1200[k] ? DIP.rsiMax : DIP.rsiPanic; }
function dipVerdict(candles, I, i, symbol, key = 'dip') {
  const P = prof(key);
  const last = candles[i], close = last.c, atr = I.atr[i];
  const rsi = I.rsi[i], rsiPrev = I.rsi[i - 1];
  const up1 = close > I.e200[i], up2 = close > I.e1200[i], up = up1 && up2;
  const need = up ? DIP.rsiMax : DIP.rsiPanic;
  const dip = rsi < need;
  const freshDip = !(I.rsi[i - 1] < dipNeed(I, i - 1)); // first signal bar of this dip
  const checks = up ? [
    { name: 'Uptrend: above EMA200 (~8 days)', ok: true },
    { name: 'Uptrend: above EMA1200 (~50 days)', ok: true },
    { name: `RSI ${rsi.toFixed(1)} ${dip ? '— dip!' : `(Trend Dip needs under ${DIP.rsiMax})`}`, ok: dip },
  ] : [
    { name: `No uptrend (${up1 ? 'above' : 'below'} EMA200, ${up2 ? 'above' : 'below'} EMA1200) — Panic Dip rules`, ok: true },
    { name: `RSI ${rsi.toFixed(1)} ${dip ? '— panic sell-off!' : `(Panic Dip needs under ${DIP.rsiPanic})`}`, ok: dip },
  ];
  const base = { symbol, strategy: isDip(key) ? key : 'dip', setup: up ? 'trend' : 'panic', bias: 'Long', close, barT: last.t, rsi, rsiPrev, atr, freshDip,
    ema50: I.e50[i], ema200: I.e200[i], ema1200: I.e1200[i], checks };
  if (!(dip && atr > 0)) return { ...base, grade: 'Skip', reason: checks.find(x => !x.ok)?.name || 'No setup' };
  const sl = close - P.slAtr * atr, tp = close + P.tpAtr * atr;
  const aw = I.atr.slice(Math.max(0, i - 20), i + 1).filter(v => v > 0).sort((a, b) => a - b);
  const med = aw[Math.floor(aw.length / 2)] || atr;
  return {
    ...base, grade: 'A+', reason: up ? 'Uptrend + RSI dip' : `Panic sell-off (RSI < ${DIP.rsiPanic})`,
    entry: close, sl, tp1: tp, tp2: tp, risk: close - sl, pattern: up ? 'rsi-dip' : 'panic-dip', maxHours: DIP.maxBars,
    invalidation: `${P.slAtr}x ATR (${(P.slAtr * atr).toPrecision(4)})`,
    // ML inputs (see extractFeatures)
    extAtr: Math.abs(close - I.e50[i]) / atr,
    volRatio: I.volSma20[i] > 0 ? last.v / I.volSma20[i] : 1,
    trigConf: Math.min(1, (need - rsi) / 15),
    trendGap: (close - I.e200[i]) / atr,
    atrReg: med > 0 ? atr / med : 1,
    drop24: i >= 24 ? (close - I.c[i - 24]) / atr : 0,
    gap1200: (close - I.e1200[i]) / atr,
  };
}
function analyzeDip(candles, btcCandles, symbol, key = 'dip') {
  candles = closedOnly(candles, 3600e3);
  if (!candles || candles.length < DIP.minBars)
    return { symbol, strategy: isDip(key) ? key : 'dip', bias: 'No Trade', grade: 'Skip', reason: `Not enough candles (need ${DIP.minBars}+)`, checks: [] };
  return dipVerdict(candles, dipIndicators(candles), candles.length - 1, symbol, key);
}
// Rally Short verdict for closed bar i (same indicators as the dip rules)
// btcDown: BTC below its EMA200 AND EMA1200 on this bar (0/1/null = unknown -> no short)
function shortVerdict(candles, I, i, symbol, btcDown) {
  const last = candles[i], close = last.c, atr = I.atr[i], rsi = I.rsi[i];
  const dn1 = close < I.e200[i], dn2 = close < I.e1200[i], bd = btcDown === 1 || btcDown === true;
  const down = dn1 && dn2 && bd, rally = rsi > SHORT.rsiMin;
  const checks = [
    { name: dn1 ? 'Downtrend: below EMA200 (~8 days)' : 'Above EMA200 — no downtrend', ok: dn1 },
    { name: dn2 ? 'Downtrend: below EMA1200 (~50 days)' : 'Above EMA1200 — no big downtrend', ok: dn2 },
    { name: bd ? 'BTC in a downtrend too' : 'BTC not in a downtrend — no short', ok: bd },
    { name: `RSI ${rsi.toFixed(1)} ${rally ? '— rally to short!' : `(Rally Short needs over ${SHORT.rsiMin})`}`, ok: rally },
  ];
  const base = { symbol, strategy: 'rally', setup: 'rally', bias: down ? 'Short' : 'No Trade', close, barT: last.t, rsi, rsiPrev: I.rsi[i - 1], atr,
    freshDip: !(I.c[i - 1] < I.e200[i - 1] && I.c[i - 1] < I.e1200[i - 1] && I.rsi[i - 1] > SHORT.rsiMin), ema50: I.e50[i], ema200: I.e200[i], ema1200: I.e1200[i], checks };
  if (!(down && rally && atr > 0)) return { ...base, grade: 'Skip', reason: checks.find(x => !x.ok)?.name || 'No setup' };
  const sl = close + SHORT.slAtr * atr, tp = close - SHORT.tpAtr * atr;
  return { ...base, bias: 'Short', grade: 'A+', reason: `Downtrend + RSI rally (> ${SHORT.rsiMin}) — SHORT`, entry: close, sl, tp1: tp, tp2: tp, risk: sl - close,
    pattern: 'rally-short', maxHours: SHORT.maxBars, invalidation: `${SHORT.slAtr}x ATR (${(SHORT.slAtr * atr).toPrecision(4)})`,
    extAtr: Math.abs(close - I.e50[i]) / atr, volRatio: I.volSma20[i] > 0 ? last.v / I.volSma20[i] : 1, trigConf: Math.min(1, (rsi - SHORT.rsiMin) / 15),
    trendGap: (close - I.e200[i]) / atr, atrReg: 1, drop24: i >= 24 ? (close - I.c[i - 24]) / atr : 0, gap1200: (close - I.e1200[i]) / atr };
}
function analyzeShort(candles, symbol, btcDown) {
  candles = closedOnly(candles, 3600e3);
  if (!candles || candles.length < DIP.minBars) return { symbol, strategy: 'rally', bias: 'No Trade', grade: 'Skip', reason: `Not enough candles (need ${DIP.minBars}+)`, checks: [] };
  return shortVerdict(candles, dipIndicators(candles), candles.length - 1, symbol, btcDown);
}
// BTC downtrend on bar time t (1 / 0 / null when unknown)
function btcDownAt(btcCandles, BI, t) {
  if (!btcCandles || !BI) return null;
  let lo = 0, hi = btcCandles.length - 1, k = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (btcCandles[m].t <= t) { k = m; lo = m + 1; } else hi = m - 1; }
  if (k < 0) return null;
  return btcCandles[k].c < BI.e200[k] && btcCandles[k].c < BI.e1200[k] ? 1 : 0;
}
// sell at the next bar's open, buy back at target / stop (stop counts first) / after 24 h
function simulateShort(candles, i, A, fee = 0.0013) {
  if (i + 1 >= candles.length) return null;
  const e = candles[i + 1].o, sl = e + SHORT.slAtr * A.atr, tp = e - SHORT.tpAtr * A.atr, risk = sl - e;
  for (let k = i + 1; k < candles.length; k++) {
    const b = candles[k];
    let x = null, out = '';
    if (b.h >= sl) { x = Math.max(b.o, sl); out = 'stop-loss'; }
    else if (b.l <= tp) { x = Math.min(b.o, tp); out = 'take-profit'; }
    else if (k - i >= SHORT.maxBars) { x = b.c; out = 'time-stop'; }
    if (x !== null) {
      const pct = (e * (1 - fee) - x * (1 + fee)) / e;
      return { r: pct * e / risk, pct, out, bars: k - i, entry: e, tp, sl };
    }
  }
  return null;
}
// BTC regime for Trade Man (1 = BTC above EMA200 and EMA1200 on bar k, else 0)
function btcUpAt(btcCandles, BI, t) {
  if (!btcCandles || !BI) return 0.5;
  let lo = 0, hi = btcCandles.length - 1, k = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (btcCandles[m].t <= t) { k = m; lo = m + 1; } else hi = m - 1; }
  if (k < 0) return 0.5;
  return btcCandles[k].c > BI.e200[k] && btcCandles[k].c > BI.e1200[k] ? 1 : 0;
}

// Long 1h history with a cheap refresh: full download once, then only the
// newest ~500 bars every minute (EMA1200 needs ~3000 bars to be accurate).
const longCache = new Map();
const fifteenCache = new Map();
const minuteCache = new Map();
// Human reason for a failed Nobitex call (shown in the log / panel / Telegram).
function netReason(e, status) {
  if (status) return status === 429 ? 'Nobitex rate limit (429)' : status === 403 ? 'Nobitex refused (403) — foreign IP / VPN?' : `Nobitex HTTP ${status}`;
  const code = e?.cause?.code || e?.code || '';
  const msg = String(e?.cause?.message || e?.message || e || '');
  if (/TimeoutError|aborted|timeout/i.test(e?.name + msg)) return 'Nobitex timeout';
  if (/socket disconnected|ECONNRESET|TLS/i.test(code + msg)) return 'connection cut (VPN routing Nobitex abroad?)';
  if (/ENOTFOUND|EAI_AGAIN/.test(code)) return 'no internet / DNS';
  if (/ECONNREFUSED/.test(code)) return 'connection refused';
  return (code || msg || 'network error').slice(0, 80);
}
async function fetchLongCandles(symbol, bars = 3000) {
  const c = longCache.get(symbol);
  if (c && Date.now() - c.t < 60000) return c.candles;
  const get = async (from, to) => {
    let lastErr = 'unknown';
    for (let attempt = 0; attempt < 2; attempt++) { // one quick retry
      try {
        const r = await fetch(`${NOBITEX_BASE}/market/udf/history?symbol=${symbol}&resolution=60&from=${from}&to=${to}`, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) { lastErr = netReason(null, r.status); if (r.status === 429) await new Promise(z => setTimeout(z, 1500)); continue; }
        const j = await r.json();
        if (j?.s !== 'ok' || !Array.isArray(j.t)) return [];
        return j.t.map((t, i) => ({ t: t * 1000, o: +j.o[i], h: +j.h[i], l: +j.l[i], c: +j.c[i], v: +(j.v?.[i] || 0) }));
      } catch (e) { lastErr = netReason(e); await new Promise(z => setTimeout(z, 500)); }
    }
    throw new Error(lastErr);
  };
  const map = new Map((c?.candles || []).map(b => [b.t, b]));
  let to = Math.floor(Date.now() / 1000);
  const need = c ? 1 : Math.ceil(bars / 480);
  try {
    for (let k = 0; k < need; k++) {
      const part = await get(to - 480 * 3600, to);
      if (!part.length) break;
      part.forEach(b => map.set(b.t, b));
      to -= 480 * 3600;
    }
  } catch (e) {
    // refresh failed: keep trading on what we already have (only closed bars are
    // judged and entries need a signal < 2h old, so stale data cannot open a trade)
    if (c && c.candles.length >= DIP.minBars) return c.candles;
    throw new Error(`${symbol}: ${e.message}`);
  }
  const candles = [...map.values()].sort((a, b) => a.t - b.t).slice(-bars);
  if (candles.length < DIP.minBars) throw new Error(`${symbol}: only ${candles.length} hourly bars from Nobitex (need ${DIP.minBars})`);
  longCache.set(symbol, { t: Date.now(), candles });
  return candles;
}

async function fetch15mCandles(symbol, bars = 500) {
  const hit = fifteenCache.get(symbol);
  if (hit && Date.now() - hit.t < 60000) return hit.candles;
  const to = Math.floor(Date.now() / 1000), from = to - Math.max(240, bars) * 15 * 60;
  const r = await fetch(`${NOBITEX_BASE}/market/udf/history?symbol=${symbol}&resolution=15&from=${from}&to=${to}`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${symbol}: ${netReason(null, r.status)}`);
  const j = await r.json();
  if (j?.s !== 'ok' || !Array.isArray(j.t)) throw new Error(`${symbol}: no 15m history`);
  const candles = j.t.map((t, i) => ({ t: t * 1000, o: +j.o[i], h: +j.h[i], l: +j.l[i], c: +j.c[i], v: +(j.v?.[i] || 0) })).slice(-bars);
  if (candles.length < 210) throw new Error(`${symbol}: only ${candles.length} 15m bars`);
  fifteenCache.set(symbol, { t: Date.now(), candles });
  return candles;
}
async function fetch1mCandles(symbol, bars = 500) {
  const hit = minuteCache.get(symbol); if (hit && Date.now() - hit.t < 30000) return hit.candles;
  const to = Math.floor(Date.now() / 1000), from = to - Math.max(240, bars) * 60;
  const r = await fetch(`${NOBITEX_BASE}/market/udf/history?symbol=${symbol}&resolution=1&from=${from}&to=${to}`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${symbol}: ${netReason(null, r.status)}`); const j = await r.json();
  if (j?.s !== 'ok' || !Array.isArray(j.t)) throw new Error(`${symbol}: no 1m history`);
  const candles = j.t.map((t, i) => ({ t: t * 1000, o: +j.o[i], h: +j.h[i], l: +j.l[i], c: +j.c[i], v: +(j.v?.[i] || 0) })).slice(-bars);
  if (candles.length < 210) throw new Error(`${symbol}: only ${candles.length} 1m bars`); minuteCache.set(symbol, { t: Date.now(), candles }); return candles;
}

// Strategy registry — the agent trades ONE of these (settings.agent_strategy).
const STRATEGIES = {
  dip: {
    key: 'dip', name: 'Trend Dip + Panic Dip (TP 1 / SL 4)',
    rules: `Buy when RSI(14) < ${DIP.rsiMax} while price is above EMA200 and EMA1200 (1h) — or, when not in that uptrend, only a panic: RSI(14) < ${DIP.rsiPanic}. Sell all at +${DIP.tpAtr} ATR, stop at -${DIP.slAtr} ATR, or after ${DIP.maxBars}h. Long only.`,
  },
  auto: {
    key: 'auto', name: 'Auto — Trade Man picks the exit (Trend + Panic Dip)',
    rules: `Dip entries: Trend Dip (RSI(14) < ${DIP.rsiMax} above EMA200 + EMA1200) and Panic Dip (RSI(14) < ${DIP.rsiPanic} when not in that uptrend, max 2x), long only. For each setup Trade Man compares what it learned about the 3 exits (TP 1/SL 4, TP 1.5/SL 3, TP 2/SL 3) and uses the one with the best expected profit; until it has learned enough it uses TP 1/SL 4.`,
  },
  dip_bal: {
    key: 'dip_bal', name: 'Dip · Balanced (TP 1.5 / SL 3)',
    rules: `Same Trend Dip + Panic Dip entries. Sell all at +1.5 ATR, stop at -3 ATR, or after ${DIP.maxBars}h. 3y (7 coins, whole wallet x3, from 10): 79% win, 105 USDT, worst drop -44%.`,
  },
  dip_wide: {
    key: 'dip_wide', name: 'Dip · Wide target (TP 2 / SL 3)',
    rules: `Same Trend Dip + Panic Dip entries. Sell all at +2 ATR, stop at -3 ATR, or after ${DIP.maxBars}h. 3y (7 coins, whole wallet x3, from 10): 69% win, 119 USDT, worst drop -53%.`,
  },
};

function riskSizeCoin(riskUsdt, entry, sl) {
  const dist = Math.abs(entry - sl);
  if (!(riskUsdt > 0) || !(dist > 0)) return 0;
  return riskUsdt / dist;
}

// ---------- ML brain: learns from REAL closed-trade outcomes ----------
// Logistic regression (batch GD, deterministic) on setup features.
// Label: win = 1 if net trade R > 0 else 0. Features fixed order (1h native).
// No per-coin flags: with tens of lessons, 7 one-hot columns only memorize noise.
// v6 (Oct 2026): 'bias' (always long now) replaced by the setup type; new: BTC regime,
// hour of day, 24h fall speed and distance from EMA1200. Old v5 lessons are not mixed in.
const ML_FEATURES = ['setup', 'pullAtr', 'rsiPos', 'rsiMom', 'volRatio', 'trigConf', 'trendGap', 'atrReg',
  'btcUp', 'hourSin', 'hourCos', 'drop24', 'gap1200'];
const ML_FEAT_VER = 6;
function extractFeatures(A, market) {
  const cap = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));
  const rsi = Number(A.rsi ?? 50);
  const rsiPrev = Number(A.rsiPrev ?? rsi);
  const h = new Date(Number(A.barT) || 0).getUTCHours() * Math.PI / 12;
  return [
    A.setup === 'panic' ? 0 : 1,
    cap(A.extAtr, 0, 3),
    cap((rsi - 50) / 10, -4, 2),
    cap((rsi - rsiPrev) / 5, -2, 2),
    cap(A.volRatio, 0, 3),
    cap(A.trigConf, 0, 1),
    cap(A.trendGap, -10, 10) / 2,
    Number(A.atrReg) > 0 ? cap(A.atrReg, 0, 4) : 1,
    A.btcUp == null ? 0.5 : Number(A.btcUp),
    Math.sin(h), Math.cos(h),
    cap(A.drop24, -12, 6) / 3,
    cap(A.gap1200, -20, 20) / 5,
  ];
}
// Mean log-loss of a model on rows (lower = better). Used to gate promotions.
function logLoss(rows, model) {
  if (!rows.length) return Infinity;
  let s = 0;
  for (const r of rows) {
    const p = Math.min(1 - 1e-6, Math.max(1e-6, predictProba(r.x, model)));
    s -= r.y ? Math.log(p) : Math.log(1 - p);
  }
  return s / rows.length;
}

// Replay one setup bar-by-bar (stop first if a bar touches both). Same as simulateDip.
function simulateTrade(candles, i, A, fee = 0.0013) { return simulateDip(candles, i, A, fee); }
function sigmoid(z) { return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))); }
// rows: [{x:[...], y:0|1}] — returns {weights:[b,w...], scaler:{mean[],std[]}}
// initW: warm start from existing weights (online learning keeps improving
// the SAME brain instead of replacing it). The weights were learned on the OLD
// feature scaler, so they are re-expressed on the new one before training —
// without this the warm start is just a random point in the new feature space
// (that bug is why every brain's skill came out negative).
function rescaleWeights(initW, oldSc, mean, std) {
  const n = ML_FEATURES.length;
  const w = new Array(n + 1).fill(0);
  if (!initW || initW.length !== n + 1) return w;
  const om = oldSc && Array.isArray(oldSc.mean) && oldSc.mean.length === n ? oldSc.mean : null;
  const os = oldSc && Array.isArray(oldSc.std) && oldSc.std.length === n ? oldSc.std : null;
  if (!om || !os) return w; // no old scaler = cannot translate = cold start
  w[0] = initW[0];
  for (let j = 0; j < n; j++) {
    const oldStd = os[j] || 1;
    w[j + 1] = initW[j + 1] * (std[j] || 1) / oldStd; // same slope in raw x
    w[0] += initW[j + 1] * (mean[j] - om[j]) / oldStd; // intercept shift
  }
  return w;
}
function trainLogReg(rows, iters = 600, lr = 0.15, l2 = 0.002, initW = null, initScaler = null) {
  const n = ML_FEATURES.length;
  const mean = new Array(n).fill(0), std = new Array(n).fill(0);
  for (const r of rows) r.x.forEach((v, j) => { mean[j] += v; });
  mean.forEach((_, j) => { mean[j] /= rows.length; });
  for (const r of rows) r.x.forEach((v, j) => { std[j] += (v - mean[j]) ** 2; });
  std.forEach((_, j) => { std[j] = Math.sqrt(std[j] / Math.max(1, rows.length)) || 1; });
  const w = rescaleWeights(initW, initScaler, mean, std);
  for (let it = 0; it < iters; it++) {
    const grad = new Array(n + 1).fill(0);
    for (const r of rows) {
      let z = w[0];
      for (let j = 0; j < n; j++) z += w[j + 1] * ((r.x[j] - mean[j]) / std[j]);
      const err = sigmoid(z) - r.y;
      grad[0] += err;
      for (let j = 0; j < n; j++) grad[j + 1] += err * ((r.x[j] - mean[j]) / std[j]);
    }
    w[0] -= lr * grad[0] / rows.length;
    for (let j = 0; j < n; j++) w[j + 1] -= lr * (grad[j + 1] / rows.length + l2 * w[j + 1]);
  }
  return { weights: w, scaler: { mean, std } };
}
function predictProba(x, model) {
  if (!model || !model.weights || !model.scaler) return 0.5;
  const { weights: w, scaler } = model;
  let z = w[0];
  for (let j = 0; j < ML_FEATURES.length; j++)
    z += w[j + 1] * ((x[j] - scaler.mean[j]) / (scaler.std[j] || 1));
  return sigmoid(z);
}
// Walk-forward: train on oldest 80%, score newest 20% (never in-sample).
// Returns {acc, nRecent, meanR} where meanR = avg R-multiple on recent slice.
function walkForwardEval(rows, fitFn) {
  const sorted = [...rows].sort((a, b) => (a.t || 0) - (b.t || 0));
  const cut = Math.floor(sorted.length * 0.8);
  const train = sorted.slice(0, cut), recent = sorted.slice(cut);
  if (train.length < 10 || recent.length < 5) return null;
  const model = fitFn(train);
  let hit = 0, rSum = 0;
  for (const r of recent) {
    const p = predictProba(r.x, model);
    if ((p >= 0.5 ? 1 : 0) === r.y) hit++;
    rSum += (r.r ?? 0);
  }
  return { model, acc: hit / recent.length, nRecent: recent.length, meanR: rSum / recent.length };
}

// Trend Dip exits: enter at the NEXT bar's open (the live bot buys just after the
// signal bar closes), levels set from that real entry; all-out at TP; stop first
// when a bar touches both (pessimistic); close at bar close after 48 bars.
function simulateDip(candles, i, A, fee = 0.0013) {
  if (i + 1 >= candles.length) return null;
  const e = candles[i + 1].o;
  const P = prof(A.strategy);
  const sl = e - P.slAtr * A.atr, tp = e + P.tpAtr * A.atr, risk = e - sl;
  for (let k = i + 1; k < candles.length; k++) {
    const b = candles[k];
    let x = null, out = '';
    if (b.l <= sl) { x = Math.min(b.o, sl); out = 'stop-loss'; }
    else if (b.h >= tp) { x = Math.max(b.o, tp); out = 'take-profit'; }
    else if (k - i >= P.maxBars) { x = b.c; out = 'time-stop'; }
    if (x !== null) {
      const pct = (x * (1 - fee)) / (e * (1 + fee)) - 1;
      return { r: pct * e / risk, pct, out, bars: k - i, entry: e, tp, sl }; // tp/sl = the REAL levels (set from the actual entry)
    }
  }
  return null;
}

module.exports = { netReason, MARKETS, CORE_MARKETS, DIP, DIP_PROFILES, EXIT_PROFILES, SHORT, isDip, isShort, isAgentStrategy, shortVerdict, analyzeShort, simulateShort, btcDownAt, prof, STRATEGIES, analyzeDip, dipIndicators, contextReadout, dipVerdict, fetchLongCandles, fetch15mCandles, fetch1mCandles, simulateDip, normalizeMarket, closedOnly, btcUpAt, setupLev, riskSizeCoin, ML_FEATURES, ML_FEAT_VER, extractFeatures, trainLogReg, predictProba, walkForwardEval, logLoss, simulateTrade };
