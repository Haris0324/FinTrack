"""
BTC 1-minute prices from several public exchanges, so the pipeline keeps working on servers where
api.binance.com answers "451 restricted location" (Render and GitHub Actions run in the USA).

Order: Binance market-data mirror -> Binance -> Coinbase Exchange -> Kraken (last 12 h only).
Every function returns real exchange data or None; nothing is ever assumed or invented.
"""
from __future__ import annotations

import time
from datetime import datetime, timezone

import requests

UA = {"User-Agent": "FinTrack-pipeline/1.0"}
BINANCE = ["https://data-api.binance.vision/api/v3/klines", "https://api.binance.com/api/v3/klines"]
COINBASE = "https://api.exchange.coinbase.com/products/BTC-USD/candles"
KRAKEN = "https://api.kraken.com/0/public/OHLC"

# (minute, open, high, low, close, volume)
Bar = tuple


def _binance(start_min: int, limit: int) -> tuple[list[Bar], str] | None:
    for url in BINANCE:
        try:
            r = requests.get(url, params={"symbol": "BTCUSDT", "interval": "1m",
                                          "startTime": start_min * 60000, "limit": min(limit, 1000)},
                             timeout=15, headers=UA)
            if r.status_code == 200:
                data = r.json()
                return [(int(k[0]) // 60000, float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]))
                        for k in data], "binance"
        except (requests.RequestException, ValueError):
            continue
    return None


def _coinbase(start_min: int, limit: int) -> tuple[list[Bar], str] | None:
    now_min = int(time.time() // 60)
    end = min(start_min + min(limit, 300) - 1, now_min - 1)   # Coinbase pads future minutes with copies; never ask for them
    if end < start_min:
        return None
    iso = lambda m: datetime.fromtimestamp(m * 60, tz=timezone.utc).isoformat()
    try:
        r = requests.get(COINBASE, params={"granularity": 60, "start": iso(start_min), "end": iso(end)},
                         timeout=15, headers=UA)
        if r.status_code == 200 and isinstance(r.json(), list):
            rows = [(int(c[0]) // 60, float(c[3]), float(c[2]), float(c[1]), float(c[4]), float(c[5])) for c in r.json()]
            return sorted(b for b in rows if start_min <= b[0] < now_min), "coinbase"
    except (requests.RequestException, ValueError, IndexError):
        pass
    return None


def _kraken(start_min: int, limit: int) -> tuple[list[Bar], str] | None:
    if time.time() / 60 - start_min > 715:          # Kraken only serves the last 720 one-minute bars
        return None
    try:
        r = requests.get(KRAKEN, params={"pair": "XBTUSD", "interval": 1, "since": start_min * 60 - 60},
                         timeout=15, headers=UA)
        res = (r.json() or {}).get("result") or {}
        key = next((k for k in res if k != "last"), None)
        if key:
            rows = [(int(c[0]) // 60, float(c[1]), float(c[2]), float(c[3]), float(c[4]), float(c[6])) for c in res[key]]
            rows = [b for b in rows if start_min <= b[0] < int(time.time() // 60)][:limit]
            return rows, "kraken"
    except (requests.RequestException, ValueError, IndexError, StopIteration):
        pass
    return None


_SOURCES = (_binance, _coinbase, _kraken)
last_source = {"name": None}


def bars_from(start_min: int, limit: int = 1000) -> list[Bar]:
    """Up to `limit` closed 1-minute bars starting at `start_min` (epoch minutes) from the first source that answers."""
    for fetch in _SOURCES:
        got = fetch(start_min, limit)
        if got and got[0]:
            last_source["name"] = got[1]
            return got[0]
    return []


def bars_range(start_min: int, end_min: int) -> list[Bar]:
    """All closed bars in [start_min, end_min). Pages through the source; stops early if every source fails."""
    rows: list[Bar] = []
    while start_min < end_min:
        page = [b for b in bars_from(start_min, 1000) if b[0] < end_min]
        if not page:
            break
        rows += page
        nxt = page[-1][0] + 1
        if nxt <= start_min:
            break
        start_min = nxt
    return rows


def open_at(dt: datetime) -> tuple[float, str] | None:
    """Open price of the 1-minute bar that contains `dt` (or the first bar after it), and its source."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    m = int(dt.timestamp() // 60)
    for fetch in _SOURCES:
        got = fetch(m, 5)
        if got and got[0] and got[0][0][0] - m <= 5:
            return round(got[0][0][1], 2), got[1]
    return None


def spot_price() -> float | None:
    for url, pick in (
        ("https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT", lambda d: d["price"]),
        ("https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT", lambda d: d["price"]),
        ("https://api.coinbase.com/v2/prices/BTC-USD/spot", lambda d: d["data"]["amount"]),
        ("https://api.kraken.com/0/public/Ticker?pair=XBTUSD", lambda d: next(iter(d["result"].values()))["c"][0]),
        ("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd", lambda d: d["bitcoin"]["usd"]),
    ):
        try:
            r = requests.get(url, timeout=5, headers=UA)
            if r.status_code == 200:
                return round(float(pick(r.json())), 2)
        except Exception:
            continue
    return None
