# Media control plane

The API lives at `/api/media`. Apply `backend/migrations/0080_media_catalog.sql`
through your Supabase migration procedure before enabling clients. It
requires pgvector with HNSW support. The automated Dice migration gate does
not apply media migrations. The backend uses its uncached Supabase
service-role client. Configure `MEDIA_R2_ACCOUNT_ID`, `MEDIA_R2_ACCESS_KEY_ID`,
and `MEDIA_R2_SECRET_ACCESS_KEY` through the runtime secret manager. Scope the
credentials to the R2 bucket configured in `MEDIA_R2_BUCKET`. Set
`MEDIA_OWNER_ID` to the UUID of the allowed Supabase Auth user. Allow
`GET` and `HEAD` from the exact web origin in the bucket's CORS configuration.

## API access

The allowlisted Supabase owner can create or update devices, administer
tokens, and view jobs. Device creation defaults `auto_clear_verified` to
false. Only the owner can change it. There is no camera-clear or original
deletion endpoint.

`POST /tokens` accepts `name` and `scopes` and returns the `dm_` secret once.
Store it securely and send it as `Authorization: Bearer`. `GET /tokens`
returns metadata only. `DELETE /tokens/{token_id}` revokes the token; URLs
signed before revocation remain valid until they expire.

- `ingest:write`: list devices, look up assets by SHA-256, and ingest.
- `catalog:read`: list devices and read asset metadata, including by hash.
- `media:presign`: request storage URLs. When combined with `catalog:read`,
  this also includes URLs for ready thumbnails and proxies in catalog reads.
- `annotations:write` and `edits:write` are reserved for future routes.

### Direct ingest

1. Register a device with an owner JWT and give the uploader its ID and an
   `ingest:write` token.
2. Send `device_id`, `filename`, lowercase hexadecimal `sha256`, integer
   `size_bytes`, and base64 `content_md5` to `POST /ingest/presign`. The
   response either confirms an existing object or provides a URL and exact
   headers for a one-hour conditional, single-part PUT. Use all returned
   header values, including `If-None-Match: *`; a race can return R2 `412`.
3. Send the same fields plus the upload's `etag` to `POST /ingest/complete`.
   For a deduplication retry without a PUT, use the hex MD5 of the local file
   as the expected single-part ETag. You can include an ISO 8601 `captured_at`
   with its UTC offset. Complete checks the current storage metadata against
   the submitted size, ETag, MD5 and signed SHA-256 metadata. R2 validates MD5
   during PUT; the uploading client computes SHA-256. The API does not
   download the object to recompute SHA-256.
4. A successful completion returns the verified asset and atomically
   enqueues `extract_metadata` and `generate_proxy`. Retrying completion does
   not reset jobs. Do not use the catalog hash lookup alone as evidence to
   remove a local camera file.

`GET /assets` returns `{assets, next_offset}`. Pass `offset` and `limit`
(1–100); filters are `media_type`, `device_id`, and `status`. Results are
ordered by capture time, then creation time and ID, newest first. Assets
without a capture time sort after dated assets. `GET /assets/{asset_id}/url`
accepts `kind=original|proxy|thumbnail` and `download=0|1`. Read URLs expire
after five minutes.

## Adopt the existing archive

Run only as an approved release operation after the migration. From
`projects/media/backend/`, activate the backend virtual environment and run
`python -m media.backfill --owner-id "$MEDIA_OWNER_ID"` to count eligible
objects. Optionally supply `--prefix` to limit the listing and
`--camera-timezone` with an IANA timezone for timestamps in DJI filenames.
Without a timezone, the CLI leaves those timestamps unset.

Run the same command with `--apply` to register eligible objects and queue
their jobs. The command checks that the supplied Auth user is the allowlisted
owner before writing. It preserves exact `<source-prefix>/DCIM/...` keys,
does not download or upload objects, and leaves SHA-256 unset. A rerun does
not duplicate catalog rows or jobs.

## Media tools in Executor

Set `MEDIA_MCP_SERVICE_SECRET` and a valid `MEDIA_OWNER_ID` on the backend
to enable the internal listener started by `python serve.py`.
`MEDIA_MCP_PORT` defaults to `8001`. Configure the Executor upstream named
`media` with `http://jasonkeung-api:8001/mcp` and
`Authorization: Bearer <MEDIA_MCP_SERVICE_SECRET>`. The service principal is
bound to the configured owner and can read the catalog, write annotations
and edits, and presign media URLs. The public API on port `8000` does not
serve `/api/media/mcp`. Drive and macOS sync still use the public REST API.
