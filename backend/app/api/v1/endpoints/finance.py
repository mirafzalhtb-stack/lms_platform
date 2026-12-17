from __future__ import annotations

import csv
import io
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from openpyxl import Workbook
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.export_utils import append_safe_xlsx_row, escape_spreadsheet_cell
from app.core.i18n import (
    DEBTORS_EXPORT_HEADERS,
    FINANCE_SUMMARY_GROUP_HEADERS,
    FINANCE_SUMMARY_MONTH_HEADERS,
    FINANCE_SUMMARY_TEACHER_HEADERS,
    get_request_language,
)
from app.core.permissions import require_roles
from app.models.center import StudentRequest
from app.models.enums import UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.payment import StudentPayment
from app.models.user import User
from app.services.audit_service import audit, role_label_uz
from app.services.finance_service import (
    ZERO,
    calc_collection_rate_pct,
    compute_enrollment_finance,
    current_month_str,
    iter_months,
    shift_month,
)

router = APIRouter(
    prefix="/finance",
    tags=["Finance & Debt Tracking (Admin Only)"],
    dependencies=[Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN))],
)


_safe_csv_cell = escape_spreadsheet_cell


async def _load_finance_datasets(
    db: AsyncSession,
    *,
    group_id: uuid.UUID | None = None,
    student_id: uuid.UUID | None = None,
):
    en_stmt = select(GroupEnrollment).options(
        selectinload(GroupEnrollment.student),
        selectinload(GroupEnrollment.group)
        .selectinload(StudyGroup.teachers)
        .selectinload(GroupTeacher.teacher),
    )
    if group_id is not None:
        en_stmt = en_stmt.where(GroupEnrollment.group_id == group_id)
    if student_id is not None:
        en_stmt = en_stmt.where(GroupEnrollment.student_id == student_id)
    enrollments = list((await db.scalars(en_stmt)).all())

    pay_stmt = select(StudentPayment)
    if student_id is not None:
        pay_stmt = pay_stmt.where(StudentPayment.student_id == student_id)
    payments = list((await db.scalars(pay_stmt)).all())

    freeze_stmt = select(StudentRequest).where(
        StudentRequest.request_type == "freeze",
        StudentRequest.status == "approved",
    )
    if student_id is not None:
        freeze_stmt = freeze_stmt.where(StudentRequest.student_id == student_id)
    freezes = list((await db.scalars(freeze_stmt)).all())

    return enrollments, payments, freezes


async def _compute_debtors_rows(
    db: AsyncSession,
    *,
    group_id: uuid.UUID | None = None,
    min_debt: Decimal | None = None,
    months_overdue: int | None = None,
    search: str | None = None,
    as_of_month: str | None = None,
) -> list[dict[str, Any]]:
    enrollments, payments, freezes = await _load_finance_datasets(db, group_id=group_id)
    threshold = min_debt if min_debt is not None else Decimal("0.01")
    needle = (search or "").strip().lower()

    rows: list[dict[str, Any]] = []
    for en in enrollments:
        if not en.student or not en.group:
            continue
        ledger = compute_enrollment_finance(
            en,
            en.group,
            payments,
            freezes,
            as_of_month=as_of_month,
        )
        if ledger.total_debt < threshold:
            continue
        if months_overdue is not None and ledger.months_unpaid < months_overdue:
            continue
        if needle:
            haystack = f"{en.student.full_name} {en.student.phone or ''} {en.student.email} {en.group.name}".lower()
            if needle not in haystack:
                continue

        rows.append({
            "enrollment_id": en.id,
            "student_id": en.student_id,
            "student_name": en.student.full_name,
            "phone": en.student.phone,
            "email": en.student.email,
            "group_id": en.group_id,
            "group_name": en.group.name,
            "group_code": en.group.code,
            "effective_monthly_fee": float(ledger.effective_monthly_fee),
            "discount_percent": ledger.discount_percent,
            "months_unpaid": ledger.months_unpaid,
            "unpaid_months": ledger.unpaid_months,
            "total_expected": float(ledger.total_expected),
            "total_paid": float(ledger.total_paid),
            "total_debt": float(ledger.total_debt),
            "total_credit": float(ledger.total_credit),
            "last_payment_date": ledger.last_payment_date,
        })

    rows.sort(key=lambda r: (-r["total_debt"], -r["months_unpaid"], r["student_name"].lower()))
    return rows


async def _compute_summary_payload(
    db: AsyncSession,
    *,
    from_month: str,
    to_month: str,
) -> dict[str, Any]:
    if from_month > to_month:
        raise HTTPException(status_code=400, detail="'from' month cannot be after 'to' month")

    months = iter_months(from_month, to_month)
    if len(months) > 36:
        raise HTTPException(status_code=400, detail="Maximum summary range is 36 months")

    enrollments, payments, freezes = await _load_finance_datasets(db)
    cur_ym = current_month_str()

    month_totals: dict[str, dict[str, Decimal]] = {
        m: {"expected": ZERO, "collected": ZERO, "debt": ZERO, "credit": ZERO} for m in months
    }
    group_totals: dict[uuid.UUID, dict[str, Any]] = {}
    teacher_groups: dict[uuid.UUID, dict[str, Any]] = {}
    debtor_students: set[uuid.UUID] = set()
    active_students: set[uuid.UUID] = set()

    cur_expected = ZERO
    cur_collected = ZERO
    cur_debt = ZERO
    cur_credit = ZERO

    for en in enrollments:
        if not en.student or not en.group:
            continue
        g = en.group
        ledger = compute_enrollment_finance(
            en,
            g,
            payments,
            freezes,
            as_of_month=max(cur_ym, to_month),
            from_month=from_month,
            to_month=to_month,
        )
        if en.status.value == "active":
            active_students.add(en.student_id)

        gt_entry = group_totals.setdefault(
            g.id,
            {
                "group_id": g.id,
                "group_name": g.name,
                "group_code": g.code,
                "monthly_fee": float(g.monthly_fee) if g.monthly_fee is not None else None,
                "students": set(),
                "expected": ZERO,
                "collected": ZERO,
                "debt": ZERO,
                "credit": ZERO,
            },
        )
        if ledger.months:
            gt_entry["students"].add(en.student_id)
        gt_entry["expected"] += ledger.total_expected
        gt_entry["collected"] += ledger.total_paid
        gt_entry["debt"] += ledger.total_debt
        gt_entry["credit"] += ledger.total_credit
        if ledger.total_debt > ZERO:
            debtor_students.add(en.student_id)

        for item in ledger.months:
            bucket = month_totals.get(item.month)
            if bucket is not None:
                bucket["expected"] += item.expected
                bucket["collected"] += item.paid
                bucket["debt"] += item.debt
                bucket["credit"] += item.credit
            if item.month == cur_ym:
                cur_expected += item.expected
                cur_collected += item.paid
                cur_debt += item.debt
                cur_credit += item.credit

        # Link group teachers for per-teacher aggregation
        for gt in getattr(g, "teachers", []) or []:
            if not gt.teacher:
                continue
            t_bucket = teacher_groups.setdefault(
                gt.teacher_id,
                {
                    "teacher_id": gt.teacher_id,
                    "teacher_name": gt.teacher.full_name,
                    "group_ids": set(),
                },
            )
            t_bucket["group_ids"].add(g.id)

    # Also compute current_month independently if cur_ym was outside [from_month, to_month]
    if cur_ym not in month_totals:
        for en in enrollments:
            if not en.student or not en.group:
                continue
            cur_ledger = compute_enrollment_finance(
                en,
                en.group,
                payments,
                freezes,
                as_of_month=cur_ym,
                from_month=cur_ym,
                to_month=cur_ym,
            )
            cur_expected += cur_ledger.total_expected
            cur_collected += cur_ledger.total_paid
            cur_debt += cur_ledger.total_debt
            cur_credit += cur_ledger.total_credit

    by_month = []
    tot_expected = ZERO
    tot_collected = ZERO
    tot_debt = ZERO
    tot_credit = ZERO
    for ym in months:
        b = month_totals[ym]
        tot_expected += b["expected"]
        tot_collected += b["collected"]
        tot_debt += b["debt"]
        tot_credit += b["credit"]
        by_month.append({
            "month": ym,
            "expected": float(b["expected"]),
            "collected": float(b["collected"]),
            "debt": float(b["debt"]),
            "credit": float(b["credit"]),
            "collection_rate_pct": calc_collection_rate_pct(b["expected"], b["collected"]),
        })

    by_group = []
    for gdata in group_totals.values():
        by_group.append({
            "group_id": gdata["group_id"],
            "group_name": gdata["group_name"],
            "group_code": gdata["group_code"],
            "monthly_fee": gdata["monthly_fee"],
            "students": len(gdata["students"]),
            "expected": float(gdata["expected"]),
            "collected": float(gdata["collected"]),
            "debt": float(gdata["debt"]),
            "credit": float(gdata["credit"]),
            "collection_rate_pct": calc_collection_rate_pct(gdata["expected"], gdata["collected"]),
        })
    by_group.sort(key=lambda x: (-x["collected"], -x["expected"], x["group_name"].lower()))

    by_teacher = []
    for tdata in teacher_groups.values():
        t_exp = ZERO
        t_col = ZERO
        t_debt = ZERO
        t_students: set[uuid.UUID] = set()
        for gid in tdata["group_ids"]:
            gd = group_totals.get(gid)
            if not gd:
                continue
            t_exp += gd["expected"]
            t_col += gd["collected"]
            t_debt += gd["debt"]
            t_students.update(gd["students"])
        by_teacher.append({
            "teacher_id": tdata["teacher_id"],
            "teacher_name": tdata["teacher_name"],
            "group_count": len(tdata["group_ids"]),
            "students": len(t_students),
            "expected": float(t_exp),
            "collected": float(t_col),
            "debt": float(t_debt),
            "collection_rate_pct": calc_collection_rate_pct(t_exp, t_col),
        })
    by_teacher.sort(key=lambda x: (-x["collected"], -x["expected"], x["teacher_name"].lower()))

    return {
        "currency": "UZS",
        "from_month": from_month,
        "to_month": to_month,
        "current_month": {
            "month": cur_ym,
            "expected": float(cur_expected),
            "collected": float(cur_collected),
            "debt": float(cur_debt),
            "credit": float(cur_credit),
            "collection_rate_pct": calc_collection_rate_pct(cur_expected, cur_collected),
        },
        "totals": {
            "expected": float(tot_expected),
            "collected": float(tot_collected),
            "debt": float(tot_debt),
            "credit": float(tot_credit),
            "collection_rate_pct": calc_collection_rate_pct(tot_expected, tot_collected),
            "active_students": len(active_students),
            "debtors_count": len(debtor_students),
        },
        "by_month": by_month,
        "by_group": by_group,
        "by_teacher": by_teacher,
    }


@router.get("/debtors")
async def list_debtors(
    group_id: uuid.UUID | None = Query(default=None),
    min_debt: Decimal | None = Query(default=None, ge=Decimal("0")),
    months_overdue: int | None = Query(default=None, ge=1),
    search: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    items = await _compute_debtors_rows(
        db,
        group_id=group_id,
        min_debt=min_debt,
        months_overdue=months_overdue,
        search=search,
    )
    total_debt = round(sum(r["total_debt"] for r in items), 2)
    return {
        "currency": "UZS",
        "count": len(items),
        "total_debt": total_debt,
        "items": items,
    }


@router.get("/summary")
async def get_finance_summary(
    from_month: str | None = Query(default=None, alias="from", pattern=r"^\d{4}-\d{2}$"),
    to_month: str | None = Query(default=None, alias="to", pattern=r"^\d{4}-\d{2}$"),
    db: AsyncSession = Depends(get_db),
):
    cur = current_month_str()
    end_ym = to_month or cur
    start_ym = from_month or shift_month(end_ym, -5)
    return await _compute_summary_payload(db, from_month=start_ym, to_month=end_ym)


@router.get("/student/{student_id}")
async def get_student_finance_history(
    student_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
):
    student = await db.get(User, student_id)
    if not student:
        raise HTTPException(status_code=404, detail="Student not found")

    enrollments, payments, freezes = await _load_finance_datasets(db, student_id=student_id)

    all_months: list[dict[str, Any]] = []
    enrollment_summaries: list[dict[str, Any]] = []
    total_expected = ZERO
    total_paid = ZERO
    total_debt = ZERO
    total_credit = ZERO

    for en in enrollments:
        if not en.group:
            continue
        ledger = compute_enrollment_finance(en, en.group, payments, freezes)
        total_expected += ledger.total_expected
        total_paid += ledger.total_paid
        total_debt += ledger.total_debt
        total_credit += ledger.total_credit
        enrollment_summaries.append({
            "enrollment_id": en.id,
            "group_id": en.group_id,
            "group_name": en.group.name,
            "status": en.status.value,
            "effective_monthly_fee": float(ledger.effective_monthly_fee),
            "discount_percent": ledger.discount_percent,
            "billing_start_month": ledger.billing_start_month,
            "billing_end_month": ledger.billing_end_month,
            "total_expected": float(ledger.total_expected),
            "total_paid": float(ledger.total_paid),
            "total_debt": float(ledger.total_debt),
            "total_credit": float(ledger.total_credit),
        })
        for m in ledger.months:
            all_months.append({
                "month": m.month,
                "group_id": m.group_id,
                "group_name": m.group_name,
                "base_fee": float(m.base_fee),
                "discount_percent": m.discount_percent,
                "expected": float(m.expected),
                "paid": float(m.paid),
                "debt": float(m.debt),
                "credit": float(m.credit),
                "payment_status": m.payment_status,
                "is_exempt": m.is_exempt,
                "is_frozen": m.is_frozen,
                "paid_at": m.paid_at,
            })

    all_months.sort(key=lambda x: (x["month"], x["group_name"]), reverse=True)
    return {
        "currency": "UZS",
        "student": {
            "id": student.id,
            "full_name": student.full_name,
            "phone": student.phone,
            "email": student.email,
        },
        "totals": {
            "expected": float(total_expected),
            "paid": float(total_paid),
            "debt": float(total_debt),
            "credit": float(total_credit),
        },
        "enrollments": enrollment_summaries,
        "history": all_months,
    }


@router.get("/debtors/export")
async def export_debtors(
    request: Request,
    fmt: Literal["csv", "xlsx"] = Query(default="xlsx", alias="format"),
    group_id: uuid.UUID | None = Query(default=None),
    min_debt: Decimal | None = Query(default=None, ge=Decimal("0")),
    months_overdue: int | None = Query(default=None, ge=1),
    search: str | None = Query(default=None),
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    rows = await _compute_debtors_rows(
        db,
        group_id=group_id,
        min_debt=min_debt,
        months_overdue=months_overdue,
        search=search,
    )
    await audit(
        db,
        actor,
        "finance.export",
        ("finance_debtors", None),
        f"{role_label_uz(actor.role)} {actor.full_name} qarzdorlar ro'yxatini {fmt.upper()} formatida eksport qildi ({len(rows)} qator)",
        changes={"report": {"old": None, "new": "debtors"}, "format": {"old": None, "new": fmt}, "rows": {"old": None, "new": len(rows)}},
        request=request,
    )
    await db.commit()

    lang = get_request_language(request)
    headers = DEBTORS_EXPORT_HEADERS.get(lang, DEBTORS_EXPORT_HEADERS["uz"])
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")

    if fmt == "csv":
        buf = io.StringIO()
        buf.write("\ufeff")
        writer = csv.writer(buf)
        writer.writerow(headers)
        for r in rows:
            writer.writerow([
                _safe_csv_cell(r["student_name"]),
                _safe_csv_cell(r["phone"] or ""),
                _safe_csv_cell(r["group_name"]),
                r["effective_monthly_fee"],
                r["discount_percent"],
                r["months_unpaid"],
                _safe_csv_cell(", ".join(r["unpaid_months"])),
                r["total_debt"],
                r["total_credit"],
                _safe_csv_cell(r["last_payment_date"].isoformat() if r["last_payment_date"] else ""),
            ])
        return Response(
            content=buf.getvalue().encode("utf-8"),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="qarzdorlar_{stamp}.csv"'},
        )

    wb = Workbook()
    ws = wb.active
    ws.title = "Qarzdorlar"
    append_safe_xlsx_row(ws, headers)
    for r in rows:
        append_safe_xlsx_row(ws, [
            r["student_name"],
            r["phone"] or "",
            r["group_name"],
            r["effective_monthly_fee"],
            r["discount_percent"],
            r["months_unpaid"],
            ", ".join(r["unpaid_months"]),
            r["total_debt"],
            r["total_credit"],
            r["last_payment_date"].strftime("%Y-%m-%d") if r["last_payment_date"] else "",
        ])
    out = io.BytesIO()
    wb.save(out)
    return Response(
        content=out.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="qarzdorlar_{stamp}.xlsx"'},
    )


@router.get("/summary/export")
async def export_finance_summary(
    request: Request,
    fmt: Literal["csv", "xlsx"] = Query(default="xlsx", alias="format"),
    from_month: str | None = Query(default=None, alias="from", pattern=r"^\d{4}-\d{2}$"),
    to_month: str | None = Query(default=None, alias="to", pattern=r"^\d{4}-\d{2}$"),
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    cur = current_month_str()
    end_ym = to_month or cur
    start_ym = from_month or shift_month(end_ym, -5)
    summary = await _compute_summary_payload(db, from_month=start_ym, to_month=end_ym)

    await audit(
        db,
        actor,
        "finance.export",
        ("finance_summary", None),
        f"{role_label_uz(actor.role)} {actor.full_name} moliyaviy hisobotni ({start_ym}..{end_ym}) {fmt.upper()} formatida eksport qildi",
        changes={"report": {"old": None, "new": "summary"}, "format": {"old": None, "new": fmt}},
        request=request,
    )
    await db.commit()

    lang = get_request_language(request)
    m_headers = FINANCE_SUMMARY_MONTH_HEADERS.get(lang, FINANCE_SUMMARY_MONTH_HEADERS["uz"])
    g_headers = FINANCE_SUMMARY_GROUP_HEADERS.get(lang, FINANCE_SUMMARY_GROUP_HEADERS["uz"])
    t_headers = FINANCE_SUMMARY_TEACHER_HEADERS.get(lang, FINANCE_SUMMARY_TEACHER_HEADERS["uz"])
    stamp = f"{start_ym}_{end_ym}"
    if fmt == "csv":
        buf = io.StringIO()
        buf.write("\ufeff")
        writer = csv.writer(buf)
        writer.writerow(m_headers)
        for m in summary["by_month"]:
            writer.writerow([m["month"], m["expected"], m["collected"], m["debt"], m["credit"], m["collection_rate_pct"]])
        writer.writerow([])
        writer.writerow(g_headers)
        for g in summary["by_group"]:
            writer.writerow([_safe_csv_cell(g["group_name"]), _safe_csv_cell(g["group_code"]), g["students"], g["expected"], g["collected"], g["debt"], g["collection_rate_pct"]])
        writer.writerow([])
        writer.writerow(t_headers)
        for t in summary["by_teacher"]:
            writer.writerow([_safe_csv_cell(t["teacher_name"]), t["group_count"], t["students"], t["expected"], t["collected"], t["debt"], t["collection_rate_pct"]])
        return Response(
            content=buf.getvalue().encode("utf-8"),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="moliya_hisobot_{stamp}.csv"'},
        )

    wb = Workbook()
    ws_m = wb.active
    ws_m.title = "Months" if lang == "en" else ("По месяцам" if lang == "ru" else "Oylar bo'yicha")
    append_safe_xlsx_row(ws_m, m_headers)
    for m in summary["by_month"]:
        append_safe_xlsx_row(ws_m, [m["month"], m["expected"], m["collected"], m["debt"], m["credit"], m["collection_rate_pct"]])

    ws_g = wb.create_sheet("Groups" if lang == "en" else ("По группам" if lang == "ru" else "Guruhlar bo'yicha"))
    append_safe_xlsx_row(ws_g, g_headers)
    for g in summary["by_group"]:
        append_safe_xlsx_row(ws_g, [g["group_name"], g["group_code"], g["students"], g["expected"], g["collected"], g["debt"], g["collection_rate_pct"]])

    ws_t = wb.create_sheet("Teachers" if lang == "en" else ("По преподавателям" if lang == "ru" else "O'qituvchilar bo'yicha"))
    append_safe_xlsx_row(ws_t, t_headers)
    for t in summary["by_teacher"]:
        append_safe_xlsx_row(ws_t, [t["teacher_name"], t["group_count"], t["students"], t["expected"], t["collected"], t["debt"], t["collection_rate_pct"]])

    out = io.BytesIO()
    wb.save(out)
    return Response(
        content=out.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="moliya_hisobot_{stamp}.xlsx"'},
    )
