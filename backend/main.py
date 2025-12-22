from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.config import settings
from backend.core.auth import AuthContextMiddleware
from backend.routes import (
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

app = FastAPI(title="Task Manager Backend")

app.add_middleware(AuthContextMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in settings.frontend_origin.split(",") if origin.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(admin.router)
app.include_router(auth.router)
app.include_router(git.router)
app.include_router(documentation.router)
app.include_router(verification.router)
app.include_router(ai_estimations.router)
app.include_router(summaries.router)
app.include_router(schedulers.router)
app.include_router(knowledge.router)
app.include_router(db_proxy.router)


@app.get("/health")
async def health_check() -> dict[str, str]:
    return {"status": "ok"}
