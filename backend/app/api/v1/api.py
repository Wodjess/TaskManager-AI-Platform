from fastapi import APIRouter

from app.api.v1.routers import auth, profiles, workspaces

api_router = APIRouter()
api_router.include_router(auth.router)
api_router.include_router(workspaces.router)
api_router.include_router(profiles.router)
