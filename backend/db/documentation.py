from __future__ import annotations

import uuid
from typing import Any, Dict


def create_update_job(files_found: int) -> Dict[str, Any]:
    return {
        "job_id": str(uuid.uuid4()),
        "files_found": files_found,
        "message": f"Найдено {files_found} файлов. Обработка по очереди каждые 2 минуты.",
    }


def create_full_scan_job() -> Dict[str, Any]:
    return {
        "success": True,
        "job_id": str(uuid.uuid4()),
        "message": "Полное сканирование проекта запущено. Это может занять несколько часов.",
    }


def summarize_indexing(total: int, indexed: int, updated: int, deleted: int, errors: int) -> Dict[str, Any]:
    return {
        "success": True,
        "summary": {
            "total": total,
            "indexed": indexed,
            "updated": updated,
            "deleted": deleted,
            "errors": errors,
        },
    }


def process_queue_item(file_path: str | None) -> Dict[str, Any]:
    if file_path:
        return {"success": True, "file": file_path}
    return {"message": "No pending items"}


def process_full_project_queue(limit: int = 5) -> Dict[str, Any]:
    return {"processed": 0, "limit": limit}
