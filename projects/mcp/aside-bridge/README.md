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
| `ASIDE_BRIDGE_MAX_CONCURRENT` | `4`, range 1–4 |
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

## Personal MCP tools

Use the current Aside CLI with the default MCP server. The bridge starts persistent
`aside mcp` processes on demand. Four job workers run independently by default.
Queued turns for one session run in order. Use `queue` and `steer` for live
control since these issue CLI commands immediately, outside the job queue.

| Executor tool | Authenticated bridge request | Input and output |
| --- | --- | --- |
| `exec` | POST /jobs | Accepts `prompt`, `agent`, `title`, `session_title`, and either `profile_id` for a new task or `session_id` to continue. Returns the existing job format. |
| `browser_profiles` | POST /browser_profiles | Send an empty object to discover profile IDs. |
| `repl` | POST /repl | Send `code` and optional `profile_id`, `agent`, `title`, or `session_title`. |
| `memory_search` | POST /memory_search | Supply 1–3 strings in `queries` and optionally `max_results` (1–10). |
| `list_sessions` | POST /sessions/list | Optional `limit` (1–200, default 20) and nonnegative `offset`. |
| `queue`, `steer` | POST /sessions/{session_id}/queue or /steer | Send a `prompt`. Returns the CLI receipt. Check `inspect` for the latest answer. |

Poll `status` with the job ID until completed and check `outcome`. A session ID
may first appear on completion. For a running job, use `list_sessions` to find
the session by title. The original `resume`, `inspect`, `stop`, and `health`
tools remain available. The CLI handles explicit timeouts, account selection,
effort, incognito, and approved full-access starts. The legacy `profile` alias
is accepted. Omit start options when continuing an existing session.

Profile discovery, memory search and REPL return the original MCP content blocks
(including images) and any tool error flag. The REPL is one serialized, persistent
browser workspace for the personal bridge. Do not share it across users. Use
`console.log` for output, `display` for images, and `closeTab` for tabs you opened.
Switching profiles, idle shutdown or a bridge restart can discard variables and tabs.
The bridge never retries a lost call automatically. Check browser state before retrying.

The bearer credential grants access to signed-in browser pages, memory, and the
browser JavaScript sandbox. Restrict it to trusted personal clients. Keep native
computer use separate. No generic command execution endpoint is exposed.

To upgrade an existing Windows installation, back up the installed Python file,
check that the queue is idle and stop the AsideBridge task. Replace only
`%LOCALAPPDATA%\aside-bridge\aside_bridge.py` with the reviewed version and
start the task again. Verify authenticated health before deploying the Executor
app. Leave the protected environment file and runner in place to preserve the
connection. A service restart clears in-memory job history.
