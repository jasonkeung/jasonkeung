import asyncio
import os
import signal
from contextlib import ExitStack, nullcontext

import uvicorn

from main import app as public_app
from media.auth import configured_mcp_service_secret
from media.config import configured_owner_id
from media.internal_mcp import app as internal_app
from media.resources import lifespan


class Server(uvicorn.Server):
    def capture_signals(self):
        return nullcontext()


async def _serve(applications):
    loop = asyncio.get_running_loop()
    with ExitStack() as stack:
        servers = []
        for app, port in applications:
            config = uvicorn.Config(app, host="0.0.0.0", port=port)
            socket = stack.enter_context(config.bind_socket())
            servers.append((Server(config), socket))

        def stop():
            for server, _ in servers:
                server.should_exit = True

        for signum in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(signum, stop)
            stack.callback(loop.remove_signal_handler, signum)

        tasks = [asyncio.create_task(server.serve(sockets=[socket])) for server, socket in servers]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            stop()
            await asyncio.gather(*tasks)
        if not all(server.started for server, _ in servers):
            raise RuntimeError("Media server failed to start")


async def run():
    internal_enabled = configured_mcp_service_secret() is not None
    if internal_enabled and configured_owner_id() is None:
        raise RuntimeError("MEDIA_OWNER_ID must be a valid UUID when MEDIA_MCP_SERVICE_SECRET is set")

    public_port = int(os.getenv("PORT") or "8000")
    if not internal_enabled:
        await _serve([(public_app, public_port)])
        return

    internal_port = int(os.getenv("MEDIA_MCP_PORT") or "8001")
    async with lifespan(public_app):
        internal_app.state.db_pool = public_app.state.db_pool
        internal_app.state.http_client = public_app.state.http_client
        try:
            await _serve([(public_app, public_port), (internal_app, internal_port)])
        finally:
            del internal_app.state.db_pool
            del internal_app.state.http_client


if __name__ == "__main__":
    asyncio.run(run())
