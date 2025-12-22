from pydantic import BaseModel


class TasksKnowledgeChatResponse(BaseModel):
    answer: str
