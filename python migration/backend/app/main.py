from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.auth import AuthContextMiddleware
from app.routers import (
    admin,
    ai_estimations,
    auth,
    documentation,
    git,
    knowledge,
    schedulers,
    summaries,
    verification,
)


def create_app() -> FastAPI:
    app = FastAPI(title="Task Manager Backend")

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(AuthContextMiddleware)

    app.include_router(admin.router)
    app.include_router(auth.router)
    app.include_router(git.router)
    app.include_router(documentation.router)
    app.include_router(verification.router)
    app.include_router(ai_estimations.router)
    app.include_router(summaries.router)
    app.include_router(schedulers.router)
    app.include_router(knowledge.router)

    return app


app = create_app()
