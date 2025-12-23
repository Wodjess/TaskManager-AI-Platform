from enum import Enum


class AppRole(str, Enum):
    super_admin = "super_admin"
    workspace_admin = "workspace_admin"
    admin = "admin"
    user = "user"
