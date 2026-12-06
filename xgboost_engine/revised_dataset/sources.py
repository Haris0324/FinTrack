"""Loaders: one function per source -> (normalized raw frame, native profile).

Normalized raw columns (before cleaning):
  source_id, source_record_id, title, article_url, source_name, publisher_domain,
  published_at_utc, first_seen_at_utc, ts_precision, ts_origin, tz_basis,
  language_hint, relevance_hint, previous_dataset_label,
  previous_dataset_direction, previous_dataset_impact, previous_dataset_source,
  source_flags

Body/article text is never kept: only headline-level metadata.
"""

from __future__ import annotations

import ast
import glob
import re
from pathlib import Path

import numpy as np
import pandas as pd

import config as C

RAW_COLUMNS = [
    "source_id", "source_record_id", "title", "article_url", "source_name", "publisher_domain",
    "published_at_utc", "first_seen_at_utc", "ts_precision", "ts_origin", "tz_basis",
    "language_hint", "relevance_hint", "previous_dataset_label", "previous_dataset_direction",
    "previous_dataset_impact", "previous_dataset_source", "source_flags",
]

DOMAIN_RE = re.compile(r"https?://(?:www\.)?([^/:?#]+)", re.I)


def domain_of(url: pd.Series) -> pd.Series:
    return url.astype("string").str.extract(DOMAIN_RE, expand=False).str.lower().fillna("")


def _frame(n: int, **cols) -> pd.DataFrame:
    df = pd.DataFrame({c: cols.get(c, pd.Series([""] * n)) for c in RAW_COLUMNS})
    for c in RAW_COLUMNS:
        if c not in ("published_at_utc", "first_seen_at_utc"):
            df[c] = df[c].astype("string").fillna("")
    return df


def _ts_profile(ts: pd.Series) -> dict:
    ts = ts.dropna()
    if ts.empty:
        return {"date_min": None, "date_max": None, "share_midnight": None, "share_zero_seconds": None}
    midnight = ((ts.dt.hour == 0) & (ts.dt.minute == 0) & (ts.dt.second == 0)).mean()
    return {
        "date_min": str(ts.min()), "date_max": str(ts.max()),
        "share_midnight": round(float(midnight), 4),
        "share_zero_seconds": round(float((ts.dt.second == 0).mean()), 4),
    }


def _profile(name, native: pd.DataFrame, ts: pd.Series, title: pd.Series, *, ts_note, dup_key,
             labels: list[str], price_targets: list[str], url=None) -> dict:
    p = {
        "source": name,
        "rows": int(len(native)),
        "columns": [str(c) for c in native.columns],
        **_ts_profile(ts),
        "timestamp_quality_note": ts_note,
        "unparseable_timestamps": int(ts.isna().sum()),
        "duplicate_rows_on_key": int(native.duplicated(subset=dup_key).sum()) if dup_key else None,
        "duplicate_key": dup_key,
        "rows_with_headline": int(title.astype("string").fillna("").str.strip().str.len().gt(0).sum()),
        "label_columns": labels,
        "price_target_columns": price_targets,
        "url": url,
    }
    return p


# ── 1. Dymyt (previous FinTrack primary) ────────────────────────────────────
def load_dymyt() -> tuple[pd.DataFrame, dict]:
    base = C.RAW_DIR / "dymyt"
    npr = pd.read_parquet(base / "news_price_reaction.parquet")
    lic = pd.read_parquet(base / "licensed_news_price_reaction.parquet", columns=["event_id", "title"])
    df = npr.merge(lic, on="event_id", how="left")
    title = df["title"].astype("string").fillna("")
    pub = pd.to_datetime(df["source_published_at"], utc=True, errors="coerce")
    seen = pd.to_datetime(df["first_seen_at"], utc=True, errors="coerce")
    use_pub = pub.notna() & ~df["publisher_time_missing"].fillna(False).astype(bool)
    published = pub.where(use_pub, seen)

    # Re-create the labels exactly as the previous builder
    # (build_custom_event_dataset.py) assigned them, kept for audit only.
    f240 = pd.to_numeric(df["forward_return_bps_240m"], errors="coerce") / 100.0
    b240 = pd.to_numeric(df["backward_return_bps_240m"], errors="coerce") / 100.0
    observed = df["outcome_status_240m"].astype("string").eq("observed")
    prev_label = np.select([f240 > 0.5, f240 < -0.5], ["BULLISH", "BEARISH"], default="NEUTRAL")
    prev_label = np.where(observed & f240.notna(), prev_label, "")
    abn = f240.abs() - b240.abs()
    prev_imp = np.where(observed & abn.notna(), np.where(abn >= 1.0, "impactful_3h", "not_impactful_3h"), "")
    flags = np.where(df["clock_drift_overlap"].fillna(False).astype(bool), "clock_drift_overlap;", "")
    flags = flags + np.where(df["observation_time_invalid"].fillna(False).astype(bool), "observation_time_invalid;", "")
    flags = flags + np.where(df["publisher_time_future"].fillna(False).astype(bool), "publisher_time_future;", "")
    flags = flags + np.where(~use_pub, "aggregator_first_seen_time;", "")

    out = _frame(
        len(df),
        source_id=pd.Series(["dymyt_primary"] * len(df)),
        source_record_id=df["event_id"].astype("string"),
        title=title,
        article_url=df["article_url"].astype("string"),
        source_name=df["source_name"].astype("string"),
        publisher_domain=df["publisher_domain"].astype("string").str.replace(r"^www\.", "", regex=True),
        ts_precision=pd.Series(["second"] * len(df)),
        ts_origin=pd.Series(np.where(use_pub, "publisher", "aggregator_first_seen")),
        tz_basis=pd.Series(["utc_explicit"] * len(df)),
        language_hint=df["title_language_heuristic_v1"].astype("string"),
        relevance_hint=df["weak_btc_relevance"].astype("string"),
        previous_dataset_label=pd.Series(prev_label),
        previous_dataset_direction=df["weak_btc_direction_gated"].astype("string"),
        previous_dataset_impact=pd.Series(prev_imp),
        previous_dataset_source=pd.Series(["fintrack_v1_custom_event_dataset(dymyt v0.6.4; +-0.5% @240m)"] * len(df)),
        source_flags=pd.Series(flags),
    )
    out["published_at_utc"] = published
    out["first_seen_at_utc"] = seen.fillna(published)
    prof = _profile("dymyt_primary", npr, published, title,
                    ts_note="publisher time (UTC) with collector first_seen fallback; 108k rows have no title",
                    dup_key=["event_id"], labels=["weak_event_type", "weak_btc_relevance", "weak_btc_direction_gated"],
                    price_targets=["forward_return_bps_{1,5,15,60,240,1440}m", "backward_return_bps_*"],
                    url=C.REMOTE["dymyt_news_price_reaction"])
    prof["rows_with_headline_note"] = "titles only exist for licensed rows (licensed_news_price_reaction)"
    return out, prof


# ── 2. CryptoVision (local Kaggle) ───────────────────────────────────────────
def load_cryptovision() -> tuple[pd.DataFrame, dict]:
    path = C.LOCAL["cryptovision"]
    cols = ["URL", "Title", "Date Time", "Coin Type", "sentiment_label", "sentiment_score",
            "Open", "Close", "Movement_OpenClose_%", "Market_Move"]
    df = pd.read_csv(path, usecols=cols)
    ts = pd.to_datetime(df["Date Time"], utc=True, errors="coerce", format="mixed")
    url = df["URL"].astype("string")
    out = _frame(
        len(df),
        source_id=pd.Series(["cryptovision_local"] * len(df)),
        source_record_id=url,
        title=df["Title"].astype("string"),
        article_url=url,
        source_name=domain_of(url),
        publisher_domain=domain_of(url),
        ts_precision=pd.Series(["second"] * len(df)),
        ts_origin=pd.Series(["publisher"] * len(df)),
        tz_basis=pd.Series(["utc_explicit"] * len(df)),
        language_hint=pd.Series(["en"] * len(df)),
        relevance_hint=df["Coin Type"].astype("string"),
        previous_dataset_label=df["sentiment_label"].astype("string").str.upper(),
        previous_dataset_direction=df["Market_Move"].astype("string").str.upper(),
        previous_dataset_source=pd.Series(["cryptovision(sentiment_label; Market_Move)"] * len(df)),
        source_flags=pd.Series(np.where(domain_of(url).eq("cryptopanic.com"), "aggregator_url;", "")),
    )
    out["published_at_utc"] = ts
    out["first_seen_at_utc"] = ts
    prof = _profile("cryptovision_local", df, ts, df["Title"], ts_note="second precision, explicit +00:00",
                    dup_key=["URL"], labels=["sentiment_label", "sentiment_score", "Market_Move"],
                    price_targets=["Open/High/Low/Close", "Movement_OpenClose_%", "Market_Move"], url=str(path))
    return out, prof


# ── 3. merged_daily.csv lists (Cointelegraph + news.bitcoin.com) ────────────
def load_merged_daily() -> tuple[pd.DataFrame, dict]:
    path = C.LOCAL["merged_daily"]
    md = pd.read_csv(path, usecols=["timestamp", "cointelegraph", "bitcoin_news", "trend"])
    rows = []
    for _, r in md.iterrows():
        for col, t_idx, title_idx, slug_idx, publisher, dom in (
            ("cointelegraph", 4, 3, 1, "cointelegraph", "cointelegraph.com"),
            ("bitcoin_news", 1, 2, 3, "bitcoin.com", "news.bitcoin.com"),
        ):
            raw = r[col]
            if not isinstance(raw, str) or len(raw) < 5:
                continue
            try:
                items = ast.literal_eval(raw)
            except Exception:
                continue
            for it in items:
                if not isinstance(it, (list, tuple)) or len(it) <= max(t_idx, title_idx, slug_idx):
                    continue
                rows.append((col, str(it[0]), str(it[slug_idx]), str(it[title_idx]), str(it[t_idx]), publisher, dom,
                             str(r["trend"])))
    df = pd.DataFrame(rows, columns=["list", "id", "slug", "title", "time", "publisher", "domain", "daily_trend"])
    naive = pd.to_datetime(df["time"], errors="coerce", format="mixed")
    out = _frame(
        len(df),
        source_id=pd.Series(["merged_daily_local"] * len(df)),
        source_record_id=(df["list"] + ":" + df["id"] + ":" + df["slug"]).astype("string"),
        title=df["title"].astype("string"),
        source_name=df["publisher"].astype("string"),
        publisher_domain=df["domain"].astype("string"),
        ts_precision=pd.Series(["minute"] * len(df)),
        ts_origin=pd.Series(["publisher"] * len(df)),
        tz_basis=pd.Series(["naive_needs_inference"] * len(df)),
        language_hint=pd.Series(["en"] * len(df)),
        previous_dataset_label=df["daily_trend"].astype("string"),
        previous_dataset_source=pd.Series(["merged_daily(day-level trend; not event-level)"] * len(df)),
        source_flags=pd.Series(["url_not_provided;"] * len(df)),
    )
    out["published_at_utc"] = naive  # tz resolved later by cross-source matching
    out["first_seen_at_utc"] = naive
    prof = _profile("merged_daily_local", df, naive.dt.tz_localize("UTC"), df["title"],
                    ts_note="naive timestamps (timezone inferred by cross-source matching)",
                    dup_key=["list", "id"], labels=["trend (daily)"], price_targets=["pct_price_change (daily)"],
                    url=str(path))
    prof["native_rows_days"] = int(len(md))
    return out, prof


# ── 4. bitcoin_sentiments_21_24 (local Kaggle) ───────────────────────────────
def load_bitcoin_sentiments() -> tuple[pd.DataFrame, dict]:
    path = C.LOCAL["bitcoin_sentiments_21_24"]
    df = pd.read_csv(path)
    naive = pd.to_datetime(df["Date"], errors="coerce", format="mixed")
    score = pd.to_numeric(df["Accurate Sentiments"], errors="coerce")
    lab = np.select([score > 0.05, score < -0.05], ["POSITIVE", "NEGATIVE"], default="NEUTRAL")
    lab = np.where(score.notna(), lab, "")
    out = _frame(
        len(df),
        source_id=pd.Series(["bitcoin_sentiments_21_24_local"] * len(df)),
        source_record_id=pd.Series(df.index.astype(str)),
        title=df["Short Description"].astype("string"),
        source_name=pd.Series(["unknown_publisher"] * len(df)),
        ts_precision=pd.Series(["minute"] * len(df)),
        ts_origin=pd.Series(["unknown"] * len(df)),
        tz_basis=pd.Series(["naive_needs_inference"] * len(df)),
        language_hint=pd.Series(["en"] * len(df)),
        previous_dataset_label=pd.Series(lab),
        previous_dataset_source=pd.Series(["bitcoin_sentiments_21_24(Accurate Sentiments sign)"] * len(df)),
        source_flags=pd.Series(["description_not_headline;url_not_provided;"] * len(df)),
    )
    out["published_at_utc"] = naive
    out["first_seen_at_utc"] = naive
    prof = _profile("bitcoin_sentiments_21_24_local", df, naive.dt.tz_localize("UTC"), df["Short Description"],
                    ts_note="naive minute timestamps; text is a short description, not a headline",
                    dup_key=["Date", "Short Description"], labels=["Accurate Sentiments"], price_targets=[],
                    url=str(path))
    return out, prof


# ── 5. BTC.csv daily headline lists (local Kaggle) ───────────────────────────
def load_btc_daily_headlines() -> tuple[pd.DataFrame, dict]:
    path = C.LOCAL["btc_daily_headlines"]
    df = pd.read_csv(path)
    rows = []
    for _, r in df.iterrows():
        try:
            items = ast.literal_eval(r["articles"])
        except Exception:
            continue
        for i, t in enumerate(items):
            rows.append((f"{r['begins_at']}:{i}", str(t).replace("\n", " "), r["begins_at"]))
    x = pd.DataFrame(rows, columns=["rid", "title", "day"])
    ts = pd.to_datetime(x["day"], utc=True, errors="coerce")
    out = _frame(
        len(x),
        source_id=pd.Series(["btc_daily_headlines_local"] * len(x)),
        source_record_id=x["rid"].astype("string"),
        title=x["title"].astype("string"),
        source_name=pd.Series(["unknown_publisher"] * len(x)),
        ts_precision=pd.Series(["date"] * len(x)),
        ts_origin=pd.Series(["unknown"] * len(x)),
        tz_basis=pd.Series(["date_only"] * len(x)),
        source_flags=pd.Series(["date_only;url_not_provided;"] * len(x)),
    )
    out["published_at_utc"] = ts
    out["first_seen_at_utc"] = ts
    prof = _profile("btc_daily_headlines_local", df, pd.to_datetime(df["begins_at"], utc=True, errors="coerce"),
                    df["articles"], ts_note="date only (no time of day)", dup_key=["begins_at"], labels=[],
                    price_targets=["open/close/high/low (daily)"], url=str(path))
    prof["headlines_after_explode"] = int(len(x))
    return out, prof


# ── 6. mouadja02/bitcoin-news-data (Guardian / Finnhub / AlphaVantage) ──────
def load_mouadja02() -> tuple[pd.DataFrame, dict]:
    df = pd.read_parquet(C.RAW_DIR / "mouadja02" / "bitcoin-news.parquet")
    naive = pd.to_datetime(df["DATETIME"], errors="coerce")
    url = df["URL"].astype("string")
    out = _frame(
        len(df),
        source_id=pd.Series(["mouadja02_bitcoin_news"] * len(df)),
        source_record_id=url,
        title=df["HEADLINE"].astype("string"),
        article_url=url,
        source_name=df["SOURCE"].astype("string"),
        publisher_domain=domain_of(url),
        ts_precision=pd.Series(["second"] * len(df)),
        ts_origin=pd.Series(["publisher"] * len(df)),
        tz_basis=pd.Series(["naive_needs_inference"] * len(df)),
        language_hint=pd.Series(["en"] * len(df)),
        relevance_hint=df["CATEGORIES"].astype("string"),
        source_flags=("api=" + df["API_SOURCE"].astype("string") + ";").astype("string"),
    )
    out["published_at_utc"] = naive
    out["first_seen_at_utc"] = naive
    prof = _profile("mouadja02_bitcoin_news", df, naive.dt.tz_localize("UTC"), df["HEADLINE"],
                    ts_note="naive timestamps from Guardian/Finnhub/AlphaVantage APIs (UTC expected; verified)",
                    dup_key=["URL"], labels=[], price_targets=[], url=C.REMOTE["mouadja02_bitcoin_news"])
    return out, prof


# ── 7. Speirsy11/crypto-news-dataset (RSS, FinBERT-scored) ──────────────────
def load_speirsy11() -> tuple[pd.DataFrame, dict]:
    files = sorted(glob.glob(str(C.RAW_DIR / "speirsy11" / "*.parquet")))
    frames = []
    for f in files:
        try:
            x = pd.read_parquet(f)
        except Exception:
            continue
        m = re.search(r"asset=([A-Z_]+)", Path(f).name)
        x["_asset"] = m.group(1) if m else ""
        frames.append(x)
    df = pd.concat(frames, ignore_index=True) if frames else pd.DataFrame()
    if df.empty:
        return _frame(0), {"source": "speirsy11_crypto_news", "rows": 0, "columns": []}

    def col(*names):
        for n in names:
            if n in df.columns:
                return df[n]
        return pd.Series([""] * len(df))

    t_raw = col("published_at", "timestamp", "datetime", "date")
    ts = pd.to_datetime(t_raw, utc=True, errors="coerce", format="mixed")
    url = col("url", "link").astype("string")
    title = col("title", "headline").astype("string")
    label = col("sentiment_label", "finbert_label", "label").astype("string").str.upper()
    out = _frame(
        len(df),
        source_id=pd.Series(["speirsy11_crypto_news"] * len(df)),
        source_record_id=col("id", "article_id", "url").astype("string"),
        title=title,
        article_url=url,
        source_name=col("source", "source_name", "feed", "publisher").astype("string"),
        publisher_domain=domain_of(url),
        ts_precision=pd.Series(["second"] * len(df)),
        ts_origin=pd.Series(["publisher"] * len(df)),
        tz_basis=pd.Series(["utc_explicit"] * len(df)),
        language_hint=pd.Series(["en"] * len(df)),
        relevance_hint=df["_asset"].astype("string"),
        previous_dataset_label=label,
        previous_dataset_source=pd.Series(["speirsy11(FinBERT headline label)"] * len(df)),
    )
    out["published_at_utc"] = ts
    out["first_seen_at_utc"] = ts
    prof = _profile("speirsy11_crypto_news", df, ts, title, ts_note="RSS publication time (UTC)",
                    dup_key=[c for c in ("url", "link") if c in df.columns][:1] or None,
                    labels=[c for c in df.columns if "sentiment" in c or "finbert" in c],
                    price_targets=[], url="https://github.com/Speirsy11/crypto-news-dataset")
    prof["partitions"] = len(files)
    return out, prof


# ── 8. CryptoCompare / CoinDesk Data news 2019-2025 (HF) ────────────────────
def load_cryptocompare() -> tuple[pd.DataFrame, dict]:
    df = pd.read_parquet(C.RAW_DIR / "hf_cryptocompare" / "train-0.parquet",
                         columns=["id", "published_on", "title", "url", "source", "categories"])
    # CryptoCompare 'published_on' is a UNIX epoch rendered without zone -> UTC.
    ts = pd.to_datetime(df["published_on"], errors="coerce", format="mixed").dt.tz_localize("UTC")
    url = df["url"].astype("string").str.replace(r"[?&]utm_[^&]*", "", regex=True)
    out = _frame(
        len(df),
        source_id=pd.Series(["hf_cryptocompare_2020_2025"] * len(df)),
        source_record_id=df["id"].astype("string"),
        title=df["title"].astype("string"),
        article_url=url,
        source_name=df["source"].astype("string"),
        publisher_domain=domain_of(url),
        ts_precision=pd.Series(["second"] * len(df)),
        ts_origin=pd.Series(["publisher"] * len(df)),
        tz_basis=pd.Series(["utc_documented_epoch"] * len(df)),
        language_hint=pd.Series(["en"] * len(df)),
        relevance_hint=df["categories"].astype("string"),
    )
    out["published_at_utc"] = ts
    out["first_seen_at_utc"] = ts
    prof = _profile("hf_cryptocompare_2020_2025", df, ts, df["title"],
                    ts_note="CryptoCompare published_on epoch (UTC), second precision",
                    dup_key=["id"], labels=["categories (asset tags)"], price_targets=[],
                    url="https://huggingface.co/datasets/maryamfakhari/crypto-news-coindesk-2020-2025")
    return out, prof


# ── 9. Yahoo Finance bitcoin news 2011-2025 (HF) ─────────────────────────────
def load_yahoo() -> tuple[pd.DataFrame, dict]:
    df = pd.concat([pd.read_parquet(C.RAW_DIR / "hf_yahoo" / f"train-{i}.parquet",
                                    columns=["time_unix", "title", "url", "source", "source_url", "title_matches"])
                    for i in (0, 1)], ignore_index=True)
    ts = pd.to_datetime(pd.to_numeric(df["time_unix"], errors="coerce"), unit="s", utc=True)
    url = df["url"].astype("string")
    src_dom = domain_of(df["source_url"].astype("string"))
    out = _frame(
        len(df),
        source_id=pd.Series(["hf_yahoo_bitcoin_news"] * len(df)),
        source_record_id=url,
        title=df["title"].astype("string"),
        article_url=url,
        source_name=df["source"].astype("string"),
        publisher_domain=src_dom.where(src_dom.str.len() > 0, domain_of(url)),
        ts_precision=pd.Series(["second"] * len(df)),
        ts_origin=pd.Series(["publisher"] * len(df)),
        tz_basis=pd.Series(["utc_explicit_epoch"] * len(df)),
        language_hint=pd.Series(["en"] * len(df)),
        relevance_hint=df["title_matches"].astype("string"),
        source_flags=pd.Series(["syndicated_via_yahoo;"] * len(df)),
    )
    out["published_at_utc"] = ts
    out["first_seen_at_utc"] = ts
    prof = _profile("hf_yahoo_bitcoin_news", df, ts, df["title"], ts_note="UNIX epoch UTC (Yahoo listing time)",
                    dup_key=["url"], labels=[], price_targets=[],
                    url="https://huggingface.co/datasets/edaschau/bitcoin_news")
    return out, prof


# ── 10. katelabs headlines Feb-Apr 2026 (HF) ────────────────────────────────
def load_katelabs() -> tuple[pd.DataFrame, dict]:
    df = pd.read_parquet(C.RAW_DIR / "hf_katelabs" / "headlines_2026-02_2026-04.parquet")
    ts = pd.to_datetime(df["published_at"], utc=True, errors="coerce")
    ing = pd.to_datetime(df["ingested_at"], utc=True, errors="coerce")
    score = pd.to_numeric(df["score"], errors="coerce")
    lab = np.select([score > 0.05, score < -0.05], ["POSITIVE", "NEGATIVE"], default="NEUTRAL")
    coins = df["coins"].apply(lambda v: "|".join(list(v)) if v is not None else "")
    url = df["url"].astype("string")
    flags = np.where(ing < ts - pd.Timedelta(minutes=10), "ingested_before_published;", "")
    out = _frame(
        len(df),
        source_id=pd.Series(["hf_katelabs_2026"] * len(df)),
        source_record_id=df["id"].astype("string"),
        title=df["headline"].astype("string"),
        article_url=url,
        source_name=df["source"].astype("string"),
        publisher_domain=df["domain"].astype("string"),
        ts_precision=pd.Series(["second"] * len(df)),
        ts_origin=pd.Series(["publisher"] * len(df)),
        tz_basis=pd.Series(["utc_explicit"] * len(df)),
        language_hint=pd.Series(["en"] * len(df)),
        relevance_hint=pd.Series(coins),
        previous_dataset_label=pd.Series(np.where(score.notna(), lab, "")),
        previous_dataset_direction=df["news_type"].astype("string"),
        previous_dataset_source=pd.Series(["katelabs(score sign; news_type)"] * len(df)),
        source_flags=pd.Series(flags),
    )
    out["published_at_utc"] = ts
    out["first_seen_at_utc"] = ing.where(ing.notna() & (ing >= ts - pd.Timedelta(minutes=10)), ts)
    prof = _profile("hf_katelabs_2026", df, ts, df["headline"], ts_note="publisher time + ingestion time (UTC)",
                    dup_key=["id"], labels=["score", "news_type"], price_targets=["prices_1h (separate file)"],
                    url="https://huggingface.co/datasets/katelabs/crypto-news-scored")
    return out, prof


LOADERS = {
    "dymyt_primary": load_dymyt,
    "cryptovision_local": load_cryptovision,
    "merged_daily_local": load_merged_daily,
    "bitcoin_sentiments_21_24_local": load_bitcoin_sentiments,
    "btc_daily_headlines_local": load_btc_daily_headlines,
    "mouadja02_bitcoin_news": load_mouadja02,
    "speirsy11_crypto_news": load_speirsy11,
    "hf_cryptocompare_2020_2025": load_cryptocompare,
    "hf_yahoo_bitcoin_news": load_yahoo,
    "hf_katelabs_2026": load_katelabs,
}

# Inspected but deliberately not used as event rows.
EXCLUDED_SOURCES = {
    "tweets_local": ("archive/tweets.csv", "social-media posts, not news articles"),
    "financial_phrasebank_local": ("archive 4/all-data.csv", "generic sentiment sentences with no timestamps"),
    "SahandNZ/cryptonews-articles-with-price-momentum-labels": (
        "huggingface", "date-only timestamps and pre-processed text without headlines"),
    "maryamfakhari/CryptoNewsImpact": ("huggingface", "LLM-generated impact labels, same articles as CryptoCompare set"),
}


def profile_excluded() -> list[dict]:
    out = []
    t = C.LOCAL["tweets"]
    if t.exists():
        x = pd.read_csv(t, usecols=["date", "text"])
        ts = pd.to_datetime(x["date"], utc=True, errors="coerce", format="mixed")
        out.append({"source": "tweets_local", "rows": int(len(x)), "columns": list(pd.read_csv(t, nrows=1).columns),
                    **_ts_profile(ts), "excluded_reason": EXCLUDED_SOURCES["tweets_local"][1]})
    f = C.LOCAL["financial_phrasebank"]
    if f.exists():
        x = pd.read_csv(f, header=None, encoding="latin-1")
        out.append({"source": "financial_phrasebank_local", "rows": int(len(x)), "columns": ["label", "sentence"],
                    "date_min": None, "date_max": None,
                    "excluded_reason": EXCLUDED_SOURCES["financial_phrasebank_local"][1]})
    for k in ("SahandNZ/cryptonews-articles-with-price-momentum-labels", "maryamfakhari/CryptoNewsImpact"):
        out.append({"source": k, "rows": None, "excluded_reason": EXCLUDED_SOURCES[k][1]})
    return out
