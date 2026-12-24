# Personal Inference Gateway

Standalone FastAPI service that routes personal API keys (`jk_inf_*`) through a ChatGPT subscription using OpenAI's official [Sign in with ChatGPT — Token Sharing for Open-Source & Locally Hosted Apps](https://developers.openai.com/siwc/token-sharing-open-source) protocol.

- **Base URL:** `https://api.jasonkeung.com/inference/v1`
- **Dashboard:** `https://jasonkeung.com/inference`
- **Docs:** [docs/inference-proxy.md](../../docs/inference-proxy.md)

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
