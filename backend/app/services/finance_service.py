from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Iterable

from app.models.center import StudentRequest
from app.models.enums import EnrollmentStatus, PaymentStatus
from app.models.group import GroupEnrollment, StudyGroup
from app.models.payment import StudentPayment

ZERO = Decimal("0.00")


def current_month_str(today: date | None = None) -> str:
    d = today or datetime.now(timezone.utc).date()
    return f"{d.year:04d}-{d.month:02d}"


def shift_month(ym: str, delta_months: int) -> str:
    y, m = int(ym[:4]), int(ym[5:7])
    total = (y * 12 + (m - 1)) + delta_months
    ny, nm = divmod(total, 12)
    return f"{ny:04d}-{nm + 1:02d}"


def iter_months(start_ym: str, end_ym: str) -> list[str]:
    """Inclusive list of YYYY-MM strings from start_ym to end_ym."""
    if not start_ym or not end_ym or start_ym > end_ym:
        return []
    months: list[str] = []
    cur = start_ym
    while cur <= end_ym:
        months.append(cur)
        cur = shift_month(cur, 1)
    return months


def _months_covered_by_freeze(req: StudentRequest) -> set[str]:
    """Extracts YYYY-MM month keys frozen by an approved 'freeze' StudentRequest."""
    if req.request_type != "freeze" or req.status != "approved":
        return set()
    start_d: date | None = req.desired_date
    if start_d is None and req.reviewed_at is not None:
        start_d = req.reviewed_at.date()
    if start_d is None and req.created_at is not None:
        start_d = req.created_at.date()
    if start_d is None:
        return set()

    if req.extra_days is not None and req.extra_days > 0:
        end_d = start_d + timedelta(days=req.extra_days - 1)
    else:
        end_d = start_d

    start_ym = f"{start_d.year:04d}-{start_d.month:02d}"
    end_ym = f"{end_d.year:04d}-{end_d.month:02d}"
    return set(iter_months(start_ym, end_ym))


def extract_frozen_months(
    requests: Iterable[StudentRequest],
    *,
    student_id: uuid.UUID,
    group_id: uuid.UUID,
) -> set[str]:
    frozen: set[str] = set()
    for req in requests:
        if req.student_id != student_id:
            continue
        if req.group_id is not None and req.group_id != group_id:
            continue
        frozen.update(_months_covered_by_freeze(req))
    return frozen


@dataclass(frozen=True)
class MonthFinanceItem:
    month: str
    group_id: uuid.UUID
    group_name: str
    base_fee: Decimal
    discount_percent: int
    expected: Decimal
    paid: Decimal
    debt: Decimal
    credit: Decimal
    payment_status: str
    is_exempt: bool
    is_frozen: bool
    paid_at: datetime | None


@dataclass(frozen=True)
class EnrollmentFinanceLedger:
    enrollment_id: uuid.UUID
    student_id: uuid.UUID
    group_id: uuid.UUID
    group_name: str
    effective_monthly_fee: Decimal
    discount_percent: int
    billing_start_month: str | None
    billing_end_month: str | None
    months: list[MonthFinanceItem]
    total_expected: Decimal
    total_paid: Decimal
    total_debt: Decimal
    total_credit: Decimal
    months_unpaid: int
    unpaid_months: list[str]
    last_payment_date: datetime | None


def compute_enrollment_finance(
    enrollment: GroupEnrollment,
    group: StudyGroup,
    payments: Iterable[StudentPayment],
    freeze_requests: Iterable[StudentRequest] = (),
    *,
    as_of_month: str | None = None,
    from_month: str | None = None,
    to_month: str | None = None,
) -> EnrollmentFinanceLedger:
    """
    Single source of truth for tuition expectation, payments, debt, and overpayment credit:
      - expected(month) = fee * (1 - discount/100) for every month in [billing_start_month, end_month]
      - fee = enrollment.custom_monthly_fee if set else group.monthly_fee
      - Months with payment status EXEMPT or covered by an approved 'freeze' request expect 0.
      - paid(month) = StudentPayment.amount_paid for (student, group, month) (fallback group_id=None).
      - debt(month) = max(0, expected - paid); never negative per month.
      - credit(month) = max(0, paid - expected); overpayment shown separately as credit.
    """
    current_ym = as_of_month or current_month_str()

    # Determine effective billing window
    start_ym = enrollment.billing_start_month
    if not start_ym and enrollment.enrolled_at is not None:
        ed = enrollment.enrolled_at.date() if isinstance(enrollment.enrolled_at, datetime) else enrollment.enrolled_at
        start_ym = f"{ed.year:04d}-{ed.month:02d}"

    raw_end_ym: str | None = enrollment.billing_end_month
    if raw_end_ym is not None:
        end_ym = min(raw_end_ym, current_ym)
    elif enrollment.status == EnrollmentStatus.ACTIVE:
        end_ym = current_ym
    else:
        end_ym = None

    # Effective monthly fee & discount
    base_fee_raw = (
        enrollment.custom_monthly_fee
        if enrollment.custom_monthly_fee is not None
        else group.monthly_fee
    )
    base_fee = Decimal(str(base_fee_raw)).quantize(Decimal("0.01")) if base_fee_raw is not None and base_fee_raw > 0 else ZERO
    discount = max(0, min(100, int(enrollment.discount_percent or 0)))
    discounted_fee = (base_fee * Decimal(100 - discount) / Decimal(100)).quantize(Decimal("0.01"))

    # Index payments for this student + group (specific group record takes precedence over student-wide)
    group_pay: dict[str, StudentPayment] = {}
    wide_pay: dict[str, StudentPayment] = {}
    last_payment_date: datetime | None = None
    for p in payments:
        if p.student_id != enrollment.student_id:
            continue
        if p.group_id == enrollment.group_id:
            group_pay[p.billing_month] = p
        elif p.group_id is None:
            wide_pay[p.billing_month] = p
        else:
            continue
        if p.amount_paid and p.amount_paid > 0:
            candidate_dt = p.paid_at or getattr(p, "updated_at", None) or getattr(p, "created_at", None)
            if candidate_dt is not None and (last_payment_date is None or candidate_dt > last_payment_date):
                last_payment_date = candidate_dt

    frozen_months = extract_frozen_months(
        freeze_requests,
        student_id=enrollment.student_id,
        group_id=enrollment.group_id,
    )

    if not start_ym or not end_ym:
        billed_months: list[str] = []
    else:
        effective_start = max(start_ym, from_month) if from_month else start_ym
        effective_end = min(end_ym, to_month) if to_month else end_ym
        billed_months = iter_months(effective_start, effective_end)

    items: list[MonthFinanceItem] = []
    total_expected = ZERO
    total_paid = ZERO
    total_debt = ZERO
    total_credit = ZERO
    unpaid_months: list[str] = []

    for ym in billed_months:
        payment = group_pay.get(ym) or wide_pay.get(ym)
        pay_status = payment.status if payment else PaymentStatus.UNPAID
        is_exempt = pay_status == PaymentStatus.EXEMPT
        is_frozen = ym in frozen_months

        expected = ZERO if (is_exempt or is_frozen) else discounted_fee
        paid = (
            Decimal(str(payment.amount_paid)).quantize(Decimal("0.01"))
            if (payment and payment.amount_paid is not None and payment.amount_paid > 0)
            else ZERO
        )
        debt = max(ZERO, expected - paid)
        credit = max(ZERO, paid - expected)

        total_expected += expected
        total_paid += paid
        total_debt += debt
        total_credit += credit
        if debt > ZERO:
            unpaid_months.append(ym)

        items.append(
            MonthFinanceItem(
                month=ym,
                group_id=enrollment.group_id,
                group_name=group.name,
                base_fee=base_fee,
                discount_percent=discount,
                expected=expected,
                paid=paid,
                debt=debt,
                credit=credit,
                payment_status=pay_status.value,
                is_exempt=is_exempt,
                is_frozen=is_frozen,
                paid_at=payment.paid_at if payment else None,
            )
        )

    return EnrollmentFinanceLedger(
        enrollment_id=enrollment.id,
        student_id=enrollment.student_id,
        group_id=enrollment.group_id,
        group_name=group.name,
        effective_monthly_fee=discounted_fee,
        discount_percent=discount,
        billing_start_month=start_ym,
        billing_end_month=enrollment.billing_end_month,
        months=items,
        total_expected=total_expected,
        total_paid=total_paid,
        total_debt=total_debt,
        total_credit=total_credit,
        months_unpaid=len(unpaid_months),
        unpaid_months=unpaid_months,
        last_payment_date=last_payment_date,
    )


def calc_collection_rate_pct(expected: Decimal, collected: Decimal) -> float:
    if expected <= ZERO:
        return 0.0
    return round(float((collected / expected) * Decimal("100")), 1)
