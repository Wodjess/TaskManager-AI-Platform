# 08) Embedded migrations — 3.2 (✅ New addition)

Раздел соответствует секции скрипта:

```sql
-- 3.2) ✅ New дополнение
```

---

## 08.1 DML: добавить default `continue_verification` в `ai_model_settings` для каждого workspace (если нет)

```sql
INSERT INTO public.ai_model_settings (action_key, action_name, model_name, api_provider, workspace_id)
SELECT 'continue_verification', 'Продолжение верификации кода', 'gpt-5.1-codex-max', 'openai', w.id
FROM public.workspaces w
WHERE NOT EXISTS (
  SELECT 1
  FROM public.ai_model_settings s
  WHERE s.workspace_id = w.id
    AND s.action_key = 'continue_verification'
);
```

---

## 08.2 DDL: обеспечить UNIQUE `(date, workspace_id)` на `daily_summaries` (если отсутствует)

```sql
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class r ON r.oid = c.conrelid
    JOIN pg_namespace ns ON ns.oid = r.relnamespace
    WHERE ns.nspname = 'public'
      AND r.relname = 'daily_summaries'
      AND c.contype = 'u'
      AND pg_get_constraintdef(c.oid) LIKE 'UNIQUE (date, workspace_id)%'
  ) THEN
    ALTER TABLE public.daily_summaries
      ADD CONSTRAINT daily_summaries_date_workspace_key UNIQUE (date, workspace_id);
  END IF;
END $$;
```
