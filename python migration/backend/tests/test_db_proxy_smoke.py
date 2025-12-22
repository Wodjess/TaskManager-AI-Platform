from __future__ import annotations

import json
import os
import shutil
import subprocess

import pytest


@pytest.mark.smoke
def test_db_proxy_nested_select_smoke() -> None:
    base_url = os.getenv("DB_PROXY_SMOKE_URL")
    session_id = os.getenv("DB_PROXY_SMOKE_SESSION")
    if not base_url or not session_id:
        pytest.skip("DB_PROXY_SMOKE_URL and DB_PROXY_SMOKE_SESSION must be set for smoke test.")
    if not shutil.which("curl"):
        pytest.skip("curl is required for the smoke test.")

    payload = {
        "table": "workspace_members",
        "columns": "workspace_id, workspaces(id, name)",
        "limit": 1,
    }
    command = [
        "curl",
        "--fail-with-body",
        "--silent",
        "--show-error",
        "-X",
        "POST",
        f"{base_url.rstrip('/')}/db/select",
        "-H",
        "Content-Type: application/json",
        "-H",
        f"Cookie: session_id={session_id}",
        "-d",
        json.dumps(payload),
    ]
    result = subprocess.run(command, check=True, capture_output=True, text=True)
    response = json.loads(result.stdout)
    assert "data" in response
    assert "error" in response
    data = response["data"]
    if data:
        row = data[0]
        assert "workspace_id" in row
        assert "workspaces" in row
