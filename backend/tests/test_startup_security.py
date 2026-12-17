from __future__ import annotations

import secrets

import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app.core.config import Settings, validate_startup_settings
from app.main import app, create_app


def test_production_startup_rejects_short_jwt_secret():
    cfg = Settings(
        ENVIRONMENT="production",
        JWT_SECRET_KEY="too-short-secret-key",
        MFA_ENCRYPTION_KEY=Fernet.generate_key().decode(),
    )
    with pytest.raises(RuntimeError, match="at least 48 characters"):
        validate_startup_settings(cfg)


def test_production_startup_rejects_placeholder_jwt_secret():
    fernet_key = Fernet.generate_key().decode()
    for weak in (
        "CHANGE_ME_" + "x" * 50,
        "replace-with-a-strong-64-char-random-secret-key-for-production",
        "dev-insecure-change-me-" + "a" * 40,
    ):
        cfg = Settings(ENVIRONMENT="production", JWT_SECRET_KEY=weak, MFA_ENCRYPTION_KEY=fernet_key)
        with pytest.raises(RuntimeError, match="placeholder"):
            validate_startup_settings(cfg)


def test_production_startup_rejects_missing_or_invalid_mfa_key():
    strong_secret = secrets.token_urlsafe(64)
    with pytest.raises(RuntimeError, match="MFA_ENCRYPTION_KEY"):
        validate_startup_settings(
            Settings(ENVIRONMENT="production", JWT_SECRET_KEY=strong_secret, MFA_ENCRYPTION_KEY="")
        )
    with pytest.raises(RuntimeError, match="MFA_ENCRYPTION_KEY"):
        validate_startup_settings(
            Settings(
                ENVIRONMENT="production",
                JWT_SECRET_KEY=strong_secret,
                MFA_ENCRYPTION_KEY="not-a-valid-fernet-key",
            )
        )


def test_production_startup_accepts_strong_secret_and_disables_docs():
    strong_secret = secrets.token_urlsafe(64)
    fernet_key = Fernet.generate_key().decode()
    cfg = Settings(
        ENVIRONMENT="production",
        JWT_SECRET_KEY=strong_secret,
        MFA_ENCRYPTION_KEY=fernet_key,
    )
    prod_app = create_app(cfg)

    assert prod_app.docs_url is None
    assert prod_app.redoc_url is None
    assert prod_app.openapi_url is None

    client = TestClient(prod_app)
    assert client.get("/docs").status_code == 404
    assert client.get("/redoc").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_server_python_runner_endpoint_removed():
    client = TestClient(app)
    resp = client.post(
        "/api/v1/python/execute",
        json={"assignment_id": "00000000-0000-0000-0000-000000000000", "source_code": "print(1)"},
    )
    assert resp.status_code == 404
