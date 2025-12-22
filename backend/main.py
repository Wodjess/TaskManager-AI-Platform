from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.config import settings
from backend.core.auth import AuthContextMiddleware
from backend.routes.auth import router as auth_router
from backend.routes.change_user_password import router as change_user_password_router

app = FastAPI(title="Task Manager Backend")

app.add_middleware(AuthContextMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in settings.frontend_origin.split(",") if origin.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router)
app.include_router(change_user_password_router)


@app.get("/health")
async def health_check() -> dict[str, str]:
    return {"status": "ok"}
