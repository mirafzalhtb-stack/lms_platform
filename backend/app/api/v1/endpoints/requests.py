from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import get_current_user, require_roles
from app.core.sanitize import sanitize_text
from app.models.center import StudentRequest
from app.models.enums import AccessOverride, EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher
from app.models.user import User
from app.services.audit_service import audit, role_label_uz

router = APIRouter(prefix="/requests", tags=["Student Requests / Arizalar"])

MAX_PENDING_REQUESTS_PER_STUDENT = 3
DEFAULT_EXTENSION_DAYS = 7
MAX_EXTENSION_DAYS = 60

RequestTypeLiteral = Literal[
    "freeze",
    "group_transfer",
    "support_class",
    "payment_extension",
    "certificate",
    "other",
]


class CreateStudentRequestBody(BaseModel):
    request_type: RequestTypeLiteral
    group_id: uuid.UUID | None = None
    title: str = Field(min_length=3, max_length=200)
    details: str = Field(min_length=5, max_length=2000)
    desired_date: date | None = None
    extra_days: int | None = Field(default=None, ge=1, le=60)


class ReviewStudentRequestBody(BaseModel):
    action: Literal["approve", "reject"]
    review_note: str | None = Field(default=None, max_length=1000)
    extra_days: int | None = Field(default=None, ge=1, le=MAX_EXTENSION_DAYS)


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_student_request(
    body: CreateStudentRequestBody,
    student: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    pending_count = (
        await db.scalar(
            select(func.count(StudentRequest.id)).where(
                StudentRequest.student_id == student.id,
                StudentRequest.status == "pending",
            )
        )
        or 0
    )
    if pending_count >= MAX_PENDING_REQUESTS_PER_STUDENT:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Bir vaqtning o'zida ko'pi bilan {MAX_PENDING_REQUESTS_PER_STUDENT} ta kutilayotgan ariza yuborishingiz mumkin.",
        )

    if body.group_id is not None:
        enrolled = await db.scalar(
            select(GroupEnrollment.id).where(
                GroupEnrollment.group_id == body.group_id,
                GroupEnrollment.student_id == student.id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
            )
        )
        if not enrolled:
            raise HTTPException(status_code=403, detail="Siz ushbu guruhga a'zo emassiz")

    req = StudentRequest(
        student_id=student.id,
        group_id=body.group_id,
        request_type=body.request_type,
        status="pending",
        title=sanitize_text(body.title, max_length=200) or body.title[:200],
        details=sanitize_text(body.details, max_length=2000) or "",
        desired_date=body.desired_date,
        extra_days=body.extra_days,
    )
    db.add(req)
    await db.commit()
    return {"id": req.id, "status": req.status, "request_type": req.request_type}


@router.get("")
async def list_student_requests(
    status_filter: str | None = Query(default=None, alias="status"),
    request_type: str | None = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(StudentRequest)
        .options(
            selectinload(StudentRequest.student),
            selectinload(StudentRequest.group),
            selectinload(StudentRequest.reviewed_by),
        )
        .order_by(StudentRequest.created_at.desc())
    )

    if current_user.role == UserRole.STUDENT:
        stmt = stmt.where(StudentRequest.student_id == current_user.id)
    elif current_user.role == UserRole.TEACHER:
        group_ids = (
            await db.scalars(
                select(GroupTeacher.group_id).where(GroupTeacher.teacher_id == current_user.id)
            )
        ).all()
        if not group_ids:
            return []
        stmt = stmt.where(StudentRequest.group_id.in_(group_ids))

    if status_filter in {"pending", "approved", "rejected"}:
        stmt = stmt.where(StudentRequest.status == status_filter)
    if request_type:
        stmt = stmt.where(StudentRequest.request_type == request_type)

    rows = (await db.scalars(stmt)).all()
    return [
        {
            "id": r.id,
            "student_id": r.student_id,
            "student_name": r.student.full_name if r.student else "",
            "student_email": r.student.email if r.student and current_user.role != UserRole.STUDENT else None,
            "group_id": r.group_id,
            "group_name": r.group.name if r.group else None,
            "request_type": r.request_type,
            "status": r.status,
            "title": r.title,
            "details": r.details,
            "desired_date": r.desired_date.isoformat() if r.desired_date else None,
            "extra_days": r.extra_days,
            "reviewed_by_name": r.reviewed_by.full_name if r.reviewed_by else None,
            "reviewed_at": r.reviewed_at,
            "review_note": r.review_note,
            "created_at": r.created_at,
        }
        for r in rows
    ]


@router.post("/{request_id}/review")
async def review_student_request(
    request_id: uuid.UUID,
    body: ReviewStudentRequestBody,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    req = await db.get(StudentRequest, request_id)
    if not req:
        raise HTTPException(status_code=404, detail="Ariza topilmadi")

    if req.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Faqat kutilayotgan (pending) arizani ko'rib chiqish mumkin.",
        )

    if actor.role == UserRole.TEACHER:
        if req.request_type != "support_class" or not req.group_id:
            raise HTTPException(
                status_code=403,
                detail="Ustoz faqat o'z guruhidagi qo'shimcha dars (support_class) arizalarini ko'rib chiqa oladi.",
            )
        assigned = await db.scalar(
            select(GroupTeacher.id).where(
                GroupTeacher.group_id == req.group_id,
                GroupTeacher.teacher_id == actor.id,
            )
        )
        if not assigned:
            raise HTTPException(status_code=403, detail="Ushbu guruh sizga biriktirilmagan")

    now = datetime.now(timezone.utc)
    req.status = "approved" if body.action == "approve" else "rejected"
    req.reviewed_by_id = actor.id
    req.reviewed_at = now
    req.review_note = sanitize_text(body.review_note, max_length=1000)

    # Temporarily unlock group lessons when Admin/Super Admin approves a payment extension request
    auto_unlocked = False
    access_override_until: datetime | None = None
    if (
        body.action == "approve"
        and req.request_type == "payment_extension"
        and req.group_id is not None
        and actor.role in {UserRole.SUPER_ADMIN, UserRole.ADMIN}
    ):
        enrollment = await db.scalar(
            select(GroupEnrollment).where(
                GroupEnrollment.group_id == req.group_id,
                GroupEnrollment.student_id == req.student_id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
            )
        )
        if enrollment:
            old_override = enrollment.access_override.value if enrollment.access_override else None
            old_until = enrollment.access_override_until
            requested_days = body.extra_days if body.extra_days is not None else req.extra_days
            extension_days = min(
                MAX_EXTENSION_DAYS,
                max(1, requested_days if requested_days is not None else DEFAULT_EXTENSION_DAYS),
            )
            enrollment.access_override = AccessOverride.FORCE_UNLOCK
            enrollment.access_override_until = now + timedelta(days=extension_days)
            access_override_until = enrollment.access_override_until
            auto_unlocked = True
            await audit(
                db,
                actor,
                "enrollment.access_override",
                ("group_enrollment", enrollment.id),
                f"{role_label_uz(actor.role)} {actor.full_name} to'lov muddatini uzaytirish arizasi bo'yicha darslarni {extension_days} kunga ochdi",
                changes={
                    "access_override": {"old": old_override, "new": AccessOverride.FORCE_UNLOCK.value},
                    "access_override_until": {"old": old_until, "new": access_override_until},
                },
                request=request,
            )

    req_action = "request.approve" if body.action == "approve" else "request.reject"
    req_verb = "tasdiqladi" if body.action == "approve" else "rad etdi"
    await audit(
        db,
        actor,
        req_action,
        ("student_request", req.id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{req.title}' ({req.request_type}) arizasini {req_verb}",
        changes={
            "status": {"old": "pending", "new": req.status},
            "review_note": {"old": None, "new": req.review_note},
            "access_override_until": {"old": None, "new": access_override_until},
        },
        request=request,
    )
    await db.commit()
    return {
        "id": req.id,
        "status": req.status,
        "review_note": req.review_note,
        "auto_unlocked": auto_unlocked,
        "access_override_until": access_override_until,
    }
