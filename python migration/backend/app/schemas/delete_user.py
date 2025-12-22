from pydantic import BaseModel


class DeleteUserResponse(BaseModel):
    message: str
    deletedUserId: str
