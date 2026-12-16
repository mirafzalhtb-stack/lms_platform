from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.database import get_db
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.assignment import Assignment
from app.models.course import Course, CourseModule, GroupLessonProgress
from app.models.enums import (
    AccessOverride,
    AssignmentType,
    EnrollmentStatus,
    MaterialType,
    UserRole,
)
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.lesson import Lesson, LessonMaterial
from app.models.payment import PaymentSettings
from app.models.user import User
from app.services.lesson_access_service import classify_module_level, compute_lesson_unlock_state
from app.services.payment_service import evaluate_student_group_access


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _GracePaymentSession:
    def __init__(self, enrollment: GroupEnrollment, settings: PaymentSettings):
        self.enrollment = enrollment
        self.settings = settings

    async def get(self, model, pk):
        if model is PaymentSettings and pk == 1:
            return self.settings
        return None

    async def scalar(self, stmt):
        if "FROM group_enrollments" in str(stmt):
            return self.enrollment
        return None

    async def scalars(self, stmt):
        # No payment records
        return _FakeScalars([])


# ---------------- 1. New Student 7-Day Grace Period ----------------

@pytest.mark.asyncio
async def test_new_student_enrolled_after_due_day_gets_7_days_open():
    gid = uuid.uuid4()
    sid = uuid.uuid4()
    settings = PaymentSettings(id=1, default_due_day=15, auto_block_enabled=True)
    enrollment = GroupEnrollment(
        id=uuid.uuid4(),
        group_id=gid,
        student_id=sid,
        status=EnrollmentStatus.ACTIVE,
        access_override=AccessOverride.AUTO,
        enrolled_at=datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc),
    )
    db = _GracePaymentSession(enrollment, settings)

    # Day 1 (Dec 16, after 15th): MUST be open during 7-day grace period
    day1 = await evaluate_student_group_access(db, sid, gid, today=date(2026, 12, 16))
    assert day1.is_blocked is False
    assert day1.is_in_grace_period is True
    assert day1.days_until_block == 7
    assert day1.grace_period_ends_at == "2026-12-23"

    # Day 7 (Dec 22): still open (1 day remaining)
    day7 = await evaluate_student_group_access(db, sid, gid, today=date(2026, 12, 22))
    assert day7.is_blocked is False
    assert day7.is_in_grace_period is True
    assert day7.days_until_block == 1

    # Day 8 (Dec 23): grace period ended and still unpaid past due_day=15 -> blocked
    day8 = await evaluate_student_group_access(db, sid, gid, today=date(2026, 12, 23))
    assert day8.is_blocked is True
    assert day8.is_in_grace_period is False

    # Explicit FORCE_LOCK still blocks even on Day 1
    enrollment.access_override = AccessOverride.FORCE_LOCK
    locked = await evaluate_student_group_access(db, sid, gid, today=date(2026, 12, 16))
    assert locked.is_blocked is True


# ---------------- 2. Level classification & unlock rules ----------------

def test_level_classification_and_unlock_rules():
    cid = uuid.uuid4()
    m1 = CourseModule(id=uuid.uuid4(), course_id=cid, title="Level 1", order_index=0)
    m2 = CourseModule(id=uuid.uuid4(), course_id=cid, title="Level 2", order_index=1)
    m3 = CourseModule(id=uuid.uuid4(), course_id=cid, title="Level 3", order_index=2)

    assert classify_module_level(m1, m2) == "previous_level"
    assert classify_module_level(m2, m2) == "current_level"
    assert classify_module_level(m3, m2) == "future_level"

    # Previous level auto-unlocked by default
    prev_state = compute_lesson_unlock_state(level_status="previous_level", progress=None)
    assert prev_state.is_unlocked is True
    assert prev_state.is_completed is True

    # Current level locked by default
    cur_locked = compute_lesson_unlock_state(level_status="current_level", progress=None)
    assert cur_locked.is_unlocked is False
    assert cur_locked.is_completed is False

    # Marked 'O'tildi' (is_completed=True) -> unlocked
    prog_done = GroupLessonProgress(
        group_id=uuid.uuid4(), lesson_id=uuid.uuid4(), is_unlocked=True, is_completed=True
    )
    cur_done = compute_lesson_unlock_state(level_status="current_level", progress=prog_done)
    assert cur_done.is_unlocked is True
    assert cur_done.is_completed is True

    # Future level ALWAYS locked even if a progress row existed
    fut_state = compute_lesson_unlock_state(level_status="future_level", progress=prog_done)
    assert fut_state.is_unlocked is False


# ---------------- 3. End-to-end API: Level upgrade, O'tildi unlock, and assignment gating ----------------

class _ProgressionFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.courses: dict[uuid.UUID, Course] = {}
        self.modules: dict[uuid.UUID, CourseModule] = {}
        self.groups: dict[uuid.UUID, StudyGroup] = {}
        self.lessons: dict[uuid.UUID, Lesson] = {}
        self.assignments: dict[uuid.UUID, Assignment] = {}
        self.group_teachers: list[GroupTeacher] = []
        self.enrollments: list[GroupEnrollment] = []
        self.progress: dict[tuple[uuid.UUID, uuid.UUID], GroupLessonProgress] = {}

    def add(self, obj):
        if isinstance(obj, GroupLessonProgress):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.progress[(obj.group_id, obj.lesson_id)] = obj

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is StudyGroup:
            return self.groups.get(pk)
        if model is CourseModule:
            return self.modules.get(pk)
        if model is Lesson:
            return self.lessons.get(pk)
        if model is Assignment:
            return self.assignments.get(pk)
        if model is PaymentSettings and pk == 1:
            return PaymentSettings(id=1, default_due_day=15, auto_block_enabled=False)
        return None

    async def scalar(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "FROM group_teachers" in sql:
            return next((gt for gt in self.group_teachers if gt.group_id in uuids and gt.teacher_id in uuids), None)
        if "FROM group_enrollments" in sql:
            return next((en for en in self.enrollments if en.group_id in uuids and en.student_id in uuids), None)
        if "FROM group_lesson_progress" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            lid = next((u for u in uuids if u in self.lessons), None)
            return self.progress.get((gid, lid))
        if "FROM assignments" in sql:
            return next((self.assignments[u] for u in uuids if u in self.assignments), None)
        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "FROM group_lesson_progress" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars([p for (g, _), p in self.progress.items() if g == gid])
        if "FROM course_modules" in sql:
            cid = next((u for u in uuids if u in self.courses), None)
            if cid:
                mods = [m for m in self.modules.values() if m.course_id == cid]
                mods.sort(key=lambda x: x.order_index)
                return _FakeScalars(mods)
            return _FakeScalars(list(self.modules.values()))
        if "FROM group_lesson_customizations" in sql:
            return _FakeScalars([])
        if "FROM lessons" in sql:
            if "lessons.group_id" in sql:
                gid = next((u for u in uuids if u in self.groups), None)
                return _FakeScalars([l for l in self.lessons.values() if l.group_id == gid])
            if "lessons.course_module_id" in sql:
                mid = next((u for u in uuids if u in self.modules), None)
                ls = [l for l in self.lessons.values() if l.course_module_id == mid]
                ls.sort(key=lambda x: x.order_index)
                return _FakeScalars(ls)
            return _FakeScalars(list(self.lessons.values()))
        if "FROM assignments" in sql:
            gid = next((u for u in uuids if u in self.groups), None)
            return _FakeScalars([a for a in self.assignments.values() if a.group_id == gid])
        if "FROM student_payments" in sql:
            return _FakeScalars([])
        return _FakeScalars([])

    async def commit(self):
        return None


def test_teacher_level_upgrade_and_otildi_unlocks_materials_and_assignment():
    db = _ProgressionFakeSession()
    teacher = User(
        id=uuid.uuid4(),
        email="t@lms.com",
        password_hash=hash_password("Pass12345"),
        full_name="Teacher One",
        role=UserRole.TEACHER,
        is_active=True,
        must_change_password=False,
    )
    student = User(
        id=uuid.uuid4(),
        email="s@lms.com",
        password_hash=hash_password("Pass12345"),
        full_name="Student One",
        role=UserRole.STUDENT,
        is_active=True,
        must_change_password=False,
    )
    teacher.feature_permissions = None
    student.feature_permissions = None
    db.users[teacher.id] = teacher
    db.users[student.id] = student

    course = Course(id=uuid.uuid4(), title="English", code="ENG", is_active=True)
    m1 = CourseModule(id=uuid.uuid4(), course_id=course.id, title="Level 1", level_code="L1", order_index=0)
    m2 = CourseModule(id=uuid.uuid4(), course_id=course.id, title="Level 2", level_code="L2", order_index=1)
    m3 = CourseModule(id=uuid.uuid4(), course_id=course.id, title="Level 3", level_code="L3", order_index=2)
    db.courses[course.id] = course
    for m in (m1, m2, m3):
        db.modules[m.id] = m

    def _lesson(mod, title, idx):
        l = Lesson(
            id=uuid.uuid4(),
            course_module_id=mod.id,
            group_id=None,
            title=title,
            order_index=idx,
            is_published=True,
            created_at=datetime.now(timezone.utc),
        )
        l.materials = [
            LessonMaterial(
                id=uuid.uuid4(),
                lesson_id=l.id,
                title=f"Video {title}",
                material_type=MaterialType.YOUTUBE_VIDEO,
                youtube_video_id="dQw4w9WgXcQ",
                order_index=0,
                is_downloadable=False,
                override_group_id=None,
            )
        ]
        db.lessons[l.id] = l
        return l

    l1 = _lesson(m1, "L1-Lesson1", 0)
    l2_a = _lesson(m2, "L2-Lesson1", 0)
    l2_b = _lesson(m2, "L2-Lesson2", 1)
    l3 = _lesson(m3, "L3-Lesson1", 0)
    m1.lessons = [l1]
    m2.lessons = [l2_a, l2_b]
    m3.lessons = [l3]

    # Group starts at Level 2 (m2)
    g = StudyGroup(id=uuid.uuid4(), name="G-L2", code="G-L2", course_module_id=m2.id)
    db.groups[g.id] = g
    db.group_teachers.append(GroupTeacher(group_id=g.id, teacher_id=teacher.id, is_primary=True))
    db.enrollments.append(
        GroupEnrollment(
            group_id=g.id,
            student_id=student.id,
            status=EnrollmentStatus.ACTIVE,
            access_override=AccessOverride.FORCE_UNLOCK,
            enrolled_at=datetime.now(timezone.utc),
        )
    )

    hw = Assignment(
        id=uuid.uuid4(),
        group_id=g.id,
        lesson_id=l2_a.id,
        title="HW for L2-Lesson1",
        assignment_type=AssignmentType.PYTHON,
        max_score=Decimal("100"),
        is_published=True,
        settings_json={},
    )
    hw.python_config = None
    hw.ielts_sections = []
    db.assignments[hw.id] = hw

    async def _override_db():
        yield db

    app.dependency_overrides[get_db] = _override_db
    try:
        client = TestClient(app)
        s_headers = {"Authorization": f"Bearer {create_access_token(student.id, 'student')}"}
        t_headers = {"Authorization": f"Bearer {create_access_token(teacher.id, 'teacher')}"}

        # Before teacher marks anything: L1 is open, L2-A/B & L3 are locked (materials stripped)
        res = client.get(f"/api/v1/groups/{g.id}/lessons", headers=s_headers)
        assert res.status_code == 200
        by_id = {x["id"]: x for x in res.json()}
        assert by_id[str(l1.id)]["is_unlocked"] is True
        assert len(by_id[str(l1.id)]["materials"]) == 1
        assert by_id[str(l2_a.id)]["is_unlocked"] is False
        assert by_id[str(l2_a.id)]["materials"] == []
        assert by_id[str(l3.id)]["level_status"] == "future_level"
        assert by_id[str(l3.id)]["materials"] == []

        # Linked assignment is blocked (403) until L2-Lesson1 is unlocked/completed
        assert client.get(f"/api/v1/assignments/{hw.id}", headers=s_headers).status_code == 403

        # Teacher cannot unlock future-level lesson L3 before upgrading group level
        bad_unlock = client.patch(
            f"/api/v1/groups/{g.id}/lessons/{l3.id}/progress",
            headers=t_headers,
            json={"is_unlocked": True},
        )
        assert bad_unlock.status_code == 400

        # Teacher marks L2-Lesson1 as "O'tildi" (is_completed=True) -> auto-unlocks materials & HW!
        done_resp = client.patch(
            f"/api/v1/groups/{g.id}/lessons/{l2_a.id}/progress",
            headers=t_headers,
            json={"is_completed": True},
        )
        assert done_resp.status_code == 200
        assert done_resp.json()["is_unlocked"] is True
        assert done_resp.json()["is_completed"] is True

        # Now student sees L2-Lesson1 materials AND can open its linked assignment!
        res2 = client.get(f"/api/v1/groups/{g.id}/lessons", headers=s_headers)
        by_id2 = {x["id"]: x for x in res2.json()}
        assert by_id2[str(l2_a.id)]["is_unlocked"] is True
        assert len(by_id2[str(l2_a.id)]["materials"]) == 1
        assert by_id2[str(l2_b.id)]["is_unlocked"] is False  # Still locked!
        assert client.get(f"/api/v1/assignments/{hw.id}", headers=s_headers).status_code == 200

        # Teacher upgrades group to Level 3 (m3) -> L2-Lesson2 becomes previous_level (auto-open)
        up = client.patch(
            f"/api/v1/groups/{g.id}/level",
            headers=t_headers,
            json={"course_module_id": str(m3.id)},
        )
        assert up.status_code == 200
        res3 = client.get(f"/api/v1/groups/{g.id}/lessons", headers=s_headers)
        by_id3 = {x["id"]: x for x in res3.json()}
        assert by_id3[str(l2_b.id)]["level_status"] == "previous_level"
        assert by_id3[str(l2_b.id)]["is_unlocked"] is True
        assert by_id3[str(l3.id)]["level_status"] == "current_level"
        assert by_id3[str(l3.id)]["is_unlocked"] is False
    finally:
        app.dependency_overrides.clear()
