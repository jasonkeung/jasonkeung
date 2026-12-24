# Personal Inference Gateway

Standalone FastAPI service that routes personal API keys (`jk_inf_*`) through:

- **OpenAI (`/v1/responses`)** via a ChatGPT subscription using OpenAI's official [Sign in with ChatGPT — Token Sharing for Open-Source & Locally Hosted Apps](https://developers.openai.com/siwc/token-sharing-open-source) protocol.
- **Gemini (`/v1/chat/completions`)** via `GEMINI_API_KEY` (e.g., backed by monthly Google AI Pro/Ultra Gemini API credits) proxied to Google's OpenAI-compatible endpoint for Gemini 4+ and Helium models (`gemini-4-neon`, `gemini-helium`, etc.).

- **Base URL:** `https://api.jasonkeung.com/inference/v1`
- **Dashboard:** `https://jasonkeung.com/inference`
- **Docs:** [docs/inference-proxy.md](../../docs/inference-proxy.md)

## Configure Gemini (`gemini-4-neon` / `gemini-helium` in Warp BYOLLM)

Set `GEMINI_API_KEY` in the inference service runtime environment (in Coolify, keep `is_buildtime: false` and `is_runtime: true`). Then add a custom OpenAI-compatible endpoint in Warp with:

- **Base URL:** `https://api.jasonkeung.com/inference/v1`
- **API Key:** your `jk_inf_*` key
- **Model ID:** `gemini-4-neon` or `gemini-helium`

## Connect or refresh ChatGPT OAuth

```bash
python3 -m venv projects/inference/.venv
projects/inference/.venv/bin/pip install -r projects/inference/requirements.txt
projects/inference/.venv/bin/python projects/inference/scripts/inference-login.py
```

## Run tests

```bash
cd projects/inference
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/pytest
```
