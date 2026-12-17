from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import pyotp
from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.security import create_access_token, decode_token, hash_password
from app.main import app
from app.models.audit import AuditLog
from app.models.enums import UserRole
from app.models.user import LoginAttempt, MfaBackupCode, MfaChallenge, RefreshToken, User
from app.services.mfa_service import encrypt_totp_secret, generate_totp_secret, verify_totp_code


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _MfaFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.backup_codes: list[MfaBackupCode] = []
        self.challenges: dict[uuid.UUID, MfaChallenge] = {}
        self.refresh_tokens: list[RefreshToken] = []
        self.login_attempts: list[LoginAttempt] = []
        self.audit_logs: list[AuditLog] = []

    def add(self, obj):
        now = datetime.now(timezone.utc)
        if isinstance(obj, MfaBackupCode):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.backup_codes.append(obj)
        elif isinstance(obj, MfaChallenge):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.challenges[obj.id] = obj
        elif isinstance(obj, RefreshToken):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.refresh_tokens.append(obj)
        elif isinstance(obj, LoginAttempt):
            if not obj.id:
                obj.id = uuid.uuid4()
            if not obj.attempted_at:
                obj.attempted_at = now
            self.login_attempts.append(obj)
        elif isinstance(obj, AuditLog):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.audit_logs.append(obj)

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is MfaChallenge:
            return self.challenges.get(pk)
        return None

    async def scalar(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params

        if "count(login_attempts.id)" in sql.lower():
            since = next((v for v in params.values() if isinstance(v, datetime)), None)
            if "login_attempts.login_identifier" in sql:
                ident = next((v for v in params.values() if isinstance(v, str)), "")
                return sum(
                    1
                    for a in self.login_attempts
                    if a.login_identifier == ident
                    and not a.succeeded
                    and (since is None or a.attempted_at >= since)
                )
            return 0

        if "FROM mfa_challenges" in sql:
            for v in params.values():
                if isinstance(v, uuid.UUID) and v in self.challenges:
                    return self.challenges[v]

        if "FROM users" in sql:
            for v in params.values():
                if isinstance(v, uuid.UUID) and v in self.users:
                    return self.users[v]
                if isinstance(v, str):
                    for u in self.users.values():
                        if u.email.lower() == v.lower():
                            return u
        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "FROM mfa_backup_codes" in sql:
            uid = uuids[0] if uuids else None
            return _FakeScalars(
                [b for b in self.backup_codes if b.user_id == uid and b.used_at is None]
            )
        return _FakeScalars([])

    async def execute(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uid = next((v for v in params.values() if isinstance(v, uuid.UUID)), None)
        if "DELETE FROM mfa_backup_codes" in sql and uid is not None:
            self.backup_codes = [b for b in self.backup_codes if b.user_id != uid]
        elif "DELETE FROM mfa_challenges" in sql and uid is not None:
            self.challenges = {k: c for k, c in self.challenges.items() if c.user_id != uid}
        elif "UPDATE refresh_tokens" in sql and uid is not None:
            now = datetime.now(timezone.utc)
            for rt in self.refresh_tokens:
                if rt.user_id == uid and rt.revoked_at is None:
                    rt.revoked_at = now
        return SimpleNamespace(rowcount=0)

    async def flush(self):
        return None

    async def commit(self):
        return None


def _user(
    role: UserRole,
    email: str,
    password: str = "StrongPass123!",
    *,
    mfa_enabled: bool = False,
    secret: str | None = None,
) -> User:
    u = User(
        id=uuid.uuid4(),
        email=email,
        password_hash=hash_password(password),
        full_name=f"User {role.value}",
        role=role,
        is_active=True,
        must_change_password=False,
        mfa_enabled=mfa_enabled,
        mfa_secret_encrypted=encrypt_totp_secret(secret) if secret else None,
        mfa_last_used_step=None,
    )
    u.feature_permissions = None
    return u


def test_admin_without_mfa_blocked_from_other_endpoints_until_setup_complete():
    db = _MfaFakeSession()
    admin = _user(UserRole.ADMIN, "admin@lms.com", mfa_enabled=False)
    db.users[admin.id] = admin

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        headers = {"Authorization": f"Bearer {create_access_token(admin.id, 'admin')}"}

        # Blocked on normal endpoints with 403 MFA_SETUP_REQUIRED
        blocked = client.get("/api/v1/admin/users", headers=headers)
        assert blocked.status_code == 403
        assert blocked.json()["detail"]["code"] == "MFA_SETUP_REQUIRED"

        # /auth/me still works and advertises mfa_required=True, mfa_enabled=False
        me = client.get("/api/v1/auth/me", headers=headers)
        assert me.status_code == 200
        assert me.json()["mfa_required"] is True
        assert me.json()["mfa_enabled"] is False

        # /auth/mfa/setup returns otpauth URI + PNG QR data URL and does NOT enable yet
        setup = client.post("/api/v1/auth/mfa/setup", headers=headers)
        assert setup.status_code == 200
        s_body = setup.json()
        assert s_body["otpauth_uri"].startswith("otpauth://totp/")
        assert s_body["qr_data_url"].startswith("data:image/png;base64,")
        assert admin.mfa_enabled is False

        # Still blocked before /auth/mfa/enable
        assert client.get("/api/v1/admin/users", headers=headers).status_code == 403

        # Enable with valid TOTP code -> returns 10 backup codes once & unblocks admin endpoints
        code = pyotp.TOTP(s_body["manual_key"], interval=30).now()
        enabled = client.post("/api/v1/auth/mfa/enable", headers=headers, json={"code": code})
        assert enabled.status_code == 200
        assert enabled.json()["mfa_enabled"] is True
        assert len(enabled.json()["backup_codes"]) == 10
        assert admin.mfa_enabled is True
        assert len(db.backup_codes) == 10

        # Now admin endpoints work!
        assert client.get("/api/v1/admin/users", headers=headers).status_code == 200
    finally:
        app.dependency_overrides.clear()


def test_login_without_mfa_code_gets_no_tokens_and_replayed_code_rejected():
    db = _MfaFakeSession()
    secret = generate_totp_secret()
    teacher = _user(UserRole.TEACHER, "t@lms.com", "TeacherPass123!", mfa_enabled=True, secret=secret)
    db.users[teacher.id] = teacher

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)

        # 1. Password login with MFA enabled MUST NOT return access or refresh tokens
        login1 = client.post("/api/v1/auth/login", json={"email": "t@lms.com", "password": "TeacherPass123!"})
        assert login1.status_code == 200
        l1 = login1.json()
        assert l1["mfa_required"] is True
        assert l1["access_token"] is None
        assert l1["refresh_token"] is None
        assert l1["mfa_token"] is not None
        assert decode_token(l1["mfa_token"], "mfa_pending")["sub"] == str(teacher.id)
        assert len(db.refresh_tokens) == 0

        # 2. Verify with valid TOTP code -> returns real tokens & marks challenge used
        totp_code = pyotp.TOTP(secret, interval=30).now()
        v1 = client.post(
            "/api/v1/auth/mfa/verify",
            json={"mfa_token": l1["mfa_token"], "code": totp_code},
        )
        assert v1.status_code == 200
        assert v1.json()["access_token"] is not None
        assert v1.json()["refresh_token"] is not None

        # 3. Single-use mfa_token cannot be reused
        reuse = client.post(
            "/api/v1/auth/mfa/verify",
            json={"mfa_token": l1["mfa_token"], "code": totp_code},
        )
        assert reuse.status_code == 401

        # 4. New login + REPLAYED same TOTP code (same 30s step) MUST be rejected!
        login2 = client.post("/api/v1/auth/login", json={"email": "t@lms.com", "password": "TeacherPass123!"})
        assert login2.status_code == 200
        mfa_token2 = login2.json()["mfa_token"]
        replayed = client.post(
            "/api/v1/auth/mfa/verify",
            json={"mfa_token": mfa_token2, "code": totp_code},
        )
        assert replayed.status_code == 401
    finally:
        app.dependency_overrides.clear()


def test_backup_code_works_once_rate_limit_and_super_admin_reset():
    db = _MfaFakeSession()
    sa = _user(UserRole.SUPER_ADMIN, "sa@lms.com", "SuperPass123!", mfa_enabled=True, secret=generate_totp_secret())
    student = _user(UserRole.STUDENT, "s@lms.com", "StudentPass123!", mfa_enabled=False)
    db.users[sa.id] = sa
    db.users[student.id] = student

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s_h = {"Authorization": f"Bearer {create_access_token(student.id, 'student')}"}
        sa_h = {"Authorization": f"Bearer {create_access_token(sa.id, 'super_admin')}"}

        # Setup + enable MFA for student to obtain real one-time backup codes
        setup = client.post("/api/v1/auth/mfa/setup", headers=s_h).json()
        code = pyotp.TOTP(setup["manual_key"], interval=30).now()
        enable_resp = client.post("/api/v1/auth/mfa/enable", headers=s_h, json={"code": code})
        assert enable_resp.status_code == 200
        backup_code = enable_resp.json()["backup_codes"][0]

        # Login + verify with backup code #1 -> succeeds
        l1 = client.post("/api/v1/auth/login", json={"email": "s@lms.com", "password": "StudentPass123!"}).json()
        v_ok = client.post(
            "/api/v1/auth/mfa/verify",
            json={"mfa_token": l1["mfa_token"], "backup_code": backup_code},
        )
        assert v_ok.status_code == 200
        assert v_ok.json()["access_token"] is not None

        # Same backup code CANNOT be used a second time!
        l2 = client.post("/api/v1/auth/login", json={"email": "s@lms.com", "password": "StudentPass123!"}).json()
        v_dup = client.post(
            "/api/v1/auth/mfa/verify",
            json={"mfa_token": l2["mfa_token"], "backup_code": backup_code},
        )
        assert v_dup.status_code == 401

        # 4 more wrong codes (5 total) -> locks with 429
        for idx in range(4):
            r = client.post(
                "/api/v1/auth/mfa/verify",
                json={"mfa_token": l2["mfa_token"], "code": "000000"},
            )
            if idx < 3:
                assert r.status_code == 401
            else:
                assert r.status_code == 429

        # SUPER_ADMIN cannot reset their OWN MFA via admin reset endpoint
        assert client.post(f"/api/v1/admin/users/{sa.id}/reset-mfa", headers=sa_h).status_code == 400

        # SUPER_ADMIN CAN reset student's MFA -> disables MFA & revokes student's refresh tokens
        reset = client.post(f"/api/v1/admin/users/{student.id}/reset-mfa", headers=sa_h)
        assert reset.status_code == 200
        assert student.mfa_enabled is False
        assert all(rt.revoked_at is not None for rt in db.refresh_tokens if rt.user_id == student.id)

        # Ensure audit logs recorded MFA events and NEVER contain raw secret or backup codes
        audit_actions = {a.action for a in db.audit_logs}
        assert {"mfa.setup", "mfa.enable", "mfa.backup_code_used", "mfa.verify_failed", "mfa.reset"} <= audit_actions
        dumped = json.dumps([{"s": a.summary, "c": a.changes} for a in db.audit_logs])
        assert setup["manual_key"] not in dumped
        assert backup_code not in dumped
    finally:
        app.dependency_overrides.clear()


def test_verify_totp_code_unit_replay_and_window():
    secret = generate_totp_secret()
    t0 = datetime(2026, 12, 17, 12, 0, 15, tzinfo=timezone.utc)
    step0 = int(t0.timestamp()) // 30
    code0 = pyotp.TOTP(secret, interval=30).at(step0 * 30)

    assert verify_totp_code(secret, code0, last_used_step=None, now=t0) == step0
    # Same step replayed -> rejected
    assert verify_totp_code(secret, code0, last_used_step=step0, now=t0) is None
    # Next step -> accepted
    code1 = pyotp.TOTP(secret, interval=30).at((step0 + 1) * 30)
    assert verify_totp_code(secret, code1, last_used_step=step0, now=t0) == step0 + 1
