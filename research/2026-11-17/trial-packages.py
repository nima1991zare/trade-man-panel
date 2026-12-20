"""Isolated trials of external research packages. Never connects to Nobitex orders."""
import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).parent
CACHE = Path(r'C:\Users\nima1\AppData\Local\Temp\nobitex-research-20261115')
WATCH = ['ETHUSDT', 'GRAMUSDT', 'DOTUSDT', 'XRPUSDT', 'XLMUSDT', 'ADAUSDT', 'SOLUSDT', 'ZECUSDT']

def smc_trial():
    import pandas as pd
    from smartmoneyconcepts import smc
    out = {}
    for market in WATCH:
        candles = json.loads((CACHE / (market + '.json')).read_text())
        df = pd.DataFrame(candles).rename(columns={'o':'open','h':'high','l':'low','c':'close','v':'volume'})
        fvg = smc.fvg(df)
        bull = [int(i + 1) for i, v in enumerate(fvg['FVG']) if v == 1 and i + 2 < len(df)]
        # The FVG on candle i needs candle i+1. Signal may use it only at i+1 close.
        out[market] = {'bars':len(df), 'bullConfirmedIndices':bull}
        print(market, len(bull), 'confirmed bullish FVGs', flush=True)
    (HERE / 'smc-fvg-signals.json').write_text(json.dumps(out))

def tv_trial():
    from tvDatafeed import TvDatafeed, Interval
    tv = TvDatafeed()  # no credentials; research only
    for exchange in ('NOBITEX','BINANCE'):
        try:
            bars = tv.get_hist(symbol='ETHUSDT', exchange=exchange, interval=Interval.in_1_hour, n_bars=100)
            print(exchange, 'bars', 0 if bars is None else len(bars), flush=True)
            if bars is not None and len(bars):
                print(exchange, 'last_bar_utc', str(bars.index[-1]), flush=True)
        except Exception as exc:
            print(exchange, 'error', type(exc).__name__, str(exc)[:120], flush=True)

if __name__ == '__main__':
    os.environ.setdefault('PYTHONIOENCODING','utf-8')
    {'smc':smc_trial,'tv':tv_trial}[sys.argv[1]]()
