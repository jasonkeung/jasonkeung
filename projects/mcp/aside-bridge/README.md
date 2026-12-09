# Aside Bridge

Run the Aside CLI on a Windows machine and connect to it from Executor over a private network. The bridge uses Python 3.11+ and the standard library.

## Windows setup

1. Install Python and add it to PATH. In Aside, install the CLI from **Settings → Developer**. Open a new PowerShell window and check `aside --version`.
2. Run `./install-windows.ps1`. The installer registers and starts the `AsideBridge` scheduled task and prints the bridge token after checking health. For remote access, run the firewall command printed by the installer if PowerShell was launched without elevation. Keep the port reachable only over a trusted private network.
3. Deploy the adjacent Executor app from `../executor-apps/aside-browser` with Executor `2.0.0-beta.83`. Connect the app-scoped **Aside Bridge** account using the host's private network URL on port 8787 and the printed token.

The installer also works when fetched from the repository's raw GitHub URL and evaluated with `irm … | iex`. It stores the token in `%LOCALAPPDATA%\aside-bridge\bridge.env` with access restricted to the installing user. Pass `-Token` when running the downloaded script to supply your own token.

## Configuration

Set these environment variables before starting `python aside_bridge.py` directly.

| Variable | Default |
| --- | --- |
| `ASIDE_BRIDGE_TOKEN` | Required, at least 16 characters |
| `ASIDE_BRIDGE_HOST` | `0.0.0.0` |
| `ASIDE_BRIDGE_PORT` | `8787` |
| `ASIDE_BRIDGE_BIN` | `aside` |
| `ASIDE_BRIDGE_MAX_CONCURRENT` | `1`, range 1–4 |
| `ASIDE_BRIDGE_ALLOW_FULL_ACCESS` | `false`; only `true` or `1` enables full access |

All requests need an `Authorization: Bearer <token>` header. The URL uses plain HTTP by default, so send requests over a private, encrypted network such as Tailscale.

## API

| Method and path | Behavior |
| --- | --- |
| `GET /health` | Check the CLI version and queue metrics |
| `POST /jobs` | Submit a prompt with optional `wait_seconds`, `effort`, `permission`, `incognito`, `account`, `profile`, and `timeout` |
| `GET /jobs/{job_id}` | Poll a queued or running job, or retrieve its result |
| `POST /sessions/{session_id}/resume` | Submit a follow-up `prompt` with optional `wait_seconds` and `timeout` |
| `POST /sessions/{session_id}/stop` | Stop a session immediately |
| `GET /sessions/{session_id}` | Inspect a session and its latest answer |

Submissions wait up to `wait_seconds` (default 45, clamped to 0–120) and return HTTP 202 with a job ID while pending, or HTTP 200 with the result once complete. `timeout` controls how long the CLI waits for Aside and accepts values such as `30s` or `5m`. Job history is in memory and retains the latest 200 completed jobs.

New sessions default to Guard. The installed Aside CLI rejects `read-only`, so the bridge returns HTTP 400 for that mode. Executor requests approval for full-access starts when the bridge permits them. Resuming a session uses its existing permissions.
