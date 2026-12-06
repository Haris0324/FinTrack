"""Train FinTrack XGBoost v3 on the revised event dataset (Colab or local).

Self-contained: upload this one file plus the dataset folder to Colab.

    python train_xgboost_v3.py --data /content/drive/MyDrive/FinTrack/revised_event_dataset \
                               --out  /content/drive/MyDrive/FinTrack/xgboost_model_v3

Models (all fit on TRAIN, tuned/early-stopped on VALIDATION, reported once on TEST):
  1. direction_3h        3-class BEARISH / NEUTRAL / BULLISH        (primary)
  2. move_3h             binary: |3h return| >= 1%  (= impact MEDIUM or HIGH)
  3. updown_3h           binary: up vs down, trained only on events that moved >= 1%
  4. impact_3h           3-class LOW / MEDIUM / HIGH
  5. return_3h           regression on forward_return_180m_pct

Honest metrics: accuracy is always printed next to the majority-class baseline,
balanced accuracy and macro-F1, plus accuracy-vs-coverage for confident predictions.
Existing FinTrack models are never touched: outputs go to --out only.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import scipy.sparse as sp
import xgboost as xgb
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics import (accuracy_score, balanced_accuracy_score, f1_score, mean_absolute_error,
                             roc_auc_score)

DIR_MAP = {"BEARISH": 0, "NEUTRAL": 1, "BULLISH": 2}
IMP_MAP = {"LOW": 0, "MEDIUM": 1, "HIGH": 2}
TOP_PUBLISHERS = 60


# ── Feature pipeline (fit on train only; reused at inference / live retrain) ──
class FeaturePipeline:
    def __init__(self, feature_spec: dict, tfidf_max_features: int = 4000):
        g = feature_spec["groups"]
        self.numeric = g["A_text"]["numeric"] + g["B_pre_event_market"]["numeric"]
        self.categorical = g["A_text"]["categorical"] + g["B_pre_event_market"]["categorical"]
        self.text_col = g["A_text"]["tfidf_source_column"]
        self.tfidf = TfidfVectorizer(ngram_range=(1, 2), min_df=5, max_df=0.4, max_features=tfidf_max_features,
                                     sublinear_tf=True, dtype=np.float32)
        self.levels: dict[str, list[str]] = {}

    def fit(self, df: pd.DataFrame) -> "FeaturePipeline":
        self.tfidf.fit(df[self.text_col].fillna("").astype(str))
        for c in self.categorical:
            vc = df[c].fillna("NA").astype(str).value_counts()
            self.levels[c] = list(vc.index[:TOP_PUBLISHERS if c == "publisher_key" else 40])
        return self

    def names(self) -> list[str]:
        cat = [f"{c}={lvl}" for c in self.categorical for lvl in self.levels[c] + ["__other__"]]
        return self.numeric + cat + [f"tfidf:{t}" for t in self.tfidf.get_feature_names_out()]

    def transform(self, df: pd.DataFrame) -> sp.csr_matrix:
        num = df.reindex(columns=self.numeric).apply(pd.to_numeric, errors="coerce").astype(np.float32)
        blocks = [sp.csr_matrix(num.to_numpy(na_value=np.nan))]   # NaN kept: XGBoost handles missing
        for c in self.categorical:
            v = df[c].fillna("NA").astype(str)
            lv = self.levels[c]
            idx = v.map({l: i for i, l in enumerate(lv)}).fillna(len(lv)).astype(int).to_numpy()
            blocks.append(sp.csr_matrix((np.ones(len(v), np.float32), (np.arange(len(v)), idx)),
                                        shape=(len(v), len(lv) + 1)))
        blocks.append(self.tfidf.transform(df[self.text_col].fillna("").astype(str)))
        return sp.hstack(blocks, format="csr")


def device_params() -> dict:
    try:
        import torch
        if torch.cuda.is_available():
            return {"device": "cuda", "tree_method": "hist"}
    except Exception:
        pass
    return {"device": "cpu", "tree_method": "hist", "n_jobs": os.cpu_count()}


def class_weights(y: np.ndarray) -> np.ndarray:
    classes, counts = np.unique(y, return_counts=True)
    w = {c: len(y) / (len(classes) * n) for c, n in zip(classes, counts)}
    return np.array([w[v] for v in y], dtype=np.float32)


def recency_weights(t: pd.Series, half_life_days: float) -> np.ndarray:
    """Newer events count more (FE-4: 'higher weight given to recent data')."""
    age = (t.max() - t).dt.total_seconds() / 86400.0
    return np.power(0.5, age / half_life_days).to_numpy(np.float32).clip(0.15, 1.0)


def coverage_table(proba: np.ndarray, y: np.ndarray, cuts=(0.0, 0.4, 0.5, 0.6, 0.7, 0.8)) -> list[dict]:
    conf = proba.max(axis=1)
    pred = proba.argmax(axis=1)
    rows = []
    for c in cuts:
        m = conf >= c
        if m.sum() == 0:
            continue
        rows.append({"min_confidence": c, "coverage_pct": round(100 * m.mean(), 2), "n": int(m.sum()),
                     "accuracy_pct": round(100 * (pred[m] == y[m]).mean(), 2)})
    return rows


def evaluate_cls(name: str, model, X, y, labels: list[str]) -> dict:
    proba = model.predict_proba(X)
    pred = proba.argmax(axis=1)
    maj = np.bincount(y, minlength=len(labels)).argmax()
    out = {
        "accuracy_pct": round(100 * accuracy_score(y, pred), 2),
        "majority_baseline_accuracy_pct": round(100 * (y == maj).mean(), 2),
        "balanced_accuracy_pct": round(100 * balanced_accuracy_score(y, pred), 2),
        "macro_f1": round(f1_score(y, pred, average="macro"), 4),
        "n": int(len(y)),
        "coverage_vs_accuracy": coverage_table(proba, y),
    }
    try:
        out["auc_macro_ovr" if len(labels) > 2 else "auc"] = round(
            roc_auc_score(y, proba if len(labels) > 2 else proba[:, 1], multi_class="ovr" if len(labels) > 2 else "raise"), 4)
    except Exception:
        pass
    print(f"\n  [{name}] acc {out['accuracy_pct']}% (majority baseline {out['majority_baseline_accuracy_pct']}%) | "
          f"balanced acc {out['balanced_accuracy_pct']}% | macro-F1 {out['macro_f1']} | AUC {out.get('auc', out.get('auc_macro_ovr'))}")
    for r in out["coverage_vs_accuracy"]:
        print(f"      conf ≥ {r['min_confidence']:.1f}: accuracy {r['accuracy_pct']:6.2f}% on {r['coverage_pct']:6.2f}% of events")
    return out


def fit_classifier(Xtr, ytr, wtr, Xva, yva, n_class: int, params: dict):
    obj = {"objective": "multi:softprob", "num_class": n_class} if n_class > 2 else {"objective": "binary:logistic"}
    m = xgb.XGBClassifier(
        n_estimators=params.get("n_estimators", 2000), learning_rate=params.get("learning_rate", 0.03),
        max_depth=params.get("max_depth", 6), min_child_weight=params.get("min_child_weight", 20),
        subsample=0.8, colsample_bytree=params.get("colsample_bytree", 0.5), reg_lambda=2.0, reg_alpha=0.5,
        gamma=0.0, max_bin=256, early_stopping_rounds=100,
        eval_metric="mlogloss" if n_class > 2 else "logloss", random_state=42, **obj, **device_params())
    m.fit(Xtr, ytr, sample_weight=wtr, eval_set=[(Xva, yva)], sample_weight_eval_set=[class_weights(yva)], verbose=200)
    return m


def train_all(data_dir: Path, out_dir: Path, sample: int | None = None, half_life_days: float = 365.0,
              tfidf_max_features: int = 4000) -> dict:
    spec = json.loads((data_dir / "feature_columns.json").read_text())
    tr = pd.read_parquet(data_dir / "train.parquet")
    va = pd.read_parquet(data_dir / "validation.parquet")
    te = pd.read_parquet(data_dir / "test.parquet")
    if sample:
        tr, va, te = tr.tail(sample), va.head(sample // 4), te.head(sample // 4)
    return train_on_frames(tr, va, te, spec, out_dir, half_life_days, tfidf_max_features)


def train_on_frames(tr: pd.DataFrame, va: pd.DataFrame, te: pd.DataFrame, spec: dict, out_dir: Path,
                    half_life_days: float = 365.0, tfidf_max_features: int = 4000) -> dict:
    t0 = time.time()
    keep = lambda d: d[d["direction_3h"].notna() & d["impact_3h"].notna() & d["forward_return_180m_pct"].notna()]
    tr, va, te = keep(tr), keep(va), keep(te)
    for name, d in (("train", tr), ("validation", va), ("test", te)):
        print(f"  {name:10s}: {len(d):>8,} rows  {d.published_at_utc.min()} → {d.published_at_utc.max()}")

    # Leakage guard: the feature list must contain no target / future columns.
    forbidden = tuple(spec["never_use_as_features_prefixes"])
    bad = [f for f in spec["all_features"] if f.startswith(forbidden) and not f.startswith("backward_return")]
    assert not bad, f"target/future columns in feature list: {bad}"

    fp = FeaturePipeline(spec, tfidf_max_features).fit(tr)
    Xtr, Xva, Xte = fp.transform(tr), fp.transform(va), fp.transform(te)
    names = fp.names()
    print(f"  feature matrix: {Xtr.shape[1]:,} columns ({len(fp.numeric)} numeric, TF-IDF {len(fp.tfidf.vocabulary_)})")
    rw = recency_weights(tr["published_at_utc"], half_life_days)
    out_dir.mkdir(parents=True, exist_ok=True)
    metrics, models = {}, {}

    # 1. direction_3h (primary)
    print("\n── direction_3h (BEARISH / NEUTRAL / BULLISH) ──")
    y = [d["direction_3h"].map(DIR_MAP).to_numpy() for d in (tr, va, te)]
    m = fit_classifier(Xtr, y[0], class_weights(y[0]) * rw, Xva, y[1], 3, {})
    metrics["direction_3h"] = {"validation": evaluate_cls("val direction_3h", m, Xva, y[1], list(DIR_MAP)),
                               "test": evaluate_cls("TEST direction_3h", m, Xte, y[2], list(DIR_MAP))}
    models["direction_3h"] = m

    # 2. move_3h: will BTC move >= threshold within 3h?
    print("\n── move_3h (|return| ≥ direction threshold) ──")
    yb = [(d["direction_3h"] != "NEUTRAL").astype(int).to_numpy() for d in (tr, va, te)]
    m = fit_classifier(Xtr, yb[0], class_weights(yb[0]) * rw, Xva, yb[1], 2, {})
    metrics["move_3h"] = {"validation": evaluate_cls("val move_3h", m, Xva, yb[1], ["NO_MOVE", "MOVE"]),
                          "test": evaluate_cls("TEST move_3h", m, Xte, yb[2], ["NO_MOVE", "MOVE"])}
    models["move_3h"] = m

    # 3. updown_3h: direction among events that did move
    print("\n── updown_3h (UP vs DOWN, events that moved ≥ threshold) ──")
    mv = [d["direction_3h"] != "NEUTRAL" for d in (tr, va, te)]
    yu = [(d.loc[k, "direction_3h"] == "BULLISH").astype(int).to_numpy() for d, k in zip((tr, va, te), mv)]
    m = fit_classifier(Xtr[mv[0].to_numpy()], yu[0], class_weights(yu[0]) * rw[mv[0].to_numpy()],
                       Xva[mv[1].to_numpy()], yu[1], 2, {})
    metrics["updown_3h"] = {"validation": evaluate_cls("val updown_3h", m, Xva[mv[1].to_numpy()], yu[1], ["DOWN", "UP"]),
                            "test": evaluate_cls("TEST updown_3h", m, Xte[mv[2].to_numpy()], yu[2], ["DOWN", "UP"])}
    models["updown_3h"] = m

    # 4. impact_3h
    print("\n── impact_3h (LOW / MEDIUM / HIGH) ──")
    yi = [d["impact_3h"].map(IMP_MAP).to_numpy() for d in (tr, va, te)]
    m = fit_classifier(Xtr, yi[0], class_weights(yi[0]) * rw, Xva, yi[1], 3, {})
    metrics["impact_3h"] = {"validation": evaluate_cls("val impact_3h", m, Xva, yi[1], list(IMP_MAP)),
                            "test": evaluate_cls("TEST impact_3h", m, Xte, yi[2], list(IMP_MAP))}
    models["impact_3h"] = m

    # 5. regression
    print("\n── return_3h regression (forward_return_180m_pct) ──")
    yr = [d["forward_return_180m_pct"].clip(-15, 15).to_numpy(np.float32) for d in (tr, va, te)]
    reg = xgb.XGBRegressor(n_estimators=2000, learning_rate=0.03, max_depth=6, min_child_weight=50, subsample=0.8,
                           colsample_bytree=0.5, reg_lambda=2.0, objective="reg:pseudohubererror",
                           early_stopping_rounds=100, random_state=42, **device_params())
    reg.fit(Xtr, yr[0], sample_weight=rw, eval_set=[(Xva, yr[1])], verbose=200)
    pr = reg.predict(Xte)
    metrics["return_3h"] = {"test_mae_pct": round(float(mean_absolute_error(yr[2], pr)), 4),
                            "test_mae_zero_baseline_pct": round(float(np.abs(yr[2]).mean()), 4),
                            "test_sign_accuracy_on_moves_pct": round(100 * float(
                                (np.sign(pr[mv[2].to_numpy()]) == np.sign(yr[2][mv[2].to_numpy()])).mean()), 2)}
    print(f"  TEST MAE {metrics['return_3h']['test_mae_pct']}% vs predict-zero {metrics['return_3h']['test_mae_zero_baseline_pct']}%")
    models["return_3h"] = reg

    # save
    for k, mdl in models.items():
        mdl.save_model(out_dir / f"xgb_v3_{k}.json")
    # stop_words_ holds every pruned n-gram (can be millions of strings); it is only for
    # introspection and not used by transform(), so drop it to keep the file small for Render.
    fp.tfidf.stop_words_ = None
    joblib.dump(fp, out_dir / "feature_pipeline_v3.joblib", compress=3)
    imp = pd.Series(models["direction_3h"].feature_importances_, index=names).sort_values(ascending=False).head(40)
    meta = {
        "version": "v3_revised_event_dataset", "trained_at_utc": pd.Timestamp.now(tz="UTC").isoformat(),
        # pin these on the server that loads feature_pipeline_v3.joblib (pickled scikit-learn objects)
        "library_versions": {"xgboost": xgb.__version__, "scikit-learn": __import__("sklearn").__version__,
                             "pandas": pd.__version__, "numpy": np.__version__, "scipy": __import__("scipy").__version__},
        "train_rows": int(len(tr)), "validation_rows": int(len(va)), "test_rows": int(len(te)),
        "train_range": [str(tr.published_at_utc.min()), str(tr.published_at_utc.max())],
        "test_range": [str(te.published_at_utc.min()), str(te.published_at_utc.max())],
        "n_features": int(Xtr.shape[1]), "recency_half_life_days": half_life_days,
        "label_maps": {"direction": DIR_MAP, "impact": IMP_MAP},
        "metrics": metrics, "top_features_direction_3h": imp.round(5).to_dict(),
        "seconds": round(time.time() - t0, 1),
    }
    (out_dir / "model_metadata_v3.json").write_text(json.dumps(meta, indent=2, default=str))
    print(f"\nSaved models + feature_pipeline_v3.joblib + model_metadata_v3.json to {out_dir}")
    return meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True, help="folder with train/validation/test.parquet + feature_columns.json")
    ap.add_argument("--out", required=True, help="NEW output folder (never the deployed xgboost_model/)")
    ap.add_argument("--sample", type=int, default=None, help="smoke-test on a small sample")
    ap.add_argument("--half-life-days", type=float, default=365.0)
    ap.add_argument("--tfidf-max-features", type=int, default=4000)
    a = ap.parse_args()
    out = Path(a.out)
    assert out.name != "xgboost_model", "refusing to overwrite the deployed model folder"
    train_all(Path(a.data), out, a.sample, a.half_life_days, a.tfidf_max_features)


if __name__ == "__main__":
    # Run inside the importable module so the pickled FeaturePipeline can be
    # loaded later by continuous_learning.py / inference code.
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import train_xgboost_v3
    train_xgboost_v3.main()
