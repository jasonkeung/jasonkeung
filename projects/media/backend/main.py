import os
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from connections.routes import router as connections_router
from db import create_pool
from media.router import router
from media.schema import ensure_media_schema
from wordhunt.routes import router as wordhunt_router
from wordle.routes import router as wordle_router


@asynccontextmanager
async def lifespan(application: FastAPI):
    pool = create_pool()
    http_client = httpx.Client(
        timeout=30.0, limits=httpx.Limits(max_connections=32, max_keepalive_connections=16)
    )
    application.state.db_pool = pool
    application.state.http_client = http_client
    try:
        ensure_media_schema(pool)
        yield
    finally:
        http_client.close()
        if pool is not None:
            pool.close()


app = FastAPI(title="Jason Keung Media", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in os.getenv(
            "MEDIA_WEB_ORIGINS", "http://127.0.0.1:8080,http://localhost:8080"
        ).split(",")
        if origin.strip()
    ],
    allow_methods=["GET", "POST", "DELETE", "PATCH", "PUT", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    max_age=86400,
)
app.include_router(router, prefix="/api/media")
app.include_router(connections_router, prefix="/connections")
app.include_router(wordhunt_router, prefix="/wordhunt")
app.include_router(wordle_router, prefix="/wordle")


@app.get("/health")
def health():
    return {"status": "ok"}
