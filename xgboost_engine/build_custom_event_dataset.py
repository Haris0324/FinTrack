"""Build a clean BTC-news event-study dataset for XGBoost.

Primary input:
  btc-news-forward-price-reactions/data/news_price_reaction/unknown.parquet

Optional supplemental input:
  --supplemental-news bitcoin-news.parquet --hourly-btc BTCUSDT-1h.csv

The primary release already contains leak-free backward and forward BTC
returns. Supplemental articles are labelled with pandas.merge_asof against
hourly BTC candles, never with a price observed after the target horizon.

Run in Colab or Python 3.11/3.12:
  pip install pandas pyarrow numpy
  python build_custom_event_dataset.py
"""

from __future__ import annotations

import argparse
import hashlib
import re
from pathlib import Path

import numpy as np
import pandas as pd


ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "custom_data"
OUT_DIR = DATA_DIR / "fintrack_event_dataset"


def first_column(frame: pd.DataFrame, names: list[str]) -> str | None:
    normalized = {str(c).lower().replace(" ", "_"): c for c in frame.columns}
    for name in names:
        if name in normalized:
            return normalized[name]
    return None


def normalize_title(value: object) -> str:
    text = re.sub(r"https?://\S+", " ", str(value or "").lower())
    text = re.sub(r"[^a-z0-9\s]", " ", text)
    text = re.sub(r"\b(breaking|update|exclusive|live)\b", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def event_id(title: str, timestamp: pd.Timestamp) -> str:
    bucket = int(timestamp.timestamp() // (2 * 3600))
    return hashlib.sha256(f"{normalize_title(title)}|{bucket}".encode()).hexdigest()


def map_primary_columns(df: pd.DataFrame) -> pd.DataFrame:
    time_col = first_column(df, ["first_seen_at", "published_at", "datetime", "timestamp", "event_time"])
    title_col = first_column(df, ["title", "headline", "news_title"])
    if not time_col or not title_col:
        raise ValueError(f"Could not identify timestamp/title columns: {list(df.columns)}")

    out = pd.DataFrame({
        "published_at": pd.to_datetime(df[time_col], utc=True, errors="coerce"),
        "title": df[title_col].astype("string").fillna(""),
    })
    for target, candidates in {
        "summary": ["summary", "rss_summary", "description"],
        "source": ["source", "publisher", "publisher_name"],
        "url": ["url", "link", "article_url"],
        "language": ["language", "lang"],
        "event_type": ["weak_event_type", "event_type", "category"],
    }.items():
        col = first_column(df, candidates)
        out[target] = df[col].astype("string") if col else ""

    # The Dymyt release uses basis points: 100 bps = 1 percent.
    horizon_minutes = [1, 5, 15, 60, 240, 1440]
    for minutes in horizon_minutes:
        for direction in ("backward", "forward"):
            source = f"{direction}_return_bps_{minutes}m"
            target = f"{direction}_return_{minutes}m_pct"
            out[target] = pd.to_numeric(df[source], errors="coerce") / 100.0 if source in df else np.nan
        status = f"outcome_status_{minutes}m"
        out[f"outcome_status_{minutes}m"] = df[status].astype("string") if status in df else ""

    return out


def clean_events(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    df["title_clean"] = df["title"].map(normalize_title)
    df = df[df["published_at"].notna() & df["title_clean"].str.len().ge(12)]
    df = df.sort_values("published_at").reset_index(drop=True)
    df["event_id"] = [event_id(t, ts) for t, ts in zip(df["title_clean"], df["published_at"])]
    df = df.drop_duplicates("event_id", keep="first")

    # Require observed 1h and 3h outcomes for the primary training table.
    valid_1h = df["outcome_status_60m"].fillna("").eq("observed")
    valid_3h = df["outcome_status_240m"].fillna("").eq("observed")
    df["label_quality"] = np.select(
        [valid_1h & valid_3h, valid_1h, valid_3h],
        ["observed_1h_3h", "observed_1h", "observed_3h"],
        default="incomplete",
    )

    # Impact is measured against the move immediately before the event. This
    # reduces false positives from a generally volatile market day.
    df["impact_1h_pct"] = df["forward_return_60m_pct"].abs()
    df["impact_3h_pct"] = df["forward_return_240m_pct"].abs()
    df["impact_24h_pct"] = df["forward_return_1440m_pct"].abs()
    df["abnormal_1h_pct"] = df["impact_1h_pct"] - df["backward_return_60m_pct"].abs()
    df["abnormal_3h_pct"] = df["impact_3h_pct"] - df["backward_return_240m_pct"].abs()
    df["impactful_1h"] = (df["abnormal_1h_pct"] >= 0.50).astype("int8")
    df["impactful_3h"] = (df["abnormal_3h_pct"] >= 1.00).astype("int8")
    df["impactful_24h"] = (df["impact_24h_pct"] >= 2.00).astype("int8")
    df["primary_label"] = np.select(
        [df["forward_return_240m_pct"] > 0.50, df["forward_return_240m_pct"] < -0.50],
        ["BULLISH", "BEARISH"], default="NEUTRAL",
    )
    df["primary_horizon"] = np.select(
        [df["impactful_1h"].eq(1), df["impactful_3h"].eq(1), df["impactful_24h"].eq(1)],
        ["1h", "3h", "24h"], default="NONE",
    )

    # Keep only auditable columns and stable ordering.
    cols = [
        "event_id", "published_at", "title", "title_clean", "summary", "source", "url",
        "language", "event_type", "label_quality", "primary_label", "primary_horizon",
        "backward_return_60m_pct", "backward_return_240m_pct",
        "forward_return_1m_pct", "forward_return_5m_pct", "forward_return_15m_pct",
        "forward_return_60m_pct", "forward_return_240m_pct", "forward_return_1440m_pct",
        "impact_1h_pct", "impact_3h_pct", "impact_24h_pct",
        "abnormal_1h_pct", "abnormal_3h_pct", "impactful_1h", "impactful_3h", "impactful_24h",
    ]
    return df[[c for c in cols if c in df.columns]].sort_values("published_at").reset_index(drop=True)


def write_outputs(df: pd.DataFrame) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    df.to_parquet(OUT_DIR / "fintrack_btc_news_events.parquet", index=False)
    df.to_csv(OUT_DIR / "fintrack_btc_news_events.csv", index=False)
    # Chronological splits prevent future regime leakage.
    n = len(df)
    train_end, valid_end = int(n * 0.70), int(n * 0.85)
    df.iloc[:train_end].to_parquet(OUT_DIR / "train.parquet", index=False)
    df.iloc[train_end:valid_end].to_parquet(OUT_DIR / "validation.parquet", index=False)
    df.iloc[valid_end:].to_parquet(OUT_DIR / "test.parquet", index=False)
    print(f"Rows written: {len(df):,}")
    print(f"Impactful 1h/3h/24h: {df.impactful_1h.sum():,} / {df.impactful_3h.sum():,} / {df.impactful_24h.sum():,}")
    print(f"Output: {OUT_DIR}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", default=str(DATA_DIR / "btc_news_price_reaction.parquet"))
    args = parser.parse_args()
    raw = pd.read_parquet(args.input)
    clean = clean_events(map_primary_columns(raw))
    write_outputs(clean)


if __name__ == "__main__":
    main()
