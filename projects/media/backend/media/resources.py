from contextlib import AsyncExitStack, asynccontextmanager

import httpx
from fastapi import FastAPI

from db import create_pool

from .schema import ensure_media_schema


@asynccontextmanager
async def lifespan(application: FastAPI):
    async with AsyncExitStack() as stack:
        if not hasattr(application.state, "db_pool"):
            pool = create_pool()
            if pool is not None:
                stack.callback(pool.close)
            application.state.db_pool = pool
            stack.callback(delattr, application.state, "db_pool")
            ensure_media_schema(pool)

        if not hasattr(application.state, "http_client"):
            client = stack.enter_context(
                httpx.Client(
                    timeout=30.0,
                    limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
                )
            )
            application.state.http_client = client
            stack.callback(delattr, application.state, "http_client")

        yield
