from pydantic import BaseModel


class ContinueVerificationChatResponse(BaseModel):
    response: str
