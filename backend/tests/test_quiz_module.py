from __future__ import annotations

import io
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.core.database import get_db
from app.core.security import create_access_token, hash_password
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
from app.models.quiz import QuizAttempt, QuizQuestion
from app.models.submission import Submission
from app.models.user import User
from app.services.quiz_service import grade_single_question, normalize_short_answer


def _make_user(role: UserRole, full_name: str, email: str) -> User:
    return User(
        id=uuid.uuid4(),
        email=email,
        full_name=full_name,
        password_hash=hash_password("StrongPass123!"),
        role=role,
        is_active=True,
        must_change_password=False,
        mfa_enabled=role in {UserRole.SUPER_ADMIN, UserRole.ADMIN},
    )


def _auth(user: User) -> dict[str, str]:
    token = create_access_token(str(user.id), user.role.value)
    return {"Authorization": f"Bearer {token}"}


# ---------------------------------------------------------------------------
# Pure Unit Tests: Grading Rules (Multiple Choice Partial, Short Answer, Numeric)
# ---------------------------------------------------------------------------


def test_multiple_choice_partial_credit_rules():
    q = QuizQuestion(
        id=uuid.uuid4(),
        subject="Python",
        topic="Types",
        difficulty="medium",
        question_type=QuizQuestionType.MULTIPLE_CHOICE.value,
        text="Which types are immutable?",
        options_json=[
            {"key": "A", "label": "tuple"},
            {"key": "B", "label": "str"},
            {"key": "C", "label": "list"},
            {"key": "D", "label": "dict"},
        ],
        correct_answer_json={"keys": ["A", "B"]},
        points=Decimal("2.00"),
    )

    # Exact match -> full 2.00
    r_exact = grade_single_question(q, {"keys": ["A", "B"]})
    assert r_exact.is_correct is True
    assert r_exact.is_partial is False
    assert r_exact.awarded_points == Decimal("2.00")

    # 1 right, 0 wrong -> (1 - 0)/2 * 2.00 = 1.00 (partial)
    r_one = grade_single_question(q, {"keys": ["A"]})
    assert r_one.is_correct is False
    assert r_one.is_partial is True
    assert r_one.awarded_points == Decimal("1.00")

    # 1 right, 1 wrong -> (1 - 1)/2 = 0.00
    r_cancel = grade_single_question(q, {"keys": ["A", "C"]})
    assert r_cancel.is_correct is False
    assert r_cancel.is_partial is False
    assert r_cancel.awarded_points == Decimal("0.00")

    # 2 right, 1 wrong -> (2 - 1)/2 * 2.00 = 1.00 (partial)
    r_extra = grade_single_question(q, {"keys": ["A", "B", "C"]})
    assert r_extra.is_correct is False
    assert r_extra.is_partial is True
    assert r_extra.awarded_points == Decimal("1.00")

    # Selecting all 4 options -> (2 - 2)/2 = 0.00 (cannot game by ticking everything)
    r_all = grade_single_question(q, {"keys": ["A", "B", "C", "D"]})
    assert r_all.awarded_points == Decimal("0.00")


def test_short_answer_and_numeric_grading():
    assert normalize_short_answer("  O‘zbekiston   Respublikasi  ") == "ozbekiston respublikasi"
    assert normalize_short_answer("o'zbekiston respublikasi") == "ozbekiston respublikasi"

    q_short = QuizQuestion(
        id=uuid.uuid4(),
        subject="Geo",
        topic="Capitals",
        difficulty="easy",
        question_type=QuizQuestionType.SHORT_ANSWER.value,
        text="Capital of Uzbekistan?",
        options_json=[],
        correct_answer_json={"accepted": ["O'zbekiston", "Toshkent"]},
        points=Decimal("1.00"),
    )
    assert grade_single_question(q_short, {"text": "  o`zbekiston "}).is_correct is True
    assert grade_single_question(q_short, {"text": "TOSHKENT"}).is_correct is True
    assert grade_single_question(q_short, {"text": "Samarqand"}).is_correct is False

    q_num = QuizQuestion(
        id=uuid.uuid4(),
        subject="Math",
        topic="Pi",
        difficulty="medium",
        question_type=QuizQuestionType.NUMERIC.value,
        text="Value of pi?",
        options_json=[],
        correct_answer_json={"value": 3.14, "tolerance": 0.01},
        points=Decimal("2.00"),
    )
    assert grade_single_question(q_num, {"value": "3,15"}).awarded_points == Decimal("2.00")
    assert grade_single_question(q_num, {"value": 3.13}).awarded_points == Decimal("2.00")
    assert grade_single_question(q_num, {"value": 3.16}).awarded_points == Decimal("0.00")


# ---------------------------------------------------------------------------
# API Integration Tests (Fake AsyncSession matching rest of test suite)
# ---------------------------------------------------------------------------


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _QuizFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.groups: dict[uuid.UUID, StudyGroup] = {}
        self.group_teachers: list[GroupTeacher] = []
        self.enrollments: list[GroupEnrollment] = []
        self.assignments: dict[uuid.UUID, Assignment] = {}
        self.questions: dict[uuid.UUID, QuizQuestion] = {}
        self.submissions: dict[uuid.UUID, Submission] = {}
        self.attempts: dict[uuid.UUID, QuizAttempt] = {}
        self.audit_logs: list[AuditLog] = []

    def add(self, obj):
        now = datetime.now(timezone.utc)
        if not getattr(obj, "id", None):
            obj.id = uuid.uuid4()
        if hasattr(obj, "created_at") and getattr(obj, "created_at", None) is None:
            obj.created_at = now
        if isinstance(obj, QuizQuestion):
            self.questions[obj.id] = obj
        elif isinstance(obj, Assignment):
            self.assignments[obj.id] = obj
        elif isinstance(obj, Submission):
            self.submissions[obj.id] = obj
        elif isinstance(obj, QuizAttempt):
            self.attempts[obj.id] = obj
        elif isinstance(obj, AuditLog):
            self.audit_logs.append(obj)

    async def delete(self, obj):
        if isinstance(obj, QuizQuestion):
            self.questions.pop(obj.id, None)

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
        return None

    async def scalar(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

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
        return None

    async def scalars(self, stmt):
        sql = str(stmt)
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
            for k, v in params.items():
                if "subject" in k and isinstance(v, str):
                    rows = [q for q in rows if q.subject == v]
                elif "topic" in k and isinstance(v, str):
                    rows = [q for q in rows if q.topic == v]
                elif "difficulty" in k and isinstance(v, str):
                    rows = [q for q in rows if q.difficulty == v]
            return _FakeScalars(rows)

        if "FROM quiz_attempts" in sql:
            rows = list(self.attempts.values())
            if "quiz_attempts.assignment_id =" in sql:
                rows = [a for a in rows if a.assignment_id in uuids]
            if "quiz_attempts.student_id =" in sql:
                rows = [a for a in rows if a.student_id in uuids]
            if "quiz_attempts.status =" in sql:
                status_vals = [v for v in params.values() if isinstance(v, str)]
                rows = [a for a in rows if a.status in status_vals]
            rows.sort(key=lambda a: a.attempt_number, reverse=True)
            return _FakeScalars(rows)

        if "FROM group_enrollments" in sql:
            rows = [
                e
                for e in self.enrollments
                if e.group_id in uuids and e.status == EnrollmentStatus.ACTIVE
            ]
            return _FakeScalars(rows)

        if "FROM users" in sql:
            id_set = set(uuids)
            for v in params.values():
                if isinstance(v, (list, tuple, set)):
                    id_set.update(x for x in v if isinstance(x, uuid.UUID))
            return _FakeScalars([u for u in self.users.values() if u.id in id_set])

        return _FakeScalars([])

    async def flush(self):
        return None

    async def commit(self):
        return None

    async def refresh(self, _obj):
        return None


@pytest.fixture
def quiz_ctx():
    db = _QuizFakeSession()
    teacher = _make_user(UserRole.TEACHER, "Ustoz Aziza", "aziza@test.local")
    student = _make_user(UserRole.STUDENT, "Aliyev Bekzod", "bekzod@test.local")
    db.users[teacher.id] = teacher
    db.users[student.id] = student

    group = StudyGroup(id=uuid.uuid4(), name="Python 1", code="PY-1", subject="Python")
    db.groups[group.id] = group
    db.group_teachers.append(GroupTeacher(group_id=group.id, teacher_id=teacher.id))
    db.enrollments.append(
        GroupEnrollment(
            id=uuid.uuid4(),
            group_id=group.id,
            student_id=student.id,
            status=EnrollmentStatus.ACTIVE,
            access_override=AccessOverride.FORCE_UNLOCK,
            enrolled_at=datetime.now(timezone.utc),
        )
    )

    # Seed 6 questions in bank (Python / Loops)
    questions: list[QuizQuestion] = []
    for i in range(6):
        q = QuizQuestion(
            id=uuid.uuid4(),
            owner_id=teacher.id,
            subject="Python",
            topic="Loops",
            difficulty=QuizDifficulty.EASY.value,
            question_type=QuizQuestionType.SINGLE_CHOICE.value,
            text=f"Question {i + 1}: Choose A",
            options_json=[
                {"key": "A", "label": "Alpha"},
                {"key": "B", "label": "Beta"},
                {"key": "C", "label": "Gamma"},
                {"key": "D", "label": "Delta"},
            ],
            correct_answer_json={"key": "A"},
            points=Decimal("2.00"),
            explanation=f"Secret explanation {i + 1}",
            is_shared=True,
        )
        db.questions[q.id] = q
        questions.append(q)

    async def _override():
        yield db

    app.dependency_overrides[get_db] = _override
    client = TestClient(app)
    yield {
        "client": client,
        "db": db,
        "teacher": teacher,
        "student": student,
        "group": group,
        "questions": questions,
    }
    app.dependency_overrides.clear()


def _create_quiz_assignment(
    db: _QuizFakeSession,
    group: StudyGroup,
    teacher: User,
    quiz_settings: dict,
    *,
    due_at: datetime | None = None,
) -> Assignment:
    a = Assignment(
        id=uuid.uuid4(),
        group_id=group.id,
        created_by_id=teacher.id,
        title="Midterm Quiz",
        assignment_type=AssignmentType.QUIZ,
        max_score=Decimal("100.00"),
        due_at=due_at,
        is_published=True,
        settings_json={"grading_mode": "auto", "quiz": quiz_settings},
    )
    db.assignments[a.id] = a
    return a


def test_answers_hidden_in_start_and_reveal_policy(quiz_ctx):
    client = quiz_ctx["client"]
    db = quiz_ctx["db"]
    teacher = quiz_ctx["teacher"]
    student = quiz_ctx["student"]
    group = quiz_ctx["group"]
    q0 = quiz_ctx["questions"][0]

    # Case 1: show_correct_answers = "after_due_date" (due in future)
    future_due = datetime.now(timezone.utc) + timedelta(days=2)
    quiz = _create_quiz_assignment(
        db,
        group,
        teacher,
        {
            "selection_mode": "fixed",
            "question_ids": [str(q0.id)],
            "time_limit_minutes": 15,
            "max_attempts": 1,
            "pass_score_pct": 60,
            "show_correct_answers": "after_due_date",
        },
        due_at=future_due,
    )

    r_start = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    assert r_start.status_code == 200
    data = r_start.json()
    assert data["answers_revealed"] is False
    q_payload = data["questions"][0]
    assert "correct_answer" not in q_payload
    assert "explanation" not in q_payload
    assert "Secret explanation" not in r_start.text

    # Submit before due date -> graded, but correct_answer STILL hidden until due_at passes
    att_id = data["attempt_id"]
    r_sub = client.post(
        f"/api/v1/quiz-attempts/{att_id}/submit",
        json={"answers": {str(q0.id): {"key": "A"}}, "tab_switch_count": 3},
        headers=_auth(student),
    )
    assert r_sub.status_code == 200
    sub_data = r_sub.json()
    assert sub_data["status"] == "graded"
    assert sub_data["scaled_score"] == 100.0
    assert sub_data["passed"] is True
    assert sub_data["tab_switch_count"] == 3  # informational only, did NOT fail
    assert sub_data["answers_revealed"] is False
    assert "correct_answer" not in sub_data["questions"][0]

    # Once due_at passes, GET /quiz-attempts/{id} reveals answers & explanation
    quiz.due_at = datetime.now(timezone.utc) - timedelta(minutes=5)
    r_after = client.get(f"/api/v1/quiz-attempts/{att_id}", headers=_auth(student))
    assert r_after.status_code == 200
    assert r_after.json()["answers_revealed"] is True
    assert r_after.json()["questions"][0]["correct_answer"] == {"key": "A"}
    assert r_after.json()["questions"][0]["explanation"] == q0.explanation


def test_time_limit_enforced_on_server_and_ignores_late_answers(quiz_ctx):
    client = quiz_ctx["client"]
    db = quiz_ctx["db"]
    teacher = quiz_ctx["teacher"]
    student = quiz_ctx["student"]
    group = quiz_ctx["group"]
    q0, q1 = quiz_ctx["questions"][0], quiz_ctx["questions"][1]

    quiz = _create_quiz_assignment(
        db,
        group,
        teacher,
        {
            "selection_mode": "fixed",
            "question_ids": [str(q0.id), str(q1.id)],
            "time_limit_minutes": 10,
            "max_attempts": 1,
            "pass_score_pct": 50,
            "show_correct_answers": "after_submit",
        },
    )

    r_start = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    att_id = uuid.UUID(r_start.json()["attempt_id"])

    # Autosave Q0 = A while attempt is still within time limit
    r_save = client.put(
        f"/api/v1/quiz-attempts/{att_id}/answers",
        json={"answers": {str(q0.id): {"key": "A"}}},
        headers=_auth(student),
    )
    assert r_save.status_code == 200
    assert r_save.json()["auto_submitted"] is False

    # Move attempt deadline into the past beyond the 30s grace period (e.g. 45s ago)
    attempt = db.attempts[att_id]
    attempt.deadline_at = datetime.now(timezone.utc) - timedelta(seconds=45)

    # Late autosave tries to sneak in Q1 = A -> MUST BE IGNORED and auto-submitted with only Q0!
    r_late = client.put(
        f"/api/v1/quiz-attempts/{att_id}/answers",
        json={"answers": {str(q0.id): {"key": "A"}, str(q1.id): {"key": "A"}}},
        headers=_auth(student),
    )
    assert r_late.status_code == 200
    late_data = r_late.json()
    assert late_data["auto_submitted"] is True
    assert late_data["late_answers_ignored"] is True
    assert late_data["attempt"]["scaled_score"] == 50.0  # Only Q0 counted, late Q1 ignored!
    assert db.submissions[attempt.submission_id].status == SubmissionStatus.GRADED
    assert db.submissions[attempt.submission_id].score == Decimal("50.00")


def test_max_attempts_and_single_open_attempt(quiz_ctx):
    client = quiz_ctx["client"]
    db = quiz_ctx["db"]
    teacher = quiz_ctx["teacher"]
    student = quiz_ctx["student"]
    group = quiz_ctx["group"]
    q0 = quiz_ctx["questions"][0]

    quiz = _create_quiz_assignment(
        db,
        group,
        teacher,
        {
            "selection_mode": "fixed",
            "question_ids": [str(q0.id)],
            "max_attempts": 2,
            "show_correct_answers": "never",
        },
    )

    # Start attempt 1; calling /start again returns the SAME open attempt (only 1 open!)
    r1 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    r1_dup = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    assert r1.status_code == 200 and r1_dup.status_code == 200
    assert r1.json()["attempt_id"] == r1_dup.json()["attempt_id"]

    # Submit attempt 1
    client.post(
        f"/api/v1/quiz-attempts/{r1.json()['attempt_id']}/submit",
        json={"answers": {str(q0.id): {"key": "B"}}},
        headers=_auth(student),
    )

    # Start & submit attempt 2
    r2 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    assert r2.status_code == 200
    assert r2.json()["attempt_number"] == 2
    client.post(
        f"/api/v1/quiz-attempts/{r2.json()['attempt_id']}/submit",
        json={"answers": {str(q0.id): {"key": "A"}}},
        headers=_auth(student),
    )

    # Attempt 3 MUST be blocked (max_attempts = 2)
    r3 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    assert r3.status_code == 403


def test_random_selection_stable_per_attempt(quiz_ctx):
    client = quiz_ctx["client"]
    db = quiz_ctx["db"]
    teacher = quiz_ctx["teacher"]
    student = quiz_ctx["student"]
    group = quiz_ctx["group"]

    quiz = _create_quiz_assignment(
        db,
        group,
        teacher,
        {
            "selection_mode": "random",
            "random_count": 3,
            "filter_subject": "Python",
            "filter_topic": "Loops",
            "filter_difficulty": "easy",
            "shuffle_questions": True,
            "shuffle_options": True,
            "max_attempts": 2,
        },
    )

    r1 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    assert r1.status_code == 200
    d1 = r1.json()
    assert len(d1["questions"]) == 3
    q_ids_1 = [q["question_id"] for q in d1["questions"]]
    opt_orders_1 = [[o["key"] for o in q["options"]] for q in d1["questions"]]

    # Re-calling /start and GET /quiz-attempts/{id} MUST return exact same question & option order
    r2 = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    r3 = client.get(f"/api/v1/quiz-attempts/{d1['attempt_id']}", headers=_auth(student))
    assert [q["question_id"] for q in r2.json()["questions"]] == q_ids_1
    assert [[o["key"] for o in q["options"]] for q in r2.json()["questions"]] == opt_orders_1
    assert [q["question_id"] for q in r3.json()["questions"]] == q_ids_1
    assert [[o["key"] for o in q["options"]] for q in r3.json()["questions"]] == opt_orders_1


def test_teacher_regrade_audited_and_stats_xlsx(quiz_ctx):
    client = quiz_ctx["client"]
    db = quiz_ctx["db"]
    teacher = quiz_ctx["teacher"]
    student = quiz_ctx["student"]
    group = quiz_ctx["group"]
    q0 = quiz_ctx["questions"][0]

    quiz = _create_quiz_assignment(
        db,
        group,
        teacher,
        {
            "selection_mode": "fixed",
            "question_ids": [str(q0.id)],
            "max_attempts": 1,
            "pass_score_pct": 60,
            "show_correct_answers": "after_submit",
        },
    )

    # Student answers B (initially marked wrong because key is A -> 0 pts)
    r_start = client.post(f"/api/v1/quizzes/{quiz.id}/start", headers=_auth(student))
    att_id = uuid.UUID(r_start.json()["attempt_id"])
    r_sub = client.post(
        f"/api/v1/quiz-attempts/{att_id}/submit",
        json={"answers": {str(q0.id): {"key": "B"}}},
        headers=_auth(student),
    )
    assert r_sub.json()["scaled_score"] == 0.0
    assert r_sub.json()["passed"] is False

    # Teacher inspects results & per-question stats
    r_res = client.get(f"/api/v1/quizzes/{quiz.id}/results", headers=_auth(teacher))
    assert r_res.status_code == 200
    stats = r_res.json()["question_stats"][0]
    assert stats["correct_rate_pct"] == 0.0
    assert stats["most_chosen_wrong_option"] == "B"
    assert stats["most_chosen_wrong_count"] == 1

    # Teacher realizes B was actually the right answer -> fixes & regrades all attempts!
    r_regrade = client.post(
        f"/api/v1/quizzes/{quiz.id}/regrade",
        json={
            "question_update": {
                "question_id": str(q0.id),
                "correct_answer_json": {"key": "B"},
            },
            "reason": "Key typo fixed A -> B",
        },
        headers=_auth(teacher),
    )
    assert r_regrade.status_code == 200
    re_data = r_regrade.json()
    assert re_data["regraded_attempts"] == 1
    assert re_data["changed_attempts"] == 1
    assert re_data["changes"][0]["old_score"] == 0.0
    assert re_data["changes"][0]["new_score"] == 100.0

    # Both QuizAttempt and linked Submission reflect the new score (100.00)
    assert db.attempts[att_id].scaled_score == Decimal("100.00")
    assert db.attempts[att_id].passed is True
    assert db.submissions[db.attempts[att_id].submission_id].score == Decimal("100.00")

    # Audit log recorded
    assert any(a.action == "quiz.regrade" for a in db.audit_logs)

    # Export results XLSX (2 sheets)
    r_xlsx = client.get(f"/api/v1/quizzes/{quiz.id}/results/export", headers=_auth(teacher))
    assert r_xlsx.status_code == 200
    wb = load_workbook(io.BytesIO(r_xlsx.content))
    assert len(wb.sheetnames) == 2

    # Template download & XLSX import roundtrip
    r_tpl = client.get("/api/v1/quiz-questions/template.xlsx", headers=_auth(teacher))
    assert r_tpl.status_code == 200
    r_imp = client.post(
        "/api/v1/quiz-questions/import-xlsx",
        files={
            "file": (
                "template.xlsx",
                r_tpl.content,
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            )
        },
        headers=_auth(teacher),
    )
    assert r_imp.status_code == 200
    assert r_imp.json()["created"] == 5
    assert r_imp.json()["errors"] == []
