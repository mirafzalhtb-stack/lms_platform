from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.api.v1.endpoints import assignments as assignments_ep
from app.api.v1.endpoints import auth as auth_ep
from app.core.config import Settings
from app.core.database import get_db
from app.core.security import DUMMY_PASSWORD_HASH, create_access_token, hash_password
from app.main import app
from app.models.assignment import Assignment, PythonTaskConfig
from app.models.attendance import AttendanceRecord
from app.models.center import Announcement, AnnouncementRead, AssignmentTemplate, StudentRequest
from app.models.enums import (
    AccessOverride,
    AssignmentType,
    AttendanceStatus,
    EnrollmentStatus,
    IeltsQuestionType,
    MaterialType,
    StorageBackend,
    SubmissionStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.lesson import Lesson, LessonMaterial, MediaAsset
from app.models.payment import PaymentSettings
from app.models.submission import IeltsAnswer, PythonSubmission, Submission
from app.models.user import LoginAttempt, User
from app.scripts.seed_super_admin import validate_seed_admin_password
from app.services.payment_service import evaluate_student_group_access


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _FixFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.groups: dict[uuid.UUID, StudyGroup] = {}
        self.lessons: dict[uuid.UUID, Lesson] = {}
        self.materials: dict[uuid.UUID, LessonMaterial] = {}
        self.group_teachers: list[GroupTeacher] = []
        self.enrollments: list[GroupEnrollment] = []
        self.assignments: dict[uuid.UUID, Assignment] = {}
        self.submissions: dict[uuid.UUID, Submission] = {}
        self.attendance: list[AttendanceRecord] = []
        self.requests: dict[uuid.UUID, StudentRequest] = {}
        self.announcements: dict[uuid.UUID, Announcement] = {}
        self.reads: list[AnnouncementRead] = []
        self.templates: dict[uuid.UUID, AssignmentTemplate] = {}
        self.login_attempts: list[LoginAttempt] = []
        self.payment_settings = PaymentSettings(id=1, default_due_day=15, auto_block_enabled=True)
        self.executed_statements: list[str] = []

    def add(self, obj):
        now = datetime.now(timezone.utc)
        if isinstance(obj, StudentRequest):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            obj.student = self.users.get(obj.student_id)
            obj.group = self.groups.get(obj.group_id) if obj.group_id else None
            obj.reviewed_by = None
            self.requests[obj.id] = obj
        elif isinstance(obj, AssignmentTemplate):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            self.templates[obj.id] = obj
        elif isinstance(obj, Assignment):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            self.assignments[obj.id] = obj
        elif isinstance(obj, Submission):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            if obj.assignment_id in self.assignments:
                obj.assignment = self.assignments[obj.assignment_id]
            obj.files = getattr(obj, "files", []) or []
            obj.ielts_answers = getattr(obj, "ielts_answers", []) or []
            obj.comments = getattr(obj, "comments", []) or []
            obj.python_submission = getattr(obj, "python_submission", None)
            self.submissions[obj.id] = obj
        elif isinstance(obj, PythonSubmission):
            sub = self.submissions.get(obj.submission_id)
            if sub:
                sub.python_submission = obj
        elif isinstance(obj, Announcement):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            self.announcements[obj.id] = obj
        elif isinstance(obj, AnnouncementRead):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.reads.append(obj)
        elif isinstance(obj, LoginAttempt):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.login_attempts.append(obj)

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is StudyGroup:
            return self.groups.get(pk)
        if model is Lesson:
            return self.lessons.get(pk)
        if model is StudentRequest:
            return self.requests.get(pk)
        if model is AssignmentTemplate:
            return self.templates.get(pk)
        if model is Assignment:
            return self.assignments.get(pk)
        if model is Announcement:
            return self.announcements.get(pk)
        if model is PaymentSettings and pk == 1:
            return self.payment_settings
        return None

    async def refresh(self, obj):
        return None

    async def execute(self, stmt):
        sql = str(stmt)
        self.executed_statements.append(sql)
        if "DELETE FROM login_attempts" in sql:
            params = stmt.compile().params
            cutoff = next((v for v in params.values() if isinstance(v, datetime)), None)
            before = len(self.login_attempts)
            if cutoff is not None:
                self.login_attempts = [a for a in self.login_attempts if a.attempted_at >= cutoff]
            return SimpleNamespace(rowcount=before - len(self.login_attempts))
        return SimpleNamespace(rowcount=0)

    async def scalar(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "count(student_requests.id)" in sql.lower():
            sid = next((u for u in uuids if u in self.users), None)
            return sum(
                1 for r in self.requests.values() if r.student_id == sid and r.status == "pending"
            )
        if "count(login_attempts.id)" in sql.lower():
            return 0
        if "count(submissions.id)" in sql.lower():
            aid = next((u for u in uuids if u in self.assignments), None)
            sid = next((u for u in uuids if u in self.users), None)
            return sum(
                1 for s in self.submissions.values() if s.assignment_id == aid and s.student_id == sid
            )
        if "SELECT submissions.attempt_number" in sql and "submissions.id" not in sql.split("FROM")[0]:
            aid = next((u for u in uuids if u in self.assignments), None)
            sid = next((u for u in uuids if u in self.users), None)
            attempts = [
                s.attempt_number
                for s in self.submissions.values()
                if s.assignment_id == aid and s.student_id == sid
            ]
            return max(attempts) if attempts else None
        if "FROM users" in sql:
            email_val = next((v for v in params.values() if isinstance(v, str) and "@" in v), None)
            if email_val:
                return next((u for u in self.users.values() if u.email == email_val), None)
            return None
        if "FROM lesson_materials" in sql:
            mid = next((u for u in uuids if u in self.materials), None)
            return self.materials.get(mid)
        if "FROM assignments" in sql:
            aid = next((u for u in uuids if u in self.assignments), None)
            return self.assignments.get(aid)
        if "FROM submissions" in sql:
            sub_id = next((u for u in uuids if u in self.submissions), None)
            if sub_id:
                return self.submissions[sub_id]
            return None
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
        if "FROM announcement_reads" in sql:
            return next(
                (r for r in self.reads if r.announcement_id in uuids and r.user_id in uuids),
                None,
            )
        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "SELECT group_teachers.group_id" in sql:
            tid = uuids[0] if uuids else None
            return _FakeScalars([gt.group_id for gt in self.group_teachers if gt.teacher_id == tid])
        if "FROM study_groups" in sql:
            return _FakeScalars(list(self.groups.values()))
        if "FROM student_payments" in sql:
            return _FakeScalars([])
        if "FROM group_enrollments" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars(
                [en for en in self.enrollments if en.group_id == gid and en.status == EnrollmentStatus.ACTIVE]
            )
        if "FROM assignments" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars([a for a in self.assignments.values() if a.group_id == gid])
        if "FROM submissions" in sql:
            return _FakeScalars(list(self.submissions.values()))
        if "FROM attendance_records" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars([r for r in self.attendance if r.group_id == gid])
        return _FakeScalars([])

    async def flush(self):
        return None

    async def commit(self):
        return None


def _make_user(
    role: UserRole,
    name: str,
    email: str,
    *,
    must_change_password: bool = False,
) -> User:
    u = User(
        id=uuid.uuid4(),
        email=email,
        password_hash=hash_password("Pass12345"),
        full_name=name,
        role=role,
        is_active=True,
        must_change_password=must_change_password,
        mfa_enabled=role in {UserRole.SUPER_ADMIN, UserRole.ADMIN},
    )
    u.feature_permissions = None
    return u


# ---------------- Item 1: Payment extension expiry, 409 non-pending, 429 max 3 pending ----------------

@pytest.mark.asyncio
async def test_payment_extension_temporary_unlock_expiry_and_limits():
    db = _FixFakeSession()
    admin = _make_user(UserRole.ADMIN, "Admin User", "admin@lms.com")
    student = _make_user(UserRole.STUDENT, "Talaba One", "student@lms.com")
    for u in (admin, student):
        db.users[u.id] = u

    g = StudyGroup(id=uuid.uuid4(), name="ENG-1", code="ENG-1")
    db.groups[g.id] = g
    en = GroupEnrollment(
        group_id=g.id,
        student_id=student.id,
        status=EnrollmentStatus.ACTIVE,
        access_override=AccessOverride.AUTO,
        enrolled_at=datetime(2026, 11, 1, tzinfo=timezone.utc),
    )
    en.student = student
    db.enrollments.append(en)

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s_h = {"Authorization": f"Bearer {create_access_token(student.id, 'student')}"}
        a_h = {"Authorization": f"Bearer {create_access_token(admin.id, 'admin')}"}

        # Create 3 pending requests -> allowed; 4th -> 429
        req_ids = []
        for idx in range(3):
            r = client.post(
                "/api/v1/requests",
                headers=s_h,
                json={
                    "request_type": "payment_extension",
                    "group_id": str(g.id),
                    "title": f"Uzaytirish {idx + 1}",
                    "details": "To'lovni bir necha kunga kechiktirib turing iltimos.",
                },
            )
            assert r.status_code == 201
            req_ids.append(r.json()["id"])

        fourth = client.post(
            "/api/v1/requests",
            headers=s_h,
            json={
                "request_type": "other",
                "title": "To'rtinchi ariza",
                "details": "Limitdan ortiqcha ariza testi.",
            },
        )
        assert fourth.status_code == 429

        # Approve first request (empty extra_days -> defaults to 7 days temporary unlock)
        before_approve = datetime.now(timezone.utc)
        approved = client.post(
            f"/api/v1/requests/{req_ids[0]}/review",
            headers=a_h,
            json={"action": "approve"},
        )
        assert approved.status_code == 200
        assert approved.json()["auto_unlocked"] is True
        assert en.access_override == AccessOverride.FORCE_UNLOCK
        assert en.access_override_until is not None
        delta_days = (en.access_override_until - before_approve).total_seconds() / 86400
        assert 6.9 <= delta_days <= 7.1

        # Re-reviewing an already approved request -> 409 Conflict
        re_review = client.post(
            f"/api/v1/requests/{req_ids[0]}/review",
            headers=a_h,
            json={"action": "reject"},
        )
        assert re_review.status_code == 409

        # Before expiry -> access is UNLOCKED even after the 15th of the month
        mid_time = en.access_override_until - timedelta(hours=1)
        state_active = await evaluate_student_group_access(
            db, student.id, g.id, today=date(2026, 12, 20), now=mid_time
        )
        assert state_active.is_blocked is False

        # After expiry -> FORCE_UNLOCK treated as no override, normal payment lock blocks after 15th
        expired_time = en.access_override_until + timedelta(seconds=1)
        state_expired = await evaluate_student_group_access(
            db, student.id, g.id, today=date(2026, 12, 20), now=expired_time
        )
        assert state_expired.is_blocked is True
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 2: Auto grading rules ----------------

def test_auto_grade_blocks_empty_and_scores_python_public_tests_only():
    group_id = uuid.uuid4()
    student_id = uuid.uuid4()

    # 1. FILE + auto: 0 files -> no score; 1 file -> graded
    file_task = Assignment(
        id=uuid.uuid4(),
        group_id=group_id,
        title="HW File",
        assignment_type=AssignmentType.FILE_UPLOAD,
        max_score=Decimal("50.00"),
        is_published=True,
        settings_json={"grading_mode": "auto", "auto_grade_score": 40},
    )
    sub_empty_file = Submission(
        id=uuid.uuid4(),
        assignment_id=file_task.id,
        student_id=student_id,
        attempt_number=1,
        status=SubmissionStatus.SUBMITTED,
    )
    sub_empty_file.files = []
    assert assignments_ep._apply_auto_grade_if_enabled(file_task, sub_empty_file, file_count=0) is None
    assert sub_empty_file.score is None
    assert sub_empty_file.status == SubmissionStatus.SUBMITTED

    sub_with_file = Submission(
        id=uuid.uuid4(),
        assignment_id=file_task.id,
        student_id=student_id,
        attempt_number=2,
        status=SubmissionStatus.SUBMITTED,
    )
    assert assignments_ep._apply_auto_grade_if_enabled(file_task, sub_with_file, file_count=1) == "auto"
    assert sub_with_file.score == Decimal("40")
    assert sub_with_file.status == SubmissionStatus.GRADED

    # 2. IELTS + auto: empty text -> no score
    ielts_task = Assignment(
        id=uuid.uuid4(),
        group_id=group_id,
        title="Writing",
        assignment_type=AssignmentType.IELTS,
        max_score=Decimal("9.00"),
        is_published=True,
        settings_json={"grading_mode": "auto"},
    )
    sub_empty_ielts = Submission(
        id=uuid.uuid4(),
        assignment_id=ielts_task.id,
        student_id=student_id,
        attempt_number=1,
        status=SubmissionStatus.SUBMITTED,
    )
    sub_empty_ielts.ielts_answers = [
        IeltsAnswer(submission_id=sub_empty_ielts.id, question_id=uuid.uuid4(), answer_json={"text": "   "})
    ]
    assert assignments_ep._apply_auto_grade_if_enabled(ielts_task, sub_empty_ielts) is None
    assert sub_empty_ielts.score is None

    # 3. PYTHON + auto: empty code -> no score
    py_task = Assignment(
        id=uuid.uuid4(),
        group_id=group_id,
        title="Sum Task",
        assignment_type=AssignmentType.PYTHON,
        max_score=Decimal("100.00"),
        is_published=True,
        settings_json={"grading_mode": "auto"},
    )
    py_task.python_config = PythonTaskConfig(
        assignment_id=py_task.id,
        starter_code="",
        test_cases=[
            {"id": "pub1", "name": "Public 1", "is_hidden": False},
            {"id": "pub2", "name": "Public 2", "is_hidden": False},
            {"id": "hid1", "name": "Hidden 1", "is_hidden": True},
        ],
    )
    sub_empty_code = Submission(
        id=uuid.uuid4(),
        assignment_id=py_task.id,
        student_id=student_id,
        attempt_number=1,
        status=SubmissionStatus.SUBMITTED,
    )
    assert (
        assignments_ep._apply_auto_grade_if_enabled(
            py_task,
            sub_empty_code,
            source_code="   \n\t ",
            test_results=[{"id": "pub1", "passed": True}],
        )
        is None
    )
    assert sub_empty_code.score is None

    # 4. PYTHON + auto: 1/2 public passed + client tries to spoof hidden test -> 50.00, SUBMITTED, auto_client_reported
    sub_py = Submission(
        id=uuid.uuid4(),
        assignment_id=py_task.id,
        student_id=student_id,
        attempt_number=2,
        status=SubmissionStatus.SUBMITTED,
    )
    marker = assignments_ep._apply_auto_grade_if_enabled(
        py_task,
        sub_py,
        source_code="print(1 + 2)",
        test_results=[
            {"id": "pub1", "name": "Public 1", "passed": True},
            {"id": "pub1", "name": "Public 1", "passed": True},  # duplicate spoof attempt
            {"id": "pub2", "name": "Public 2", "passed": False},
            {"id": "hid1", "name": "Hidden 1", "passed": True},  # hidden spoof attempt
        ],
    )
    assert marker == "auto_client_reported"
    assert sub_py.score == Decimal("50.00")
    assert sub_py.status == SubmissionStatus.SUBMITTED
    assert sub_py.graded_at is None
    assert "auto_client_reported" in (sub_py.teacher_feedback or "")


# ---------------- Item 3: Leaderboard student privacy vs teacher full view ----------------

def test_leaderboard_hides_peer_details_for_student_but_keeps_full_view_for_teacher():
    db = _FixFakeSession()
    teacher = _make_user(UserRole.TEACHER, "Ustoz", "t@lms.com")
    s1 = _make_user(UserRole.STUDENT, "Aliyev Jasur", "s1@lms.com")
    s2 = _make_user(UserRole.STUDENT, "Karimova Dilnoza", "s2@lms.com")
    for u in (teacher, s1, s2):
        db.users[u.id] = u

    g = StudyGroup(id=uuid.uuid4(), name="PY-1", code="PY-1")
    db.groups[g.id] = g
    db.group_teachers.append(GroupTeacher(group_id=g.id, teacher_id=teacher.id, is_primary=True))
    for s in (s1, s2):
        en = GroupEnrollment(group_id=g.id, student_id=s.id, status=EnrollmentStatus.ACTIVE)
        en.student = s
        db.enrollments.append(en)

    db.attendance.append(
        AttendanceRecord(
            id=uuid.uuid4(),
            group_id=g.id,
            student_id=s2.id,
            session_date=date(2026, 12, 16),
            status=AttendanceStatus.PRESENT,
            activity_score=5,
        )
    )

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s1_h = {"Authorization": f"Bearer {create_access_token(s1.id, 'student')}"}
        t_h = {"Authorization": f"Bearer {create_access_token(teacher.id, 'teacher')}"}

        # Student view: peer (s2) has ONLY rank, full_name, total_points, is_me; own row has full stats
        s_resp = client.get(f"/api/v1/groups/{g.id}/leaderboard", headers=s1_h)
        assert s_resp.status_code == 200
        rows = s_resp.json()["leaderboard"]
        peer_row = next(r for r in rows if not r["is_me"])
        my_row = next(r for r in rows if r["is_me"])
        assert set(peer_row.keys()) == {"rank", "full_name", "total_points", "is_me"}
        assert "attendance_rate_pct" not in peer_row
        assert "activity_points" not in peer_row
        assert "assignments_completed" not in peer_row
        assert "attendance_rate_pct" in my_row
        assert "activity_points" in my_row
        assert "assignments_completed" in my_row

        # Teacher view: full details for every student
        t_resp = client.get(f"/api/v1/groups/{g.id}/leaderboard", headers=t_h)
        assert t_resp.status_code == 200
        for row in t_resp.json()["leaderboard"]:
            assert "attendance_rate_pct" in row
            assert "activity_points" in row
            assert "assignments_completed" in row
            assert "student_id" in row
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 4: /materials/{id}/content & access-url block must_change_password ----------------

def test_materials_content_and_media_token_block_must_change_password():
    db = _FixFakeSession()
    student = _make_user(
        UserRole.STUDENT,
        "Forced Change",
        "force@lms.com",
        must_change_password=True,
    )
    db.users[student.id] = student

    g = StudyGroup(id=uuid.uuid4(), name="G1", code="G1")
    db.groups[g.id] = g
    lesson = Lesson(id=uuid.uuid4(), group_id=g.id, title="L1", order_index=0)
    db.lessons[lesson.id] = lesson
    asset = MediaAsset(
        id=uuid.uuid4(),
        storage_backend=StorageBackend.LOCAL,
        storage_key="fake/doc.pdf",
        original_filename="doc.pdf",
        mime_type="application/pdf",
        file_extension=".pdf",
        size_bytes=123,
    )
    mat = LessonMaterial(
        id=uuid.uuid4(),
        lesson_id=lesson.id,
        title="Doc",
        material_type=MaterialType.PDF,
        media_asset_id=asset.id,
        order_index=0,
        is_downloadable=True,
    )
    mat.lesson = lesson
    mat.media_asset = asset
    db.materials[mat.id] = mat

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        headers = {"Authorization": f"Bearer {create_access_token(student.id, 'student')}"}

        # 1. Bearer token to /materials/{id}/content -> 403 PASSWORD_CHANGE_REQUIRED
        r_content = client.get(f"/api/v1/materials/{mat.id}/content", headers=headers)
        assert r_content.status_code == 403
        assert r_content.json()["detail"]["code"] == "PASSWORD_CHANGE_REQUIRED"

        # 2. Media token issuance /materials/{id}/access-url -> 403 PASSWORD_CHANGE_REQUIRED
        r_token = client.post(f"/api/v1/materials/{mat.id}/access-url", headers=headers)
        assert r_token.status_code == 403
        assert r_token.json()["detail"]["code"] == "PASSWORD_CHANGE_REQUIRED"
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 5: Assignment template Pydantic validation, IELTS sanitization, lesson ownership ----------------

def test_assignment_templates_validation_sanitization_and_lesson_ownership():
    db = _FixFakeSession()
    admin = _make_user(UserRole.SUPER_ADMIN, "Super", "sa@lms.com")
    db.users[admin.id] = admin

    g1 = StudyGroup(id=uuid.uuid4(), name="G1", code="G1")
    g2 = StudyGroup(id=uuid.uuid4(), name="G2", code="G2")
    db.groups[g1.id] = g1
    db.groups[g2.id] = g2

    lesson_g1 = Lesson(id=uuid.uuid4(), group_id=g1.id, title="G1 Lesson", order_index=0)
    lesson_g2 = Lesson(id=uuid.uuid4(), group_id=g2.id, title="G2 Lesson", order_index=0)
    db.lessons[lesson_g1.id] = lesson_g1
    db.lessons[lesson_g2.id] = lesson_g2

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        headers = {"Authorization": f"Bearer {create_access_token(admin.id, 'super_admin')}"}

        # 1. Invalid python_config_json -> 422
        bad_py = client.post(
            "/api/v1/assignment-templates",
            headers=headers,
            json={
                "title": "Bad Py",
                "assignment_type": "python",
                "python_config_json": {"time_limit_ms": "not_an_int"},
            },
        )
        assert bad_py.status_code == 422

        # 2. Invalid ielts_sections_json -> 422
        bad_ielts = client.post(
            "/api/v1/assignment-templates",
            headers=headers,
            json={
                "title": "Bad IELTS",
                "assignment_type": "ielts",
                "ielts_sections_json": [
                    {
                        "title": "Sec 1",
                        "questions": [{"question_type": "invalid_type", "prompt": "Q"}],
                    }
                ],
            },
        )
        assert bad_ielts.status_code == 422

        # 3. Valid IELTS template with XSS tags -> sanitized
        good_ielts = client.post(
            "/api/v1/assignment-templates",
            headers=headers,
            json={
                "title": "Reading 1",
                "assignment_type": "ielts",
                "ielts_sections_json": [
                    {
                        "title": "<b>Passage</b><script>alert(1)</script>",
                        "instructions": "Read <script>evil()</script>carefully",
                        "passage_text": "<iframe src='x'></iframe>Text body",
                        "questions": [
                            {
                                "question_type": IeltsQuestionType.MULTIPLE_CHOICE.value,
                                "prompt": "Choose <script>x()</script>answer",
                                "options_json": {"choices": ["<b>A</b>", "<script>y</script>B"]},
                                "correct_answer_json": {"value": "A"},
                                "points": "2.00",
                            }
                        ],
                    }
                ],
            },
        )
        assert good_ielts.status_code == 201
        tpl_id = uuid.UUID(good_ielts.json()["id"])
        stored_sec = db.templates[tpl_id].ielts_sections_json[0]
        assert "<script>" not in stored_sec["title"]
        assert "alert" not in stored_sec["title"]
        assert "<iframe" not in (stored_sec["passage_text"] or "")
        assert "<script>" not in stored_sec["questions"][0]["prompt"]
        assert stored_sec["questions"][0]["options_json"]["choices"] == ["A", "B"]

        # 4. Assigning template with lesson_id from ANOTHER group (g2) to g1 -> 400
        wrong_lesson = client.post(
            f"/api/v1/assignment-templates/{tpl_id}/assign",
            headers=headers,
            json={"group_id": str(g1.id), "lesson_id": str(lesson_g2.id)},
        )
        assert wrong_lesson.status_code == 400

        # 5. Assigning template with lesson_id belonging to g1 -> 201
        right_lesson = client.post(
            f"/api/v1/assignment-templates/{tpl_id}/assign",
            headers=headers,
            json={"group_id": str(g1.id), "lesson_id": str(lesson_g1.id)},
        )
        assert right_lesson.status_code == 201
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 6: Announcements target_group_id 404 & mark-read visibility ----------------

def test_announcements_missing_group_404_and_mark_read_visibility():
    db = _FixFakeSession()
    admin = _make_user(UserRole.ADMIN, "Admin", "a@lms.com")
    s1 = _make_user(UserRole.STUDENT, "S1", "s1@lms.com")
    for u in (admin, s1):
        db.users[u.id] = u

    g_other = StudyGroup(id=uuid.uuid4(), name="Other", code="OTH")
    db.groups[g_other.id] = g_other

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        a_h = {"Authorization": f"Bearer {create_access_token(admin.id, 'admin')}"}
        s_h = {"Authorization": f"Bearer {create_access_token(s1.id, 'student')}"}

        # Non-existent target_group_id -> 404 (not 500)
        missing = client.post(
            "/api/v1/announcements",
            headers=a_h,
            json={
                "title": "Group notice",
                "body": "Body text here",
                "priority": "normal",
                "target_scope": "group",
                "target_group_id": str(uuid.uuid4()),
            },
        )
        assert missing.status_code == 404

        # Announcement for g_other (where s1 is NOT enrolled) -> s1 cannot mark-read (404)
        created = client.post(
            "/api/v1/announcements",
            headers=a_h,
            json={
                "title": "Private group notice",
                "body": "Only for g_other",
                "priority": "normal",
                "target_scope": "group",
                "target_group_id": str(g_other.id),
            },
        )
        assert created.status_code == 201
        ann_id = created.json()["id"]
        assert client.post(f"/api/v1/announcements/{ann_id}/read", headers=s_h).status_code == 404
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 7: Constant-time login dummy verify & login_attempts 7-day cleanup ----------------

@pytest.mark.asyncio
async def test_login_runs_dummy_verify_when_user_not_found_and_cleanup_deletes_old_attempts(monkeypatch):
    db = _FixFakeSession()
    verify_calls: list[tuple[str, str]] = []
    real_verify = auth_ep.verify_password

    def _spy_verify(plain: str, hashed: str) -> bool:
        verify_calls.append((plain, hashed))
        return real_verify(plain, hashed)

    monkeypatch.setattr(auth_ep, "verify_password", _spy_verify)

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        resp = client.post(
            "/api/v1/auth/login",
            json={"email": "nobody@lms.com", "password": "SomePassword123"},
        )
        assert resp.status_code == 401
        assert len(verify_calls) == 1
        assert verify_calls[0][1] == DUMMY_PASSWORD_HASH
    finally:
        app.dependency_overrides.clear()

    # Verify cleanup deletes attempts older than 7 days and keeps recent ones
    now = datetime.now(timezone.utc)
    db.login_attempts = [
        LoginAttempt(
            id=uuid.uuid4(),
            login_identifier="old@lms.com",
            ip_address="1.2.3.4",
            succeeded=False,
            attempted_at=now - timedelta(days=8),
        ),
        LoginAttempt(
            id=uuid.uuid4(),
            login_identifier="recent@lms.com",
            ip_address="1.2.3.4",
            succeeded=False,
            attempted_at=now - timedelta(days=2),
        ),
    ]
    deleted = await auth_ep.cleanup_old_login_attempts(db)
    assert deleted == 1
    assert len(db.login_attempts) == 1
    assert db.login_attempts[0].login_identifier == "recent@lms.com"


# ---------------- Item 8: Production seed admin password validation ----------------

def test_seed_admin_password_validation_in_production():
    with pytest.raises(RuntimeError):
        validate_seed_admin_password(
            Settings(ENVIRONMENT="production", SEED_ADMIN_PASSWORD="Admin12345!")
        )
    with pytest.raises(RuntimeError):
        validate_seed_admin_password(
            Settings(ENVIRONMENT="production", SEED_ADMIN_PASSWORD="Short123!")
        )
    # Valid 12+ char non-default password passes
    validate_seed_admin_password(
        Settings(ENVIRONMENT="production", SEED_ADMIN_PASSWORD="VeryStrongSeedPassword#2026")
    )


def test_provisional_python_submission_does_not_affect_leaderboard_until_graded():
    db = _FixFakeSession()
    db.payment_settings.auto_block_enabled = False
    teacher = _make_user(UserRole.TEACHER, "Ustoz Python", "tpy@lms.com")
    s1 = _make_user(UserRole.STUDENT, "Faker Student", "faker@lms.com")
    s2 = _make_user(UserRole.STUDENT, "Honest Student", "honest@lms.com")
    for u in (teacher, s1, s2):
        db.users[u.id] = u

    g = StudyGroup(id=uuid.uuid4(), name="PY-PRO", code="PY-PRO", is_archived=False)
    db.groups[g.id] = g
    db.group_teachers.append(GroupTeacher(group_id=g.id, teacher_id=teacher.id, is_primary=True))
    for s in (s1, s2):
        en = GroupEnrollment(
            group_id=g.id,
            student_id=s.id,
            status=EnrollmentStatus.ACTIVE,
            access_override=AccessOverride.FORCE_UNLOCK,
        )
        en.student = s
        db.enrollments.append(en)

    py_task = Assignment(
        id=uuid.uuid4(),
        group_id=g.id,
        title="Python Auto Task",
        assignment_type=AssignmentType.PYTHON,
        max_score=Decimal("100.00"),
        is_published=True,
        settings_json={"grading_mode": "auto"},
    )
    py_task.python_config = PythonTaskConfig(
        assignment_id=py_task.id,
        starter_code="",
        test_cases=[
            {"id": "pub1", "name": "Public 1", "is_hidden": False},
            {"id": "pub2", "name": "Public 2", "is_hidden": False},
        ],
    )
    hw_task = Assignment(
        id=uuid.uuid4(),
        group_id=g.id,
        title="Graded HW",
        assignment_type=AssignmentType.FILE_UPLOAD,
        max_score=Decimal("50.00"),
        is_published=True,
        settings_json={},
    )
    db.assignments[py_task.id] = py_task
    db.assignments[hw_task.id] = hw_task

    # Honest student s2 has 1 confirmed GRADED submission worth 40 points
    s2_sub = Submission(
        id=uuid.uuid4(),
        assignment_id=hw_task.id,
        student_id=s2.id,
        attempt_number=1,
        status=SubmissionStatus.GRADED,
        score=Decimal("40.00"),
    )
    db.add(s2_sub)

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s1_h = {"Authorization": f"Bearer {create_access_token(s1.id, 'student')}"}
        t_h = {"Authorization": f"Bearer {create_access_token(teacher.id, 'teacher')}"}

        # 1. Student s1 submits Python assignment with faked passing test results -> provisional 100, SUBMITTED
        sub_resp = client.post(
            f"/api/v1/assignments/{py_task.id}/submit/python",
            headers=s1_h,
            json={
                "source_code": "print('fake')",
                "test_results_json": [
                    {"id": "pub1", "name": "Public 1", "passed": True},
                    {"id": "pub2", "name": "Public 2", "passed": True},
                ],
            },
        )
        assert sub_resp.status_code == 201
        sub_body = sub_resp.json()
        assert sub_body["status"] == SubmissionStatus.SUBMITTED.value
        assert sub_body["grading_source"] == "auto_client_reported"
        assert Decimal(str(sub_body["score"])) == Decimal("100.00")
        sub_id = sub_body["submission_id"]

        # 2. Leaderboard MUST NOT count provisional score: s1 stays at 0 points & rank #2 behind s2 (40 pts)
        lb_before = client.get(f"/api/v1/groups/{g.id}/leaderboard", headers=s1_h)
        assert lb_before.status_code == 200
        lb_data = lb_before.json()
        assert lb_data["my_points"] == 0.0
        assert lb_data["my_rank"] == 2

        # 3. Performance overview avg_points, top_students, and at-risk flags ignore provisional score
        perf_before = client.get("/api/v1/analytics/performance", headers=t_h).json()
        assert perf_before["groups"][0]["avg_points"] == 20.0
        assert [t["student_id"] for t in perf_before["top_students"]] == [str(s2.id)]
        assert any(r["student_id"] == str(s1.id) for r in perf_before["at_risk_students"])

        # 4. Teacher gradebook shows score as None and exposes pending_confirmations with "pending confirmation"
        gb_before = client.get(f"/api/v1/groups/{g.id}/gradebook", headers=t_h).json()
        s1_gb = next(st for st in gb_before["students"] if st["student_id"] == str(s1.id))
        assert s1_gb["total_points"] == 0.0
        assert s1_gb["assignment_scores"][str(py_task.id)] is None
        assert s1_gb["pending_confirmations"][str(py_task.id)]["label"] == "pending confirmation"
        assert s1_gb["pending_confirmations"][str(py_task.id)]["provisional_score"] == 100.0

        # 5. Once teacher grades/confirms the submission (score=85), leaderboard & gradebook update
        grade_resp = client.patch(
            f"/api/v1/submissions/{sub_id}/grade",
            headers=t_h,
            json={"score": 85, "teacher_feedback": "Tasdiqlandi"},
        )
        assert grade_resp.status_code == 200

        lb_after = client.get(f"/api/v1/groups/{g.id}/leaderboard", headers=s1_h).json()
        assert lb_after["my_points"] == 85.0
        assert lb_after["my_rank"] == 1

        gb_after = client.get(f"/api/v1/groups/{g.id}/gradebook", headers=t_h).json()
        s1_gb_after = next(st for st in gb_after["students"] if st["student_id"] == str(s1.id))
        assert s1_gb_after["assignment_scores"][str(py_task.id)] == 85.0
        assert str(py_task.id) not in s1_gb_after["pending_confirmations"]

        perf_after = client.get("/api/v1/analytics/performance", headers=t_h).json()
        assert perf_after["groups"][0]["avg_points"] == 62.5
        assert perf_after["top_students"][0]["student_id"] == str(s1.id)
    finally:
        app.dependency_overrides.clear()
