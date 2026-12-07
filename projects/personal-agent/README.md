# Personal Agent (`@jasonkeung/personal-agent`)

A self-hosted workspace for channel conversations and agent runs on Boat compute. Pick a channel and agent, send a message, then inspect the run's status, lineage, and activity.

Read [the product vision and architecture](docs/vision-and-architecture.md) for the long-term roadmap.

## Architecture at a glance

- **Server (`server/`)** serves the API and built PWA from one origin. It stores channels, messages, agents, runs, and run events in PostgreSQL or a local JSON file.
- **Harness runtime (`server/boat.ts`)** dispatches prompts and tracks their runs on configured Boat sandboxes. Local development uses a deterministic fake harness by default.
- **Web app (`web/`)** provides channel and agent navigation, a message thread with a composer, and a Runs inspector. On mobile, use Home, Chat, and Runs in the bottom bar. On desktop, the sidebar and Runs panel can be collapsed independently.

## Quick start (local dev)

From the repository root:

```sh
npm ci
npm run dev -w @jasonkeung/personal-agent
```

Open http://localhost:5174. Vite proxies the API to the Node server on port 3030. Pick a channel and send a prompt to try the local harness. Channels, messages, agents, runs, and run events persist under `projects/personal-agent/.data/` when using the workspace scripts.

Set `DATABASE_URL` to use PostgreSQL. The server applies pending migrations at startup. To run migrations separately, use `DATABASE_URL=… npm run migrate -w @jasonkeung/personal-agent`. With the JSON store, run one server per data directory.

To build and run the container from the repository root:

```sh
docker build -f projects/personal-agent/Dockerfile -t personal-agent .
docker run --rm -p 127.0.0.1:3030:3030 -v personal-agent-data:/app/.data \
  -e PERSONAL_AGENT_ALLOW_INSECURE_LOCAL_AUTH=1 personal-agent
```

Open http://localhost:3030 for the PWA. The Docker image runs with `NODE_ENV=production` and requires either a non-blank `PERSONAL_AGENT_AUTH_TOKEN` or the Supabase Auth configuration below. Use `-e PERSONAL_AGENT_AUTH_TOKEN` with an exported token for authenticated deployments. The opt-out shown above is for unauthenticated local Docker runs bound to loopback. In token mode, the PWA prompts for the token and keeps it in local storage until you sign out. Open `/#token=<URL-encoded-token>` for one-tap sign-in. The PWA clears the fragment as soon as it reads it. API clients use the `Authorization: Bearer …` header.

## Scripts

```sh
npm run dev -w @jasonkeung/personal-agent      # API server + Vite PWA dev server
npm run build -w @jasonkeung/personal-agent    # Build PWA + compile server
npm run start -w @jasonkeung/personal-agent    # Run production server (serves API + built PWA)
npm test -w @jasonkeung/personal-agent        # Run server + UI tests
npm run typecheck -w @jasonkeung/personal-agent
```

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3030` | HTTP server port |
| `HOST` | `0.0.0.0` | HTTP bind host |
| `PERSONAL_AGENT_AUTH_TOKEN` | _(unset in dev)_ | Bearer token gating `/api/*`. Required in production when Supabase Auth is unconfigured. |
| `SUPABASE_URL` | _(unset)_ | Supabase project URL for Google Sign-In. |
| `SUPABASE_ANON_KEY` | _(unset)_ | Browser-visible legacy anon key. Falls back to `SUPABASE_PUBLISHABLE_KEY`. |
| `PERSONAL_AGENT_OWNER_ID` | _(unset)_ | Workspace owner's Supabase Auth user UUID. Falls back to `SUPABASE_OWNER_ID`. |
| `SUPABASE_JWT_SECRET` | _(unset)_ | Optional server-only secret for local HS256 verification. When unset, legacy HS256 tokens are validated by Supabase Auth. |
| `PERSONAL_AGENT_ALLOW_INSECURE_LOCAL_AUTH` | _(unset)_ | Set to `1` to allow a local production-mode Docker run without a token. |
| `PERSONAL_AGENT_DATA_DIR` | `./.data` | Local JSON persistence path when `DATABASE_URL` is unset |
| `DATABASE_URL` | _(unset)_ | PostgreSQL connection string for runtime storage and migrations |
| `VAPID_PUBLIC_KEY` | _(unset)_ | Web Push public key. Configure both keys to enable **Push alerts** in Notifications. |
| `VAPID_PRIVATE_KEY` | _(unset)_ | Matching Web Push private key. Keep it on the server. |
| `VAPID_SUBJECT` | `mailto:agent@jasonkeung.com` | Contact URI supplied to push providers. |
| `GEMINI_API_KEY` | _(unset)_ | Server-side key that enables live voice calls. |
| `GEMINI_LIVE_MODEL` | `gemini-4-live` | Gemini model used for calls. |
| `PERSONAL_AGENT_HARNESS` | `fake` | Adapter for seeded and newly created agents (`fake` or `boat`) |
| `BOAT_API_KEY` | _(unset)_ | Boat API key used to provision and run Boat agents |
| `BOAT_API_URL` | `https://boat.dev/api/v1` | Boat API base URL |
| `BOAT_PERSONAL_SANDBOX_ID` | _(unset)_ | Explicit sandbox ID for `main-personal-agent` |
| `BOAT_DEV_SANDBOX_ID` | _(unset)_ | Explicit sandbox ID for `main-dev` |
| `BOAT_PERSONAL_HARNESS` | `codex` | Initial harness for Main |
| `BOAT_DEV_HARNESS` | `codex` | Initial harness for Main Dev |
| `BOAT_DEFAULT_MODEL` | _(unset)_ | Optional model override for Boat prompts |
| `BOAT_DEFAULT_REASONING_EFFORT` | _(unset)_ | Optional reasoning effort override for Boat prompts |

Enable the Google provider in Supabase Auth and add `https://agent.jasonkeung.com/` to **Authentication → URL Configuration → Redirect URLs**. Set the project URL, public key and owner UUID at runtime to enable browser Google Sign-In. Keep `PERSONAL_AGENT_AUTH_TOKEN` configured for CLI, MCP and automation clients that use it. Invited members continue to use their workspace credentials.

## Agents

Create and edit agents from **Agents** in the sidebar or mobile Home. In Boat mode, create a sandbox or attach an existing Boat box ID. The composer lists enabled agents.

Use `GET /api/agents` to list visible agents, `POST /api/agents` to create one, and `PATCH /api/agents/:id` to edit its settings. `GET /api/targets` remains an alias. Submit prompts to `POST /api/runs` with `agentId`. Run responses retain `targetId` for compatibility.

Follow-up prompts continue the latest completed conversation for the channel and agent when the sandbox and harness match. Use **New conversation** in the composer to start fresh.
