"""Isolated 4h/8h trend-following research with trailing ATR stops."""
import json
import math
from pathlib import Path

import ema_vwap_backtest as bt

OUT = Path(__file__).with_name("trend-following-results.json")
CUT1 = bt.START + (bt.END - bt.START) * 6 // 10
CUT2 = bt.START + (bt.END - bt.START) * 8 // 10


def aggregate(source, funding, multiple):
    bars = []
    for i in range(0, len(source), multiple):
        chunk = source[i:i+multiple]
        if len(chunk) != multiple:
            break
        bars.append((chunk[0][0], chunk[0][1], max(x[2] for x in chunk),
                     min(x[3] for x in chunk), chunk[-1][4], sum(x[5] for x in chunk)))
    width = multiple * 900000
    rates = {}
    for t, rate in funding.items():
        key = t - t % width
        rates[key] = rates.get(key, 0) + rate
    return bars, rates


def indicators(bars, fast, slow):
    a, b, atr = [], [], []
    for i, (_, o, h, l, c, _) in enumerate(bars):
        a.append(c if i == 0 else a[-1] + 2 / (fast + 1) * (c - a[-1]))
        b.append(c if i == 0 else b[-1] + 2 / (slow + 1) * (c - b[-1]))
        tr = h - l if i == 0 else max(h-l, abs(h-bars[i-1][4]), abs(l-bars[i-1][4]))
        atr.append(tr if i == 0 else (atr[-1] * 13 + tr) / 14)
    return a, b, atr


def run(bars, funding, fast=20, slow=100, stop_atr=2.5, period=(bt.START, bt.END), slope_exit=True):
    ef, es, atr = indicators(bars, fast, slow)
    equity = peak = 10000.0
    max_dd = 0.0
    pos = None
    pending = 0
    trades = wins = 0
    gross_win = gross_loss = 0.0
    fee_total = slip_total = funding_total = 0.0
    exposures = []
    last_mark = equity
    day = None
    day_start = equity
    streak = 0
    last_i = None
    for i in range(slow + 10, len(bars)):
        t, o, h, l, c, vol = bars[i]
        if t < period[0]:
            continue
        if t >= period[1]:
            break
        last_i = i
        newday = t // 86400000
        if day != newday:
            day, day_start, streak = newday, last_mark, 0
        entered_now = False
        if pos and pos.get("exit_next"):
            raw = o
            exitp = raw * (1 - pos["side"] * bt.SLIP)
            fee = pos["qty"] * exitp * bt.FEE
            pnl = pos["side"] * pos["qty"] * (exitp - pos["entry"]) - fee - pos["fee"] + pos["funding"]
            equity += pos["side"] * pos["qty"] * (exitp - pos["entry"]) - fee
            fee_total += fee
            slip_total += pos["qty"] * abs(exitp-raw)
            gross_win += max(pnl, 0)
            gross_loss += min(pnl, 0)
            wins += pnl > 0
            trades += 1
            streak = streak + 1 if pnl < 0 else 0
            pos = None
        if pending and pos is None:
            side = pending
            pending = 0
            entry = o * (1 + side * bt.SLIP)
            dist = stop_atr * atr[i - 1]
            if dist > 0 and dist / entry <= 0.08:
                qty = min(equity * 0.005 / dist, equity * 5 / entry)
                exposures.append(qty * entry / equity)
                fee = qty * entry * bt.FEE
                equity -= fee
                fee_total += fee
                slip_total += qty * abs(entry-o)
                pos = {"side": side, "entry": entry, "qty": qty, "fee": fee,
                       "stop": entry-side*dist, "funding": 0.0}
                entered_now = True
        if pos:
            side = pos["side"]
            if t in funding and not entered_now:
                f = -side * pos["qty"] * o * funding[t]
                equity += f
                funding_total += f
                pos["funding"] += f
            hit = l <= pos["stop"] if side == 1 else h >= pos["stop"]
            if hit:
                raw = min(o, pos["stop"]) if side == 1 else max(o, pos["stop"])
                exitp = raw * (1 - side * bt.SLIP)
                fee = pos["qty"] * exitp * bt.FEE
                pnl = side * pos["qty"] * (exitp - pos["entry"]) - fee - pos["fee"] + pos["funding"]
                equity += side * pos["qty"] * (exitp - pos["entry"]) - fee
                fee_total += fee
                slip_total += pos["qty"] * abs(exitp-raw)
                gross_win += max(pnl, 0)
                gross_loss += min(pnl, 0)
                wins += pnl > 0
                trades += 1
                streak = streak + 1 if pnl < 0 else 0
                pos = None
            else:
                # Update trailing stop only after the completed candle.
                pos["stop"] = max(pos["stop"], c-stop_atr*atr[i]) if side == 1 else min(pos["stop"], c+stop_atr*atr[i])
                if (side == 1 and (ef[i] < es[i] or (slope_exit and ef[i] < ef[i-1]))) or (side == -1 and (ef[i] > es[i] or (slope_exit and ef[i] > ef[i-1]))):
                    pos["exit_next"] = True
        mark = equity if pos is None else equity + pos["side"]*pos["qty"]*(c-pos["entry"])
        last_mark = mark
        peak = max(peak, mark)
        max_dd = max(max_dd, (peak-mark)/peak)
        if pos is None and pending == 0 and mark > day_start*0.98 and streak < 3 and i+1<len(bars) and bars[i+1][0]<period[1]:
            signal = 1 if ef[i] > es[i] and ef[i] > ef[i-1] and c > es[i] else (-1 if ef[i] < es[i] and ef[i] < ef[i-1] and c < es[i] else 0)
            pending = signal
    if pos and last_i is not None:
        raw = bars[last_i][4]
        exitp = raw * (1-pos["side"]*bt.SLIP)
        fee = pos["qty"]*exitp*bt.FEE
        pnl = pos["side"]*pos["qty"]*(exitp-pos["entry"])-fee-pos["fee"]+pos["funding"]
        equity += pos["side"]*pos["qty"]*(exitp-pos["entry"])-fee
        fee_total += fee
        slip_total += pos["qty"]*abs(exitp-raw)
        gross_win += max(pnl,0)
        gross_loss += min(pnl,0)
        wins += pnl>0
        trades += 1
    return {"return_pct": (equity/10000-1)*100, "trades": trades,
            "win_rate": wins/trades*100 if trades else 0,
            "profit_factor": gross_win/-gross_loss if gross_loss else None,
            "max_drawdown_pct": max_dd*100, "commission": fee_total,
            "slippage": slip_total, "funding": funding_total,
            "avg_used_leverage": sum(exposures)/len(exposures) if exposures else None,
            "max_used_leverage": max(exposures) if exposures else None}


if __name__ == "__main__":
    variants = {"4h_20_100_2_5atr": (16,20,100,2.5,True),
                "4h_20_100_3atr": (16,20,100,3.0,True),
                "8h_10_50_2_5atr": (32,10,50,2.5,True),
                "8h_10_50_3atr": (32,10,50,3.0,True),
                "4h_20_100_3atr_cross_exit": (16,20,100,3.0,False),
                "8h_10_50_3atr_cross_exit": (32,10,50,3.0,False)}
    out = {name: {"train": {}, "validation": {}, "test": {}, "full_year": {}} for name in variants}
    for symbol in bt.SYMBOLS:
        source, fund = bt.load(symbol)
        for name, (multiple, fast, slow, stop_atr, slope_exit) in variants.items():
            bars, funding = aggregate(source, fund, multiple)
            for label, period in (("train",(bt.START,CUT1)),("validation",(CUT1,CUT2)),
                                  ("test",(CUT2,bt.END)),("full_year",(bt.START,bt.END))):
                out[name][label][symbol] = run(bars, funding, fast, slow, stop_atr, period, slope_exit)
        print(symbol, flush=True)
        OUT.write_text(json.dumps(out, indent=2), encoding="utf-8")
    print("Saved", OUT)
