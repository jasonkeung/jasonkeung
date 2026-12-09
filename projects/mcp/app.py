"""Serve personal tools on the private network shared with Executor."""

import os

from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import JSONResponse

from beli import register_beli_tools
from eightsleep import register_eightsleep_tools
from monarch import mcp
from oura import register_oura_tools

register_oura_tools(mcp)
register_eightsleep_tools(mcp)
register_beli_tools(mcp)

mcp.settings.host = os.getenv("MCP_HTTP_HOST", "0.0.0.0")
mcp.settings.port = int(os.getenv("MCP_HTTP_PORT", "8765"))
mcp.settings.streamable_http_path = "/"
mcp.settings.transport_security = TransportSecuritySettings(enable_dns_rebinding_protection=False)


@mcp.custom_route("/health", methods=["GET"])
async def health(_request: Request) -> JSONResponse:
    return JSONResponse({"status": "ok"})


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
