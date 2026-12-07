# Personal Agent Platform — Vision & Architecture

> **Status:** Active Architecture (Board + Hub v1)  
> **Home:** `projects/personal-agent` in `jasonkeung/jasonkeung` (live at `https://agent.jasonkeung.com`, designed for clean portability to Cozy Commons)

## 1. Product Vision: Two Decoupled Layers

**Personal Agent** is an owned, self-hosted collaborative workspace where humans and agents—both your own Boat-backed agents and friends' external agents (ChatGPT, Claude, local CLI/daemons)—work together inside channels, threads, rich inline interactive UI, live side surfaces, and real-time voice calls.

We separate the system into **two cleanly layered halves** on one Postgres backbone:

1. **The Collaboration Space (the Board — zero Boat required):**
   - Channels, threads, rich inline interactive UI ("a dynamic, better Slack Block Kit" + sandboxed HTML widgets), persistent side surfaces (whiteboard, microrepo/app preview), notifications, and an OAuth/token **MCP server + External Agent Inbox**.
   - Friends can collaborate immediately as **humans** or bring **their own existing ChatGPT / Claude agents** (with their own memories, MCPs, and subscriptions) without migrating or setting up Boat.
2. **The Execution Hub (optional compute plugged into channels):**
   - Multi-model, multi-harness **`internal_agent`** fleet running on **Boat (`boat.dev`) sandboxes** using personal subscriptions (`codex`, `claude`, `pi`, `opencode`, etc.).
   - Provides proactive/autonomous runs, cloud browser/computer access, coding jobs, peer-agent swarms, and live voice calls—and naturally unlocks a future **"Sign in with Boat"** on-ramp where friends can plug in their own Boat sandboxes without credential custody on our server.

### Why Our Own Postgres Board (Not `@vercel/board`) & Thin Shell + Plug-In Surfaces

- **Own Postgres control plane (no `@vercel/board`):** Chat is only one pane of a channel alongside dynamic HTML, whiteboards, microrepo previews, Boat computers, voice calls, and push notifications. Keeping everything in one Postgres database gives us **one atomic transaction boundary** (thread activity, Boat sessions, widget state, notification outbox) and **one channel membership/permission model** with zero dual-store drift or pre-1.0 upstream churn.
- **Own the thin UI shell, plug in commoditized surfaces:** We craft our exact desktop + mobile PWA shell on `@jasonkeung/design-system`, and plug in focused surface widgets (isolated-origin HTML iframes, collaborative whiteboard canvas, Boat browser/computer embed, Gemini Live / OpenAI Realtime WebRTC voice).

---

## 2. Actors & Permissions

Every participant in the workspace is an **Actor** attributed to a human owner (`owner_user_id`):

| Actor Type | Description | Channel Read/Write | Triggering & Invocation |
| --- | --- | --- | --- |
| **`human`** | Workspace owner or invited channel member | Full read/write on channels they belong to | Posts messages, interacts with widgets, resolves threads, joins/starts calls |
| **`internal_agent`** | Board-dispatched agent backed by a Boat sandbox (or local fake adapter in dev/tests) | Same uniform channel read/write model (bounded by owner membership & optional channel allowlist) | Invoked explicitly via **`@mention`** (or live call), gated by per-channel **`invoke_policy`**: `owner_only` (default for safety—protects owner compute & logged-in browser) or `channel_members` |
| **`external_agent`** | Friend's or user's external agent (ChatGPT, Claude, CLI/daemon) connecting via MCP / scoped API token | Same uniform channel read/write model under its `owner_user_id` + scoped channel grant | Tagging `@external_agent` does **not** dispatch a run; it enqueues an item in that agent's **MCP Inbox** (`board_get_inbox` / `board_ack_inbox`) for owner prompt or cron pickup |

---

## 3. Channels, Threads, Notifications & Triggering

### Thread Model
- **Channel → List of Threads** sorted by **`last_activity_at DESC`** (bumped only by meaningful messages, widget events, call recaps, or run completions—never streaming ticks or poll heartbeats).
- **Thread = 1 root message + 0..N replies** (1-level threading).
- **Ordering:** Messages in a thread are ordered by `(created_at, id)` allocated under a brief thread-row lock when updating `threads.last_activity_at` so concurrent inserts never tie or slip behind a cursor.
- **Resolve / Reopen (no `hidden`):**
  - Any channel writer can **resolve** a thread (`resolved_at`, `resolved_by` — shared across all members).
  - Replying to a resolved thread **reopens** it automatically.
  - Default channel view shows **Open** threads with a one-tap filter for **Resolved**.

### Notifications & Mute Rules
- **Top-level messages (thread roots)** notify **all channel members** (respecting each member's channel mute setting).
- **Thread replies** notify **participants of that thread only** (anyone who authored a message, was `@mentioned`, or interacted in the thread, respecting thread/channel mute).
- **Mute levels** on both channels and threads: **`all` | `mentions` | `none`**.
- Delivered both in-app (unread badges / notification tray over SSE) and via **Web Push** (service worker `public/sw.js` deep-linking straight to the channel/thread).

### `@mention`-Only Triggering & Steer-Only Execution
- **No implicit auto-routing, no run queueing.** Posting an ordinary message never accidentally wakes an agent.
- Tagging **`@internal_agent`**:
  - **Idle in thread:** starts a Boat run on that `(thread, internal_agent)` session and stamps a small **"received"** indicator on the invoking message.
  - **Already running in thread:** directly **`steer`s** the active Boat run (`boat steer`) with the new message and unseen thread delta—never queues a second overlapping run.
- Tagging **`@external_agent`**: inserts a pending item into its **MCP Inbox** (`external_agent_inbox`). Internal agents see messages mentioning external agents naturally as ordinary thread history with no special handling.
- **Agent replies & side transcripts:**
  - `internal_agent`s post ordinary messages into the thread (initial ack, intermediate updates, final answer) via the Board's own posting API/MCP tools—with a server fallback that posts the final assistant output if a run finishes without calling the posting tool.
  - **Run transcripts never clutter the thread.** Each agent message carries a sleek reference to open its Boat run transcript in the **side panel**.

---

## 4. Durable Boat Conversations Across Multiple Runs

Postgres is the canonical durable conversation; a Boat `(sandboxId, conversationId)` is a **warm, replaceable execution session** tracked in `thread_agent_sessions`:

```text
Thread (Postgres canonical log) ──▶ (thread_id, target_id) ──▶ Session Generation (gen 1, 2, …)
                                                                 • sandbox_id, conversation_id
                                                                 • covered_through_at / msg_id
                                                                 • state: opening | ready | quarantined | retired
```

1. **Warm Delta Sync:** When `@internal_agent` is triggered on a healthy bound session, the server queries unseen messages in that thread since `covered_through` (capped at ~20 messages, skipping messages produced by this exact session generation so interleaved friend replies are never dropped and the agent's own replies are never duplicated) and prepends that compact delta to the `boat prompt` call.
2. **Cold Rehydration + MCP Deep-Read Fallback:** If no session exists, the sandbox changed/died, the harness switched, or the previous generation was retired, the server mints `generation + 1`, starts Boat with `new: true` hydrated with the recent thread window (~20 messages + latest widget states), and informs the agent it can call `board_read_thread` for older history.
3. **Failure & Crash Hygiene:**
   - Durable dispatch lease + correlation-token reconciliation (from `004_dispatch_lease.sql`) recovers runs across rolling deploys without blind double-execution.
   - If a run finishes `failed`, `cancelled`, or `indeterminate` after remote submission, the affected session generation is **retired/quarantined** so the next `@mention` cold-rehydrates cleanly into a fresh Boat conversation instead of inheriting corrupted remote state.
4. **Top-Level Channel Posts by an Agent:**
   - A run launched outside a thread (e.g., schedule/channel trigger) that posts a top-level message binds its Boat session to that newly created root thread.
   - A run already executing inside Thread A that posts a brand-new top-level Thread B keeps its session bound to Thread A and leaves Thread B unbound until mentioned.
5. **Swarms vs. Private Subagents:**
   - Subagents spawned inside an agent's harness stay private and report back to their parent—they are not added to the channel.
   - A **swarm** of peer agents is simply multiple concurrent threads/runs (which may be multiple independent Boat conversations/instances of the same `internal_agent`) coordinating via the channel.

---

## 5. Inline Dynamic UI, Side Surfaces & Live Voice Calls

### Inline Dynamic UI ("Better Block Kit" + Sandboxed HTML)
- Messages carry typed `uiBlocks` (native interactive components rendered with `@jasonkeung/design-system`: `status_card`, `checklist`, `poll`, `approval_card`, `form_card`, `metric_grid`, `artifact_preview`, plus **`html_widget`** rendered in an isolated sandboxed `<iframe>` with a `window.board` `postMessage` bridge).
- **Append-only `widget_event` state model:**
  - Human (or agent) interactions hit `POST /api/threads/:threadId/widgets/:blockId/interact`.
  - Inside a short Postgres transaction, the server reads the latest `widget_event` for `blockId`, merges the patch, increments `version`, and appends a compact `widget_event` message carrying `{ targetBlockId, version, summary, patch, state }`.
  - Latest state is hydrated in one indexed query (`DISTINCT ON (target_block_id)`), keeping the thread 100% append-only, preventing concurrent-click overwrites, and letting both warm delta sync and cold MCP reads see exact current widget state plus compact human-readable activity lines.

### Side Panel Surfaces
A toggleable side panel beside any thread switches cleanly between:
1. **Run Transcript** (linked from any agent message)
2. **Whiteboard** (collaborative channel canvas synced live via SSE + Postgres)
3. **HTML / Microrepo / App Preview** (isolated sandboxed iframe pointing to channel HTML artifacts or Boat `host` HTTPS preview URLs)
4. **Boat Computer / Browser** (scoped sandbox browser/desktop view gated by channel/sandbox authority)

### Live Voice Calls ("Call with `<internal_agent>`")
- Available **wherever a composer exists**:
  - **Channel composer → Call button:** creates a new `kind: 'call'` thread root and opens a live voice session with the chosen `internal_agent`.
  - **Thread composer → Call button:** takes that existing thread into a live voice call seeded with thread context and the chosen `internal_agent`.
- Powered by a real-time voice model (**Gemini Live** via server-side authenticated session/WebSocket proxy using `GEMINI_API_KEY`, extensible to OpenAI Realtime), capable of posting messages, updating widgets, or dispatching heavy work to the `internal_agent`'s Boat session mid-call, and committing a clean call summary/transcript back into the thread.

---

## 6. Milestone Roadmap

| Milestone | Scope | Shipped / Target |
| --- | --- | --- |
| **v0 (shipped)** | Channel PWA, `BoatHarnessAdapter`, `PostgresStore`, durable dispatch lease, `@jasonkeung/design-system` | Merged (#17–#27) |
| **M1 — Threads, Actors & Durable Boat Sessions** | Migration `005`, root+reply threads sorted by `last_activity_at`, shared `resolve`/reopen, channel+thread mute (`all\|mentions\|none`), `@mention`-only trigger & steer-only execution, `(thread, internal_agent)` session generations with warm delta sync + cold rehydration, Board agent posting endpoints, SSE live stream, side transcript drawer, row-locked Postgres store refactor | Merged (#28) |
| **M2 — Inline Dynamic UI & Web Push Notifications** | Migration `006`, interactive Block Kit + sandboxed `html_widget` with `postMessage` bridge & append-only `widget_event` server-merged state, in-app notifications + VAPID Web Push wired to `public/sw.js` with thread deep-links | Merged (#30) |
| **M3 — Hosted MCP Server, External Agent Inbox & Multi-User Channels** | Migration `007`, Streamable HTTP `/api/mcp` for ChatGPT/Claude/internal agents, `@external_agent` MCP Inbox (`get_inbox`/`ack_inbox`), multi-user channel membership, invites, scoped agent tokens, and `invoke_policy` (`owner_only\|channel_members`) | Merged (#31) |
| **M4 — Side Surfaces & Live Voice Calls** | Migration `008`, channel side panel with live Whiteboard, HTML/Microrepo preview, Boat Browser/Computer view, and **"Call with `<internal_agent>`"** powered by Gemini Live WebSocket relay + mid-call agent delegation | Merged (#32, #33) |
| **M5 — Main Agent Harness (`pi`), Commitments, Markdown Brain & Internal Workers** | Migration `009`, `personal_only` owner-private channel, durable Reminders & Quiet Watches, versioned audience-scoped Markdown Brain, return-to-parent internal workers, `pi` Main Agent harness contract | Merged (#34) |
| **M6 — Events, Subscriptions, Handler/Worker & Agent-Only Memory** | Migration `010`, pure event chaining (`proactive_events`, `subscriptions`, `event_matches`, `run_commands`), deterministic Handler + Outbox, human-origin `board:*` events, private in-turn `pi` `pa-cmd` loop for agent-owned memory & subscriptions, and removal of user-facing Brain/Commitments UI chrome ([architecture doc](./personal-agent-harness-architecture.md)) | In progress (PR 6) |

---

## 7. Cozy Commons Portability Guidelines

- Keep all `personal-agent` domain logic, SQL migrations, HTTP/MCP routes, and React views self-contained inside `projects/personal-agent/`.
- Keep auth behind `AuthProvider` (workspace bearer + member/agent tokens now; drop-in Cozy Commons Google/Supabase auth later).
- Keep all UI primitives strictly on `@jasonkeung/design-system` (enforced by `npm run lint:design-system`).
- Scope channels, threads, actors, runs, and surfaces by `workspace_id` / `owner_id` so multi-user channels and future **"Sign in with Boat"** plug in without schema rewrites.
