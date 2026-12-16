from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.assignment import Assignment
from app.models.attendance import AttendanceRecord
from app.models.enums import (
    AssignmentType,
    AttendanceStatus,
    EnrollmentStatus,
    SubmissionStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.submission import IeltsAnswer, Submission
from app.models.user import User


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _GradingFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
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
            obj.created_at = obj.created_at or datetime.now(timezone.utc)
            obj.ielts_answers = getattr(obj, "ielts_answers", []) or []
            obj.files = getattr(obj, "files", []) or []
            obj.comments = getattr(obj, "comments", []) or []
            obj.python_submission = getattr(obj, "python_submission", None)
            self.submissions[obj.id] = obj
        elif isinstance(obj, AttendanceRecord):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.attendance.append(obj)

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is StudyGroup:
            return self.groups.get(pk)
        if model is Assignment:
            return self.assignments.get(pk)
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
        if "FROM submissions" in sql:
            aid = next((u for u in uuids if u in self.assignments), None)
            sid = next((u for u in uuids if u in self.users), None)
            matches = [
                s for s in self.submissions.values() if s.assignment_id == aid and s.student_id == sid
            ]
            matches.sort(key=lambda s: s.attempt_number, reverse=True)
            return matches[0] if matches else None
        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "SELECT group_enrollments.student_id" in sql:
            gid = uuids[0] if uuids else None
            return _FakeScalars(
                [
                    en.student_id
                    for en in self.enrollments
                    if en.group_id == gid and en.status == EnrollmentStatus.ACTIVE
                ]
            )
        if "FROM group_enrollments" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars(
                [
                    en
                    for en in self.enrollments
                    if en.group_id == gid and en.status == EnrollmentStatus.ACTIVE
                ]
            )
        if "FROM attendance_records" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            sdate = next((v for v in params.values() if isinstance(v, date)), None)
            return _FakeScalars(
                [
                    r
                    for r in self.attendance
                    if r.group_id == gid and (sdate is None or r.session_date == sdate)
                ]
            )
        if "FROM assignments" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars([a for a in self.assignments.values() if a.group_id == gid])
        if "FROM submissions" in sql:
            aid = next((u for u in uuids if u in self.assignments), None)
            if aid:
                return _FakeScalars([s for s in self.submissions.values() if s.assignment_id == aid])
            return _FakeScalars(list(self.submissions.values()))
        return _FakeScalars([])

    async def flush(self):
        return None

    async def commit(self):
        return None


def _build_env():
    db = _GradingFakeSession()
    teacher = User(
        id=uuid.uuid4(),
        email="t@lms.com",
        password_hash=hash_password("Pass12345"),
        full_name="Ustoz Alisher",
        role=UserRole.TEACHER,
        is_active=True,
        must_change_password=False,
    )
    s1 = User(
        id=uuid.uuid4(),
        email="s1@lms.com",
        password_hash=hash_password("Pass12345"),
        full_name="Azizov Bekzod",
        role=UserRole.STUDENT,
        is_active=True,
        must_change_password=False,
    )
    s2 = User(
        id=uuid.uuid4(),
        email="s2@lms.com",
        password_hash=hash_password("Pass12345"),
        full_name="Karimova Madina",
        role=UserRole.STUDENT,
        is_active=True,
        must_change_password=False,
    )
    for u in (teacher, s1, s2):
        u.feature_permissions = None
        db.users[u.id] = u

    grp = StudyGroup(id=uuid.uuid4(), name="CYB-101", code="CYB-101")
    db.groups[grp.id] = grp
    db.group_teachers.append(GroupTeacher(group_id=grp.id, teacher_id=teacher.id, is_primary=True))

    en1 = GroupEnrollment(group_id=grp.id, student_id=s1.id, status=EnrollmentStatus.ACTIVE)
    en1.student = s1
    en2 = GroupEnrollment(group_id=grp.id, student_id=s2.id, status=EnrollmentStatus.ACTIVE)
    en2.student = s2
    db.enrollments.extend([en1, en2])

    task = Assignment(
        id=uuid.uuid4(),
        group_id=grp.id,
        title="Topshiriq 1",
        assignment_type=AssignmentType.IELTS,
        max_score=Decimal("25.00"),
        is_published=True,
        settings_json={"grading_mode": "manual"},
    )
    db.assignments[task.id] = task

    # Only s1 submitted; s2 has NOT submitted yet
    sub1 = Submission(
        id=uuid.uuid4(),
        assignment_id=task.id,
        student_id=s1.id,
        attempt_number=1,
        status=SubmissionStatus.SUBMITTED,
        submitted_at=datetime.now(timezone.utc),
    )
    sub1.created_at = datetime.now(timezone.utc)
    sub1.ielts_answers = [
        IeltsAnswer(
            submission_id=sub1.id,
            question_id=uuid.uuid4(),
            answer_json={"value": "A"},
            is_correct=True,
            awarded_points=Decimal("18.00"),
        )
    ]
    sub1.files = []
    sub1.comments = []
    sub1.python_submission = None
    db.submissions[sub1.id] = sub1

    return db, teacher, s1, s2, grp, task


def test_attendance_records_activity_score_and_aggregates_stats():
    db, teacher, s1, s2, grp, _ = _build_env()

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        t_headers = {"Authorization": f"Bearer {create_access_token(teacher.id, 'teacher')}"}

        save = client.put(
            f"/api/v1/groups/{grp.id}/attendance",
            headers=t_headers,
            json={
                "session_date": "2026-12-16",
                "records": [
                    {"student_id": str(s1.id), "status": AttendanceStatus.PRESENT.value, "activity_score": 5},
                    {"student_id": str(s2.id), "status": AttendanceStatus.LATE.value, "activity_score": 3},
                ],
            },
        )
        assert save.status_code == 200

        get_resp = client.get(
            f"/api/v1/groups/{grp.id}/attendance",
            headers=t_headers,
            params={"session_date": "2026-12-16"},
        )
        assert get_resp.status_code == 200
        by_id = {r["student_id"]: r for r in get_resp.json()["roster"]}
        assert by_id[str(s1.id)]["activity_score"] == 5
        assert by_id[str(s1.id)]["stats"]["avg_activity_score"] == 5.0
        assert by_id[str(s1.id)]["stats"]["assignments_submitted"] == 1
        assert by_id[str(s2.id)]["activity_score"] == 3
        assert by_id[str(s2.id)]["stats"]["assignments_submitted"] == 0
    finally:
        app.dependency_overrides.clear()


def test_roster_shows_all_students_and_supports_auto_grade_and_direct_grade():
    db, teacher, s1, s2, grp, task = _build_env()

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        t_headers = {"Authorization": f"Bearer {create_access_token(teacher.id, 'teacher')}"}

        # 1. Roster shows both submitted (s1) and not_submitted (s2)
        roster_resp = client.get(f"/api/v1/assignments/{task.id}/roster", headers=t_headers)
        assert roster_resp.status_code == 200
        data = roster_resp.json()
        assert data["counts"] == {"total": 2, "not_submitted": 1, "submitted": 1, "graded": 0}
        by_id = {r["student_id"]: r for r in data["students"]}
        assert by_id[str(s1.id)]["status"] == "submitted"
        assert by_id[str(s2.id)]["status"] == "not_submitted"

        # 2. Auto-grade (objective IELTS mode) + assign 0 to missing student s2
        auto_resp = client.post(
            f"/api/v1/assignments/{task.id}/auto-grade",
            headers=t_headers,
            json={"mode": "objective", "grade_missing_zero": True},
        )
        assert auto_resp.status_code == 200
        assert auto_resp.json()["graded_count"] == 1
        assert auto_resp.json()["missing_zero_count"] == 1

        # Verify roster now shows both graded: s1=18, s2=0
        roster2 = client.get(f"/api/v1/assignments/{task.id}/roster", headers=t_headers).json()
        assert roster2["counts"]["graded"] == 2
        by_id2 = {r["student_id"]: r for r in roster2["students"]}
        assert Decimal(str(by_id2[str(s1.id)]["score"])) == Decimal("18.00")
        assert Decimal(str(by_id2[str(s2.id)]["score"])) == Decimal("0.00")

        # 3. Direct manual override on s2 (reject out-of-bounds score > 25, accept 20)
        assert (
            client.post(
                f"/api/v1/assignments/{task.id}/students/{s2.id}/grade",
                headers=t_headers,
                json={"score": 30},
            ).status_code
            == 400
        )
        ok_direct = client.post(
            f"/api/v1/assignments/{task.id}/students/{s2.id}/grade",
            headers=t_headers,
            json={"score": 20, "teacher_feedback": "Darsda og'zaki topshirdi"},
        )
        assert ok_direct.status_code == 200
        assert Decimal(str(ok_direct.json()["score"])) == Decimal("20")
    finally:
        app.dependency_overrides.clear()
