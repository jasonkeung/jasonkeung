import os

from fastapi import FastAPI

from .mcp import router
from .resources import lifespan as resource_lifespan


def create_internal_mcp_app(lifespan=None) -> FastAPI:
    application = FastAPI(
        title="Internal Media MCP",
        lifespan=resource_lifespan if lifespan is None else lifespan,
        openapi_url=None,
    )
    application.include_router(router)

    @application.get("/health")
    def health():
        return {"status": "ok", "git_sha": os.getenv("GIT_SHA") or os.getenv("SOURCE_COMMIT") or "unknown"}

    return application


app = create_internal_mcp_app()
