"""
PyMigration status log.

SQL to create auth_credentials table (execute manually):

CREATE TABLE public.auth_credentials (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT auth_credentials_pkey PRIMARY KEY (id)
);
"""

# Реализовано
# [x] backend/app/main.py — FastAPI приложение с подключением auth роутов.
# [x] backend/app/core/config.py — конфигурация env (DATABASE_URL, JWT).
# [x] backend/app/core/security.py — хэш паролей + JWT токены.
# [x] backend/app/core/deps.py — зависимости: БД, текущий пользователь, проверки ролей.
# [x] backend/app/db/session.py — async SQLAlchemy сессия.
# [x] backend/app/db/models/* — модели для workspaces, workspace_members, user_roles,
#     profiles, invitations, workspace_secrets + auth_credentials.
# [x] backend/app/schemas/auth.py — схемы входа/регистрации/приглашений.
# [x] backend/app/api/v1/routers/auth.py — auth endpoints (login/register/refresh/logout,
#     создание workspace супер-админом, приглашения админов/исполнителей).
# [x] backend/app/api/v1/routers/workspaces.py — список workspace, участники, приглашение в workspace.
# [x] backend/app/schemas/workspace.py — схемы workspace и участников.
# [x] backend/app/api/v1/routers/profiles.py — профили пользователей (me и список по workspace).
# [x] backend/app/schemas/profile.py — схемы профилей.

# Новые файлы (не указаны в архитектуре) и назначение
# - backend/app/api/v1/api.py — агрегатор роутов v1.
# - backend/app/db/models/auth_credentials.py — отдельная таблица для логина/пароля.
# - backend/app/api/v1/routers/workspaces.py — базовые workspace CRUD и ACL.
# - backend/app/schemas/workspace.py — DTO для workspace API.
# - backend/app/api/v1/routers/profiles.py — API для профилей пользователей.
# - backend/app/schemas/profile.py — DTO для профилей пользователей.
