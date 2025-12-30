from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.routers.edge_estimate_commit_hours import _get_cron_secret_value
from app.core.deps import get_db
from app.schemas.edge_increment_safety_scores import EdgeIncrementSafetyScoresResponse

router = APIRouter(prefix="/edge", tags=["edge-ai"])


async def _validate_cron_secret(request: Request, db: AsyncSession) -> None:
    cron_secret = request.headers.get("x-cron-secret")
    expected_secret = await _get_cron_secret_value(db)
    if not cron_secret or not expected_secret or cron_secret != expected_secret:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        )


@router.post(
    "/increment-safety-scores",
    response_model=EdgeIncrementSafetyScoresResponse,
)
async def increment_safety_scores(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> EdgeIncrementSafetyScoresResponse:
    await _validate_cron_secret(request, db)

    try:
        await db.execute(text("SELECT public.increment_monthly_safety_scores();"))
        await db.commit()
    except Exception as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to increment safety scores",
        ) from exc

    return EdgeIncrementSafetyScoresResponse(
        success=True,
        data={"message": "Safety scores incremented successfully"},
    )
