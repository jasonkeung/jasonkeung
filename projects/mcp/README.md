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
