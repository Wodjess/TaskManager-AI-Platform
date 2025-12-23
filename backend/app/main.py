from fastapi import FastAPI

from app.api.v1.routers import auth

app = FastAPI(title="Task Manager API")

app.include_router(auth.router)
