from __future__ import annotations

import csv
import io
import re
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import AccessOverride, EnrollmentStatus, PaymentSource, PaymentStatus, UserRole
from app.models.group import GroupEnrollment, StudyGroup
from app.models.payment import PaymentSettings, StudentPayment
from app.models.user import User

SHEET_ID_RE = re.compile(r"/spreadsheets/d/([a-zA-Z0-9-_]+)")
GID_RE = re.compile(r"[#&?]gid=(\d+)")

PAID_TOKENS = {
    "paid", "yes", "true", "1", "ok", "done", "+", "✓",
    "ha", "to'langan", "tolangan", "to'ladi", "toladi", "tulangan",
    "оплачено", "оплачен", "да",
}
EXEMPT_TOKENS = {"exempt", "free", "grant", "bepul", "ozod", "льгота"}
PARTIAL_TOKENS = {"partial", "qisman", "частично"}


NEW_STUDENT_GRACE_DAYS = 7


@dataclass(frozen=True)
class PaymentAccessState:
    is_blocked: bool
    billing_month: str
    due_day: int
    payment_status: str
    access_override: str
    days_until_block: int | None
    reason: str | None
    is_in_grace_period: bool = False
    grace_period_ends_at: str | None = None


def current_billing_month(today: date | None = None) -> str:
    d = today or datetime.now(timezone.utc).date()
    return f"{d.year:04d}-{d.month:02d}"


async def get_or_create_payment_settings(db: AsyncSession) -> PaymentSettings:
    settings = await db.get(PaymentSettings, 1)
    if not settings:
        settings = PaymentSettings(id=1, default_due_day=15, auto_block_enabled=True)
        db.add(settings)
        await db.commit()
        await db.refresh(settings)
    return settings


async def evaluate_student_group_access(
    db: AsyncSession,
    student_id: uuid.UUID,
    group_id: uuid.UUID,
    *,
    today: date | None = None,
    now: datetime | None = None,
) -> PaymentAccessState:
    """
    Monthly tuition rule:
      - Wait until `default_due_day` (default 15th of the month).
      - Newly enrolled students automatically get a 7-day grace period from their enrollment date
        (even if they join after the 15th of the month).
      - If student has NOT paid for the current billing month after both the grace period and due_day,
        lessons are blocked.
      - Admin/Super Admin can override per enrollment via `force_unlock` or `force_lock`.
      - When `force_unlock` has an `access_override_until` timestamp that has passed, it is treated
        as no override and normal payment lock rules apply again.
    """
    real_now = datetime.now(timezone.utc)
    if now is not None:
        effective_now = now if now.tzinfo else now.replace(tzinfo=timezone.utc)
        d = today or effective_now.date()
    elif today is not None:
        d = today
        effective_now = (
            real_now
            if today == real_now.date()
            else datetime(today.year, today.month, today.day, 12, 0, tzinfo=timezone.utc)
        )
    else:
        effective_now = real_now
        d = real_now.date()

    month = current_billing_month(d)
    settings = await get_or_create_payment_settings(db)

    enrollment = await db.scalar(
        select(GroupEnrollment).where(
            GroupEnrollment.group_id == group_id,
            GroupEnrollment.student_id == student_id,
            GroupEnrollment.status == EnrollmentStatus.ACTIVE,
        )
    )
    override = enrollment.access_override if enrollment else AccessOverride.AUTO
    override_until = getattr(enrollment, "access_override_until", None) if enrollment else None
    if override == AccessOverride.FORCE_UNLOCK and override_until is not None:
        if override_until.tzinfo is None:
            override_until = override_until.replace(tzinfo=timezone.utc)
        if effective_now >= override_until:
            override = AccessOverride.AUTO

    # Look up specific group payment first, else student-wide payment for current month
    payments = (
        await db.scalars(
            select(StudentPayment).where(
                StudentPayment.student_id == student_id,
                StudentPayment.billing_month == month,
                or_(StudentPayment.group_id == group_id, StudentPayment.group_id.is_(None)),
            )
        )
    ).all()

    chosen = next((p for p in payments if p.group_id == group_id), None) or (
        payments[0] if payments else None
    )
    pay_status = chosen.status if chosen else PaymentStatus.UNPAID

    if override == AccessOverride.FORCE_UNLOCK:
        return PaymentAccessState(
            is_blocked=False,
            billing_month=month,
            due_day=settings.default_due_day,
            payment_status=pay_status.value,
            access_override=override.value,
            days_until_block=None,
            reason=None,
        )

    if override == AccessOverride.FORCE_LOCK:
        return PaymentAccessState(
            is_blocked=True,
            billing_month=month,
            due_day=settings.default_due_day,
            payment_status=pay_status.value,
            access_override=override.value,
            days_until_block=0,
            reason="Darsliklar administrator tomonidan bloklangan. Iltimos, ma'muriyat bilan bog'laning.",
        )

    if pay_status in {PaymentStatus.PAID, PaymentStatus.EXEMPT}:
        return PaymentAccessState(
            is_blocked=False,
            billing_month=month,
            due_day=settings.default_due_day,
            payment_status=pay_status.value,
            access_override=override.value,
            days_until_block=None,
            reason=None,
        )

    # New student 7-day grace period from their enrollment date
    if enrollment and enrollment.enrolled_at:
        enrolled_date = (
            enrollment.enrolled_at.date()
            if isinstance(enrollment.enrolled_at, datetime)
            else enrollment.enrolled_at
        )
        grace_ends_date = enrolled_date + timedelta(days=NEW_STUDENT_GRACE_DAYS)
        if d < grace_ends_date:
            grace_days_left = (grace_ends_date - d).days
            return PaymentAccessState(
                is_blocked=False,
                billing_month=month,
                due_day=settings.default_due_day,
                payment_status=pay_status.value,
                access_override=override.value,
                days_until_block=grace_days_left,
                reason=None,
                is_in_grace_period=True,
                grace_period_ends_at=grace_ends_date.isoformat(),
            )

    if settings.auto_block_enabled and d.day > settings.default_due_day:
        return PaymentAccessState(
            is_blocked=True,
            billing_month=month,
            due_day=settings.default_due_day,
            payment_status=pay_status.value,
            access_override=override.value,
            days_until_block=0,
            reason=(
                f"{month} oyi uchun to'lov {settings.default_due_day}-sanagacha amalga oshirilmagani sababli "
                f"darsliklar va topshiriqlar vaqtincha bloklandi."
            ),
        )

    days_left = max(0, settings.default_due_day - d.day)
    return PaymentAccessState(
        is_blocked=False,
        billing_month=month,
        due_day=settings.default_due_day,
        payment_status=pay_status.value,
        access_override=override.value,
        days_until_block=days_left,
        reason=None,
    )


def convert_google_sheet_to_csv_url(sheet_url: str) -> str:
    url = sheet_url.strip()
    if "output=csv" in url or "format=csv" in url:
        return url
    match = SHEET_ID_RE.search(url)
    if not match:
        raise ValueError("Invalid Google Sheets URL. Expected https://docs.google.com/spreadsheets/d/<ID>/...")
    sheet_id = match.group(1)
    gid_match = GID_RE.search(url)
    gid = gid_match.group(1) if gid_match else "0"
    return f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"


def parse_payment_status_cell(raw: str | None) -> PaymentStatus:
    token = (raw or "").strip().lower()
    if token in PAID_TOKENS:
        return PaymentStatus.PAID
    if token in EXEMPT_TOKENS:
        return PaymentStatus.EXEMPT
    if token in PARTIAL_TOKENS:
        return PaymentStatus.PARTIAL
    return PaymentStatus.UNPAID


async def fetch_google_sheet_csv(sheet_url: str) -> str:
    csv_url = convert_google_sheet_to_csv_url(sheet_url)
    async with httpx.AsyncClient(follow_redirects=True, timeout=20.0) as client:
        resp = await client.get(csv_url)
        if resp.status_code != 200:
            raise ValueError(
                f"Google Sheets qaytarish kodi: {resp.status_code}. "
                "Jadval 'Anyone with the link can view' qilib ochilganini tekshiring."
            )
        text = resp.text
        if "<html" in text[:300].lower():
            raise ValueError(
                "Google Sheets HTML sahifa qaytardi (login talab qilinyapti). "
                "Jadvalni 'Anyone with the link (Viewer)' qilib ulashing yoki Webga CSV qilib publish qiling."
            )
        return text


async def sync_payments_from_csv(
    db: AsyncSession,
    csv_text: str,
    settings: PaymentSettings,
    *,
    default_month: str | None = None,
    admin_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    target_default_month = default_month or current_billing_month()
    reader = csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff")))
    if not reader.fieldnames:
        raise ValueError("CSV faylda sarlavha ustunlari topilmadi.")

    # Case-insensitive header mapping
    header_map = {h.strip().lower(): h for h in reader.fieldnames if h}
    email_col = header_map.get(settings.email_column.strip().lower())
    status_col = header_map.get(settings.status_column.strip().lower())
    month_col = header_map.get(settings.month_column.strip().lower())
    amount_col = header_map.get(settings.amount_column.strip().lower())
    group_col = header_map.get(settings.group_code_column.strip().lower())

    if not email_col or not status_col:
        raise ValueError(
            f"Kerakli ustunlar topilmadi. Kutilgan: '{settings.email_column}' va '{settings.status_column}'. "
            f"Topilgan ustunlar: {', '.join(reader.fieldnames)}"
        )

    students = (await db.scalars(select(User).where(User.role == UserRole.STUDENT))).all()
    student_by_email = {u.email.lower(): u for u in students}

    groups = (await db.scalars(select(StudyGroup))).all()
    group_by_code = {g.code.lower(): g for g in groups}

    synced = 0
    paid_count = 0
    unpaid_count = 0
    unmatched_emails: list[str] = []
    now = datetime.now(timezone.utc)

    for row in reader:
        raw_email = (row.get(email_col) or "").strip().lower()
        if not raw_email:
            continue
        student = student_by_email.get(raw_email)
        if not student:
            unmatched_emails.append(raw_email)
            continue

        pay_status = parse_payment_status_cell(row.get(status_col))
        raw_month = (row.get(month_col) or "").strip() if month_col else ""
        billing_month = raw_month if re.match(r"^\d{4}-\d{2}$", raw_month) else target_default_month

        group_id: uuid.UUID | None = None
        if group_col:
            code = (row.get(group_col) or "").strip().lower()
            if code and code in group_by_code:
                group_id = group_by_code[code].id

        amount_paid: Decimal | None = None
        if amount_col:
            raw_amt = re.sub(r"[^\d.,-]", "", (row.get(amount_col) or "")).replace(",", ".")
            if raw_amt:
                try:
                    amount_paid = Decimal(raw_amt)
                except InvalidOperation:
                    amount_paid = None

        existing = await db.scalar(
            select(StudentPayment).where(
                StudentPayment.student_id == student.id,
                StudentPayment.billing_month == billing_month,
                StudentPayment.group_id == group_id if group_id else StudentPayment.group_id.is_(None),
            )
        )
        if not existing:
            existing = StudentPayment(
                student_id=student.id,
                group_id=group_id,
                billing_month=billing_month,
            )
            db.add(existing)

        existing.status = pay_status
        existing.amount_paid = amount_paid
        existing.source = PaymentSource.GOOGLE_SHEETS
        existing.updated_by_id = admin_id
        if pay_status == PaymentStatus.PAID and not existing.paid_at:
            existing.paid_at = now
        elif pay_status == PaymentStatus.UNPAID:
            existing.paid_at = None

        synced += 1
        if pay_status in {PaymentStatus.PAID, PaymentStatus.EXEMPT}:
            paid_count += 1
        else:
            unpaid_count += 1

    summary = {
        "billing_month_default": target_default_month,
        "synced_rows": synced,
        "paid_or_exempt": paid_count,
        "unpaid_or_partial": unpaid_count,
        "unmatched_emails": unmatched_emails[:25],
    }
    settings.last_synced_at = now
    settings.last_sync_summary = summary
    await db.commit()
    return summary
