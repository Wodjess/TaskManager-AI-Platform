from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from dataclasses import dataclass, field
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
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import verify_password
from app.db.models.auth_credentials import AuthCredentials
from app.utils.email import normalize_email
from app.db.models.workspace_member import WorkspaceMember
from app.db.models.telegram_user import TelegramUser
from app.db.models.app_role import AppRole
from app.db.session import SessionLocal as async_session_maker
from app.telegram.voice_transcription import transcribe_audio

logging.basicConfig(level=logging.INFO)
# Silence noisy HTTP request logs from httpx/httpcore used by Telegram + LLM calls.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
CONCURRENT_UPDATES = max(1, int(os.getenv("TG_CONCURRENT_UPDATES", "100")))

AUTH_TTL_SECONDS = 300
MAX_AUTH_ATTEMPTS = 5
LOCKOUT_SECONDS = 900


@dataclass
class PendingAuth:
    step: str
    email: str = ""
    created_at: float = field(default_factory=time.time)


@dataclass
class AuthAttempts:
    count: int = 0
    first_attempt: float = field(default_factory=time.time)
    lockout_until: float = 0


_pending_auth: dict[int, PendingAuth] = {}
_auth_attempts: dict[int, AuthAttempts] = {}


def _cleanup_expired_auth():
    now = time.time()
    expired = [tid for tid, auth in _pending_auth.items() if now - auth.created_at > AUTH_TTL_SECONDS]
    for tid in expired:
        del _pending_auth[tid]
    expired_attempts = [tid for tid, att in _auth_attempts.items() 
                        if att.lockout_until > 0 and now > att.lockout_until]
    for tid in expired_attempts:
        del _auth_attempts[tid]


def _is_locked_out(telegram_id: int) -> bool:
    att = _auth_attempts.get(telegram_id)
    if not att:
        return False
    if att.lockout_until > 0 and time.time() < att.lockout_until:
        return True
    if att.lockout_until > 0 and time.time() >= att.lockout_until:
        del _auth_attempts[telegram_id]
    return False


def _record_failed_attempt(telegram_id: int) -> int:
    att = _auth_attempts.get(telegram_id)
    if not att:
        att = AuthAttempts()
        _auth_attempts[telegram_id] = att
    att.count += 1
    if att.count >= MAX_AUTH_ATTEMPTS:
        att.lockout_until = time.time() + LOCKOUT_SECONDS
        if telegram_id in _pending_auth:
            del _pending_auth[telegram_id]
        return 0
    return MAX_AUTH_ATTEMPTS - att.count


def _clear_attempts(telegram_id: int):
    if telegram_id in _auth_attempts:
        del _auth_attempts[telegram_id]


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
    _cleanup_expired_auth()
    
    if _is_locked_out(telegram_id):
        await update.message.reply_text(
            "Слишком много неудачных попыток. Попробуйте через 15 минут."
        )
        return
    
    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)
    
    if tg_user:
        await update.message.reply_text("Вы уже авторизованы! Используйте /logout для выхода.")
        return
    
    _pending_auth[telegram_id] = PendingAuth(step="email")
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


async def handle_voice(update: Update, context: ContextTypes.DEFAULT_TYPE) -> None:
    telegram_id = update.effective_user.id
    voice = update.message.voice or update.message.audio
    if not voice:
        return

    async with async_session_maker() as db:
        tg_user = await get_telegram_user(db, telegram_id)

    if not tg_user:
        await update.message.reply_text("Вы не авторизованы. Используйте /login")
        return

    status_message = await update.message.reply_text("🤔 Обрабатываю запрос...")

    try:
        file = await voice.get_file()
        file_bytes = await file.download_as_bytearray()
        filename = getattr(voice, "file_name", None) or f"voice_{uuid.uuid4().hex}.ogg"
        mime_type = getattr(voice, "mime_type", None)

        async with async_session_maker() as db:
            transcript = await transcribe_audio(
                db,
                tg_user.workspace_id,
                bytes(file_bytes),
                filename,
                mime_type,
            )
    except Exception as exc:
        await status_message.edit_text(f"Ошибка распознавания голоса: {str(exc)[:200]}")
        return

    if not transcript.strip():
        await status_message.edit_text("Не удалось распознать речь. Попробуйте ещё раз.")
        return

    user_is_admin = await is_admin_check(telegram_id)
    if user_is_admin:
        await handle_admin_message(update, context, tg_user, transcript, status_message=status_message)
    else:
        await handle_user_message(update, context, tg_user, transcript, status_message=status_message)


async def handle_auth_flow(
    update: Update, 
    context: ContextTypes.DEFAULT_TYPE, 
    telegram_id: int, 
    text: str
) -> None:
    _cleanup_expired_auth()
    
    if _is_locked_out(telegram_id):
        await update.message.reply_text(
            "Слишком много неудачных попыток. Попробуйте через 15 минут."
        )
        return
    
    auth_state = _pending_auth.get(telegram_id)
    if not auth_state:
        await update.message.reply_text("Сессия истекла. Используйте /login")
        return
    
    if auth_state.step == "email":
        auth_state.email = text.strip()
        auth_state.step = "password"
        await update.message.reply_text("Введите ваш пароль:")
        return
    
    if auth_state.step == "password":
        email = normalize_email(auth_state.email)
        password = text.strip()
        
        async with async_session_maker() as db:
            result = await db.execute(
                select(AuthCredentials).where(func.lower(AuthCredentials.email) == email)
            )
            user = result.scalars().first()
            
            if not user or not verify_password(password, user.password_hash):
                remaining = _record_failed_attempt(telegram_id)
                if remaining > 0:
                    await update.message.reply_text(
                        f"Неверный email или пароль. Осталось попыток: {remaining}. Используйте /login"
                    )
                else:
                    await update.message.reply_text(
                        "Слишком много неудачных попыток. Попробуйте через 15 минут."
                    )
                if telegram_id in _pending_auth:
                    del _pending_auth[telegram_id]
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
        _clear_attempts(telegram_id)
        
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
    text: str,
    status_message=None,
) -> None:
    from app.telegram.admin_chat import process_admin_message
    await process_admin_message(update, context, tg_user, text, status_message=status_message)


async def handle_user_message(
    update: Update, 
    context: ContextTypes.DEFAULT_TYPE, 
    tg_user: TelegramUser, 
    text: str,
    status_message=None,
) -> None:
    from app.telegram.user_chat import process_user_message
    await process_user_message(update, context, tg_user, text, status_message=status_message)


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
    
    application = (
        Application.builder()
        .token(TELEGRAM_BOT_TOKEN)
        .concurrent_updates(CONCURRENT_UPDATES)
        .build()
    )
    
    application.add_handler(CommandHandler("start", start_command))
    application.add_handler(CommandHandler("login", login_command))
    application.add_handler(CommandHandler("logout", logout_command))
    application.add_handler(CommandHandler("help", help_command))
    
    application.add_handler(MessageHandler(filters.Document.ALL, handle_document))
    application.add_handler(MessageHandler(filters.VOICE | filters.AUDIO, handle_voice))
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
