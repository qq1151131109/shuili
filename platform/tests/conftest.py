from __future__ import annotations

import os
import tempfile
from pathlib import Path

TEST_DB = Path(tempfile.mkdtemp(prefix="ros-test-")) / "test.db"
os.environ["DATABASE_URL"] = f"sqlite:///{TEST_DB}"
os.environ["SEED_DEMO"] = "1"
os.environ["JWT_SECRET"] = "test-secret-please-override-0123456789abcdef"
os.environ["INGEST_API_KEY"] = "test-ingest-key"
os.environ["UPLOAD_DIR"] = str(Path(tempfile.mkdtemp(prefix="ros-upload-")) / "uploads")
# 测试不启动后台预报循环，避免真实网络和共享库状态干扰用例
os.environ["FORECAST_JOB_ENABLED"] = "0"
# 也不运行演示心跳，避免后台写入改变用例里的观测条数
os.environ["DEMO_HEARTBEAT_MINUTES"] = "0"
# 用例不依赖开发者本机 .env 里的真实 LLM 凭据，保证本地与 CI 行为一致
os.environ["PLATFORM_ENV_FILE"] = ""

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


def _login(client: TestClient, username: str, password: str) -> dict:
    res = client.post("/api/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


@pytest.fixture(scope="session")
def admin_headers(client):
    return _login(client, "admin", "admin123")


@pytest.fixture(scope="session")
def manager_headers(client):
    return _login(client, "manager", "manager123")


@pytest.fixture(scope="session")
def inspector_headers(client):
    return _login(client, "inspector", "inspector123")


@pytest.fixture(scope="session")
def viewer_headers(client):
    return _login(client, "viewer", "viewer123")


@pytest.fixture(scope="session")
def ingest_headers():
    return {"X-API-Key": "test-ingest-key"}


@pytest.fixture(scope="session")
def site_id(client, admin_headers):
    sites = client.get("/api/sites", headers=admin_headers).json()
    return sites[0]["id"]
