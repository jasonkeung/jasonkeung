# Coolify deployment

All four applications build from `main` in `jasonkeung/jasonkeung` using the
Dockerfile build pack. Coolify treats Dockerfile locations as relative to the
base directory. Deploy from a commit that passed **Dummi required checks**.

| Coolify application | Base directory | Dockerfile location | Container port | Health probe |
| --- | --- | --- | --- | --- |
| `jasonkeung-web` | `/` | `/projects/site/web/Dockerfile` | 80 | Coolify HTTP `GET /healthz` |
| `jasonkeung-api` | `/projects/media/backend` | `/Dockerfile` | 8000 | Coolify HTTP `GET /health` using container-local curl |
| `jasonkeung-personal-agent` | `/` | `/projects/personal-agent/Dockerfile` | 3030 by default | Image HTTP `GET /healthz` on `PORT`. The Coolify probe is currently disabled. |
| `jasonkeung-worker` | `/projects/media` | `/worker/Dockerfile` | None. The Coolify record lists 8000. | No HTTP listener or health probe. Check process logs and job progress. |

The web resource serves `jasonkeung.com` and `www.jasonkeung.com`. Personal Agent
serves `agent.jasonkeung.com`. The web build uses `https://api.jasonkeung.com`
as its API origin. The API resource has no hostname set in Coolify, so verify
the external route separately from its in-container probe. The worker has no
public route.

## Watch paths

Existing Coolify watch paths and the target configuration for this release are
below. Enter one glob per line in each resource's watch-path field.

| Resource | Current watch paths | Release update |
| --- | --- | --- |
| Web | `projects/site/web/**`, `packages/design-system/**`, `package.json`, `package-lock.json`, `.npmrc` | Remove `.npmrc` and add `projects/personal-agent/package.json`. |
| API | `projects/media/backend/**` | Keep the current glob. |
| Personal Agent | `projects/personal-agent/**`, `packages/design-system/**`, `package.json`, `package-lock.json`, `.npmrc` | Remove `.npmrc` and add `projects/site/web/package.json`. |
| Worker | `projects/media/worker/**`, `projects/media/backend/media/config.py`, `projects/media/backend/media/storage.py` | Add `projects/media/backend/media/__init__.py`. Apply schema changes before any worker deployment that depends on them. |

Both Node images copy both workspace manifests before running `npm ci`.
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
- **Personal Agent** uses its own `DATABASE_URL`, `PERSONAL_AGENT_HARNESS`,
  and the `BOAT_*` settings for Boat mode. For Google Sign-In, set
  `SUPABASE_URL`, `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEY`) and
  `PERSONAL_AGENT_OWNER_ID` (the owner's Supabase Auth user UUID, with
  `SUPABASE_OWNER_ID` as a fallback). Optionally set the server-only
  `SUPABASE_JWT_SECRET` for local HS256 verification. Enable the Google
  provider and add `https://agent.jasonkeung.com/` to Supabase Auth **Redirect URLs**.
  Keep `PERSONAL_AGENT_AUTH_TOKEN` available for CLI, MCP, and automation.
  Production startup requires either the complete Supabase configuration
  or a non-blank workspace token. If you override 3030, set `PORT` to match
  Coolify's exposed port and probe.
  If using the JSON store, mount a persistent volume at `/app/.data`.
  [Personal Agent environment reference](../projects/personal-agent/README.md#environment-variables)
- **Worker** uses the same Media `DATABASE_URL` as the API on the `coolify`
  Docker network and the archive-scoped `MEDIA_R2_*` settings. Set the
  `MEDIA_EMBEDDING_*`, `MEDIA_VISION_*`, and `MEDIA_STT_*` settings or
  provider keys at runtime when the corresponding jobs are enabled.
  [Worker configuration](../projects/media/worker/README.md#running-the-worker)

**Keep runtime secrets set to `is_buildtime: false` and `is_runtime: true`
in Coolify, including preview configurations.** Review the API, Personal Agent,
and worker before redeploying. This covers database URLs, auth tokens, Boat
keys, R2 keys, and provider credentials. Coolify passes build-time variables
into the build environment.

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
4. Deploy the web image with the verified API origin. Personal Agent can
   deploy independently. Its server applies numbered migrations in order
   at startup under a PostgreSQL advisory lock. To apply them separately from
   a checkout of the release, use `npm run migrate -w @jasonkeung/personal-agent`
   with that app's `DATABASE_URL` exported.
   [Personal Agent migrations](../projects/personal-agent/migrations/)

## Drive canonical cutover

Keep `https://drive.jasonkeung.com/` as the canonical Media origin. The web
application renders Media at `/` for this hostname, so preserve the original
Host in the Drive proxy. Route both `/` and `/assets/*` to the web image.
The Drive manifest at `/assets/manifest-media-drive.json` starts at and is
scoped to `/`. The apex site links to Drive. Local and temporary hosts can use
`/media` and `/assets/manifest-media.json`.

Before routing traffic, allow `https://drive.jasonkeung.com/` as a Supabase
OAuth redirect URL and add `https://drive.jasonkeung.com` to the API's
`MEDIA_WEB_ORIGINS`. The macOS app uses the Drive origin, the HTTPS API
origin, and its own `com.jasonkeung.dummimedia://auth/callback` redirect.
Keep the previous route available until the replacement passes verification.

## Verify and roll back

1. Verify web `/healthz`, `/games/wordle`, `/design`, and the Drive root.
   Confirm that HTML uses `Cache-Control: no-cache`, both Media manifests
   return JSON, hashed bundles are immutable, and missing assets return 404.
2. Verify `https://api.jasonkeung.com/health` and run
   `curl -fsS http://127.0.0.1:8000/health` inside the API container.
   Use a test account to verify OAuth, a synthetic game-history write, and a
   Media catalog read from Drive.
3. Verify `https://agent.jasonkeung.com/healthz` and that `/api/channels`
   returns 401 without a token and 200 with a valid token. Check startup logs
   for migration failures and confirm that the expected store is in use.
4. Check worker logs for queue and storage errors and confirm that a synthetic
   upload produces its derivative. Preserve pending jobs and original objects
   during rollback.
5. On a regression, redeploy the last healthy image or commit for the affected
   resource and restore the previous proxy route if traffic was switched.
   Pause the worker if its image and the queue schema are incompatible.
   Verify schema compatibility before rolling back an API or worker image.
   Coordinate any schema reversal or backup restore separately with the
   database operator to protect writes made since deployment. Repeat the smoke
   checks before resuming traffic and job processing.
