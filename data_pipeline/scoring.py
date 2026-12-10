"""Directional scoring rule, mirrored from web/src/lib/prediction-scoring.ts (keep the two in step).

BULLISH / BEARISH call: HIT as soon as BTC moves DIRECTIONAL_THRESHOLD_PCT in the predicted direction within
3 h, MISS if it moves that much the opposite way first, FLAT if neither happens (not counted as a hit).
NEUTRAL call: MISS as soon as BTC leaves the neutral band, HIT if it stays inside for the full 3 h.
Only real 1-minute exchange bars are used: (minute, open, high, low, close, volume).
"""
from __future__ import annotations

import os

WINDOW_MINUTES = 180
DEFAULT_THRESHOLD_PCT = 0.01  # any measurable move in the predicted direction settles the call


def threshold_pct() -> float:
    try:
        v = float(os.getenv("DIRECTIONAL_THRESHOLD_PCT", DEFAULT_THRESHOLD_PCT))
        return v if 0 < v < 5 else DEFAULT_THRESHOLD_PCT
    except ValueError:
        return DEFAULT_THRESHOLD_PCT


RULE_VERSION = "window-v2"  # keep in step with DIRECTIONAL_RULE_VERSION in prediction-scoring.ts


def directional_outcome(predicted, p0: float, bars, start_min: int, threshold: float, neutral_band: float,
                        window_complete: bool):
    """Returns (outcome or None, minutes or None).
    BULLISH / BEARISH: HIT the first time BTC moves `threshold` % the predicted way anywhere in the 3 h, even after
    moving against it first. After 3 h, a call that never got there is MISS if BTC moved `threshold` % the other way,
    else FLAT. NEUTRAL: MISS as soon as BTC leaves the band, HIT if it stays inside for 3 h."""
    d = str(predicted or "").upper()
    window = sorted((b for b in bars if start_min <= b[0] < start_min + WINDOW_MINUTES), key=lambda b: b[0])
    against = 0.0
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
        if (up >= threshold) if d == "BULLISH" else (down <= -threshold):
            return "HIT", minutes
        against = max(against, -down if d == "BULLISH" else up)
    if not window_complete:
        return None, None
    if d == "NEUTRAL":
        return "HIT", WINDOW_MINUTES
    if d in ("BULLISH", "BEARISH"):
        return ("MISS" if against >= threshold else "FLAT"), WINDOW_MINUTES
    return None, None


def opposite_reached(predicted, p0: float, bars, start_min: int, threshold: float) -> bool:
    """Would the opposite call also have counted (BTC moved `threshold` % the other way in the window)?"""
    d = str(predicted or "").upper()
    for b in bars:
        if start_min <= b[0] < start_min + WINDOW_MINUTES:
            if (d == "BULLISH" and (p0 - b[3]) / p0 * 100 >= threshold) or (d == "BEARISH" and (b[2] - p0) / p0 * 100 >= threshold):
                return True
    return False


def best_move(predicted, p0: float, bars, start_min: int):
    """Furthest move in the predicted direction inside the 3-hour window: (pct, minutes) or (None, None).
    Keeps updating after the call is settled, so the track record shows the best level BTC reached."""
    d = str(predicted or "").upper()
    window = [b for b in bars if start_min <= b[0] < start_min + WINDOW_MINUTES]
    if not window or d not in ("BULLISH", "BEARISH", "NEUTRAL"):
        return None, None
    best, at = 0.0, None
    for b in sorted(window, key=lambda b: b[0]):
        up = (b[2] - p0) / p0 * 100
        down = (p0 - b[3]) / p0 * 100
        move = up if d == "BULLISH" else down if d == "BEARISH" else max(up, down)
        if move > best:
            best, at = move, b[0] - start_min
    return round(best, 4), at
