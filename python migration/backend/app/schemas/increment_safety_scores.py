from pydantic import BaseModel


class IncrementSafetyScoresResponse(BaseModel):
    message: str
