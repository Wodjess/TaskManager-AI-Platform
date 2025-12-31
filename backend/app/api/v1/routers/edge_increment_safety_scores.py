from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_db, require_cron_secret
from app.schemas.edge_increment_safety_scores import EdgeIncrementSafetyScoresResponse

router = APIRouter(prefix="/edge", tags=["edge-cron"])


@router.post(
    "/increment-safety-scores",
    response_model=EdgeIncrementSafetyScoresResponse,
)
async def increment_safety_scores(
    db: AsyncSession = Depends(get_db),
    _: None = Depends(require_cron_secret),
) -> EdgeIncrementSafetyScoresResponse:
    try:
        await db.execute(text("SELECT public.increment_monthly_safety_scores();"))
        await db.commit()
    except Exception as exc:
        await db.rollback()
        return EdgeIncrementSafetyScoresResponse(
            success=False,
            data={"message": f"Failed to increment safety scores: {exc}"},
        )

    return EdgeIncrementSafetyScoresResponse(
        success=True,
        data={"message": "Safety scores incremented successfully"},
    )
