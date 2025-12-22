from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler, request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi import HTTPException
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import settings
from app.core.auth import AuthContextMiddleware
from app.routers import (
    admin,
    ai_estimations,
    auth,
    db_proxy,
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
        allow_origins=[origin.strip() for origin in settings.frontend_origin.split(",") if origin.strip()],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_middleware(AuthContextMiddleware)

    @app.exception_handler(HTTPException)
    async def db_proxy_http_exception_handler(request: Request, exc: HTTPException):
        if request.url.path.startswith("/db"):
            detail = exc.detail if isinstance(exc.detail, str) else "Request failed"
            return JSONResponse(
                status_code=exc.status_code,
                content={"data": None, "error": detail, "count": None},
            )
        return await http_exception_handler(request, exc)

    @app.exception_handler(RequestValidationError)
    async def db_proxy_validation_exception_handler(request: Request, exc: RequestValidationError):
        if request.url.path.startswith("/db"):
            return JSONResponse(
                status_code=422,
                content={"data": None, "error": "Invalid request payload", "count": None, "detail": exc.errors()},
            )
        return await request_validation_exception_handler(request, exc)

    app.include_router(admin.router)
    app.include_router(auth.router)
    app.include_router(db_proxy.router)
    app.include_router(git.router)
    app.include_router(documentation.router)
    app.include_router(verification.router)
    app.include_router(ai_estimations.router)
    app.include_router(summaries.router)
    app.include_router(schedulers.router)
    app.include_router(knowledge.router)

    return app


app = create_app()
