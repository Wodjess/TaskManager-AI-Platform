"""Schemas for work reminder scheduler endpoint."""

from pydantic import BaseModel


class EdgeWorkReminderSchedulerResponse(BaseModel):
    """Response from work reminder scheduler."""
    
    success: bool
    message: str
    notifications_sent: int
    errors: list[str] = []
