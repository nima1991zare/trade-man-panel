/**
 * New York close zone, a deterministic 5-minute research strategy inspired by
 * https://www.instagram.com/p/Dft5nbkuB34/ . Paper/backtest only.
 *
 * The clip describes a zone around the last 5-minute candle before 17:00 New
 * York time, a move away (spike/channel/range), and an entry on a return with
 * a pin bar or three-push reversal. The thresholds below are explicit research
 * assumptions; the clip does not specify them. No live order path imports this.
 */
'use strict';

const BAR = 300_000;
const DAY = 86_400_000;
const DEFAULTS = Object.freeze({
  departureAtr: 0.8,       // move beyond the zone before a return can qualify
  touchAtr: 0.15,          // tolerance around the zone edge
  wickBodyRatio: 1.5,     // reversal wick relative to body
  closeFraction: 0.65,    // pin bar closes in directional top/bottom 35%
  pushLookback: 7,        // bars available for a three-push pattern
  maxSignalBars: 144,     // 12 hours after the close candle
  stopAtrBuffer: 0.15,
  maxRiskAtr: 3,
  fee: 0.0013,            // per side, matching the existing backtest assumption
  targetsR: [1, 2, 3, 4], // equal quarters; stop holds for remaining quarters
});
const nyParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
});

function nyClock(t) {
  const p = Object.fromEntries(nyParts.formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, weekday: p.weekday };
}
function isCloseBar(t) {
  const p = nyClock(t);
  return p.hour === 16 && p.minute === 55 && p.weekday !== 'Sat' && p.weekday !== 'Sun';
}
function validBar(b) {
  return b && Number.isFinite(b.t) && [b.o, b.h, b.l, b.c].every(Number.isFinite)
    && b.h >= Math.max(b.o, b.c) && b.l <= Math.min(b.o, b.c) && b.l > 0;
}
function atrAt(bars, i, period = 14) {
  let sum = 0, n = 0;
  for (let k = Math.max(0, i - period + 1); k <= i; k++) {
    const b = bars[k], prior = k ? bars[k - 1].c : b.c;
    sum += Math.max(b.h - b.l, Math.abs(b.h - prior), Math.abs(b.l - prior));
    n++;
  }
  return sum / n;
}
function pinBar(b, side, P) {
  const span = b.h - b.l, body = Math.max(Math.abs(b.c - b.o), span * 0.05);
  if (!(span > 0)) return false;
  return side === 'buy'
    ? (Math.min(b.o, b.c) - b.l >= P.wickBodyRatio * body && (b.c - b.l) / span >= P.closeFraction && b.c > b.o)
    : (b.h - Math.max(b.o, b.c) >= P.wickBodyRatio * body && (b.h - b.c) / span >= P.closeFraction && b.c < b.o);
}
function threePush(bars, i, side, lookback) {
  if (i < 4) return false;
  const start = Math.max(0, i - lookback);
  const prior = bars.slice(start, i);
  // Three successively deeper local extremes, then a reversal close.
  const xs = [];
  for (let j = 1; j < prior.length - 1; j++) {
    const a = prior[j];
    if (side === 'buy' ? a.l < prior[j - 1].l && a.l <= prior[j + 1].l
      : a.h > prior[j - 1].h && a.h >= prior[j + 1].h) xs.push(a);
  }
  const last = xs.slice(-3);
  if (last.length < 3) return false;
  const deeper = side === 'buy'
    ? last[0].l > last[1].l && last[1].l > last[2].l
    : last[0].h < last[1].h && last[1].h < last[2].h;
  return deeper && (side === 'buy' ? bars[i].c > bars[i - 1].h : bars[i].c < bars[i - 1].l);
}

function signals(bars, options = {}) {
  const P = { ...DEFAULTS, ...options }, out = [];
  let zone = null;
  for (let i = 14; i < bars.length - 1; i++) {
    const b = bars[i];
    if (!validBar(b) || (i && b.t - bars[i - 1].t !== BAR)) { zone = null; continue; }
    if (isCloseBar(b.t)) {
      zone = { t: b.t, day: nyClock(b.t).day, high: b.h, low: b.l, atr: atrAt(bars, i),
        departure: null, used: false, closeIndex: i };
      continue;
    }
    if (!zone || zone.used || i - zone.closeIndex > P.maxSignalBars) continue;
    const atr = zone.atr, tol = atr * P.touchAtr;
    if (!(atr > 0)) continue;
    // A full excursion must happen on a *previous* bar; current bar may retest.
    const touchesZone = b.l <= zone.high + tol && b.h >= zone.low - tol;
    const side = touchesZone ? zone.departure : null;
    if (side) {
      const trigger = pinBar(b, side, P) ? 'pin-bar'
        : threePush(bars, i, side, P.pushLookback) ? 'three-push' : null;
      const confirms = side === 'buy' ? b.c > zone.high : b.c < zone.low;
      const entryBar = bars[i + 1];
      if (trigger && confirms && validBar(entryBar) && entryBar.t - b.t === BAR) {
        const entry = entryBar.o;
        const stop = side === 'buy' ? Math.min(zone.low, b.l) - atr * P.stopAtrBuffer
          : Math.max(zone.high, b.h) + atr * P.stopAtrBuffer;
        const risk = Math.abs(entry - stop);
        if ((side === 'buy' ? entry > stop : entry < stop) && risk <= P.maxRiskAtr * atr) {
          out.push({ side, trigger, zoneDay: zone.day, zoneT: zone.t, signalT: b.t,
            entryT: entryBar.t, entryIndex: i + 1, entry, stop, risk,
            zoneHigh: zone.high, zoneLow: zone.low, atr,
            targets: P.targetsR.map(r => entry + (side === 'buy' ? 1 : -1) * r * risk) });
          zone.used = true;
        }
      }
    }
    if (b.c > zone.high + P.departureAtr * atr) zone.departure = 'buy';
    else if (b.c < zone.low - P.departureAtr * atr) zone.departure = 'sell';
  }
  return out;
}

function simulate(bars, s, options = {}) {
  const P = { ...DEFAULTS, ...options }, side = s.side, sign = side === 'buy' ? 1 : -1;
  let filled = 0, gross = 0, exitT = null, exit = null, outcome = 'end-of-data';
  for (let i = s.entryIndex; i < bars.length && i < s.entryIndex + P.maxSignalBars; i++) {
    const b = bars[i];
    if (!validBar(b) || (i > s.entryIndex && b.t - bars[i - 1].t !== BAR)) break;
    // Stop first when a bar touches both stop and target; gap fills at open.
    if (side === 'buy' ? b.l <= s.stop : b.h >= s.stop) {
      exit = side === 'buy' ? Math.min(b.o, s.stop) : Math.max(b.o, s.stop);
      gross += (1 - filled / s.targets.length) * sign * (exit - s.entry) / s.entry;
      exitT = b.t; outcome = 'stop'; break;
    }
    while (filled < s.targets.length && (side === 'buy' ? b.h >= s.targets[filled] : b.l <= s.targets[filled])) {
      gross += sign * (s.targets[filled] - s.entry) / s.entry / s.targets.length;
      filled++;
    }
    if (filled === s.targets.length) { exit = s.targets.at(-1); exitT = b.t; outcome = 'target-4'; break; }
    exit = b.c; exitT = b.t;
  }
  if (outcome === 'end-of-data' && exit != null) {
    gross += (1 - filled / s.targets.length) * sign * (exit - s.entry) / s.entry;
    if (bars.length >= s.entryIndex + P.maxSignalBars
      && exitT === bars[s.entryIndex + P.maxSignalBars - 1].t)
      outcome = 'time-stop';
  }
  const pct = gross - 2 * P.fee;
  return { ...s, exit, exitT, outcome, targetsFilled: filled, pct, r: pct * s.entry / s.risk };
}

function replay(bars, options = {}) {
  if (!Array.isArray(bars)) throw new TypeError('Expected 5-minute candles');
  for (let i = 0; i < bars.length; i++) {
    if (!validBar(bars[i]) || (i && bars[i].t <= bars[i - 1].t)) throw new Error(`Invalid or unordered candle at ${i}`);
  }
  return signals(bars, options).map(s => simulate(bars, s, options));
}

module.exports = { BAR, DEFAULTS, nyClock, isCloseBar, pinBar, threePush, signals, simulate, replay };
