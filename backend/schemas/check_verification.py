from typing import Any, Optional

from pydantic import BaseModel


class CheckVerificationResponse(BaseModel):
    jobId: str
    status: str
    result: Optional[Any] = None
    errorMessage: Optional[str] = None
    createdAt: Optional[str] = None
    updatedAt: Optional[str] = None
    completedAt: Optional[str] = None
