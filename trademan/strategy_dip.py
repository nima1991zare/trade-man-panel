"""Dip strategy — Python twin of agent.js analyzeDip / dipVerdict.

Long only, 1h closed bars.
  Trend Dip: close > EMA200 AND close > EMA1200, RSI(14, Wilder) < 33
  Panic Dip: NOT in that uptrend, RSI(14, Wilder) < 15
  Exit:      TP = entry + 1 ATR (all), SL = entry - 4 ATR, or after 48h
Same math and check names as the JS engine (parity is tested).
"""
from __future__ import annotations

import time
from typing import Dict, List

DIP = {'rsiMax': 33, 'rsiPanic': 15, 'tpAtr': 1, 'slAtr': 4, 'maxBars': 48,
       'minBars': 1300}
# exit profiles of the same entry (twin of agent.js DIP_PROFILES)
DIP_PROFILES = {'dip': {'tpAtr': 1, 'slAtr': 4},
                'dip_bal': {'tpAtr': 1.5, 'slAtr': 3},
                'dip_wide': {'tpAtr': 2, 'slAtr': 3},
                'downdip': {'tpAtr': 0.7, 'slAtr': 4, 'maxBars': 12},
                'auto': {'tpAtr': 1, 'slAtr': 4}}  # Trade Man picks at open


def prof(key: str) -> Dict:
    return {**DIP, **DIP_PROFILES.get(key, DIP_PROFILES['dip'])}


def _ema(values: List[float], span: int) -> List[float]:
    k = 2.0 / (span + 1)
    out: List[float] = []
    e = values[0]
    for v in values:
        e = v * k + e * (1 - k)
        out.append(e)
    return out


def _rsi_wilder(close: List[float], n: int = 14) -> List[float]:
    out = [50.0] * len(close)
    g = l = 0.0
    for i in range(1, len(close)):
        d = close[i] - close[i - 1]
        up, dn = max(d, 0.0), max(-d, 0.0)
        if i <= n:
            g += up / n
            l += dn / n
        else:
            g = (g * (n - 1) + up) / n
            l = (l * (n - 1) + dn) / n
        if i >= n:
            out[i] = 100.0 if l == 0 else 100.0 - 100.0 / (1 + g / l)
    return out


def _atr_wilder(candles: List[dict], n: int = 14) -> List[float]:
    out: List[float] = []
    a = total = 0.0
    for i, b in enumerate(candles):
        if i:
            p = candles[i - 1]['c']
            tr = max(b['h'] - b['l'], abs(b['h'] - p), abs(b['l'] - p))
        else:
            tr = b['h'] - b['l']
        if i < n:
            total += tr
            a = total / (i + 1)
        else:
            a = (a * (n - 1) + tr) / n
        out.append(a)
    return out


def dip_indicators(candles: List[dict]) -> Dict:
    c = [x['c'] for x in candles]
    v = [x.get('v') or 0 for x in candles]
    vol_sma20 = [sum(v[i - 19:i + 1]) / 20.0 if i >= 19 else 0.0
                 for i in range(len(v))]
    return {'c': c, 'e50': _ema(c, 50), 'e200': _ema(c, 200),
            'e1200': _ema(c, 1200), 'rsi': _rsi_wilder(c, 14),
            'atr': _atr_wilder(candles, 14), 'volSma20': vol_sma20}


def _need(I: Dict, k: int) -> float:
    """RSI line on bar k: uptrend -> Trend Dip (33), otherwise Panic Dip (15)."""
    up = I['c'][k] > I['e200'][k] and I['c'][k] > I['e1200'][k]
    return DIP['rsiMax'] if up else DIP['rsiPanic']


def _js_fixed(x: float, n: int = 1) -> str:
    """JS toFixed (half away from zero on the decimal string), for identical texts."""
    return f"{x:.{n}f}"


def dip_verdict(candles: List[dict], I: Dict, i: int, symbol: str,
                key: str = 'dip') -> Dict:
    P = prof(key)
    key = key if key in DIP_PROFILES else 'dip'
    last = candles[i]
    close, atr = last['c'], I['atr'][i]
    rsi, rsi_prev = I['rsi'][i], I['rsi'][i - 1]
    up1, up2 = close > I['e200'][i], close > I['e1200'][i]
    up = up1 and up2
    need = DIP['rsiMax'] if up else DIP['rsiPanic']
    dip = rsi < need
    fresh = not (I['rsi'][i - 1] < _need(I, i - 1))
    if up:
        checks = [
            {'name': 'Uptrend: above EMA200 (~8 days)', 'ok': True},
            {'name': 'Uptrend: above EMA1200 (~50 days)', 'ok': True},
            {'name': f"RSI {_js_fixed(rsi)} " + ('— dip!' if dip else f"(Trend Dip needs under {DIP['rsiMax']})"),
             'ok': dip},
        ]
    else:
        checks = [
            {'name': f"No uptrend ({'above' if up1 else 'below'} EMA200, {'above' if up2 else 'below'} EMA1200) — Panic Dip rules",
             'ok': True},
            {'name': f"RSI {_js_fixed(rsi)} " + ('— panic sell-off!' if dip else f"(Panic Dip needs under {DIP['rsiPanic']})"),
             'ok': dip},
        ]
    base = {'symbol': symbol, 'strategy': key, 'setup': 'trend' if up else 'panic',
            'bias': 'Long', 'close': close, 'barT': last['t'], 'rsi': rsi,
            'rsiPrev': rsi_prev, 'atr': atr, 'freshDip': fresh,
            'ema50': I['e50'][i], 'ema200': I['e200'][i],
            'ema1200': I['e1200'][i], 'checks': checks}
    if not (dip and atr > 0):
        bad = next((x for x in checks if not x['ok']), None)
        return {**base, 'grade': 'Skip',
                'reason': bad['name'] if bad else 'No setup'}
    sl = close - P['slAtr'] * atr
    tp = close + P['tpAtr'] * atr
    aw = sorted(x for x in I['atr'][max(0, i - 20):i + 1] if x > 0)
    med = aw[len(aw) // 2] if aw else atr
    return {
        **base, 'grade': 'A+',
        'reason': 'Uptrend + RSI dip' if up else f"Panic sell-off (RSI < {DIP['rsiPanic']})",
        'entry': close, 'sl': sl, 'tp1': tp, 'tp2': tp, 'risk': close - sl,
        'pattern': 'rsi-dip' if up else 'panic-dip',
        'maxHours': DIP['maxBars'],
        'invalidation': f"{P['slAtr']}x ATR ({P['slAtr'] * atr:.4g})",
        'extAtr': abs(close - I['e50'][i]) / atr,
        'volRatio': (last.get('v', 0) / I['volSma20'][i]
                     if I['volSma20'][i] > 0 else 1),
        'trigConf': min(1.0, (need - rsi) / 15),
        'trendGap': (close - I['e200'][i]) / atr,
        'atrReg': atr / med if med > 0 else 1,
        'drop24': (close - I['c'][i - 24]) / atr if i >= 24 else 0,
        'gap1200': (close - I['e1200'][i]) / atr,
    }


def _closed_only(candles, bar_ms: int = 3600_000):
    if candles and candles[-1].get('t', 0) + bar_ms > time.time() * 1000:
        return candles[:-1]
    return candles


def analyze_dip(candles, symbol: str, key: str = 'dip', rsi_max=None, rsi_panic=None) -> Dict:
    key = key if key in DIP_PROFILES else 'dip'
    # live thresholds from the panel's settings (a promoted Paper Lab variant); one call per process
    num = lambda v: int(v) if float(v).is_integer() else float(v)  # 33 stays "33" like in JS
    if rsi_max is not None:
        DIP['rsiMax'] = num(rsi_max)
    if rsi_panic is not None:
        DIP['rsiPanic'] = num(rsi_panic)
    candles = _closed_only(list(candles or []))
    if len(candles) < DIP['minBars']:
        return {'symbol': symbol, 'strategy': key, 'bias': 'No Trade',
                'grade': 'Skip',
                'reason': f"Not enough candles (need {DIP['minBars']}+)",
                'checks': []}
    return dip_verdict(candles, dip_indicators(candles), len(candles) - 1,
                       symbol, key)
