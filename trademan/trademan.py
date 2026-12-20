"""Trade Man — the ML machine. Learns ONLY from real closed trades.

Separate file from the strategy: strategy finds setups, Trade Man learns
which setups actually win and vetoes the bad ones.

Model: logistic regression (batch gradient descent, deterministic, no
dependencies beyond the standard library + math). Features, in fixed order
(v6, computed by agent.js extractFeatures — this file mirrors it):
  ['setup','pullAtr','rsiPos','rsiMom','volRatio','trigConf','trendGap',
   'atrReg','btcUp','hourSin','hourCos','drop24','gap1200']
(no per-coin flags: with tens of lessons they only memorize noise)
Label: win = 1 if net trade R > 0 else 0.

Rules Trade Man enforces on himself:
- silent until 30 real lessons (never bluffs with no data)
- training refuses under 10 lessons
- walk-forward: trains on oldest 80%, tested on newest 20% (never in-sample)
- a new brain replaces the old one only if it scores better on fresh trades
"""
from __future__ import annotations

import math
from typing import Dict, List

ML_FEATURES = ['setup', 'pullAtr', 'rsiPos', 'rsiMom', 'volRatio',
               'trigConf', 'trendGap', 'atrReg', 'btcUp', 'hourSin',
               'hourCos', 'drop24', 'gap1200']
ML_FEAT_VER = 6
MIN_SAMPLES = 30
VETO_P = 0.45


def _cap(v, lo, hi):
    try:
        v = float(v or 0)
    except (TypeError, ValueError):
        v = 0.0
    return min(hi, max(lo, v))


def extract_features(setup: Dict, market: str) -> List[float]:
    """Twin of agent.js extractFeatures (v6)."""
    import datetime as _dt
    rsi = float(setup.get('rsi') if setup.get('rsi') is not None else 50)
    rsi_prev = float(setup.get('rsiPrev')
                     if setup.get('rsiPrev') is not None else rsi)
    atr_reg = float(setup.get('atrReg') or 0)
    hour = _dt.datetime.utcfromtimestamp((setup.get('barT') or 0) / 1000).hour
    h = hour * math.pi / 12
    btc = setup.get('btcUp')
    return [
        0.0 if setup.get('setup') == 'panic' else 1.0,
        _cap(setup.get('extAtr'), 0, 3),
        _cap((rsi - 50) / 10, -4, 2),
        _cap((rsi - rsi_prev) / 5, -2, 2),
        _cap(setup.get('volRatio'), 0, 3),
        _cap(setup.get('trigConf'), 0, 1),
        _cap(setup.get('trendGap'), -10, 10) / 2,
        _cap(atr_reg, 0, 4) if atr_reg > 0 else 1.0,
        0.5 if btc is None else float(btc),
        math.sin(h), math.cos(h),
        _cap(setup.get('drop24'), -12, 6) / 3,
        _cap(setup.get('gap1200'), -20, 20) / 5,
    ]


def _sigmoid(z: float) -> float:
    z = max(-30.0, min(30.0, z))
    return 1.0 / (1.0 + math.exp(-z))


def _rescale_w(init_w: List[float], init_scaler: dict, mean: List[float],
               std: List[float]) -> List[float]:
    """Express weights learned on the OLD scaler in the NEW scaler (exactly the
    same model). Without this a warm start is a random point in feature space."""
    n = len(ML_FEATURES)
    w = [0.0] * (n + 1)
    if not init_w or len(init_w) != n + 1:
        return w
    old = init_scaler or {}
    om, os_ = old.get('mean'), old.get('std')
    if not (isinstance(om, list) and isinstance(os_, list)
            and len(om) == n and len(os_) == n):
        return w  # no old scaler -> cannot translate -> cold start
    w[0] = float(init_w[0])
    for j in range(n):
        old_std = os_[j] or 1.0
        w[j + 1] = init_w[j + 1] * (std[j] or 1.0) / old_std
        w[0] += init_w[j + 1] * (mean[j] - om[j]) / old_std
    return w


def train_logreg(rows: List[dict], iters: int = 600, lr: float = 0.15,
                 l2: float = 0.002, init_w: List[float] = None,
                 init_scaler: dict = None) -> dict:
    """rows: [{x:[...], y:0|1}]. Returns {weights:[b,w...], scaler:{mean,std}}.
    init_w + init_scaler: warm start — online learning keeps improving the SAME
    brain instead of replacing it (weights are rescaled to the new scaler)."""
    n = len(ML_FEATURES)
    mean = [0.0] * n
    for r in rows:
        for j in range(n):
            mean[j] += r['x'][j]
    mean = [v / len(rows) for v in mean]
    std = [0.0] * n
    for r in rows:
        for j in range(n):
            std[j] += (r['x'][j] - mean[j]) ** 2
    std = [(v / max(1, len(rows))) ** 0.5 or 1.0 for v in std]
    w = _rescale_w(init_w, init_scaler, mean, std)
    for _ in range(iters):
        grad = [0.0] * (n + 1)
        for r in rows:
            z = w[0] + sum(w[j + 1] * ((r['x'][j] - mean[j]) / std[j]) for j in range(n))
            err = _sigmoid(z) - r['y']
            grad[0] += err
            for j in range(n):
                grad[j + 1] += err * ((r['x'][j] - mean[j]) / std[j])
        w[0] -= lr * grad[0] / len(rows)
        for j in range(n):
            w[j + 1] -= lr * (grad[j + 1] / len(rows) + l2 * w[j + 1])
    return {'weights': w, 'scaler': {'mean': mean, 'std': std}}


def predict_proba(x: List[float], model: dict) -> float:
    if not model or not model.get('weights') or not model.get('scaler'):
        return 0.5
    w = model['weights']
    mean = model['scaler']['mean']
    std = model['scaler']['std']
    z = w[0] + sum(w[j + 1] * ((x[j] - mean[j]) / (std[j] or 1.0))
                   for j in range(len(ML_FEATURES)))
    return _sigmoid(z)


def walk_forward_eval(rows: List[dict]) -> dict:
    """Train on oldest 80%, score newest 20%. Returns metrics + challenger."""
    ordered = sorted(rows, key=lambda r: r.get('t') or 0)
    cut = int(len(ordered) * 0.8)
    train, recent = ordered[:cut], ordered[cut:]
    if len(train) < 10 or len(recent) < 5:
        return {'ok': False, 'error': 'Not enough history to test honestly.'}
    model = train_logreg(train)
    hit = sum(1 for r in recent
              if (1 if predict_proba(r['x'], model) >= 0.5 else 0) == r['y'])
    return {'ok': True, 'model': model, 'acc': hit / len(recent),
            'nRecent': len(recent),
            'meanR': sum(r.get('r') or 0 for r in recent) / len(recent)}
