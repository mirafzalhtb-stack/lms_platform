from __future__ import annotations

import asyncio
import io
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pyotp
import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy.exc import IntegrityError

from app.core.database import get_db
from app.core.security import create_access_token, hash_opaque_token, hash_password
from app.main import app
from app.models.assignment import Assignment
from app.models.audit import AuditLog
from app.models.enums import (
    AccessOverride,
    AssignmentType,
    EnrollmentStatus,
    QuizDifficulty,
    QuizQuestionType,
    SubmissionStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.payment import PaymentSettings, StudentPayment
from app.models.quiz import QuizAttempt, QuizQuestion
from app.models.submission import Submission
from app.models.user import LoginAttempt, MfaBackupCode, MfaChallenge, RefreshToken, User
from app.services.quiz_service import QuizSettingsModel


def _make_user(
    role: UserRole,
    full_name: str,
    email: str,
    *,
    mfa_enabled: bool | None = None,
) -> User:
    return User(
        id=uuid.uuid4(),
        email=email,
        full_name=full_name,
        password_hash=hash_password("StrongPass123!"),
        role=role,
        is_active=True,
        must_change_password=False,
        mfa_enabled=(
            mfa_enabled
            if mfa_enabled is not None
            else role in {UserRole.SUPER_ADMIN, UserRole.ADMIN}
        ),
    )


def _auth(user: User) -> dict[str, str]:
    return {"Authorization": f"Bearer {create_access_token(str(user.id), user.role.value)}"}


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _SecurityFixSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.groups: dict[uuid.UUID, StudyGroup] = {}
        self.group_teachers: list[GroupTeacher] = []
        self.enrollments: list[GroupEnrollment] = []
        self.assignments: dict[uuid.UUID, Assignment] = {}
        self.questions: dict[uuid.UUID, QuizQuestion] = {}
        self.submissions: dict[uuid.UUID, Submission] = {}
        self.attempts: dict[uuid.UUID, QuizAttempt] = {}
        self.payments: list[StudentPayment] = []
        self.payment_settings = PaymentSettings(
            id=1,
            default_due_day=1,
            auto_block_enabled=True,
        )
        self.refresh_tokens: list[RefreshToken] = []
        self.backup_codes: list[MfaBackupCode] = []
        self.challenges: dict[uuid.UUID, MfaChallenge] = {}
        self.login_attempts: list[LoginAttempt] = []
        self.audit_logs: list[AuditLog] = []
        self.executed_sql: list[str] = []
        self._pending_adds: list[object] = []

    def add(self, obj):
        now = datetime.now(timezone.utc)
        if not getattr(obj, "id", None):
            obj.id = uuid.uuid4()
        if hasattr(obj, "created_at") and getattr(obj, "created_at", None) is None:
            obj.created_at = now

        # Enforce partial unique index uq_quiz_attempts_one_open on (assignment_id, student_id) WHERE status='in_progress'
        if isinstance(obj, QuizAttempt) and obj.status == "in_progress":
            conflict = any(
                a.id != obj.id
                and a.assignment_id == obj.assignment_id
                and a.student_id == obj.student_id
                and a.status == "in_progress"
                for a in self.attempts.values()
            )
            if conflict:
                raise IntegrityError("INSERT quiz_attempts", {}, Exception("uq_quiz_attempts_one_open"))
            self.attempts[obj.id] = obj
            self._pending_adds.append(obj)
        elif isinstance(obj, QuizAttempt):
            self.attempts[obj.id] = obj
        elif isinstance(obj, QuizQuestion):
            self.questions[obj.id] = obj
        elif isinstance(obj, Assignment):
            self.assignments[obj.id] = obj
        elif isinstance(obj, Submission):
            self.submissions[obj.id] = obj
            self._pending_adds.append(obj)
        elif isinstance(obj, RefreshToken):
            self.refresh_tokens.append(obj)
        elif isinstance(obj, MfaBackupCode):
            self.backup_codes.append(obj)
        elif isinstance(obj, MfaChallenge):
            self.challenges[obj.id] = obj
        elif isinstance(obj, LoginAttempt):
            self.login_attempts.append(obj)
        elif isinstance(obj, AuditLog):
            self.audit_logs.append(obj)

    async def rollback(self):
        # Undo any uncommitted Submission added right before IntegrityError
        for obj in list(self._pending_adds):
            if isinstance(obj, Submission):
                self.submissions.pop(obj.id, None)
        self._pending_adds.clear()

    async def flush(self):
        return None

    async def commit(self):
        self._pending_adds.clear()

    async def refresh(self, _obj):
        return None

    async def execute(self, stmt):
        sql = str(stmt)
        self.executed_sql.append(sql)
        params = stmt.compile().params

        if "DELETE FROM mfa_backup_codes" in sql:
            uids = [v for v in params.values() if isinstance(v, uuid.UUID)]
            self.backup_codes = [c for c in self.backup_codes if c.user_id not in uids]
        elif "DELETE FROM mfa_challenges" in sql:
            uids = [v for v in params.values() if isinstance(v, uuid.UUID)]
            for cid in [k for k, v in self.challenges.items() if v.user_id in uids]:
                self.challenges.pop(cid, None)
        elif "UPDATE refresh_tokens" in sql:
            uid = next((v for v in params.values() if isinstance(v, uuid.UUID)), None)
            revoked_at = next((v for v in params.values() if isinstance(v, datetime)), datetime.now(timezone.utc))
            keep_hash = next((v for v in params.values() if isinstance(v, str)), None)
            for rt in self.refresh_tokens:
                if uid is not None and rt.user_id != uid:
                    continue
                if rt.revoked_at is not None:
                    continue
                if keep_hash is not None and rt.token_hash == keep_hash:
                    continue
                rt.revoked_at = revoked_at
        return None

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is StudyGroup:
            return self.groups.get(pk)
        if model is Assignment:
            return self.assignments.get(pk)
        if model is QuizQuestion:
            return self.questions.get(pk)
        if model is Submission:
            return self.submissions.get(pk)
        if model is QuizAttempt:
            return self.attempts.get(pk)
        if model is MfaChallenge:
            return self.challenges.get(pk)
        if model is PaymentSettings and pk == 1:
            return self.payment_settings
        return None

    async def scalar(self, stmt):
        sql = str(stmt)
        self.executed_sql.append(sql)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "count(login_attempts.id)" in sql.lower():
            return 0
        if "FROM mfa_challenges" in sql:
            return next((self.challenges[u] for u in uuids if u in self.challenges), None)
        if "FROM users" in sql:
            for u in uuids:
                if u in self.users:
                    return self.users[u]
            for v in params.values():
                if isinstance(v, str):
                    for usr in self.users.values():
                        if usr.email.lower() == v.lower():
                            return usr
            return None
        if "FROM refresh_tokens" in sql:
            tok_hash = next((v for v in params.values() if isinstance(v, str)), None)
            require_unrevoked = "revoked_at IS NULL" in sql
            return next(
                (
                    rt
                    for rt in self.refresh_tokens
                    if rt.token_hash == tok_hash and (not require_unrevoked or rt.revoked_at is None)
                ),
                None,
            )
        if "FROM group_teachers" in sql:
            return next(
                (gt for gt in self.group_teachers if gt.group_id in uuids and gt.teacher_id in uuids),
                None,
            )
        if "FROM group_enrollments" in sql:
            return next(
                (
                    en
                    for en in self.enrollments
                    if en.group_id in uuids
                    and en.student_id in uuids
                    and en.status == EnrollmentStatus.ACTIVE
                ),
                None,
            )
        if "max(submissions.attempt_number)" in sql:
            matching = [
                s.attempt_number
                for s in self.submissions.values()
                if s.assignment_id in uuids and s.student_id in uuids
            ]
            return max(matching) if matching else None
        if "FROM quiz_attempts" in sql:
            rows = [a for a in self.attempts.values() if a.assignment_id in uuids and a.student_id in uuids]
            if "quiz_attempts.status =" in sql:
                statuses = [v for v in params.values() if isinstance(v, str)]
                rows = [a for a in rows if a.status in statuses]
            rows.sort(key=lambda a: a.attempt_number, reverse=True)
            return rows[0] if rows else None
        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        self.executed_sql.append(sql)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "FROM quiz_questions" in sql:
            rows = list(self.questions.values())
            if "quiz_questions.id IN" in sql:
                id_set = set(uuids)
                for v in params.values():
                    if isinstance(v, (list, tuple, set)):
                        id_set.update(x for x in v if isinstance(x, uuid.UUID))
                rows = [q for q in rows if q.id in id_set]
            return _FakeScalars(rows)

        if "FROM quiz_attempts" in sql:
            rows = list(self.attempts.values())
            if "quiz_attempts.assignment_id =" in sql:
                rows = [a for a in rows if a.assignment_id in uuids]
            if "quiz_attempts.student_id =" in sql:
                rows = [a for a in rows if a.student_id in uuids]
            if "quiz_attempts.status =" in sql:
                statuses = [v for v in params.values() if isinstance(v, str)]
                rows = [a for a in rows if a.status in statuses]
            rows.sort(key=lambda a: a.attempt_number, reverse=True)
            return _FakeScalars(rows)

        if "FROM student_payments" in sql:
            rows = [p for p in self.payments if p.student_id in uuids]
            return _FakeScalars(rows)

        if "FROM group_enrollments" in sql:
            rows = [
                e
                for e in self.enrollments
                if e.group_id in uuids and e.status == EnrollmentStatus.ACTIVE
            ]
            return _FakeScalars(rows)

        if "FROM assignments" in sql:
            rows = [a for a in self.assignments.values() if a.group_id in uuids and a.is_published]
            return _FakeScalars(rows)

        if "FROM submissions" in sql:
            id_set = set(uuids)
            for v in params.values():
                if isinstance(v, (list, tuple, set)):
                    id_set.update(x for x in v if isinstance(x, uuid.UUID))
            rows = [s for s in self.submissions.values() if s.assignment_id in id_set]
            rows.sort(key=lambda s: (s.attempt_number, s.created_at or datetime.now(timezone.utc)))
            return _FakeScalars(rows)

        if "FROM attendance_records" in sql:
            return _FakeScalars([])

        if "FROM users" in sql:
            id_set = set(uuids)
            for v in params.values():
                if isinstance(v, (list, tuple, set)):
                    id_set.update(x for x in v if isinstance(x, uuid.UUID))
            return _FakeScalars([u for u in self.users.values() if u.id in id_set])

        if "FROM mfa_backup_codes" in sql:
            return _FakeScalars([c for c in self.backup_codes if c.user_id in uuids and c.used_at is None])

        return _FakeScalars([])


@pytest.fixture
def sec_ctx():
    db = _SecurityFixSession()
    teacher = _make_user(UserRole.TEACHER, "Ustoz Karim", "teacher@sec.local", mfa_enabled=False)
    student_paid = _make_user(UserRole.STUDENT, "Aliyev Paid", "paid@sec.local")
    student_unpaid = _make_user(UserRole.STUDENT, "-FormulaStudent", "unpaid@sec.local")

    for u in (teacher, student_paid, student_unpaid):
        db.users[u.id] = u

    group = StudyGroup(id=uuid.uuid4(), name="Security Group", code="SEC-1", subject="CS")
    db.groups[group.id] = group
    db.group_teachers.append(GroupTeacher(group_id=group.id, teacher_id=teacher.id))

    en_paid = GroupEnrollment(
        id=uuid.uuid4(),
        group_id=group.id,
        student_id=student_paid.id,
        status=EnrollmentStatus.ACTIVE,
        access_override=AccessOverride.FORCE_UNLOCK,
        enrolled_at=datetime.now(timezone.utc) - timedelta(days=30),
    )
    en_paid.student = student_paid

    # Unpaid student enrolled 20 days ago (past 7-day grace period, past default_due_day=1, no payment)
    en_unpaid = GroupEnrollment(
        id=uuid.uuid4(),
        group_id=group.id,
        student_id=student_unpaid.id,
        status=EnrollmentStatus.ACTIVE,
        access_override=AccessOverride.AUTO,
        enrolled_at=datetime.now(timezone.utc) - timedelta(days=20),
    )
    en_unpaid.student = student_unpaid
    db.enrollments.extend([en_paid, en_unpaid])

    q1 = QuizQuestion(
        id=uuid.uuid4(),
        owner_id=teacher.id,
        subject="Math",
        topic="Algebra",
        difficulty=QuizDifficulty.EASY.value,
        question_type=QuizQuestionType.SINGLE_CHOICE.value,
        text="=1+1",
        options_json=[
            {"key": "A", "label": "@option_a"},
            {"key": "B", "label": "+option_b"},
        ],
        correct_answer_json={"key": "A"},
        points=Decimal("2.00"),
        explanation="-Secret explanation",
        is_shared=True,
    )
    db.questions[q1.id] = q1

    async def _override():
        yield db

    app.dependency_overrides[get_db] = _override
    client = TestClient(app)
    yield {
        "client": client,
        "db": db,
        "teacher": teacher,
        "student_paid": student_paid,
        "student_unpaid": student_unpaid,
        "group": group,
        "q1": q1,
    }
    app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# Test 1: No is_correct / answers before max_attempts used up + best score policy
# ---------------------------------------------------------------------------


def test_quiz_no_per_question_reveal_before_attempts_exhausted_and_best_score_policy(sec_ctx):
    client = sec_ctx["client"]
    db = sec_ctx["db"]
    teacher = sec_ctx["teacher"]
    student = sec_ctx["student_paid"]
    group = sec_ctx["group"]
    q1 = sec_ctx["q1"]

    # Default settings check
    defaults = QuizSettingsModel()
    assert defaults.show_correct_answers == "after_due_date"
    assert defaults.score_policy == "best"

    future_due = datetime.now(timezone.utc) + timedelta(days=3)
    quiz = Assignment(
        id=uuid.uuid4(),
        group_id=group.id,
        created_by_id=teacher.id,
        title="Multi-attempt Quiz",
        assignment_type=AssignmentType.QUIZ,
        max_score=Decimal("100.00"),
        due_at=future_due,
        is_published=True,
        settings_json={
            "grading_mode": "auto",
            "quiz": {
                "selection_mode": "fixed",
                "question_ids": [str(q1.id)],
                "max_attempts": 2,
                "show_correct_answers": "after_submit",
                "score_policy": "best",
            },
        },
    )
    db.assignments[quiz.id] = quiz

    # Attempt 1: answer A -> 100.0, but attempts_used (1) < max_attempts (2) and before due_at!
    r_s1 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    att1_id = r_s1.json()["attempt_id"]
    r_sub1 = client.post(
        f"/api/v1/quiz-attempts/{att1_id}/submit",
        json={"answers": {str(q1.id): {"key": "A"}}},
        headers=_auth(student),
    )
    assert r_sub1.status_code == 200
    d1 = r_sub1.json()
    assert d1["scaled_score"] == 100.0
    assert d1["percentage"] == 100.0
    assert d1["answers_revealed"] is False
    assert "is_correct" not in d1["questions"][0]
    assert "is_partial" not in d1["questions"][0]
    assert "awarded_points" not in d1["questions"][0]
    assert "correct_answer" not in d1["questions"][0]

    # GET /quiz-attempts/{att1_id} must ALSO hide per-question results while attempts remain
    r_get1 = client.get(f"/api/v1/quiz-attempts/{att1_id}", headers=_auth(student))
    assert r_get1.status_code == 200
    assert "is_correct" not in r_get1.json()["questions"][0]

    # Attempt 2 (final attempt): answer B -> 0.0; now attempts_used == max_attempts == 2 -> revealed!
    r_s2 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    att2_id = r_s2.json()["attempt_id"]
    r_sub2 = client.post(
        f"/api/v1/quiz-attempts/{att2_id}/submit",
        json={"answers": {str(q1.id): {"key": "B"}}},
        headers=_auth(student),
    )
    assert r_sub2.status_code == 200
    d2 = r_sub2.json()
    assert d2["scaled_score"] == 0.0
    assert d2["answers_revealed"] is True
    assert d2["questions"][0]["is_correct"] is False
    assert d2["questions"][0]["awarded_points"] == 0.0
    assert d2["questions"][0]["correct_answer"] == {"key": "A"}

    # Gradebook & leaderboard must use score_policy="best" -> 100.0 (not 0.0 from Attempt 2!)
    r_gb = client.get(f"/api/v1/groups/{group.id}/gradebook", headers=_auth(teacher))
    assert r_gb.status_code == 200
    student_row = next(r for r in r_gb.json()["students"] if r["student_id"] == str(student.id))
    assert student_row["assignment_scores"][str(quiz.id)] == 100.0
    assert student_row["total_points"] == 100.0


# ---------------------------------------------------------------------------
# Test 2: Two parallel /start calls -> single open attempt (FOR UPDATE + IntegrityError fallback)
# ---------------------------------------------------------------------------


def test_parallel_quiz_start_returns_single_attempt(sec_ctx, monkeypatch):
    client = sec_ctx["client"]
    db = sec_ctx["db"]
    teacher = sec_ctx["teacher"]
    student = sec_ctx["student_paid"]
    group = sec_ctx["group"]
    q1 = sec_ctx["q1"]

    quiz = Assignment(
        id=uuid.uuid4(),
        group_id=group.id,
        created_by_id=teacher.id,
        title="Race Test Quiz",
        assignment_type=AssignmentType.QUIZ,
        max_score=Decimal("100.00"),
        is_published=True,
        settings_json={
            "grading_mode": "auto",
            "quiz": {
                "selection_mode": "fixed",
                "question_ids": [str(q1.id)],
                "max_attempts": 3,
            },
        },
    )
    db.assignments[quiz.id] = quiz

    # First call creates the single open attempt
    r1 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    assert r1.status_code == 200
    first_attempt_id = r1.json()["attempt_id"]
    assert any("FOR UPDATE" in sql.upper() for sql in db.executed_sql)

    # Simulate a true concurrent race where a second request saw empty existing_attempts
    # before the first committed, and then hits IntegrityError from uq_quiz_attempts_one_open
    orig_scalars = db.scalars
    race_injected = {"done": False}

    async def _racing_scalars(stmt):
        sql = str(stmt)
        if "FROM quiz_attempts" in sql and "FOR UPDATE" in sql.upper() and not race_injected["done"]:
            race_injected["done"] = True
            return _FakeScalars([])  # Pretend the concurrent request hadn't seen attempt 1 yet
        return await orig_scalars(stmt)

    monkeypatch.setattr(db, "scalars", _racing_scalars)

    r2 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    assert r2.status_code == 200
    assert r2.json()["attempt_id"] == first_attempt_id
    assert len(db.attempts) == 1


# ---------------------------------------------------------------------------
# Test 3: Formula injection escaping in XLSX exports ("=1+1" exported as text)
# ---------------------------------------------------------------------------


def test_quiz_xlsx_exports_escape_formula_cells_as_text(sec_ctx):
    client = sec_ctx["client"]
    db = sec_ctx["db"]
    teacher = sec_ctx["teacher"]
    student = sec_ctx["student_paid"]
    group = sec_ctx["group"]
    q1 = sec_ctx["q1"]

    # 1. Question bank XLSX export
    r_q = client.get("/api/v1/quiz-questions/export-xlsx", headers=_auth(teacher))
    assert r_q.status_code == 200
    wb_q = load_workbook(io.BytesIO(r_q.content))
    ws_q = wb_q.active
    text_cell = ws_q.cell(row=2, column=5)  # "text" column
    opt_a_cell = ws_q.cell(row=2, column=6)  # "option_a"
    opt_b_cell = ws_q.cell(row=2, column=7)  # "option_b"
    expl_cell = ws_q.cell(row=2, column=14)  # "explanation"

    assert text_cell.value == "'=1+1"
    assert text_cell.data_type == "s"
    assert opt_a_cell.value == "'@option_a"
    assert opt_a_cell.data_type == "s"
    assert opt_b_cell.value == "'+option_b"
    assert opt_b_cell.data_type == "s"
    assert expl_cell.value == "'-Secret explanation"
    assert expl_cell.data_type == "s"

    # 2. Quiz results XLSX export (both student sheet & question stats sheet)
    quiz = Assignment(
        id=uuid.uuid4(),
        group_id=group.id,
        created_by_id=teacher.id,
        title="Formula Quiz",
        assignment_type=AssignmentType.QUIZ,
        max_score=Decimal("100.00"),
        is_published=True,
        settings_json={
            "grading_mode": "auto",
            "quiz": {"selection_mode": "fixed", "question_ids": [str(q1.id)]},
        },
    )
    db.assignments[quiz.id] = quiz
    r_start = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    client.post(
        f"/api/v1/quiz-attempts/{r_start.json()['attempt_id']}/submit",
        json={"answers": {str(q1.id): {"key": "A"}}},
        headers=_auth(student),
    )

    r_res = client.get(f"/api/v1/quizzes/{quiz.id}/results/export", headers=_auth(teacher))
    assert r_res.status_code == 200
    wb_res = load_workbook(io.BytesIO(r_res.content))
    ws_students = wb_res.worksheets[0]
    ws_stats = wb_res.worksheets[1]

    # Student "-FormulaStudent" must be escaped and stored as text
    student_names = {
        ws_students.cell(row=r, column=1).value: ws_students.cell(row=r, column=1).data_type
        for r in range(2, ws_students.max_row + 1)
    }
    assert "'-FormulaStudent" in student_names
    assert student_names["'-FormulaStudent"] == "s"

    # Question "=1+1" on stats sheet must be escaped and stored as text
    q_cell = ws_stats.cell(row=2, column=2)
    assert q_cell.value == "'=1+1"
    assert q_cell.data_type == "s"


# ---------------------------------------------------------------------------
# Test 4: Unpaid student gets 403 on /start (per-student payment lock)
# ---------------------------------------------------------------------------


def test_unpaid_student_gets_403_on_quiz_start(sec_ctx):
    client = sec_ctx["client"]
    db = sec_ctx["db"]
    teacher = sec_ctx["teacher"]
    student_unpaid = sec_ctx["student_unpaid"]
    group = sec_ctx["group"]
    q1 = sec_ctx["q1"]

    quiz = Assignment(
        id=uuid.uuid4(),
        group_id=group.id,
        created_by_id=teacher.id,
        title="Payment Gated Quiz",
        assignment_type=AssignmentType.QUIZ,
        max_score=Decimal("100.00"),
        is_published=True,
        settings_json={
            "grading_mode": "auto",
            "quiz": {"selection_mode": "fixed", "question_ids": [str(q1.id)]},
        },
    )
    db.assignments[quiz.id] = quiz

    # Ensure today's day > default_due_day (set default_due_day=0 so payment lock is guaranteed regardless of calendar day)
    db.payment_settings.default_due_day = 0

    r = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student_unpaid))
    assert r.status_code == 403
    assert r.json()["code"] == "PAYMENT_BLOCKED"


# ---------------------------------------------------------------------------
# Test 6 (+ Test 5): Old refresh token rejected after MFA enable; FOR UPDATE used
# ---------------------------------------------------------------------------


def test_mfa_enable_revokes_old_refresh_tokens_and_uses_row_locks(sec_ctx):
    client = sec_ctx["client"]
    db = sec_ctx["db"]
    teacher = sec_ctx["teacher"]

    now = datetime.now(timezone.utc)
    old_refresh = "old_password_only_session_token_abc123"
    cur_refresh = "current_session_token_xyz789"
    db.refresh_tokens.extend([
        RefreshToken(
            id=uuid.uuid4(),
            user_id=teacher.id,
            token_hash=hash_opaque_token(old_refresh),
            created_at=now - timedelta(hours=2),
            expires_at=now + timedelta(days=7),
            revoked_at=None,
        ),
        RefreshToken(
            id=uuid.uuid4(),
            user_id=teacher.id,
            token_hash=hash_opaque_token(cur_refresh),
            created_at=now - timedelta(minutes=5),
            expires_at=now + timedelta(days=7),
            revoked_at=None,
        ),
    ])

    # Setup MFA
    r_setup = client.post("/api/v1/auth/mfa/setup", headers=_auth(teacher))
    assert r_setup.status_code == 200
    secret = r_setup.json()["manual_key"]

    # Enable MFA passing current_refresh_token
    code = pyotp.TOTP(secret).now()
    db.executed_sql.clear()
    r_enable = client.post(
        "/api/v1/auth/mfa/enable",
        json={"code": code, "current_refresh_token": cur_refresh},
        headers=_auth(teacher),
    )
    assert r_enable.status_code == 200
    assert r_enable.json()["mfa_enabled"] is True
    assert any("FOR UPDATE" in sql.upper() for sql in db.executed_sql)

    # Old password-only refresh token MUST now be rejected (401)
    r_old = client.post("/api/v1/auth/refresh", json={"refresh_token": old_refresh})
    assert r_old.status_code == 401

    # Current session refresh token MUST still succeed (200)
    r_cur = client.post("/api/v1/auth/refresh", json={"refresh_token": cur_refresh})
    assert r_cur.status_code == 200
    assert r_cur.json()["access_token"]
