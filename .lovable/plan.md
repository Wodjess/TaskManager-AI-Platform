

# План: Исправление ошибки 403 BadJwtToken для Safari Push

## Диагностика проблемы

Ошибка `403 Forbidden: {"reason":"BadJwtToken"}` при отправке push-уведомлений на Safari (web.push.apple.com) означает, что Apple отклоняет JWT токен, используемый для VAPID-аутентификации.

### Возможные причины

1. **Некорректный формат private key** — Apple требует EC-ключ с кривой P-256 (prime256v1)
2. **Проблемы с системным временем (clock drift)** — JWT содержит `exp` claim, основанный на текущем времени сервера
3. **Отсутствие или некорректный `sub` claim** — Apple требует `mailto:email@domain.com` формат
4. **Неправильный алгоритм подписи** — должен быть ES256

### Текущий код

```python
webpush(
    subscription_info=subscription_info,
    data=payload,
    vapid_private_key=private_key,  # Путь к PEM файлу
    vapid_claims={"sub": email},    # email в формате mailto:...
)
```

### Анализ

Судя по логам, `pywebpush` корректно формирует `aud` (автоматически из endpoint) и `exp` claims. Проблема может быть в:

1. **Генерации private key** — текущий ключ может быть неправильного формата
2. **Clock drift** — если время на сервере отличается от NTP, `exp` может быть в прошлом для Apple

---

## Решение

### 1. Добавить диагностическое логирование VAPID

Добавить логирование информации о VAPID-ключах и JWT-claims для отладки.

### 2. Перегенерировать VAPID ключи

Создать новую пару ключей командой:

```bash
openssl ecparam -name prime256v1 -genkey -noout -out private_key.pem
openssl ec -in private_key.pem -pubout -out public_key.pem
```

### 3. Добавить явные `exp` и `aud` claims

Вместо полагания на автогенерацию pywebpush, задать их явно для большего контроля.

---

## Изменения

### Файл: `backend/app/services/push_notifications.py`

#### 1. Добавить диагностическое логирование

```python
def get_vapid_keys() -> tuple[str | None, str | None, str]:
    """Get VAPID keys from PEM files in backend/ directory."""
    # ... existing code ...
    
    # Логировать для отладки
    if public_key:
        logger.info(f"VAPID public key loaded, length: {len(public_key)} chars")
    if private_key:
        logger.info(f"VAPID private key path: {private_key}")
    logger.info(f"VAPID email: {email}")
    
    return public_key, private_key, email
```

#### 2. Обновить вызов webpush с явными claims

```python
import time
from urllib.parse import urlparse

# В функции send_push_notification, для каждой подписки:
for subscription in subscriptions:
    # Формируем aud из endpoint
    parsed_url = urlparse(subscription.endpoint)
    aud = f"{parsed_url.scheme}://{parsed_url.netloc}"
    
    # Явно задаём exp (12 часов от текущего времени)
    exp = int(time.time()) + (12 * 60 * 60)
    
    vapid_claims = {
        "sub": email,
        "aud": aud,
        "exp": exp,
    }
    
    try:
        webpush(
            subscription_info=subscription_info,
            data=payload,
            vapid_private_key=private_key,
            vapid_claims=vapid_claims,
            timeout=10,
        )
```

#### 3. Добавить логирование для Safari-специфичных ошибок

```python
except WebPushException as e:
    # ... existing logging ...
    
    # Дополнительное логирование для Safari/Apple
    if "web.push.apple.com" in subscription.endpoint:
        logger.warning(
            f"Safari push failed. Endpoint: {subscription.endpoint[:80]}, "
            f"VAPID email: {email}, aud: {aud}"
        )
```

---

## Дополнительно: Проверка ключей

Чтобы проверить, что ключи правильного формата, можно запустить:

```bash
openssl ec -in private_key.pem -text -noout
```

Должно показать: `ASN1 OID: prime256v1` и `NIST CURVE: P-256`

---

## Сводка изменений

| Файл | Изменение |
|------|-----------|
| `backend/app/services/push_notifications.py` | Добавить явные `aud` и `exp` claims |
| `backend/app/services/push_notifications.py` | Улучшить диагностическое логирование |
| `backend/app/services/push_notifications.py` | Добавить Safari-специфичное логирование |

---

## Возможные дополнительные шаги (если не поможет)

1. **Перегенерировать VAPID ключи** — текущие ключи могли быть сгенерированы неправильно
2. **Проверить NTP sync** на сервере — рассинхронизация времени может вызывать `BadJwtToken`
3. **Проверить версию pywebpush** — убедиться, что используется актуальная версия

---

## Результат

После изменений:
- JWT будет содержать явные `aud` и `exp` claims
- Логи будут содержать больше информации для отладки Safari-ошибок
- При повторении ошибки можно будет точнее диагностировать причину

