from typing import Optional

from pydantic import BaseModel


class UpdateDocumentationResponse(BaseModel):
    job_id: str
    files_found: int
    message: Optional[str] = None
