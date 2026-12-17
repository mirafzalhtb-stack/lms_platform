from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.assignment import Assignment, IeltsQuestion, IeltsSection, PythonTaskConfig
from app.models.attendance import AttendanceRecord
from app.models.course import Course, CourseModule
from app.models.enums import (
    AccessOverride,
    AssignmentType,
    AttendanceStatus,
    EnrollmentStatus,
    IeltsQuestionType,
    MaterialType,
    SubmissionStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.lesson import Lesson, LessonMaterial
from app.models.payment import PaymentSettings
from app.models.submission import IeltsAnswer, PythonSubmission, Submission
from app.models.user import User


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _IntegrityFakeSession:
    """In-memory AsyncSession stand-in covering courses, assignments, grading, and attendance."""

    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.courses: dict[uuid.UUID, Course] = {}
        self.groups: dict[uuid.UUID, StudyGroup] = {}
        self.group_teachers: list[GroupTeacher] = []
        self.enrollments: list[GroupEnrollment] = []
        self.assignments: dict[uuid.UUID, Assignment] = {}
        self.submissions: dict[uuid.UUID, Submission] = {}
        self.attendance: list[AttendanceRecord] = []

    def add(self, obj):
        if isinstance(obj, Submission):
            if not obj.id:
                obj.id = uuid.uuid4()
            if obj.assignment_id in self.assignments:
                obj.assignment = self.assignments[obj.assignment_id]
            obj.ielts_answers = []
            obj.files = []
            obj.comments = []
            obj.python_submission = None
            self.submissions[obj.id] = obj
        elif isinstance(obj, PythonSubmission):
            sub = self.submissions.get(obj.submission_id)
            if sub:
                sub.python_submission = obj
        elif isinstance(obj, IeltsAnswer):
            sub = self.submissions.get(obj.submission_id)
            if sub:
                sub.ielts_answers.append(obj)
        elif isinstance(obj, AttendanceRecord):
            self.attendance.append(obj)

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is Course:
            return self.courses.get(pk)
        if model is Assignment:
            return self.assignments.get(pk)
        if model is StudyGroup:
            return self.groups.get(pk)
        if model is PaymentSettings and pk == 1:
            return PaymentSettings(id=1, default_due_day=15, auto_block_enabled=False)
        return None

    async def refresh(self, obj):
        return None

    async def scalar(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "FROM group_teachers" in sql:
            for gt in self.group_teachers:
                if gt.group_id in uuids and gt.teacher_id in uuids:
                    return gt
            return None

        if "FROM group_enrollments" in sql:
            for en in self.enrollments:
                if en.group_id in uuids and en.student_id in uuids and en.status == EnrollmentStatus.ACTIVE:
                    return en
            return None

        if "FROM courses" in sql:
            for u in uuids:
                if u in self.courses:
                    return self.courses[u]
            return None

        if "FROM assignments" in sql:
            for u in uuids:
                if u in self.assignments:
                    return self.assignments[u]
            return None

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

        if "FROM submissions" in sql:
            for u in uuids:
                if u in self.submissions:
                    return self.submissions[u]
            aid = next((u for u in uuids if u in self.assignments), None)
            sid = next((u for u in uuids if u in self.users), None)
            matches = [
                s for s in self.submissions.values() if s.assignment_id == aid and s.student_id == sid
            ]
            matches.sort(key=lambda s: s.attempt_number, reverse=True)
            return matches[0] if matches else None

        if "FROM payment_settings" in sql:
            return SimpleNamespace(auto_block_enabled=False, default_due_day=15)

        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "SELECT group_teachers.group_id" in sql:
            tid = uuids[0] if uuids else None
            return _FakeScalars([gt.group_id for gt in self.group_teachers if gt.teacher_id == tid])

        if "SELECT group_enrollments.group_id" in sql:
            sid = uuids[0] if uuids else None
            return _FakeScalars(
                [
                    en.group_id
                    for en in self.enrollments
                    if en.student_id == sid and en.status == EnrollmentStatus.ACTIVE
                ]
            )

        if "SELECT group_enrollments.student_id" in sql:
            gid = uuids[0] if uuids else None
            return _FakeScalars(
                [
                    en.student_id
                    for en in self.enrollments
                    if en.group_id == gid and en.status == EnrollmentStatus.ACTIVE
                ]
            )

        if "SELECT study_groups.course_module_id" in sql:
            gids = set()
            for v in params.values():
                if isinstance(v, (list, tuple, set)):
                    gids.update(v)
                elif isinstance(v, uuid.UUID):
                    gids.add(v)
            return _FakeScalars(
                [
                    g.course_module_id
                    for g in self.groups.values()
                    if g.id in gids and g.course_module_id is not None
                ]
            )

        if "FROM courses" in sql:
            return _FakeScalars(list(self.courses.values()))

        if "FROM users" in sql:
            return _FakeScalars(list(self.users.values()))

        if "FROM attendance_records" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            sdate = next((v for v in params.values() if isinstance(v, date)), None)
            return _FakeScalars(
                [r for r in self.attendance if r.group_id == gid and (sdate is None or r.session_date == sdate)]
            )

        return _FakeScalars([])

    async def flush(self):
        return None

    async def commit(self):
        return None


def _user(role: UserRole, name: str, email: str) -> User:
    u = User(
        id=uuid.uuid4(),
        email=email,
        password_hash=hash_password("Pass12345"),
        full_name=name,
        role=role,
        is_active=True,
        must_change_password=False,
    )
    u.feature_permissions = None
    return u


def _build_fixture_db() -> tuple[_IntegrityFakeSession, dict]:
    db = _IntegrityFakeSession()
    teacher1 = _user(UserRole.TEACHER, "Teacher One", "t1@lms.com")
    student1 = _user(UserRole.STUDENT, "Student One", "s1@lms.com")
    outsider = _user(UserRole.STUDENT, "Outsider Student", "out@lms.com")
    for u in (teacher1, student1, outsider):
        db.users[u.id] = u

    # Course 1 with Module 1 (linked to Group 1) and Module 2 (unlinked to Student 1)
    c1 = Course(id=uuid.uuid4(), title="English", code="ENG", is_active=True, created_at=datetime.now(timezone.utc))
    m1 = CourseModule(id=uuid.uuid4(), course_id=c1.id, title="A1", level_code="L1", order_index=0)
    m2 = CourseModule(id=uuid.uuid4(), course_id=c1.id, title="B2", level_code="L2", order_index=1)

    lesson1 = Lesson(id=uuid.uuid4(), course_module_id=m1.id, title="Unit 1", order_index=0)
    mat1 = LessonMaterial(
        id=uuid.uuid4(),
        lesson_id=lesson1.id,
        title="Secret Video",
        material_type=MaterialType.YOUTUBE_VIDEO,
        youtube_video_id="dQw4w9WgXcQ",
        order_index=0,
        is_downloadable=False,
        override_group_id=None,
    )
    lesson1.materials = [mat1]
    m1.lessons = [lesson1]
    m2.lessons = []

    g1 = StudyGroup(id=uuid.uuid4(), name="ENG-A1", code="ENG-A1", course_module_id=m1.id)
    gt1 = GroupTeacher(group_id=g1.id, teacher_id=teacher1.id, is_primary=True)
    gt1.teacher = teacher1
    en1 = GroupEnrollment(
        group_id=g1.id,
        student_id=student1.id,
        status=EnrollmentStatus.ACTIVE,
        access_override=AccessOverride.FORCE_UNLOCK,
    )
    en1.student = student1
    g1.teachers = [gt1]
    g1.enrollments = [en1]
    m1.groups = [g1]
    m2.groups = []
    c1.modules = [m1, m2]

    # Course 2 (not linked to Student 1 or Teacher 1)
    c2 = Course(id=uuid.uuid4(), title="Python Secret", code="PY", is_active=True, created_at=datetime.now(timezone.utc))
    m_other = CourseModule(id=uuid.uuid4(), course_id=c2.id, title="Pro", level_code="L1", order_index=0)
    m_other.lessons = []
    m_other.groups = []
    c2.modules = [m_other]

    db.courses[c1.id] = c1
    db.courses[c2.id] = c2
    db.groups[g1.id] = g1
    db.group_teachers.append(gt1)
    db.enrollments.append(en1)

    return db, {
        "teacher1": teacher1,
        "student1": student1,
        "outsider": outsider,
        "c1": c1,
        "c2": c2,
        "m1": m1,
        "m2": m2,
        "g1": g1,
    }


# ---------------- Item 1: GET /courses & GET /courses/{id} ----------------

def test_courses_scoped_and_sanitized_for_student_and_teacher():
    db, ctx = _build_fixture_db()

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s_headers = {"Authorization": f"Bearer {create_access_token(ctx['student1'].id, 'student')}"}
        t_headers = {"Authorization": f"Bearer {create_access_token(ctx['teacher1'].id, 'teacher')}"}

        # Student GET /courses sees only Course 1 & Module 1, with sensitive fields stripped
        s_list = client.get("/api/v1/courses", headers=s_headers)
        assert s_list.status_code == 200
        courses = s_list.json()
        assert len(courses) == 1
        assert courses[0]["id"] == str(ctx["c1"].id)
        assert len(courses[0]["modules"]) == 1
        assert courses[0]["modules"][0]["id"] == str(ctx["m1"].id)
        assert "teachers" not in courses[0]
        assert "total_students" not in courses[0]
        assert "total_groups" not in courses[0]
        assert "group_count" not in courses[0]["modules"][0]

        # Student GET /courses/{c1} has no youtube_video_id, materials, groups, teachers, or student counts
        s_detail = client.get(f"/api/v1/courses/{ctx['c1'].id}", headers=s_headers)
        assert s_detail.status_code == 200
        body = s_detail.json()
        assert "groups" not in body
        assert "teachers" not in body
        assert "total_students" not in body
        lesson_obj = body["modules"][0]["lessons"][0]
        assert "materials" not in lesson_obj
        assert "youtube_video_id" not in str(body)

        # Student GET /courses/{c2} -> 403
        assert client.get(f"/api/v1/courses/{ctx['c2'].id}", headers=s_headers).status_code == 403

        # Teacher GET /courses sees only Course 1 & Module 1, NOT Course 2
        t_list = client.get("/api/v1/courses", headers=t_headers)
        assert t_list.status_code == 200
        assert [c["id"] for c in t_list.json()] == [str(ctx["c1"].id)]
        assert len(t_list.json()[0]["modules"]) == 1
        assert client.get(f"/api/v1/courses/{ctx['c2'].id}", headers=t_headers).status_code == 403
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 2: Unpublished & past-due assignments ----------------

def test_student_blocked_from_unpublished_and_past_due_assignments():
    db, ctx = _build_fixture_db()
    g1 = ctx["g1"]

    unpublished = Assignment(
        id=uuid.uuid4(),
        group_id=g1.id,
        title="Draft Task",
        assignment_type=AssignmentType.PYTHON,
        max_score=Decimal("100"),
        is_published=False,
        settings_json={},
    )
    unpublished.python_config = PythonTaskConfig(
        assignment_id=unpublished.id,
        starter_code="",
        test_cases=[{"id": "h1", "name": "Hidden", "is_hidden": True}],
    )
    unpublished.ielts_sections = []

    past_due = Assignment(
        id=uuid.uuid4(),
        group_id=g1.id,
        title="Closed Task",
        assignment_type=AssignmentType.PYTHON,
        max_score=Decimal("100"),
        is_published=True,
        due_at=datetime.now(timezone.utc) - timedelta(hours=2),
        settings_json={"allow_late_submission": False},
    )
    past_due.python_config = PythonTaskConfig(
        assignment_id=past_due.id,
        starter_code="",
        test_cases=[
            {"id": "v1", "name": "Public", "is_hidden": False},
            {"id": "h1", "name": "Secret", "is_hidden": True},
        ],
    )
    past_due.ielts_sections = []

    late_ok = Assignment(
        id=uuid.uuid4(),
        group_id=g1.id,
        title="Late Allowed Task",
        assignment_type=AssignmentType.PYTHON,
        max_score=Decimal("100"),
        is_published=True,
        due_at=datetime.now(timezone.utc) - timedelta(hours=2),
        settings_json={"allow_late_submission": True},
    )
    late_ok.python_config = None
    late_ok.ielts_sections = []

    for a in (unpublished, past_due, late_ok):
        db.assignments[a.id] = a

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s_headers = {"Authorization": f"Bearer {create_access_token(ctx['student1'].id, 'student')}"}

        # Cannot open or submit unpublished assignment
        assert client.get(f"/api/v1/assignments/{unpublished.id}", headers=s_headers).status_code == 403
        assert (
            client.post(
                f"/api/v1/assignments/{unpublished.id}/submit/python",
                headers=s_headers,
                json={"source_code": "print(1)"},
            ).status_code
            == 403
        )

        # Can open published past-due assignment, hidden tests stripped, but CANNOT submit
        detail = client.get(f"/api/v1/assignments/{past_due.id}", headers=s_headers)
        assert detail.status_code == 200
        assert [tc["id"] for tc in detail.json()["python_config"]["test_cases"]] == ["v1"]
        assert (
            client.post(
                f"/api/v1/assignments/{past_due.id}/submit/python",
                headers=s_headers,
                json={"source_code": "print(1)"},
            ).status_code
            == 403
        )

        # Late allowed succeeds AND tags test_results_json as client_reported
        sub_resp = client.post(
            f"/api/v1/assignments/{late_ok.id}/submit/python",
            headers=s_headers,
            json={
                "source_code": "print(42)",
                "test_results_json": [{"id": "t1", "name": "Test 1", "passed": True}],
            },
        )
        assert sub_resp.status_code == 201
        created_sub = next(iter(db.submissions.values()))
        assert created_sub.python_submission.test_results_json[0]["source"] == "client_reported"
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 4: IELTS max_attempts & hidden correctness ----------------

def test_ielts_max_attempts_and_hidden_results_before_publish():
    db, ctx = _build_fixture_db()
    g1 = ctx["g1"]

    ielts_task = Assignment(
        id=uuid.uuid4(),
        group_id=g1.id,
        title="IELTS Reading",
        assignment_type=AssignmentType.IELTS,
        max_score=Decimal("10"),
        is_published=True,
        due_at=datetime.now(timezone.utc) + timedelta(days=3),
        settings_json={"max_attempts": 1},
    )
    sec = IeltsSection(id=uuid.uuid4(), assignment_id=ielts_task.id, title="Passage 1", order_index=0)
    q = IeltsQuestion(
        id=uuid.uuid4(),
        section_id=sec.id,
        question_type=IeltsQuestionType.MULTIPLE_CHOICE,
        prompt="Pick A",
        options_json={"choices": ["A", "B"]},
        correct_answer_json={"value": "A"},
        points=Decimal("1.00"),
        order_index=0,
    )
    sec.questions = [q]
    ielts_task.ielts_sections = [sec]
    ielts_task.python_config = None
    db.assignments[ielts_task.id] = ielts_task

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s_headers = {"Authorization": f"Bearer {create_access_token(ctx['student1'].id, 'student')}"}

        r1 = client.post(
            f"/api/v1/assignments/{ielts_task.id}/submit/ielts",
            headers=s_headers,
            json={"answers": [{"question_id": str(q.id), "answer_json": {"value": "A"}}]},
        )
        assert r1.status_code == 201

        # 2nd attempt blocked because max_attempts defaults/equals 1
        r2 = client.post(
            f"/api/v1/assignments/{ielts_task.id}/submit/ielts",
            headers=s_headers,
            json={"answers": [{"question_id": str(q.id), "answer_json": {"value": "A"}}]},
        )
        assert r2.status_code == 403

        # Student cannot see is_correct / awarded_points before results are published or due date passes
        my_sub = client.get(f"/api/v1/assignments/{ielts_task.id}/my-submission", headers=s_headers)
        assert my_sub.status_code == 200
        ans = my_sub.json()["ielts_answers"][0]
        assert ans["is_correct"] is None
        assert ans["awarded_points"] is None
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 5: grade_submission score bounds ----------------

def test_grade_submission_enforces_score_bounds():
    db, ctx = _build_fixture_db()
    g1 = ctx["g1"]

    task = Assignment(
        id=uuid.uuid4(),
        group_id=g1.id,
        title="Essay",
        assignment_type=AssignmentType.FILE_UPLOAD,
        max_score=Decimal("50.00"),
        is_published=True,
        settings_json={},
    )
    db.assignments[task.id] = task
    sub = Submission(
        id=uuid.uuid4(),
        assignment_id=task.id,
        student_id=ctx["student1"].id,
        attempt_number=1,
        status=SubmissionStatus.SUBMITTED,
    )
    sub.assignment = task
    db.submissions[sub.id] = sub

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        t_headers = {"Authorization": f"Bearer {create_access_token(ctx['teacher1'].id, 'teacher')}"}

        assert (
            client.patch(
                f"/api/v1/submissions/{sub.id}/grade",
                headers=t_headers,
                json={"score": -1, "teacher_feedback": "Negative"},
            ).status_code
            == 400
        )
        assert (
            client.patch(
                f"/api/v1/submissions/{sub.id}/grade",
                headers=t_headers,
                json={"score": 50.5, "teacher_feedback": "Too high"},
            ).status_code
            == 400
        )
        ok = client.patch(
            f"/api/v1/submissions/{sub.id}/grade",
            headers=t_headers,
            json={"score": 45, "teacher_feedback": "Well done"},
        )
        assert ok.status_code == 200
        assert Decimal(str(ok.json()["score"])) == Decimal("45")
    finally:
        app.dependency_overrides.clear()


# ---------------- Item 6: save_group_attendance enrollment check ----------------

def test_save_group_attendance_rejects_unenrolled_student():
    db, ctx = _build_fixture_db()
    g1 = ctx["g1"]

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        t_headers = {"Authorization": f"Bearer {create_access_token(ctx['teacher1'].id, 'teacher')}"}

        # Unenrolled outsider rejected with 400
        bad = client.put(
            f"/api/v1/groups/{g1.id}/attendance",
            headers=t_headers,
            json={
                "session_date": "2026-12-16",
                "records": [
                    {"student_id": str(ctx["outsider"].id), "status": AttendanceStatus.PRESENT.value}
                ],
            },
        )
        assert bad.status_code == 400
        assert len(db.attendance) == 0

        # Actively enrolled student1 accepted
        good = client.put(
            f"/api/v1/groups/{g1.id}/attendance",
            headers=t_headers,
            json={
                "session_date": "2026-12-16",
                "records": [
                    {"student_id": str(ctx["student1"].id), "status": AttendanceStatus.PRESENT.value}
                ],
            },
        )
        assert good.status_code == 200
        assert good.json()["saved"] == 1
        assert len(db.attendance) == 1
    finally:
        app.dependency_overrides.clear()
