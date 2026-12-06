"""Render README.md for the revised event dataset from the build report."""

from __future__ import annotations

import pandas as pd

import config as C


def _table(d: dict, k="key", v="value") -> str:
    if not d:
        return "_none_\n"
    lines = [f"| {k} | {v} |", "|---|---|"]
    lines += [f"| {a} | {b} |" for a, b in d.items()]
    return "\n".join(lines) + "\n"


def render(report: dict, manifest: pd.DataFrame, ev: pd.DataFrame) -> str:
    v = report["validation"]
    sp = report["splits"]
    cfg = report["config"]
    man = manifest.fillna("").to_markdown(index=False) if hasattr(manifest, "to_markdown") else manifest.to_csv(index=False)
    split_rows = "\n".join(
        f"| {s} | {sp[s]['rows']:,} | {sp[s]['date_min']} | {sp[s]['date_max']} |"
        for s in ("train", "embargo", "validation", "test", "excluded"))
    thr = "\n".join(
        f"| {h} | {C.HORIZON_MINUTES[h]} min | ≥ +{C.DIRECTION_THRESHOLDS_PCT[h]}% | ≤ −{C.DIRECTION_THRESHOLDS_PCT[h]}% | "
        f"< {C.IMPACT_THRESHOLDS_PCT[h]['medium']}% | {C.IMPACT_THRESHOLDS_PCT[h]['medium']}–{C.IMPACT_THRESHOLDS_PCT[h]['high']}% | "
        f"≥ {C.IMPACT_THRESHOLDS_PCT[h]['high']}% |" for h in C.HORIZON_MINUTES)
    tz = "\n".join(f"| {s} | {r.get('matches')} | {r.get('tz')} | {r.get('agreement')} | {r.get('applied')} |"
                   for s, r in report["timezone_inference"].items())
    return f"""# FinTrack revised BTC news-event dataset

Built: **{report['built_at_utc']}** (build took {report['build_seconds']}s, Python {report['python']}, pandas {report['pandas']}).

One row = one unique, English, crypto/macro-relevant news event (2016 → build date) with
its headline, publisher, exact UTC timestamp, FinTrack FinBERT probabilities, labels carried
over from earlier datasets, and BTC prices/returns before and after publication.

## Reproduce

```bash
# from the FinTrack repository root
pip install -r xgboost_engine/revised_dataset/requirements.txt
python xgboost_engine/revised_dataset/build_revised_dataset.py
```

Exact command of this build: `{report['command']}`

Downloads are cached in `xgboost_engine/custom_data/raw_sources/` and
`custom_data/candles/`; FinBERT scores are cached in `cache/finbert_scores.parquet`.
Rebuilding with the same caches gives identical output.

## Files

| file | content |
|---|---|
| events.parquet / events.csv | every retained event (all splits + excluded-from-training rows) |
| train / validation / test .parquet | strict 3-hour training rows, chronological, 24h embargo |
| feature_columns.json | allowed input features (groups A text, B pre-event market) |
| target_columns.json | targets and label thresholds — never inputs |
| source_manifest.csv | every source, URL/path, retrieval time, SHA-256, rows kept/removed, licence |
| rejected_rows.csv | every removed row with its reason |
| quality_report.json | full machine-readable validation report |

## Sources (collection dates in source_manifest.csv)

{man}

No publisher website was crawled. Only public research releases, Binance's official
public data archive (data.binance.vision) and local Kaggle copies were used. Only headline,
URL, publisher, timestamp and identifiers are stored — article bodies were discarded on load.
Several sources are **non-commercial (CC BY-NC)**: use for the FYP/academic work only.

## Schema

Core event columns: `event_id, title, normalized_title, article_url, source_name, publisher_domain,
published_at_utc, first_seen_at_utc, event_type, language, btc_relevance, btc_relevance_score,
finbert_sentiment, finbert_positive, finbert_negative, finbert_neutral, finbert_confidence,
previous_dataset_label, previous_dataset_direction, previous_dataset_impact, previous_dataset_source,
duplicate_group_id, is_duplicate, is_btc_relevant, data_quality_flag`.

Price columns: `price_before_{{1,5,15,60}}m, price_at_event, price_after_{{1,5,15,60,180,360,1440}}m,
backward_return_{{1,5,15,60}}m_pct, forward_return_{{1,5,15,60,180,360,1440}}m_pct,
direction_/impact_ {{1h,3h,24h}}`.

Provenance: `source_id, source_record_id, group_sources, duplicate_group_size, timestamp_quality,
tz_basis, ts_origin, ts_precision, price_source, split, strict_3h_eligible, …`, plus all feature columns.

## Timestamp rules

* Everything is UTC. The publisher's own publication time is preferred; Dymyt rows without
  one fall back to the collector's first-seen time (`timestamp_quality = medium`).
* Sources with naive timestamps had their timezone **inferred** by matching identical
  headlines against UTC-aware sources:

| source | matched headlines | best zone | agreement (±20 min) | applied |
|---|---|---|---|---|
{tz}

* `timestamp_quality`: high = publisher time, verified zone; medium = first-seen/unknown-origin
  time or zone agreement < 80 %; low = date-only or unverifiable zone. **Low rows are never
  used for 3-hour training.**
* Rejected: missing/unparseable, before 2016-01-01, future-dated (> build time + 5 min),
  contradictory (first-seen > 1 h before publication, source flags).
* `first_seen_at_utc` = earliest time any copy of the story appeared in any source.

## Candle alignment

Binance BTCUSDT 1-minute bars for events from {cfg['binance_safe_from']}; Bitstamp BTCUSD 1-minute
bars before that (one venue per event — returns never mix exchanges). With `a` = event time floored
to the minute and `e` = ceiled:

* `price_at_event` = open of the first bar opening at/after `e`.
* `price_before_Km` = close of the bar that closed at `a − K` (strictly before the event);
  `backward_return_Km_pct = P(a)/P(a−K) − 1`.
* `price_after_Km` = close of the bar that closed at `e + K` (bar must start after the event);
  `forward_return_Km_pct = price_after_Km / price_at_event − 1`.
* Bars may be at most {C.CANDLE_GAP_TOLERANCE_MIN} minutes stale; otherwise the value is NaN and the
  target is marked unavailable (`target_available_*`). No hourly fallback was needed —
  1-minute data covers the full period; gaps produce NaN rather than coarser prices.

## Labels (targets only)

| horizon | minutes | BULLISH | BEARISH | impact LOW | MEDIUM | HIGH |
|---|---|---|---|---|---|---|
{thr}

Primary target: `direction_3h` (from `forward_return_180m_pct`). Regression target:
`forward_return_180m_pct`. Extra: `direction_3h_volnorm` — the 3h return divided by the
pre-event 24h 1-minute volatility scaled to 3h (BULLISH if z ≥ +{C.VOLNORM_Z_THRESHOLD}), which
makes calm and volatile regimes comparable.

FinBERT: `finbert_sentiment` is `uncertain` when the top probability < {C.FINBERT_LOW_CONFIDENCE};
the raw argmax is kept in `finbert_argmax`. Labels from earlier datasets are kept untouched in
`previous_dataset_*` (for Dymyt rows: the exact ±0.5%/240-min rule of the old FinTrack builder).

## Missing-value policy

Missing values stay NaN — they are never filled with 0. `target_available_*` marks rows whose
future candle does not exist yet (recent events) or fell in a Binance outage. Pre-event features
may be NaN near data gaps (`bar_coverage_*` < 1). Impute inside the training pipeline using
train-split statistics only (XGBoost can also handle NaN natively).

## Deduplication

Union of (1) identical canonical URL, (2) identical normalized headline within
{cfg['dedup_window_hours']} h, (3) identical order-insensitive content-word signature
(≥ 4 words) within {cfg['dedup_window_hours']} h. The earliest member is kept; others are written
to `rejected_rows.csv` with their `duplicate_group_id`. Group size and member sources are in
`duplicate_group_size` / `group_sources` (metadata — not features, because syndication happens
after publication).

## Leakage protections

* Feature list (feature_columns.json) contains no `price_after_*`, `forward_*`, `direction_*`,
  `impact_*`, `target_*` or `previous_dataset_*` column — checked automatically.
* Market features use only bars that closed at or before the event minute; hourly indicators use
  only fully closed hours. A random sample of events was re-computed on candle history truncated
  at the event: **{v['lookahead_recompute_check']}**.
* TF-IDF must be fit on the train split only.
* Chronological split, {cfg['embargo_hours']} h embargo between splits, duplicates kept in one split.
* `source_id` (which dataset a row came from) is metadata, not a feature.

## Splits

| split | rows | from | to |
|---|---|---|---|
{split_rows}

## Validation summary

* event_id unique: **{v['event_id_unique']}**
* rows before cleaning: **{v['rows_before_cleaning']:,}** → events: **{v['rows_after_cleaning']:,}**
* rows with real headlines: **{v['rows_with_real_headlines']:,}**
* rows with valid 3-hour target: **{v['rows_with_valid_3h_target']:,}**
* strict 3-hour training-eligible rows: **{v['rows_strict_3h_training_eligible']:,}**
* leakage checks passed: **{v['leakage_checks_passed']}**

Rejections:

{_table(v['rejections_by_reason'], 'reason', 'rows')}

Eligible rows by year:

{_table(v['eligible_rows_by_year'], 'year', 'rows')}

direction_3h class balance (eligible, %): {v['class_balance_direction_3h_eligible_pct']}

impact_3h class balance (eligible, %): {v['class_balance_impact_3h_eligible_pct']}

## Known limitations

* News coverage is uneven: 2016 relies on Yahoo/Guardian syndication; 2019-2024 is dense;
  mid-2025 → 2026 has fewer sources. Publisher mix changes over time.
* Yahoo rows carry Yahoo's listing time, which can lag the original publisher by minutes.
* Relevance/event-type tags are keyword rules, not human annotation.
* BTC moves over 1-3 hours are dominated by market-wide flows; many headlines describe moves
  that already happened. A 3-class 3-hour direction accuracy of 70-80 % is **not** something this
  data can promise — report balanced accuracy / macro-F1 and coverage-vs-accuracy, not just accuracy.
"""
