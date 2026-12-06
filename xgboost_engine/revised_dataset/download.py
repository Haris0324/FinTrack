"""Cached, polite downloads of the public research datasets and BTC candles.

Only metadata-bearing research releases and Binance's official public
archive are downloaded. No publisher website is crawled. Each file's URL,
retrieval time and SHA-256 are written to raw_sources/_download_log.json and
reproduced in source_manifest.csv.
"""

from __future__ import annotations

import hashlib
import io
import json
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import requests

import config as C

import threading
from concurrent.futures import ThreadPoolExecutor

LOG_PATH = C.RAW_DIR / "_download_log.json"
_LOG_LOCK = threading.RLock()


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _load_log() -> dict:
    with _LOG_LOCK:
        if LOG_PATH.exists():
            try:
                return json.loads(LOG_PATH.read_text())
            except json.JSONDecodeError:
                return {}
        return {}


def _save_log(log: dict) -> None:
    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = LOG_PATH.with_suffix(".tmp")
    tmp.write_text(json.dumps(log, indent=2, sort_keys=True))
    tmp.replace(LOG_PATH)


def _record(dest: Path, entry: dict) -> None:
    with _LOG_LOCK:
        log = _load_log()
        log[str(dest)] = entry
        _save_log(log)


def fetch(url: str, dest: Path, *, retries: int = 4, pause: float = 0.3) -> Path | None:
    """Download url to dest once; later runs reuse the cached file."""
    if dest.exists() and dest.stat().st_size > 0:
        if str(dest) not in _load_log():
            _record(dest, {"url": url, "retrieved_at_utc": None, "sha256": _sha256(dest)})
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(retries):
        try:
            with requests.get(url, headers=C.HTTP_HEADERS, timeout=120, stream=True) as r:
                if r.status_code == 404:
                    return None
                r.raise_for_status()
                tmp = dest.with_suffix(dest.suffix + ".part")
                with open(tmp, "wb") as f:
                    for chunk in r.iter_content(1 << 20):
                        f.write(chunk)
                tmp.replace(dest)
            _record(dest, {
                "url": url,
                "retrieved_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "sha256": _sha256(dest),
            })
            time.sleep(pause)
            return dest
        except Exception as exc:  # network hiccup: back off and retry
            if attempt == retries - 1:
                print(f"  ! download failed {url}: {exc}")
                return None
            time.sleep(2 ** attempt)
    return None


def download_news_sources() -> dict[str, list[Path]]:
    """Fetch every remote news source. Returns {source_key: [paths]}."""
    R = C.RAW_DIR
    out: dict[str, list[Path]] = {}
    simple = {
        "dymyt_primary": [("dymyt_news_price_reaction", R / "dymyt" / "news_price_reaction.parquet"),
                          ("dymyt_news_index", R / "dymyt" / "news_index.parquet")],
        "mouadja02_bitcoin_news": [("mouadja02_bitcoin_news", R / "mouadja02" / "bitcoin-news.parquet")],
        "hf_cryptocompare_2020_2025": [("hf_cryptocompare_2020_2025", R / "hf_cryptocompare" / "train-0.parquet")],
        "hf_yahoo_bitcoin_news": [("hf_yahoo_bitcoin_news_0", R / "hf_yahoo" / "train-0.parquet"),
                                  ("hf_yahoo_bitcoin_news_1", R / "hf_yahoo" / "train-1.parquet")],
        "hf_katelabs_2026": [("hf_katelabs_2026", R / "hf_katelabs" / "headlines_2026-02_2026-04.parquet")],
    }
    for key, items in simple.items():
        paths = []
        for remote_key, dest in items:
            print(f"  · {key}: {dest.name}")
            p = fetch(C.REMOTE[remote_key], dest)
            if p:
                paths.append(p)
        out[key] = paths

    # Speirsy11: ~800 small daily Parquet partitions (BTC + general crypto/macro)
    print("  · speirsy11_crypto_news: listing partitions")
    paths = []
    try:
        tree = requests.get(C.REMOTE["speirsy11_tree"], headers=C.HTTP_HEADERS, timeout=60).json()["tree"]
        wanted = [t["path"] for t in tree if t["path"].endswith("sentiment.parquet")
                  and t["path"].startswith("sentiment/")
                  and any(f"asset={a}/" in t["path"] for a in ("BTC", "GENERAL_CRYPTO", "GENERAL_MACRO"))]
        def _one(rel: str):
            dest = R / "speirsy11" / rel.replace("/", "__")
            return fetch(C.REMOTE["speirsy11_media"] + rel, dest, pause=0.05)

        # Small files, latency-bound: 8 concurrent requests is still polite.
        with ThreadPoolExecutor(max_workers=8) as pool:
            paths = [p for p in pool.map(_one, wanted) if p]
        print(f"      {len(paths)}/{len(wanted)} partitions")
    except Exception as exc:
        print(f"  ! speirsy11 listing failed: {exc}")
    out["speirsy11_crypto_news"] = paths
    return out


# ── BTC candles ──────────────────────────────────────────────────────────────
KLINE_COLS = ["open_time", "open", "high", "low", "close", "volume", "close_time",
              "quote_volume", "trades", "taker_base", "taker_quote", "ignore"]


def _read_kline_zip(path: Path) -> pd.DataFrame:
    with zipfile.ZipFile(path) as z:
        name = z.namelist()[0]
        with z.open(name) as f:
            raw = f.read()
    df = pd.read_csv(io.BytesIO(raw), header=None, names=KLINE_COLS)
    if not np.issubdtype(df["open_time"].dtype, np.number):   # header row present
        df = df[pd.to_numeric(df["open_time"], errors="coerce").notna()]
    t = pd.to_numeric(df["open_time"], errors="coerce").astype("int64")
    # Binance switched spot archives to microseconds in 2025.
    t = np.where(t > 10**14, t // 1000, t)
    minute = (t // 60_000).astype("int64")
    return pd.DataFrame({
        "minute": minute,
        "open": pd.to_numeric(df["open"], errors="coerce"),
        "high": pd.to_numeric(df["high"], errors="coerce"),
        "low": pd.to_numeric(df["low"], errors="coerce"),
        "close": pd.to_numeric(df["close"], errors="coerce"),
        "volume": pd.to_numeric(df["volume"], errors="coerce"),
    })


def build_binance_minutes(now: pd.Timestamp) -> pd.DataFrame:
    """Download Binance BTCUSDT 1m archives (monthly + current-month daily)."""
    out_path = C.CANDLE_DIR / "binance_btcusdt_1m.parquet"
    months = pd.period_range(C.BINANCE_FIRST_MONTH, (now - pd.offsets.MonthBegin(1)).strftime("%Y-%m"), freq="M")
    with ThreadPoolExecutor(max_workers=6) as pool:   # prefetch archives concurrently
        list(pool.map(lambda ym: fetch(C.REMOTE["binance_monthly"].format(ym=ym),
                                       C.CANDLE_DIR / "binance_zip" / f"BTCUSDT-1m-{ym}.zip", pause=0.05), months))
    frames = []
    for i, ym in enumerate(months):
        dest = C.CANDLE_DIR / "binance_zip" / f"BTCUSDT-1m-{ym}.zip"
        p = fetch(C.REMOTE["binance_monthly"].format(ym=ym), dest, pause=0.1)
        if p is None:   # newest month may not be published yet -> use daily files
            days = pd.date_range(ym.start_time, min(ym.end_time, (now - pd.Timedelta(days=1)).tz_localize(None)), freq="D")
            for d in days:
                dd = C.CANDLE_DIR / "binance_zip" / f"BTCUSDT-1m-{d:%Y-%m-%d}.zip"
                pd_ = fetch(C.REMOTE["binance_daily"].format(ymd=f"{d:%Y-%m-%d}"), dd, pause=0.1)
                if pd_:
                    frames.append(_read_kline_zip(pd_))
            continue
        frames.append(_read_kline_zip(p))
        if (i + 1) % 24 == 0:
            print(f"      Binance months: {i + 1}/{len(months)}")
    # current month: daily archives up to yesterday
    now_naive = now.tz_localize(None)
    cur_start = now_naive.normalize().replace(day=1)
    for d in pd.date_range(cur_start, now_naive.normalize() - pd.Timedelta(days=1), freq="D"):
        dd = C.CANDLE_DIR / "binance_zip" / f"BTCUSDT-1m-{d:%Y-%m-%d}.zip"
        p = fetch(C.REMOTE["binance_daily"].format(ymd=f"{d:%Y-%m-%d}"), dd, pause=0.1)
        if p:
            frames.append(_read_kline_zip(p))
    df = pd.concat(frames, ignore_index=True)
    df = df.dropna().drop_duplicates("minute").sort_values("minute").reset_index(drop=True)
    df = df[(df["close"] > 0) & (df["high"] >= df["low"])]
    df.to_parquet(out_path, index=False)
    return df


def build_bitstamp_minutes() -> pd.DataFrame | None:
    """Bitstamp BTCUSD 1m bars for 2016-01-01 .. Binance start.

    Uses the local Kaggle 'Bitcoin Historical Data' file when present,
    otherwise Bitstamp's public OHLC API (1,000 bars per request).
    """
    out_path = C.CANDLE_DIR / "bitstamp_btcusd_1m_2016_2017.parquet"
    if out_path.exists():
        return pd.read_parquet(out_path)
    lo = int((C.START_UTC - pd.Timedelta(days=45)).timestamp() // 60)
    hi = int((C.BINANCE_SAFE_FROM + pd.Timedelta(days=3)).timestamp() // 60)
    src = C.LOCAL["bitstamp_1m"]
    if src.exists():
        print(f"  · Bitstamp 1m from local file {src.name}")
        parts = []
        for chunk in pd.read_csv(src, chunksize=2_000_000):
            m = (pd.to_numeric(chunk["Timestamp"], errors="coerce") // 60).astype("Int64")
            keep = (m >= lo) & (m <= hi)
            if keep.any():
                c = chunk[keep.fillna(False)]
                parts.append(pd.DataFrame({
                    "minute": m[keep.fillna(False)].astype("int64").to_numpy(),
                    "open": c["Open"].to_numpy(), "high": c["High"].to_numpy(),
                    "low": c["Low"].to_numpy(), "close": c["Close"].to_numpy(),
                    "volume": c["Volume"].to_numpy(),
                }))
        df = pd.concat(parts, ignore_index=True) if parts else None
    else:
        print("  · Bitstamp 1m via public OHLC API (local file missing)")
        rows, start = [], lo * 60
        while start < hi * 60:
            r = requests.get(C.REMOTE["bitstamp_ohlc_api"], params={"step": 60, "limit": 1000, "start": start},
                             headers=C.HTTP_HEADERS, timeout=60)
            r.raise_for_status()
            data = r.json()["data"]["ohlc"]
            if not data:
                break
            rows.extend(data)
            start = int(data[-1]["timestamp"]) + 60
            time.sleep(0.12)
        df = pd.DataFrame(rows)
        df = pd.DataFrame({
            "minute": df["timestamp"].astype("int64") // 60,
            "open": df["open"].astype(float), "high": df["high"].astype(float),
            "low": df["low"].astype(float), "close": df["close"].astype(float),
            "volume": df["volume"].astype(float),
        })
    if df is None or df.empty:
        return None
    df = df.dropna().drop_duplicates("minute").sort_values("minute").reset_index(drop=True)
    df = df[(df["close"] > 0) & (df["high"] >= df["low"])]
    df.to_parquet(out_path, index=False)
    return df


def download_log() -> dict:
    return _load_log()
