from pydantic import BaseModel


class EstimateTaskHoursResponse(BaseModel):
    hours: float
    taskId: str
