from __future__ import annotations

from fastapi import APIRouter, Body, Header
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, ValidationError

from backend.services.admin import DeleteUserService, IncrementSafetyScoresService
from backend.services.change_user_password import ChangeUserPasswordService
from backend.services.errors import ServiceError

router = APIRouter(tags=["admin"])


class ChangePasswordRequest(BaseModel):
    user_id: str = Field(..., alias="userId")
    new_password: str = Field(..., alias="newPassword")

    model_config = {"populate_by_name": True}


class DeleteUserRequest(BaseModel):
    user_id: str = Field(..., alias="userId")

    model_config = {"populate_by_name": True}


class ChangePasswordResponse(BaseModel):
    message: str
    user_id: str = Field(..., alias="userId")

    model_config = {"populate_by_name": True}


class DeleteUserResponse(BaseModel):
    message: str
    deleted_user_id: str = Field(..., alias="deletedUserId")

    model_config = {"populate_by_name": True}


class MessageResponse(BaseModel):
    message: str


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    error: ErrorDetail


@router.post(
    "/change-user-password",
    response_model=ChangePasswordResponse,
    responses={
        400: {"model": ErrorResponse},
        401: {"model": ErrorResponse},
        403: {"model": ErrorResponse},
        500: {"model": ErrorResponse},
    },
)
async def change_user_password(
    payload: dict | None = Body(default=None),
    authorization: str | None = Header(default=None, alias="Authorization"),
) -> JSONResponse | ChangePasswordResponse:
    if not authorization or not authorization.startswith("Bearer "):
        return JSONResponse(
            status_code=401,
            content=ErrorResponse(error=ErrorDetail(code="unauthorized", message="Unauthorized")).model_dump(
                by_alias=True
            ),
        )

    if payload is None:
        return JSONResponse(
            status_code=400,
            content=ErrorResponse(
                error=ErrorDetail(
                    code="validation_error",
                    message="ID пользователя и новый пароль обязательны",
                )
            ).model_dump(by_alias=True),
        )

    try:
        request = ChangePasswordRequest.model_validate(payload)
    except ValidationError:
        return JSONResponse(
            status_code=400,
            content=ErrorResponse(
                error=ErrorDetail(
                    code="validation_error",
                    message="ID пользователя и новый пароль обязательны",
                )
            ).model_dump(by_alias=True),
        )

    token = authorization.replace("Bearer ", "", 1).strip()
    service = ChangeUserPasswordService.from_settings()

    try:
        result = await service.change_password(
            token=token,
            target_user_id=request.user_id,
            new_password=request.new_password,
        )
    except ServiceError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content=ErrorResponse(error=ErrorDetail(code=exc.code, message=exc.message)).model_dump(by_alias=True),
        )

    return ChangePasswordResponse(message=result.message, user_id=result.user_id)


@router.post(
    "/delete-user",
    response_model=DeleteUserResponse,
    responses={
        400: {"model": ErrorResponse},
        401: {"model": ErrorResponse},
        403: {"model": ErrorResponse},
        500: {"model": ErrorResponse},
    },
)
async def delete_user(
    payload: dict | None = Body(default=None),
    authorization: str | None = Header(default=None, alias="Authorization"),
) -> JSONResponse | DeleteUserResponse:
    if not authorization or not authorization.startswith("Bearer "):
        return JSONResponse(
            status_code=401,
            content=ErrorResponse(error=ErrorDetail(code="unauthorized", message="Unauthorized")).model_dump(
                by_alias=True
            ),
        )

    if payload is None:
        return JSONResponse(
            status_code=400,
            content=ErrorResponse(
                error=ErrorDetail(
                    code="validation_error",
                    message="ID пользователя обязателен",
                )
            ).model_dump(by_alias=True),
        )

    try:
        request = DeleteUserRequest.model_validate(payload)
    except ValidationError:
        return JSONResponse(
            status_code=400,
            content=ErrorResponse(
                error=ErrorDetail(
                    code="validation_error",
                    message="ID пользователя обязателен",
                )
            ).model_dump(by_alias=True),
        )

    token = authorization.replace("Bearer ", "", 1).strip()
    service = DeleteUserService.from_settings()

    try:
        result = await service.delete_user(token=token, target_user_id=request.user_id)
    except ServiceError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content=ErrorResponse(error=ErrorDetail(code=exc.code, message=exc.message)).model_dump(by_alias=True),
        )

    return DeleteUserResponse(message=result.message, deleted_user_id=result.deleted_user_id)


@router.post(
    "/increment-safety-scores",
    response_model=MessageResponse,
    responses={
        401: {"model": ErrorResponse},
        403: {"model": ErrorResponse},
        500: {"model": ErrorResponse},
    },
)
async def increment_safety_scores(
    authorization: str | None = Header(default=None, alias="Authorization"),
    cron_secret: str | None = Header(default=None, alias="X-Cron-Secret"),
) -> JSONResponse | MessageResponse:
    token = None
    if authorization and authorization.startswith("Bearer "):
        token = authorization.replace("Bearer ", "", 1).strip()

    service = IncrementSafetyScoresService.from_settings()

    try:
        result = await service.increment(token=token, cron_secret=cron_secret)
    except ServiceError as exc:
        return JSONResponse(
            status_code=exc.status_code,
            content=ErrorResponse(error=ErrorDetail(code=exc.code, message=exc.message)).model_dump(by_alias=True),
        )

    return MessageResponse(message=result.message)
