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
from app.models.center import Announcement, AnnouncementRead, AssignmentTemplate, StudentRequest
from app.models.enums import (
    AccessOverride,
    AssignmentType,
    AttendanceStatus,
    EnrollmentStatus,
    SubmissionStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.submission import Submission
from app.models.user import User


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _CenterFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.groups: dict[uuid.UUID, StudyGroup] = {}
        self.group_teachers: list[GroupTeacher] = []
        self.enrollments: list[GroupEnrollment] = []
        self.assignments: dict[uuid.UUID, Assignment] = {}
        self.submissions: list[Submission] = []
        self.attendance: list[AttendanceRecord] = []
        self.requests: dict[uuid.UUID, StudentRequest] = {}
        self.announcements: dict[uuid.UUID, Announcement] = {}
        self.reads: list[AnnouncementRead] = []
        self.templates: dict[uuid.UUID, AssignmentTemplate] = {}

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
        elif isinstance(obj, Announcement):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            obj.created_by = self.users.get(obj.created_by_id) if obj.created_by_id else None
            obj.target_group = self.groups.get(obj.target_group_id) if obj.target_group_id else None
            self.announcements[obj.id] = obj
        elif isinstance(obj, AnnouncementRead):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.reads.append(obj)
        elif isinstance(obj, AssignmentTemplate):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            obj.created_by = self.users.get(obj.created_by_id) if obj.created_by_id else None
            self.templates[obj.id] = obj
        elif isinstance(obj, Assignment):
            if not obj.id:
                obj.id = uuid.uuid4()
            obj.created_at = now
            self.assignments[obj.id] = obj

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is StudyGroup:
            return self.groups.get(pk)
        if model is StudentRequest:
            return self.requests.get(pk)
        if model is Announcement:
            return self.announcements.get(pk)
        if model is AssignmentTemplate:
            return self.templates.get(pk)
        return None

    async def scalar(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "count(student_requests.id)" in sql.lower():
            sid = next((u for u in uuids if u in self.users), None)
            return sum(
                1
                for r in self.requests.values()
                if r.student_id == sid and r.status == "pending"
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

        select_clause = sql.split("FROM")[0]
        if "SELECT group_enrollments.group_id" in select_clause and "group_enrollments.student_id" not in select_clause:
            sid = uuids[0] if uuids else None
            return _FakeScalars(
                [
                    en.group_id
                    for en in self.enrollments
                    if en.student_id == sid and en.status == EnrollmentStatus.ACTIVE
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
        if "FROM assignments" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars([a for a in self.assignments.values() if a.group_id == gid])
        if "FROM submissions" in sql:
            return _FakeScalars(self.submissions)
        if "FROM attendance_records" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars([r for r in self.attendance if r.group_id == gid])
        if "FROM announcements" in sql:
            return _FakeScalars(list(self.announcements.values()))
        if "SELECT announcement_reads.announcement_id" in sql:
            uid = next((u for u in uuids if u in self.users), None)
            return _FakeScalars([r.announcement_id for r in self.reads if r.user_id == uid])
        return _FakeScalars([])

    async def flush(self):
        return None

    async def commit(self):
        return None


def _make_user(role: UserRole, name: str, email: str) -> User:
    u = User(
        id=uuid.uuid4(),
        email=email,
        password_hash=hash_password("Pass12345"),
        full_name=name,
        role=role,
        is_active=True,
        must_change_password=False,
        mfa_enabled=role in {UserRole.SUPER_ADMIN, UserRole.ADMIN},
    )
    u.feature_permissions = None
    return u


def test_student_group_leaderboard_ranking_and_privacy():
    db = _CenterFakeSession()
    s1 = _make_user(UserRole.STUDENT, "Aliyev Jasur", "jasur@lms.com")
    s2 = _make_user(UserRole.STUDENT, "Karimova Dilnoza", "dilnoza@lms.com")
    outsider = _make_user(UserRole.STUDENT, "Other Group", "other@lms.com")
    for u in (s1, s2, outsider):
        db.users[u.id] = u

    g = StudyGroup(id=uuid.uuid4(), name="ENG-B1", code="ENG-B1", subject="English")
    db.groups[g.id] = g
    for s in (s1, s2):
        en = GroupEnrollment(group_id=g.id, student_id=s.id, status=EnrollmentStatus.ACTIVE)
        en.student = s
        db.enrollments.append(en)

    task = Assignment(
        id=uuid.uuid4(),
        group_id=g.id,
        title="Task 1",
        assignment_type=AssignmentType.FILE_UPLOAD,
        max_score=Decimal("100"),
        is_published=True,
        settings_json={},
    )
    db.assignments[task.id] = task
    db.submissions.extend([
        Submission(
            id=uuid.uuid4(),
            assignment_id=task.id,
            student_id=s1.id,
            attempt_number=1,
            status=SubmissionStatus.GRADED,
            score=Decimal("80"),
        ),
        Submission(
            id=uuid.uuid4(),
            assignment_id=task.id,
            student_id=s2.id,
            attempt_number=1,
            status=SubmissionStatus.GRADED,
            score=Decimal("95"),
        ),
    ])
    db.attendance.extend([
        AttendanceRecord(
            id=uuid.uuid4(),
            group_id=g.id,
            student_id=s1.id,
            session_date=date(2026, 12, 15),
            status=AttendanceStatus.PRESENT,
            activity_score=5,
        ),
        AttendanceRecord(
            id=uuid.uuid4(),
            group_id=g.id,
            student_id=s2.id,
            session_date=date(2026, 12, 15),
            status=AttendanceStatus.PRESENT,
            activity_score=4,
        ),
    ])

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s1_headers = {"Authorization": f"Bearer {create_access_token(s1.id, 'student')}"}
        out_headers = {"Authorization": f"Bearer {create_access_token(outsider.id, 'student')}"}

        # Unenrolled student blocked (403)
        assert client.get(f"/api/v1/groups/{g.id}/leaderboard", headers=out_headers).status_code == 403

        # Enrolled student gets ranked list: s2 (99 pts) #1, s1 (85 pts) #2, with peer private details stripped
        resp = client.get(f"/api/v1/groups/{g.id}/leaderboard", headers=s1_headers)
        assert resp.status_code == 200
        body = resp.json()
        assert body["my_rank"] == 2
        assert body["my_points"] == 85.0
        assert body["leaderboard"][0] == {
            "rank": 1,
            "full_name": "Karimova Dilnoza",
            "total_points": 99.0,
            "is_me": False,
        }
        assert body["leaderboard"][1]["is_me"] is True
        assert body["leaderboard"][1]["attendance_rate_pct"] == 100
    finally:
        app.dependency_overrides.clear()


def test_student_request_payment_extension_auto_unlocks_and_announcements_read():
    db = _CenterFakeSession()
    admin = _make_user(UserRole.ADMIN, "Admin Ops", "admin@lms.com")
    student = _make_user(UserRole.STUDENT, "Talaba Bir", "s@lms.com")
    teacher = _make_user(UserRole.TEACHER, "Ustoz Bir", "t@lms.com")
    for u in (admin, student, teacher):
        db.users[u.id] = u

    g = StudyGroup(id=uuid.uuid4(), name="PY-A1", code="PY-A1", subject="Python")
    db.groups[g.id] = g
    en = GroupEnrollment(
        group_id=g.id,
        student_id=student.id,
        status=EnrollmentStatus.ACTIVE,
        access_override=AccessOverride.AUTO,
    )
    en.student = student
    db.enrollments.append(en)
    db.group_teachers.append(GroupTeacher(group_id=g.id, teacher_id=teacher.id, is_primary=True))

    tpl = AssignmentTemplate(
        id=uuid.uuid4(),
        created_by_id=teacher.id,
        is_shared=True,
        title="Reusable HW",
        instructions="Upload PDF",
        assignment_type=AssignmentType.FILE_UPLOAD,
        max_score=Decimal("50"),
        settings_json={"grading_mode": "manual"},
    )
    db.templates[tpl.id] = tpl

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s_h = {"Authorization": f"Bearer {create_access_token(student.id, 'student')}"}
        a_h = {"Authorization": f"Bearer {create_access_token(admin.id, 'admin')}"}
        t_h = {"Authorization": f"Bearer {create_access_token(teacher.id, 'teacher')}"}

        # 1. Student submits payment_extension request; Admin approves -> auto force_unlock
        created = client.post(
            "/api/v1/requests",
            headers=s_h,
            json={
                "request_type": "payment_extension",
                "group_id": str(g.id),
                "title": "5 kunga kechiktirish",
                "details": "Oylik maosh 20-sanada tushadi, iltimos ochiq qoldiring.",
                "extra_days": 5,
            },
        )
        assert created.status_code == 201
        req_id = created.json()["id"]

        reviewed = client.post(
            f"/api/v1/requests/{req_id}/review",
            headers=a_h,
            json={"action": "approve", "review_note": "20-sanagacha ruxsat berildi"},
        )
        assert reviewed.status_code == 200
        assert reviewed.json()["auto_unlocked"] is True
        assert en.access_override == AccessOverride.FORCE_UNLOCK

        # 2. Admin posts announcement -> student sees unread_count=1 -> marks read -> unread_count=0
        ann = client.post(
            "/api/v1/announcements",
            headers=a_h,
            json={
                "title": "Mock IELTS",
                "body": "Yakshanba soat 10:00 da Mock IELTS bo'ladi.",
                "priority": "important",
                "target_scope": "students",
            },
        )
        assert ann.status_code == 201
        ann_id = ann.json()["id"]
        assert client.get("/api/v1/announcements", headers=s_h).json()["unread_count"] == 1
        assert client.post(f"/api/v1/announcements/{ann_id}/read", headers=s_h).status_code == 200
        assert client.get("/api/v1/announcements", headers=s_h).json()["unread_count"] == 0

        # 3. Teacher clones template into group
        cloned = client.post(
            f"/api/v1/assignment-templates/{tpl.id}/assign",
            headers=t_h,
            json={"group_id": str(g.id)},
        )
        assert cloned.status_code == 201
        assert cloned.json()["title"] == "Reusable HW"
    finally:
        app.dependency_overrides.clear()
