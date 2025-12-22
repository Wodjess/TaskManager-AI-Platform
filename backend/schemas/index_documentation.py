from pydantic import BaseModel


class IndexDocumentationSummary(BaseModel):
    total: int
    indexed: int
    updated: int
    deleted: int
    errors: int


class IndexDocumentationResponse(BaseModel):
    success: bool
    summary: IndexDocumentationSummary
