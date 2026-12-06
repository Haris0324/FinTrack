"""
FinTrack XGBoost v3 live inference (models trained by revised_dataset/train_xgboost_v3.py).

Live features are produced by the SAME code that built the training dataset
(revised_dataset/build_revised_dataset.py, text.py, prices.py), so there is no train/serve skew:
  * headline features   -> B.add_text_features + TF-IDF fitted on the training split
  * FinBERT features    -> probabilities from the FinBERT API (NaN when only the keyword fallback ran)
  * pre-event market    -> P.align_targets / P.market_features on Binance 1-minute candles
                           (last 32 days kept in memory; only bars closed BEFORE the article are used)

Usage (pipeline.py calls this automatically when the model folder exists):
    from predict_v3 import v3_available, predict_articles_v3
    if v3_available(): results = predict_articles_v3([{...article...}])

Model folder: env FINTRACK_V3_MODEL_DIR, default xgboost_engine/xgboost_model_v3/ containing
xgb_v3_direction_3h.json, xgb_v3_move_3h.json, xgb_v3_updown_3h.json, xgb_v3_impact_3h.json,
xgb_v3_return_3h.json, feature_pipeline_v3.joblib, model_metadata_v3.json.
"""
from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "revised_dataset"))

MODEL_DIR = Path(os.getenv("FINTRACK_V3_MODEL_DIR", str(HERE / "xgboost_model_v3")))
KLINES = ["https://data-api.binance.vision/api/v3/klines", "https://api.binance.com/api/v3/klines"]
HISTORY_DAYS = 32          # 30-day return / volatility features need 30 days + margin
DIR_LABELS = ["BEARISH", "NEUTRAL", "BULLISH"]
IMP_LABELS = ["LOW IMPACT", "MEDIUM IMPACT", "HIGH IMPACT"]

_lock = threading.Lock()
_state: dict = {"loaded": False, "error": None, "models": {}, "fp": None, "meta": {}, "bars": None, "bars_at": 0.0}


def v3_available() -> bool:
    return (MODEL_DIR / "feature_pipeline_v3.joblib").exists() and (MODEL_DIR / "xgb_v3_direction_3h.json").exists()


def _load() -> bool:
    if _state["loaded"]:
        return _state["error"] is None
    with _lock:
        if _state["loaded"]:
            return _state["error"] is None
        try:
            import joblib
            import xgboost as xgb
            import train_xgboost_v3  # noqa: F401  (needed to unpickle FeaturePipeline)

            _state["fp"] = joblib.load(MODEL_DIR / "feature_pipeline_v3.joblib")
            for name in ("direction_3h", "move_3h", "updown_3h", "impact_3h"):
                p = MODEL_DIR / f"xgb_v3_{name}.json"
                if p.exists():
                    m = xgb.XGBClassifier()
                    m.load_model(p)
                    m.set_params(device="cpu", n_jobs=1)
                    _state["models"][name] = m
            p = MODEL_DIR / "xgb_v3_return_3h.json"
            if p.exists():
                r = xgb.XGBRegressor()
                r.load_model(p)
                r.set_params(device="cpu", n_jobs=1)
                _state["models"]["return_3h"] = r
            meta_p = MODEL_DIR / "model_metadata_v3.json"
            _state["meta"] = json.loads(meta_p.read_text()) if meta_p.exists() else {}
        except Exception as e:  # missing packages / files -> caller falls back to the old engine
            _state["error"] = f"{type(e).__name__}: {e}"
            print(f"[XGBoost v3] not loaded: {_state['error']}")
        _state["loaded"] = True
        return _state["error"] is None


def _candles():
    """Binance BTCUSDT 1m bars for the last HISTORY_DAYS, refreshed incrementally (at most once a minute)."""
    import pandas as pd
    import requests

    now_min = int(time.time() // 60)
    bars = _state["bars"]
    if bars is not None and time.time() - _state["bars_at"] < 60:
        return bars
    start = int(bars["minute"].max()) + 1 if bars is not None and len(bars) else now_min - HISTORY_DAYS * 1440
    rows = []
    while start < now_min:
        data = None
        for url in KLINES:
            try:
                r = requests.get(url, params={"symbol": "BTCUSDT", "interval": "1m", "startTime": start * 60000, "limit": 1000}, timeout=15)
                if r.status_code == 200:
                    data = r.json()
                    break
            except requests.RequestException:
                continue
        if not data:
            break
        rows += [(int(k[0]) // 60000, float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5])) for k in data]
        start = int(data[-1][0]) // 60000 + 1
        if len(data) < 1000:
            break
    if rows:
        new = pd.DataFrame(rows, columns=["minute", "open", "high", "low", "close", "volume"])
        new = new[new["minute"] < now_min]                      # drop the still-open minute
        bars = new if bars is None else pd.concat([bars, new]).drop_duplicates("minute")
        bars = bars[bars["minute"] >= now_min - HISTORY_DAYS * 1440].sort_values("minute").reset_index(drop=True)
    _state["bars"], _state["bars_at"] = bars, time.time()
    return bars


def _features(articles: list[dict]):
    import numpy as np
    import pandas as pd
    import build_revised_dataset as B
    import prices as P
    import text as T

    df = pd.DataFrame({
        "title": [str(a.get("title") or "") for a in articles],
        "article_url": [str(a.get("link") or a.get("url") or "") for a in articles],
        "source_name": [str(a.get("source") or "") for a in articles],
        "published_at_utc": pd.to_datetime([a.get("published_at") for a in articles], utc=True),
        "pipeline_relevance": [str(a.get("relevance") or "") for a in articles],
    })
    df["published_at_utc"] = df["published_at_utc"].fillna(pd.Timestamp.now(tz="UTC"))
    df["title"] = T.clean_title(df["title"])
    df["normalized_title"] = T.normalized_title(df["title"])
    df["publisher_domain"] = df["article_url"].str.extract(r"https?://(?:www\.)?([^/:?#]+)", expand=False).fillna("")
    df["btc_relevance"], df["btc_relevance_score"] = T.tag_relevance(df["title"], df["pipeline_relevance"])
    df = B.add_text_features(df)

    # FinBERT features only when they came from the real model (training data was FinBERT-scored)
    probs = []
    for a in articles:
        p = a.get("probabilities") or {}
        real = a.get("sentiment_engine", "finbert") != "lexicon_fallback" and all(k in p for k in ("positive", "negative", "neutral"))
        probs.append([float(p["positive"]), float(p["negative"]), float(p["neutral"])] if real else [np.nan] * 3)
    pr = np.array(probs, dtype=float)
    df["finbert_positive"], df["finbert_negative"], df["finbert_neutral"] = pr[:, 0], pr[:, 1], pr[:, 2]
    df["finbert_confidence"] = np.nanmax(np.where(np.isnan(pr).all(axis=1, keepdims=True), 0, pr), axis=1)
    df.loc[np.isnan(pr).all(axis=1), "finbert_confidence"] = np.nan
    df["finbert_bull_bear_spread"] = (df["finbert_positive"] - df["finbert_negative"]).round(4)

    bars_df = _candles()
    if bars_df is not None and len(bars_df) > 1440:
        bars = P.Bars(bars_df, "binance_btcusdt_1m")
        ts = df["published_at_utc"]
        df = pd.concat([df, P.align_targets(ts, bars), P.market_features(ts, bars)], axis=1)
    return df


def predict_articles_v3(articles: list[dict]) -> list[dict | None]:
    """Returns one result per article (None if v3 is unavailable) in the shape pipeline.py stores."""
    if not articles or not v3_available() or not _load():
        return [None] * len(articles)
    import numpy as np

    df = _features(articles)
    X = _state["fp"].transform(df)
    M = _state["models"]
    pd_dir = M["direction_3h"].predict_proba(X)                       # [bear, neutral, bull]
    p_move = M["move_3h"].predict_proba(X)[:, 1] if "move_3h" in M else None
    p_up = M["updown_3h"].predict_proba(X)[:, 1] if "updown_3h" in M else None
    p_imp = M["impact_3h"].predict_proba(X) if "impact_3h" in M else None
    ret = M["return_3h"].predict(X) if "return_3h" in M else None

    out = []
    for i in range(len(articles)):
        k = int(np.argmax(pd_dir[i]))
        direction = DIR_LABELS[k]
        conf = float(pd_dir[i][k]) * 100
        est = float(ret[i]) if ret is not None else 0.0
        est = 0.0 if abs(est) < 0.005 else est
        # keep the displayed % consistent with the predicted direction
        if direction == "BULLISH":
            est = abs(est)
        elif direction == "BEARISH":
            est = -abs(est)
        impact = IMP_LABELS[int(np.argmax(p_imp[i]))] if p_imp is not None else "LOW IMPACT"
        out.append({
            "predicted_direction": direction,
            "impact_level": impact,
            "estimated_price_change_pct": f"{'+' if est >= 0 else ''}{est:.2f}%",
            "confidence": round(conf, 1),
            "direction_probabilities": {"Bearish": round(float(pd_dir[i][0]) * 100, 1),
                                        "Neutral": round(float(pd_dir[i][1]) * 100, 1),
                                        "Bullish": round(float(pd_dir[i][2]) * 100, 1)},
            "move_probability_pct": round(float(p_move[i]) * 100, 1) if p_move is not None else None,
            "up_probability_if_moves_pct": round(float(p_up[i]) * 100, 1) if p_up is not None else None,
            # v3 has no pattern-matching model; this field is the model's top-class probability
            "historical_pattern_similarity": f"{conf:.1f}%",
            "source": "xgboost_v3_revised_dataset",
        })
    return out


def model_info() -> dict:
    _load()
    m = _state["meta"]
    return {"available": v3_available(), "error": _state["error"], "version": m.get("version"),
            "trained_at_utc": m.get("trained_at_utc"), "test_metrics": {k: v.get("test", v) for k, v in m.get("metrics", {}).items()}}
