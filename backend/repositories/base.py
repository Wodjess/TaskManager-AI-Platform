from __future__ import annotations

from typing import Generic, Sequence, TypeVar

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.db.base import Base

ModelT = TypeVar("ModelT", bound=Base)


class BaseRepository(Generic[ModelT]):
    def __init__(self, session: AsyncSession, model: type[ModelT]) -> None:
        self.session = session
        self.model = model

    async def create(self, instance: ModelT) -> ModelT:
        self.session.add(instance)
        await self.session.flush()
        return instance

    async def get_by_id(self, record_id: object) -> ModelT | None:
        return await self.session.get(self.model, record_id)

    async def list_all(self) -> Sequence[ModelT]:
        result = await self.session.execute(select(self.model))
        return result.scalars().all()

    async def update(self, instance: ModelT) -> ModelT:
        merged = await self.session.merge(instance)
        await self.session.flush()
        return merged

    async def delete(self, record_id: object) -> None:
        await self.session.execute(delete(self.model).where(self.model.id == record_id))
