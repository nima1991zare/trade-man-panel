"""ML parity + warm-start test: JS trainLogReg vs Python train_logreg.
Run from the repo root:  python trademan/_ml_parity_test.py
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

from trademan import train_logreg, predict_proba, ML_FEATURES  # noqa: E402


def rows(seed, shift, n=200):
    s = seed
    out = []
    for i in range(n):
        x = []
        for _ in range(len(ML_FEATURES)):
            s = (s * 1103515245 + 12345) & 0x7FFFFFFF
            x.append((s / 0x7FFFFFFF) * 2 + shift)
        s = (s * 1103515245 + 12345) & 0x7FFFFFFF
        out.append({'x': x, 'y': 1 if s / 0x7FFFFFFF > 0.4 else 0})
    return out


def js(payload):
    p = subprocess.run(['node', '-e', JS_SNIPPET], cwd=ROOT, input=json.dumps(payload),
                       capture_output=True, text=True, check=True)
    return json.loads(p.stdout)


JS_SNIPPET = r"""
const a = require('./agent');
let s = '';
process.stdin.on('data', d => s += d).on('end', () => {
  const p = JSON.parse(s);
  const m = a.trainLogReg(p.rows, p.iters, p.lr, p.l2, p.initW, p.initScaler);
  console.log(JSON.stringify({ weights: m.weights, scaler: m.scaler }));
});
"""


def main():
    A, B = rows(1, 0), rows(2, 3)
    iters, lr, l2 = 60, 0.1, 0.002

    # 1) cold start parity
    py = train_logreg(A, iters, lr, l2)
    j = js({'rows': A, 'iters': iters, 'lr': lr, 'l2': l2})
    dmax = max(abs(a - b) for a, b in zip(py['weights'], j['weights']))
    smax = max(abs(a - b) for a, b in zip(py['scaler']['std'], j['scaler']['std']))
    print(f'cold start: max |dW| = {dmax:.2e}, max |dStd| = {smax:.2e}')
    assert dmax < 1e-9 and smax < 1e-9, 'JS/Python train mismatch'

    # 2) warm start on the SAME data must not move the model at all
    same = train_logreg(A, 0, lr, l2, py['weights'], py['scaler'])
    ds = max(abs(a - b) for a, b in zip(same['weights'], py['weights']))
    print(f'warm start, 0 iters, same data: max |dW| = {ds:.2e}  (must be ~0)')
    assert ds < 1e-9

    # 3) warm start on NEW (shifted) data: predictions at 0 iters must equal the old model
    shifted = train_logreg(B, 0, lr, l2, py['weights'], py['scaler'])
    dprev = max(abs(predict_proba(r['x'], {'weights': py['weights'], 'scaler': py['scaler']})
                    - predict_proba(r['x'], shifted)) for r in B)
    print(f'warm start, 0 iters, shifted data: max |dP| = {dprev:.2e}  (old bug: ~0.6)')
    assert dprev < 1e-9, 'rescale is wrong'

    # 4) missing scaler = cold start (no crash, no garbage)
    cold = train_logreg(B, 0, lr, l2, py['weights'], None)
    print('no old scaler -> cold start weights:', [round(w, 6) for w in cold['weights'][:3]], '...')
    assert all(abs(w) < 1e-12 for w in cold['weights'])

    print('ALL PYTHON PARITY CHECKS PASSED')


if __name__ == '__main__':
    main()
