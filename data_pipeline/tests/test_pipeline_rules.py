"""Unit tests for the pipeline's scoring and notification rules.  Run:  python -m unittest discover data_pipeline/tests"""
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))

import scoring  # noqa: E402
import notifier  # noqa: E402

P0, START = 100_000.0, 1_000_000


def bar(m, lo, hi, cl):
    return (START + m, P0, P0 * (1 + hi / 100), P0 * (1 + lo / 100), P0 * (1 + cl / 100), 0)


class DirectionalRule(unittest.TestCase):
    def run_rule(self, pred, bars, complete=True):
        return scoring.directional_outcome(pred, P0, bars, START, 0.3, 1.0, complete)

    def test_bullish_hit_first(self):
        self.assertEqual(self.run_rule("BULLISH", [bar(0, -0.1, 0.1, 0), bar(20, -0.2, 0.35, 0.3), bar(40, -2, 0, -1)]), ("HIT", 20))

    def test_move_against_first_does_not_fail(self):
        self.assertEqual(self.run_rule("BULLISH", [bar(5, -0.31, 0.1, -0.2), bar(30, 0, 2, 1.8)]), ("HIT", 30))

    def test_miss_only_after_window(self):
        self.assertEqual(self.run_rule("BULLISH", [bar(5, -0.5, 0.1, -0.4)], complete=False), (None, None))
        self.assertEqual(self.run_rule("BULLISH", [bar(5, -0.5, 0.1, -0.4)]), ("MISS", 180))
        self.assertTrue(scoring.opposite_reached("BULLISH", P0, [bar(5, -0.5, 0.1, -0.4)], START, 0.3))

    def test_tiny_move_counts_with_default_threshold(self):
        r = scoring.directional_outcome("BULLISH", P0, [bar(2, 0, 0.012, 0.01)], START, scoring.DEFAULT_THRESHOLD_PCT, 1.0, False)
        self.assertEqual(r, ("HIT", 2))

    def test_best_move_tracks_whole_window(self):
        bars = [bar(1, 0, 0.05, 0.04), bar(60, -0.5, 0.2, 0), bar(150, 0, 1.25, 1.1), bar(200, 0, 9, 9)]
        self.assertEqual(scoring.best_move("BULLISH", P0, bars, START), (1.25, 150))
        self.assertEqual(scoring.best_move("BEARISH", P0, [bar(90, -2.5, 0, -2)], START), (2.5, 90))

    def test_flat_is_not_a_hit(self):
        self.assertEqual(self.run_rule("BEARISH", [bar(0, -0.1, 0.1, 0)])[0], "FLAT")

    def test_open_window_is_pending(self):
        self.assertEqual(self.run_rule("BEARISH", [bar(0, -0.1, 0.1, 0)], complete=False), (None, None))

    def test_neutral(self):
        self.assertEqual(self.run_rule("NEUTRAL", [bar(0, -0.9, 0.9, 0)])[0], "HIT")
        self.assertEqual(self.run_rule("NEUTRAL", [bar(50, -0.2, 1.2, 1.1)]), ("MISS", 50))


class FakeCollection:
    def __init__(self):
        self.docs = []

    def find_one(self, q, *a, **k):
        return next((d for d in self.docs if all(d.get(key) == v for key, v in q.items())), None)

    def insert_one(self, d):
        self.docs.append(d)


class FakeDB(dict):
    def __missing__(self, key):
        self[key] = FakeCollection()
        return self[key]


class Notifications(unittest.TestCase):
    def test_unverified_addresses_get_no_mail(self):
        self.assertFalse(notifier.email_ok({"email": "kzari88@gmail.com", "isVerified": False}))
        self.assertTrue(notifier.email_ok({"email": "user@example.com", "isVerified": True}))
        self.assertFalse(notifier.email_ok({"isVerified": True}))

    def test_whatsapp_posts_every_prediction_by_default_and_never_twice(self):
        db = FakeDB()
        arts = [{"_id": i, "title": f"t{i}", "predicted_direction": "NEUTRAL", "impact": "LOW IMPACT", "estimated_price_change_pct": "+0.01%"} for i in range(3)]
        with mock.patch.object(notifier, "post_to_whatsapp_channel", return_value=(True, "whapi")) as post:
            self.assertEqual(notifier.broadcast_to_whatsapp_channel(db, arts, {}), 3)
            self.assertEqual(notifier.broadcast_to_whatsapp_channel(db, arts, {}), 0)  # already posted
            self.assertEqual(post.call_count, 3)

    def test_whatsapp_level_high_filters(self):
        db = FakeDB()
        arts = [{"_id": 1, "title": "low", "predicted_direction": "NEUTRAL", "impact": "LOW IMPACT", "estimated_price_change_pct": "+0.01%"}]
        with mock.patch.object(notifier, "post_to_whatsapp_channel", return_value=(True, "whapi")):
            self.assertEqual(notifier.broadcast_to_whatsapp_channel(db, arts, {"whatsappBroadcastLevel": "high"}), 0)


if __name__ == "__main__":
    unittest.main()
