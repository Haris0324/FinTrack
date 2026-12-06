"""Build the revised FinTrack BTC news-event dataset (2016 -> today).

Usage (from the FinTrack repo root):
    pip install -r xgboost_engine/revised_dataset/requirements.txt
    python xgboost_engine/revised_dataset/build_revised_dataset.py

Options:
    --finbert run          score every headline with FinBERT (default, cached)
    --finbert cache-only   use cached scores only (fast dev runs)
    --offline              do not download; use files already in custom_data/
    --inspect-only         print the source inspection report and stop

Outputs: xgboost_engine/custom_data/revised_event_dataset/
Does not touch existing models, datasets or the deployed pipeline.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import platform
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))

import config as C          # noqa: E402
import download as D        # noqa: E402
import prices as P          # noqa: E402
import sources as S         # noqa: E402
import text as T            # noqa: E402


def write_parquet(df: pd.DataFrame, path) -> None:
    """Portable parquet: no pandas-version metadata and plain `string` columns, so files written
    with new pandas/pyarrow load cleanly in Google Colab's older pandas/pyarrow (and vice versa)."""
    import pyarrow as pa
    import pyarrow.parquet as pq
    t = pa.Table.from_pandas(df, preserve_index=False).replace_schema_metadata(None)
    t = t.cast(pa.schema([pa.field(f.name, pa.string() if pa.types.is_large_string(f.type) else f.type) for f in t.schema]))
    pq.write_table(t, str(path), compression="snappy")

pd.set_option("display.width", 200)
pd.set_option("display.max_columns", 30)

NAIVE_TZ_SOURCES = ["merged_daily_local", "bitcoin_sentiments_21_24_local", "mouadja02_bitcoin_news"]
TZ_REFERENCE_SOURCES = ["cryptovision_local", "hf_cryptocompare_2020_2025", "hf_yahoo_bitcoin_news",
                        "hf_katelabs_2026", "speirsy11_crypto_news", "dymyt_primary"]

REPUTABLE = {  # publisher tier used as a feature (1 = most authoritative)
    1: ["reuters", "bloomberg", "wsj", "ft.com", "cnbc", "sec.gov", "federalreserve.gov", "treasury.gov",
        "fed", "sec", "the guardian", "theguardian", "associated press", "apnews", "fortune", "business insider"],
    2: ["coindesk", "cointelegraph", "theblock", "the block", "decrypt", "bitcoin magazine", "bitcoinmagazine",
        "blockworks", "dlnews", "forbes", "yahoo", "marketwatch", "barron", "axios", "panews"],
}

KEYWORD_FLAGS = {
    "kw_breaking": r"\b(breaking|just in|urgent|alert|flash)\b",
    "kw_etf": r"\betfs?\b|exchange[- ]traded",
    "kw_sec_regulatory": r"\b(sec|cftc|regulat\w+|lawsuit|court|ban\w*|legal|senate|congress|bill)\b",
    "kw_macro": r"\b(fed|federal reserve|fomc|powell|inflation|cpi|interest rates?|rate (hike|cut)s?|jobs report|recession|tariffs?)\b",
    "kw_exchange_name": r"\b(binance|coinbase|kraken|ftx|bitfinex|okx|bybit|gemini|bitstamp|huobi|htx)\b",
    "kw_prominent_figure": r"\b(musk|saylor|trump|powell|gensler|cz|bankman|fink|dimon|buffett|yellen|bukele|atkins)\b",
    "kw_negative_event": r"\b(hack\w*|crash\w*|ban\w*|fraud|scam|lawsuit|sue[sd]?|plunge\w*|collapse\w*|bankrupt\w*|liquidat\w+|sell-?off|dump\w*|reject\w*|delay\w*|probe|investigat\w+|arrest\w*)\b",
    "kw_positive_event": r"\b(approv\w+|surge\w*|rall\w+|record|all-time high|ath|adopt\w*|launch\w*|partner\w*|inflows?|bull\w*|soar\w*|breakout|accumulat\w+|buy\w*)\b",
    "kw_price_move": r"(\$\d|\d+%|\bprice\b|\b(rises?|falls?|drops?|jumps?|climbs?|slides?|gains?|loses?)\b)",
    "kw_halving": r"\bhalving\b",
    "kw_question": r"\?\s*$",
}


# ═════════════════════════════════════════════════════════════════════════════
def banner(msg: str) -> None:
    print("\n" + "═" * 78 + f"\n{msg}\n" + "═" * 78)


def print_config() -> dict:
    banner("CONFIGURATION (thresholds are targets/filters, never features)")
    cfg = {
        "coverage_start_utc": str(C.START_UTC),
        "direction_thresholds_pct": C.DIRECTION_THRESHOLDS_PCT,
        "impact_thresholds_pct": C.IMPACT_THRESHOLDS_PCT,
        "volnorm_z_threshold": C.VOLNORM_Z_THRESHOLD,
        "backward_minutes": C.BACKWARD_MINUTES, "forward_minutes": C.FORWARD_MINUTES,
        "candle_gap_tolerance_min": C.CANDLE_GAP_TOLERANCE_MIN,
        "dedup_window_hours": C.DEDUP_WINDOW_HOURS,
        "min_title_chars": C.MIN_TITLE_CHARS, "min_title_words": C.MIN_TITLE_WORDS,
        "finbert_low_confidence": C.FINBERT_LOW_CONFIDENCE,
        "split_fractions": C.SPLIT_FRACTIONS, "embargo_hours": C.EMBARGO_HOURS,
        "binance_safe_from": str(C.BINANCE_SAFE_FROM),
    }
    for h, thr in C.DIRECTION_THRESHOLDS_PCT.items():
        imp = C.IMPACT_THRESHOLDS_PCT[h]
        print(f"  direction_{h}: BULLISH if return >= +{thr:.2f}% | BEARISH if return <= -{thr:.2f}% | else NEUTRAL")
        print(f"  impact_{h}   : LOW if |r| < {imp['medium']:.2f}% | MEDIUM if < {imp['high']:.2f}% | else HIGH")
    print(f"  direction_3h_volnorm: z = r_3h / (1m-vol_24h * sqrt(180)); BULLISH z>=+{C.VOLNORM_Z_THRESHOLD}, "
          f"BEARISH z<=-{C.VOLNORM_Z_THRESHOLD}")
    print(f"  Primary target: direction_3h (forward_return_180m_pct). Regression target: forward_return_180m_pct")
    print(f"  Dedup window {C.DEDUP_WINDOW_HOURS}h | FinBERT low-confidence < {C.FINBERT_LOW_CONFIDENCE} | "
          f"embargo {C.EMBARGO_HOURS}h | splits {C.SPLIT_FRACTIONS}")
    return cfg


# ═════════════════════════════════════════════════════════════════════════════
def load_all(offline: bool):
    if not offline:
        banner("DOWNLOADING PUBLIC SOURCES (cached)")
        D.download_news_sources()
    frames, profiles = [], []
    banner("STEP 1 — SOURCE INSPECTION")
    for key, fn in S.LOADERS.items():
        t0 = time.time()
        try:
            df, prof = fn()
        except FileNotFoundError as exc:
            print(f"  ! {key}: missing ({exc}) — skipped")
            profiles.append({"source": key, "rows": 0, "missing": True})
            continue
        frames.append(df)
        profiles.append(prof)
        print(f"\n[{key}]  ({time.time() - t0:.1f}s)")
        print(f"  rows                : {prof['rows']:,}")
        cols = prof.get("columns", [])
        print(f"  columns ({len(cols)}): {', '.join(cols[:18])}{' …' if len(cols) > 18 else ''}")
        print(f"  date range          : {prof.get('date_min')} → {prof.get('date_max')}")
        print(f"  timestamp quality   : {prof.get('timestamp_quality_note')} | unparseable={prof.get('unparseable_timestamps')}"
              f" | midnight share={prof.get('share_midnight')}")
        print(f"  duplicates on {prof.get('duplicate_key')}: {prof.get('duplicate_rows_on_key')}")
        print(f"  rows with headline  : {prof.get('rows_with_headline'):,}"
              + (f"  ({prof['rows_with_headline_note']})" if prof.get("rows_with_headline_note") else ""))
        print(f"  label columns       : {prof.get('label_columns')}")
        print(f"  price targets       : {prof.get('price_target_columns') or 'none (labelled here from Binance)'}")
    excluded = S.profile_excluded()
    print("\n[inspected but excluded]")
    for e in excluded:
        print(f"  - {e['source']}: rows={e.get('rows')}, range={e.get('date_min')}→{e.get('date_max')} — {e['excluded_reason']}")
    raw = pd.concat(frames, ignore_index=True)
    return raw, profiles, excluded


# ═════════════════════════════════════════════════════════════════════════════
class Rejects:
    def __init__(self):
        self.parts = []

    def add(self, df: pd.DataFrame, mask: pd.Series, reason: str, detail: pd.Series | str = "") -> pd.DataFrame:
        if mask.any():
            r = df.loc[mask, ["raw_row_id", "source_id", "source_record_id", "title", "article_url",
                              "source_name", "published_at_utc"]].copy()
            r["title"] = r["title"].astype("string").str.slice(0, 200)
            r["reason"] = reason
            r["detail"] = detail[mask].astype("string") if isinstance(detail, pd.Series) else detail
            self.parts.append(r)
        return df.loc[~mask]

    def frame(self) -> pd.DataFrame:
        return pd.concat(self.parts, ignore_index=True) if self.parts else pd.DataFrame()


def resolve_timezones(df: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    banner("TIMEZONE RESOLUTION for naive-timestamp sources (cross-source title matching)")
    aware = df[df["source_id"].isin(TZ_REFERENCE_SOURCES)]
    ref = aware[["normalized_title"]].assign(published_at_utc=pd.to_datetime(aware["published_at_utc"], utc=True))
    report = {}
    parts = [aware.assign(published_at_utc=ref["published_at_utc"],
                          first_seen_at_utc=pd.to_datetime(aware["first_seen_at_utc"], utc=True))]
    for src in df["source_id"].unique():
        if src in TZ_REFERENCE_SOURCES:
            continue
        sub = df[df["source_id"] == src].copy()
        naive_pub = pd.to_datetime(sub["published_at_utc"], errors="coerce")
        if getattr(naive_pub.dt, "tz", None) is not None:
            naive_pub = naive_pub.dt.tz_localize(None)
        naive_seen = pd.to_datetime(sub["first_seen_at_utc"], errors="coerce")
        if getattr(naive_seen.dt, "tz", None) is not None:
            naive_seen = naive_seen.dt.tz_localize(None)
        if src in NAIVE_TZ_SOURCES:
            res = T.infer_timezone(sub.assign(published_at_utc=naive_pub), ref)
            tz = res["tz"] if res["tz"] and res["agreement"] and res["agreement"] >= 0.5 else "UTC"
            res["applied"] = tz
            res["verified"] = bool(res["tz"] and res["agreement"] and res["agreement"] >= 0.5)
            report[src] = res
            print(f"  {src:34s} matches={res['matches']:>6} best={res['tz']} agreement={res['agreement']} → applied {tz}")
            if res["candidates"]:
                top = sorted(res["candidates"].items(), key=lambda kv: -kv[1])[:3]
                print(f"  {'':34s} candidates: {top}")
            loc = lambda s: s.dt.tz_localize(tz, ambiguous="NaT", nonexistent="shift_forward").dt.tz_convert("UTC")
            sub["published_at_utc"] = loc(naive_pub)
            sub["first_seen_at_utc"] = loc(naive_seen)
            sub["tz_basis"] = f"inferred:{tz}:agreement={res['agreement']}" if res["verified"] else "assumed_utc_unverified"
        else:
            sub["published_at_utc"] = naive_pub.dt.tz_localize("UTC")
            sub["first_seen_at_utc"] = naive_seen.dt.tz_localize("UTC")
        parts.append(sub)
    out = pd.concat(parts).sort_index()
    out["published_at_utc"] = pd.to_datetime(out["published_at_utc"], utc=True).astype("datetime64[ns, UTC]")
    out["first_seen_at_utc"] = pd.to_datetime(out["first_seen_at_utc"], utc=True).astype("datetime64[ns, UTC]")
    return out, report


def timestamp_quality(df: pd.DataFrame, tz_report: dict) -> pd.Series:
    q = pd.Series("high", index=df.index, dtype="object")
    for src, r in tz_report.items():
        m = df["source_id"] == src
        if not r.get("verified"):
            q[m] = "low"
        elif (r.get("agreement") or 0) < 0.8:
            q[m] = "medium"
    q[df["ts_origin"].isin(["aggregator_first_seen", "unknown"]) & q.eq("high")] = "medium"
    q[df["ts_precision"].eq("date")] = "low"
    t = df["published_at_utc"]
    midnight = (t.dt.hour == 0) & (t.dt.minute == 0) & (t.dt.second == 0)
    # a source whose times are mostly midnight is date-level even if typed as datetime
    src_mid = midnight.groupby(df["source_id"]).transform("mean")
    q[midnight & (src_mid > 0.5)] = "low"
    return q


# ═════════════════════════════════════════════════════════════════════════════
def clean(raw: pd.DataFrame, build_time: pd.Timestamp, rej: Rejects):
    banner("CLEANING & FILTERING")
    df = raw.copy()
    df["raw_row_id"] = np.arange(len(df))
    df["title_raw"] = df["title"]
    df["title"] = T.clean_title(df["title"])
    df["normalized_title"] = T.normalized_title(df["title"])
    df["title_signature"] = T.title_signature(df["normalized_title"])
    df["canonical_url"] = T.canonical_url(df["article_url"])
    print(f"  input rows (all sources): {len(df):,}")

    df, tz_report = resolve_timezones(df)
    df["timestamp_quality"] = timestamp_quality(df, tz_report)

    pub, seen = df["published_at_utc"], df["first_seen_at_utc"]
    df = rej.add(df, pub.isna(), "missing_or_unparseable_timestamp")
    df = rej.add(df, df["published_at_utc"] < C.START_UTC, "before_coverage_start_2016")
    df = rej.add(df, df["published_at_utc"] > build_time + pd.Timedelta(minutes=C.FUTURE_TOLERANCE_MIN),
                 "future_dated_timestamp", df["published_at_utc"].astype("string"))
    flags = df["source_flags"].fillna("")
    contra = flags.str.contains("publisher_time_future|observation_time_invalid|ingested_before_published")
    contra |= (df["first_seen_at_utc"] < df["published_at_utc"] - pd.Timedelta(hours=1))
    df = rej.add(df, contra, "contradictory_timestamps",
                 "first_seen=" + df["first_seen_at_utc"].astype("string") + " flags=" + flags)

    title = df["title"].fillna("")
    words = title.str.split().str.len().fillna(0)
    letters = title.str.count(r"[A-Za-zÀ-￿]")
    df = rej.add(df, title.str.len().eq(0), "empty_headline")
    title = df["title"]; words = title.str.split().str.len(); letters = title.str.count(r"[A-Za-zÀ-￿]")
    df = rej.add(df, letters < 0.5 * title.str.len(), "malformed_headline")
    title = df["title"]; words = title.str.split().str.len()
    df = rej.add(df, (title.str.len() < C.MIN_TITLE_CHARS) | (words < C.MIN_TITLE_WORDS), "headline_too_short")
    df = rej.add(df, df["title"].str.len() > C.MAX_TITLE_CHARS, "headline_too_long_not_a_headline")

    df["language"] = T.detect_language(df["title"], df["language_hint"])
    df = rej.add(df, df["language"].ne("en"), "non_english_headline", df["language"])
    df = rej.add(df, df["title"].str.contains(T.NOT_NEWS_RX), "not_news_ad_navigation_or_widget")

    rel, score = T.tag_relevance(df["title"], df["relevance_hint"])
    df["btc_relevance"], df["btc_relevance_score"] = rel, score
    df = rej.add(df, df["btc_relevance"].eq("Irrelevant Content"), "unrelated_to_crypto_or_macro")
    df["is_btc_relevant"] = df["btc_relevance"].isin(["Bitcoin-Specific", "General Cryptocurrency",
                                                      "Global Financial Markets"])
    print(f"  after row-level filters: {len(df):,}")

    banner("DEDUPLICATION (exact URL | normalized headline | content signature, "
           f"{C.DEDUP_WINDOW_HOURS}h window)")
    df = T.deduplicate(df, C.DEDUP_WINDOW_HOURS)
    # carry previous-dataset labels from any group member to the representative
    for col in ["previous_dataset_label", "previous_dataset_direction", "previous_dataset_impact",
                "previous_dataset_source"]:
        has = df[col].fillna("").str.len() > 0
        first_lab = df[has].sort_values("published_at_utc").groupby("duplicate_group_id")[col].first()
        empty = ~has
        df.loc[empty, col] = df.loc[empty, "duplicate_group_id"].map(first_lab).fillna("")
    dups = df["is_duplicate"]
    print(f"  duplicate rows: {dups.sum():,} in {df.loc[dups, 'duplicate_group_id'].nunique():,} groups")
    df = rej.add(df, dups, "duplicate_of_earlier_event", "group=" + df["duplicate_group_id"])
    print(f"  unique events: {len(df):,}")
    return df, tz_report


# ═════════════════════════════════════════════════════════════════════════════
def publisher_key(df: pd.DataFrame) -> pd.Series:
    dom = df["publisher_domain"].fillna("").str.lower().str.replace(r"^(www|news|m)\.", "", regex=True)
    name = df["source_name"].fillna("").str.lower().str.strip()
    key = dom.where(dom.str.len() > 0, name)
    return key.str.replace(r"\s+", "_", regex=True).replace("", "unknown")


def publisher_tier(df: pd.DataFrame) -> pd.Series:
    hay = (df["publisher_domain"].fillna("") + " " + df["source_name"].fillna("")).str.lower()
    tier = pd.Series(3, index=df.index, dtype="int8")
    for t in (2, 1):
        rx = "|".join(map(lambda s: s.replace(".", r"\."), REPUTABLE[t]))
        tier[hay.str.contains(rx, regex=True)] = t
    return tier


def add_text_features(df: pd.DataFrame) -> pd.DataFrame:
    df["event_type"] = T.tag_event_type(df["title"])
    ents = T.entity_flags(df["title"])
    df = pd.concat([df, ents], axis=1)
    import warnings
    with warnings.catch_warnings():          # patterns use groups only for alternation
        warnings.simplefilter("ignore", UserWarning)
        for k, rx in KEYWORD_FLAGS.items():
            df[k] = df["title"].str.contains(rx, case=False, regex=True).astype("int8")
    df["headline_char_len"] = df["title"].str.len().astype("int16")
    df["headline_word_count"] = df["title"].str.split().str.len().astype("int16")
    letters = df["title"].str.count(r"[A-Za-z]").clip(lower=1)
    df["headline_upper_ratio"] = (df["title"].str.count(r"[A-Z]") / letters).round(4)
    df["publisher_key"] = publisher_key(df)
    df["publisher_tier"] = publisher_tier(df)
    t = df["published_at_utc"]
    df["hour_of_day"] = t.dt.hour.astype("int8")
    df["day_of_week"] = t.dt.dayofweek.astype("int8")
    df["is_weekend"] = (df["day_of_week"] >= 5).astype("int8")
    df["is_us_market_hours"] = (((t.dt.hour * 60 + t.dt.minute) >= 13 * 60 + 30)
                                & (t.dt.hour < 20) & (df["day_of_week"] < 5)).astype("int8")
    return df


def add_prices(df: pd.DataFrame, rej: Rejects) -> tuple[pd.DataFrame, dict]:
    banner("PRICE ALIGNMENT (Binance BTCUSDT 1m; Bitstamp BTCUSD 1m before 2017-08-26)")
    now = pd.Timestamp.now(tz="UTC")
    bn_path = C.CANDLE_DIR / "binance_btcusdt_1m.parquet"
    bn_df = pd.read_parquet(bn_path) if bn_path.exists() else D.build_binance_minutes(now)
    bs_df = D.build_bitstamp_minutes()
    venues = {"binance_btcusdt_1m": bn_df}
    if bs_df is not None:
        venues["bitstamp_btcusd_1m"] = bs_df
    print(f"  Binance bars : {len(bn_df):,}  ({pd.to_datetime(bn_df.minute.min() * 60, unit='s')} → "
          f"{pd.to_datetime(bn_df.minute.max() * 60, unit='s')})")
    if bs_df is not None:
        print(f"  Bitstamp bars: {len(bs_df):,}  ({pd.to_datetime(bs_df.minute.min() * 60, unit='s')} → "
              f"{pd.to_datetime(bs_df.minute.max() * 60, unit='s')})")
    use_bn = df["published_at_utc"] >= C.BINANCE_SAFE_FROM
    parts, checks = [], {}
    for name, mask in (("binance_btcusdt_1m", use_bn), ("bitstamp_btcusd_1m", ~use_bn)):
        if not mask.any() or name not in venues:
            continue
        bars = P.Bars(venues[name], name)
        ts = df.loc[mask, "published_at_utc"]
        tg = P.align_targets(ts, bars)
        mf = P.market_features(ts, bars)
        parts.append(pd.concat([tg, mf], axis=1))
        checks[name] = P.verify_no_lookahead(ts, venues[name], name)
        print(f"  {name}: {mask.sum():,} events aligned | look-ahead check: {checks[name]}")
    pr = pd.concat(parts).reindex(df.index)
    df = pd.concat([df, pr], axis=1)

    # invalid prices: non-positive or an impossible 1-minute jump (>20%)
    bad = (df["price_at_event"] <= 0) | (df["backward_return_1m_pct"].abs() > 20) | \
          (df["forward_return_1m_pct"].abs() > 20)
    df = rej.add(df, bad.fillna(False), "invalid_price")
    df["price_unavailable_at_event"] = df["price_at_event"].isna()
    return df, checks


def add_labels(df: pd.DataFrame) -> pd.DataFrame:
    for h, mins in C.HORIZON_MINUTES.items():
        r = df[f"forward_return_{mins}m_pct"]
        thr = C.DIRECTION_THRESHOLDS_PCT[h]
        imp = C.IMPACT_THRESHOLDS_PCT[h]
        d = np.select([r >= thr, r <= -thr], ["BULLISH", "BEARISH"], default="NEUTRAL")
        i = np.select([r.abs() >= imp["high"], r.abs() >= imp["medium"]], ["HIGH", "MEDIUM"], default="LOW")
        df[f"direction_{h}"] = pd.Series(np.where(r.notna(), d, None), index=df.index, dtype="object")
        df[f"impact_{h}"] = pd.Series(np.where(r.notna(), i, None), index=df.index, dtype="object")
        df[f"target_available_{h}"] = r.notna()
    sigma = df["realized_vol_1440m"] / 100.0
    z = (df["forward_return_180m_pct"] / 100.0) / (sigma * np.sqrt(180))
    z = z.where(sigma > 0)
    df["forward_return_180m_volnorm"] = z.round(4)
    dz = np.select([z >= C.VOLNORM_Z_THRESHOLD, z <= -C.VOLNORM_Z_THRESHOLD], ["BULLISH", "BEARISH"],
                   default="NEUTRAL")
    df["direction_3h_volnorm"] = pd.Series(np.where(z.notna(), dz, None), index=df.index, dtype="object")
    return df


def add_finbert(df: pd.DataFrame, mode: str) -> pd.DataFrame:
    banner(f"FINBERT SCORING (nlp_engine/finbert_finetuned, mode={mode})")
    import finbert_scorer as F
    if mode == "cache-only":
        cache = pd.read_parquet(F.CACHE) if F.CACHE.exists() else pd.DataFrame(
            columns=["key", "finbert_positive", "finbert_negative", "finbert_neutral"])
        keys = df["title"].map(F._key)
        s = cache.set_index("key")
        out = pd.DataFrame(index=df.index)
        for c in ("finbert_positive", "finbert_negative", "finbert_neutral"):
            out[c] = keys.map(s[c]).astype(float) if len(s) else np.nan
        probs = out[["finbert_positive", "finbert_negative", "finbert_neutral"]].to_numpy()
        has = ~np.isnan(probs).any(axis=1)
        out["finbert_confidence"] = np.where(has, np.nanmax(np.where(has[:, None], probs, 0), axis=1), np.nan)
        arg = np.array(["positive", "negative", "neutral"])[np.nan_to_num(probs, nan=-1).argmax(axis=1)]
        out["finbert_argmax"] = np.where(has, arg, None)
        out["finbert_low_confidence"] = np.where(has, out["finbert_confidence"] < C.FINBERT_LOW_CONFIDENCE, True)
        out["finbert_sentiment"] = np.where(~has, "not_scored",
                                            np.where(out["finbert_low_confidence"], "uncertain", arg))
        print(f"  cached scores found for {has.sum():,}/{len(df):,} headlines")
    else:
        out = F.score_titles(df["title"])
    df = pd.concat([df, out], axis=1)
    df["finbert_bull_bear_spread"] = (df["finbert_positive"] - df["finbert_negative"]).round(4)
    return df


# ═════════════════════════════════════════════════════════════════════════════
def make_splits(df: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    banner("CHRONOLOGICAL SPLITS (24h embargo, no shuffling)")
    eligible = (df["timestamp_quality"].isin(["high", "medium"]) & df["target_available_3h"]
                & df["is_btc_relevant"] & ~df["is_duplicate"])
    scored = df["finbert_sentiment"].ne("not_scored")
    if scored.any():          # dev runs with an empty FinBERT cache keep all rows
        eligible &= scored
    df["strict_3h_eligible"] = eligible
    df["split"] = np.where(eligible, "unassigned", "excluded")
    e = df.loc[eligible].sort_values("published_at_utc")
    n = len(e)
    c1 = e["published_at_utc"].iloc[int(n * C.SPLIT_FRACTIONS["train"])]
    c2 = e["published_at_utc"].iloc[int(n * (C.SPLIT_FRACTIONS["train"] + C.SPLIT_FRACTIONS["validation"]))]
    emb = pd.Timedelta(hours=C.EMBARGO_HOURS)
    t = df["published_at_utc"]
    df.loc[eligible & (t < c1), "split"] = "train"
    df.loc[eligible & (t >= c1) & (t < c1 + emb), "split"] = "embargo"
    df.loc[eligible & (t >= c1 + emb) & (t < c2), "split"] = "validation"
    df.loc[eligible & (t >= c2) & (t < c2 + emb), "split"] = "embargo"
    df.loc[eligible & (t >= c2 + emb), "split"] = "test"
    info = {}
    for s in ("train", "embargo", "validation", "test", "excluded"):
        sub = df[df["split"] == s]
        info[s] = {"rows": int(len(sub)),
                   "date_min": str(sub["published_at_utc"].min()) if len(sub) else None,
                   "date_max": str(sub["published_at_utc"].max()) if len(sub) else None}
        print(f"  {s:10s}: {len(sub):>8,} rows  {info[s]['date_min']} → {info[s]['date_max']}")
    # every duplicate group lives in exactly one split (only representatives are kept)
    assert df.groupby("duplicate_group_id")["split"].nunique().max() == 1
    # embargo really separates the label windows
    tr_max = df.loc[df.split == "train", "published_at_utc"].max()
    va_min = df.loc[df.split == "validation", "published_at_utc"].min()
    va_max = df.loc[df.split == "validation", "published_at_utc"].max()
    te_min = df.loc[df.split == "test", "published_at_utc"].min()
    info["gap_train_to_validation_hours"] = round((va_min - tr_max).total_seconds() / 3600, 2)
    info["gap_validation_to_test_hours"] = round((te_min - va_max).total_seconds() / 3600, 2)
    print(f"  gaps: train→val {info['gap_train_to_validation_hours']}h, val→test {info['gap_validation_to_test_hours']}h")
    assert info["gap_train_to_validation_hours"] >= C.EMBARGO_HOURS and info["gap_validation_to_test_hours"] >= C.EMBARGO_HOURS
    return df, info


# ═════════════════════════════════════════════════════════════════════════════
SCHEMA_COLUMNS = [
    "event_id", "title", "normalized_title", "article_url", "source_name", "publisher_domain",
    "published_at_utc", "first_seen_at_utc", "event_type", "language", "btc_relevance", "btc_relevance_score",
    "finbert_sentiment", "finbert_positive", "finbert_negative", "finbert_neutral", "finbert_confidence",
    "previous_dataset_label", "previous_dataset_direction", "previous_dataset_impact", "previous_dataset_source",
    "duplicate_group_id", "is_duplicate", "is_btc_relevant", "data_quality_flag",
]
PRICE_COLUMNS = (["price_before_1m", "price_before_5m", "price_before_15m", "price_before_60m", "price_at_event"]
                 + [f"price_after_{k}m" for k in C.FORWARD_MINUTES]
                 + [f"backward_return_{k}m_pct" for k in C.BACKWARD_MINUTES]
                 + [f"forward_return_{k}m_pct" for k in C.FORWARD_MINUTES]
                 + ["direction_3h", "impact_3h", "direction_1h", "impact_1h", "direction_24h", "impact_24h"])
PROVENANCE_COLUMNS = ["source_id", "source_record_id", "group_sources", "duplicate_group_size", "timestamp_quality",
                      "tz_basis", "ts_origin", "ts_precision", "price_source", "split", "strict_3h_eligible",
                      "finbert_argmax", "finbert_low_confidence", "target_available_1h", "target_available_3h",
                      "target_available_24h", "price_unavailable_at_event", "publisher_key", "publisher_tier"]

FEATURE_GROUPS = {
    "A_text": {
        "tfidf_source_column": "normalized_title",
        "tfidf_note": "fit TfidfVectorizer on the TRAIN split only, then transform validation/test",
        "categorical": ["publisher_key", "event_type", "btc_relevance"],
        "numeric": ["publisher_tier", "btc_relevance_score", "finbert_positive", "finbert_negative",
                    "finbert_neutral", "finbert_confidence", "finbert_bull_bear_spread",
                    "headline_char_len", "headline_word_count", "headline_upper_ratio", "entity_count"]
        + list(T.ENTITY_PATTERNS.keys()) + list(KEYWORD_FLAGS.keys()),
    },
    "B_pre_event_market": {
        "numeric": [f"backward_return_{k}m_pct" for k in C.BACKWARD_MINUTES + C.EXTRA_BACKWARD_FEATURE_MINUTES]
        + ["realized_vol_60m", "realized_vol_240m", "realized_vol_1440m", "range_60m_pct", "range_1440m_pct",
           "volume_60m_vs_24h"] + P.HOURLY_FEATURES
        + ["market_regime_code", "hour_of_day", "day_of_week", "is_weekend", "is_us_market_hours"],
        "categorical": ["market_regime"],
    },
}
TARGETS = {
    "primary_classification": "direction_3h",
    "primary_regression": "forward_return_180m_pct",
    "classification": ["direction_1h", "direction_3h", "direction_24h", "direction_3h_volnorm",
                       "impact_1h", "impact_3h", "impact_24h"],
    "regression": [f"forward_return_{k}m_pct" for k in C.FORWARD_MINUTES] + ["forward_return_180m_volnorm"],
    "availability_flags": ["target_available_1h", "target_available_3h", "target_available_24h"],
}
# Columns that must never be used as inputs (future information or identifiers)
FORBIDDEN_AS_FEATURE_PREFIXES = ("price_after_", "forward_return_", "direction_", "impact_", "target_",
                                 "previous_dataset_", "price_at_event", "split", "event_id", "duplicate_")


def feature_list() -> list[str]:
    f = []
    for g in FEATURE_GROUPS.values():
        f += g.get("numeric", []) + g.get("categorical", [])
    return f


def assemble(df: pd.DataFrame, tz_report: dict) -> pd.DataFrame:
    df["event_id"] = [hashlib.sha1(f"{n}|{t.isoformat()}|{u}".encode()).hexdigest()[:20]
                      for n, t, u in zip(df["normalized_title"], df["published_at_utc"], df["canonical_url"])]
    flags = df["source_flags"].fillna("").astype(str)
    flags = flags + np.where(df["timestamp_quality"].eq("low"), "low_timestamp_quality;", "")
    flags = flags + np.where(df["tz_basis"].astype(str).str.startswith("inferred"), "timezone_inferred;", "")
    flags = flags + np.where(df["finbert_low_confidence"].astype(bool), "finbert_low_confidence;", "")
    flags = flags + np.where(~df["target_available_3h"], "target_3h_unavailable;", "")
    flags = flags + np.where(df["price_unavailable_at_event"], "no_candle_at_event;", "")
    flags = flags + np.where(df["bar_coverage_1440m"] < 0.95, "pre_event_candle_gaps;", "")
    df["data_quality_flag"] = pd.Series(flags, index=df.index).str.strip(";").replace("", "ok")
    extra = [c for c in feature_list() if c not in SCHEMA_COLUMNS + PRICE_COLUMNS]
    tail = ["price_pre_event_last", "direction_3h_volnorm", "forward_return_180m_volnorm"] \
        + [f"bar_coverage_{k}m" for k in (60, 240, 1440)]
    cols = SCHEMA_COLUMNS + PRICE_COLUMNS + PROVENANCE_COLUMNS + extra + tail
    seen, ordered = set(), []
    for c in cols:
        if c not in seen and c in df.columns:
            ordered.append(c); seen.add(c)
    out = df[ordered].sort_values("published_at_utc").reset_index(drop=True)
    for c in out.columns:
        if out[c].dtype == object:
            out[c] = out[c].astype("string")
    return out


# ═════════════════════════════════════════════════════════════════════════════
def validate(ev: pd.DataFrame, rejected: pd.DataFrame, raw_rows: int, checks: dict) -> dict:
    banner("VALIDATION REPORT")
    v = {}
    v["event_id_unique"] = bool(ev["event_id"].is_unique)
    assert v["event_id_unique"], "event_id is not unique"
    v["rows_before_cleaning"] = int(raw_rows)
    v["rows_after_cleaning"] = int(len(ev))
    v["rows_rejected"] = int(len(rejected))
    v["rows_with_real_headlines"] = int(ev["title"].str.len().gt(0).sum())
    v["rows_with_valid_3h_target"] = int(ev["target_available_3h"].sum())
    v["rows_strict_3h_training_eligible"] = int(ev["strict_3h_eligible"].sum())
    v["rejections_by_reason"] = rejected["reason"].value_counts().to_dict() if len(rejected) else {}
    v["rejections_by_source_and_reason"] = (rejected.groupby(["source_id", "reason"]).size().unstack(fill_value=0)
                                            .to_dict(orient="index") if len(rejected) else {})
    yr = ev["published_at_utc"].dt.year
    v["rows_by_year"] = {int(k): int(x) for k, x in yr.value_counts().sort_index().items()}
    v["eligible_rows_by_year"] = {int(k): int(x) for k, x in yr[ev.strict_3h_eligible].value_counts().sort_index().items()}
    v["rows_by_publisher_top40"] = ev["publisher_key"].value_counts().head(40).to_dict()
    v["rows_by_source_dataset"] = ev["source_id"].value_counts().to_dict()
    v["rows_by_event_type"] = ev["event_type"].value_counts().to_dict()
    v["rows_by_btc_relevance"] = ev["btc_relevance"].value_counts().to_dict()
    v["rows_by_timestamp_quality"] = ev["timestamp_quality"].value_counts().to_dict()
    v["finbert_sentiment"] = ev["finbert_sentiment"].value_counts().to_dict()
    for h in ("1h", "3h", "24h"):
        el = ev[ev.strict_3h_eligible]
        v[f"direction_{h}_all"] = ev[f"direction_{h}"].value_counts().to_dict()
        v[f"class_balance_direction_{h}_eligible_pct"] = (el[f"direction_{h}"].value_counts(normalize=True) * 100).round(2).to_dict()
        v[f"class_balance_impact_{h}_eligible_pct"] = (el[f"impact_{h}"].value_counts(normalize=True) * 100).round(2).to_dict()
    v["class_balance_direction_3h_volnorm_eligible_pct"] = (ev[ev.strict_3h_eligible]["direction_3h_volnorm"]
                                                            .value_counts(normalize=True) * 100).round(2).to_dict()
    for s in ("train", "validation", "test"):
        sub = ev[ev.split == s]
        v[f"class_balance_direction_3h_{s}_pct"] = (sub["direction_3h"].value_counts(normalize=True) * 100).round(2).to_dict()
    miss = (ev.isna().mean() * 100).round(2)
    v["missing_values_pct"] = miss[miss > 0].sort_values(ascending=False).to_dict()

    feats = feature_list()
    tcols = set(TARGETS["classification"] + TARGETS["regression"] + TARGETS["availability_flags"])
    v["target_columns_in_feature_list"] = sorted(tcols & set(feats))
    v["forbidden_prefix_columns_in_feature_list"] = sorted(
        f for f in feats if f.startswith(FORBIDDEN_AS_FEATURE_PREFIXES) and not f.startswith("backward_return"))
    v["future_price_columns_in_feature_list"] = sorted(f for f in feats if "after" in f or "forward" in f)
    v["features_missing_from_events"] = sorted(set(feats) - set(ev.columns))
    v["lookahead_recompute_check"] = checks
    ok = (not v["target_columns_in_feature_list"] and not v["forbidden_prefix_columns_in_feature_list"]
          and not v["future_price_columns_in_feature_list"] and not v["features_missing_from_events"]
          and all(c["mismatches"] == 0 for c in checks.values()))
    v["leakage_checks_passed"] = bool(ok)

    print(f"  event_id unique                 : {v['event_id_unique']}")
    print(f"  rows before cleaning (all srcs) : {v['rows_before_cleaning']:,}")
    print(f"  rows after cleaning (events)    : {v['rows_after_cleaning']:,}")
    print(f"  rows rejected                   : {v['rows_rejected']:,}")
    print(f"  rows with real headlines        : {v['rows_with_real_headlines']:,}")
    print(f"  rows with valid 3h target       : {v['rows_with_valid_3h_target']:,}")
    print(f"  strict 3h training-eligible     : {v['rows_strict_3h_training_eligible']:,}")
    print("\n  rejections by reason:")
    for k, x in v["rejections_by_reason"].items():
        print(f"    {k:40s} {x:>9,}")
    print("\n  rows by year (all / eligible):")
    for y, x in v["rows_by_year"].items():
        print(f"    {y}: {x:>8,} / {v['eligible_rows_by_year'].get(y, 0):>8,}")
    print("\n  rows by source dataset:", v["rows_by_source_dataset"])
    print("\n  top publishers:", dict(list(v["rows_by_publisher_top40"].items())[:20]))
    print("\n  event types:", v["rows_by_event_type"])
    print("\n  FinBERT sentiment:", v["finbert_sentiment"])
    for h in ("1h", "3h", "24h"):
        print(f"\n  direction_{h} class balance (eligible, %): {v[f'class_balance_direction_{h}_eligible_pct']}")
        print(f"  impact_{h}    class balance (eligible, %): {v[f'class_balance_impact_{h}_eligible_pct']}")
    print(f"\n  direction_3h_volnorm balance (eligible, %): {v['class_balance_direction_3h_volnorm_eligible_pct']}")
    for s in ("train", "validation", "test"):
        print(f"  direction_3h in {s:10s}: {v[f'class_balance_direction_3h_{s}_pct']}")
    print("\n  missing values (% of rows, top 25):")
    for k, x in list(v["missing_values_pct"].items())[:25]:
        print(f"    {k:34s} {x:6.2f}%")
    print(f"\n  target columns in feature list       : {v['target_columns_in_feature_list'] or 'NONE ✓'}")
    print(f"  future price/return cols in features : {v['future_price_columns_in_feature_list'] or 'NONE ✓'}")
    print(f"  forbidden-prefix cols in features    : {v['forbidden_prefix_columns_in_feature_list'] or 'NONE ✓'}")
    print(f"  look-ahead recompute check           : {checks}")
    print(f"  LEAKAGE CHECKS PASSED                : {v['leakage_checks_passed']}")
    return v


# ═════════════════════════════════════════════════════════════════════════════
def write_manifest(profiles, excluded, tz_report, ev, rejected) -> pd.DataFrame:
    log = D.download_log()
    rows = []
    kept = ev["source_id"].value_counts()
    rej = rejected["source_id"].value_counts() if len(rejected) else pd.Series(dtype=int)
    for p in profiles:
        src = p["source"]
        files = [(k, v_) for k, v_ in log.items() if f"raw_sources\\{src.split('_')[0]}" in k
                 or f"raw_sources/{src.split('_')[0]}" in k]
        rows.append({
            "source_id": src, "status": "used", "origin_url_or_path": p.get("url"),
            "native_rows": p.get("rows"), "native_date_min": p.get("date_min"), "native_date_max": p.get("date_max"),
            "events_retained": int(kept.get(src, 0)), "rows_rejected_or_duplicate": int(rej.get(src, 0)),
            "timezone_basis": json.dumps(tz_report.get(src, "explicit/documented UTC")),
            "retrieved_at_utc": "; ".join(sorted({str(v_.get("retrieved_at_utc")) for _, v_ in files})) or "local file",
            "sha256": "; ".join(v_.get("sha256", "")[:16] for _, v_ in files[:3]) + (" …" if len(files) > 3 else ""),
            "files": len(files) or 1,
            "license_note": LICENSES.get(src, ""),
        })
    for e in excluded:
        rows.append({"source_id": e["source"], "status": "inspected_excluded", "native_rows": e.get("rows"),
                     "native_date_min": e.get("date_min"), "native_date_max": e.get("date_max"),
                     "license_note": e["excluded_reason"]})
    for name, key in (("binance_btcusdt_1m", "binance"), ("bitstamp_btcusd_1m", "bitstamp")):
        files = [(k, v_) for k, v_ in log.items() if "binance_zip" in k] if key == "binance" else []
        rows.append({"source_id": name, "status": "price_candles",
                     "origin_url_or_path": ("https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1m/"
                                            if key == "binance" else str(C.LOCAL["bitstamp_1m"]) + " (fallback: Bitstamp public OHLC API)"),
                     "files": len(files) or 1,
                     "retrieved_at_utc": (min(str(v_.get("retrieved_at_utc")) for _, v_ in files) + " .. " +
                                          max(str(v_.get("retrieved_at_utc")) for _, v_ in files)) if files else "local file",
                     "license_note": "Binance public market data" if key == "binance" else "Kaggle 'Bitcoin Historical Data' (Bitstamp)"})
    return pd.DataFrame(rows)


LICENSES = {
    "dymyt_primary": "mixed-source non-commercial research release; titles only for rights-cleared rows",
    "cryptovision_local": "Kaggle CryptoVision dataset (local copy) – headline/URL metadata only",
    "merged_daily_local": "local Kaggle file – headline + publisher timestamp only (body text discarded)",
    "bitcoin_sentiments_21_24_local": "local Kaggle file – short descriptions",
    "btc_daily_headlines_local": "local Kaggle file – date-only headlines",
    "mouadja02_bitcoin_news": "MIT (repository LICENSE); Guardian/Finnhub/AlphaVantage metadata",
    "speirsy11_crypto_news": "metadata-only public dataset (see repository)",
    "hf_cryptocompare_2020_2025": "CC BY-NC 4.0 (CoinDesk Data via CryptoCompare API) – non-commercial/academic",
    "hf_yahoo_bitcoin_news": "OpenRAIL – Yahoo Finance listing metadata (body text discarded)",
    "hf_katelabs_2026": "CC BY-NC 4.0 – non-commercial/academic",
}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--finbert", choices=["run", "cache-only"], default="run")
    ap.add_argument("--offline", action="store_true")
    ap.add_argument("--inspect-only", action="store_true")
    args = ap.parse_args()
    t_start = time.time()
    build_time = pd.Timestamp.now(tz="UTC")
    C.OUT_DIR.mkdir(parents=True, exist_ok=True)
    cfg = print_config()

    raw, profiles, excluded = load_all(args.offline)
    if args.inspect_only:
        return
    rej = Rejects()
    df, tz_report = clean(raw, build_time, rej)
    df = add_text_features(df)
    df, checks = add_prices(df, rej)
    df = add_labels(df)
    df = add_finbert(df, args.finbert)
    df, split_info = make_splits(df)
    ev = assemble(df, tz_report)
    rejected = rej.frame()
    v = validate(ev, rejected, len(raw), checks)

    banner("WRITING OUTPUTS")
    out = C.OUT_DIR
    write_parquet(ev, out / "events.parquet")
    ev.to_csv(out / "events.csv", index=False)
    for s in ("train", "validation", "test"):
        write_parquet(ev[ev["split"] == s], out / f"{s}.parquet")
    (out / "feature_columns.json").write_text(json.dumps({
        "groups": FEATURE_GROUPS, "all_features": feature_list(),
        "never_use_as_features_prefixes": list(FORBIDDEN_AS_FEATURE_PREFIXES),
        "note": "All market features use only 1m bars that closed at or before the event minute.",
    }, indent=2))
    (out / "target_columns.json").write_text(json.dumps({
        **TARGETS, "direction_thresholds_pct": C.DIRECTION_THRESHOLDS_PCT,
        "impact_thresholds_pct": C.IMPACT_THRESHOLDS_PCT, "volnorm_z_threshold": C.VOLNORM_Z_THRESHOLD,
        "label_maps": {"direction": {"BEARISH": 0, "NEUTRAL": 1, "BULLISH": 2},
                       "impact": {"LOW": 0, "MEDIUM": 1, "HIGH": 2}},
    }, indent=2))
    manifest = write_manifest(profiles, excluded, tz_report, ev, rejected)
    manifest.to_csv(out / "source_manifest.csv", index=False)
    rejected.to_csv(out / "rejected_rows.csv", index=False)
    report = {
        "built_at_utc": build_time.isoformat(), "build_seconds": round(time.time() - t_start, 1),
        "python": platform.python_version(), "pandas": pd.__version__, "numpy": np.__version__,
        "command": "python xgboost_engine/revised_dataset/build_revised_dataset.py " + " ".join(sys.argv[1:]),
        "config": cfg, "source_profiles": profiles, "excluded_sources": excluded,
        "timezone_inference": tz_report, "splits": split_info, "validation": v,
    }
    (out / "quality_report.json").write_text(json.dumps(report, indent=2, default=str))
    import readme
    (out / "README.md").write_text(readme.render(report, manifest, ev), encoding="utf-8")
    for f in sorted(out.glob("*")):
        if f.is_file():
            print(f"  {f}  ({f.stat().st_size / 1e6:.1f} MB)")
    print(f"\nDone in {time.time() - t_start:.0f}s")


if __name__ == "__main__":
    main()
