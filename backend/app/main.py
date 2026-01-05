import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1.api import api_router
from app.core.config import settings

app = FastAPI(title="Task Manager API")

logger = logging.getLogger(__name__)
if settings.jwt_secret_key == "change-me":
    logger.warning("JWT_SECRET_KEY is set to the insecure default 'change-me'.")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    # Bearer-token auth: credentials are not required for CORS.
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.get("/health")
async def health() -> dict:
    return {"status": "ok"}

app.include_router(api_router, prefix="/api/v1")
