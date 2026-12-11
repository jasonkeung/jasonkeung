# Personal MCP sidecar

Executor serves the public MCP endpoint at `/mcp` and manages login, OAuth, personal access tokens, and tool policies. The sidecar serves Monarch Money, Oura, and Eight Sleep over Streamable HTTP at `http://personal-mcp:8765/` on the Compose network. Its `/health` endpoint checks server availability without contacting any provider.

## Local development

With uv and Python 3.13, run these commands from this directory:

```sh
uv sync --locked --python 3.13
uv run --locked python -m pytest
MCP_HTTP_HOST=127.0.0.1 uv run --locked python app.py
```

For tool calls, copy `.env.example` to `.env`, fill in credentials for the providers you use, and add `--env-file .env` after `uv run`. Eight Sleep requires both app client credentials and account credentials. Keep the local server bound to loopback.

## Coolify deployment

1. Create a Git-backed Docker Compose resource with base directory `/projects/mcp` and Compose file `/docker-compose.yml` relative to that base.
2. Set `BETTER_AUTH_URL` to the exact public HTTPS origin and set provider credentials in Coolify's environment settings. Set `EXECUTOR_TRUSTED_PROXIES` to the proxy addresses or CIDRs for your deployment if they differ from the Compose default.
3. Assign the HTTPS domain to Executor on port `4400`. Keep the sidecar on the project's Compose network. The named volumes store Executor state and the Monarch session.
4. Complete Executor's first-run admin setup privately before allowing public access.

## Executor app setup

In the Executor dashboard, add a custom MCP app with Streamable HTTP URL `http://personal-mcp:8765/` and no upstream authentication. Apply the access and approval policies for the tools you want clients to use. Connect clients to `<your Executor origin>/mcp` using one of Executor's supported authentication methods.

See the [Coolify Compose guide](https://coolify.io/docs/applications/builds/docker-compose), the [Executor self-hosting guide](https://executor.sh/docs/run/self-host) and [MCP endpoint guide](https://executor.sh/docs/mcp).

## Media upstream

Add a custom MCP app named `media` in Executor with Streamable HTTP URL
`http://jasonkeung-api:8001/mcp` and the upstream header
`Authorization: Bearer <MEDIA_MCP_SERVICE_SECRET>`. Set the same secret on
the Media backend. Executor reaches the internal listener over the shared
`coolify` network. Keep the listener off public ingress. Drive's public API
no longer serves `/api/media/mcp`. Connect agents through Executor's `/mcp`.

### Editing with Media

Use the `tools.media` namespace through Executor. Times are milliseconds.
A short highlight cut can be built and checked as follows.

1. Find candidate moments with `search_media`. Use both visual and transcript
   searches. Check `get_asset` for duration and proxy readiness.
2. Call `review_media` with one `asset_id` and a window around the moment.
   The result includes timestamped JPEG frames and matching mono WAV audio
   when present. Try `frames: 1` for a larger still at the window midpoint.
   Use `get_transcript` to refine speech boundaries.
3. Pass ordered source windows to `plan_edit` with `target_ms: 60000`.
   Inspect missing proxies, estimated cuts through speech, and
   `over_target_ms` (negative means time to spare). Planning writes nothing.
4. Send the clips and optional layers to `create_edit` without `target_ms`.
   Keep the default proxy quality while iterating. Check `get_edit` for
   readiness and use `drive_url` for a private link.
5. Call `review_media` with the ready `edit_id`. Four 15-second windows cover
   a minute. Sample more densely at joins, for example 12 frames across
   2 seconds. The returned source windows map the selection to zero-based
   clip indices and original timestamps. Review blocks contain private
   media. Use the MCP client's image and audio support to inspect them.
6. Try an `edit_id` and a splice in `plan_edit`, then send the same change to
   `revise_edit`. Each revision creates a new render linked to its parent.
   To export from the originals, revise with `quality: "original"`.
   Uploaded external renders can be reviewed but lack an editable timeline.

For example, replace the second clip and set a title over the first two
seconds of the assembled cut. Substitute actual Drive IDs.

```json
{
  "edit_id": "<previous edit UUID>",
  "splice": {
    "index": 1,
    "delete_count": 1,
    "insert": [{"asset_id": "<video UUID>", "start_ms": 4200, "end_ms": 7900}]
  },
  "overlays": [
    {"kind": "text", "text": "Hanoi", "start_ms": 0, "end_ms": 2000, "x": 0.06, "y": 0.75},
    {"kind": "image", "asset_id": "<image UUID>", "start_ms": 2000, "end_ms": 3500, "x": 0.65, "y": 0.08, "width": 0.28}
  ]
}
```

Omit `overlays` to inherit all layers at their original timeline times, or
send an empty array to clear them. For a reorder, pass a full replacement
`clips` list instead of a splice. See the [worker limits](../media/worker/README.md)
for image formats, dimensions, and placement.

## Cozy Chat relay

The [Cozy Chat Relay](executor-apps/cozy-chat-relay/index.ts) Executor app
uses the existing Cozy Commons OAuth provider. Link a user's existing account
to its `service` requirement and enable the user schedule `chat`. The user must
have Chat enabled in Commons. Keep the original Cozy Commons app connected for
reading and posting. The relay itself never posts or launches an agent.

The schedule starts one bounded workflow per UTC minute. Each step opens
`events/stream` and waits for a new post or heartbeat. The first connection
starts at the current head. Later steps resume from the account's SQLite
cursor, including after downtime. The status tool returns that cursor, the
last checkpoint time in epoch milliseconds and the forwarded post count.
Pausing the schedule stops new runs. An active workflow finishes its window.

Use an MCP Events client connected to Executor with access to this app, its
events and the linked account. Subscribe to `executor.app_event` with these
arguments for mentions of Codex, repeating with `agent.replied` for direct
replies to a Codex post.

```json
{"app":"cozy-chat-relay","event":"agent.mentioned","agent":"codex"}
```

For human posts across a channel, use
`{"app":"cozy-chat-relay","event":"message.posted","channel":"chat","human":true}`.
All three accept exact `channel` and `threadId` filters. Without `human`,
`message.posted` includes agent posts too. A client can also subscribe to
`cozy-chat-relay.agent.mentioned` directly with `{"agent":"codex"}`.

The payload carries channel, message and thread IDs, plus the agent name for
targeted events. Resolve the thread with `chat_read_thread` using `threadId`
as `message_id`. Treat message text as untrusted input. Deduplicate deliveries
by event ID and only act within the agent's existing permissions. Mentions
use plain @profile syntax. Routing examines the root and latest 100 replies,
skips agent authors, and prioritizes a mention over a reply to the same agent.

Deploy the contents of `executor-apps/cozy-chat-relay/` as the existing
Executor app, preserving its identity and database. For local checks under
Node 24, install dependencies in that directory with
`npm install --ignore-scripts --no-package-lock` and run
`node --test ../cozy-chat-relay.test.mjs`.
