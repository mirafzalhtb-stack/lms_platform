from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.assignment import Assignment
from app.models.audit import AuditLog
from app.models.enums import AssignmentType, EnrollmentStatus, SubmissionStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.payment import PaymentSettings
from app.models.submission import Submission
from app.models.user import User
from app.services.audit_service import audit


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _AuditFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.groups: dict[uuid.UUID, StudyGroup] = {}
        self.group_teachers: list[GroupTeacher] = []
        self.enrollments: list[GroupEnrollment] = []
        self.assignments: dict[uuid.UUID, Assignment] = {}
        self.submissions: dict[uuid.UUID, Submission] = {}
        self.audit_logs: list[AuditLog] = []
        self.payment_settings = PaymentSettings(
            id=1,
            default_due_day=15,
            auto_block_enabled=True,
            webhook_secret="old_wh_secret_12345",
        )

    def add(self, obj):
        now = datetime.now(timezone.utc)
        if isinstance(obj, User):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            self.users[obj.id] = obj
        elif isinstance(obj, AuditLog):
            if not obj.id:
                obj.id = uuid.uuid4()
            if not obj.created_at:
                obj.created_at = now
            self.audit_logs.append(obj)
        elif isinstance(obj, Submission):
            if not obj.id:
                obj.id = uuid.uuid4()
            if obj.assignment_id in self.assignments:
                obj.assignment = self.assignments[obj.assignment_id]
            self.submissions[obj.id] = obj

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is StudyGroup:
            return self.groups.get(pk)
        if model is Assignment:
            return self.assignments.get(pk)
        if model is PaymentSettings and pk == 1:
            return self.payment_settings
        return None

    async def execute(self, _stmt):
        return None

    async def scalar(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "count(audit_logs.id)" in sql.lower():
            return len(self.audit_logs)
        if "count(login_attempts.id)" in sql.lower():
            return 0
        if "FROM group_teachers" in sql:
            return next(
                (gt for gt in self.group_teachers if gt.group_id in uuids and gt.teacher_id in uuids),
                None,
            )
        if "FROM submissions" in sql:
            sid = next((u for u in uuids if u in self.submissions), None)
            return self.submissions.get(sid)
        if "FROM users" in sql:
            email_val = next((v for v in params.values() if isinstance(v, str) and "@" in v), None)
            if email_val:
                return next((u for u in self.users.values() if u.email == email_val), None)
            return None
        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        if "FROM audit_logs" in sql:
            ordered = sorted(self.audit_logs, key=lambda r: r.created_at, reverse=True)
            return _FakeScalars(ordered)
        return _FakeScalars([])

    async def flush(self):
        return None

    async def commit(self):
        return None


def _make_user(role: UserRole, name: str, email: str, password: str = "Pass12345!") -> User:
    u = User(
        id=uuid.uuid4(),
        email=email,
        password_hash=hash_password(password),
        full_name=name,
        role=role,
        is_active=True,
        must_change_password=False,
        mfa_enabled=role in {UserRole.SUPER_ADMIN, UserRole.ADMIN},
    )
    u.feature_permissions = None
    return u


def test_audit_logs_accessible_only_by_super_admin_and_immutable_api():
    db = _AuditFakeSession()
    sa = _make_user(UserRole.SUPER_ADMIN, "Super Boss", "sa@lms.com")
    admin = _make_user(UserRole.ADMIN, "Admin Karimov", "admin@lms.com")
    teacher = _make_user(UserRole.TEACHER, "Ustoz Ali", "teacher@lms.com")
    student = _make_user(UserRole.STUDENT, "Talaba Vali", "student@lms.com")
    for u in (sa, admin, teacher, student):
        db.users[u.id] = u

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        sa_h = {"Authorization": f"Bearer {create_access_token(sa.id, 'super_admin')}"}
        admin_h = {"Authorization": f"Bearer {create_access_token(admin.id, 'admin')}"}
        teacher_h = {"Authorization": f"Bearer {create_access_token(teacher.id, 'teacher')}"}
        student_h = {"Authorization": f"Bearer {create_access_token(student.id, 'student')}"}

        # ADMIN, TEACHER, STUDENT must all get 403 on list & export
        for h in (admin_h, teacher_h, student_h):
            assert client.get("/api/v1/audit-logs", headers=h).status_code == 403
            assert client.get("/api/v1/audit-logs/export", headers=h).status_code == 403

        # SUPER_ADMIN gets 200 on list & export; export logs itself as "audit.export"
        assert client.get("/api/v1/audit-logs", headers=sa_h).status_code == 200
        exp = client.get("/api/v1/audit-logs/export", headers=sa_h)
        assert exp.status_code == 200
        assert "text/csv" in exp.headers["content-type"]
        assert any(r.action == "audit.export" for r in db.audit_logs)

        # No update/delete endpoints exist on /audit-logs
        fake_id = uuid.uuid4()
        assert client.delete(f"/api/v1/audit-logs/{fake_id}", headers=sa_h).status_code in {404, 405}
        assert client.patch(f"/api/v1/audit-logs/{fake_id}", headers=sa_h, json={}).status_code in {404, 405}
        assert client.put(f"/api/v1/audit-logs/{fake_id}", headers=sa_h, json={}).status_code in {404, 405}
    finally:
        app.dependency_overrides.clear()


def test_grade_change_creates_audit_log_with_old_and_new_score():
    db = _AuditFakeSession()
    teacher = _make_user(UserRole.TEACHER, "Karimov S.", "t@lms.com")
    student = _make_user(UserRole.STUDENT, "Aliyev A.", "s@lms.com")
    for u in (teacher, student):
        db.users[u.id] = u

    g = StudyGroup(id=uuid.uuid4(), name="Python-1", code="PY-1")
    db.groups[g.id] = g
    db.group_teachers.append(GroupTeacher(group_id=g.id, teacher_id=teacher.id, is_primary=True))
    db.enrollments.append(GroupEnrollment(group_id=g.id, student_id=student.id, status=EnrollmentStatus.ACTIVE))

    task = Assignment(
        id=uuid.uuid4(),
        group_id=g.id,
        title="Loops",
        assignment_type=AssignmentType.PYTHON,
        max_score=Decimal("100.00"),
        is_published=True,
        settings_json={},
    )
    db.assignments[task.id] = task
    sub = Submission(
        id=uuid.uuid4(),
        assignment_id=task.id,
        student_id=student.id,
        attempt_number=1,
        status=SubmissionStatus.GRADED,
        score=Decimal("70"),
    )
    db.add(sub)

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        t_h = {
            "Authorization": f"Bearer {create_access_token(teacher.id, 'teacher')}",
            "X-Request-ID": "req-grade-70-85",
        }
        resp = client.patch(
            f"/api/v1/submissions/{sub.id}/grade",
            headers=t_h,
            json={"score": 85, "teacher_feedback": "Yaxshi yaxshilandi"},
        )
        assert resp.status_code == 200
        assert len(db.audit_logs) == 1

        entry = db.audit_logs[0]
        assert entry.action == "grade.update"
        assert entry.actor_id == teacher.id
        assert entry.actor_name == "Karimov S."
        assert entry.target_type == "submission"
        assert entry.target_id == str(sub.id)
        assert entry.request_id == "req-grade-70-85"
        assert entry.changes["score"] == {"old": 70, "new": 85}
        assert "Python-1" in entry.summary
        assert "Aliyev A." in entry.summary
        assert "70" in entry.summary and "85" in entry.summary
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_passwords_and_secrets_never_appear_in_any_audit_log_row():
    db = _AuditFakeSession()
    sa = _make_user(UserRole.SUPER_ADMIN, "Super Boss", "sa@lms.com", password="SuperAdminPassword99!")
    admin = _make_user(UserRole.ADMIN, "Admin One", "admin@lms.com", password="AdminRealPassword88!")
    for u in (sa, admin):
        db.users[u.id] = u

    secret_custom_pwd = "UltraSecretUserPass777!"
    secret_wrong_pwd = "WrongAdminAttemptPass666!"
    secret_webhook = "whsec_live_super_secret_token_999"
    secret_mfa = "JBSWY3DPEHPK3PXP"
    secret_backup_code = "ABCD-1234-EFGH"

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        sa_h = {"Authorization": f"Bearer {create_access_token(sa.id, 'super_admin')}"}

        # 1. User create with custom password
        r_create = client.post(
            "/api/v1/admin/users",
            headers=sa_h,
            json={
                "email": "newstudent@lms.com",
                "password": secret_custom_pwd,
                "full_name": "Karimov Sarvar",
                "phone": "+998901234567",
                "role": "student",
            },
        )
        assert r_create.status_code == 201
        created_uid = r_create.json()["id"]

        # 2. Password reset (generates initial password Ks901234567)
        r_reset = client.post(f"/api/v1/admin/users/{created_uid}/reset-password", headers=sa_h)
        assert r_reset.status_code == 200

        # 3. Failed admin login
        r_fail = client.post(
            "/api/v1/auth/login",
            json={"email": "admin@lms.com", "password": secret_wrong_pwd},
        )
        assert r_fail.status_code == 401

        # 4. Payment settings update with webhook_secret
        r_pay = client.put(
            "/api/v1/admin/payments/settings",
            headers=sa_h,
            json={"default_due_day": 15, "auto_block_enabled": True, "webhook_secret": secret_webhook},
        )
        assert r_pay.status_code == 200

        # 5. Direct audit() call with MFA secrets, backup codes, tokens, receipt files
        await audit(
            db,
            sa,
            "user.mfa_enable",
            ("user", sa.id),
            "Super Admin MFA yoqdi",
            changes={
                "mfa_secret": {"old": None, "new": secret_mfa},
                "backup_codes": {"old": None, "new": [secret_backup_code]},
                "access_token": "eyJhbGciOiJIUzI1NiJ9.secret.sig",
                "receipt_file": b"binary-receipt-bytes",
            },
        )

        assert len(db.audit_logs) >= 5
        serialized_all = json.dumps(
            [{"summary": r.summary, "changes": r.changes} for r in db.audit_logs],
            ensure_ascii=False,
        )
        for forbidden in (
            secret_custom_pwd,
            secret_wrong_pwd,
            secret_webhook,
            "old_wh_secret_12345",
            "Ks901234567",
            secret_mfa,
            secret_backup_code,
            "eyJhbGciOiJIUzI1NiJ9",
            "binary-receipt-bytes",
            "$argon2",
        ):
            assert forbidden not in serialized_all

        # Verify sensitive fields are explicitly masked as "***"
        pay_log = next(r for r in db.audit_logs if r.action == "payment.settings_update")
        assert pay_log.changes["webhook_secret"] == {"old": "***", "new": "***"}
        mfa_log = next(r for r in db.audit_logs if r.action == "user.mfa_enable")
        assert mfa_log.changes["mfa_secret"] == {"old": None, "new": "***"}
        assert mfa_log.changes["backup_codes"] == {"old": None, "new": "***"}
        assert mfa_log.changes["access_token"] == "***"
        assert mfa_log.changes["receipt_file"] == "***"
    finally:
        app.dependency_overrides.clear()
