---
title: FinTrack FinBERT
emoji: 📈
colorFrom: yellow
colorTo: gray
sdk: docker
app_port: 7860
pinned: false
---

# FinTrack FinBERT sentiment API

Serves FinTrack's fine-tuned FinBERT (`nlp_engine/finbert_finetuned/best_model`) so the Render
pipeline gets real sentiment probabilities instead of the keyword fallback.

Endpoints: `GET /health`, `POST /predict {"text": "..."}`, `POST /predict/batch {"texts": [...]}`.

Model files are loaded from the Space's main folder or `./model/` (upload `config.json`, `model.safetensors`,
`tokenizer_config.json`, `special_tokens_map.json`, `vocab.txt` there), or from a Hugging Face
model repo named in the `FINBERT_MODEL_REPO` variable.
Optional secret `FINBERT_API_KEY`: when set, requests must send header `X-API-Key: <key>`.
