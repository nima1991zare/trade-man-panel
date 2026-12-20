"""Trade Man CLI — JSON in on stdin, JSON out on stdout.

  python cli.py analyze  {market, c1h:[...], strategy?}  -> {analysis}
                         strategy: 'dip' (default) | 'dip_bal' | 'dip_wide' | 'auto' (needs 1300+ bars)
  python cli.py train    {rows:[{x,y,r,t}]}               -> {ok, model?, acc?, ...}
  python cli.py predict  {x, model}                       -> {p}
Exit 0 on success, 1 with {"error": ...} on failure.
"""
import json
import sys

from strategy_dip import analyze_dip, DIP_PROFILES
from trademan import predict_proba, train_logreg


def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] not in ('analyze', 'train', 'predict'):
        print(json.dumps({'error': 'use: analyze | train | predict'}))
        return 1
    try:
        payload = json.loads(sys.stdin.read() or '{}')
    except Exception as exc:
        print(json.dumps({'error': f'bad input: {exc}'}))
        return 1
    try:
        cmd = sys.argv[1]
        if cmd == 'analyze':
            sym = str(payload.get('market', 'BTCUSDT')).replace('USDT', '')
            strat = str(payload.get('strategy') or 'dip')
            a = analyze_dip(payload['c1h'], sym, strat if strat in DIP_PROFILES else 'dip',
                            payload.get('rsiMax'), payload.get('rsiPanic'))
            print(json.dumps({'analysis': a}, default=float))
        elif cmd == 'train':
            # ONLINE refine: improve the SAME brain a little (warm start),
            # never replace it. Returns the refined model.
            rows = payload.get('rows') or []
            init_w = payload.get('initW')
            if len(rows) < 10:
                print(json.dumps({'ok': False,
                                  'error': f'Not enough real trades yet ({len(rows)}/10).'}))
                return 0
            model = train_logreg(rows[-300:], iters=150, lr=0.1,
                                 init_w=init_w,
                                 init_scaler=payload.get('initScaler'))
            print(json.dumps({'ok': True, 'model': _jsonable_model(model)}))
        else:
            p = predict_proba(payload['x'], payload.get('model'))
            print(json.dumps({'p': p}))
        return 0
    except Exception as exc:
        print(json.dumps({'error': str(exc)[:200]}))
        return 1


def _jsonable_model(model: dict) -> dict:
    return {'weights': [float(v) for v in model['weights']],
            'scaler': {'mean': [float(v) for v in model['scaler']['mean']],
                       'std': [float(v) for v in model['scaler']['std']]}}


if __name__ == '__main__':
    raise SystemExit(main())
