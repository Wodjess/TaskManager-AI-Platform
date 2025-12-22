from pydantic import BaseModel


class ChangeUserPasswordResponse(BaseModel):
    message: str
    userId: str
