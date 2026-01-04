from enum import StrEnum


class AppRole(StrEnum):
    ADMIN = "ADMIN"
    USER = "USER"
    SUPER_ADMIN = "SUPER_ADMIN"
    WORKSPACE_ADMIN = "WORKSPACE_ADMIN"
    WORKSPACE_USER = "WORKSPACE_USER"


def parse_app_role(value: str | AppRole) -> AppRole:
    if isinstance(value, AppRole):
        return value
    if not isinstance(value, str):
        raise ValueError("Role must be a string")
    normalized = value.strip().upper()
    try:
        return AppRole[normalized]
    except KeyError as exc:
        raise ValueError(f"Unknown role: {value}") from exc


def role_to_api(value: AppRole | str | None) -> str | None:
    if value is None:
        return None
    if isinstance(value, AppRole):
        return value.value.lower()
    return value.lower()
