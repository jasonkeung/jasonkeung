import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from inference.router import router as inference_router

app = FastAPI(title="Jason Keung Inference")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        origin.strip()
        for origin in os.getenv(
            "INFERENCE_WEB_ORIGINS",
            "https://jasonkeung.com,https://www.jasonkeung.com,http://127.0.0.1:8080,http://localhost:8080",
        ).split(",")
        if origin.strip()
    ],
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
    max_age=86400,
)
app.include_router(inference_router, prefix="/inference")


@app.get("/health")
def health():
    return {"status": "ok", "git_sha": os.getenv("GIT_SHA") or os.getenv("SOURCE_COMMIT") or "unknown"}
