'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./strategy_ny_close');

function bar(t, o, h, l, c) { return { t, o, h, l, c, v: 1 }; }
function sample() {
  const anchor = Date.parse('2026-11-16T21:55:00Z'); // 16:55 New York, EST
  const bars = [];
  for (let j = -14; j < 0; j++) bars.push(bar(anchor + j * S.BAR, 100, 100.5, 99.5, 100));
  bars.push(bar(anchor, 100, 101, 99, 100));              // close zone
  bars.push(bar(anchor + S.BAR, 101.5, 104, 101.2, 103)); // departure
  bars.push(bar(anchor + 2 * S.BAR, 101, 101.8, 99.5, 101.6)); // pin bar retest
  bars.push(bar(anchor + 3 * S.BAR, 101.7, 102.2, 101.4, 102)); // entry
  bars.push(bar(anchor + 4 * S.BAR, 102, 109, 101.9, 108));
  return bars;
}

test('selects the New York 16:55 candle across daylight saving time', () => {
  assert.equal(S.isCloseBar(Date.parse('2026-07-01T20:55:00Z')), true);
  assert.equal(S.isCloseBar(Date.parse('2026-11-16T21:55:00Z')), true);
  assert.equal(S.isCloseBar(Date.parse('2026-07-01T21:55:00Z')), false);
  assert.equal(S.isCloseBar(Date.parse('2026-11-14T21:55:00Z')), false); // Saturday
});
test('waits for a departure and confirmed retest before next-bar entry', () => {
  const bars = sample();
  const sig = S.signals(bars);
  assert.equal(sig.length, 1);
  assert.equal(sig[0].side, 'buy');
  assert.equal(sig[0].trigger, 'pin-bar');
  assert.equal(sig[0].entry, 101.7);
  assert.equal(S.signals(bars.filter((_, i) => i !== 15)).length, 0);
});
test('stop takes priority over targets within a candle', () => {
  const bars = sample();
  const sig = S.signals(bars)[0];
  bars[18] = bar(bars[18].t, 101.7, sig.targets[3] + 1, sig.stop - 1, 102);
  const trade = S.simulate(bars, sig);
  assert.equal(trade.outcome, 'stop');
  assert.equal(trade.targetsFilled, 0);
  assert.ok(trade.pct < 0);
});
