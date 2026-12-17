from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.security import (
    build_initial_password,
    create_access_token,
    hash_password,
    validate_new_password,
    verify_password,
)
from app.main import app
from app.models.enums import UserRole
from app.models.user import LoginAttempt, RefreshToken, User


class _FakeScalarResult:
    def __init__(self, items):
        self._items = list(items)

    def all(self):
        return list(self._items)


class _AuthFakeSession:
    """Minimal in-memory AsyncSession stand-in for auth & password-policy endpoint tests."""

    def __init__(self, users: list[User] | None = None):
        self.users: dict[uuid.UUID, User] = {u.id: u for u in (users or [])}
        self.refresh_tokens: list[RefreshToken] = []
        self.login_attempts: list[LoginAttempt] = []
        self.committed = False

    def add(self, obj):
        if isinstance(obj, User):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.users[obj.id] = obj
        elif isinstance(obj, RefreshToken):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.refresh_tokens.append(obj)
        elif isinstance(obj, LoginAttempt):
            if not obj.id:
                obj.id = uuid.uuid4()
            if not obj.attempted_at:
                obj.attempted_at = datetime.now(timezone.utc)
            self.login_attempts.append(obj)

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        return None

    async def scalar(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params

        # Count queries on login_attempts (rate limiting)
        if "count(" in sql.lower() and "login_attempts" in sql.lower():
            since = next((v for v in params.values() if isinstance(v, datetime)), None)
            if "login_attempts.login_identifier" in sql:
                target_login = next((v for v in params.values() if isinstance(v, str)), "")
                return sum(
                    1
                    for a in self.login_attempts
                    if a.login_identifier == target_login
                    and not a.succeeded
                    and (since is None or a.attempted_at >= since)
                )
            if "login_attempts.ip_address" in sql:
                target_ip = next((v for v in params.values() if isinstance(v, str)), "")
                return sum(
                    1
                    for a in self.login_attempts
                    if a.ip_address == target_ip
                    and not a.succeeded
                    and (since is None or a.attempted_at >= since)
                )
            return 0

        # User lookup by email or id
        if "FROM users" in sql:
            for val in params.values():
                if isinstance(val, uuid.UUID) and val in self.users:
                    return self.users[val]
                if isinstance(val, str):
                    for u in self.users.values():
                        if u.email.lower() == val.lower():
                            return u
            return None

        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        if "FROM courses" in sql or "FROM study_groups" in sql:
            return _FakeScalarResult([])
        if "FROM group_enrollments" in sql or "FROM group_teachers" in sql:
            return _FakeScalarResult([])
        return _FakeScalarResult([])

    async def execute(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        if "UPDATE refresh_tokens" in sql:
            user_id = next((v for v in params.values() if isinstance(v, uuid.UUID)), None)
            excluded_hash = next(
                (v for k, v in params.items() if "token_hash" in k and isinstance(v, str)),
                None,
            )
            for rt in self.refresh_tokens:
                if user_id is not None and rt.user_id != user_id:
                    continue
                if excluded_hash is not None and rt.token_hash == excluded_hash:
                    continue
                rt.revoked_at = datetime.now(timezone.utc)
        return SimpleNamespace(rowcount=0)

    async def flush(self):
        return None

    async def commit(self):
        self.committed = True


def _make_user(
    *,
    email: str = "student@lms.com",
    full_name: str = "Karimov Sarvar Alisherovich",
    phone: str | None = "+998 90 123-45-67",
    password: str = "Ks901234567",
    role: UserRole = UserRole.STUDENT,
    must_change_password: bool = False,
    initial_password_expires_at: datetime | None = None,
) -> User:
    u = User(
        id=uuid.uuid4(),
        email=email,
        password_hash=hash_password(password),
        full_name=full_name,
        phone=phone,
        role=role,
        is_active=True,
        must_change_password=must_change_password,
        initial_password_expires_at=initial_password_expires_at,
        mfa_enabled=role in {UserRole.SUPER_ADMIN, UserRole.ADMIN},
    )
    u.feature_permissions = None
    return u


# ---------------- 1. Unit tests for build_initial_password ----------------

def test_build_initial_password_normal():
    pwd, is_random = build_initial_password("Karimov Sarvar Alisherovich", "+998 90 123-45-67")
    assert is_random is False
    assert pwd == "Ks901234567"


def test_build_initial_password_cyrillic():
    pwd, is_random = build_initial_password("Каримов Сарвар Алишерович", "+998 90 123-45-67")
    assert is_random is False
    assert pwd == "Ks901234567"

    pwd2, is_random2 = build_initial_password("Шарипов Ўткир", "998911112233")
    assert is_random2 is False
    assert pwd2 == "So911112233"
    assert pwd2[:2].isascii()


def test_build_initial_password_apostrophe():
    pwd, is_random = build_initial_password("O'tkir G'aniyev", "+998 (93) 555-44-33")
    assert is_random is False
    assert pwd == "Og935554433"

    pwd_curly, is_random_curly = build_initial_password("Oʻtkir O‘g‘li", "+998 94 777-88-99")
    assert is_random_curly is False
    assert pwd_curly == "Oo947778899"


def test_build_initial_password_missing_phone_or_short_name():
    pwd_no_phone, rand1 = build_initial_password("Karimov Sarvar", "")
    assert rand1 is True
    assert len(pwd_no_phone) == 10

    pwd_short_phone, rand2 = build_initial_password("Karimov Sarvar", "12345")
    assert rand2 is True
    assert len(pwd_short_phone) == 10

    pwd_one_word, rand3 = build_initial_password("Karimov", "+998 90 123-45-67")
    assert rand3 is True
    assert len(pwd_one_word) == 10


# ---------------- 2. Forced password change 403 enforcement ----------------

def test_forced_password_change_blocks_other_endpoints_with_403():
    student = _make_user(
        must_change_password=True,
        initial_password_expires_at=datetime.now(timezone.utc) + timedelta(days=10),
    )
    fake_db = _AuthFakeSession([student])

    async def _override_db():
        yield fake_db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        token = create_access_token(student.id, student.role.value)
        headers = {"Authorization": f"Bearer {token}"}

        # /auth/me MUST still work and expose must_change_password=True
        me_resp = client.get("/api/v1/auth/me", headers=headers)
        assert me_resp.status_code == 200
        assert me_resp.json()["must_change_password"] is True

        # Non-auth endpoints MUST return 403 with code PASSWORD_CHANGE_REQUIRED
        blocked = client.get("/api/v1/courses", headers=headers)
        assert blocked.status_code == 403
        assert blocked.json()["detail"]["code"] == "PASSWORD_CHANGE_REQUIRED"
    finally:
        app.dependency_overrides.clear()


# ---------------- 3. Change-password validation & token revocation ----------------

def test_change_password_rules_and_success():
    student = _make_user(
        full_name="Karimov Sarvar Alisherovich",
        phone="+998 90 123-45-67",
        password="Ks901234567",
        must_change_password=True,
        initial_password_expires_at=datetime.now(timezone.utc) + timedelta(days=14),
    )
    fake_db = _AuthFakeSession([student])
    other_rt = RefreshToken(
        id=uuid.uuid4(),
        user_id=student.id,
        token_hash="other-token-hash",
        expires_at=datetime.now(timezone.utc) + timedelta(days=14),
    )
    fake_db.refresh_tokens.append(other_rt)

    async def _override_db():
        yield fake_db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        token = create_access_token(student.id, student.role.value)
        headers = {"Authorization": f"Bearer {token}"}

        # Too short
        assert (
            client.post(
                "/api/v1/auth/change-password",
                headers=headers,
                json={"current_password": "Ks901234567", "new_password": "Abc12"},
            ).status_code
            == 400
        )
        # Missing digits
        assert (
            client.post(
                "/api/v1/auth/change-password",
                headers=headers,
                json={"current_password": "Ks901234567", "new_password": "OnlyLetters"},
            ).status_code
            == 400
        )
        # Same as initial password
        assert (
            client.post(
                "/api/v1/auth/change-password",
                headers=headers,
                json={"current_password": "Ks901234567", "new_password": "Ks901234567"},
            ).status_code
            == 400
        )
        # Contains phone number
        assert (
            client.post(
                "/api/v1/auth/change-password",
                headers=headers,
                json={"current_password": "Ks901234567", "new_password": "Pass901234567!"},
            ).status_code
            == 400
        )

        # Valid new password
        ok = client.post(
            "/api/v1/auth/change-password",
            headers=headers,
            json={"current_password": "Ks901234567", "new_password": "MyNewPass2026"},
        )
        assert ok.status_code == 200
        assert student.must_change_password is False
        assert student.initial_password_expires_at is None
        assert verify_password("MyNewPass2026", student.password_hash) is True
        assert other_rt.revoked_at is not None

        # Validate helper directly for missing letters too
        with pytest.raises(ValueError):
            validate_new_password("12345678", full_name=student.full_name, phone=student.phone)
    finally:
        app.dependency_overrides.clear()


# ---------------- 4. Expired initial password rejected at login ----------------

def test_expired_initial_password_rejected_on_login():
    student = _make_user(
        email="expired@lms.com",
        password="Ks901234567",
        must_change_password=True,
        initial_password_expires_at=datetime.now(timezone.utc) - timedelta(hours=1),
    )
    fake_db = _AuthFakeSession([student])

    async def _override_db():
        yield fake_db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.post(
            "/api/v1/auth/login",
            json={"email": "expired@lms.com", "password": "Ks901234567"},
        )
        assert resp.status_code == 403
        assert resp.json()["detail"] == "Boshlang'ich parol muddati tugagan. Administratorga murojaat qiling."
    finally:
        app.dependency_overrides.clear()


# ---------------- 5. Admin reset-password endpoint ----------------

def test_admin_reset_password_and_role_guards():
    admin = _make_user(
        email="ops@lms.com",
        full_name="Admin User",
        role=UserRole.ADMIN,
        must_change_password=False,
    )
    super_admin = _make_user(
        email="root@lms.com",
        full_name="Root Super",
        role=UserRole.SUPER_ADMIN,
        must_change_password=False,
    )
    student = _make_user(
        email="s1@lms.com",
        full_name="Karimov Sarvar",
        phone="+998 90 123-45-67",
        password="ChangedPass99",
        role=UserRole.STUDENT,
        must_change_password=False,
    )
    fake_db = _AuthFakeSession([admin, super_admin, student])
    rt = RefreshToken(
        id=uuid.uuid4(),
        user_id=student.id,
        token_hash="student-rt",
        expires_at=datetime.now(timezone.utc) + timedelta(days=10),
    )
    fake_db.refresh_tokens.append(rt)

    async def _override_db():
        yield fake_db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        admin_headers = {"Authorization": f"Bearer {create_access_token(admin.id, admin.role.value)}"}

        # Admin can reset Student password
        resp = client.post(f"/api/v1/admin/users/{student.id}/reset-password", headers=admin_headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["must_change_password"] is True
        assert body["password_type"] == "initial"
        assert student.must_change_password is True
        assert student.initial_password_expires_at is not None
        assert verify_password("Ks901234567", student.password_hash) is True
        assert rt.revoked_at is not None

        # Admin CANNOT reset Super Admin password
        forbidden = client.post(
            f"/api/v1/admin/users/{super_admin.id}/reset-password",
            headers=admin_headers,
        )
        assert forbidden.status_code == 403
    finally:
        app.dependency_overrides.clear()


# ---------------- 6. Login rate limit (5/login/15m and 20/IP/15m) ----------------

def test_login_rate_limit_per_login_and_per_ip():
    student = _make_user(email="target@lms.com", password="CorrectPass99")
    fake_db = _AuthFakeSession([student])

    async def _override_db():
        yield fake_db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)

        # 5 failed attempts for same login -> 401
        for _ in range(5):
            r = client.post(
                "/api/v1/auth/login",
                json={"email": "target@lms.com", "password": "WrongPassword1"},
                headers={"X-Forwarded-For": "10.0.0.1"},
            )
            assert r.status_code == 401

        # 6th attempt for same login -> 429
        r6 = client.post(
            "/api/v1/auth/login",
            json={"email": "target@lms.com", "password": "CorrectPass99"},
            headers={"X-Forwarded-For": "10.0.0.1"},
        )
        assert r6.status_code == 429

        # 20 failed attempts across distinct logins from IP 10.0.0.2 -> 21st returns 429
        for i in range(20):
            r = client.post(
                "/api/v1/auth/login",
                json={"email": f"user{i}@lms.com", "password": "WrongPassword1"},
                headers={"X-Forwarded-For": "10.0.0.2"},
            )
            assert r.status_code == 401

        r21 = client.post(
            "/api/v1/auth/login",
            json={"email": "fresh@lms.com", "password": "WrongPassword1"},
            headers={"X-Forwarded-For": "10.0.0.2"},
        )
        assert r21.status_code == 429
    finally:
        app.dependency_overrides.clear()
