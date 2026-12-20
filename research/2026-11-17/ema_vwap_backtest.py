"""Independent, read-only EMA/VWAP research on Binance Vision monthly archives.

No account credentials, exchange order APIs, live-agent imports, or panel files.
Run: python ema_vwap_backtest.py
"""
from __future__ import annotations

import csv
import io
import json
import math
import statistics
import zipfile
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path.home() / "AppData/Local/Temp/ema-vwap-binance-202511-202610"
OUT = Path(__file__).with_name("ema-vwap-results.json")
SYMBOLS = ["BTC", "ETH", "XRP", "BNB", "SOL", "DOGE", "TRX", "ADA", "HYPE", "LINK"]
START = int(datetime(2025, 11, 1, tzinfo=timezone.utc).timestamp() * 1000)
END = int(datetime(2026, 11, 1, tzinfo=timezone.utc).timestamp() * 1000)
FEE = 0.0005  # assumed taker fee per side; user's actual tier may differ
SLIP = 0.0005  # price slippage each side, in addition to fees


def read_zip_rows(path):
    with zipfile.ZipFile(path) as z:
        with z.open(next(x for x in z.namelist() if x.endswith(".csv"))) as raw:
            yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8"))


def load(symbol):
    bars, funding = [], {}
    for f in sorted((ROOT / "klines").glob(f"{symbol}USDT-15m-*.zip")):
        for x in read_zip_rows(f):
            t = int(x["open_time"])
            if t < START - 31 * 86400000 or t >= END:
                continue
            bars.append((t, float(x["open"]), float(x["high"]), float(x["low"]), float(x["close"]), float(x["volume"])))
    for f in sorted((ROOT / "fundingRate").glob(f"{symbol}USDT-fundingRate-*.zip")):
        for x in read_zip_rows(f):
            t = int(x["calc_time"])
            if START <= t < END:
                funding[t] = float(x["last_funding_rate"])
    bars.sort()
    gaps = [(bars[i - 1][0], bars[i][0]) for i in range(1, len(bars)) if bars[i][0] - bars[i - 1][0] != 900000]
    if gaps or any((b[5] <= 0 and b[0] >= START) or b[2] < max(b[1], b[4]) or b[3] > min(b[1], b[4]) for b in bars):
        raise ValueError(f"{symbol}: bad candles; gap examples={gaps[:3]}")
    expected = int((END - START) / 900000)
    test_count = sum(START <= b[0] < END for b in bars)
    if test_count != expected:
        raise ValueError(f"{symbol}: {test_count} test bars, expected {expected}")
    return bars, funding


def load_flow(symbol, bars):
    """Confirmed-bar aggressor buy share from Binance Vision kline quote volumes."""
    by_time = {}
    for f in sorted((ROOT / "klines").glob(f"{symbol}USDT-15m-*.zip")):
        for x in read_zip_rows(f):
            t = int(x["open_time"])
            if START - 31 * 86400000 <= t < END:
                quote = float(x["quote_volume"])
                buy = float(x["taker_buy_quote_volume"])
                by_time[t] = buy / quote if quote > 0 else math.nan
    values = [by_time.get(b[0], math.nan) for b in bars]
    if any(not math.isfinite(x) or x < 0 or x > 1 for x in values):
        raise ValueError(f"{symbol}: invalid taker flow")
    return values


def features(bars, ema_len=9, vol_len=20, pivot_len=3, flow=None):
    n = len(bars)
    ema = [math.nan] * n
    vwap = [math.nan] * n
    atr = [math.nan] * n
    volume_sma = [math.nan] * n
    lows = [math.nan] * n
    highs = [math.nan] * n
    lower_low = [False] * n
    higher_high = [False] * n
    lower_high = [False] * n
    higher_low = [False] * n
    h1_trend = [0] * n
    ema200 = [math.nan] * n
    high20 = [math.nan] * n
    low20 = [math.nan] * n
    rsi2 = [math.nan] * n
    bb_mean = [math.nan] * n
    bb_std = [math.nan] * n
    a = 2 / (ema_len + 1)
    accum_pv = accum_v = 0.0
    prior_day = None
    tr_seed = []
    sum_tr = 0.0
    vol_window = deque()
    vol_sum = 0.0
    last_lo = prev_lo = last_hi = prev_hi = math.nan
    h1_closes = []
    h1_ema = math.nan
    gain2 = loss2 = None
    for i, (t, o, h, l, c, v) in enumerate(bars):
        if i >= 20:
            high20[i] = max(bars[j][2] for j in range(i - 20, i))
            low20[i] = min(bars[j][3] for j in range(i - 20, i))
        if i >= 19:
            close_window = [bars[j][4] for j in range(i - 19, i + 1)]
            bb_mean[i] = statistics.mean(close_window)
            bb_std[i] = statistics.pstdev(close_window)
        if i >= 1:
            delta = c - bars[i - 1][4]
            g, q = max(delta, 0), max(-delta, 0)
            if i == 2:
                prior_delta = bars[1][4] - bars[0][4]
                gain2 = (max(prior_delta, 0) + g) / 2
                loss2 = (max(-prior_delta, 0) + q) / 2
            elif i > 2:
                gain2 = (gain2 + g) / 2
                loss2 = (loss2 + q) / 2
            if i >= 2:
                rsi2[i] = 100 if loss2 == 0 else 100 - 100 / (1 + gain2 / loss2)
        day = t // 86400000
        if day != prior_day:
            accum_pv = accum_v = 0.0
            prior_day = day
        accum_pv += (h + l + c) / 3 * v
        accum_v += v
        vwap[i] = accum_pv / accum_v
        ema[i] = c if i == 0 else a * c + (1 - a) * ema[i - 1]
        ema200[i] = c if i == 0 else ema200[i - 1] + 2 / 201 * (c - ema200[i - 1])
        if len(vol_window) == vol_len:
            volume_sma[i] = vol_sum / vol_len
            vol_sum -= vol_window.popleft()
        vol_window.append(v)
        vol_sum += v
        tr = h - l if i == 0 else max(h - l, abs(h - bars[i - 1][4]), abs(l - bars[i - 1][4]))
        if i < 14:
            tr_seed.append(tr)
            if i == 13:
                atr[i] = sum(tr_seed) / 14
        else:
            atr[i] = (atr[i - 1] * 13 + tr) / 14
        k = i - pivot_len
        if k >= pivot_len:
            left, right = k - pivot_len, k + pivot_len
            candidate_low, candidate_high = bars[k][3], bars[k][2]
            if all(candidate_low < bars[j][3] for j in range(left, right + 1) if j != k):
                prev_lo, last_lo = last_lo, candidate_low
            if all(candidate_high > bars[j][2] for j in range(left, right + 1) if j != k):
                prev_hi, last_hi = last_hi, candidate_high
        lows[i], highs[i] = last_lo, last_hi
        if math.isfinite(prev_lo) and math.isfinite(prev_hi):
            higher_low[i] = last_lo > prev_lo
            higher_high[i] = last_hi > prev_hi
            lower_low[i] = last_lo < prev_lo
            lower_high[i] = last_hi < prev_hi
        # At each 15m bar, last completed hour has no lookahead.
        if i >= 4 and t % 3600000 == 0:
            h1_close = bars[i - 1][4]
            h1_closes.append(h1_close)
            h1_ema = h1_close if len(h1_closes) == 1 else h1_ema + 2 / 201 * (h1_close - h1_ema)
        if len(h1_closes) >= 200:
            h1_trend[i] = 1 if bars[i - (i % 4) - 1][4] > h1_ema else -1
    return dict(ema=ema, vwap=vwap, atr=atr, volume_sma=volume_sma, lows=lows, highs=highs,
                high20=high20, low20=low20, rsi2=rsi2, ema200=ema200,
                bb_mean=bb_mean, bb_std=bb_std, flow=flow,
                hh=higher_high, hl=higher_low, lh=lower_high, ll=lower_low, trend=h1_trend)


def backtest(bars, funding, ft, variant=None, period=(START, END)):
    v = variant or {}
    rr = v.get("rr", 2.0)
    vm = v.get("vol_multiple", 1.2)
    atr_buffer = v.get("atr_buffer", 0.2)
    max_stop = v.get("max_stop", 0.03)
    exit_mode = v.get("exit", "fixed")
    candle_atr = v.get("candle_atr")
    structure = v.get("structure", False)
    trend = v.get("trend", False)
    style = v.get("style", "ema_vwap")
    equity = 10000.0
    peak = equity
    max_dd = 0.0
    pending = None
    pos = None
    trades = []
    skipped = defaultdict(int)
    day = -1
    day_start = equity
    streak = 0
    total_fee = total_slippage = total_funding = 0.0
    ambiguous_intrabar = 0
    exposure = []
    daily_equity = []
    last_mtm = equity
    last_bar_i = None
    bar_ms = bars[1][0] - bars[0][0]
    for i in range(1, len(bars)):
        t, o, h, l, c, vol = bars[i]
        if t < period[0]:
            continue
        if t >= period[1]:
            break
        last_bar_i = i
        this_day = t // 86400000
        if this_day != day:
            if day != -1:
                daily_equity.append(last_mtm)
            day = this_day
            day_start = last_mtm
            streak = 0
        entered_now = False
        if pending is not None and pos is None:
            side, stop = pending
            pending = None
            entry = o * (1 + side * SLIP)
            distance = side * (entry - stop)
            if distance <= 0 or distance / entry > max_stop:
                skipped["entry_gap_or_stop"] += 1
            else:
                qty = min(equity * 0.005 / distance, equity * 5 / entry)
                target = entry + side * rr * distance
                if target > 0 and qty > 0:
                    fee = qty * entry * FEE
                    slip = qty * abs(entry - o)
                    equity -= fee
                    total_fee += fee
                    total_slippage += slip
                    pos = dict(side=side, entry=entry, stop=stop, target=target, qty=qty, entry_t=t,
                               entry_equity=equity + fee, fees=fee, funding=0.0, slip=slip)
                    entered_now = True
                    exposure.append(qty * entry / (equity + fee))
        if pos is not None:
            side = pos["side"]
            # A position held across the settlement boundary pays/receives funding
            # even if its protective barrier is touched later in that candle.
            if t in funding and not entered_now and not pos.get("early_exit"):
                charge = -side * pos["qty"] * o * funding[t]
                equity += charge
                pos["funding"] += charge
                total_funding += charge
            # If both barriers touch within the same 15m candle, take the stop first.
            stop_hit = (l <= pos["stop"]) if side == 1 else (h >= pos["stop"])
            target_hit = (h >= pos["target"]) if side == 1 else (l <= pos["target"])
            reason = None
            raw_exit = None
            if pos.get("early_exit"):
                raw_exit = o
                reason = "early"
            elif stop_hit:
                raw_exit = min(o, pos["stop"]) if side == 1 else max(o, pos["stop"])
                reason = "stop"
                ambiguous_intrabar += int(target_hit)
            elif target_hit:
                raw_exit = pos["target"]
                reason = "target"
            if reason:
                exit_price = raw_exit * (1 - side * SLIP)
                gross = side * pos["qty"] * (exit_price - pos["entry"])
                fee = pos["qty"] * exit_price * FEE
                slip = pos["qty"] * abs(exit_price - raw_exit)
                equity += gross - fee
                total_fee += fee
                total_slippage += slip
                pnl = gross - fee - pos["fees"] + pos["funding"]
                trades.append(dict(t=t, side=side, pnl=pnl, R=pnl / (pos["entry_equity"] * 0.005),
                                   reason=reason, bars=(t - pos["entry_t"]) / bar_ms + 1,
                                   leverage=pos["qty"] * pos["entry"] / pos["entry_equity"]))
                streak = streak + 1 if pnl < 0 else 0
                pos = None
        # Mark to market at every close for drawdown and daily kill-switch.
        mtm = equity if pos is None else equity + pos["side"] * pos["qty"] * (c - pos["entry"])
        last_mtm = mtm
        peak = max(peak, mtm)
        max_dd = max(max_dd, (peak - mtm) / peak)
        if pos is not None:
            pos["early_exit"] = ((exit_mode == "ema" and (c < ft["ema"][i] if pos["side"] == 1 else c > ft["ema"][i]))
                                 or (exit_mode == "vwap" and (c < ft["vwap"][i] if pos["side"] == 1 else c > ft["vwap"][i])))
        if pos is not None or pending is not None or mtm <= day_start * 0.98 or streak >= 3 or equity <= 0:
            continue
        if i + 1 >= len(bars) or bars[i + 1][0] >= period[1]:
            continue
        if style == "ema_vwap" and t // 86400000 != bars[i - 1][0] // 86400000:
            continue  # no crossover caused solely by UTC VWAP reset
        e, w, a, vs = ft["ema"][i], ft["vwap"][i], ft["atr"][i], ft["volume_sma"][i]
        if not (math.isfinite(a) and math.isfinite(vs) and vol > vm * vs):
            continue
        if candle_atr is not None and h - l > candle_atr * a:
            continue
        if style == "ema_vwap":
            direction = 1 if ft["ema"][i - 1] <= ft["vwap"][i - 1] and e > w and c > e and c > w else (-1 if ft["ema"][i - 1] >= ft["vwap"][i - 1] and e < w and c < e and c < w else 0)
        elif style == "vwap_reclaim":
            direction = 1 if bars[i - 1][4] <= ft["vwap"][i - 1] and c > w and c > e else (-1 if bars[i - 1][4] >= ft["vwap"][i - 1] and c < w and c < e else 0)
        elif style == "breakout20":
            direction = 1 if c > ft["high20"][i] and ft["trend"][i] == 1 else (-1 if c < ft["low20"][i] and ft["trend"][i] == -1 else 0)
        elif style == "rsi2_rebound":
            direction = 1 if ft["rsi2"][i - 1] < 10 and c > bars[i - 1][4] and ft["trend"][i] == 1 else (-1 if ft["rsi2"][i - 1] > 90 and c < bars[i - 1][4] and ft["trend"][i] == -1 else 0)
        elif style == "slow_breakout":
            direction = 1 if c > ft["high20"][i] and c > ft["ema200"][i] else (-1 if c < ft["low20"][i] and c < ft["ema200"][i] else 0)
        elif style == "flow_trend":
            ratio = ft["flow"][i]
            direction = 1 if ratio >= 0.60 and c > e and ft["trend"][i] == 1 else (-1 if ratio <= 0.40 and c < e and ft["trend"][i] == -1 else 0)
        elif style == "flow_breakout":
            ratio = ft["flow"][i]
            direction = 1 if ratio >= 0.60 and c > ft["high20"][i] and ft["trend"][i] == 1 else (-1 if ratio <= 0.40 and c < ft["low20"][i] and ft["trend"][i] == -1 else 0)
        elif style == "bb_reversion":
            mid, sd = ft["bb_mean"][i], ft["bb_std"][i]
            direction = 1 if c < mid - 2 * sd and ft["trend"][i] == 1 else (-1 if c > mid + 2 * sd and ft["trend"][i] == -1 else 0)
        else:
            raise ValueError(style)
        if not direction:
            continue
        if trend and ft["trend"][i] != direction:
            continue
        if structure and not (ft["hh"][i] and ft["hl"][i] and c > ft["lows"][i] if direction == 1 else ft["lh"][i] and ft["ll"][i] and c < ft["highs"][i]):
            continue
        if style in ("breakout20", "rsi2_rebound", "slow_breakout", "flow_trend", "flow_breakout", "bb_reversion"):
            stop = c - direction * v.get("stop_atr", 1.5) * a
        else:
            pivot = ft["lows"][i] if direction == 1 else ft["highs"][i]
            if not math.isfinite(pivot):
                continue
            stop = pivot - direction * atr_buffer * a
        if stop <= 0 or direction * (c - stop) <= 0 or direction * (c - stop) / c > max_stop:
            skipped["structural_stop"] += 1
            continue
        pending = (direction, stop)
    if pos is not None:
        raw = bars[last_bar_i][4]
        exit_price = raw * (1 - pos["side"] * SLIP)
        gross = pos["side"] * pos["qty"] * (exit_price - pos["entry"])
        fee = pos["qty"] * exit_price * FEE
        equity += gross - fee
        total_fee += fee
        total_slippage += pos["qty"] * abs(exit_price - raw)
        pnl = gross - fee - pos["fees"] + pos["funding"]
        trades.append(dict(t=period[1], side=pos["side"], pnl=pnl, R=pnl / (pos["entry_equity"] * 0.005), reason="period_end", bars=0, leverage=pos["qty"] * pos["entry"] / pos["entry_equity"]))
    daily_equity.append(equity)
    wins = [x["pnl"] for x in trades if x["pnl"] > 0]
    losses = [x["pnl"] for x in trades if x["pnl"] < 0]
    daily_returns = [daily_equity[j] / daily_equity[j - 1] - 1 for j in range(1, len(daily_equity)) if daily_equity[j - 1] > 0]
    sharpe = statistics.mean(daily_returns) / statistics.stdev(daily_returns) * math.sqrt(365) if len(daily_returns) > 2 and statistics.stdev(daily_returns) else None
    downside = [min(x, 0) for x in daily_returns]
    ddev = math.sqrt(statistics.mean(x * x for x in downside)) if downside else 0
    sortino = statistics.mean(daily_returns) / ddev * math.sqrt(365) if ddev else None
    def streak_max(win):
        best = cur = 0
        for tr in trades:
            cur = cur + 1 if (tr["pnl"] > 0) == win else 0
            best = max(best, cur)
        return best
    return dict(return_pct=(equity / 10000 - 1) * 100, equity=equity, trades=len(trades),
                win_rate=100 * len(wins) / len(trades) if trades else 0,
                profit_factor=sum(wins) / -sum(losses) if losses else None,
                gross_profit=sum(wins), gross_loss=sum(losses), max_drawdown_pct=100 * max_dd,
                avg_win=statistics.mean(wins) if wins else None, avg_loss=statistics.mean(losses) if losses else None,
                expectancy=statistics.mean(x["pnl"] for x in trades) if trades else None,
                avg_net_R=statistics.mean(x["R"] for x in trades) if trades else None,
                sharpe=sharpe, sortino=sortino, max_win_streak=streak_max(True), max_loss_streak=streak_max(False),
                longs=sum(x["side"] == 1 for x in trades), shorts=sum(x["side"] == -1 for x in trades),
                long_pnl=sum(x["pnl"] for x in trades if x["side"] == 1),
                short_pnl=sum(x["pnl"] for x in trades if x["side"] == -1),
                commission=total_fee, slippage=total_slippage, funding=total_funding,
                avg_leverage=statistics.mean(exposure) if exposure else None,
                max_leverage=max(exposure) if exposure else None,
                stop_count=sum(x["reason"] == "stop" for x in trades),
                target_count=sum(x["reason"] == "target" for x in trades),
                early_count=sum(x["reason"] == "early" for x in trades),
                ambiguous_intrabar=ambiguous_intrabar,
                median_hold_hours=statistics.median(x["bars"] for x in trades) * bar_ms / 3600000 if trades else None,
                held_over_24h=sum(x["bars"] * bar_ms > 86400000 for x in trades),
                skipped=dict(skipped))


def main():
    global FEE, SLIP
    variants = {"baseline": {}, "ema_exit": {"exit": "ema"}, "vwap_exit": {"exit": "vwap"},
                "hour_trend": {"trend": True}, "candle_2atr": {"candle_atr": 2.0},
                "structure": {"structure": True}, "rr_1": {"rr": 1}, "rr_1_5": {"rr": 1.5},
                "rr_2_5": {"rr": 2.5}, "rr_3": {"rr": 3}}
    cut1 = START + (END - START) * 6 // 10
    cut2 = START + (END - START) * 8 // 10
    results = {"source": "Binance Vision USD-M perpetual monthly 15m + fundingRate", "period": [START, END],
               "fee_per_side": FEE, "slippage_per_side": SLIP, "variants": variants,
               "splits": [START, cut1, cut2, END], "symbols": {}}
    sensitivity = {"zero_cost": [], "double_slippage": []}
    for symbol in SYMBOLS:
        bars, funding = load(symbol)
        ft = features(bars)
        row = {"bar_count": len(bars), "funding_count": len(funding), "tests": {}}
        for name, variant in variants.items():
            row["tests"][name] = backtest(bars, funding, ft, variant)
        row["periods"] = {label: backtest(bars, funding, ft, {}, period)
                          for label, period in [("train", (START, cut1)), ("validation", (cut1, cut2)), ("test", (cut2, END))]}
        results["symbols"][symbol] = row
        saved_fee, saved_slip = FEE, SLIP
        FEE, SLIP = 0.0, 0.0
        sensitivity["zero_cost"].append((symbol, backtest(bars, funding, ft)["return_pct"]))
        FEE, SLIP = saved_fee, 0.001
        sensitivity["double_slippage"].append((symbol, backtest(bars, funding, ft)["return_pct"]))
        FEE, SLIP = saved_fee, saved_slip
        print(symbol, "baseline", row["tests"]["baseline"]["return_pct"], "trades", row["tests"]["baseline"]["trades"], flush=True)
        OUT.write_text(json.dumps(results, indent=2), encoding="utf-8")
    results["sensitivity"] = sensitivity
    OUT.write_text(json.dumps(results, indent=2), encoding="utf-8")
    print("Saved", OUT)


if __name__ == "__main__":
    main()
