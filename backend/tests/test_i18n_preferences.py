from __future__ import annotations

import uuid
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.i18n import get_request_language, infer_error_code, normalize_language
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.audit import AuditLog
from app.models.enums import UserRole
from app.models.user import User


class _FakeScalars:
    def __init__(self, rows=()):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _I18nFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.audit_logs: list[AuditLog] = []

    def add(self, obj):
        if isinstance(obj, AuditLog):
            self.audit_logs.append(obj)

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        return None

    async def scalars(self, _stmt):
        return _FakeScalars([])

    async def commit(self):
        return None


@pytest.fixture
def i18n_client():
    db = _I18nFakeSession()
    student = User(
        id=uuid.uuid4(),
        email="lang@test.local",
        full_name="Test Student",
        password_hash=hash_password("StrongPass123!"),
        role=UserRole.STUDENT,
        is_active=True,
        must_change_password=False,
        preferred_language="uz",
    )
    must_change_user = User(
        id=uuid.uuid4(),
        email="force@test.local",
        full_name="Force Change User",
        password_hash=hash_password("StrongPass123!"),
        role=UserRole.STUDENT,
        is_active=True,
        must_change_password=True,
        preferred_language="uz",
    )
    admin = User(
        id=uuid.uuid4(),
        email="admin@test.local",
        full_name="Admin User",
        password_hash=hash_password("StrongPass123!"),
        role=UserRole.ADMIN,
        is_active=True,
        must_change_password=False,
        mfa_enabled=True,
        preferred_language="uz",
    )
    for u in (student, must_change_user, admin):
        db.users[u.id] = u

    async def _override():
        yield db

    app.dependency_overrides[get_db] = _override
    yield TestClient(app), student, must_change_user, admin
    app.dependency_overrides.clear()


def _auth(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user.id), user.role.value)}"}


def test_normalize_language_and_error_codes():
    assert normalize_language("ru-RU,ru;q=0.9,en;q=0.8") == "ru"
    assert normalize_language("en-US") == "en"
    assert normalize_language("uz-Latn-UZ") == "uz"
    assert normalize_language("fr-FR") == "uz"
    assert normalize_language(None) == "uz"

    assert infer_error_code(403, "Vaqt tugadi") == "QUIZ_TIME_OVER"
    assert infer_error_code(429, "Too many attempts") == "RATE_LIMITED"
    assert infer_error_code(404, "Item not found") == "NOT_FOUND"


def test_preferences_endpoint_and_structured_errors(i18n_client):
    client, student, must_change_user, admin = i18n_client

    # Default language returned by /auth/me
    r_me = client.get("/api/v1/auth/me", headers=_auth(student))
    assert r_me.status_code == 200
    assert r_me.json()["preferred_language"] == "uz"

    # Update to ru
    r_pref = client.patch(
        "/api/v1/auth/me/preferences",
        json={"preferred_language": "ru"},
        headers=_auth(student),
    )
    assert r_pref.status_code == 200
    assert r_pref.json()["preferred_language"] == "ru"
    assert student.preferred_language == "ru"

    # Invalid language rejected with structured VALIDATION_ERROR
    r_bad = client.patch(
        "/api/v1/auth/me/preferences",
        json={"preferred_language": "de"},
        headers=_auth(student),
    )
    assert r_bad.status_code == 422
    assert r_bad.json()["code"] == "VALIDATION_ERROR"

    # Preferences still allowed when must_change_password=True, while other endpoints return structured code
    r_pref_forced = client.patch(
        "/api/v1/auth/me/preferences",
        json={"preferred_language": "en"},
        headers=_auth(must_change_user),
    )
    assert r_pref_forced.status_code == 200
    assert must_change_user.preferred_language == "en"

    r_blocked = client.get("/api/v1/groups", headers=_auth(must_change_user))
    assert r_blocked.status_code == 403
    body = r_blocked.json()
    assert body["code"] == "PASSWORD_CHANGE_REQUIRED"
    assert "message" in body

    # Accept-Language localizes CSV export headers
    r_ru = client.get(
        "/api/v1/finance/debtors/export?format=csv",
        headers={**_auth(admin), "Accept-Language": "ru-RU,ru;q=0.9"},
    )
    assert r_ru.status_code == 200
    assert "Ф.И.О." in r_ru.text

    r_en = client.get(
        "/api/v1/finance/debtors/export?format=csv",
        headers={**_auth(admin), "Accept-Language": "en-US"},
    )
    assert r_en.status_code == 200
    assert "Full Name" in r_en.text
