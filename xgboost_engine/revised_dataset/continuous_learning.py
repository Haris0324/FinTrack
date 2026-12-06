"""Continuous learning for FinTrack XGBoost v3.

The live pipeline deletes MongoDB articles ~24 h after publication, so this
script keeps its own copy and learns from what actually happened afterwards:

  snapshot  copy new articles from MongoDB (title, source, time, FinBERT output)
            into <state>/live_articles.parquet  — run every 1-3 hours
  label     once an article is >= 25 h old, align it to Binance 1-minute
            candles with exactly the same rules/features as the training dataset
            and append it to <state>/live_events.parquet
  retrain   champion/challenger: train a challenger on (historical dataset +
            live events) up to 30 days ago, score champion and challenger on
            the most recent 30 days, and promote the challenger only if it is
            better. Every attempt is logged in <state>/retrain_log_v3.json
  all       snapshot + label + retrain when due (default)

Nothing here touches the deployed xgboost_model/ folder or the pipeline.

    python continuous_learning.py all --state xgboost_engine/custom_data/live_learning \
        --dataset xgboost_engine/custom_data/revised_event_dataset \
        --champion xgboost_engine/xgboost_model_v3

Env: MONGODB_URI (same value the data pipeline uses; read from data_pipeline/.env if present).
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
import requests

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import build_revised_dataset as B   # noqa: E402  (feature/label code shared with the dataset)
import config as C                  # noqa: E402
import prices as P                  # noqa: E402
import text as T                    # noqa: E402

KLINES = ["https://data-api.binance.vision/api/v3/klines",   # public mirror, works from Colab/US
          "https://api.binance.com/api/v3/klines"]
LABEL_AFTER_HOURS = 25
CANDLE_HISTORY_DAYS = 60
RETRAIN_MIN_NEW_EVENTS = int(os.getenv("RETRAIN_MIN_NEW_EVENTS", "300"))
RETRAIN_EVERY_DAYS = int(os.getenv("RETRAIN_EVERY_DAYS", "7"))
HOLDOUT_DAYS = 30
PROMOTE_MIN_GAIN_F1 = 0.005


def log(msg: str) -> None:
    print(f"[{pd.Timestamp.now(tz='UTC'):%Y-%m-%d %H:%M:%S}Z] {msg}", flush=True)


# ── 1. snapshot ──────────────────────────────────────────────────────────────
def mongo_uri() -> str | None:
    uri = os.getenv("MONGODB_URI") or os.getenv("MONGO_URI")
    if uri:
        return uri
    env = C.REPO_DIR / "data_pipeline" / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if line.startswith("MONGODB_URI="):
                return line.split("=", 1)[1].strip().strip('"')
    return None


def snapshot(state: Path) -> int:
    from pymongo import MongoClient
    uri = mongo_uri()
    if not uri:
        log("MONGODB_URI not set — snapshot skipped")
        return 0
    coll = MongoClient(uri, serverSelectionTimeoutMS=10000)["fintrack"]["news"]
    since = pd.Timestamp.now(tz="UTC") - pd.Timedelta(hours=48)
    docs = list(coll.find({"published_at": {"$gte": since.to_pydatetime()}},
                          {"title": 1, "link": 1, "source": 1, "published_at": 1, "scraped_at": 1,
                           "probabilities": 1, "score": 1, "sentiment": 1, "relevance": 1, "urgency": 1}))
    if not docs:
        log("snapshot: no recent articles")
        return 0
    rows = []
    for d in docs:
        pr = d.get("probabilities") or {}
        rows.append({
            "mongo_id": str(d["_id"]), "title": d.get("title") or "", "article_url": d.get("link") or "",
            "source_name": d.get("source") or "", "published_at_utc": pd.Timestamp(d.get("published_at"), tz="UTC")
            if pd.Timestamp(d.get("published_at")).tzinfo is None else pd.Timestamp(d.get("published_at")).tz_convert("UTC"),
            "first_seen_at_utc": pd.Timestamp(d.get("scraped_at") or d.get("published_at")).tz_localize("UTC")
            if pd.Timestamp(d.get("scraped_at") or d.get("published_at")).tzinfo is None
            else pd.Timestamp(d.get("scraped_at") or d.get("published_at")).tz_convert("UTC"),
            "finbert_positive": pr.get("positive"), "finbert_negative": pr.get("negative"),
            "finbert_neutral": pr.get("neutral"), "pipeline_relevance": d.get("relevance"),
        })
    new = pd.DataFrame(rows)
    path = state / "live_articles.parquet"
    old = pd.read_parquet(path) if path.exists() else pd.DataFrame(columns=new.columns)
    all_ = pd.concat([old, new], ignore_index=True).drop_duplicates("mongo_id", keep="first")
    state.mkdir(parents=True, exist_ok=True)
    B.write_parquet(all_, path)
    added = len(all_) - len(old)
    log(f"snapshot: {added} new articles (total stored {len(all_):,})")
    return added


# ── 2. candles + labelling ───────────────────────────────────────────────────
def update_candles(state: Path) -> pd.DataFrame:
    path = state / "live_candles_1m.parquet"
    now_min = int(pd.Timestamp.now(tz="UTC").timestamp() // 60)
    if path.exists():
        bars = pd.read_parquet(path)
    else:
        hist = C.CANDLE_DIR / "binance_btcusdt_1m.parquet"
        lo = now_min - CANDLE_HISTORY_DAYS * 1440
        bars = pd.read_parquet(hist) if hist.exists() else pd.DataFrame(
            columns=["minute", "open", "high", "low", "close", "volume"])
        bars = bars[bars["minute"] >= lo]
    start = int(bars["minute"].max()) + 1 if len(bars) else now_min - CANDLE_HISTORY_DAYS * 1440
    rows = []
    while start < now_min - 1:
        data = None
        for url in KLINES:
            try:
                r = requests.get(url, params={"symbol": "BTCUSDT", "interval": "1m", "startTime": start * 60000,
                                              "limit": 1000}, timeout=20)
                if r.status_code == 200:
                    data = r.json()
                    break
            except requests.RequestException:
                continue
        if not data:
            break
        for k in data:
            rows.append((int(k[0]) // 60000, float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5])))
        start = int(data[-1][0]) // 60000 + 1
        time.sleep(0.1)
    if rows:
        new = pd.DataFrame(rows, columns=["minute", "open", "high", "low", "close", "volume"])
        new = new[new["minute"] < now_min]          # drop the still-open bar
        bars = pd.concat([bars, new]).drop_duplicates("minute").sort_values("minute")
    bars = bars[bars["minute"] >= now_min - CANDLE_HISTORY_DAYS * 1440].reset_index(drop=True)
    B.write_parquet(bars, path)
    log(f"candles: {len(bars):,} 1m bars up to {pd.to_datetime(bars.minute.max() * 60, unit='s')}")
    return bars


def label(state: Path) -> int:
    art_path, ev_path = state / "live_articles.parquet", state / "live_events.parquet"
    if not art_path.exists():
        log("label: nothing snapshotted yet")
        return 0
    arts = pd.read_parquet(art_path)
    done = set(pd.read_parquet(ev_path, columns=["mongo_id"])["mongo_id"]) if ev_path.exists() else set()
    cutoff = pd.Timestamp.now(tz="UTC") - pd.Timedelta(hours=LABEL_AFTER_HOURS)
    todo = arts[~arts["mongo_id"].isin(done) & (pd.to_datetime(arts["published_at_utc"], utc=True) <= cutoff)].copy()
    if todo.empty:
        log("label: no matured articles")
        return 0
    bars = P.Bars(update_candles(state), "binance_btcusdt_1m")
    df = todo.reset_index(drop=True)
    df["published_at_utc"] = pd.to_datetime(df["published_at_utc"], utc=True)
    df["title"] = T.clean_title(df["title"])
    df["normalized_title"] = T.normalized_title(df["title"])
    df["publisher_domain"] = df["article_url"].astype("string").str.extract(r"https?://(?:www\.)?([^/:?#]+)",
                                                                             expand=False).fillna("")
    rel, score = T.tag_relevance(df["title"], df["pipeline_relevance"].fillna("").astype(str))
    df["btc_relevance"], df["btc_relevance_score"] = rel, score
    # Batch timestamps: >=3 articles with the identical stamp are scrape times,
    # not publication times -> medium quality (same rule family as the dataset).
    same = df.groupby("published_at_utc")["title"].transform("size")
    df["timestamp_quality"] = np.where(same >= 3, "medium", "high")
    df["first_seen_at_utc"] = pd.to_datetime(df["first_seen_at_utc"], utc=True)
    df["canonical_url"] = T.canonical_url(df["article_url"])
    df["title_signature"] = T.title_signature(df["normalized_title"])
    df["source_id"] = "live_mongodb"
    df = T.deduplicate(df, C.DEDUP_WINDOW_HOURS)
    df = df[~df["is_duplicate"]].reset_index(drop=True)
    df = B.add_text_features(df)
    df = pd.concat([df, P.align_targets(df["published_at_utc"], bars),
                    P.market_features(df["published_at_utc"], bars)], axis=1)
    df = B.add_labels(df)
    for c in ("finbert_positive", "finbert_negative", "finbert_neutral"):
        df[c] = pd.to_numeric(df[c], errors="coerce")
    probs = df[["finbert_positive", "finbert_negative", "finbert_neutral"]]
    df["finbert_confidence"] = probs.max(axis=1)
    df["finbert_bull_bear_spread"] = df["finbert_positive"] - df["finbert_negative"]
    df = df[df["btc_relevance"].ne("Irrelevant Content") & df["title"].str.len().ge(C.MIN_TITLE_CHARS)]
    old = pd.read_parquet(ev_path) if ev_path.exists() else None
    out = pd.concat([old, df], ignore_index=True) if old is not None else df
    B.write_parquet(out, ev_path)
    log(f"label: {len(df)} new labelled events (total live {len(out):,}); "
        f"3h directions: {df['direction_3h'].value_counts().to_dict()}")
    return len(df)


# ── 3. champion / challenger retraining ──────────────────────────────────────
def _macro_f1(model_dir: Path, hold: pd.DataFrame) -> dict | None:
    import joblib
    import xgboost as xgb
    from sklearn.metrics import balanced_accuracy_score, f1_score
    import train_xgboost_v3 as TR
    fp_path, m_path = model_dir / "feature_pipeline_v3.joblib", model_dir / "xgb_v3_direction_3h.json"
    if not (fp_path.exists() and m_path.exists()):
        return None
    fp = joblib.load(fp_path)
    m = xgb.XGBClassifier()
    m.load_model(m_path)
    y = hold["direction_3h"].map(TR.DIR_MAP).to_numpy()
    pred = m.predict_proba(fp.transform(hold)).argmax(axis=1)
    return {"macro_f1": round(float(f1_score(y, pred, average="macro")), 4),
            "balanced_accuracy": round(float(balanced_accuracy_score(y, pred)), 4),
            "accuracy": round(float((pred == y).mean()), 4), "n": int(len(y))}


def retrain(state: Path, dataset: Path, champion: Path, force: bool = False) -> dict:
    import train_xgboost_v3 as TR
    log_path = state / "retrain_log_v3.json"
    hist = json.loads(log_path.read_text()) if log_path.exists() else {"attempts": []}
    live = pd.read_parquet(state / "live_events.parquet") if (state / "live_events.parquet").exists() else pd.DataFrame()
    last = hist["attempts"][-1] if hist["attempts"] else None
    new_rows = len(live) - (last["live_rows"] if last else 0)
    days = (pd.Timestamp.now(tz="UTC") - pd.Timestamp(last["at"])).days if last else 999
    if not force and new_rows < RETRAIN_MIN_NEW_EVENTS and days < RETRAIN_EVERY_DAYS:
        log(f"retrain: not due ({new_rows} new live events, {days} days since last attempt)")
        return {}

    spec = json.loads((dataset / "feature_columns.json").read_text())
    base = pd.concat([pd.read_parquet(dataset / f"{s}.parquet") for s in ("train", "validation", "test")])
    cols = [c for c in base.columns if c in live.columns] if len(live) else base.columns
    data = pd.concat([base, live[cols]] if len(live) else [base], ignore_index=True)
    data["published_at_utc"] = pd.to_datetime(data["published_at_utc"], utc=True)
    data = data[data["direction_3h"].notna()].sort_values("published_at_utc")
    end = data["published_at_utc"].max()
    emb = pd.Timedelta(hours=C.EMBARGO_HOURS)
    h0 = end - pd.Timedelta(days=HOLDOUT_DAYS)
    v0 = h0 - pd.Timedelta(days=HOLDOUT_DAYS) - emb
    t = data["published_at_utc"]
    tr, va, hold = data[t < v0 - emb], data[(t >= v0) & (t < h0 - emb)], data[t >= h0]
    log(f"retrain: train {len(tr):,} | val {len(va):,} | recent holdout {len(hold):,} ({h0:%Y-%m-%d} → {end:%Y-%m-%d})")

    challenger = state / "challenger"
    if challenger.exists():
        shutil.rmtree(challenger)
    TR.train_on_frames(tr, va, hold, spec, challenger)
    ch = _macro_f1(challenger, hold)
    cp = _macro_f1(champion, hold)
    promote = cp is None or (ch["macro_f1"] >= cp["macro_f1"] + PROMOTE_MIN_GAIN_F1
                             and ch["balanced_accuracy"] >= cp["balanced_accuracy"] - 0.01)
    log(f"retrain: challenger {ch} vs champion {cp} → {'PROMOTE' if promote else 'keep champion'}")
    if promote:
        if champion.exists():
            arch = state / "history" / f"champion_{pd.Timestamp.now(tz='UTC'):%Y%m%dT%H%M%S}"
            shutil.copytree(champion, arch)
            shutil.rmtree(champion)
        shutil.copytree(challenger, champion)
    hist["attempts"].append({"at": pd.Timestamp.now(tz="UTC").isoformat(), "live_rows": int(len(live)),
                             "holdout": [str(h0), str(end)], "challenger": ch, "champion": cp, "promoted": promote})
    log_path.write_text(json.dumps(hist, indent=2))
    return hist["attempts"][-1]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("command", choices=["snapshot", "label", "retrain", "all"], nargs="?", default="all")
    ap.add_argument("--state", default=str(C.CUSTOM_DATA / "live_learning"))
    ap.add_argument("--dataset", default=str(C.OUT_DIR))
    ap.add_argument("--champion", default=str(C.XGB_DIR / "xgboost_model_v3"))
    ap.add_argument("--force", action="store_true", help="retrain even if not due")
    a = ap.parse_args()
    state, dataset, champion = Path(a.state), Path(a.dataset), Path(a.champion)
    assert champion.name != "xgboost_model", "refusing to manage the deployed v2 model folder"
    state.mkdir(parents=True, exist_ok=True)
    if a.command in ("snapshot", "all"):
        snapshot(state)
    if a.command in ("label", "all"):
        label(state)
    if a.command in ("retrain", "all"):
        retrain(state, dataset, champion, force=a.force)


if __name__ == "__main__":
    main()
