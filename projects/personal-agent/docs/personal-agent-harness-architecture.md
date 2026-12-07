# Personal Agent Harness — Main Agent, Commitments, Markdown Brain & Internal Workers (M5)

> **Status:** Active Design & v1 Prototype (M5)  
> **Companion to:** [`vision-and-architecture.md`](./vision-and-architecture.md)  
> **Target experience:** Calm, Dot-like personal assistant capabilities on `agent.jasonkeung.com`—backed by swappable Boat harnesses (molded on **`pi`** first), with all durable promises, audience boundaries, and human communication grounded in the Board.

---

## 1. Core Philosophy

We separate the system into **three small primitives** with strict ownership boundaries:

| Primitive | Smallest Responsibility |
| --- | --- |
| **Main Agent** | One durable, user-facing `@handle` per person. Owns tone, silence, audience judgment, and every user-facing claim across topic channels, threads, and voice. Molded on **`pi`** first around a tiny harness contract so other harnesses (`codex`, `claude`, `opencode`) remain swappable later. |
| **Internal Workers** | Invisible to users (no catalog UI yet; known only to the Main Agent via internal recipes). Same runtime primitive underneath, dispatched on clean, fast-boot Boat runs with a narrowed brief and zero direct channel-posting or owner-brain write authority. Always return a structured outcome to the Main Agent. |
| **The Board (Control Plane)** | Topic channels & threads (coherence + multiplayer audience), the wake clock & durable **Commitments**, the version-aware **Markdown Brain** store, hosted `/api/mcp`, interactive widgets, and Web Push / handoff UI. |

**The boundary test:** *"Who would be let down if this state disappeared?"*
- Working scratch, open tabs, and intermediate compute belong to disposable Boat runs/boxes.
- Open promises (*"remind me Friday at 11am"*, *"watch museum tickets until Saturday"*), audience boundaries, and durable user preferences belong to the Board's Postgres store—so rolling back or replacing a Boat VM can never silently erase a promise or revive a completed check.

---

## 2. Design Decisions & Explicit Scope (v1 Prototype)

1. **One Main Agent per person; topic channels carry coherence.**
   - Users talk to their Main Agent in topic channels (`#inbox`, `#research`, `#japan-trip`, and a dedicated owner-private `#personal` channel).
   - Ephemeral internal workers never mint global `@handles`. Any follow-up reply in a thread wakes the Main Agent, which reads the thread and answers or dispatches a fresh worker.
2. **Explicit owner-private destination (`channels.personal_only`).**
   - An ordinary channel with one member today can gain a friend tomorrow. Relying on member count alone cannot protect earlier thread history or warm Boat conversations.
   - Each `(workspace_id, owner_id)` gets a lazily-provisioned `personal_only = true` channel that rejects invites, joins, and external-agent access at the authorization layer.
   - `owner_only` brain documents and `owner_only` commitments are only injected into turns targeting that owner-private channel. Ordinary/shared channels receive only explicitly marked `shared_safe` brain documents and `shared_safe` commitments.
3. **OpenClaw-style Markdown Brain with version-aware concurrent writes.**
   - Three inspectable, human-editable Markdown documents per owner: `MEMORY.md`, `USER.md`, and `WORKERS.md`.
   - Stored in Postgres (and mirrored in `FileStore` for local/test parity) with `version` optimistic concurrency (`expectedVersion` -> `409 Conflict` on stale write) and explicit `audience` (`owner_only` | `shared_safe`).
   - Multiple topic threads can run concurrently without last-writer-wins corruption, and rebuilding a Boat box on a newer OS image never loses memory.
   - `WORKERS.md` provides guidance/preferences for internal worker recipes; executable recipe IDs and permissions stay on a server allowlist.
4. **Durable Commitments & Quiet Watches.**
   - A `Commitment` outlives individual Boat runs and tracks:
     - `kind`: `reminder` (one-off, fired directly by the control plane with zero Boat wake-ups) or `watch` (recurring fixed-interval check waking the agent quietly).
     - `status`: `active` | `paused` | `waiting_on_human` | `done` | `cancelled`.
     - Explicit verification semantics distinguishing **`lookup_failed`** (safe to retry; quiet for first 2 failures, escalates to `waiting_on_human` / *"Couldn't verify"* on the 3rd consecutive failure) from **`uncertain_side_effect`** (immediately stops automatic retries and asks the owner to verify).
   - Deduplicated via `commitment_occurrences` with unique `(commitment_id, scheduled_for)` and `(commitment_id, request_key)` constraints, claimed inside a single transaction (`FOR UPDATE SKIP LOCKED` in Postgres) so restarts and competing workers never double-fire.
   - **Silence discipline:** Watch runs (`purpose = 'watch'`) never post raw fallback replies, never bump `thread.last_activity_at`, and never fire run-completion push notifications on `no_change`. Only `alert`, `done`, `needs_input`, `uncertain_side_effect`, or a 3rd consecutive `lookup_failed` posts one concise message + `status_card` widget to the destination thread.
5. **Simple Return-to-Parent Internal Worker Delegation.**
   - Only an active interactive Main Agent turn may delegate (respecting `depth + 1 <= maxDepth`).
   - The server enqueues a `purpose = 'worker'` run on a fresh Boat conversation (`{ new: true }`) with only the narrowed brief and recipe rules—no board-post, delegation, or owner-brain permissions.
   - When the worker finishes, the server atomically stores its parsed structured outcome (`result` | `needs_input` | `no_change` | `could_not_verify`) and queues exactly one `purpose = 'worker_return'` wake run for the parent Main Agent in the original thread. The Main Agent synthesizes the final response for the thread's audience.
6. **Tiny Harness Contract molded on `pi` first.**
   - `main-personal-agent` defaults to `env.BOAT_PERSONAL_HARNESS ?? 'pi'` while preserving explicit overrides and multi-harness support (`codex`, `claude`, `opencode`).
   - Every turn receives a compact, provider-neutral **Control-Plane Brief** (turn purpose, audience, destination, audience-filtered Markdown docs with versions, active commitments for that destination, internal worker recipes, and concise Dot-style rules).
   - Structured outcomes (`pa-outcome`) and server-interpreted Main Agent delegation (`pa-delegate`) close the loop immediately over Boat's existing `/prompt` transport, while commitments, brain docs, and worker controls are served through REST (`/api/commitments`, `/api/brain`, `/api/workers`) and hosted MCP (`/api/mcp`).

### Explicitly Deferred (Non-Goals for M5)
- **Authenticated browser password vaults & persistent browser profile leases:** Deferred in favor of integrating dedicated browser tools (e.g., Aside Browser) when authenticated non-API sites are needed.
- **Multi-provider consumer subscription token brokering & quota schedulers:** Deferred while `pi` runs directly on the configured Boat sandbox.
- **External OAuth connector marketplace (Gmail/Calendar/etc.):** Deferred until the commitment, handoff, and verification loop is proven end-to-end.
- **User-facing agent catalog / roster builder UI:** Internal worker recipes stay Main-Agent-facing for now.

---

## 3. Run Purposes & Lifecycle

`runs.purpose` explicitly classifies every run so the execution engine (`server/runs.ts`) and notification layer (`server/notifications.ts`) know how to treat its output:

| `runs.purpose` | Trigger | Conversation | Thread Post / Notification on Finish |
| --- | --- | --- | --- |
| `interactive` | Human `@mention` (or voice/API) | Reuses `(thread, target)` session | Normal reply (suppressed if turn delegated to a worker) |
| `watch` | Due `Commitment` tick or Check Now | Fresh (`{ new: true }`) | **Bypassed.** Settled by `CommitmentService`: silent on `no_change` and first 2 `lookup_failed`; one concise post + notification on `alert`, `done`, `needs_input`, 3rd `lookup_failed`, or `uncertain_side_effect`. |
| `worker` | Main Agent delegation | Fresh (`{ new: true }`) | **Bypassed.** Parses `pa-outcome`, stores on `worker_tasks`, and atomically enqueues one `worker_return` run for the parent Main Agent. |
| `worker_return` | Child worker terminal completion | Parent `(thread, target)` session | Synthesizes worker outcome into a single audience-appropriate reply in the original thread; cannot re-delegate. |

---

## 4. Tiny Harness Outcome & Command Contract

- **Watch runs** emit exactly one fenced `pa-outcome` JSON block:
  - `{ "kind": "no_change" }`
  - `{ "kind": "alert", "summary": "..." }`
  - `{ "kind": "done", "summary": "..." }`
  - `{ "kind": "needs_input", "question": "..." }`
  - `{ "kind": "could_not_verify", "failure": { "kind": "lookup_failed" | "uncertain_side_effect", "detail": "..." } }`
- **Worker runs** emit exactly one fenced `pa-outcome` JSON block:
  - `{ "kind": "result", "summary": "..." }`
  - `{ "kind": "needs_input", "question": "..." }`
  - `{ "kind": "no_change" }`
  - `{ "kind": "could_not_verify", "failure": { "kind": "lookup_failed" | "uncertain_side_effect", "detail": "..." } }`
- **Interactive Main Agent runs** may emit a terminal fenced `pa-delegate` block (`{ "recipe": "research" | "browse" | "code" | "draft", "brief": "...", "requestKey": "..." }`) to dispatch an internal worker via the server's `WorkerTaskService` without ever exposing raw workspace tokens inside the prompt.

---

## 5. Surfaces & Live Sync

- **Commitments Dialog (Sidebar / Mobile):** Lists active reminders & watches (with filter for completed/cancelled), displays plain-language status (`Active`, `Paused`, `Waiting on you`, `Couldn't verify`, `Done`, `Cancelled`), destination channel/thread, last checked & next due time in local timezone, quick create form, and applicable actions (`Check now`, `Pause`, `Resume`, `Done`, `Cancel`, jump to thread).
- **Brain Dialog (Owner-only):** Tabbed Markdown editor for `MEMORY.md`, `USER.md`, and `WORKERS.md` with explicit audience toggle (`Owner only` vs. `Shared safe`, with confirmation before widening visibility), version indicator, and conflict-safe `409` handling that preserves dirty drafts.
- **Quiet SSE Events:** `commitment.updated` and `brain.updated` carry entity IDs only, are authorized explicitly on live and replayed streams, and refresh open drawers without forcing thread reloads during silent watch ticks.
