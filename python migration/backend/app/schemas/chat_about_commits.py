from pydantic import BaseModel


class ChatAboutCommitsResponse(BaseModel):
    answer: str
