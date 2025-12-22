from fastapi import FastAPI

from backend.routes.change_user_password import router as change_user_password_router

app = FastAPI(title="Task Manager Backend")


app.include_router(change_user_password_router)


@app.get("/health")
async def health_check() -> dict[str, str]:
    return {"status": "ok"}
