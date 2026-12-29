# Coolify deployment

All services running on `jason-vps` must be added to and managed through Coolify,
building from `main` in `jasonkeung/jasonkeung` using the Dockerfile build pack.
Do not deploy standalone manual Docker Compose stacks on the VPS. Coolify treats
Dockerfile locations as relative to the base directory. Deploy from a commit that
passed **Dummi required checks**.

| Coolify application | Base directory | Dockerfile location | Container port | Health probe |
| --- | --- | --- | --- | --- |
| `jasonkeung-web` | `/` | `/projects/site/web/Dockerfile` | 80 | Coolify HTTP `GET /healthz` |
| `jasonkeung-paper` (pilot) | `/projects/trading` | `/Dockerfile` | None | Image checks snapshot freshness. See [setup](../projects/trading/README.md#live-kalshi-pilot). |
| `jasonkeung-api` | `/projects/media/backend` | `/Dockerfile` | 8000 | Coolify HTTP `GET /health` using container-local curl |
| `jasonkeung-worker` | `/projects/media` | `/worker/Dockerfile` | None. The Coolify record lists 8000. | No HTTP listener or health probe. Check process logs and job progress. |
| `jasonkeung-executor` | `/projects/mcp` | `/Dockerfile` | 8765 | Coolify HTTP `GET /health` |
| `jasonkeung-inference` | `/projects/inference` | `/Dockerfile` | 8000 | Coolify HTTP `GET /health` (mount external volume `root_inference_data:/data/inference` and preserve `.env` secrets) |

The web resource serves `jasonkeung.com` and `www.jasonkeung.com`. The web build
uses `https://api.jasonkeung.com` as its API origin. The API resource has no
hostname set in Coolify, so verify the external route separately from its
in-container probe. The worker has no public route.

## Watch paths

Existing Coolify watch paths and the target configuration for this release are
below. Enter one glob per line in each resource's watch-path field.

| Resource | Current watch paths | Release update |
| --- | --- | --- |
| Web | `projects/site/web/**`, `packages/design-system/**`, `package.json`, `package-lock.json`, `.npmrc` | Remove `.npmrc`. |
| Paper | `projects/trading/**` | Single writer, shared dashboard directory. |
| API | `projects/media/backend/**` | Keep the current glob. |
| Worker | `projects/media/worker/**`, `projects/media/backend/media/config.py`, `projects/media/backend/media/storage.py` | Add `projects/media/backend/media/__init__.py`. Apply schema changes before any worker deployment that depends on them. |
| Inference | `projects/inference/**` | Auto-deploy on push to `main`. |

The web image copies the web and design-system manifests before running `npm ci`.
For releases that require a database change, coordinate Deploy on push and
apply the migration before starting the dependent containers.

## Build arguments and runtime environment

- **Web** uses the browser-visible build arguments `VITE_API_URL`,
  `VITE_SUPABASE_URL`, and `VITE_SUPABASE_ANON_KEY`. Use the HTTPS API origin
  without a trailing slash and the Supabase publishable or legacy anon key.
  Set `is_buildtime: true` for these variables and rebuild the image when they change.
- **API** uses `DATABASE_URL` and `SUPABASE_URL`. For legacy HS256 tokens,
  set `SUPABASE_JWT_SECRET` for local verification or `SUPABASE_ANON_KEY`
  for verification through Supabase Auth. Set `MEDIA_WEB_ORIGINS` to the
  allowed browser origins, `MEDIA_OWNER_ID` to the archive owner, and the
  scoped `MEDIA_R2_*` settings from the environment template. Configure
  optional `MEDIA_EMBEDDING_*` and `MEDIA_TRANSLATE_*` settings at runtime.
  [API environment template](../projects/media/backend/.env.example)
- **Worker** uses the same Media `DATABASE_URL` as the API on the `coolify`
  Docker network and the archive-scoped `MEDIA_R2_*` settings. Set the
  `MEDIA_EMBEDDING_*`, `MEDIA_VISION_*`, and `MEDIA_STT_*` settings or
  provider keys at runtime when the corresponding jobs are enabled.
  [Worker configuration](../projects/media/worker/README.md#running-the-worker)

**Keep runtime secrets set to `is_buildtime: false` and `is_runtime: true`
in Coolify, including preview configurations.** Review the API and worker before
redeploying. This covers database URLs, auth tokens, R2 keys, and provider
credentials. Coolify passes build-time variables into the build environment.

## Database ownership and release order

1. Record the last healthy deployment for each affected app and take a
   database backup before schema changes.
2. The database operator provisions the Media and Games PostgreSQL database
   with pgvector and applies the
   [standalone schema](../projects/media/backend/migrations/standalone_schema.sql)
   on a fresh instance. This schema combines the Games and Media migrations
   without Supabase-specific Auth tables and roles. Apply later schema changes
   through the database release procedure before deploying the API and worker.
   Supabase remains the identity provider.
3. Deploy the API first and verify its health, authentication, and catalog
   reads. Deploy the worker once the queue schema and scoped R2 configuration
   are ready. Verify a synthetic job reaches completion.
4. Deploy the web image with the verified API origin.

## Drive canonical cutover

Keep `https://drive.jasonkeung.com/` as the canonical Media origin. The web
application renders Media at `/` for this hostname, so preserve the original
Host in the Drive proxy. Route both `/` and `/assets/*` to the web image.
Preserve the query string on the root route. Private links use `/?video=<id>`,
`/?photo=<id>`, and `/?edit=<id>`. They require existing library access. Google
sign-in returns to the allowlisted root and the app restores the selection
from session storage. No additional OAuth redirect URLs are required.
The Drive manifest at `/assets/manifest-media-drive.json` starts at and is
scoped to `/`. The apex site links to Drive. Local and temporary hosts can use
`/media` and `/assets/manifest-media.json`.

Before routing traffic, allow `https://drive.jasonkeung.com/` as a Supabase
OAuth redirect URL and add `https://drive.jasonkeung.com` to the API's
`MEDIA_WEB_ORIGINS`. The macOS app uses the Drive origin, the HTTPS API
origin, and its own `com.jasonkeung.dummimedia://auth/callback` redirect.
Keep the previous route available until the replacement passes verification.

### Edit sharing

Deploy the media API with migration `0088_media_edit_sharing.sql` before using the sharing controls. Existing edits and new renders default to private. The owner opens `?edit=<id>` to manage an edit. Share → Copy viewer link produces a separate playback page.

- Private viewer links (`?watch=<id>`) require sign-in. Invitations match the verified email returned by Supabase Auth using the API's `SUPABASE_URL` and `SUPABASE_ANON_KEY`. The mail button opens a draft for the owner to send.
- Anyone with the link can watch without signing in. Keep the entire `#key=…` fragment when copying. Treat it as a secret and exclude it from logs and analytics. Resetting the link or changing modes invalidates the key.
- Public edits also appear at `/?tab=public`. Only the finished render is shared.

Revocation prevents new playback grants. Previously issued playback URLs remain valid for up to five minutes.

## Verify and roll back

1. Verify web `/healthz`, `/games/wordle`, `/design`, and the Drive root.
   Confirm that HTML uses `Cache-Control: no-cache`, both Media manifests
   return JSON, hashed bundles are immutable, and missing assets return 404.
2. Verify `https://api.jasonkeung.com/health` and run
   `curl -fsS http://127.0.0.1:8000/health` inside the API container.
   Use a test account to verify OAuth, a synthetic game-history write, and a
   Media catalog read from Drive.
3. Check worker logs for queue and storage errors and confirm that a synthetic
   upload produces its derivative. Preserve pending jobs and original objects
   during rollback.
4. On a regression, redeploy the last healthy image or commit for the affected
   resource and restore the previous proxy route if traffic was switched.
   Pause the worker if its image and the queue schema are incompatible.
   Verify schema compatibility before rolling back an API or worker image.
   Coordinate any schema reversal or backup restore separately with the
   database operator to protect writes made since deployment. Repeat the smoke
   checks before resuming traffic and job processing.

## Immutable images, `git_sha` health, and live WebMCP verification

Every push to `main` builds, smoke-tests, and publishes immutable container images to GHCR tagged with the commit SHA (`ghcr.io/jasonkeung/jasonkeung-<service>:<sha>` and `:latest`) for `web`, `api`, `worker`, `inference`, and `mcp`. Switching a Coolify app to pull its GHCR image makes rollbacks deterministic and instant (re-deploying the previous `<sha>` tag without rebuilding).

- **Build identity (`git_sha`):**
  - Web exposes `GET /version.json` (`{"status":"ok","git_sha":"<sha>"}`, `Cache-Control: no-store`) alongside `GET /healthz`.
  - API, Inference, and MCP return `{"status":"ok","git_sha":"<sha>"}` from `GET /health`.
- **Live WebMCP verifier (`scripts/verify-live.mjs`):**
  - Polls `--sha-url` endpoints until `--expect-sha` matches, then opens affected live routes in headless Playwright with `document.modelContext` shimmed to check WebMCP tool registration, `snapshot()`, console/page/HTTP errors, and horizontal overflow.
  - For private/owner routes (`/`, `/inference`, `/admin`), pass `--auth` with `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `TEST_EMAIL` (`jason.keungg+test@gmail.com`), and `TEST_PASSWORD` (created as an auto-confirmed email/password user in Supabase). Operator access in Inference can be overridden or revoked via `INFERENCE_OPERATOR_EMAILS`.
- **Coolify failure webhook → Warp Factory:**
  - Create an incoming webhook in Warp Factory to obtain a URL and `webhook_id`, point Coolify **Notifications → Webhook** (Deployment Failed / Container Status Changes) at that URL, and add `factory/automations/coolify-failure/automation.md` with `provider: webhook`, `event: received`, and `filter.webhook_ids: [<webhook_id>]`.

## Media MCP in Executor

On `jasonkeung-api`, set `MEDIA_MCP_SERVICE_SECRET` through Coolify's secret
settings and set `MEDIA_OWNER_ID` to the archive owner's UUID. The backend
starts an internal listener on port `8001` alongside the API on port `8000`.
Keep port `8001` on the shared `coolify` network without publishing it or
assigning a proxy route. In Executor, configure the `media` Streamable HTTP
upstream at `http://jasonkeung-api:8001/mcp` with the header
`Authorization: Bearer <MEDIA_MCP_SERVICE_SECRET>`. Drive's public API no
longer exposes `/api/media/mcp`. Agents connect to Executor's authenticated
`/mcp` endpoint.
