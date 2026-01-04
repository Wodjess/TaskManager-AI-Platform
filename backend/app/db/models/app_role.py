from enum import StrEnum


class AppRole(StrEnum):
    ADMIN = "admin"
    USER = "user"
    SUPER_ADMIN = "super_admin"
    WORKSPACE_ADMIN = "workspace_admin"
    WORKSPACE_USER = "workspace_user"


def parse_app_role(value: str | AppRole) -> AppRole:
    if isinstance(value, AppRole):
        return value
    if not isinstance(value, str):
        raise ValueError("Role must be a string")
    normalized = value.strip().lower()
    for role in AppRole:
        if role.value.lower() == normalized:
            return role
    raise ValueError(f"Unknown role: {value}")


def role_to_api(value: AppRole | str | None) -> str | None:
    if value is None:
        return None
    if isinstance(value, AppRole):
        return value.value
    return value.lower()
