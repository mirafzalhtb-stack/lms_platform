from __future__ import annotations

import io
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.core.database import get_db
from app.core.security import create_access_token, hash_password
from app.main import app
from app.models.audit import AuditLog
from app.models.center import StudentRequest
from app.models.enums import EnrollmentStatus, PaymentStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.payment import StudentPayment
from app.models.user import User
from app.services.finance_service import ZERO, compute_enrollment_finance, current_month_str, shift_month


def _make_user(role: UserRole, full_name: str, email: str, phone: str | None = "+998901112233") -> User:
    return User(
        id=uuid.uuid4(),
        email=email,
        full_name=full_name,
        phone=phone,
        password_hash=hash_password("StrongPass123!"),
        role=role,
        is_active=True,
        must_change_password=False,
        mfa_enabled=role in {UserRole.SUPER_ADMIN, UserRole.ADMIN},
    )


def _make_group(name: str, code: str, monthly_fee: Decimal | None) -> StudyGroup:
    g = StudyGroup(
        id=uuid.uuid4(),
        name=name,
        code=code,
        subject="General",
        monthly_fee=monthly_fee,
        is_archived=False,
    )
    g.teachers = []
    return g


def _make_enrollment(
    student: User,
    group: StudyGroup,
    *,
    billing_start_month: str,
    billing_end_month: str | None = None,
    custom_monthly_fee: Decimal | None = None,
    discount_percent: int = 0,
    status: EnrollmentStatus = EnrollmentStatus.ACTIVE,
) -> GroupEnrollment:
    en = GroupEnrollment(
        id=uuid.uuid4(),
        group_id=group.id,
        student_id=student.id,
        status=status,
        custom_monthly_fee=custom_monthly_fee,
        discount_percent=discount_percent,
        billing_start_month=billing_start_month,
        billing_end_month=billing_end_month,
        enrolled_at=datetime(2026, 1, 5, tzinfo=timezone.utc),
    )
    en.student = student
    en.group = group
    return en


# ---------------------------------------------------------------------------
# Pure Unit Tests for finance_service.compute_enrollment_finance
# ---------------------------------------------------------------------------


def test_finance_discount_and_custom_fee():
    student = _make_user(UserRole.STUDENT, "Aliyev Vali", "vali@test.local")
    group = _make_group("Python A1", "PY-A1", Decimal("1000000.00"))

    # 1. Group fee + 20% discount -> 800,000 / month over 2 months
    en_discount = _make_enrollment(
        student,
        group,
        billing_start_month="2026-01",
        discount_percent=20,
    )
    ledger = compute_enrollment_finance(en_discount, group, [], as_of_month="2026-02")
    assert ledger.effective_monthly_fee == Decimal("800000.00")
    assert ledger.total_expected == Decimal("1600000.00")
    assert ledger.total_debt == Decimal("1600000.00")
    assert ledger.months_unpaid == 2

    # 2. Custom fee (600,000) overrides group fee (1,000,000), plus 10% discount -> 540,000 / month
    en_custom = _make_enrollment(
        student,
        group,
        billing_start_month="2026-01",
        custom_monthly_fee=Decimal("600000.00"),
        discount_percent=10,
    )
    ledger_custom = compute_enrollment_finance(en_custom, group, [], as_of_month="2026-01")
    assert ledger_custom.effective_monthly_fee == Decimal("540000.00")
    assert ledger_custom.total_expected == Decimal("540000.00")
    assert ledger_custom.total_debt == Decimal("540000.00")


def test_finance_exempt_month_and_freeze_period():
    student = _make_user(UserRole.STUDENT, "Karimov Sardor", "sardor@test.local")
    group = _make_group("IELTS Pro", "IE-01", Decimal("1200000.00"))
    en = _make_enrollment(student, group, billing_start_month="2026-01")

    # Jan: EXEMPT, Feb+Mar: approved freeze (starting Feb 10 for 30 days -> Feb & Mar), Apr: normal unpaid
    payments = [
        StudentPayment(
            id=uuid.uuid4(),
            student_id=student.id,
            group_id=group.id,
            billing_month="2026-01",
            status=PaymentStatus.EXEMPT,
            amount_paid=ZERO,
        )
    ]
    freezes = [
        StudentRequest(
            id=uuid.uuid4(),
            student_id=student.id,
            group_id=group.id,
            request_type="freeze",
            title="Tatil",
            details="Sayohat",
            desired_date=date(2026, 2, 10),
            extra_days=30,
            status="approved",
        ),
        # Pending freeze in April must NOT zero out expected fee
        StudentRequest(
            id=uuid.uuid4(),
            student_id=student.id,
            group_id=group.id,
            request_type="freeze",
            title="Pending",
            details="Not approved",
            desired_date=date(2026, 4, 1),
            extra_days=15,
            status="pending",
        ),
    ]

    ledger = compute_enrollment_finance(en, group, payments, freezes, as_of_month="2026-04")
    by_m = {m.month: m for m in ledger.months}

    assert by_m["2026-01"].is_exempt is True
    assert by_m["2026-01"].expected == ZERO
    assert by_m["2026-01"].debt == ZERO

    assert by_m["2026-02"].is_frozen is True
    assert by_m["2026-02"].expected == ZERO
    assert by_m["2026-02"].debt == ZERO

    assert by_m["2026-03"].is_frozen is True
    assert by_m["2026-03"].expected == ZERO

    assert by_m["2026-04"].is_frozen is False
    assert by_m["2026-04"].expected == Decimal("1200000.00")
    assert by_m["2026-04"].debt == Decimal("1200000.00")

    assert ledger.total_expected == Decimal("1200000.00")
    assert ledger.total_debt == Decimal("1200000.00")
    assert ledger.months_unpaid == 1
    assert ledger.unpaid_months == ["2026-04"]


def test_finance_partial_payment_and_overpayment_credit():
    student = _make_user(UserRole.STUDENT, "Toshmatov Bek", "bek@test.local")
    group = _make_group("Math 1", "MA-01", Decimal("1000000.00"))
    en = _make_enrollment(student, group, billing_start_month="2026-01")

    payments = [
        # Jan: overpayment of 350,000 -> debt 0 (never negative), credit 350,000
        StudentPayment(
            id=uuid.uuid4(),
            student_id=student.id,
            group_id=group.id,
            billing_month="2026-01",
            status=PaymentStatus.PAID,
            amount_paid=Decimal("1350000.00"),
            paid_at=datetime(2026, 1, 10, tzinfo=timezone.utc),
        ),
        # Feb: partial payment of 400,000 -> debt 600,000, credit 0
        StudentPayment(
            id=uuid.uuid4(),
            student_id=student.id,
            group_id=group.id,
            billing_month="2026-02",
            status=PaymentStatus.UNPAID,
            amount_paid=Decimal("400000.00"),
            paid_at=datetime(2026, 2, 12, tzinfo=timezone.utc),
        ),
    ]

    ledger = compute_enrollment_finance(en, group, payments, as_of_month="2026-02")
    by_m = {m.month: m for m in ledger.months}

    assert by_m["2026-01"].debt == ZERO
    assert by_m["2026-01"].credit == Decimal("350000.00")

    assert by_m["2026-02"].debt == Decimal("600000.00")
    assert by_m["2026-02"].credit == ZERO

    assert ledger.total_expected == Decimal("2000000.00")
    assert ledger.total_paid == Decimal("1750000.00")
    assert ledger.total_debt == Decimal("600000.00")
    assert ledger.total_credit == Decimal("350000.00")
    assert ledger.months_unpaid == 1
    assert ledger.last_payment_date == datetime(2026, 2, 12, tzinfo=timezone.utc)


def test_finance_student_leaving_billing_end_month():
    student = _make_user(UserRole.STUDENT, "Saidova Nilufar", "nilufar@test.local")
    group = _make_group("English B1", "EN-B1", Decimal("900000.00"))
    en = _make_enrollment(
        student,
        group,
        billing_start_month="2026-01",
        billing_end_month="2026-02",
        status=EnrollmentStatus.DROPPED,
    )
    payments = [
        StudentPayment(
            id=uuid.uuid4(),
            student_id=student.id,
            group_id=group.id,
            billing_month="2026-01",
            status=PaymentStatus.PAID,
            amount_paid=Decimal("900000.00"),
        ),
    ]

    # Even in May 2026, student is only billed for Jan & Feb (left after Feb)
    ledger = compute_enrollment_finance(en, group, payments, as_of_month="2026-05")
    assert [m.month for m in ledger.months] == ["2026-01", "2026-02"]
    assert ledger.total_expected == Decimal("1800000.00")
    assert ledger.total_paid == Decimal("900000.00")
    assert ledger.total_debt == Decimal("900000.00")


# ---------------------------------------------------------------------------
# API Integration Tests (RBAC, Debtors, Summary, History, Exports, Billing Edit)
# ---------------------------------------------------------------------------


class _FakeScalars:
    def __init__(self, rows):
        self._rows = list(rows)

    def all(self):
        return list(self._rows)


class _FinanceFakeSession:
    def __init__(self):
        self.users: dict[uuid.UUID, User] = {}
        self.groups: dict[uuid.UUID, StudyGroup] = {}
        self.enrollments: list[GroupEnrollment] = []
        self.payments: list[StudentPayment] = []
        self.requests: list[StudentRequest] = []
        self.audit_logs: list[AuditLog] = []

    def add(self, obj):
        if isinstance(obj, AuditLog):
            if not obj.id:
                obj.id = uuid.uuid4()
            self.audit_logs.append(obj)

    async def get(self, model, pk):
        if model is User:
            return self.users.get(pk)
        if model is StudyGroup:
            return self.groups.get(pk)
        if model is GroupEnrollment:
            return next((e for e in self.enrollments if e.id == pk), None)
        return None

    async def scalars(self, stmt):
        sql = str(stmt)
        params = stmt.compile().params
        uuids = [v for v in params.values() if isinstance(v, uuid.UUID)]

        if "FROM group_enrollments" in sql:
            rows = list(self.enrollments)
            if "group_enrollments.group_id =" in sql:
                rows = [e for e in rows if e.group_id in uuids]
            if "group_enrollments.student_id =" in sql:
                rows = [e for e in rows if e.student_id in uuids]
            return _FakeScalars(rows)

        if "FROM student_payments" in sql:
            rows = list(self.payments)
            if "student_payments.student_id =" in sql:
                rows = [p for p in rows if p.student_id in uuids]
            return _FakeScalars(rows)

        if "FROM student_requests" in sql:
            rows = [
                r for r in self.requests
                if r.request_type == "freeze" and r.status == "approved"
            ]
            if "student_requests.student_id =" in sql:
                rows = [r for r in rows if r.student_id in uuids]
            return _FakeScalars(rows)

        return _FakeScalars([])

    async def flush(self):
        return None

    async def commit(self):
        return None


@pytest.fixture
def finance_fixture():
    db = _FinanceFakeSession()

    super_admin = _make_user(UserRole.SUPER_ADMIN, "Super Admin", "sa@test.local")
    admin = _make_user(UserRole.ADMIN, "Finance Admin", "admin@test.local")
    teacher = _make_user(UserRole.TEACHER, "Ustoz Karim", "teacher@test.local")
    s1 = _make_user(UserRole.STUDENT, "Aliyev Anvar", "anvar@test.local", "+998901234567")
    s2 = _make_user(UserRole.STUDENT, "Bozorova Malika", "malika@test.local", "+998917654321")

    for u in (super_admin, admin, teacher, s1, s2):
        db.users[u.id] = u

    g1 = _make_group("Python Bootcamp", "PY-1", Decimal("1000000.00"))
    gt1 = GroupTeacher(group_id=g1.id, teacher_id=teacher.id)
    gt1.teacher = teacher
    g1.teachers = [gt1]
    db.groups[g1.id] = g1

    cur = current_month_str()
    prev = shift_month(cur, -1)

    # s1: enrolled prev month, paid 500k in prev, 0 in cur -> total debt = 1,500,000 (2 months unpaid)
    en1 = _make_enrollment(s1, g1, billing_start_month=prev)
    # s2: enrolled prev month, 20% discount (800k/mo), paid 800k in prev, 0 in cur -> debt = 800,000 (1 month unpaid)
    en2 = _make_enrollment(s2, g1, billing_start_month=prev, discount_percent=20)
    db.enrollments.extend([en1, en2])

    db.payments.extend([
        StudentPayment(
            id=uuid.uuid4(),
            student_id=s1.id,
            group_id=g1.id,
            billing_month=prev,
            status=PaymentStatus.UNPAID,
            amount_paid=Decimal("500000.00"),
            paid_at=datetime.now(timezone.utc),
        ),
        StudentPayment(
            id=uuid.uuid4(),
            student_id=s2.id,
            group_id=g1.id,
            billing_month=prev,
            status=PaymentStatus.PAID,
            amount_paid=Decimal("800000.00"),
            paid_at=datetime.now(timezone.utc),
        ),
    ])

    async def _override_get_db():
        yield db

    app.dependency_overrides[get_db] = _override_get_db
    client = TestClient(app)

    yield {
        "client": client,
        "db": db,
        "super_admin": super_admin,
        "admin": admin,
        "teacher": teacher,
        "s1": s1,
        "s2": s2,
        "g1": g1,
        "en1": en1,
        "cur": cur,
        "prev": prev,
    }
    app.dependency_overrides.clear()


def _auth_headers(user: User) -> dict[str, str]:
    token = create_access_token(str(user.id), user.role.value)
    return {"Authorization": f"Bearer {token}"}


def test_finance_endpoints_forbidden_for_teacher_and_student(finance_fixture):
    client = finance_fixture["client"]
    teacher = finance_fixture["teacher"]
    s1 = finance_fixture["s1"]

    endpoints = [
        "/api/v1/finance/debtors",
        "/api/v1/finance/summary",
        f"/api/v1/finance/student/{s1.id}",
        "/api/v1/finance/debtors/export?format=csv",
        "/api/v1/finance/summary/export?format=xlsx",
    ]
    for actor in (teacher, s1):
        headers = _auth_headers(actor)
        for url in endpoints:
            resp = client.get(url, headers=headers)
            assert resp.status_code == 403, f"Expected 403 for {actor.role} on {url}, got {resp.status_code}"


def test_finance_debtors_summary_history_and_exports(finance_fixture):
    client = finance_fixture["client"]
    admin = finance_fixture["admin"]
    s1 = finance_fixture["s1"]
    s2 = finance_fixture["s2"]
    g1 = finance_fixture["g1"]
    en1 = finance_fixture["en1"]
    cur = finance_fixture["cur"]
    prev = finance_fixture["prev"]
    db = finance_fixture["db"]

    headers = _auth_headers(admin)

    # 1. Debtors list sorted by total_debt desc
    r_debt = client.get("/api/v1/finance/debtors", headers=headers)
    assert r_debt.status_code == 200
    body = r_debt.json()
    assert body["currency"] == "UZS"
    assert body["count"] == 2
    assert body["items"][0]["student_id"] == str(s1.id)
    assert body["items"][0]["total_debt"] == 1500000.0
    assert body["items"][0]["months_unpaid"] == 2
    assert body["items"][1]["student_id"] == str(s2.id)
    assert body["items"][1]["total_debt"] == 800000.0

    # Filter by min_debt & months_overdue
    r_filt = client.get(
        "/api/v1/finance/debtors",
        params={"min_debt": 1000000, "months_overdue": 2},
        headers=headers,
    )
    assert r_filt.status_code == 200
    assert r_filt.json()["count"] == 1
    assert r_filt.json()["items"][0]["student_id"] == str(s1.id)

    # 2. Summary
    r_sum = client.get(
        "/api/v1/finance/summary",
        params={"from": prev, "to": cur},
        headers=headers,
    )
    assert r_sum.status_code == 200
    summary = r_sum.json()
    assert summary["totals"]["expected"] == 3600000.0
    assert summary["totals"]["collected"] == 1300000.0
    assert summary["totals"]["debt"] == 2300000.0
    assert len(summary["by_month"]) == 2
    assert len(summary["by_group"]) == 1
    assert summary["by_group"][0]["group_id"] == str(g1.id)
    assert len(summary["by_teacher"]) == 1
    assert summary["by_teacher"][0]["collected"] == 1300000.0

    # 3. Student history
    r_hist = client.get(f"/api/v1/finance/student/{s1.id}", headers=headers)
    assert r_hist.status_code == 200
    hist = r_hist.json()
    assert hist["totals"]["debt"] == 1500000.0
    assert len(hist["history"]) == 2

    # 4. CSV & XLSX exports
    r_csv = client.get("/api/v1/finance/debtors/export?format=csv", headers=headers)
    assert r_csv.status_code == 200
    assert "Aliyev Anvar" in r_csv.text

    r_xlsx = client.get("/api/v1/finance/debtors/export?format=xlsx", headers=headers)
    assert r_xlsx.status_code == 200
    wb = load_workbook(io.BytesIO(r_xlsx.content))
    ws = wb.active
    assert ws.max_row == 3  # header + 2 debtors

    r_sum_xlsx = client.get(
        "/api/v1/finance/summary/export",
        params={"format": "xlsx", "from": prev, "to": cur},
        headers=headers,
    )
    assert r_sum_xlsx.status_code == 200
    wb_sum = load_workbook(io.BytesIO(r_sum_xlsx.content))
    assert len(wb_sum.sheetnames) == 3

    # 5. Admin update group fee & enrollment billing (audited)
    r_fee = client.patch(
        f"/api/v1/admin/groups/{g1.id}/fee",
        json={"monthly_fee": 1250000},
        headers=headers,
    )
    assert r_fee.status_code == 200
    assert r_fee.json()["monthly_fee"] == 1250000.0

    r_en = client.patch(
        f"/api/v1/admin/enrollments/{en1.id}/billing",
        json={"custom_monthly_fee": 950000, "discount_percent": 15, "billing_end_month": cur},
        headers=headers,
    )
    assert r_en.status_code == 200
    assert r_en.json()["discount_percent"] == 15
    assert any(a.action == "group.fee_update" for a in db.audit_logs)
    assert any(a.action == "enrollment.billing_update" for a in db.audit_logs)
