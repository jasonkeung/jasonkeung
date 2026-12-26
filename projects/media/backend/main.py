import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from analytics.routes import admin_router as analytics_admin_router
from analytics.routes import track_router as analytics_track_router
from connections.routes import router as connections_router
from media.resources import lifespan
from media.router import router
from media.sharing import router as sharing_router
from wordhunt.routes import router as wordhunt_router
from wordle.routes import router as wordle_router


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
    allow_headers=["Authorization", "Content-Type", "X-Session-Id"],
    max_age=86400,
)
app.include_router(router, prefix="/api/media")
app.include_router(sharing_router, prefix="/api/media")
app.include_router(analytics_admin_router, prefix="/api/media/admin")
app.include_router(analytics_track_router, prefix="/api/media/track")
app.include_router(analytics_admin_router, prefix="/admin")
app.include_router(analytics_track_router, prefix="/track")
app.include_router(connections_router, prefix="/connections")
app.include_router(wordhunt_router, prefix="/wordhunt")
app.include_router(wordle_router, prefix="/wordle")


@app.get("/health")
def health():
    return {"status": "ok", "git_sha": os.getenv("GIT_SHA") or os.getenv("SOURCE_COMMIT") or "unknown"}
