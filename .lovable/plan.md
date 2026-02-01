
# План: Исправление ошибки 410 Gone при push-уведомлениях

## Диагностика проблемы

Ошибка `410 Gone: push subscription has unsubscribed or expired` возникает, когда:
1. Браузер отзывает push-подписку (очистка кэша, истечение срока, переустановка браузера)
2. Сервер пытается отправить уведомление на устаревший endpoint
3. Push-сервис (FCM/Mozilla) возвращает 410 Gone

## Текущее поведение

Код уже обрабатывает ошибку 410 и удаляет невалидные подписки **после** неудачной отправки. Но проблема в том, что:
- Старые подписки остаются в БД и генерируют ошибки при каждой отправке
- При новой подписке старые подписки того же пользователя не очищаются

## Решение

### 1. Улучшить очистку при подписке

При создании новой подписки удалять старые подписки того же пользователя (кроме текущего endpoint).

### 2. Добавить endpoint для очистки устаревших подписок

Добавить возможность проверить и очистить все невалидные подписки.

---

## Изменения

### Файл: `backend/app/db/models/push_subscription.py`

#### Добавить метод удаления старых подписок

```python
@classmethod
async def delete_other_subscriptions(
    cls, db: AsyncSession, user_id: UUID, keep_endpoint: str
) -> int:
    """Delete all subscriptions for user except the specified endpoint."""
    from sqlalchemy import delete
    
    result = await db.execute(
        delete(cls).where(
            cls.user_id == user_id,
            cls.endpoint != keep_endpoint
        )
    )
    await db.commit()
    return result.rowcount
```

### Файл: `backend/app/api/v1/routers/push_notifications.py`

#### Обновить endpoint `/subscribe`

При подписке удалять старые подписки того же пользователя:

```python
@router.post("/subscribe", response_model=PushSubscriptionResponse)
async def subscribe(
    payload: PushSubscriptionCreate,
    db: AsyncSession = Depends(get_db),
    current_user: AuthCredentials = Depends(get_current_user),
) -> PushSubscriptionResponse:
    """Subscribe to push notifications."""
    # Create or update subscription
    await PushSubscription.create_subscription(
        db=db,
        user_id=current_user.id,
        endpoint=payload.endpoint,
        p256dh=payload.p256dh,
        auth=payload.auth,
    )
    
    # Clean up old subscriptions for this user (different endpoints)
    deleted_count = await PushSubscription.delete_other_subscriptions(
        db=db,
        user_id=current_user.id,
        keep_endpoint=payload.endpoint,
    )
    if deleted_count > 0:
        logger.info(f"Cleaned up {deleted_count} old subscriptions for user {current_user.id}")
    
    return PushSubscriptionResponse(
        success=True,
        message="Подписка на уведомления активирована",
    )
```

### Файл: `backend/app/services/push_notifications.py`

#### Улучшить логирование и обработку ошибок

Добавить более информативное логирование:

```python
except WebPushException as e:
    status_code = e.response.status_code if e.response else None
    logger.warning(
        f"Push notification failed for subscription {subscription.id}: "
        f"status={status_code}, endpoint={subscription.endpoint[:50]}..."
    )
    # If subscription is expired or invalid, mark for deletion
    if status_code in (404, 410):
        failed_endpoints.append(subscription.endpoint)
```

---

## Сводка изменений

| Файл | Изменение |
|------|-----------|
| `backend/app/db/models/push_subscription.py` | Добавить метод `delete_other_subscriptions` |
| `backend/app/api/v1/routers/push_notifications.py` | Вызывать очистку старых подписок при `/subscribe` |
| `backend/app/services/push_notifications.py` | Улучшить логирование ошибок |

---

## Результат

После изменений:
- При каждой новой подписке старые endpoint'ы пользователя удаляются
- Ошибки 410 Gone будут возникать только один раз (до следующей подписки)
- Логи будут более информативными для отладки
