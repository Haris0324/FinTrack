"""Central configuration for the revised FinTrack BTC news-event dataset.

Every threshold that changes a label or a filter lives here so it can be
reviewed, printed and recorded in quality_report.json.
"""

from __future__ import annotations

from pathlib import Path

import pandas as pd

# ── Paths ────────────────────────────────────────────────────────────────────
CODE_DIR = Path(__file__).resolve().parent
XGB_DIR = CODE_DIR.parent
REPO_DIR = XGB_DIR.parent
CUSTOM_DATA = XGB_DIR / "custom_data"
OUT_DIR = CUSTOM_DATA / "revised_event_dataset"
RAW_DIR = CUSTOM_DATA / "raw_sources"          # downloaded third-party files
CANDLE_DIR = CUSTOM_DATA / "candles"           # Binance / Bitstamp minute bars
CACHE_DIR = OUT_DIR / "cache"                  # FinBERT score cache

FINBERT_MODEL_DIR = REPO_DIR / "nlp_engine" / "finbert_finetuned" / "best_model"

# Local datasets that already exist on the FinTrack machine (gitignored).
LOCAL = {
    "cryptovision": REPO_DIR / "CryptoVision A Comprehensive Dataset for Crypto Ne"
    / "CryptoVision A Comprehensive Dataset for Crypto Ne" / "CryptoDataSet.csv",
    "merged_daily": REPO_DIR / "merged_daily.csv",
    "bitcoin_sentiments_21_24": REPO_DIR / "archive 3" / "bitcoin_sentiments_21_24.csv",
    "btc_daily_headlines": REPO_DIR / "crypto news headlines and price movements" / "BTC.csv",
    "tweets": REPO_DIR / "archive" / "tweets.csv",
    "financial_phrasebank": REPO_DIR / "archive 4" / "all-data.csv",
    "bitstamp_1m": REPO_DIR / "historic news" / "btcusd_1-min_data.csv",
}

# ── Remote sources (public, legally downloadable research releases) ─────────
DYMYT_BASE = "https://raw.githubusercontent.com/Dymyt-ry/btc-news-forward-price-reactions/main/data"
REMOTE = {
    "dymyt_news_price_reaction": f"{DYMYT_BASE}/news_price_reaction/unknown.parquet",
    "dymyt_news_index": f"{DYMYT_BASE}/news_index/unknown.parquet",
    "mouadja02_bitcoin_news": "https://media.githubusercontent.com/media/mouadja02/bitcoin-news-data/main/bitcoin-news.parquet",
    "speirsy11_tree": "https://api.github.com/repos/Speirsy11/crypto-news-dataset/git/trees/HEAD?recursive=1",
    "speirsy11_media": "https://media.githubusercontent.com/media/Speirsy11/crypto-news-dataset/main/",
    "hf_cryptocompare_2020_2025": "https://huggingface.co/api/datasets/maryamfakhari/crypto-news-coindesk-2020-2025/parquet/default/train/0.parquet",
    "hf_yahoo_bitcoin_news_0": "https://huggingface.co/api/datasets/edaschau/bitcoin_news/parquet/default/train/0.parquet",
    "hf_yahoo_bitcoin_news_1": "https://huggingface.co/api/datasets/edaschau/bitcoin_news/parquet/default/train/1.parquet",
    "hf_katelabs_2026": "https://huggingface.co/datasets/katelabs/crypto-news-scored/resolve/main/headlines_2026-02_2026-04.parquet",
    "binance_monthly": "https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1m/BTCUSDT-1m-{ym}.zip",
    "binance_daily": "https://data.binance.vision/data/spot/daily/klines/BTCUSDT/1m/BTCUSDT-1m-{ymd}.zip",
    "bitstamp_ohlc_api": "https://www.bitstamp.net/api/v2/ohlc/btcusd/",
}

HTTP_HEADERS = {"User-Agent": "FinTrack-research-dataset-builder/1.0 (academic project)"}

# ── Coverage window ──────────────────────────────────────────────────────────
START_UTC = pd.Timestamp("2016-01-01", tz="UTC")
BINANCE_FIRST_MONTH = "2017-08"
# Events earlier than this use Bitstamp 1m bars for *all* their price columns,
# so no single return ever mixes two exchanges.
BINANCE_SAFE_FROM = pd.Timestamp("2017-08-26", tz="UTC")

# ── Price alignment ─────────────────────────────────────────────────────────
BACKWARD_MINUTES = [1, 5, 15, 60]
FORWARD_MINUTES = [1, 5, 15, 60, 180, 360, 1440]
EXTRA_BACKWARD_FEATURE_MINUTES = [240, 1440]   # extra pre-event context features
CANDLE_GAP_TOLERANCE_MIN = 2   # accept a bar up to 2 min older than wanted

# ── Labels (targets only, never features) ───────────────────────────────────
# direction: BULLISH if r >= +up, BEARISH if r <= -down, else NEUTRAL
DIRECTION_THRESHOLDS_PCT = {"1h": 0.50, "3h": 1.00, "24h": 2.00}
# impact on |r|: LOW < medium <= MEDIUM < high <= HIGH
IMPACT_THRESHOLDS_PCT = {
    "1h": {"medium": 0.50, "high": 1.00},
    "3h": {"medium": 1.00, "high": 2.00},
    "24h": {"medium": 2.00, "high": 4.00},
}
HORIZON_MINUTES = {"1h": 60, "3h": 180, "24h": 1440}
# Volatility-normalised direction: z = r_3h / (sigma_1m_pre * sqrt(180))
VOLNORM_Z_THRESHOLD = 0.75

# ── Cleaning ─────────────────────────────────────────────────────────────────
MIN_TITLE_CHARS = 20
MIN_TITLE_WORDS = 4
MAX_TITLE_CHARS = 300
DEDUP_WINDOW_HOURS = 48
FUTURE_TOLERANCE_MIN = 5   # timestamps later than build time + this are rejected

# ── FinBERT ──────────────────────────────────────────────────────────────────
FINBERT_LOW_CONFIDENCE = 0.60
FINBERT_BATCH_SIZE = 64
FINBERT_MAX_LENGTH = 64

# ── Splits ───────────────────────────────────────────────────────────────────
SPLIT_FRACTIONS = {"train": 0.70, "validation": 0.15, "test": 0.15}
EMBARGO_HOURS = 24
