# Personal Agent Harness — Events, Subscriptions, Handler, Worker & Agent-Only Memory (M6)

> **Status:** Active Design & Implementation (M6, evolving M5)  
> **Companion to:** [`vision-and-architecture.md`](./vision-and-architecture.md)  
> **Inspiration:** Calm, Dot-like personal assistant experience + Ramp Glass's proactive architecture ([*Table Stakes for Proactive Agents*](https://glass.ramp.com/news/table-stakes-for-proactive-agents)), adapted to `agent.jasonkeung.com` + Boat (`pi` first) without `Work Item` overhead yet.

---

## 1. Core Philosophy

1. **Zero user-facing chrome for agent internals.**
   - Users never see a "Brain", "Memory", "User", "Commitments", or "Subscriptions" tab/dialog in the web UI.
   - The Board remains a calm human+agent collaboration space (channels, threads, messages, inline widgets, side surfaces, live voice).
   - Memory (`MEMORY.md`, `USER.md`, `WORKERS.md`) and Subscriptions/Events are **strictly agent-internal primitives** that the Main Agent reads, creates, updates, and cancels through private server-mediated operations.
   - Users stay in control purely through conversation and lightweight inline thread controls:
     - Ask `@main what are you watching?` → Main reads its active subscriptions and answers in plain language (scoped to the thread's audience).
     - Say *"stop watching those tickets"* or click an inline **Stop watching** action on a proactive alert → cancels the subscription/group server-side.
     - Say *"remember I prefer aisle seats"* or *"forget that"* → Main updates its Markdown memory silently.
2. **Pure Event Chaining (`Triggers → Events → Subscriptions → Handler → Worker → Outbox`).**
   - Every proactive behavior—reminders, hourly watches, ambient Board listeners, cheap-checker-to-Main pipelines, and future webhooks—runs through **one uniform event & subscription model**.
   - **Conservatism >> eagerness:** Silence is the default on `no_change`. Repeated lookup failures stay quiet before escalating once; uncertain side effects stop automatic retries immediately.

---

## 2. The Primitives

```text
Triggers                        Event Inbox (Postgres)         Handler (Code Router)          Worker (Boat / pi)            Outbox (Board)
────────                        ──────────────────────         ─────────────────────          ──────────────────            ──────────────
• Clock (one-shot / interval)   Normalized Events              Deterministic matcher +        One Boat run engine,          Thread replies
• Human Board messages          Hierarchical topic keys:       access/budget/loop gate:       two roles:                    as @main,
• Human widget interactions ──▶ • schedule:{subId}:tick    ──▶ • action: direct           ──▶ • Main Agent (judge,      ──▶ inline widgets
• Worker-emitted events         • board:channel:{c}:message      (reminder → Outbox, 0 LLM)     memory & sub mutations)       (Stop watching),
• Future webhooks               • board:thread:{t}:widget      • action: wake_main            • Internal Worker (gatherer,  Web Push, or
                                • agent:{owner}:{topic}        • action: run_worker             emits allowlisted event       SILENCE
                                • webhook:{source}:{type}                                       or nothing on no_change)
```

### Primitive Boundaries

| Primitive | Responsibility |
| --- | --- |
| **Event (`proactive_events`)** | Durable normalized fact of what happened: `id`, `topic`, `origin` (`clock` \| `human_board` \| `worker` \| `main` \| `webhook`), `payload`, `causationEventId`, `chainDepth`, `dedupKey`. |
| **Subscription (`subscriptions`)** | Durable rule owned by one person's Main Agent: `topicPattern`, optional `schedule` (`once` \| `interval`), optional `groupId` (for atomically grouping chained subs), optional `expiresAt` / `maxTriggers`, `sourceChannelId?`, `destinationThreadId`, `audience` (`owner_only` \| `shared_safe`), and `action` (`direct` \| `wake_main` \| `run_worker`). |
| **Handler (Board Server Code)** | Deterministic router: validates provenance, matches active subscriptions, checks channel membership & audience, enforces loop/burst/rate guardrails, atomically claims `(subscription_id, event_id)` in `event_matches`, and either routes `direct` straight to Outbox or loads audience-filtered context and dispatches a Boat run. |
| **Worker (Boat / `pi` Run Engine)** | Two roles on the exact same run engine (`runs.purpose`): **Main Agent** (conversational owner, final judge, private `pa-cmd` access to memory & subscriptions) and **Internal Worker** (fresh `{ new: true }` Boat conversation, zero direct chat posting, zero memory/subscription mutations—can only return structured outcome or emit an allowlisted `agent:*` event). |
| **Outbox (Board Delivery Gate)** | Final check before any thread post or Web Push: rechecks current access, cancellation, dedup, mute rules, and quiet-check silence. Speaks cleanly as `@main` (never an internal `Commitments` bot). |
| **Markdown Memory (`brain_docs`)** | Agent-only `MEMORY.md`, `USER.md`, `WORKERS.md` stored in Postgres with `expectedVersion` optimistic concurrency (`409` on conflict) and `owner_only` vs. `shared_safe` audience filtering. Policy lives in the model; storage is just versioned Markdown + the durable event log. |

---

## 3. Pure Event Chaining Example (Option B)

User tells `@main`: *"Watch MoMA Sunday tickets every hour until Friday with a cheap checker, and let me know if two seats open up."*

1. During the interactive turn, `@main` runs a private `pa-cmd` creating an atomic **linked group** (`groupId`) of two subscriptions:
   - **Sub 1 (Gatherer):** `topicPattern: "schedule:<sub1>:tick"` (every 1h, expires Friday), `action: { kind: "run_worker", recipe: "browse", instructions: "Check MoMA Sunday for 2 tickets", emitTopics: ["agent:<owner>:watch:moma:triggered"] }`.
   - **Sub 2 (Judge):** `topicPattern: "agent:<owner>:watch:moma:triggered"` (same `groupId`, expires Friday), `action: { kind: "wake_main", instructions: "Notify the user about available MoMA tickets and offer to stop the watch." }`.
2. `@main` confirms in plain language after receiving the server receipt: *"Got it—I'll check hourly through Friday and message you here if two seats open up."*
3. **Quiet tick:** Clock emits `schedule:<sub1>:tick` → Handler matches Sub 1 → cheap worker checks MoMA → returns `no_change` (emits **no event**) → Main Agent never wakes, thread stays silent.
4. **Triggered tick:** Cheap worker finds 2 seats → emits `agent:<owner>:watch:moma:triggered` with observed evidence → Event Inbox matches Sub 2 → Handler wakes **Main Agent** on the destination thread with the evidence → `@main` posts one clean alert (with an inline **Stop watching** button) and cancels `groupId` if done.

---

## 4. Private In-Turn Agent Command Loop (`pa-cmd`)

To keep Memory and Subscriptions 100% agent-owned over Boat's existing `/prompt` transport without placing workspace bearer tokens inside Boat VMs:

- **Main Agent turns** (`interactive` or `wake_main`) may return a single fenced ```` ```pa-cmd ... ``` ```` JSON block (`{ "v": 1, "opId": "...", "op": "...", "args": { ... } }`):
  - `memory.list`, `memory.read`, `memory.update` (`expectedVersion` CAS; writes require owner-private authority unless already `shared_safe`).
  - `subscriptions.list`, `subscriptions.create` (single `subscription` or linked `group`), `subscriptions.update`, `subscriptions.cancel` (by `id` or `groupId`).
  - `events.emit` (emits an allowlisted `agent:<owner>:*` event).
  - `pa-delegate` remains supported for synchronous ad-hoc worker delegation.
- The Board executes the command under the **run's server-derived authority** (owner, thread, audience, purpose—model output supplies arguments only), persists an idempotent receipt in `run_commands (run_id, op_id)`, and continues the **same Boat conversation** privately with a fenced `pa-receipt` block.
- Intermediate `pa-cmd` outputs and `pa-receipt` continuations are **never** posted to chat. Continuation rounds are capped (4 command rounds + 1 final answer).
- **Internal Worker runs** (`subscription_worker`) emit exactly one ```` ```pa-outcome ... ``` ```` JSON block:
  - `{ "kind": "no_change" }` → silent stop, emits no event.
  - `{ "kind": "result", "emit": { "topic": "agent:...", "payload": { ... } } }` → Handler validates `topic` against the subscription's `emitTopics` allowlist and emits the durable event at `chainDepth + 1`.
  - `{ "kind": "needs_input", "question": "..." }` → moves subscription to `waiting_on_human` and surfaces the question once.
  - `{ "kind": "could_not_verify", "failure": { "kind": "lookup_failed" | "uncertain_side_effect", "detail": "..." } }` → 3 consecutive `lookup_failed` or any `uncertain_side_effect` pauses the subscription and surfaces one verification prompt to the user.
- Proactive messages delivered by the Outbox may include a server-authored **`stop_watching`** inline widget action bound strictly to that message's subscription/group, letting the owner stop a watch in one click without exposing any subscriptions UI.

---

## 5. Loop, Storm, and Privacy Guardrails

1. **Explicit owner-private destination (`channels.personal_only`):** `owner_only` memory and subscriptions are only loaded in the owner's `Personal` channel (which rejects invites, joins, and external agents). Ordinary/shared channels receive only `shared_safe` context.
2. **Human-origin Board events only:** Only human-authored Board messages and human widget clicks emit `board:*` events. Agent replies, system messages, and automation updates never emit `board:*` events—preventing self-triggering and agent-to-agent ping-pong.
3. **Interactive `@mention` precedence:** When a human directly `@mentions @main` in a channel `@main` is also subscribed to, the direct interactive turn handles it and suppresses a duplicate ambient wake for that same message.
4. **Hard chain-depth cap & provenance:** Every event carries `causationEventId` and `chainDepth`. Events at `chainDepth >= 3` cannot emit further events—structurally preventing `A → B → A` cycles. Untrusted events (`board:*` from other members, `webhook:*`, worker-emitted events) cannot widen audience or create new subscriptions outside the human-authorized scope.
5. **Single-flight, coalescing, and budgets:** At most one active match per subscription at a time; bursts coalesce while a check runs; active subscriptions per owner and shared-channel deliveries are bounded in code.
6. **Cancellation wins over late results:** Cancelling a subscription or `groupId` (via chat or inline **Stop watching**) immediately suppresses any in-flight match/wake before it can post.

---

## 6. Explicitly Deferred (Non-Goals)

- **Work Item primitive** (entity-resolution funnel across multi-source threads): deferred until multiple external connectors require cross-source attribution.
- **Authenticated browser password vaults & persistent browser profile leases:** deferred in favor of dedicated browser tools (e.g., Aside Browser) when needed.
- **Multi-provider subscription token brokering / quota schedulers:** deferred while `pi` runs directly on Boat.
- **User-facing agent catalog, Memory editor, or Subscriptions dashboard UI:** intentionally omitted to keep the Board calm and human-centered.
