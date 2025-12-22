from pydantic import BaseModel


class DocumentationChatResponse(BaseModel):
    answer: str
