from pydantic import BaseModel


class FullProjectDocumentationResponse(BaseModel):
    success: bool
    job_id: str
    message: str
