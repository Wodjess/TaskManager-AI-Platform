from typing import Optional

from pydantic import BaseModel


class ProcessDocumentationQueueResponse(BaseModel):
    success: Optional[bool] = None
    file: Optional[str] = None
    message: Optional[str] = None
