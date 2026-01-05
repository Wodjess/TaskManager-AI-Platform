# 02) Types

## 02.1 `public.app_role` (ENUM)

Тип создаётся условно (если не существует в схеме `public`):

```sql
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'app_role' AND n.nspname = 'public'
  ) THEN
    CREATE TYPE public.app_role AS ENUM ('user', 'admin');
  END IF;
END $$;
```

Значения:
- `user`
- `admin`
