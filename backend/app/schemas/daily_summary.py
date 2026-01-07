from datetime import datetime, timezone
from pydantic import BaseModel, field_serializer


class DailySummaryCacheResponse(BaseModel):
    summary_data: dict | None = None
    updated_at: datetime | None = None

    @field_serializer('updated_at')
    def serialize_updated_at(self, value: datetime | None) -> str | None:
        if value is None:
            return None
        # Ensure UTC timezone is explicit in ISO format
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()
