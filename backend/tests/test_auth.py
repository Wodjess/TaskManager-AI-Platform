import os
import tempfile
import unittest

import httpx

from backend.main import app


class AuthFlowTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        os.environ["AUTH_DB_PATH"] = os.path.join(self.temp_dir.name, "auth_sessions.db")
        os.environ["USERS_DB_PATH"] = os.path.join(self.temp_dir.name, "users.db")
        transport = httpx.ASGITransport(app=app)
        self.client = httpx.AsyncClient(transport=transport, base_url="http://test")

    async def asyncTearDown(self) -> None:
        await self.client.aclose()
        self.temp_dir.cleanup()

    async def test_register_and_login_success(self) -> None:
        payload = {"user_id": "alice", "password": "password123"}
        register_response = await self.client.post("/auth/register", json=payload)
        self.assertEqual(register_response.status_code, 201)
        body = register_response.json()
        self.assertEqual(body["user_id"], "alice")
        self.assertIn("session_id", body)

        login_response = await self.client.post("/auth/login", json=payload)
        self.assertEqual(login_response.status_code, 200)
        login_body = login_response.json()
        self.assertEqual(login_body["user_id"], "alice")

    async def test_login_rejects_wrong_password(self) -> None:
        payload = {"user_id": "bob", "password": "password123"}
        await self.client.post("/auth/register", json=payload)

        wrong_password = {"user_id": "bob", "password": "wrongpass"}
        response = await self.client.post("/auth/login", json=wrong_password)
        self.assertEqual(response.status_code, 401)
