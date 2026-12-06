"""FinTrack FinBERT API for a Hugging Face Docker Space (same responses as nlp_engine/inference_api.py)."""
import os
from typing import List

import torch
import torch.nn.functional as F
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel
from transformers import AutoModelForSequenceClassification, AutoTokenizer

from nlp_processor import build_structured_analysis, clean_text

HERE = os.path.dirname(os.path.abspath(__file__))
LOCAL_MODEL = os.path.join(HERE, "model")
if os.path.exists(os.path.join(LOCAL_MODEL, "config.json")):
    MODEL_SOURCE = LOCAL_MODEL                      # model files in ./model/
elif os.path.exists(os.path.join(HERE, "config.json")):
    MODEL_SOURCE = HERE                             # model files uploaded next to app.py
else:
    MODEL_SOURCE = os.getenv("FINBERT_MODEL_REPO")
if not MODEL_SOURCE:
    raise RuntimeError("Upload the fine-tuned model files (config.json, model.safetensors, ...) next to app.py or into ./model/.")

token = os.getenv("HF_TOKEN")  # only needed for a private model repo
tokenizer = AutoTokenizer.from_pretrained(MODEL_SOURCE, token=token)
model = AutoModelForSequenceClassification.from_pretrained(MODEL_SOURCE, token=token).eval()
torch.set_num_threads(max(1, os.cpu_count() or 1))
# label order comes from the fine-tuned model's own config (0 positive, 1 negative, 2 neutral)
ID2LABEL = {int(k): v.lower() for k, v in model.config.id2label.items()}
assert set(ID2LABEL.values()) == {"positive", "negative", "neutral"}, ID2LABEL

app = FastAPI(title="FinTrack FinBERT API", version="1.1.0")
API_KEY = os.getenv("FINBERT_API_KEY")


def check_key(x_api_key: str | None = Header(default=None)):
    if API_KEY and x_api_key != API_KEY:
        raise HTTPException(status_code=401, detail="Invalid API key")


class PredictRequest(BaseModel):
    text: str


class BatchPredictRequest(BaseModel):
    texts: List[str]


def score(texts: List[str]) -> List[dict]:
    cleaned = [clean_text(t) or t for t in texts]
    inputs = tokenizer(cleaned, return_tensors="pt", truncation=True, padding=True, max_length=128)
    with torch.no_grad():
        probs = F.softmax(model(**inputs).logits, dim=1)
    out = []
    for text, p in zip(texts, probs):
        d = {ID2LABEL[i]: float(p[i]) for i in range(p.shape[0])}
        label = max(d, key=d.get)
        out.append(build_structured_analysis(text, label, d[label], d))
    return out


@app.get("/health")
def health():
    return {"status": "online", "model": "fine-tuned" if MODEL_SOURCE in (LOCAL_MODEL, HERE) else MODEL_SOURCE, "labels": ID2LABEL}


@app.post("/predict", dependencies=[Depends(check_key)])
def predict(req: PredictRequest):
    if not req.text or len(req.text.strip()) < 5:
        raise HTTPException(status_code=400, detail="Input text must be at least 5 characters long.")
    return score([req.text])[0]


@app.post("/predict/batch", dependencies=[Depends(check_key)])
def predict_batch(req: BatchPredictRequest):
    texts = [t if isinstance(t, str) else "" for t in req.texts][:64]
    return score(texts) if texts else []
