# 02 — Type: public.app_role

Created conditionally (only if missing in schema `public`):
```sql
CREATE TYPE public.app_role AS ENUM ('user', 'admin');
```

## Allowed values
- `user`
- `admin`

## Where it is used
- `invitations.role`
- `user_roles.role`
- `workspace_members.role`
