"""Generate FinTrack_XGBoost_v3_Training.ipynb (run once; the .ipynb is what you upload to Colab)."""

import json
from pathlib import Path

MD, CODE = "markdown", "code"
cells = [
    (MD, """# FinTrack — XGBoost v3 training (Modules 4 & 5)

Trains the v3 models on the **revised event dataset** (2016 → today, real headlines, Binance-aligned labels)
and reports the **real** test-set accuracy (2024-12 → today, data the model never saw).

**Before running:** in Google Drive create the folder `MyDrive/FinTrack/` and upload into it:
* the folder `revised_event_dataset/` containing **`train.parquet`, `validation.parquet`, `test.parquet`,
  `feature_columns.json`, `target_columns.json`** (the big `events.parquet` / `events.csv` are NOT needed)
* `train_xgboost_v3.py`

Then: **Runtime → Change runtime type → T4 GPU → Save**, and run the cells top to bottom (Shift+Enter).

> If you ran an older version of this notebook that upgraded `pyarrow`, first do
> **Runtime → Disconnect and delete runtime**, then start again from cell 1."""),
    (CODE, "# 1) Check the GPU (should list a Tesla T4). CPU also works, just slower.\n!nvidia-smi -L || echo 'No GPU - training will run on CPU'"),
    (CODE, "# 2) Mount Google Drive (a pop-up asks you to allow access)\nfrom google.colab import drive\ndrive.mount('/content/drive')"),
    (CODE, """# 3) Libraries — use Colab's pre-installed pandas / pyarrow / scikit-learn.
#    Do NOT run `pip install -U pyarrow`: Colab's RAPIDS (cudf) needs pyarrow<24 and pip then shows
#    "cudf-cu13 ... requires pyarrow<24 ... incompatible". Only xgboost is installed, and only if too old.
import importlib, subprocess, sys
def ver(m):
    try:
        return importlib.import_module(m).__version__
    except Exception:
        return None
xv = ver('xgboost')
if xv is None or int(xv.split('.')[0]) < 2:
    subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', 'xgboost>=2.1,<4'], check=True)
    print('xgboost installed -> Runtime > Restart session, then continue from cell 2')
for m in ['xgboost', 'sklearn', 'pandas', 'numpy', 'pyarrow', 'scipy', 'joblib']:
    print(f'{m:8s}', ver(m))
import pyarrow
assert int(pyarrow.__version__.split('.')[0]) < 24 or ver('cudf') is None, \\
    'pyarrow was upgraded by an old notebook run: Runtime > Disconnect and delete runtime, then rerun from cell 1'
print('\\nLibraries OK')"""),
    (CODE, """# 4) Paths — change BASE if you used a different Drive folder
import os, json
BASE = '/content/drive/MyDrive/FinTrack'
DATA = f'{BASE}/revised_event_dataset'
OUT  = f'{BASE}/xgboost_model_v3'          # NEW folder: your deployed models are never overwritten
need = [f'{DATA}/{f}' for f in ['train.parquet', 'validation.parquet', 'test.parquet',
                                'feature_columns.json', 'target_columns.json']] + [f'{BASE}/train_xgboost_v3.py']
missing = [p for p in need if not os.path.exists(p)]
for p in need:
    print(('MISSING ' if p in missing else 'OK      ') + p.replace(BASE + '/', ''))
assert not missing, 'Upload the missing files to Google Drive (see the instructions at the top), then rerun this cell.'
if BASE not in sys.path:
    sys.path.insert(0, BASE)"""),
    (CODE, """# 5) Look at the data before training (also proves the parquet files are readable)
import pandas as pd
def load(name):
    try:
        return pd.read_parquet(f'{DATA}/{name}.parquet')
    except Exception as e:                      # fallback reader for an incomplete upload / odd metadata
        print(f'pandas could not read {name}.parquet ({e}); trying pyarrow directly')
        import pyarrow.parquet as pq
        return pq.read_table(f'{DATA}/{name}.parquet').to_pandas()
tr, va, te = load('train'), load('validation'), load('test')
for n, d in [('train', tr), ('validation', va), ('test', te)]:
    print(f"{n:10s} {len(d):>8,} rows  {d.published_at_utc.min()} -> {d.published_at_utc.max()}")
    print('   direction_3h %:', (d.direction_3h.value_counts(normalize=True) * 100).round(1).to_dict())
del tr, va                                      # free RAM for training
te[['published_at_utc', 'title', 'publisher_key', 'finbert_sentiment', 'forward_return_180m_pct', 'direction_3h']].tail(10)"""),
    (CODE, """# 6) TRAIN (about 15-40 min on a T4 GPU; longer on CPU). Prints validation + test metrics for every model.
#    Keep this browser tab open: Colab disconnects idle/closed sessions. Output is saved to Drive at the end.
import subprocess, sys
p = subprocess.Popen([sys.executable, '-u', f'{BASE}/train_xgboost_v3.py', '--data', DATA, '--out', OUT],
                     cwd=BASE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
for line in p.stdout:
    print(line, end='')
assert p.wait() == 0, f'Training failed (exit code {p.returncode}) - read the error above.'
print('\\nTraining finished.')"""),
    (MD, """## 7) Real accuracy on the held-out TEST set

The numbers below are **recomputed here from the saved models** on the test split (2024-12 → today), which
was never used for training or early stopping. Nothing is rounded up or hand-entered.

How to read them:
* **direction_3h** (Bearish / Neutral / Bullish, ±1 % in 3 h): about 75 % of real 3-hour windows are *Neutral*, so
  "always Neutral" already scores ~75 %. Compare with the **majority baseline** and look at **balanced accuracy**
  (average recall of the three classes; random = 33 %).
* **updown_3h**: when BTC *did* move ≥ 1 %, did the model get **up vs down** right? Random = 50 %.
* **Accuracy vs confidence**: the model is allowed to only act when it is confident. The table shows the real
  accuracy on those events and what share of events (coverage) that is."""),
    (CODE, """# 7) Honest accuracy report (recomputed from the saved models on the TEST split)
import numpy as np, joblib, xgboost as xgb, importlib
from sklearn.metrics import accuracy_score, balanced_accuracy_score, confusion_matrix, roc_auc_score
import train_xgboost_v3 as T                    # needed to load the saved feature pipeline
meta = json.load(open(f'{OUT}/model_metadata_v3.json'))
fp = joblib.load(f'{OUT}/feature_pipeline_v3.joblib')
te = te[te.direction_3h.notna() & te.impact_3h.notna() & te.forward_return_180m_pct.notna()]
X = fp.transform(te)
def clf(name):
    m = xgb.XGBClassifier(); m.load_model(f'{OUT}/xgb_v3_{name}.json'); return m

DIR = ['BEARISH', 'NEUTRAL', 'BULLISH']
y = te.direction_3h.map({k: i for i, k in enumerate(DIR)}).to_numpy()
P = clf('direction_3h').predict_proba(X); pred = P.argmax(1); conf = P.max(1)
moved = y != 1
yu = (y[moved] == 2).astype(int)
Pu = clf('updown_3h').predict_proba(X[moved])[:, 1]; predu = (Pu >= 0.5).astype(int); confu = np.maximum(Pu, 1 - Pu)

rows = [
  ['direction_3h (3 classes)', accuracy_score(y, pred), np.bincount(y).max() / len(y), balanced_accuracy_score(y, pred),
   roc_auc_score(y, P, multi_class='ovr'), len(y)],
  ['updown_3h (up vs down, moves ≥1%)', accuracy_score(yu, predu), max(yu.mean(), 1 - yu.mean()),
   balanced_accuracy_score(yu, predu), roc_auc_score(yu, Pu), len(yu)],
]
summary = pd.DataFrame(rows, columns=['model', 'accuracy', 'majority_baseline', 'balanced_accuracy', 'AUC', 'test_events'])
for c in ['accuracy', 'majority_baseline', 'balanced_accuracy']:
    summary[c] = (summary[c] * 100).round(2).astype(str) + ' %'
summary['AUC'] = summary['AUC'].round(3)
display(summary)

def coverage(conf_, ok, steps):
    out = []
    for t in steps:
        k = conf_ >= t
        if k.sum() >= 30:
            out.append({'min_confidence': t, 'accuracy_%': round(100 * ok[k].mean(), 2),
                        'coverage_%': round(100 * k.mean(), 2), 'events': int(k.sum())})
    return pd.DataFrame(out)

sig = pred != 1                                  # the model predicted Bullish or Bearish
print('\\ndirection_3h — accuracy when the model is at least this confident (all predictions):')
display(coverage(conf, pred == y, [0, .4, .5, .6, .7, .8, .9]))
print('direction_3h — only Bullish/Bearish calls (the signals a user would trade on):')
display(coverage(conf[sig], (pred == y)[sig], [0, .4, .5, .6, .7, .8]))
print('updown_3h — up vs down accuracy by confidence:')
cu = coverage(confu, predu == yu, [.5, .55, .6, .65, .7, .75, .8, .85, .9])
display(cu)

print('Confusion matrix direction_3h (rows = actual, cols = predicted):')
display(pd.DataFrame(confusion_matrix(y, pred, labels=[0, 1, 2]), index=DIR, columns=DIR))

hit = cu[cu['accuracy_%'] >= 70]
print('\\n=== PLAIN-LANGUAGE RESULT (real numbers) ===')
print(f"• 3-class direction accuracy: {summary.accuracy[0]} vs {summary.majority_baseline[0]} for always-Neutral; "
      f"balanced accuracy {summary.balanced_accuracy[0]} (random 33.3 %).")
print(f"• Up/down accuracy when BTC moved: {summary.accuracy[1]} (random 50 %).")
if len(hit):
    h = hit.iloc[0]
    print(f"• Up/down accuracy reaches {h['accuracy_%']} % when the model's confidence ≥ {h['min_confidence']:.2f}, "
          f"which covers {h['coverage_%']} % of the moves ({h['events']} test events).")
else:
    print('• Up/down accuracy does not reach 70 % at any confidence level with ≥ 30 test events.')
print('Short-term BTC moves are mostly noise, so honest news-only models are expected to sit well below 100 %.')"""),
    (CODE, """# 8) Download the trained model folder as a zip (also stays in Drive under MyDrive/FinTrack/xgboost_model_v3)
import shutil
zip_path = shutil.make_archive(f'{BASE}/xgboost_model_v3', 'zip', BASE, 'xgboost_model_v3')
print('zip:', zip_path, round(os.path.getsize(zip_path) / 1e6, 1), 'MB')
print('library versions used (put these in data_pipeline/requirements.txt):', meta.get('library_versions'))
from google.colab import files
files.download(zip_path)"""),
    (MD, """## Optional — continuous learning from live news

Upload `continuous_learning.py`, `build_revised_dataset.py`, `config.py`, `download.py`, `prices.py`,
`sources.py`, `text.py`, `finbert_scorer.py`, `readme.py` to `MyDrive/FinTrack/` too, and add your
MongoDB connection string as a Colab secret named `MONGODB_URI` (key icon in the left sidebar,
enable "Notebook access"). Run the cell below every few hours (or schedule the script on your PC)."""),
    (CODE, """from google.colab import userdata
os.environ['MONGODB_URI'] = userdata.get('MONGODB_URI')
import subprocess, sys
subprocess.run([sys.executable, '-m', 'pip', 'install', '-q', 'pymongo'], check=True)
r = subprocess.run([sys.executable, '-u', f'{BASE}/continuous_learning.py', 'all', '--state', f'{BASE}/live_learning',
                    '--dataset', DATA, '--champion', OUT], cwd=BASE)
print('exit code', r.returncode)"""),
]

nb = {"nbformat": 4, "nbformat_minor": 5,
      "metadata": {"accelerator": "GPU", "colab": {"provenance": []},
                   "kernelspec": {"name": "python3", "display_name": "Python 3"}},
      "cells": [{"cell_type": t, "metadata": {}, "source": s.splitlines(keepends=True),
                 **({"outputs": [], "execution_count": None} if t == CODE else {})} for t, s in cells]}
out = Path(__file__).with_name("FinTrack_XGBoost_v3_Training.ipynb")
out.write_text(json.dumps(nb, indent=1), encoding="utf-8")
print(out)
