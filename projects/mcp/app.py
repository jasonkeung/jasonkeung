"""Serve personal tools on the private network shared with Executor."""

import base64
import os
from pathlib import Path

from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import JSONResponse

from eightsleep import register_eightsleep_tools
from monarch import mcp
from oura import register_oura_tools


def bootstrap_monarch_session() -> None:
    """Seed session.pickle from MONARCH_SESSION_B64 once when the volume has none."""
    raw = os.environ.pop("MONARCH_SESSION_B64", "").strip()
    if not raw:
        return
    session_dir = Path(os.getenv("MONARCH_SESSION_DIR", "/data"))
    session_file = session_dir / "session.pickle"
    if session_file.exists():
        return
    session_dir.mkdir(parents=True, exist_ok=True)
    tmp_file = session_dir / ".session.pickle.tmp"
    tmp_file.write_bytes(base64.b64decode(raw))
    tmp_file.chmod(0o600)
    tmp_file.replace(session_file)


bootstrap_monarch_session()

register_oura_tools(mcp)
register_eightsleep_tools(mcp)

mcp.settings.host = os.getenv("MCP_HTTP_HOST", "0.0.0.0")
mcp.settings.port = int(os.getenv("MCP_HTTP_PORT", "8765"))
mcp.settings.streamable_http_path = "/"
mcp.settings.transport_security = TransportSecuritySettings(enable_dns_rebinding_protection=False)


@mcp.custom_route("/health", methods=["GET"])
async def health(_request: Request) -> JSONResponse:
    return JSONResponse({"status": "ok", "git_sha": os.getenv("GIT_SHA") or os.getenv("SOURCE_COMMIT") or "unknown"})


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
