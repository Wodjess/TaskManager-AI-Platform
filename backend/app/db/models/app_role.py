from enum import StrEnum


class AppRole(StrEnum):
    ADMIN = "admin"
    USER = "user"
    SUPER_ADMIN = "super_admin"
    WORKSPACE_ADMIN = "workspace_admin"
    WORKSPACE_USER = "workspace_user"
