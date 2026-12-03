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

def read_table(path: str | Path) -> pd.DataFrame:
    """Read one file or recursively combine a partitioned Parquet directory."""
    path = Path(path)
    if path.is_dir():
        files = sorted(path.rglob("*.parquet"))
        if not files:
            raise FileNotFoundError(f"No Parquet files found under {path}")
        return pd.concat([pd.read_parquet(file) for file in files], ignore_index=True, sort=False)
    return pd.read_parquet(path) if str(path).lower().endswith("parquet") else pd.read_csv(path)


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
    time_col = first_column(df, ["source_published_at", "published_at", "first_seen_at", "datetime", "timestamp", "event_time", "entry_at"])
    title_col = first_column(df, ["title", "headline", "news_title", "event_id"])
    if not time_col or not title_col:
        raise ValueError(f"Could not identify timestamp/title columns: {list(df.columns)}")

    title_values = df[title_col].astype("string").fillna("")
    if str(title_col).lower() == "event_id":
        title_values = "primary_event_" + title_values
    out = pd.DataFrame({
        "published_at": pd.to_datetime(df[time_col], utc=True, errors="coerce"),
        "title": title_values,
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
    as_of = pd.Timestamp.now(tz="UTC")
    df = df[
        df["published_at"].notna()
        & df["title_clean"].str.len().ge(12)
        & df["published_at"].le(as_of)
    ]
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


def load_supplemental_news(news_path: str, candles_path: str) -> pd.DataFrame:
    """Align a metadata-only news file to hourly BTC candles with merge_asof."""
    news = read_table(news_path)
    candles = read_table(candles_path)
    asset_col = first_column(news, ["asset", "symbol", "ticker"])
    if asset_col:
        asset = news[asset_col].astype("string").str.upper()
        news = news[asset.isin(["BTC", "BITCOIN", "GENERAL_MACRO"])]
    time_col = first_column(news, ["datetime", "date_time", "published_at", "timestamp", "date"])
    title_col = first_column(news, ["headline", "title", "news_title"])
    if not time_col or not title_col:
        raise ValueError("Supplemental news needs a timestamp and headline/title column")
    news_df = pd.DataFrame({
        "published_at": pd.to_datetime(news[time_col], utc=True, errors="coerce").astype("datetime64[ns, UTC]"),
        "title": news[title_col].astype("string").fillna(""),
        "summary": news[first_column(news, ["summary", "article_text", "description"])] if first_column(news, ["summary", "article_text", "description"]) else "",
        "source": news[first_column(news, ["source", "publisher"])] if first_column(news, ["source", "publisher"]) else "",
        "url": news[first_column(news, ["url", "link"])] if first_column(news, ["url", "link"]) else "",
        "language": "",
        "event_type": "supplemental",
    })
    if "open_time" in candles:
        raw_open_time = candles["open_time"]
        if pd.api.types.is_numeric_dtype(raw_open_time):
            numeric_open_time = pd.to_numeric(raw_open_time, errors="coerce")
            units = np.where(numeric_open_time.abs() >= 1e14, "us", "ms")
            candle_time = pd.to_datetime(numeric_open_time, utc=True, errors="coerce")
            microsecond_mask = pd.Series(units, index=raw_open_time.index).eq("us")
            candle_time.loc[microsecond_mask] = pd.to_datetime(
                numeric_open_time.loc[microsecond_mask], unit="us", utc=True, errors="coerce"
            )
            millisecond_mask = ~microsecond_mask
            candle_time.loc[millisecond_mask] = pd.to_datetime(
                numeric_open_time.loc[millisecond_mask], unit="ms", utc=True, errors="coerce"
            )
        else:
            candle_time = pd.to_datetime(raw_open_time, utc=True, errors="coerce")
    elif "timestamp" in candles:
        candle_time = pd.to_datetime(candles["timestamp"], utc=True, errors="coerce")
    else:
        candle_time = pd.to_datetime(candles.iloc[:, 0], unit="ms", utc=True, errors="coerce")
    candle_time = pd.Series(candle_time, index=candles.index).astype("datetime64[ns, UTC]")
    price_col = first_column(candles, ["open", "open_price"])
    if not price_col:
        price_col = candles.columns[1]
    prices = pd.DataFrame({"candle_time": candle_time, "price": pd.to_numeric(candles[price_col], errors="coerce")}).dropna().sort_values("candle_time")
    result = news_df.dropna(subset=["published_at"]).copy()
    result = result.sort_values("published_at")
    for minutes in [60, 240, 1440]:
        targets = result[["published_at"]].copy()
        targets["target_time"] = targets["published_at"] + pd.to_timedelta(minutes, unit="m")
        joined = pd.merge_asof(targets.sort_values("target_time"), prices, left_on="target_time", right_on="candle_time", direction="backward")
        result[f"_price_after_{minutes}"] = joined["price"].to_numpy()
    before = result[["published_at"]].copy()
    before["target_time"] = before["published_at"] - pd.Timedelta(hours=1)
    before_joined = pd.merge_asof(before.sort_values("target_time"), prices, left_on="target_time", right_on="candle_time", direction="backward")
    result["_price_before_60"] = before_joined["price"].to_numpy()
    anchor = pd.merge_asof(result.sort_values("published_at"), prices, left_on="published_at", right_on="candle_time", direction="backward")
    result["_price_at_event"] = anchor["price"].to_numpy()
    for minutes in [60, 240, 1440]:
        result[f"forward_return_{minutes}m_pct"] = (result[f"_price_after_{minutes}"] - result["_price_at_event"]) / result["_price_at_event"] * 100
        result[f"outcome_status_{minutes}m"] = np.where(result[f"_price_after_{minutes}"].notna(), "observed", "pending")
    result["backward_return_60m_pct"] = (result["_price_at_event"] - result["_price_before_60"]) / result["_price_before_60"] * 100
    result["backward_return_240m_pct"] = np.nan
    result["forward_return_1m_pct"] = np.nan
    result["forward_return_5m_pct"] = np.nan
    result["forward_return_15m_pct"] = np.nan
    result["outcome_status_1m"] = "unavailable"
    result["outcome_status_5m"] = "unavailable"
    result["outcome_status_15m"] = "unavailable"
    return result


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
    parser.add_argument("--supplemental-news", nargs="*", default=[])
    parser.add_argument("--hourly-btc", default=None)
    args = parser.parse_args()
    raw = read_table(args.input)
    frames = [map_primary_columns(raw)]
    if args.supplemental_news and args.hourly_btc:
        for supplemental_path in args.supplemental_news:
            frames.append(load_supplemental_news(supplemental_path, args.hourly_btc))
    clean = clean_events(pd.concat(frames, ignore_index=True, sort=False))
    write_outputs(clean)


if __name__ == "__main__":
    main()
