from datetime import datetime
from pydantic import BaseModel


class DailySummaryCacheResponse(BaseModel):
    summary_data: dict | None = None
    updated_at: datetime | None = None
