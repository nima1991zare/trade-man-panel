/** Paper Lab variants that can be staged without editing trading code again. */
const agent = require('./agent');

const LAB_KEYS = Object.freeze({
  base: 'dip', bal: 'dip_bal', wide: 'dip_wide', short: 'rally_short',
  t30: 'lab_t30', t36: 'lab_t36', p12: 'lab_p12', p18: 'lab_p18',
  nopanic: 'lab_nopanic', downdip: 'lab_downdip', mr15: 'lab_mr15', grid15: 'lab_grid15',
});
const CUSTOM_IDS = new Set(['t30', 't36', 'p12', 'p18', 'nopanic', 'downdip', 'mr15', 'grid15']);

function snapshot(id) {
  const key = LAB_KEYS[id];
  if (!key) return null;
  const base = { id, key, kind: 'dip', profile: 'dip', trend: agent.DIP.rsiMax, panic: agent.DIP.rsiPanic,
    tpAtr: 1, slAtr: 4, maxBars: 48 };
  if (id === 'bal') return { ...base, profile: 'dip_bal', tpAtr: 1.5, slAtr: 3 };
  if (id === 'wide') return { ...base, profile: 'dip_wide', tpAtr: 2, slAtr: 3 };
  if (id === 'short') return { ...base, kind: 'short', profile: 'rally', tpAtr: 1.5, slAtr: 1.5, maxBars: 24 };
  if (id === 't30') return { ...base, trend: 30 };
  if (id === 't36') return { ...base, trend: 36 };
  if (id === 'p12') return { ...base, panic: 12 };
  if (id === 'p18') return { ...base, panic: 18 };
  if (id === 'nopanic') return { ...base, panic: 0 };
  if (id === 'downdip') return { ...base, kind: 'down', profile: 'downdip', rsiMin: agent.DIP.rsiPanic,
    rsiMax: 22, tpAtr: 0.7, slAtr: 4, maxBars: 12 };
  if (id === 'mr15') return { id, key, kind: 'mr15', profile: 'mr15', timeframe: 15,
    bbPeriod: 20, bbStdDev: 2, rsiPeriod: 14, rsiMax: 30, adxPeriod: 14, adxMax: 50,
    emaPeriod: 200, tpAtr: 2, slAtr: 5, maxBars: 32 };
  if (id === 'grid15') return { id, key, kind: 'grid15', profile: 'grid15', timeframe: 15,
    emaPeriod: 200, atrPeriod: 14, spacingAtr: 0.5, maxLevels: 20, capitalFraction: 0.02,
    takeProfitPct: 0.004, catastrophicStop: -0.25, portfolioStop: 0.25, feePerSide: 0.0013 };
  return base;
}

function validSpec(spec) {
  if (!spec || !CUSTOM_IDS.has(spec.id) || LAB_KEYS[spec.id] !== spec.key) return false;
  if (spec.kind === 'mr15') return spec.id === 'mr15' && spec.profile === 'mr15' && spec.timeframe === 15 && spec.emaPeriod === 200
    && spec.bbPeriod === 20 && spec.bbStdDev === 2 && spec.rsiMax === 30 && spec.adxMax === 50 && spec.tpAtr === 2 && spec.slAtr === 5 && spec.maxBars === 32;
  if (spec.kind === 'grid15') return spec.id === 'grid15' && spec.profile === 'grid15' && spec.timeframe === 15 && spec.emaPeriod === 200
    && spec.atrPeriod === 14 && spec.spacingAtr === 0.5 && spec.maxLevels === 20 && spec.capitalFraction === 0.02
    && spec.takeProfitPct === 0.004 && spec.catastrophicStop === -0.25 && spec.portfolioStop === 0.25 && spec.feePerSide === 0.0013;
  if (spec.kind === 'down') return spec.profile === 'downdip' && spec.rsiMin >= 0 && spec.rsiMax <= 100;
  return spec.kind === 'dip' && spec.profile === 'dip' && spec.trend >= 0 && spec.trend < 100 && spec.panic >= 0 && spec.panic < 100;
}

// Synchronous and exception-safe. Existing global Dip thresholds are restored
// before the next account or strategy is analyzed.
function withThresholds(spec, fn) {
  const oldTrend = agent.DIP.rsiMax, oldPanic = agent.DIP.rsiPanic;
  agent.DIP.rsiMax = spec.trend;
  agent.DIP.rsiPanic = spec.panic;
  try { return fn(); } finally { agent.DIP.rsiMax = oldTrend; agent.DIP.rsiPanic = oldPanic; }
}

function verdict(candles, I, i, symbol, spec, btcDown) {
  if (spec.kind === 'grid15') return grid15Verdict(candles, i, symbol, spec, I);
  if (spec.kind === 'mr15') return meanReversionVerdict(candles, i, symbol, spec);
  if (spec.kind !== 'down') return withThresholds(spec, () => agent.dipVerdict(candles, I, i, symbol, spec.profile));
  const bar = candles[i], rsi = I.rsi[i], atr = I.atr[i];
  const down = bar.c < I.e200[i] && bar.c < I.e1200[i];
  const zone = rsi >= spec.rsiMin && rsi < spec.rsiMax;
  const ok = down && btcDown === 1 && zone && atr > 0;
  const checks = [
    { name: 'Coin below EMA200 and EMA1200', ok: down },
    { name: 'BTC below EMA200 and EMA1200', ok: btcDown === 1 },
    { name: `RSI ${rsi.toFixed(1)} between ${spec.rsiMin} and ${spec.rsiMax}`, ok: zone },
  ];
  const base = { symbol, strategy: 'downdip', setup: 'down', bias: 'Long', close: bar.c, barT: bar.t,
    rsi, rsiPrev: I.rsi[i - 1], atr, ema50: I.e50[i], ema200: I.e200[i], ema1200: I.e1200[i],
    checks, freshDip: !(I.rsi[i - 1] >= spec.rsiMin && I.rsi[i - 1] < spec.rsiMax) };
  if (!ok) return { ...base, grade: 'Skip', reason: checks.find(x => !x.ok)?.name || 'No setup' };
  return { ...base, grade: 'A+', reason: 'Downtrend oversold bounce', entry: bar.c,
    sl: bar.c - spec.slAtr * atr, tp1: bar.c + spec.tpAtr * atr, tp2: bar.c + spec.tpAtr * atr,
    risk: spec.slAtr * atr, pattern: 'down-dip', maxHours: spec.maxBars };
}

function grid15Verdict(candles, i, symbol, spec = snapshot('grid15'), I = agent.dipIndicators(candles)) {
  const b = candles[i], atr = I.atr[i], ema200 = I.e200[i], up = b.c > ema200;
  const base = { symbol, strategy: 'grid15', setup: 'grid-level', bias: 'Long', close: b.c, barT: b.t,
    atr, ema200, timeframe: '15m', pattern: 'ema200-atr-grid', capitalFraction: spec.capitalFraction,
    spacingAtr: spec.spacingAtr, maxLevels: spec.maxLevels, portfolioStop: spec.portfolioStop, regimeUp: up };
  if (!up || !(atr > 0)) return { ...base, grade: 'Skip', reason: !up ? 'Price below EMA200' : 'ATR unavailable' };
  return { ...base, grade: 'A+', reason: '15m EMA200 grid level', entry: b.c,
    tp1: b.c * (1 + spec.takeProfitPct), tp2: b.c * (1 + spec.takeProfitPct),
    sl: b.c * (1 + spec.catastrophicStop), risk: b.c * Math.abs(spec.catastrophicStop) };
}

function meanReversionIndicators(candles, spec = snapshot('mr15')) {
  const n = candles.length, close = candles.map(x => x.c), sma = new Array(n).fill(null), sd = new Array(n).fill(null), ema = new Array(n).fill(null);
  for (let i = spec.bbPeriod - 1; i < n; i++) { const w = close.slice(i - spec.bbPeriod + 1, i + 1), m = w.reduce((s, x) => s + x, 0) / spec.bbPeriod; sma[i] = m; sd[i] = Math.sqrt(w.reduce((s, x) => s + (x - m) ** 2, 0) / spec.bbPeriod); }
  const k = 2 / (spec.emaPeriod + 1); ema[spec.emaPeriod - 1] = close.slice(0, spec.emaPeriod).reduce((s, x) => s + x, 0) / spec.emaPeriod;
  for (let i = spec.emaPeriod; i < n; i++) ema[i] = close[i] * k + ema[i - 1] * (1 - k);
  const rsi = new Array(n).fill(null); let ag = 0, al = 0;
  for (let i = 1; i <= spec.rsiPeriod; i++) { const d = close[i] - close[i - 1]; ag += Math.max(d, 0) / spec.rsiPeriod; al += Math.max(-d, 0) / spec.rsiPeriod; }
  rsi[spec.rsiPeriod] = al ? 100 - 100 / (1 + ag / al) : 100;
  for (let i = spec.rsiPeriod + 1; i < n; i++) { const d = close[i] - close[i - 1]; ag = (ag * (spec.rsiPeriod - 1) + Math.max(d, 0)) / spec.rsiPeriod; al = (al * (spec.rsiPeriod - 1) + Math.max(-d, 0)) / spec.rsiPeriod; rsi[i] = al ? 100 - 100 / (1 + ag / al) : 100; }
  const adx = new Array(n).fill(null), tr = new Array(n).fill(0), pdm = new Array(n).fill(0), mdm = new Array(n).fill(0); let st = 0, sp = 0, sm = 0, seed = [];
  for (let i = 1; i < n; i++) { const up = candles[i].h - candles[i - 1].h, dn = candles[i - 1].l - candles[i].l; pdm[i] = up > dn && up > 0 ? up : 0; mdm[i] = dn > up && dn > 0 ? dn : 0; tr[i] = Math.max(candles[i].h - candles[i].l, Math.abs(candles[i].h - close[i - 1]), Math.abs(candles[i].l - close[i - 1])); if (i <= spec.adxPeriod) { st += tr[i]; sp += pdm[i]; sm += mdm[i]; } else { st = st - st / spec.adxPeriod + tr[i]; sp = sp - sp / spec.adxPeriod + pdm[i]; sm = sm - sm / spec.adxPeriod + mdm[i]; } if (i >= spec.adxPeriod && st > 0) { const p = 100 * sp / st, m = 100 * sm / st, dx = p + m ? 100 * Math.abs(p - m) / (p + m) : 0; seed.push(dx); if (seed.length === spec.adxPeriod) adx[i] = seed.reduce((s, x) => s + x, 0) / spec.adxPeriod; else if (seed.length > spec.adxPeriod) adx[i] = (adx[i - 1] * (spec.adxPeriod - 1) + dx) / spec.adxPeriod; } }
  return { sma, sd, ema, rsi, adx };
}

function meanReversionVerdict(candles, i, symbol, spec = snapshot('mr15'), I = meanReversionIndicators(candles, spec)) {
  const b = candles[i], lower = I.sma[i] - spec.bbStdDev * I.sd[i], checks = [
    { name: 'Close above EMA200', ok: b.c > I.ema[i] }, { name: 'Close below lower Bollinger Band', ok: spec.useAdx === false ? b.c <= lower : b.c < lower },
    { name: `${spec.useAdx === false ? 'RSI at or below' : 'RSI below'} ${spec.rsiMax}`, ok: spec.useAdx === false ? I.rsi[i] <= spec.rsiMax : I.rsi[i] < spec.rsiMax }, ...(spec.useAdx === false ? [] : [{ name: `ADX below ${spec.adxMax}`, ok: I.adx[i] < spec.adxMax }])];
  const base = { symbol, strategy: spec.profile, setup: 'mean-reversion', bias: 'Long', close: b.c, barT: b.t,
    rsi: I.rsi[i], atr: b.c * 0.01, checks, pattern: 'bb-rsi-adx-ema200', timeframe: '15m' };
  if (checks.some(x => !x.ok)) return { ...base, grade: 'Skip', reason: checks.find(x => !x.ok).name };
  return { ...base, grade: 'A+', reason: '15m regime-filtered mean reversion', entry: b.c,
    sl: b.c * (1 - spec.slAtr / 100), tp1: b.c * (1 + spec.tpAtr / 100), tp2: b.c * (1 + spec.tpAtr / 100), risk: b.c * spec.slAtr / 100, maxHours: spec.maxBars / 4 };
}

function simulateMeanReversion(c, i, A, spec = snapshot('mr15'), fee = 0.0013) {
  const entry = c[i + 1]?.o; if (!(entry > 0)) return null; const tpPct = spec.tpAtr / 100, slPct = spec.slAtr / 100, tp = entry * (1 + tpPct), sl = entry * (1 - slPct);
  for (let k = i + 1; k < c.length; k++) { const pnl = (c[k].c - entry) / entry; let exit = null, out = '';
    if (pnl >= tpPct) { exit = c[k].c; out = 'take-profit'; } else if (pnl <= -slPct) { exit = c[k].c; out = 'stop-loss'; }
    else if (k - i >= spec.maxBars) { exit = c[k].c; out = 'time-stop'; }
    if (exit != null) { const pct = (exit * (1 - fee)) / (entry * (1 + fee)) - 1; return { entry, tp, sl, pct, r: pct / slPct, out, bars: k - i, barMs: 15 * 60e3 }; }
  } return null;
}

module.exports = { LAB_KEYS, CUSTOM_IDS, snapshot, validSpec, verdict, grid15Verdict, meanReversionIndicators, meanReversionVerdict, simulateMeanReversion };
