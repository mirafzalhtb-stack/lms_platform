from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.observability import JsonLogFormatter, scrub_sentry_event
from app.core.storage import LocalDiskStorage
from app.main import app


class _HealthyDb:
    async def execute(self, _stmt):
        return 1


class _BrokenDb:
    async def execute(self, _stmt):
        raise RuntimeError("postgresql://lms:SUPER_SECRET_PASS@postgres:5432/lms_db connection refused")


class _SlowDb:
    async def execute(self, _stmt):
        await asyncio.sleep(5)


class _BrokenStorage:
    async def save(self, key: str, data: bytes, content_type: str) -> None:
        raise OSError("/secret/path/disk full")

    async def read(self, key: str) -> bytes:
        raise OSError("disk read failed")

    async def delete(self, key: str) -> None:
        return None


def test_health_liveness_is_cheap_and_returns_request_id():
    client = TestClient(app)
    resp = client.get("/health", headers={"X-Request-ID": "trace-abc-123"})
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
    assert resp.headers["X-Request-ID"] == "trace-abc-123"


def test_health_ready_returns_200_when_db_and_storage_ok(tmp_path: Path, monkeypatch):
    storage = LocalDiskStorage(str(tmp_path))
    monkeypatch.setattr("app.main.get_storage_provider", lambda: storage)

    async def _override_db():
        yield _HealthyDb()

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.get("/health/ready")
        assert resp.status_code == 200
        body = resp.json()
        assert body == {"status": "ok", "checks": {"database": "ok", "storage": "ok"}}
        # Temp probe file must be cleaned up
        probe_dir = tmp_path / ".healthcheck"
        assert not probe_dir.exists() or list(probe_dir.iterdir()) == []
    finally:
        app.dependency_overrides.clear()


def test_health_ready_returns_503_when_db_down_without_leaking_secrets(tmp_path: Path, monkeypatch):
    storage = LocalDiskStorage(str(tmp_path))
    monkeypatch.setattr("app.main.get_storage_provider", lambda: storage)

    async def _override_db():
        yield _BrokenDb()

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.get("/health/ready")
        assert resp.status_code == 503
        body = resp.json()
        assert body["status"] == "unhealthy"
        assert body["checks"]["database"] == "failed"
        assert body["checks"]["storage"] == "ok"
        assert body["failed"] == ["database"]
        assert "SUPER_SECRET_PASS" not in resp.text
        assert "postgresql://" not in resp.text
    finally:
        app.dependency_overrides.clear()


def test_health_ready_returns_503_when_storage_fails(monkeypatch):
    monkeypatch.setattr("app.main.get_storage_provider", lambda: _BrokenStorage())

    async def _override_db():
        yield _HealthyDb()

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.get("/health/ready")
        assert resp.status_code == 503
        body = resp.json()
        assert body["checks"]["database"] == "ok"
        assert body["checks"]["storage"] == "failed"
        assert body["failed"] == ["storage"]
        assert "/secret/path" not in resp.text
    finally:
        app.dependency_overrides.clear()


def test_health_ready_times_out_slow_db(tmp_path: Path, monkeypatch):
    storage = LocalDiskStorage(str(tmp_path))
    monkeypatch.setattr("app.main.get_storage_provider", lambda: storage)
    monkeypatch.setattr("app.main.HEALTH_CHECK_TIMEOUT_SECONDS", 0.05)

    async def _override_db():
        yield _SlowDb()

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.get("/health/ready")
        assert resp.status_code == 503
        assert resp.json()["failed"] == ["database"]
    finally:
        app.dependency_overrides.clear()


def test_sentry_event_scrubbing_and_json_log_formatter():
    dirty_event = {
        "request": {
            "url": "https://lms.example.com/api/v1/materials/1/content?token=secret_media_jwt",
            "query_string": "token=secret_media_jwt&foo=bar",
            "cookies": {"session": "cookie123"},
            "headers": {
                "Authorization": "Bearer secret_access_token",
                "Cookie": "sid=abc",
                "User-Agent": "pytest",
            },
            "data": {"email": "u@lms.com", "password": "MyPassword123", "refresh_token": "rt_999"},
        },
        "user": {"id": "u-1", "email": "u@lms.com", "ip_address": "1.2.3.4"},
        "extra": {"webhook_secret": "wh_123"},
    }
    cleaned = scrub_sentry_event(dirty_event)
    assert "cookies" not in cleaned["request"]
    assert cleaned["request"]["headers"]["Authorization"] == "[Filtered]"
    assert cleaned["request"]["headers"]["Cookie"] == "[Filtered]"
    assert cleaned["request"]["headers"]["User-Agent"] == "pytest"
    assert cleaned["request"]["data"]["password"] == "[Filtered]"
    assert cleaned["request"]["data"]["refresh_token"] == "[Filtered]"
    assert "secret_media_jwt" not in cleaned["request"]["url"]
    assert "secret_media_jwt" not in cleaned["request"]["query_string"]
    assert cleaned["extra"]["webhook_secret"] == "[Filtered]"
    assert cleaned["user"] == {"id": "u-1"}

    fmt = JsonLogFormatter()
    rec = logging.LogRecord(
        name="lms.http",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="http_request",
        args=(),
        exc_info=None,
    )
    rec.request_id = "req-1"
    rec.method = "GET"
    rec.path = "/health"
    rec.status = 200
    rec.duration_ms = 1.25
    rec.user_id = "user-42"
    parsed = json.loads(fmt.format(rec))
    assert parsed["request_id"] == "req-1"
    assert parsed["method"] == "GET"
    assert parsed["path"] == "/health"
    assert parsed["status"] == 200
    assert parsed["duration_ms"] == 1.25
    assert parsed["user_id"] == "user-42"
