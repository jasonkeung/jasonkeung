# Aside Browser MCP Bridge Plan (Executor + Cozy Commons)

## Goal

Give personal agents (Antigravity / T3 Code, Claude Code, Codex, Boat sandboxes) — and later Cozy Commons community agents — delegated, residential-IP browser automation via **Aside Browser** running on a single always-on Windows VM (`aside-windows-vm` on `Jason Home PC`) at **$0/month** (using Aside's free local CLI instead of the $20/mo Remote Control plan).

At the same time, front personal agents with a **self-hosted [Executor](https://executor.sh)** (`UsefulSoftwareCo/executor`, MIT) gateway so that:
- Custom Aside tools, wrapper logic, and approval policies live in a small TypeScript Executor app directly talking to `aside-bridge` (no extra custom MCP server hop needed for personal use).
- One single-owner process holds all upstream OAuth grants (`cozycommons`, `jasonkeung`, and future third-party MCPs), permanently fixing Antigravity's multi-process rotating-refresh-token wipe (`invalid_grant` across concurrent `antigravity acp` threads and `agy` CLI).

### Why this approach

- **Residential IP + real browser:** Traffic exits from `Jason Home PC`'s home residential IP rather than a datacenter VM.
- **Portable, persistent sessions & Guard:** Agents delegate multi-step browsing to Aside (clean main-thread context, persistent cookies/logins, Guard confirmation prompts) without every sandbox needing its own browser setup or Tailscale access.
- **Custom policies & logic without modifying upstream servers:** Executor apps are versioned TypeScript (`defineApp`) with `withApproval` / `withApprovals` predicates and elicitation (`model`, `browser`, `native`, `automatic`), letting us gate logged-in profiles, enforce defaults/guardrails, and filter responses in one place.
- **Single OAuth owner across all harnesses:** All local/remote agent harnesses authenticate to Executor with a **static Bearer PAT** (`Authorization: Bearer <pat>`), eliminating per-harness OAuth setup and multi-process token races.
- **Shared bridge for Cozy Commons later:** `aside-bridge` is a thin authenticated HTTP queue over Tailscale, so both the personal Executor app and `https://api.cozycommons.dev/mcp` (for community members) can target the exact same bridge.

---

## Current State (Already Deployed)

- **Host:** `Jason Home PC` (Ubuntu 22.04, Tailscale IP `100.116.62.108`, managed via Cozy Commons Coolify `https://admin.cozycommons.dev`, server UUID `ozv9gljctfolwbmoq0dnv8kq`).
- **Windows VM:** Coolify service `aside-windows-vm` (`7c1qldgpyjlxui6ydrngohem`) in project `Dummi` → `production`.
  - Image: `dockurr/windows:latest` (`VERSION=11`, `4` vCPU, `8G` RAM, `64G` persistent `windows-storage` volume, `/dev/kvm` enabled).
  - Tailscale-only ports: `100.116.62.108:8006` (noVNC), `100.116.62.108:3389` (RDP).
  - OEM post-install hook disables Windows sleep/hibernate/monitor timeout and downloads Aside Browser.
  - Aside Browser is installed and signed in on the Windows VM.

---

## Target Architecture

```text
Personal Agents (Antigravity / T3 Code / Claude Code / Codex / Boat)
   │  Streamable HTTP + static Bearer PAT (no client-side OAuth)
   ▼
Self-Hosted Executor (Production VPS — Coolify, ghcr.io/usefulsoftwareco/executor-selfhost)
   ├─ App: aside-browser ──► Custom TS app (policies, approvals, job polling)
   ├─ App: cozycommons   ──► mcpRouter(https://api.cozycommons.dev/mcp)
   ├─ App: jasonkeung    ──► mcpRouter(https://mcp.jasonkeung.com/)
   └─ Future 3rd-party MCPs / OpenAPI / custom APIs (single OAuth owner)
   │
   │  HTTP over Tailscale (http://100.116.62.108:8787) + ASIDE_BRIDGE_TOKEN
   ▼
aside-bridge (tiny local HTTP server on aside-windows-vm)  ◄── (Phase 2) Cozy Commons Backend & MCP
   │  queues jobs (max_concurrent=1..2), runs allowlisted `aside` CLI     (api.cozycommons.dev/mcp:
   ▼                                                                       user_id → profile mapping)
Aside Browser (Windows 11 VM, residential IP, persistent profiles + Guard)
```

`Production VPS` already reaches `Jason Home PC` over Tailscale (`100.116.62.108`), so hosting Executor on `Production VPS` gives every personal harness one HTTPS `/mcp` endpoint with zero public exposure of `aside-bridge`.

### Why Executor Fixes Antigravity MCP Auth Expiry

- Antigravity already refreshes expired OAuth access tokens automatically, but every T3 Code Antigravity thread spawns a separate `antigravity acp` process (alongside any `agy` CLI process), all reading the same symlinked `mcp_oauth_tokens.json` into memory.
- Both `cozycommons` and `jasonkeung` rotate refresh tokens on refresh. When Process A refreshes `R1 → R2`, Process B still holds `R1` in memory, hits `oauth2: "invalid_grant" "refresh token does not exist"`, and Antigravity wipes the token entry from `mcp_oauth_tokens.json`.
- Moving OAuth into **one** self-hosted Executor instance makes Executor the sole token owner; Antigravity (`~/.gemini/config/mcp_config.json`), Claude, and Codex connect to Executor with a **static Bearer header** (never OAuth into Executor) so refresh races cannot happen.

### Executor Tradeoffs to Keep in Mind

- Executor exposes tools in **code mode** (`search` + `execute`) rather than passing every upstream MCP tool name through verbatim. That keeps context small as more MCPs are added and lets a single `execute` script submit + poll long-running browser jobs without extra LLM turns, but moves per-tool policy enforcement from Antigravity (`mcp(server/tool)`) into Executor's `withApproval` / `withApprovals` rules.

---

## Personal Policies & Custom Logic (Executor `aside-browser` App)

Because an Executor app is TypeScript (`defineApp`), personal policies live right next to the HTTP client for `aside-bridge` (with `ASIDE_BRIDGE_TOKEN` kept in Executor's credential vault so agents never see it):

- **Approval rules (`withApproval` / `withApprovals`):**
  - Auto-allow read-only status checks (`browser_status`) and optionally `--incognito` lookups.
  - Require explicit approval (`model`, `browser`, or `native` elicitation) when a call targets a logged-in profile (`--profile` / `--account`), resumes a session on an authenticated site, or requests elevated permissions.
  - Block `--permission full-access` by default unless explicitly permitted by a custom predicate.
- **Custom wrapper logic:** Enforce default `effort`, cap `wait_seconds`, strip disallowed flags, or expose higher-level task helpers (e.g., submit + poll loop) without modifying `aside-bridge`.

---

## Multi-User Design (Phase 2 — Cozy Commons Community on One Shared VM)

### 1. Server-Enforced Profile / Account Mapping

When exposing Aside to Cozy Commons members via `api.cozycommons.dev/mcp`, Cozy Commons stores a `user_id → target` mapping and **always injects** the target flags server-side (callers cannot override `--account` or `--profile`):

| Tier | Aside Flag | Isolation | Best For |
| --- | --- | --- | --- |
| Separate Aside accounts | `--account u0`, `u1`, … | Separate cookies, logins, Aside Memory, and BYOS credits | Members who sign into their own Aside account on the VM |
| Separate browser profiles | `--profile <id>` | Separate cookies/logins; shared Aside Memory | Lightweight onboarding under one Aside account |
| Unmapped fallback | `--incognito` | Ephemeral window, no saved logins or profile access | Public residential-IP browsing for any approved member |

- Keep `aside memory` restricted to the account owner/admin when sharing one Aside account.
- Gate access using Cozy Commons' existing opt-in / admin-granted pattern (similar to `/vpn`).

### 2. Concurrency & Long-Running Jobs

Browser tasks often run 30s–5m, which can exceed MCP HTTP timeouts, and concurrent browser sessions on one 8 GB VM can contend for RAM/focus:

- `aside-bridge` runs a FIFO job queue with `max_concurrent = 1` (configurable to `2`).
- `browser_exec(prompt, wait_seconds=45)` waits up to `wait_seconds` for completion:
  - If finished: returns `{status: "completed", session_id, answer}`.
  - If still queued/running: returns `{status: "queued" | "running", job_id, session_id, queue_position}` so the agent (or an Executor `execute` loop) can poll `browser_status(job_id)`.
- In Phase 2, every Cozy Commons job is recorded in Postgres with `user_id`; `browser_status`, `browser_resume`, and `browser_stop` enforce `WHERE user_id = auth.user_id`.

### 3. Security Guardrails

- **No arbitrary shell execution:** `aside-bridge` only invokes allowlisted `aside` subcommands (`exec --json`, `session resume`, `session stop`, `session list`) with argument arrays (no shell interpolation).
- **Permission defaults:** Non-admin users are locked to `--permission guard` (never `full-access`), and `aside repl` is not exposed to non-admin users so prompt injections cannot access the Windows filesystem.
- **Network binding:** Expose bridge port strictly on Tailscale (`100.116.62.108:8787:8787` in Coolify) and require a long random `ASIDE_BRIDGE_TOKEN` Bearer header (constant-time comparison).

---

## Components to Build

### Component A — `aside-bridge` (Windows VM)

1. Install the `aside` CLI inside the Windows VM (via Aside → Settings → Developer).
2. Add a small local HTTP server (Python FastAPI or Node) listening on `0.0.0.0:8787` inside the VM, exposed on `100.116.62.108:8787:8787` in the Coolify `aside-windows-vm` compose file.
3. Endpoints (all authenticated with `Authorization: Bearer $ASIDE_BRIDGE_TOKEN`):
   - `GET /health` — verifies local `aside` CLI + Aside Browser reachability and reports queue depth.
   - `POST /jobs` — enqueues `aside exec --json` with server-supplied `account`/`profile`/`incognito`/`permission`/`effort`/`timeout`; optionally long-polls up to `wait_seconds`.
   - `GET /jobs/{job_id}` — returns job status, `session_id`, answer, or error.
   - `POST /sessions/{session_id}/resume` — runs `aside session resume <id> <prompt>`.
   - `POST /sessions/{session_id}/stop` — runs `aside session stop <id>`.
4. Configure Windows Task Scheduler / Startup so both Aside Browser and `aside-bridge` auto-start on VM reboot.

### Component B — Self-Hosted Executor (Production VPS) & `aside-browser` App

1. **Deploy Executor on Coolify (`Production VPS`):**
   - Image: `ghcr.io/usefulsoftwareco/executor-selfhost` (single container with API, `/mcp`, dashboard, app runtime, and embedded PGlite on a persistent volume).
   - Confirm Tailscale reachability from the container to `http://100.116.62.108:8787`.
2. **Connect existing & future MCPs inside Executor:**
   - Wrap `https://api.cozycommons.dev/mcp` and `https://mcp.jasonkeung.com/` via `mcpRouter` (plus any future third-party OAuth MCPs) and complete OAuth once in Executor.
   - Generate a static PAT in Executor and point `~/.gemini/config/mcp_config.json` (Antigravity / T3 Code), Claude Code, and Codex at `<executor-origin>/mcp` using `headers: { "Authorization": "Bearer <pat>" }`.
3. **Create the `aside-browser` Executor App (TypeScript `defineApp`):**
   - Store `ASIDE_BRIDGE_URL=http://100.116.62.108:8787` and `ASIDE_BRIDGE_TOKEN` in Executor's vault.
   - Expose `browser_exec`, `browser_status`, `browser_resume`, `browser_stop` (and optional `browser_health`).
   - Attach `withApproval` / custom policy predicates (e.g., approval required for logged-in profiles or destructive tasks; `--incognito` and `browser_status` auto-allowed).

### Component C — Cozy Commons Backend & MCP (`cozycommons/cc`, Phase 2 Community)

1. **Migration (`backend/cc_mcp` or `backend/browser/`):**
   - `browser_user_profiles(user_id PK, enabled, mode, aside_account, aside_profile, allow_full_access, updated_at)`
   - `browser_jobs(id PK, user_id, bridge_job_id, session_id, status, prompt_preview, result_text, error, created_at, completed_at)`
2. **Environment variables on `Production VPS`:**
   - `ASIDE_BRIDGE_URL=http://100.116.62.108:8787`
   - `ASIDE_BRIDGE_TOKEN=<random secret>`
3. **MCP tools (`backend/cc_mcp`):**
   - `browser_exec(prompt, effort?, wait_seconds=45)`
   - `browser_status(job_id)`
   - `browser_resume(session_id, prompt, wait_seconds=45)`
   - `browser_stop(session_id)`
   - *(Admin-only optional)* `browser_memory(query)`
4. **Admin UI / endpoints:** Manage which Cozy Commons members are enabled and their assigned `aside_account` / `aside_profile` / `incognito` mode.

### Component D — VM Operational Notes & Future Upgrades

- **Resources:** Currently `4` vCPU / `8G` RAM; easy to bump to `8` vCPU / `16G` RAM in Coolify if concurrency increases.
- **Hardware WebGL (optional future upgrade):** `dockurr/windows` currently uses software WebGL (Microsoft Basic Render Driver), which is fine for 95% of sites. If strict anti-bot targets ever flag software WebGL, options are (1) VFIO passthrough of `Jason Home PC`'s NVIDIA GPU into KVM, or (2) moving Aside onto a bare-metal Windows/Mac mini host and pointing `ASIDE_BRIDGE_URL` there with zero MCP/Executor changes.

---

## Implementation Phases

1. **Phase 1 — Personal MVP (`Executor → aside-bridge`):**
   - Install `aside` CLI + `aside-bridge` on `aside-windows-vm`, expose `100.116.62.108:8787` in Coolify.
   - Deploy `executor-selfhost` on Coolify (`Production VPS`), connect `cozycommons` + `jasonkeung` MCPs inside Executor, and switch local harnesses (Antigravity / T3 Code, Claude, Codex) to Executor's `/mcp` with a static Bearer PAT.
   - Build the custom `aside-browser` TypeScript app in Executor with initial approval policies and smoke-test end-to-end (confirm residential IP, persistent session, and policy gating).
2. **Phase 2 — Multi-User Trusted Community (`api.cozycommons.dev/mcp → aside-bridge`):**
   - Add `browser_user_profiles` + `browser_jobs` migration, per-user profile/account injection, `--incognito` fallback (or require admin-assigned profile), and FIFO queueing.
   - Add admin controls in Cozy Commons to enable/map members.
3. **Phase 3 — Reliability:**
   - Auto-start on VM reboot, health monitoring, job timeouts, and audit logs.

## Open Decisions

- [ ] Deploy `executor-selfhost` directly on Coolify (`Production VPS`) right away, or test a local Executor instance on the dev box first?
- [ ] Preferred Executor approval mode for `aside-browser` (`model`, `browser`, `native`, or `automatic`) and exact policy boundary (e.g., auto-allow `--incognito`, require approval on logged-in profiles)?
- [ ] (Phase 2) For approved non-admin Cozy Commons members without a dedicated profile: default to `--incognito` or require an admin-assigned profile?
- [ ] (Phase 2) Start with separate browser profiles (`--profile`) under one Aside account, or separate Aside accounts (`--account u0/u1/...`) per member?
