

# План: Улучшение обработки ошибок push-уведомлений

## Проблема

Ошибка `status=None` означает, что `WebPushException` выбрасывается без объекта `response`. Это происходит при:
- Сетевых ошибках (таймаут, connection refused, DNS resolution failure)
- SSL ошибках
- Других исключениях внутри `requests` библиотеки

## Текущий код

```python
except WebPushException as e:
    status_code = e.response.status_code if e.response else None
    logger.warning(
        f"Push notification failed for subscription {subscription.id}: "
        f"status={status_code}, endpoint={subscription.endpoint[:50]}..."
    )
```

Проблема: не видно **причины** ошибки, только `status=None`.

---

## Изменения

### Файл: `backend/app/services/push_notifications.py`

#### 1. Улучшить логирование WebPushException

Добавить вывод текста ошибки и response body:

```python
except WebPushException as e:
    status_code = e.response.status_code if e.response else None
    response_text = ""
    if e.response is not None:
        try:
            response_text = e.response.text[:200]
        except Exception:
            pass
    
    logger.warning(
        f"Push notification failed for subscription {subscription.id}: "
        f"status={status_code}, error={str(e)[:100]}, "
        f"response={response_text}, endpoint={subscription.endpoint[:50]}..."
    )
```

#### 2. Добавить обработку общих исключений

Ловить сетевые ошибки отдельно:

```python
except WebPushException as e:
    # ... обработка WebPushException
except Exception as e:
    logger.warning(
        f"Push notification failed for subscription {subscription.id}: "
        f"unexpected error={type(e).__name__}: {str(e)[:100]}, "
        f"endpoint={subscription.endpoint[:50]}..."
    )
    # При неизвестных ошибках не удаляем подписку — может быть временная проблема сети
```

#### 3. Добавить timeout для webpush

`pywebpush` поддерживает параметр `timeout`:

```python
webpush(
    subscription_info=subscription_info,
    data=payload,
    vapid_private_key=private_key,
    vapid_claims={"sub": email},
    timeout=10,  # 10 секунд таймаут
)
```

---

## Полный обновлённый блок try-except

```python
for subscription in subscriptions:
    subscription_info = {
        "endpoint": subscription.endpoint,
        "keys": {
            "p256dh": subscription.p256dh,
            "auth": subscription.auth,
        }
    }

    try:
        webpush(
            subscription_info=subscription_info,
            data=payload,
            vapid_private_key=private_key,
            vapid_claims={"sub": email},
            timeout=10,  # Prevent hanging on slow endpoints
        )
        sent_count += 1
        logger.debug(f"Push notification sent to subscription {subscription.id}")
    except WebPushException as e:
        status_code = e.response.status_code if e.response else None
        response_text = ""
        if e.response is not None:
            try:
                response_text = e.response.text[:200]
            except Exception:
                pass
        
        logger.warning(
            f"Push failed for {subscription.id}: status={status_code}, "
            f"error={str(e)[:100]}, response={response_text}"
        )
        
        # If subscription is expired or invalid, mark for deletion
        if status_code in (404, 410):
            failed_endpoints.append(subscription.endpoint)
        # Also delete if we can't get a status but error mentions "unsubscribed" or "expired"
        elif status_code is None and ("unsubscribed" in str(e).lower() or "expired" in str(e).lower()):
            failed_endpoints.append(subscription.endpoint)
            
    except Exception as e:
        # Network errors, SSL errors, timeouts, etc.
        logger.warning(
            f"Push failed for {subscription.id}: "
            f"{type(e).__name__}: {str(e)[:150]}"
        )
        # Don't delete subscription on transient errors
```

---

## Сводка изменений

| Строки | Изменение |
|--------|-----------|
| 112-129 | Полностью переписать блок try-except с улучшенным логированием |
| 113 | Добавить `timeout=10` к вызову `webpush()` |

---

## Результат

После изменений:
- Логи будут содержать **полную информацию** об ошибке (текст ошибки, response body)
- Сетевые ошибки будут логироваться с типом исключения
- Подписки будут удаляться только при явных ошибках 404/410 или текстовых признаках expired/unsubscribed
- Таймаут 10 секунд предотвратит зависание на медленных endpoint'ах

