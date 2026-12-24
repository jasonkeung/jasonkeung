# Personal inference endpoint

Dashboard: https://jasonkeung.com/inference

Base URL: `https://api.jasonkeung.com/inference/v1`

Sign in to the dashboard with `jason.keungg@gmail.com`. Use **Create key** to
issue a personal key and save the displayed secret once. Only this Google account
can manage keys. Inference keys cannot manage the service.

## Connect ChatGPT

From the dummi checkout on your own Mac or Ubuntu computer, with the backend
virtual environment installed and `ssh vps` working:

```bash
backend/.venv/bin/python scripts/inference-login.py
```

This opens the official **Continue with ChatGPT** flow locally and securely
transfers credentials to the server. Use Jason's verified ChatGPT account and
enable ChatGPT plan usage in consent. The local callback uses `127.0.0.1` on an
available port. No client secret, paid API key or existing Codex login is used.
Refresh the dashboard afterward. The VPS handles later refreshes.

For a pre-deployment local sign-in, use `--local-only`. After the service is
deployed, transfer that session with:

```bash
backend/.venv/bin/python scripts/inference-login.py upload
```

A failed transfer retains `~/.config/jason-inference/pending-credentials.json`
with owner-only permissions. Retry `upload`; do not print or attach that file.
If its ID token has expired, disconnect this app in ChatGPT settings, delete only
that pending file, and rerun sign-in. Non-token registration metadata remains so
the helper can reuse the issued client ID. A nondefault SSH alias or Compose path
can be specified with `--ssh` and `--compose-file`.

## Use the Responses API

Configure your OpenAI client with the base URL above and your generated key.
Get available model IDs from `GET /models`. For example, using a recent OpenAI
Python SDK with your key in `JASON_INFERENCE_KEY`:

```python
import os
from openai import OpenAI

client = OpenAI(
    api_key=os.environ["JASON_INFERENCE_KEY"],
    base_url="https://api.jasonkeung.com/inference/v1",
    max_retries=0,
)
model = client.models.list().data[0].id
completed = False
with client.responses.create(
    model=model,
    input=[{"role": "user", "content": "Hello!"}],
    store=False,
    stream=True,
) as events:
    for event in events:
        if event.type == "response.output_text.delta":
            print(event.delta, end="", flush=True)
        elif event.type == "response.completed":
            completed = True
        elif event.type in {"response.failed", "response.incomplete", "error"}:
            raise RuntimeError("Inference did not complete; inspect the event error code.")
if not completed:
    raise RuntimeError("Stream ended before completion.")
```

Requests must use `store: false`, `stream: true`, and an `input` array. Send full
history; `previous_response_id` and Chat Completions are unsupported. Function and
custom tools belong in namespaces or `additional_tools` items. Images/files are
accepted when supported by the selected model; audio/video and hosted file search,
Code Interpreter, computer use, MCP, tool search and image generation are not.
The direct route also rejects sampling fields such as `temperature` and `top_p`
and `max_output_tokens`; see the linked official preview limitations in TECH.md.

Each body is limited to 4 MiB and the server permits four open inference streams.
Requests use your ChatGPT plan allowance and never fall back to a paid API key.
Manage app limits at https://chatgpt.com/settings/usage. A 429 or late
`subscription_sharing_usage_limit_exceeded` event means pause usage; no reset time
is inferred. A temporary 503 preserves the connection. Reconnect after a terminal
refresh/revocation error. An upstream 403 needs its policy/eligibility error
resolved; repeated OAuth is not a general fix.

## Operations and evidence

The named Docker volume `inference_data` preserves keys, host identity and tokens
across backend replacement. Do not remove it during deploy/rollback. State is
protected by owner-only filesystem permissions. Root on the VPS can read it;
backup access must be restricted accordingly.

The 2026-11-17 direct account preflight returned a catalog of 10 visible models;
`gpt-6.2-sol` returned `proxy-ready` with a confirmed `response.completed` event.
This proves the account's direct subscription route worked at that time. It is
separate from post-deployment proxy validation and from any RL evaluation.

### Deployed 2026-11-17

- Dashboard and owner Google login were checked in the browser; ChatGPT shows
  connected for the correct account.
- Public `/models` returned HTTP 200 with 10 visible models. Public `/responses`
  returned HTTP 200, `response.completed`, and exactly `proxy-ready` using
  `gpt-6.2-sol` through a temporary generated key.
- Recreating the backend preserved both connection and generated key. Missing and
  revoked keys returned HTTP 401. All three temporary verification keys were
  revoked and their test records removed; no permanent user key was created.
- Twenty backend tests passed locally and inside the actual Ubuntu/Python 3.12
  image. Eleven focused frontend/inference/admin/nginx tests and the production
  frontend build passed. Lint has no errors and eleven unrelated existing warnings.
- Initial proxy smoke caught missing upstream Content-Type on an otherwise valid
  event stream. A bounded SSE prefix check now handles that case; regression
  tests also reject JSON and empty bodies without a declared stream type.
- Refresh serialization/rotation and terminal/transient failures were tested with
  controlled responses; a live token-expiry rotation has not been forced.

Both production components were based on deployed revision
`3fd5a41141cdf9cb567d721bd4d972ac9da9cc91` plus this feature only, retaining newer
workout fixes and the existing World2 volume. Unrelated local RL changes were
not shipped. Current images are `jasonkeung/dummi-backend:inference-20261117`
and `jasonkeung/dummi-frontend:inference-20261117`. Compose retains
`BACKEND_TAG`/`FRONTEND_TAG` overrides and defaults to this release.

Source is **uncommitted and unpushed**. The ordinary deployment workflow can
replace these images with repository code lacking this feature until the scoped
changes are committed and integrated. Preserve the volume during that process.

Reproducible source/artifacts on the implementation computer:

- `/tmp/dummi-inference-release-20261117`: clean deployed-revision source with
  only inference changes, built frontend and release manifest.
- `/tmp/dummi-inference-source-20261117`: tracked patch, new source archive,
  decision-log entry and instructions. The tracked patch is against local HEAD
  `4c67a1bee40812f4e8724839cb5e65238eb3325a`; production already had the World2 bind.

The VPS retains `/root/inference-release-20261117` with build context and image
metadata. The exact prior Compose file is backed up at
`/root/inference-release-20261117/docker-compose.vps.before.yml`. Previous images
have the tag `inference-base-20261117` in each component repository. To roll back
from an administrative shell on the VPS:

```bash
sudo cp /root/inference-release-20261117/docker-compose.vps.before.yml /root/docker-compose.vps.yml
sudo env BACKEND_TAG=inference-base-20261117 FRONTEND_TAG=inference-base-20261117 docker compose -f /root/docker-compose.vps.yml up -d --no-deps backend frontend
```

Check `/health` afterward. This removes the inference routes from service but
retains the named `root_inference_data` volume and its credentials. Do not delete
that volume unless intentionally destroying the connection and keys.
