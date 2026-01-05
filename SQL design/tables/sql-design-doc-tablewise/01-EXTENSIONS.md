# 01 — Extensions

## `pgcrypto`
Created as:
```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;
```

Why it matters:
- Enables `gen_random_uuid()` used as the default for many `uuid` primary keys.

## `vector`
Created as:
```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

Why it matters:
- Enables the `vector(1536)` column type used by `public.documentation_embeddings.embedding`.

Note from the script:
- If `pgvector` is not needed/installed, the extension line is intended to be commented out.
