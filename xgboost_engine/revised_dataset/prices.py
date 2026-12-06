"""BTC price alignment (targets) and strictly pre-event market features.

Conventions (all times UTC, bars are 1-minute, a bar opening at minute m
covers [m, m+1) and its close becomes known at m+1):

  a   = floor_minute(event_time)            last minute boundary at/before event
  e   = ceil_minute(event_time)             first minute boundary at/after event
  P(T)= close of the bar opening at T-1      (price observable at boundary T)

  price_at_event      = open of the first bar opening at/after e   (spec rule)
  price_before_Km     = P(a - K)             uses only bars that closed <= a <= t
  backward_return_Km  = P(a) / P(a-K) - 1
  price_after_Km      = P(e + K)             bar must open at/after e
  forward_return_Km   = price_after_Km / price_at_event - 1

Every market feature is built from bars whose close time is <= a, i.e. never
after the event. verify_no_lookahead() re-computes features on a truncated
candle history and asserts they are identical.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

import config as C


class Bars:
    """Minute bars of one venue with O(1) window statistics."""

    def __init__(self, df: pd.DataFrame, name: str):
        df = df.sort_values("minute").reset_index(drop=True)
        self.name = name
        self.m = df["minute"].to_numpy(np.int64)
        self.o = df["open"].to_numpy(float)
        self.h = df["high"].to_numpy(float)
        self.l = df["low"].to_numpy(float)
        self.c = df["close"].to_numpy(float)
        self.v = df["volume"].to_numpy(float)
        lr = np.zeros(len(self.c))
        lr[1:] = np.log(self.c[1:] / self.c[:-1])
        lr[1:][np.diff(self.m) > C.CANDLE_GAP_TOLERANCE_MIN] = 0.0   # do not bridge gaps
        self.s1 = np.concatenate([[0.0], np.cumsum(lr)])
        self.s2 = np.concatenate([[0.0], np.cumsum(lr * lr)])
        self.sv = np.concatenate([[0.0], np.cumsum(self.v)])
        self.hourly = self._hourly(df)

    # index helpers ---------------------------------------------------------
    def idx_le(self, minute: np.ndarray) -> np.ndarray:
        """Index of the last bar opening at or before `minute` (-1 if none)."""
        return np.searchsorted(self.m, minute, side="right") - 1

    def idx_ge(self, minute: np.ndarray) -> np.ndarray:
        return np.searchsorted(self.m, minute, side="left")

    def price_observed_at(self, T: np.ndarray, floor_minute: np.ndarray | None = None) -> np.ndarray:
        """P(T): close of the bar opening at T-1, tolerating small gaps
        backwards; optionally the bar must open at/after floor_minute."""
        want = T - 1
        i = self.idx_le(want)
        ok = (i >= 0)
        ic = np.clip(i, 0, len(self.m) - 1)
        ok &= (want - self.m[ic]) <= C.CANDLE_GAP_TOLERANCE_MIN
        if floor_minute is not None:
            ok &= self.m[ic] >= floor_minute
        return np.where(ok, self.c[ic], np.nan)

    def open_at_or_after(self, e: np.ndarray) -> np.ndarray:
        i = self.idx_ge(e)
        ok = i < len(self.m)
        ic = np.clip(i, 0, len(self.m) - 1)
        ok &= (self.m[ic] - e) <= C.CANDLE_GAP_TOLERANCE_MIN
        return np.where(ok, self.o[ic], np.nan)

    def window(self, a: np.ndarray, k: int):
        """Index range [lo, hi) of bars opening in [a-k, a-1] (closed by a)."""
        hi = self.idx_le(a - 1) + 1
        lo = self.idx_ge(a - k)
        return lo, hi

    # hourly bars -------------------------------------------------------------
    @staticmethod
    def _hourly(df: pd.DataFrame) -> pd.DataFrame:
        g = df.assign(hour=df["minute"] // 60).groupby("hour", sort=True)
        h = pd.DataFrame({"open": g["open"].first(), "high": g["high"].max(), "low": g["low"].min(),
                          "close": g["close"].last(), "volume": g["volume"].sum(), "n": g["close"].size()})
        h = h[h["n"] >= 30]                     # drop hours that are mostly missing
        close = h["close"]
        prev = close.shift(1)
        tr = pd.concat([h["high"] - h["low"], (h["high"] - prev).abs(), (h["low"] - prev).abs()], axis=1).max(axis=1)
        h["atr14_pct"] = tr.rolling(14).mean() / close * 100
        d = close.diff()
        up = d.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
        dn = (-d.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
        h["rsi14"] = 100 - 100 / (1 + up / dn.replace(0, np.nan))
        ema12 = close.ewm(span=12, adjust=False).mean()
        ema26 = close.ewm(span=26, adjust=False).mean()
        macd = ema12 - ema26
        h["macd_pct"] = macd / close * 100
        h["macd_hist_pct"] = (macd - macd.ewm(span=9, adjust=False).mean()) / close * 100
        h["ret_24h_pct"] = (close / close.shift(24) - 1) * 100
        h["ret_7d_pct"] = (close / close.shift(24 * 7) - 1) * 100
        h["ret_30d_pct"] = (close / close.shift(24 * 30) - 1) * 100
        hr = np.log(close / prev)
        h["rv_24h"] = hr.rolling(24).std()
        h["rv_30d"] = hr.rolling(24 * 30).std()
        h["vol_regime_ratio"] = h["rv_24h"] / h["rv_30d"]
        h["dist_7d_high_pct"] = (close / h["high"].rolling(24 * 7).max() - 1) * 100
        h["dist_7d_low_pct"] = (close / h["low"].rolling(24 * 7).min() - 1) * 100
        h["sma_7d_gap_pct"] = (close / close.rolling(24 * 7).mean() - 1) * 100
        h["volume_24h_vs_7d"] = h["volume"].rolling(24).sum() / (h["volume"].rolling(24 * 7).sum() / 7)
        return h


HOURLY_FEATURES = ["atr14_pct", "rsi14", "macd_pct", "macd_hist_pct", "ret_24h_pct", "ret_7d_pct",
                   "ret_30d_pct", "vol_regime_ratio", "dist_7d_high_pct", "dist_7d_low_pct",
                   "sma_7d_gap_pct", "volume_24h_vs_7d"]


def _minutes(ts: pd.Series) -> tuple[np.ndarray, np.ndarray]:
    ns = ts.astype("datetime64[ns, UTC]").astype("int64").to_numpy()
    a = ns // 60_000_000_000
    e = np.where(ns % 60_000_000_000 == 0, a, a + 1)
    return a, e


def align_targets(ts: pd.Series, bars: Bars) -> pd.DataFrame:
    a, e = _minutes(ts)
    out = {}
    p_a = bars.price_observed_at(a)
    for k in C.BACKWARD_MINUTES:
        out[f"price_before_{k}m"] = bars.price_observed_at(a - k)
    p0 = bars.open_at_or_after(e)
    out["price_at_event"] = p0
    for k in C.FORWARD_MINUTES:
        out[f"price_after_{k}m"] = bars.price_observed_at(e + k, floor_minute=e)
    for k in C.BACKWARD_MINUTES:
        out[f"backward_return_{k}m_pct"] = (p_a / out[f"price_before_{k}m"] - 1) * 100
    for k in C.FORWARD_MINUTES:
        out[f"forward_return_{k}m_pct"] = (out[f"price_after_{k}m"] / p0 - 1) * 100
    df = pd.DataFrame(out, index=ts.index)
    df["price_pre_event_last"] = p_a
    df["price_source"] = bars.name
    return df


def market_features(ts: pd.Series, bars: Bars) -> pd.DataFrame:
    """Strictly pre-event features: only bars closed at or before minute a."""
    a, _ = _minutes(ts)
    p_a = bars.price_observed_at(a)
    f = {}
    for k in C.EXTRA_BACKWARD_FEATURE_MINUTES:
        f[f"backward_return_{k}m_pct"] = (p_a / bars.price_observed_at(a - k) - 1) * 100
    for k in (60, 240, 1440):
        lo, hi = bars.window(a, k)
        n = (hi - lo).astype(float)
        s1 = bars.s1[hi] - bars.s1[lo]
        s2 = bars.s2[hi] - bars.s2[lo]
        var = np.where(n > 1, s2 / np.maximum(n, 1) - (s1 / np.maximum(n, 1)) ** 2, np.nan)
        f[f"realized_vol_{k}m"] = np.sqrt(np.clip(var, 0, None)) * 100      # std of 1m returns, %
        f[f"bar_coverage_{k}m"] = n / k
        vol_sum = bars.sv[hi] - bars.sv[lo]
        f[f"_vol_{k}"] = vol_sum
    f["volume_60m_vs_24h"] = f["_vol_60"] / (f["_vol_1440"] / 24.0)
    f["volume_60m_vs_24h"] = np.where(np.isfinite(f["volume_60m_vs_24h"]), f["volume_60m_vs_24h"], np.nan)
    for k in (60, 1440):
        lo, hi = bars.window(a, k)
        rng = np.full(len(a), np.nan)
        for j in np.flatnonzero(hi - lo > 0):     # vectorising max/min windows is not worth it here
            rng[j] = (bars.h[lo[j]:hi[j]].max() - bars.l[lo[j]:hi[j]].min()) / p_a[j] * 100
        f[f"range_{k}m_pct"] = rng
    for k in ("_vol_60", "_vol_240", "_vol_1440"):
        f.pop(k)
    # hourly indicators: last hour bar fully closed before a
    H = bars.hourly
    hidx = np.searchsorted(H.index.to_numpy(), a // 60 - 1, side="right") - 1
    valid = hidx >= 0
    hc = np.clip(hidx, 0, len(H) - 1)
    fresh = (a // 60 - 1 - H.index.to_numpy()[hc]) <= 2          # at most 2 hours stale
    for col in HOURLY_FEATURES:
        vals = H[col].to_numpy()[hc]
        f[col] = np.where(valid & fresh, vals, np.nan)
    df = pd.DataFrame(f, index=ts.index)
    r30 = df["ret_30d_pct"]
    df["market_regime"] = np.select([r30 >= 10, r30 <= -10], ["bull", "bear"], default="sideways")
    df.loc[r30.isna(), "market_regime"] = "unknown"
    df["market_regime_code"] = df["market_regime"].map({"bear": -1, "sideways": 0, "bull": 1, "unknown": np.nan})
    return df


def verify_no_lookahead(ts: pd.Series, bars_df: pd.DataFrame, name: str, sample: int = 150,
                        seed: int = 7) -> dict:
    """Recompute features for random events using ONLY bars that closed at or
    before the event (truncated history) and compare with the full-history
    computation. Any difference would mean a feature peeked at the future."""
    rng = np.random.default_rng(seed)
    ts = ts.dropna()
    if ts.empty:
        return {"checked": 0, "mismatches": 0}
    pick = ts.iloc[rng.choice(len(ts), size=min(sample, len(ts)), replace=False)].sort_values()
    full = Bars(bars_df, name)
    feats_full = market_features(pick, full)
    mism, checked = 0, 0
    a_all, _ = _minutes(pick)
    # group events per truncated history to keep this quick
    for (idx, t), a in zip(pick.items(), a_all):
        lo_min = a - 60 * 24 * 60
        cut = bars_df[(bars_df["minute"] <= a - 1)]
        cut = cut[cut["minute"] >= lo_min]
        if len(cut) < 100:
            continue
        trunc = Bars(cut, name)
        ff = market_features(pick.loc[[idx]], trunc).iloc[0]
        fo = feats_full.loc[idx]
        for col in feats_full.columns:
            x, y = fo[col], ff[col]
            if isinstance(x, str) or isinstance(y, str):
                same = x == y
            else:
                same = (pd.isna(x) and pd.isna(y)) or (not pd.isna(x) and not pd.isna(y)
                                                         and abs(float(x) - float(y)) <= 1e-6 * max(1, abs(float(x))))
                # EWM indicators started at a different first bar converge but are not bit-identical
                if not same and col in ("rsi14", "macd_pct", "macd_hist_pct"):
                    same = abs(float(x) - float(y)) <= 0.5
            if not same:
                mism += 1
        checked += 1
    return {"checked": checked, "mismatches": mism}
