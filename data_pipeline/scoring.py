"""Directional scoring rule, mirrored from web/src/lib/prediction-scoring.ts (keep the two in step).

BULLISH / BEARISH call: HIT as soon as BTC moves DIRECTIONAL_THRESHOLD_PCT in the predicted direction within
3 h, MISS if it moves that much the opposite way first, FLAT if neither happens (not counted as a hit).
NEUTRAL call: MISS as soon as BTC leaves the neutral band, HIT if it stays inside for the full 3 h.
Only real 1-minute exchange bars are used: (minute, open, high, low, close, volume).
"""
from __future__ import annotations

import os

WINDOW_MINUTES = 180
DEFAULT_THRESHOLD_PCT = 0.3


def threshold_pct() -> float:
    try:
        v = float(os.getenv("DIRECTIONAL_THRESHOLD_PCT", DEFAULT_THRESHOLD_PCT))
        return v if 0 < v < 5 else DEFAULT_THRESHOLD_PCT
    except ValueError:
        return DEFAULT_THRESHOLD_PCT


def directional_outcome(predicted, p0: float, bars, start_min: int, threshold: float, neutral_band: float,
                        window_complete: bool):
    """Returns (outcome or None, minutes or None)."""
    d = str(predicted or "").upper()
    window = sorted((b for b in bars if start_min <= b[0] < start_min + WINDOW_MINUTES), key=lambda b: b[0])
    for b in window:
        up = (b[2] - p0) / p0 * 100
        down = (b[3] - p0) / p0 * 100
        minutes = b[0] - start_min
        if d == "NEUTRAL":
            if up > neutral_band or down < -neutral_band:
                return "MISS", minutes
            continue
        if d not in ("BULLISH", "BEARISH"):
            continue
        with_move = up >= threshold if d == "BULLISH" else down <= -threshold
        against = down <= -threshold if d == "BULLISH" else up >= threshold
        if with_move and against:
            close_move = (b[4] - p0) / p0 * 100
            ok = close_move >= 0 if d == "BULLISH" else close_move <= 0
            return ("HIT" if ok else "MISS"), minutes
        if with_move:
            return "HIT", minutes
        if against:
            return "MISS", minutes
    if not window_complete:
        return None, None
    if d == "NEUTRAL":
        return "HIT", WINDOW_MINUTES
    if d in ("BULLISH", "BEARISH"):
        return "FLAT", WINDOW_MINUTES
    return None, None
