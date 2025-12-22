from __future__ import annotations


def change_user_password(user_id: str, new_password: str) -> dict:
    return {
        "message": "Пароль успешно изменен",
        "userId": user_id,
    }


def delete_user(user_id: str) -> dict:
    return {
        "message": "Пользователь успешно удален",
        "deletedUserId": user_id,
    }


def increment_safety_scores() -> dict:
    return {
        "message": "Safety scores incremented successfully",
    }
