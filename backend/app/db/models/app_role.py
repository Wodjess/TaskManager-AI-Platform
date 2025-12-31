from enum import StrEnum

from sqlalchemy import Enum as SqlEnum


class AppRole(StrEnum):
    ADMIN = "admin"
    USER = "user"


def _app_role_values(enum_class: type[AppRole]) -> list[str]:
    return [role.value for role in enum_class]


APP_ROLE_ENUM = SqlEnum(
    AppRole,
    name="app_role",
    native_enum=True,
    values_callable=_app_role_values,
    validate_strings=True,
)
