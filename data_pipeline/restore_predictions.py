"""Put predictions that the pipeline really made back into the news feed after the 48-hour clean-up removed them.

Every value comes from FinTrack's own stored records of that prediction (the alert it sent and its row in the
model track record); prices come from real 1-minute exchange data. Nothing is typed in by hand. Restored
articles keep their original id, are tagged `restored_from` / `restored_at`, and stay visible until
`restored_until`, after which the normal clean-up removes them again.
Usage:  python data_pipeline/restore_predictions.py <articleId> [<articleId> ...] [--days 2]
"""
import os
import sys
from datetime import datetime, timedelta, timezone

from bson import ObjectId
from dotenv import load_dotenv
from pymongo import MongoClient

load_dotenv(os.path.join(os.path.dirname(__file__), "..", "web", ".env.local"))
import btc_prices  # noqa: E402


def restore(db, article_id: str, days: float):
    if db.news.find_one({"_id": ObjectId(article_id)}):
        return "already in the feed"
    alert = db.alertnotifications.find_one({"articleId": article_id}, sort=[("createdAt", 1)])
    outcome = db.prediction_outcomes.find_one({"articleId": article_id})
    if not alert or not outcome:
        return "no stored record of this prediction, not restored"
    pub = outcome["publishedAt"].replace(tzinfo=timezone.utc)
    g0 = btc_prices.open_at(pub)
    g3 = btc_prices.open_at(pub + timedelta(hours=3))
    now = datetime.now(timezone.utc)
    doc = {
        "_id": ObjectId(article_id),
        "title": alert["title"],
        "link": alert.get("link", ""),
        "source": alert.get("source", ""),
        "summary": "",
        "published_at": pub,
        "scraped_at": alert.get("createdAt", pub),
        "createdAt": alert.get("createdAt", pub),
        "sentiment": str(alert.get("sentiment", "")).lower(),
        "impact": alert.get("impactLevel") or outcome.get("impact"),
        "predicted_direction": outcome["predicted"],
        "estimated_price_change_pct": alert.get("estimatedPriceChangePct"),
        "score": (alert.get("confidence") or 0) / 100,
        "prediction_engine": outcome.get("engine"),
        "historical_pattern_similarity": alert.get("historicalSimilarity"),
        "price_at_news": alert.get("priceAtAlert"),
        "price_at_news_verified": g0[0] if g0 else None,
        "btc_price_3h_after": g3[0] if g3 else None,
        "actual_direction_3h": outcome["actual"],
        "actual_return_3h_pct": outcome["return3hPct"],
        "prediction_correct_3h": outcome.get("correct"),
        "verification_band_pct": 1.0 if outcome.get("engine") == "xgboost_v3_revised_dataset" else 0.5,
        "verification_price_source": g0[1] if g0 else None,
        "directional_outcome": outcome.get("directionalOutcome"),
        "directional_minutes": outcome.get("directionalMinutes"),
        "directional_threshold_pct": outcome.get("directionalThresholdPct"),
        "btc_3h_labelled": True,
        "prediction_verified": True,
        "verification_status": "VERIFIED",
        "verified_at": outcome.get("verifiedAt"),
        "restored_from": "alertnotifications+prediction_outcomes",
        "restored_at": now,
        "restored_until": now + timedelta(days=days),
    }
    db.news.insert_one(doc)
    return f"restored until {doc['restored_until']:%Y-%m-%d %H:%M} UTC"


if __name__ == "__main__":
    args = sys.argv[1:]
    days = 2.0
    if "--days" in args:
        i = args.index("--days")
        days = float(args[i + 1])
        args = args[:i] + args[i + 2:]
    db = MongoClient(os.environ["MONGODB_URI"])["fintrack"]
    for a in args:
        print(a, restore(db, a, days))
