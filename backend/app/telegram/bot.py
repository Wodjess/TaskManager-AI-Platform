from __future__ import annotations

import asyncio
import json
import logging
import os
import uuid
from typing import Any

from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.ext import (
    Application,
    CommandHandler,
    MessageHandler,
    CallbackQueryHandler,
    ContextTypes,
    filters,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import verify_password
from app.db.models.auth_credentials import AuthCredentials
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.telegram_user import TelegramUser
from app.db.models.app_role import AppRole
from app.db.session import SessionLocal as async_session_maker

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")

_pending_auth: dict[int, dict[str, str]] = {}


async def get_db_session() -> AsyncSession:
    async with async_session_maker() as session:
        yield session


async def get_telegram_user(db: AsyncSession, telegram_id: int) -> TelegramUser | None:
    result = await db.execute(
        select(TelegramUser).where(TelegramUser.telegram_id == telegram_id)
    )
    return result.scalars().first()


async def get_user_role(db: AsyncSession, user_id: uuid.UUID, workspace_id: uuid.UUID) -> AppRole | None:
    result = await db.execute(
        select(WorkspaceMember.role).where(
            WorkspaceMember.user_id == user_id,
            WorkspaceMember.workspace_id == workspace_id,
        )
    )
    row = result.first()
    return row[0] if row else None


async def is_admin(db: AsyncSession, user_id: uuid.UUID, workspace_id: uuid.UUID) -> bool:
    role = await get_user_role(db, user_id, workspace_id)
    if role is None:
        return False
    return role in (AppRole.ADMIN, AppRole.SUPER_ADMIN, AppRole.WORKSPACE_ADMIN)


async def start_command(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    telegram_id = update.effective_user.id
    
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
    
    if tg_user:
        await update.message.reply_text(
            "Вы уже авторизованы! Напишите сообщение для общения с AI-помощником.\n\n"
            "Команды:\n"
            "/logout - Выйти из аккаунта\n"
            "/help - Справка"
        )
    else:
        await update.message.reply_text(
            "Добро пожаловать в SwiftTask Bot!\n\n"
            "Для авторизации используйте команду:\n"
            "/login\n\n"
            "Затем введите email и пароль от вашего аккаунта SwiftTask."
        )


async def login_command(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    telegram_id = update.effective_user.id
    
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
    
    if tg_user:
        await update.message.reply_text("Вы уже авторизованы! Используйте /logout для выхода.")
        return
    
    _pending_auth[telegram_id] = {"step": "email"}
    await update.message.reply_text("Введите ваш email:")


async def logout_command(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    telegram_id = update.effective_user.id
    
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
        if tg_user:
            await db.delete(tg_user)
            await db.commit()
            await update.message.reply_text("Вы успешно вышли из аккаунта.")
        else:
            await update.message.reply_text("Вы не авторизованы.")


async def help_command(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    telegram_id = update.effective_user.id
    
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
    
    if not tg_user:
        await update.message.reply_text(
            "SwiftTask Bot\n\n"
            "Для начала работы авторизуйтесь командой /login"
        )
        return
    
    user_is_admin = await is_admin_check(telegram_id)
    
    if user_is_admin:
        await update.message.reply_text(
            "SwiftTask Bot - Режим администратора\n\n"
            "Вы можете:\n"
            "- Отправлять сообщения для создания задач (Creation Space)\n"
            "- Прикреплять файлы для анализа\n"
            "- Подтверждать создание задач\n\n"
            "Инструменты AI:\n"
            "- Поиск в документации\n"
            "- Поиск в интернете\n"
            "- Анализ сотрудников и задач\n"
            "- Поиск по коду в репозиториях"
        )
    else:
        await update.message.reply_text(
            "SwiftTask Bot - Режим исполнителя\n\n"
            "Вы можете:\n"
            "- Получать уведомления о новых задачах\n"
            "- Задавать вопросы AI-помощнику\n\n"
            "Инструменты AI:\n"
            "- Поиск в документации\n"
            "- Поиск в интернете\n"
            "- Поиск по вашим задачам"
        )


async def is_admin_check(telegram_id: int) -> bool:
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
        if not tg_user:
            return False
        return await is_admin(db, tg_user.user_id, tg_user.workspace_id)


async def handle_message(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    telegram_id = update.effective_user.id
    text = update.message.text or ""
    
    if telegram_id in _pending_auth:
        await handle_auth_flow(update, context, telegram_id, text)
        return
    
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
    
    if not tg_user:
        await update.message.reply_text(
            "Вы не авторизованы. Используйте /login для входа."
        )
        return
    
    user_is_admin = await is_admin_check(telegram_id)
    
    if user_is_admin:
        await handle_admin_message(update, context, tg_user, text)
    else:
        await handle_user_message(update, context, tg_user, text)


async def handle_auth_flow(
    update: Update, 
    context: ContextTypes.DEFAULT_TYPE, 
    telegram_id: int, 
    text: str
) -> None:
    auth_state = _pending_auth.get(telegram_id, {})
    step = auth_state.get("step", "")
    
    if step == "email":
        _pending_auth[telegram_id] = {"step": "password", "email": text.strip()}
        await update.message.reply_text("Введите ваш пароль:")
        return
    
    if step == "password":
        email = auth_state.get("email", "")
        password = text.strip()
        
        async with async_session_maker() as db:
            result = await db.execute(
                select(AuthCredentials).where(AuthCredentials.email == email)
            )
            user = result.scalars().first()
            
            if not user or not verify_password(password, user.password_hash):
                del _pending_auth[telegram_id]
                await update.message.reply_text(
                    "Неверный email или пароль. Попробуйте снова: /login"
                )
                return
            
            workspace_id = await WorkspaceMember.fetch_primary_workspace(db, user.id)
            if not workspace_id:
                del _pending_auth[telegram_id]
                await update.message.reply_text(
                    "У вас нет доступа к рабочему пространству. Обратитесь к администратору."
                )
                return
            
            existing = await get_telegram_user(db, telegram_id)
            if existing:
                await db.delete(existing)
            
            tg_user = TelegramUser(
                telegram_id=telegram_id,
                user_id=user.id,
                workspace_id=uuid.UUID(workspace_id),
                telegram_username=update.effective_user.username,
            )
            db.add(tg_user)
            await db.commit()
        
        del _pending_auth[telegram_id]
        
        user_is_admin = await is_admin_check(telegram_id)
        role_text = "администратора" if user_is_admin else "исполнителя"
        
        await update.message.reply_text(
            f"Авторизация успешна! Вы вошли как {role_text}.\n\n"
            "Теперь вы можете отправлять сообщения AI-помощнику.\n"
            "Используйте /help для справки."
        )


async def handle_admin_message(
    update: Update, 
    context: ContextTypes.DEFAULT_TYPE, 
    tg_user: TelegramUser, 
    text: str
) -> None:
    from app.telegram.admin_chat import process_admin_message
    await process_admin_message(update, context, tg_user, text)


async def handle_user_message(
    update: Update, 
    context: ContextTypes.DEFAULT_TYPE, 
    tg_user: TelegramUser, 
    text: str
) -> None:
    from app.telegram.user_chat import process_user_message
    await process_user_message(update, context, tg_user, text)


async def handle_document(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    telegram_id = update.effective_user.id
    
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
    
    if not tg_user:
        await update.message.reply_text("Вы не авторизованы. Используйте /login")
        return
    
    user_is_admin = await is_admin_check(telegram_id)
    
    if user_is_admin:
        from app.telegram.admin_chat import process_admin_document
        await process_admin_document(update, context, tg_user)
    else:
        await update.message.reply_text(
            "Загрузка файлов доступна только администраторам."
        )


async def handle_callback(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    query = update.callback_query
    await query.answer()
    
    telegram_id = update.effective_user.id
    data = query.data or ""
    
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
    
    if not tg_user:
        await query.edit_message_text("Сессия истекла. Используйте /login")
        return
    
    if data.startswith("confirm_task:"):
        from app.telegram.admin_chat import handle_task_confirmation
        await handle_task_confirmation(query, context, tg_user, data)
    elif data.startswith("cancel_task:"):
        from app.telegram.admin_chat import handle_task_cancellation
        await handle_task_cancellation(query, context, tg_user, data)


def create_bot_application() -> Application:
    if not TELEGRAM_BOT_TOKEN:
        raise ValueError("TELEGRAM_BOT_TOKEN not set")
    
    application = Application.builder().token(TELEGRAM_BOT_TOKEN).build()
    
    application.add_handler(CommandHandler("start", start_command))
    application.add_handler(CommandHandler("login", login_command))
    application.add_handler(CommandHandler("logout", logout_command))
    application.add_handler(CommandHandler("help", help_command))
    
    application.add_handler(MessageHandler(filters.Document.ALL, handle_document))
    application.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_message))
    
    application.add_handler(CallbackQueryHandler(handle_callback))
    
    return application


async def run_bot():
    application = create_bot_application()
    logger.info("Starting Telegram bot...")
    await application.initialize()
    await application.start()
    await application.updater.start_polling(drop_pending_updates=True)
    logger.info("Telegram bot started successfully")
    
    try:
        while True:
            await asyncio.sleep(1)
    except asyncio.CancelledError:
        logger.info("Stopping Telegram bot...")
        await application.updater.stop()
        await application.stop()
        await application.shutdown()
