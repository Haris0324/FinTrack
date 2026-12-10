import os
import time
import requests
import smtplib
import ssl
import hashlib
from email.message import EmailMessage
from datetime import datetime, timezone, timedelta
from pymongo import MongoClient, ASCENDING
from dotenv import load_dotenv

BASE_DIR = os.path.dirname(__file__)

web_env_path = os.path.abspath(os.path.join(BASE_DIR, "..", "web", ".env.local"))
if os.path.exists(web_env_path):
    load_dotenv(web_env_path)
load_dotenv()

MONGO_URI = os.getenv("MONGODB_URI", "mongodb://localhost:27017/fintrack")
DB_NAME = "fintrack"
COLLECTION_NAME = "news"
# Optional external FinBERT service; when unset, FinBERT runs in-process (ONNX / PyTorch)
FINBERT_API_URL = os.getenv("FINBERT_API_URL", "")
FINBERT_BATCH_API_URL = os.getenv("FINBERT_BATCH_API_URL", "")
EXPIRY_SECONDS = 48 * 3600  # 48-Hour (2 Days) Expiry constant
DEFAULT_BATCH_SIZE = 32

from scraper import run_scraper

tokenizer = None
model = None
device = None

ID2LABEL = {0: "positive", 1: "negative", 2: "neutral"}
LABEL2ID = {"positive": 0, "negative": 1, "neutral": 2}

import btc_prices
import scoring

# A prediction is checked with the same neutral band its model was trained on:
# XGBoost v3 labels moves within +-1 % in 3 h as NEUTRAL (revised_dataset/config.py); older engines used +-0.5 %.
V3_ENGINE = "xgboost_v3_revised_dataset"


def neutral_band_pct(engine) -> float:
    return 1.0 if engine == V3_ENGINE else 0.5


def fetch_live_btc_price():
    """Real-time BTC price from the first exchange that answers; None if none do (never a made-up value)."""
    return btc_prices.spot_price()


def fetch_btc_price_at(dt: datetime):
    """BTC price (1-minute open) at the article's release time; live price for brand-new articles."""
    if not dt:
        return fetch_live_btc_price()
    if not dt.tzinfo:
        dt = dt.replace(tzinfo=timezone.utc)
    if (datetime.now(timezone.utc) - dt).total_seconds() < 120:
        return fetch_live_btc_price()
    got = btc_prices.open_at(dt)
    return got[0] if got else fetch_live_btc_price()


def verify_pending_predictions(collection, limit: int = 200):
    """Attach the real 3-hour outcome to every prediction whose 3-hour window has closed.

    Price at publication and exactly 3 h later come from 1-minute candles of the same exchange
    (Binance, else Coinbase / Kraken), so this also works on US servers where Binance is blocked.
    Each article keeps the prediction it was given when it was published; nothing is re-predicted.
    """
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(hours=3, minutes=2)
    pending = collection.find({
        "published_at": {"$lte": cutoff},
        "btc_3h_labelled": {"$ne": True},
        "predicted_direction": {"$exists": True},
    }, {
        "published_at": 1, "predicted_direction": 1, "price_at_news": 1, "prediction_engine": 1,
        # extra fields are only copied into prediction_outcomes (track record)
        "title": 1, "source": 1, "impact": 1, "sentiment": 1, "score": 1,
        "direction_probabilities": 1, "estimated_price_change_pct": 1,
        "link": 1, "relevance": 1, "relevance_category": 1, "matched_past_event": 1,
    }).sort("published_at", ASCENDING).limit(limit)

    verified = failed = 0
    for doc in pending:
        pub_dt = doc.get("published_at")
        if isinstance(pub_dt, str):
            try:
                pub_dt = datetime.fromisoformat(pub_dt.replace("Z", "+00:00"))
            except ValueError:
                continue
        if not isinstance(pub_dt, datetime):
            continue
        if not pub_dt.tzinfo:
            pub_dt = pub_dt.replace(tzinfo=timezone.utc)
        start_min = int(pub_dt.timestamp() // 60)
        bars = btc_prices.bars_from(start_min, 1000) if (now - pub_dt) < timedelta(hours=16) else []
        source = btc_prices.last_source["name"]
        by_min = {b[0]: b for b in bars}
        b0 = next((by_min[m] for m in range(start_min, start_min + 5) if m in by_min), None)
        b3 = next((by_min[m] for m in range(start_min + 180, start_min + 185) if m in by_min), None)
        if b0 and b3:
            p0, p3 = b0[1], b3[1]
        else:  # old article or a gap in the page: ask for the two minutes directly
            g0 = btc_prices.open_at(pub_dt)
            g3 = btc_prices.open_at(pub_dt + timedelta(hours=3))
            if not g0 or not g3 or g0[1] != g3[1]:
                failed += 1
                continue
            (p0, source), (p3, _) = g0, g3
        ret = round((p3 - p0) / p0 * 100, 4)
        band = neutral_band_pct(doc.get("prediction_engine"))
        thr = scoring.threshold_pct()
        wb = []
        d_out, d_min = scoring.directional_outcome(doc.get("predicted_direction"), p0, bars, start_min, thr, band,
                                                   window_complete=bool(bars))
        if d_out is None and not bars:  # old article: page the window from the source
            wb = btc_prices.bars_range(start_min, start_min + scoring.WINDOW_MINUTES)
            d_out, d_min = scoring.directional_outcome(doc.get("predicted_direction"), p0, wb, start_min, thr, band,
                                                       window_complete=len(wb) > 0)
        best_pct, best_min = scoring.best_move(doc.get("predicted_direction"), p0, bars or wb, start_min)
        actual = "BULLISH" if ret > band else ("BEARISH" if ret < -band else "NEUTRAL")
        predicted = doc.get("predicted_direction")
        collection.update_one({"_id": doc["_id"]}, {"$set": {
            "price_at_news_verified": round(p0, 2),
            "btc_price_3h_after": round(p3, 2),
            "actual_return_3h_pct": ret,
            "target_direction": {"BEARISH": 0, "NEUTRAL": 1, "BULLISH": 2}[actual],
            "target_high_impact": int(abs(ret) >= 2.0),
            "actual_direction_3h": actual,
            "prediction_correct_3h": predicted == actual if predicted else None,
            "verification_band_pct": band,
            "verification_price_source": source,
            "directional_outcome": d_out,
            "directional_minutes": d_min,
            "directional_threshold_pct": thr,
            "directional_best_move_pct": best_pct,
            "directional_best_move_minutes": best_min,
            "directional_final": True,
            "directional_rule": scoring.RULE_VERSION,
            "directional_opposite_reached": scoring.opposite_reached(doc.get("predicted_direction"), p0, bars or wb, start_min, thr),
            "btc_3h_labelled": True,
            "prediction_verified": True,
            "verification_status": "VERIFIED",
            "verified_at": datetime.now(timezone.utc),
        }})
        try:
            import notifier
            notifier.record_prediction_outcome(collection.database, doc, actual, ret,
                                               directional=(d_out, thr, d_min, best_pct, best_min))
        except Exception:
            pass
        verified += 1
    if verified or failed:
        print(f"3-hour verification: {verified} verified, {failed} waiting for price data")
    return verified

def load_local_finbert():
    global tokenizer, model, device
    if model is None:
        try:
            import torch
            from transformers import AutoTokenizer, AutoModelForSequenceClassification

            MODEL_PATH = os.path.abspath(os.path.join(BASE_DIR, "..", "nlp_engine", "finbert_finetuned", "best_model"))
            if not os.path.exists(MODEL_PATH):
                MODEL_PATH = "ProsusAI/finbert"

            device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
            tokenizer = AutoTokenizer.from_pretrained(MODEL_PATH)
            model = AutoModelForSequenceClassification.from_pretrained(MODEL_PATH).to(device)
            model.eval()
            print("Local FinBERT model loaded successfully!")
        except Exception as e:
            print(f"Failed to load local FinBERT model: {e}")

def run_local_batch_inference(texts: list[str]) -> list[dict]:
    import sys
    sys.path.append(os.path.abspath(os.path.join(BASE_DIR, "..", "nlp_engine")))
    from nlp_processor import build_structured_analysis, clean_text

    cleaned_texts = [clean_text(t) for t in texts]

    # 1) fine-tuned FinBERT as int8 ONNX (works on Render / GitHub Actions without PyTorch)
    try:
        import finbert_onnx
        onnx_probs = finbert_onnx.predict_probabilities(cleaned_texts)
    except Exception as onnx_err:
        print(f"FinBERT ONNX failed: {onnx_err}")
        onnx_probs = None
    if onnx_probs:
        results = []
        for original_text, probs_dict in zip(texts, onnx_probs):
            label = max(probs_dict, key=probs_dict.get)
            results.append(build_structured_analysis(original_text, label, probs_dict[label], probs_dict))
        return results

    # 2) full PyTorch FinBERT (local PC)
    load_local_finbert()

    if model is not None and tokenizer is not None:
        import torch
        import torch.nn.functional as F
        
        inputs = tokenizer(
            cleaned_texts,
            return_tensors='pt',
            truncation=True,
            padding=True,
            max_length=128
        )
        inputs = {k: v.to(device) for k, v in inputs.items()}

        with torch.no_grad():
            outputs = model(**inputs)

        probs_batch = F.softmax(outputs.logits, dim=1)

        results = []
        for i, original_text in enumerate(texts):
            probs = probs_batch[i]
            pred_idx = probs.argmax().item()
            pred_label = ID2LABEL[pred_idx]
            pred_score = probs[pred_idx].item()

            probs_dict = {
                'positive': probs[0].item(),
                'negative': probs[1].item(),
                'neutral': probs[2].item(),
            }

            analysis = build_structured_analysis(
                text=original_text,
                sentiment_label=pred_label,
                sentiment_score=pred_score,
                probabilities=probs_dict
            )
            results.append(analysis)

        return results

    # High-precision lexicon fallback if PyTorch model missing
    results = []
    for text in texts:
        analysis = build_structured_analysis(text)
        results.append(analysis)
    return results

def analyze_articles_batch(texts: list[str]) -> list[dict]:
    """Passes articles in batch to FinBERT FastAPI service or local PyTorch model."""
    if not texts:
        return []

    if not FINBERT_BATCH_API_URL:
        return run_local_batch_inference(texts)
    try:
        response = requests.post(
            FINBERT_BATCH_API_URL,
            json={"texts": texts},
            headers={"Content-Type": "application/json",
                     **({"X-API-Key": os.getenv("FINBERT_API_KEY")} if os.getenv("FINBERT_API_KEY") else {})},
            timeout=int(os.getenv("FINBERT_API_TIMEOUT", "10"))
        )
        if response.status_code == 200:
            return response.json()
    except Exception:
        pass

    return run_local_batch_inference(texts)

def connect_to_db():
    try:
        client = MongoClient(MONGO_URI)
        db = client[DB_NAME]
        collection = db[COLLECTION_NAME]
        
        try:
            # Regular ascending indexes for fast query/sorting (without unconditional TTL auto-deletion)
            collection.create_index([("scraped_at", ASCENDING)])
            collection.create_index([("published_at", ASCENDING)])
            collection.create_index([("createdAt", ASCENDING)])
        except Exception:
            pass

        print(f"Connected to MongoDB: {DB_NAME}.{COLLECTION_NAME}")
        return collection
    except Exception as e:
        print(f"Failed to connect to MongoDB: {e}")
        return None

def send_high_impact_digest(recipient, articles):
    email_user = os.getenv("EMAIL_USER")
    email_password = os.getenv("EMAIL_PASS")
    if not email_user or not email_password:
        raise RuntimeError("SMTP credentials are not configured on the data pipeline")

    message = EmailMessage()
    message["Subject"] = f"FinTrack: {len(articles)} high-impact article(s)"
    message["From"] = email_user
    message["To"] = recipient
    message.set_content("High-impact news processed in the latest FinTrack pipeline cycle:\n\n" + "\n\n".join(
        f"{article.get('title', 'Untitled')}\n{article.get('url', '')}\nPredicted move: {article.get('estimated_price_change_pct', 'Unavailable')}"
        for article in articles[:10]
    ))
    context = ssl.create_default_context()
    with smtplib.SMTP(os.getenv("EMAIL_HOST", "smtp.gmail.com"), int(os.getenv("EMAIL_PORT", "587")), timeout=15) as smtp:
        smtp.starttls(context=context)
        smtp.login(email_user, email_password)
        smtp.send_message(message)

def prune_expired_news(collection):
    """
    Purges news articles older than 24 hours (1 day),
    EXCEPT if an article was published/released less than 3 hours ago
    (i.e. its 3-hour price verification window is still Pending).
    Articles that transition into a new day remain active for 3 hours
    until prediction verification is evaluated, then are removed.
    """
    try:
        now_utc = datetime.now(timezone.utc)
        twenty_four_hours_ago = now_utc - timedelta(hours=24)
        three_hours_ago = now_utc - timedelta(hours=3)

        # Candidates older than 24h AND older than 3h since release
        delete_query = {
            "$and": [
                {
                    "$or": [
                        {"published_at": {"$lt": twenty_four_hours_ago}},
                        {"scraped_at": {"$lt": twenty_four_hours_ago}},
                        {"createdAt": {"$lt": twenty_four_hours_ago}}
                    ]
                },
                # Protect articles published in the last 3 hours whose 3h verification is pending
                {"published_at": {"$lt": three_hours_ago}},
                {"scraped_at": {"$lt": three_hours_ago}},
                {"createdAt": {"$lt": three_hours_ago}},
                # articles put back by restore_predictions.py stay until their restored_until time
                {"$or": [{"restored_until": {"$exists": False}}, {"restored_until": {"$lt": now_utc}}]}
            ]
        }
        result = collection.delete_many(delete_query)
        if result.deleted_count > 0:
            print(f"[AUTO-PRUNE] Cleaned up {result.deleted_count} news articles older than 24 hours with completed 3h verification.")
    except Exception as e:
        print(f"Auto-prune notice: {e}")

FALLBACK_ENGINES = ("finbert_driven_heuristic_engine", "sentiment_rule_fallback", "xgboost_news_v2")


def repair_fallback_predictions(collection, hours: int = 24) -> int:
    """Articles stored by a host that could not load XGBoost v3 got a fallback engine's prediction.
    Re-run v3 on them. v3 only uses the headline, FinBERT scores and market data from BEFORE the article's
    publication time, so the result is the same as an on-time prediction. The old engine is kept in
    prediction_engine_previous, verification is reset and redone from real prices."""
    try:
        from predict_v3 import predict_articles_v3
    except Exception:
        return 0
    since = datetime.now(timezone.utc) - timedelta(hours=hours)
    docs = list(collection.find({"prediction_engine": {"$in": list(FALLBACK_ENGINES)}, "scraped_at": {"$gte": since},
                                 "restored_from": {"$exists": False}}))
    if not docs:
        return 0
    results = predict_articles_v3([{**d, "relevance": d.get("relevance") or d.get("relevance_category", "")} for d in docs])
    fixed = 0
    for d, r in zip(docs, results):
        if not r:
            continue
        collection.update_one({"_id": d["_id"]}, {
            "$set": {
                "predicted_direction": r["predicted_direction"],
                "estimated_price_change_pct": r["estimated_price_change_pct"],
                "historical_pattern_similarity": r["historical_pattern_similarity"],
                "direction_probabilities": r["direction_probabilities"],
                "impact": r["impact_level"],
                "prediction_engine": r["source"],
                "prediction_engine_previous": d.get("prediction_engine"),
                "prediction_repaired_at": datetime.now(timezone.utc),
            },
            "$unset": {k: "" for k in (
                "btc_3h_labelled", "prediction_verified", "verification_status", "prediction_correct_3h", "actual_direction_3h",
                "directional_outcome", "directional_minutes", "directional_final", "directional_rule", "directional_threshold_pct",
                "directional_best_move_pct", "directional_best_move_minutes", "directional_opposite_reached")},
        })
        collection.database["prediction_outcomes"].delete_one({"articleId": str(d["_id"])})
        fixed += 1
    if fixed:
        print(f"[REPAIR] Re-predicted {fixed} article(s) stored with a fallback engine using XGBoost v3.")
    return fixed


def process_and_store():
    collection = connect_to_db()
    if collection is None:
        return

    runtime = collection.database["pipelinestats"]
    try:
        import sys
        xgb_dir = os.path.abspath(os.path.join(BASE_DIR, "..", "xgboost_engine"))
        if xgb_dir not in sys.path:
            sys.path.append(xgb_dir)
        from predict_v3 import _load as v3_load
        if v3_load():
            repair_fallback_predictions(collection)
    except Exception as repair_err:
        print(f"Fallback repair notice: {type(repair_err).__name__}")
    verify_pending_predictions(collection)
    started_clock = time.monotonic()
    runtime.update_one(
        {"_id": "admin_runtime"},
        {"$set": {"status": "running", "startedAt": datetime.now(timezone.utc)}},
        upsert=True,
    )
    notification_error_type = None
    try:
        inserted = _process_and_store(collection)
        if isinstance(inserted, dict):
            notification_error_type = inserted.get("notificationErrorType")
            inserted = inserted.get("inserted", 0)
    except Exception as error:
        runtime.update_one(
            {"_id": "admin_runtime"},
            {"$set": {
                "status": "error",
                "completedAt": datetime.now(timezone.utc),
                "durationMs": int((time.monotonic() - started_clock) * 1000),
                "lastErrorType": type(error).__name__,
            }, "$inc": {"errorCount": 1}},
        )
        print(f"Pipeline cycle failed: {type(error).__name__}")
        raise
    runtime.update_one(
        {"_id": "admin_runtime"},
        {"$set": {
            "status": "healthy",
            "completedAt": datetime.now(timezone.utc),
            "durationMs": int((time.monotonic() - started_clock) * 1000),
            "articlesInserted": inserted,
            "lastErrorType": None,
            "notificationErrorType": notification_error_type,
        }},
        upsert=True,
    )


def format_whatsapp_signal(article: dict) -> str:
    direction = str(article.get("predicted_direction", "NEUTRAL")).upper()
    arrow = "📈" if direction == "BULLISH" else ("📉" if direction == "BEARISH" else "⚖️")
    est_pct = article.get("estimated_price_change_pct", "0.00%")
    score_val = float(article.get("score", 0.85))
    conf_pct = round(score_val * 100) if score_val <= 1.0 else round(score_val)
    lines = [
        f"*FinTrack BTC Intelligence* | 🚨 {article.get('impact', 'HIGH IMPACT')} SIGNAL",
        "",
        f"*News:* {article.get('title', 'Untitled')}",
        f"*Source:* {article.get('source', 'FinTrack Wire')}",
        f"*FinBERT Sentiment:* {str(article.get('sentiment', 'NEUTRAL')).upper()}",
        f"*XGBoost 3h Prediction:* {arrow} {direction} ({est_pct})",
        f"*Confidence:* {conf_pct}%",
    ]
    if article.get("price_at_news"):
        lines.append(f"*BTC Price at News:* ${float(article['price_at_news']):,.2f}")
    if article.get("link"):
        lines.append(f"\nRead more: {article['link']}")
    return "\n".join(lines)


def dispatch_module6_notifications(db, processed_articles: list[dict], admin_config: dict):
    """Module 6 multi-channel dispatcher — implementation lives in notifier.py
    (per-user topics, quiet hours, batching, Web Push, e-mail, WhatsApp Channel)."""
    if not processed_articles:
        return
    import notifier
    stats = notifier.dispatch_new_article_alerts(db, processed_articles, admin_config or {})
    print(f"Module 6 dispatch: {stats}")


def _process_and_store(collection):
    # Auto-prune articles older than 48 hours (2 days)
    prune_expired_news(collection)

    # Scrape fresh 48-hour articles
    articles = run_scraper()
    now_utc = datetime.now(timezone.utc)
    unprocessed_articles = []
    seen_hashes = set()
    for article in articles:
        fingerprint = article.get("content_hash")
        if not fingerprint:
            normalized = " ".join(str(article.get("title", "")).lower().split())
            bucket = int((article.get("published_at") or now_utc).timestamp() // (2 * 3600))
            fingerprint = hashlib.sha256(f"{normalized}|{bucket}".encode()).hexdigest()
            article["content_hash"] = fingerprint
        if fingerprint in seen_hashes:
            continue
        seen_hashes.add(fingerprint)
        existing = collection.find_one({"content_hash": fingerprint}, {"_id": 1})
        if not existing and not collection.find_one({"link": article["link"]}, {"_id": 1}):
            unprocessed_articles.append(article)

    if not unprocessed_articles:
        print("Pipeline Cycle Complete. No new articles to process.")
        return 0

    new_inserts = 0
    total_entities_extracted = 0
    admin_config = {}
    try:
        admin_config = collection.database["adminconfig"].find_one({"_id": "configuration"}) or {}
        impact_threshold_pct = float(admin_config.get("highImpactThresholdPct", 2.0))
        if impact_threshold_pct < 0.25 or impact_threshold_pct > 15:
            impact_threshold_pct = 2.0
        medium_threshold_pct = float(admin_config.get("mediumImpactThresholdPct", 0.5))
        if medium_threshold_pct < 0.1 or medium_threshold_pct >= impact_threshold_pct:
            medium_threshold_pct = 0.5
    except Exception as config_error:
        print(f"Admin model settings unavailable; using 2% impact threshold: {config_error}")
        impact_threshold_pct = 2.0
        medium_threshold_pct = 0.5

    print(f"FE-2 Batch Inference: Processing {len(unprocessed_articles)} articles in batches of {DEFAULT_BATCH_SIZE}...")

    # Import XGBoost Live Predictor
    try:
        import sys
        sys.path.append(os.path.abspath(os.path.join(BASE_DIR, "..", "xgboost_engine")))
        from predict_impact import predict_market_impact
    except Exception:
        predict_market_impact = None
    # XGBoost v3 (trained on the revised event dataset); used first when xgboost_model_v3/ is deployed
    try:
        from predict_v3 import v3_available, predict_articles_v3, _load as v3_load
        use_v3 = v3_available() and v3_load()
    except Exception as v3_err:
        print(f"XGBoost v3 unavailable: {v3_err}")
        use_v3 = False
    if not use_v3 and os.getenv("FINTRACK_REQUIRE_V3", "true").lower() != "false":
        # Never publish heuristic predictions as if they came from the model: wait for a host that can load v3
        # (Python 3.12 with pandas / scikit-learn 1.6.1 / xgboost, see requirements.txt).
        print("XGBoost v3 model could not be loaded on this host; skipping inserts this cycle (set FINTRACK_REQUIRE_V3=false to allow fallback engines).")
        return {"inserted": 0, "notificationErrorType": "V3ModelUnavailable"}

    high_impact_articles = []
    inserted_articles_for_alerts = []
    for i in range(0, len(unprocessed_articles), DEFAULT_BATCH_SIZE):
        batch_articles = unprocessed_articles[i:i + DEFAULT_BATCH_SIZE]
        # FinBERT reads the headline: the fine-tuned model and the v3 training data both used headlines
        batch_texts = [a.get("title") or a.get("content_cleaned") or "" for a in batch_articles]

        batch_results = analyze_articles_batch(batch_texts)
        v3_results = [None] * len(batch_articles)
        if use_v3:
            try:
                v3_input = [{**a, "probabilities": r.get("probabilities", {}),
                             "sentiment_engine": r.get("sentiment_engine", "finbert"),
                             "relevance": a.get("relevance_category") or r.get("relevance", "")}
                            for a, r in zip(batch_articles, batch_results)]
                v3_results = predict_articles_v3(v3_input)
            except Exception as v3_err:
                print(f"XGBoost v3 batch failed, using previous engine: {v3_err}")

        for article, nlp_result, v3_res in zip(batch_articles, batch_results, v3_results):
            entities = nlp_result.get("entities", [])
            total_entities_extracted += len(entities)

            sentiment = nlp_result.get("sentiment", "NEUTRAL")
            score = nlp_result.get("score", 0.85)
            relevance = article.get("relevance_category") or nlp_result.get("relevance", "Bitcoin-Specific")
            pub_dt = article.get("published_at") or now_utc
            article_release_price = fetch_btc_price_at(pub_dt)

            if v3_res:
                predicted_direction = v3_res["predicted_direction"]
                impact_level = v3_res["impact_level"]
                est_change   = v3_res["estimated_price_change_pct"]
                pattern_sim  = v3_res["historical_pattern_similarity"]
                dir_probs    = v3_res["direction_probabilities"]
                prediction_engine = v3_res["source"]
            elif predict_market_impact:
                xgb_res = predict_market_impact(
                    sentiment     = sentiment,
                    score         = score,
                    relevance     = relevance,
                    probabilities = nlp_result.get("probabilities", {}),
                    urgency       = nlp_result.get("urgency", False),
                    entities      = entities,
                    source        = article.get("source", ""),
                    published_at  = pub_dt,
                    price_at_news = article_release_price,
                    title         = article.get("title", ""),
                )
                predicted_direction = xgb_res.get("predicted_direction", "NEUTRAL")
                impact_level = xgb_res.get("impact_level", nlp_result.get("impact", "LOW IMPACT"))
                est_change   = xgb_res.get("estimated_price_change_pct", "0.00%")
                pattern_sim  = xgb_res.get("historical_pattern_similarity", "")
                dir_probs    = xgb_res.get("direction_probabilities", {})
                prediction_engine = xgb_res.get("source", "unknown")
            else:
                prediction_engine = "sentiment_rule_fallback"
                predicted_direction = "BULLISH" if sentiment == "POSITIVE" else ("BEARISH" if sentiment == "NEGATIVE" else "NEUTRAL")
                impact_level = nlp_result.get("impact", "LOW IMPACT")
                # No trained model available: direction follows FinBERT sentiment only. No price-move
                # magnitude or similarity is invented; the estimate is left at 0.00 % and similarity empty.
                est_change = "0.00%"
                pattern_sim = ""
                dir_probs = {}

            # Older engines: impact comes from the admin-configured predicted-move thresholds.
            # XGBoost v3 has a trained impact classifier (impact_3h, test AUC 0.70), so its label is kept.
            try:
                if prediction_engine == V3_ENGINE:
                    raise ValueError("keep model impact")
                predicted_move_pct = abs(float(str(est_change).replace("%", "").replace("+", "")))
                if predicted_move_pct >= impact_threshold_pct:
                    impact_level = "HIGH IMPACT"
                elif predicted_move_pct >= medium_threshold_pct:
                    impact_level = "MEDIUM IMPACT"
                else:
                    impact_level = "LOW IMPACT"
            except (TypeError, ValueError):
                pass
            if impact_level == "HIGH IMPACT" and admin_config.get("emailAlertsEnabled") is True:
                high_impact_articles.append({
                    "title": article.get("title", "Untitled"),
                    "url": article.get("link", ""),
                    "estimated_price_change_pct": est_change,
                })

            article["scraped_at"] = now_utc
            article["published_at"] = pub_dt
            article["createdAt"] = now_utc
            article["price_at_news"] = article_release_price
            article["sentiment"] = sentiment
            article["score"] = score
            article["probabilities"] = nlp_result.get("probabilities", {})
            article["impact"] = impact_level
            article["urgency"] = nlp_result.get("urgency", False)
            article["relevance"] = relevance
            article["entities"] = entities
            article["analyzed_at"] = nlp_result.get("analyzed_at")
            article["sentiment_engine"] = nlp_result.get("sentiment_engine", "finbert")
            
            article["predicted_direction"] = predicted_direction
            article["estimated_price_change_pct"] = est_change
            article["historical_pattern_similarity"] = pattern_sim
            article["direction_probabilities"] = dir_probs
            article["prediction_engine"] = prediction_engine

            insert_res = collection.insert_one(article)
            article["_id"] = insert_res.inserted_id
            inserted_articles_for_alerts.append(article)
            new_inserts += 1

    if inserted_articles_for_alerts:
        dispatch_module6_notifications(collection.database, inserted_articles_for_alerts, admin_config)

    if new_inserts > 0:
        try:
            db = collection.database
            stats_col = db["pipelinestats"]
            stats_col.update_one(
                {"_id": "cumulative_stats"},
                {
                    "$inc": {
                        "articlesScraped": new_inserts,
                        "textCleaned": new_inserts,
                        "sentimentAnalyzed": new_inserts,
                        "entitiesExtracted": total_entities_extracted
                    },
                    "$set": {
                        "lastUpdated": now_utc
                    }
                },
                upsert=True
            )
        except Exception as stats_err:
            print(f"Stats update notice: {stats_err}")

    notification_error_type = None
    alert_email = admin_config.get("alertEmail")
    if high_impact_articles and isinstance(alert_email, str) and alert_email:
        try:
            send_high_impact_digest(alert_email, high_impact_articles)
        except Exception as notification_error:
            notification_error_type = type(notification_error).__name__
            print(f"High-impact notification failed: {notification_error_type}")

    print(f"Pipeline Cycle Complete. Inserts: {new_inserts} | Total Entities Extracted: {total_entities_extracted}")
    return {"inserted": new_inserts, "notificationErrorType": notification_error_type}

if __name__ == "__main__":
    print("Starting FinTrack Data Pipeline with FinBERT & XGBoost Integration...")
    while True:
        process_and_store()
        print("Waiting 15 minutes before next scrape...")
        time.sleep(900)
