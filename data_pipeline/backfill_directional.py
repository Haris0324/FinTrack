"""One-off / repeatable: add the directional-rule result to track-record rows verified before the rule existed.

Uses only the real 1-minute prices of each prediction's own 3-hour window. It ADDS directionalOutcome /
directionalThresholdPct / directionalMinutes and never changes the prediction, the strict 3-hour result or any price.
Usage:  python data_pipeline/backfill_directional.py
"""
import os
from datetime import timezone

from dotenv import load_dotenv
from pymongo import MongoClient

load_dotenv(os.path.join(os.path.dirname(__file__), "..", "web", ".env.local"))
import btc_prices  # noqa: E402
import scoring  # noqa: E402


def band_for(engine):
    return 1.0 if engine == "xgboost_v3_revised_dataset" else 0.5


def main():
    db = MongoClient(os.environ["MONGODB_URI"])["fintrack"]
    col = db["prediction_outcomes"]
    thr = scoring.threshold_pct()
    done = skipped = 0
    for o in col.find({"publishedAt": {"$ne": None}, "$or": [{"directionalOutcome": {"$exists": False}},
                                                     {"directionalThresholdPct": {"$ne": thr}},
                                                     {"bestMovePct": {"$exists": False}},
                                                     {"directionalRule": {"$ne": scoring.RULE_VERSION}}]}):
        pub = o["publishedAt"]
        if pub.tzinfo is None:
            pub = pub.replace(tzinfo=timezone.utc)
        start = int(pub.timestamp() // 60)
        bars = btc_prices.bars_range(start, start + scoring.WINDOW_MINUTES)
        b0 = next((b for b in bars if start <= b[0] < start + 5), None)
        if not b0:
            skipped += 1
            continue
        out, mins = scoring.directional_outcome(o.get("predicted"), b0[1], bars, start, thr, band_for(o.get("engine")),
                                                window_complete=len(bars) >= scoring.WINDOW_MINUTES - 5)
        best = scoring.best_move(o.get("predicted"), b0[1], bars, start)
        if not out:
            skipped += 1
            continue
        col.update_one({"_id": o["_id"]}, {"$set": {"directionalOutcome": out, "directionalThresholdPct": thr,
                                                     "directionalMinutes": mins,
                                                     "bestMovePct": best[0], "bestMoveMinutes": best[1],
                                                     "directionalRule": scoring.RULE_VERSION,
                                                     "oppositeReached": scoring.opposite_reached(o.get("predicted"), b0[1], bars, start, thr),
                                                     "directionalPriceSource": btc_prices.last_source["name"]}})
        done += 1
    print(f"directional backfill: {done} rows rated, {skipped} skipped (no price data)")


if __name__ == "__main__":
    main()
