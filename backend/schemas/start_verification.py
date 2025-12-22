from pydantic import BaseModel


class StartVerificationResponse(BaseModel):
    jobId: str
    status: str
    message: str
