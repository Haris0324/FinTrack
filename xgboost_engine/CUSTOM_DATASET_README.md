# FinTrack custom BTC-news event dataset

Run this in Google Colab or Python 3.11/3.12:

```bash
pip install pandas pyarrow numpy
python xgboost_engine/build_custom_event_dataset.py
```

The downloaded primary input is the 120k-event `news_price_reaction` table from:

<https://github.com/Dymyt-ry/btc-news-forward-price-reactions>

It already contains timestamped news observations, leak-free backward returns,
and forward BTC returns at 1, 5, 15, 60, 240, and 1,440 minutes. The builder
normalizes timestamps, removes empty headlines, collapses syndicated copies,
keeps only auditable outcome rows, computes abnormal returns against the
pre-event move, and creates chronological train/validation/test Parquet files.

Useful supplemental sources:

- <https://github.com/mouadja02/bitcoin-news-data> — timestamped Bitcoin news metadata.
- <https://github.com/Speirsy11/crypto-news-dataset> — metadata-only Parquet coverage from 2017 onward.
- <https://github.com/binance/binance-public-data> — official BTC candle archives for independently relabeling supplemental news.

Do not put raw or derived datasets in GitHub. The project `.gitignore` excludes
`xgboost_engine/custom_data/`. Keep each source's license and attribution with
the local data.

Recommended XGBoost targets:

- `primary_label` for 3-hour direction;
- `impactful_1h`, `impactful_3h`, and `impactful_24h` as separate classifiers;
- `forward_return_240m_pct` as the regression target.

Use only the backward columns and information available at publication time as
features. Never use `forward_*`, `impact_*`, `abnormal_*`, or target columns as
features. Keep the chronological split and add a 24-hour purge/embargo around
split boundaries for overlapping windows.
