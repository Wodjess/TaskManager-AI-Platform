# 01) Extensions

В скрипте создаются (если отсутствуют) следующие extensions:

## 01.1 `pgcrypto`

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
```

Используется для генерации UUID через `gen_random_uuid()` (см. PK `id` в таблицах).

## 01.2 `vector`

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

Используется тип `vector(1536)` в `public.documentation_embeddings.embedding`.

> Комментарий в скрипте: если `pgvector` не нужен или не установлен — закомментировать.
