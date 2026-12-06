"""
Install a v3 model trained in Colab into the project (old news_v2 models are left untouched).

    python xgboost_engine/install_v3_model.py "C:/Users/<you>/Downloads/xgboost_model_v3"

1. checks the folder has every file predict_v3.py needs
2. copies it to xgboost_engine/xgboost_model_v3/   (used automatically by the Render pipeline)
3. writes the REAL test metrics into web/src/data/model_metadata.json (the website's accuracy figures);
   the previous file is kept as web/src/data/model_metadata_news_v2.backup.json
"""
import json
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
DEST = HERE / "xgboost_model_v3"
WEB_META = REPO / "web" / "src" / "data" / "model_metadata.json"
NEEDED = ["feature_pipeline_v3.joblib", "model_metadata_v3.json", "xgb_v3_direction_3h.json", "xgb_v3_move_3h.json",
          "xgb_v3_updown_3h.json", "xgb_v3_impact_3h.json", "xgb_v3_return_3h.json"]


def main(src: Path) -> None:
    if (src / "xgboost_model_v3").is_dir():          # zip extracted one level deeper
        src = src / "xgboost_model_v3"
    missing = [f for f in NEEDED if not (src / f).exists()]
    if missing:
        sys.exit(f"Missing in {src}: {missing}")
    DEST.mkdir(exist_ok=True)
    for f in NEEDED:
        shutil.copy2(src / f, DEST / f)
    print(f"Copied {len(NEEDED)} files to {DEST}")

    meta = json.loads((src / "model_metadata_v3.json").read_text())
    m = meta["metrics"]
    d, i, u = m["direction_3h"]["test"], m["impact_3h"]["test"], m["updown_3h"]["test"]
    if WEB_META.exists():
        backup = WEB_META.with_name("model_metadata_news_v2.backup.json")
        if not backup.exists():
            shutil.copy2(WEB_META, backup)
    web = {
        "version": meta["version"],
        "feature_type": "revised_event_dataset_tfidf_finbert_market",
        # all accuracies are fractions measured on the held-out TEST split
        "direction_accuracy": round(d["accuracy_pct"] / 100, 4),
        "direction_majority_baseline": round(d["majority_baseline_accuracy_pct"] / 100, 4),
        "direction_balanced_accuracy": round(d["balanced_accuracy_pct"] / 100, 4),
        "updown_accuracy": round(u["accuracy_pct"] / 100, 4),
        "impact_accuracy": round(i["accuracy_pct"] / 100, 4),
        "n_features": meta["n_features"],
        "n_train_samples": meta["train_rows"],
        "n_test_samples": meta["test_rows"],
        "test_range": meta["test_range"],
        "trained_at_utc": meta["trained_at_utc"],
        "direction_threshold": 1.0,  # ±1 % in 3 h (revised_dataset/config.py)
        "high_impact_threshold": 2.0,
        "target_classes": {"0": "BEARISH", "1": "NEUTRAL", "2": "BULLISH"},
        "status": "trained_on_revised_event_dataset",
    }
    WEB_META.write_text(json.dumps(web, indent=2))
    print(f"Updated {WEB_META}")
    print(f"TEST: direction {d['accuracy_pct']}% (baseline {d['majority_baseline_accuracy_pct']}%, "
          f"balanced {d['balanced_accuracy_pct']}%), up/down {u['accuracy_pct']}%, impact {i['accuracy_pct']}%")
    lv = meta.get("library_versions")
    if lv:
        print(f"Set in data_pipeline/requirements.txt: scikit-learn=={lv['scikit-learn']} (trained with {lv})")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]))
