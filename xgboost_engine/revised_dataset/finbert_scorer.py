"""Score headlines with FinTrack's fine-tuned FinBERT (nlp_engine/finbert_finetuned).

Scores are cached by sha1(title) in custom_data/revised_event_dataset/cache,
so a rebuild only scores new headlines. Low-confidence predictions are never
promoted to a strong label: finbert_sentiment becomes "uncertain".
"""

from __future__ import annotations

import hashlib
import time

import numpy as np
import pandas as pd

import config as C

CACHE = C.CACHE_DIR / "finbert_scores.parquet"


def _key(t: str) -> str:
    return hashlib.sha1(t.encode("utf-8")).hexdigest()


def score_titles(titles: pd.Series, model_dir=None, batch_size: int | None = None) -> pd.DataFrame:
    import torch
    from transformers import AutoModelForSequenceClassification, AutoTokenizer

    model_dir = model_dir or C.FINBERT_MODEL_DIR
    batch_size = batch_size or C.FINBERT_BATCH_SIZE
    keys = titles.map(_key)
    cache = pd.read_parquet(CACHE) if CACHE.exists() else pd.DataFrame(
        columns=["key", "finbert_positive", "finbert_negative", "finbert_neutral"])
    cached = set(cache["key"])
    todo = titles[~keys.isin(cached)].drop_duplicates()
    print(f"  FinBERT: {len(titles):,} titles, {len(titles) - len(todo):,} cached, {len(todo):,} to score")

    if len(todo):
        tok = AutoTokenizer.from_pretrained(str(model_dir))
        model = AutoModelForSequenceClassification.from_pretrained(str(model_dir)).eval()
        torch.set_num_threads(max(1, (torch.get_num_threads())))
        id2label = {int(k): v.lower() for k, v in model.config.id2label.items()}
        order = [id2label[i] for i in range(len(id2label))]
        # sort by length so batches pad less
        todo_l = todo.iloc[np.argsort(todo.str.len().to_numpy())]
        rows, t0 = [], time.time()
        texts = todo_l.tolist()
        for i in range(0, len(texts), batch_size):
            chunk = texts[i:i + batch_size]
            enc = tok(chunk, padding=True, truncation=True, max_length=C.FINBERT_MAX_LENGTH, return_tensors="pt")
            with torch.inference_mode():
                probs = torch.softmax(model(**enc).logits, dim=-1).numpy()
            for t, p in zip(chunk, probs):
                d = dict(zip(order, p))
                rows.append((_key(t), float(d["positive"]), float(d["negative"]), float(d["neutral"])))
            done = i + len(chunk)
            if done % (batch_size * 200) < batch_size or done == len(texts):
                rate = done / max(time.time() - t0, 1e-6)
                print(f"    {done:,}/{len(texts):,}  ({rate:.0f} titles/s)")
                new = pd.DataFrame(rows, columns=cache.columns)
                CACHE.parent.mkdir(parents=True, exist_ok=True)
                pd.concat([cache, new], ignore_index=True).drop_duplicates("key").to_parquet(CACHE, index=False)
        cache = pd.read_parquet(CACHE)

    s = cache.set_index("key")
    out = pd.DataFrame(index=titles.index)
    for c in ("finbert_positive", "finbert_negative", "finbert_neutral"):
        out[c] = keys.map(s[c]).astype(float)
    probs = out[["finbert_positive", "finbert_negative", "finbert_neutral"]].to_numpy()
    out["finbert_confidence"] = probs.max(axis=1)
    arg = np.array(["positive", "negative", "neutral"])[probs.argmax(axis=1)]
    out["finbert_argmax"] = arg
    out["finbert_low_confidence"] = out["finbert_confidence"] < C.FINBERT_LOW_CONFIDENCE
    out["finbert_sentiment"] = np.where(out["finbert_low_confidence"], "uncertain", arg)
    return out
