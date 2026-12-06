"""
Lightweight FinBERT inference for servers without PyTorch (Render, GitHub Actions).

The fine-tuned model (nlp_engine/finbert_finetuned/best_model) was exported to ONNX and
quantized to int8. On 1,000 real test headlines it gives the same label as the original
model 98.4 % of the time (mean probability difference 0.011), uses ~150 MB RAM and
needs only `onnxruntime` + `tokenizers`.

GitHub rejects files over 100 MB, so the 110 MB model is stored as two parts
(finbert_onnx/finbert_int8.onnx.part0/.part1) and joined on first use.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.getenv("FINBERT_ONNX_DIR", os.path.join(HERE, "finbert_onnx"))
MODEL_FILE = os.path.join(MODEL_DIR, "finbert_int8.onnx")

_lock = threading.Lock()
_state = {"loaded": False, "session": None, "tokenizer": None, "labels": None, "error": None}


def _manifest() -> dict:
    with open(os.path.join(MODEL_DIR, "manifest.json"), encoding="utf-8") as f:
        return json.load(f)


def _ensure_model_file(man: dict) -> str:
    """Join the parts into one .onnx file (next to them, or in /tmp if read-only)."""
    for target in (MODEL_FILE, os.path.join(os.getenv("TMPDIR", "/tmp"), "finbert_int8.onnx")):
        if os.path.exists(target) and os.path.getsize(target) == man["size"]:
            return target
        try:
            h = hashlib.sha256()
            tmp = target + ".partial"
            with open(tmp, "wb") as out:
                for part in man["parts"]:
                    with open(os.path.join(MODEL_DIR, part), "rb") as f:
                        for chunk in iter(lambda: f.read(1 << 20), b""):
                            h.update(chunk)
                            out.write(chunk)
            if h.hexdigest() != man["sha256"]:
                os.remove(tmp)
                raise ValueError("FinBERT ONNX parts are corrupted (sha256 mismatch)")
            os.replace(tmp, target)
            return target
        except OSError:
            continue
    raise OSError("could not write the joined FinBERT ONNX model")


def available() -> bool:
    return os.path.exists(os.path.join(MODEL_DIR, "manifest.json"))


def _load() -> bool:
    if _state["loaded"]:
        return _state["error"] is None
    with _lock:
        if _state["loaded"]:
            return _state["error"] is None
        try:
            import onnxruntime as ort
            from tokenizers import Tokenizer

            man = _manifest()
            path = _ensure_model_file(man)
            so = ort.SessionOptions()
            so.intra_op_num_threads = int(os.getenv("FINBERT_ONNX_THREADS", "1"))
            so.inter_op_num_threads = 1
            so.enable_cpu_mem_arena = False      # keeps RAM low on 512 MB servers
            so.enable_mem_pattern = False
            so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
            _state["session"] = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])
            tok = Tokenizer.from_file(os.path.join(MODEL_DIR, "tokenizer.json"))
            tok.enable_truncation(man.get("max_length", 128))
            tok.enable_padding(pad_id=man.get("pad_id", 0), pad_token=man.get("pad_token", "[PAD]"))
            _state["tokenizer"] = tok
            _state["labels"] = {int(k): v for k, v in man["id2label"].items()}
            print("FinBERT (ONNX int8) loaded")
        except Exception as e:
            _state["error"] = f"{type(e).__name__}: {e}"
            print(f"FinBERT ONNX unavailable: {_state['error']}")
        _state["loaded"] = True
        return _state["error"] is None


def predict_probabilities(texts: list[str], batch_size: int = 16) -> list[dict] | None:
    """[{'positive': p, 'negative': p, 'neutral': p}, ...] or None if the model can't run."""
    if not texts or not available() or not _load():
        return None
    import numpy as np

    sess, tok, labels = _state["session"], _state["tokenizer"], _state["labels"]
    out = []
    for i in range(0, len(texts), batch_size):
        enc = tok.encode_batch([t or "" for t in texts[i:i + batch_size]])
        feeds = {"input_ids": np.array([e.ids for e in enc], dtype=np.int64),
                 "attention_mask": np.array([e.attention_mask for e in enc], dtype=np.int64),
                 "token_type_ids": np.array([e.type_ids for e in enc], dtype=np.int64)}
        logits = sess.run(["logits"], feeds)[0]
        p = np.exp(logits - logits.max(1, keepdims=True))
        p /= p.sum(1, keepdims=True)
        out += [{labels[j]: float(row[j]) for j in range(row.shape[0])} for row in p]
    return out
