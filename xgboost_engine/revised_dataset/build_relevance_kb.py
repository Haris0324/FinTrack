"""
Build nlp_engine/relevance_kb.json: what past news actually moved Bitcoin.

Learned ONLY from the train + validation splits of the revised event dataset (real headlines, real
Binance prices), so the filter can be evaluated honestly on the 2025-2026 test split.

1. term_lift  - headline words / two-word phrases that were followed by an unusually large 3-hour BTC
                move more often than average. "Unusually large" = |3h return| bigger than the typical
                3h move at that time (forward_return_180m_volnorm >= 1), so busy bull/bear years do
                not dominate. lift = P(large move | term) / P(large move).
2. events     - a bank of real past headlines followed by a >= 2.5 % 3-hour move, used to tell the user
                "similar to <past headline> (date, BTC moved x %)".
3. idf        - inverse document frequency of the words used by 1 and 2 (for similarity matching).

    python xgboost_engine/revised_dataset/build_relevance_kb.py
"""
import json
import math
import re
from collections import Counter
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
EVENTS = HERE.parent / "custom_data" / "revised_event_dataset" / "events.parquet"
OUT = REPO / "nlp_engine" / "relevance_kb.json"

MIN_SUPPORT = 150          # a term must appear in >= 150 training headlines
MIN_LIFT = 1.15
MAX_TERMS = 1500
EVENT_MOVE_PCT = 2.5
MAX_EVENTS = 6000

STOP = set("""a an the and or but if of to in on for at by with from as is are was were be been being it its
this that these those than then there here into over under about after before up down out off new says
say said will would could can may might has have had do does did not no yes you your we our they their he
she his her them who what when where why how all any more most some such only own same so too very just
vs via per amid week weeks today day days year years month months amp news report reports update""".split())


def tokens(title: str) -> list[str]:
    words = re.findall(r"[a-z][a-z0-9$&.-]*[a-z0-9]|[a-z]", str(title).lower())
    return [w for w in words if w not in STOP and len(w) > 1]


def grams(tok: list[str]) -> set[str]:
    return set(tok) | {f"{a} {b}" for a, b in zip(tok, tok[1:])}


def main() -> None:
    df = pd.read_parquet(EVENTS, columns=["title", "normalized_title", "split", "published_at_utc",
                                          "forward_return_180m_pct", "forward_return_180m_volnorm",
                                          "strict_3h_eligible", "btc_relevance"])
    df = df[df["split"].isin(["train", "validation"]) & df["forward_return_180m_volnorm"].notna()]
    df = df.drop_duplicates("normalized_title")
    big = (df["forward_return_180m_volnorm"].abs() >= 1.0).to_numpy()
    base = float(big.mean())
    toks = [tokens(t) for t in df["title"]]

    df_count, big_count = Counter(), Counter()
    for tk, b in zip(toks, big):
        g = grams(tk)
        df_count.update(g)
        if b:
            big_count.update(g)
    n = len(toks)

    lifts = {}
    for term, c in df_count.items():
        if c < MIN_SUPPORT:
            continue
        rate = (big_count[term] + base * 20) / (c + 20)          # smoothed toward the base rate
        lift = rate / base
        if lift >= MIN_LIFT:
            lifts[term] = (round(lift, 3), c)
    top = dict(sorted(lifts.items(), key=lambda kv: -kv[1][0])[:MAX_TERMS])

    ev = df[(df["forward_return_180m_pct"].abs() >= EVENT_MOVE_PCT) & df["strict_3h_eligible"].fillna(False)]
    ev = ev[ev["title"].str.split().str.len() >= 6].sort_values("published_at_utc", ascending=False).head(MAX_EVENTS)
    events = [{"t": str(r.title)[:160], "d": r.published_at_utc.strftime("%Y-%m-%d"),
               "r": round(float(r.forward_return_180m_pct), 2)} for r in ev.itertuples()]

    vocab = set(top) | {w for e in events for w in tokens(e["t"])}
    idf = {w: round(math.log((n + 1) / (df_count.get(w, 0) + 1)) + 1, 3) for w in vocab if " " not in w}

    OUT.write_text(json.dumps({
        "built_from": "revised_event_dataset train+validation splits",
        "rows": n,
        "base_large_move_rate": round(base, 4),
        "large_move_definition": "|3h BTC return| >= typical 3h move at that time (volnorm >= 1)",
        "term_lift": {k: v[0] for k, v in top.items()},
        "term_support": {k: v[1] for k, v in top.items()},
        "events": events,
        "idf": idf,
    }, separators=(",", ":")))
    print(f"{OUT}: {len(top)} terms, {len(events)} past events, {len(idf)} idf words, "
          f"base rate {base:.3f}, {OUT.stat().st_size / 1e6:.2f} MB")
    print("top terms:", list(top.items())[:25])


if __name__ == "__main__":
    main()
