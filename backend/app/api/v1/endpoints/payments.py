from __future__ import annotations

import logging
import secrets
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile, status
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import get_current_user, require_roles
from app.core.sanitize import safe_download_filename, sanitize_text, validate_http_url
from app.core.storage import get_storage_provider, stream_and_save_upload
from app.models.enums import (
    AccessOverride,
    EnrollmentStatus,
    MaterialType,
    PaymentSource,
    PaymentStatus,
    ReceiptReviewStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, StudyGroup
from app.models.lesson import MediaAsset
from app.models.payment import PaymentSubmission, StudentPayment
from app.models.user import User
from app.services.audit_service import audit, role_label_uz
from app.services.crm_import_service import (
    crm_sync_lock,
    fetch_google_sheet_xlsx,
    import_full_crm_workbook,
)
from app.services.payment_service import (
    current_billing_month,
    evaluate_student_group_access,
    fetch_google_sheet_csv,
    get_or_create_payment_settings,
    parse_payment_status_cell,
    sync_payments_from_csv,
)

router = APIRouter(tags=["Payments, Receipts & Blocking"])
webhook_logger = logging.getLogger("lms.payments.webhook")

MAX_WEBHOOK_BODY_BYTES = 16 * 1024  # 16 KB
MAX_CSV_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB


class PaymentSettingsUpdate(BaseModel):
    default_due_day: int = Field(ge=1, le=28, default=15)
    auto_block_enabled: bool = True
    google_sheet_url: str | None = None
    email_column: str = "email"
    status_column: str = "status"
    month_column: str = "month"
    amount_column: str = "amount"
    group_code_column: str = "group_code"
    payment_instructions: str | None = None
    payment_link: str | None = None
    webhook_secret: str | None = None
    auto_sync_enabled: bool = False
    auto_sync_interval_minutes: int = Field(default=5, ge=1, le=1440)


class UpsertPaymentRequest(BaseModel):
    student_id: uuid.UUID
    group_id: uuid.UUID | None = None
    billing_month: str = Field(pattern=r"^\d{4}-\d{2}$")
    status: PaymentStatus
    amount_paid: Decimal | None = None
    notes: str | None = None


class AccessOverrideRequest(BaseModel):
    access_override: AccessOverride


class GoogleSheetSyncRequest(BaseModel):
    sheet_url: str | None = None
    default_month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")


class FullCrmSheetSyncRequest(BaseModel):
    sheet_url: str | None = None
    import_attendance: bool = True
    import_payments: bool = True


class ReviewReceiptRequest(BaseModel):
    action: Literal["approve", "reject"]
    review_note: str | None = None


class PaymentWebhookRequest(BaseModel):
    student_email: str
    group_code: str | None = None
    billing_month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    amount: Decimal | None = None
    status: str = "paid"
    reference_id: str | None = None


# -------------------- ADMIN & SUPER ADMIN ENDPOINTS --------------------

@router.get(
    "/admin/payments/settings",
    dependencies=[Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN))],
)
async def get_payment_settings(db: AsyncSession = Depends(get_db)):
    s = await get_or_create_payment_settings(db)
    if not s.webhook_secret:
        s.webhook_secret = secrets.token_urlsafe(24)
        await db.commit()
    return {
        "default_due_day": s.default_due_day,
        "auto_block_enabled": s.auto_block_enabled,
        "google_sheet_url": s.google_sheet_url,
        "email_column": s.email_column,
        "status_column": s.status_column,
        "month_column": s.month_column,
        "amount_column": s.amount_column,
        "group_code_column": s.group_code_column,
        "payment_instructions": s.payment_instructions,
        "payment_link": s.payment_link,
        "webhook_secret": s.webhook_secret,
        "auto_sync_enabled": s.auto_sync_enabled,
        "auto_sync_interval_minutes": s.auto_sync_interval_minutes,
        "last_sync_error": s.last_sync_error,
        "last_synced_at": s.last_synced_at,
        "last_sync_summary": s.last_sync_summary,
    }


@router.put(
    "/admin/payments/settings",
)
async def update_payment_settings(
    body: PaymentSettingsUpdate,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    try:
        safe_sheet_url = validate_http_url(body.google_sheet_url, field_name="Google Sheet URL")
        safe_pay_link = validate_http_url(body.payment_link, field_name="Payment link")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    s = await get_or_create_payment_settings(db)
    data = body.model_dump()
    data["google_sheet_url"] = safe_sheet_url
    data["payment_link"] = safe_pay_link
    data["payment_instructions"] = sanitize_text(body.payment_instructions, max_length=2000)

    changes: dict[str, dict[str, object]] = {}
    for field, value in data.items():
        if field == "webhook_secret" and not value:
            continue
        old_val = getattr(s, field, None)
        if old_val != value:
            changes[field] = {"old": old_val, "new": value}
        setattr(s, field, value)

    if changes:
        await audit(
            db,
            actor,
            "payment.settings_update",
            ("payment_settings", s.id),
            f"{role_label_uz(actor.role)} {actor.full_name} to'lov sozlamalarini yangiladi",
            changes=changes,
            request=request,
        )
    await db.commit()
    return {"status": "updated", **data}


@router.get(
    "/admin/payments/overview",
    dependencies=[Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN))],
)
async def payments_overview(
    month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
    db: AsyncSession = Depends(get_db),
):
    billing_month = month or current_billing_month()
    stmt = (
        select(GroupEnrollment)
        .options(selectinload(GroupEnrollment.student), selectinload(GroupEnrollment.group))
        .where(GroupEnrollment.status == EnrollmentStatus.ACTIVE)
        .order_by(GroupEnrollment.enrolled_at.desc())
    )
    enrollments = (await db.scalars(stmt)).all()

    payments = (
        await db.scalars(select(StudentPayment).where(StudentPayment.billing_month == billing_month))
    ).all()

    results = []
    for en in enrollments:
        matched = next(
            (p for p in payments if p.student_id == en.student_id and p.group_id == en.group_id),
            None,
        ) or next(
            (p for p in payments if p.student_id == en.student_id and p.group_id is None),
            None,
        )
        live_access = await evaluate_student_group_access(db, en.student_id, en.group_id)
        results.append({
            "enrollment_id": en.id,
            "student_id": en.student_id,
            "student_name": en.student.full_name,
            "student_email": en.student.email,
            "group_id": en.group_id,
            "group_name": en.group.name,
            "group_code": en.group.code,
            "billing_month": billing_month,
            "payment_status": matched.status.value if matched else PaymentStatus.UNPAID.value,
            "amount_paid": matched.amount_paid if matched else None,
            "source": matched.source.value if matched else None,
            "paid_at": matched.paid_at if matched else None,
            "access_override": en.access_override.value,
            "is_currently_blocked": live_access.is_blocked,
        })

    return {"billing_month": billing_month, "items": results}


@router.put("/admin/payments/record")
async def upsert_student_payment(
    body: UpsertPaymentRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(StudentPayment).where(
        StudentPayment.student_id == body.student_id,
        StudentPayment.billing_month == body.billing_month,
        StudentPayment.group_id == body.group_id
        if body.group_id
        else StudentPayment.group_id.is_(None),
    )
    record = await db.scalar(stmt)
    old_status = record.status.value if record and record.status else None
    old_amount = record.amount_paid if record else None
    if not record:
        record = StudentPayment(
            student_id=body.student_id,
            group_id=body.group_id,
            billing_month=body.billing_month,
        )
        db.add(record)

    record.status = body.status
    record.amount_paid = body.amount_paid
    record.notes = body.notes
    record.source = PaymentSource.MANUAL
    record.updated_by_id = actor.id
    if body.status == PaymentStatus.PAID:
        record.paid_at = datetime.now(timezone.utc)
    elif body.status == PaymentStatus.UNPAID:
        record.paid_at = None

    await db.flush()
    student = await db.get(User, body.student_id)
    student_label = student.full_name if student else str(body.student_id)
    await audit(
        db,
        actor,
        "payment.update",
        ("student_payment", record.id),
        f"{role_label_uz(actor.role)} {actor.full_name} {student_label} ning {body.billing_month} oyi to'lovini {old_status or 'yoq'} dan {body.status.value} ga o'zgartirdi",
        changes={
            "status": {"old": old_status, "new": body.status.value},
            "amount_paid": {"old": old_amount, "new": body.amount_paid},
            "billing_month": {"old": None, "new": body.billing_month},
        },
        request=request,
    )
    await db.commit()
    return {"id": record.id, "status": record.status, "billing_month": record.billing_month}


@router.patch("/admin/payments/enrollments/{enrollment_id}/access-override")
async def set_enrollment_access_override(
    enrollment_id: uuid.UUID,
    body: AccessOverrideRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    enrollment = await db.get(GroupEnrollment, enrollment_id)
    if not enrollment:
        raise HTTPException(status_code=404, detail="Enrollment not found")
    old_override = enrollment.access_override.value if enrollment.access_override else None
    old_until = enrollment.access_override_until
    enrollment.access_override = body.access_override
    enrollment.access_override_until = None
    await audit(
        db,
        actor,
        "enrollment.access_override",
        ("group_enrollment", enrollment.id),
        f"{role_label_uz(actor.role)} {actor.full_name} darsga kirish ruxsatini {old_override} dan {body.access_override.value} ga o'zgartirdi",
        changes={
            "access_override": {"old": old_override, "new": body.access_override.value},
            "access_override_until": {"old": old_until, "new": None},
        },
        request=request,
    )
    await db.commit()
    return {"enrollment_id": enrollment.id, "access_override": enrollment.access_override}


@router.post("/admin/payments/sync-crm-sheet")
async def sync_full_crm_from_google_sheet(
    body: FullCrmSheetSyncRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """Imports all CRM tabs (Fanlar, Levellar, Oqituvchilar, Oquvchilar, Guruhlar, Raspisaniya, Davomat, Tolovlar)."""
    settings = await get_or_create_payment_settings(db)
    raw_url = (body.sheet_url or settings.google_sheet_url or "").strip()
    try:
        target_url = validate_http_url(raw_url, field_name="Google Sheet URL")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not target_url:
        raise HTTPException(status_code=400, detail="Google Sheet URL kiritilmagan.")

    settings.google_sheet_url = target_url
    try:
        async with crm_sync_lock:
            xlsx_bytes = await fetch_google_sheet_xlsx(target_url)
            result = await import_full_crm_workbook(
                db,
                xlsx_bytes,
                admin_id=actor.id,
                import_attendance=body.import_attendance,
                import_payments=body.import_payments,
            )
            counts_only = dict(result.get("counts") or {}) if isinstance(result, dict) else {}
            await audit(
                db,
                actor,
                "crm.import",
                ("crm_sync", None),
                f"{role_label_uz(actor.role)} {actor.full_name} Google Sheets CRM importini bajardi",
                changes={"counts": {"old": None, "new": counts_only}},
                request=request,
            )
            await db.commit()
            return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"CRM Google Sheet import xatosi: {exc}") from exc


@router.post("/admin/payments/sync-google-sheet")
async def sync_from_google_sheet(
    body: GoogleSheetSyncRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    settings = await get_or_create_payment_settings(db)
    target_url = (body.sheet_url or settings.google_sheet_url or "").strip()
    if not target_url:
        raise HTTPException(status_code=400, detail="Google Sheet URL kiritilmagan.")

    if body.sheet_url and body.sheet_url != settings.google_sheet_url:
        settings.google_sheet_url = body.sheet_url

    try:
        csv_text = await fetch_google_sheet_csv(target_url)
        summary = await sync_payments_from_csv(
            db,
            csv_text,
            settings,
            default_month=body.default_month,
            admin_id=actor.id,
        )
        await audit(
            db,
            actor,
            "payment.google_sheets_sync",
            ("payment_sync", None),
            f"{role_label_uz(actor.role)} {actor.full_name} Google Sheets to'lovlarini sinxronizatsiya qildi ({summary.get('synced_rows', 0)} qator)",
            changes={
                "synced_rows": {"old": None, "new": summary.get("synced_rows", 0)},
                "paid_or_exempt": {"old": None, "new": summary.get("paid_or_exempt", 0)},
                "unpaid_or_partial": {"old": None, "new": summary.get("unpaid_or_partial", 0)},
            },
            request=request,
        )
        await db.commit()
        return summary
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Google Sheets bilan bog'lanib bo'lmadi: {exc}") from exc


@router.post("/admin/payments/import-csv")
async def import_payments_csv(
    request: Request,
    default_month: str | None = Query(default=None, pattern=r"^\d{4}-\d{2}$"),
    file: UploadFile = File(...),
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    settings = await get_or_create_payment_settings(db)
    chunks = bytearray()
    while True:
        chunk = await file.read(256 * 1024)
        if not chunk:
            break
        chunks.extend(chunk)
        if len(chunks) > MAX_CSV_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="CSV file too large (max 5 MB)")
    raw = bytes(chunks)
    try:
        csv_text = raw.decode("utf-8-sig")
        summary = await sync_payments_from_csv(
            db,
            csv_text,
            settings,
            default_month=default_month,
            admin_id=actor.id,
        )
        await audit(
            db,
            actor,
            "payment.csv_import",
            ("payment_sync", None),
            f"{role_label_uz(actor.role)} {actor.full_name} CSV orqali to'lovlarni import qildi ({summary.get('synced_rows', 0)} qator)",
            changes={
                "synced_rows": {"old": None, "new": summary.get("synced_rows", 0)},
                "paid_or_exempt": {"old": None, "new": summary.get("paid_or_exempt", 0)},
                "unpaid_or_partial": {"old": None, "new": summary.get("unpaid_or_partial", 0)},
            },
            request=request,
        )
        await db.commit()
        return summary
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get(
    "/admin/payments/receipts",
    dependencies=[Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN))],
)
async def list_payment_receipts(
    review_status: ReceiptReviewStatus | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(PaymentSubmission)
        .options(
            selectinload(PaymentSubmission.student),
            selectinload(PaymentSubmission.group),
            selectinload(PaymentSubmission.receipt_asset),
        )
        .order_by(PaymentSubmission.created_at.desc())
    )
    if review_status:
        stmt = stmt.where(PaymentSubmission.review_status == review_status)
    rows = (await db.scalars(stmt)).all()
    return [
        {
            "id": r.id,
            "student_id": r.student_id,
            "student_name": r.student.full_name,
            "student_email": r.student.email,
            "group_id": r.group_id,
            "group_name": r.group.name if r.group else "Barcha guruhlar",
            "billing_month": r.billing_month,
            "amount": r.amount,
            "payment_method": r.payment_method,
            "reference_id": r.reference_id,
            "student_note": r.student_note,
            "has_file": r.receipt_asset_id is not None,
            "filename": r.receipt_asset.original_filename if r.receipt_asset else None,
            "mime_type": r.receipt_asset.mime_type if r.receipt_asset else None,
            "review_status": r.review_status.value,
            "review_note": r.review_note,
            "created_at": r.created_at,
            "reviewed_at": r.reviewed_at,
        }
        for r in rows
    ]


@router.get("/payments/receipts/{receipt_id}/file")
async def get_receipt_file(
    receipt_id: uuid.UUID,
    range_header: str | None = Header(default=None, alias="Range"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(PaymentSubmission)
        .options(selectinload(PaymentSubmission.receipt_asset))
        .where(PaymentSubmission.id == receipt_id)
    )
    sub = await db.scalar(stmt)
    if not sub or not sub.receipt_asset:
        raise HTTPException(status_code=404, detail="Receipt file not found")
    if current_user.role not in {UserRole.SUPER_ADMIN, UserRole.ADMIN} and sub.student_id != current_user.id:
        raise HTTPException(status_code=403, detail="Access denied")

    storage = get_storage_provider()
    safe_name = safe_download_filename(sub.receipt_asset.original_filename, fallback="receipt")
    return storage.build_download_response(
        sub.receipt_asset.storage_key,
        media_type=sub.receipt_asset.mime_type,
        headers={
            "Content-Disposition": f'inline; filename="{safe_name}"',
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "X-Content-Type-Options": "nosniff",
        },
        range_header=range_header,
    )


@router.post("/admin/payments/receipts/{receipt_id}/review")
async def review_payment_receipt(
    receipt_id: uuid.UUID,
    body: ReviewReceiptRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    sub = await db.get(PaymentSubmission, receipt_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Payment receipt not found")

    old_review_status = sub.review_status.value if sub.review_status else None
    now = datetime.now(timezone.utc)
    sub.reviewed_by_id = actor.id
    sub.reviewed_at = now
    sub.review_note = sanitize_text(body.review_note, max_length=500)

    if body.action == "approve":
        sub.review_status = ReceiptReviewStatus.APPROVED
        # Automatically mark student's monthly tuition as PAID & unlock lessons!
        stmt = select(StudentPayment).where(
            StudentPayment.student_id == sub.student_id,
            StudentPayment.billing_month == sub.billing_month,
            StudentPayment.group_id == sub.group_id
            if sub.group_id
            else StudentPayment.group_id.is_(None),
        )
        pay = await db.scalar(stmt)
        if not pay:
            pay = StudentPayment(
                student_id=sub.student_id,
                group_id=sub.group_id,
                billing_month=sub.billing_month,
            )
            db.add(pay)
        pay.status = PaymentStatus.PAID
        pay.amount_paid = sub.amount
        pay.paid_at = now
        pay.source = PaymentSource.RECEIPT
        pay.notes = f"Receipt #{str(sub.id)[:8]} ({sub.payment_method})"
        pay.updated_by_id = actor.id
    else:
        sub.review_status = ReceiptReviewStatus.REJECTED

    rec_action = "payment.receipt_approve" if body.action == "approve" else "payment.receipt_reject"
    rec_verb = "tasdiqladi" if body.action == "approve" else "rad etdi"
    student = await db.get(User, sub.student_id)
    student_label = student.full_name if student else str(sub.student_id)
    await audit(
        db,
        actor,
        rec_action,
        ("payment_submission", sub.id),
        f"{role_label_uz(actor.role)} {actor.full_name} {student_label} ning {sub.billing_month} oyi to'lov chekini {rec_verb}",
        changes={
            "review_status": {"old": old_review_status, "new": sub.review_status.value},
            "amount": {"old": None, "new": sub.amount},
            "billing_month": {"old": None, "new": sub.billing_month},
            "review_note": {"old": None, "new": sub.review_note},
        },
        request=request,
    )
    await db.commit()
    return {"id": sub.id, "review_status": sub.review_status.value}


# -------------------- STUDENT PAYMENT RECEIPT ENDPOINTS --------------------

@router.get("/student/payment-info")
async def get_student_payment_info(
    student: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    s = await get_or_create_payment_settings(db)
    stmt = (
        select(PaymentSubmission)
        .options(selectinload(PaymentSubmission.group))
        .where(PaymentSubmission.student_id == student.id)
        .order_by(PaymentSubmission.created_at.desc())
        .limit(20)
    )
    receipts = (await db.scalars(stmt)).all()
    return {
        "default_due_day": s.default_due_day,
        "current_month": current_billing_month(),
        "payment_instructions": s.payment_instructions,
        "payment_link": s.payment_link,
        "receipts": [
            {
                "id": r.id,
                "group_name": r.group.name if r.group else "Barcha guruhlar",
                "billing_month": r.billing_month,
                "amount": r.amount,
                "payment_method": r.payment_method,
                "review_status": r.review_status.value,
                "review_note": r.review_note,
                "created_at": r.created_at,
            }
            for r in receipts
        ],
    }


@router.post("/student/payment-receipts", status_code=status.HTTP_201_CREATED)
async def submit_student_payment_receipt(
    billing_month: str = Form(..., pattern=r"^\d{4}-\d{2}$"),
    amount: Decimal = Form(...),
    payment_method: str = Form("card_transfer"),
    group_id: str | None = Form(default=None),
    reference_id: str | None = Form(default=None),
    student_note: str | None = Form(default=None),
    receipt_file: UploadFile | None = File(default=None),
    student: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    parsed_group_id: uuid.UUID | None = uuid.UUID(group_id) if group_id else None
    asset_id: uuid.UUID | None = None

    if receipt_file and receipt_file.filename:
        storage = get_storage_provider()
        stored = await stream_and_save_upload(
            receipt_file,
            storage,
            f"receipts/{billing_month}/{student.id}",
            allowed_types={MaterialType.IMAGE, MaterialType.PDF},
        )
        asset = MediaAsset(
            uploaded_by_id=student.id,
            storage_backend=storage.backend,
            storage_key=stored.storage_key,
            original_filename=receipt_file.filename,
            mime_type=stored.mime_type,
            file_extension=stored.extension,
            size_bytes=stored.size_bytes,
            sha256_checksum=stored.sha256_checksum,
        )
        db.add(asset)
        await db.flush()
        asset_id = asset.id

    sub = PaymentSubmission(
        student_id=student.id,
        group_id=parsed_group_id,
        billing_month=billing_month,
        amount=amount,
        payment_method=sanitize_text(payment_method, max_length=60) or "card_transfer",
        reference_id=sanitize_text(reference_id, max_length=120),
        student_note=sanitize_text(student_note, max_length=1000),
        receipt_asset_id=asset_id,
        review_status=ReceiptReviewStatus.PENDING,
    )
    db.add(sub)
    await db.commit()
    return {"id": sub.id, "review_status": sub.review_status.value}


# -------------------- EXTERNAL PAYMENT WEBHOOK (Click/Payme/Telegram Bot) --------------------

@router.post("/webhooks/payments")
async def receive_payment_webhook(
    request: Request,
    x_payment_secret: str | None = Header(default=None, alias="X-Payment-Secret"),
    db: AsyncSession = Depends(get_db),
):
    client_ip = (
        request.headers.get("x-forwarded-for", "").split(",")[0].strip()
        or (request.client.host if request.client else "unknown")
    )

    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > MAX_WEBHOOK_BODY_BYTES:
                webhook_logger.warning(
                    "Payment webhook rejected: payload too large (content-length=%s, ip=%s)",
                    content_length,
                    client_ip,
                )
                raise HTTPException(
                    status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                    detail="Webhook payload too large",
                )
        except ValueError:
            pass

    raw_body = bytearray()
    async for chunk in request.stream():
        raw_body.extend(chunk)
        if len(raw_body) > MAX_WEBHOOK_BODY_BYTES:
            webhook_logger.warning(
                "Payment webhook rejected: streamed payload exceeded %d bytes (ip=%s)",
                MAX_WEBHOOK_BODY_BYTES,
                client_ip,
            )
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="Webhook payload too large",
            )

    settings = await get_or_create_payment_settings(db)
    if not settings.webhook_secret or not x_payment_secret or not secrets.compare_digest(
        settings.webhook_secret, x_payment_secret
    ):
        webhook_logger.warning(
            "Payment webhook rejected: invalid secret (bytes=%d, ip=%s)",
            len(raw_body),
            client_ip,
        )
        raise HTTPException(status_code=401, detail="Invalid X-Payment-Secret header")

    try:
        body = PaymentWebhookRequest.model_validate_json(bytes(raw_body))
    except ValidationError as exc:
        webhook_logger.warning(
            "Payment webhook rejected: invalid schema (bytes=%d, ip=%s)",
            len(raw_body),
            client_ip,
        )
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    student = await db.scalar(
        select(User).where(User.email == body.student_email.strip().lower(), User.role == UserRole.STUDENT)
    )
    if not student:
        webhook_logger.warning(
            "Payment webhook rejected: student not found (ref=%s, ip=%s)",
            body.reference_id,
            client_ip,
        )
        raise HTTPException(status_code=404, detail="Student not found by email")

    group_id: uuid.UUID | None = None
    if body.group_code:
        grp = await db.scalar(select(StudyGroup).where(StudyGroup.code.ilike(body.group_code.strip())))
        if grp:
            group_id = grp.id

    month = body.billing_month or current_billing_month()
    pay_status = parse_payment_status_cell(body.status)

    stmt = select(StudentPayment).where(
        StudentPayment.student_id == student.id,
        StudentPayment.billing_month == month,
        StudentPayment.group_id == group_id if group_id else StudentPayment.group_id.is_(None),
    )
    record = await db.scalar(stmt)
    if not record:
        record = StudentPayment(student_id=student.id, group_id=group_id, billing_month=month)
        db.add(record)

    record.status = pay_status
    record.amount_paid = body.amount
    record.source = PaymentSource.WEBHOOK
    record.notes = f"Webhook ref: {body.reference_id}" if body.reference_id else "External webhook"
    if pay_status == PaymentStatus.PAID:
        record.paid_at = datetime.now(timezone.utc)

    await db.commit()
    webhook_logger.info(
        "Payment webhook processed: student_id=%s month=%s status=%s ref=%s ip=%s",
        student.id,
        month,
        record.status.value,
        body.reference_id,
        client_ip,
    )
    return {
        "status": "processed",
        "student_email": student.email,
        "billing_month": month,
        "payment_status": record.status.value,
    }
