from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import distinct, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import ensure_group_access, require_roles
from app.models.attendance import AttendanceRecord
from app.models.enums import AttendanceStatus, EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment
from app.models.user import User

router = APIRouter(tags=["Attendance / Davomat"])


class AttendanceItemInput(BaseModel):
    student_id: uuid.UUID
    status: AttendanceStatus
    note: str | None = Field(default=None, max_length=255)


class BulkAttendanceSaveRequest(BaseModel):
    session_date: date
    records: list[AttendanceItemInput]


@router.get("/groups/{group_id}/attendance")
async def get_group_attendance(
    group_id: uuid.UUID,
    session_date: date | None = Query(default=None),
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    target_date = session_date or datetime.now(timezone.utc).date()

    enrollments = (
        await db.scalars(
            select(GroupEnrollment)
            .options(selectinload(GroupEnrollment.student))
            .where(
                GroupEnrollment.group_id == group_id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
            )
            .order_by(GroupEnrollment.enrolled_at.asc())
        )
    ).all()

    all_records = (
        await db.scalars(select(AttendanceRecord).where(AttendanceRecord.group_id == group_id))
    ).all()

    recorded_dates = sorted({r.session_date.isoformat() for r in all_records}, reverse=True)
    day_map = {r.student_id: r for r in all_records if r.session_date == target_date}

    stats_map: dict[uuid.UUID, dict[str, int]] = {}
    for r in all_records:
        bucket = stats_map.setdefault(
            r.student_id, {"present": 0, "late": 0, "excused": 0, "absent": 0, "total": 0}
        )
        bucket[r.status.value] += 1
        bucket["total"] += 1

    roster = []
    for en in enrollments:
        rec = day_map.get(en.student_id)
        st = stats_map.get(
            en.student_id, {"present": 0, "late": 0, "excused": 0, "absent": 0, "total": 0}
        )
        attended = st["present"] + st["late"]
        rate = round((attended / st["total"]) * 100) if st["total"] > 0 else None
        roster.append({
            "student_id": en.student_id,
            "full_name": en.student.full_name,
            "email": en.student.email,
            "status": rec.status.value if rec else None,
            "note": rec.note if rec else "",
            "stats": {
                **st,
                "attendance_rate_pct": rate,
            },
        })

    return {
        "group_id": group_id,
        "session_date": target_date.isoformat(),
        "recorded_dates": recorded_dates,
        "roster": roster,
    }


@router.put("/groups/{group_id}/attendance")
async def save_group_attendance(
    group_id: uuid.UUID,
    body: BulkAttendanceSaveRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)

    enrolled_student_ids = set(
        (
            await db.scalars(
                select(GroupEnrollment.student_id).where(
                    GroupEnrollment.group_id == group_id,
                    GroupEnrollment.status == EnrollmentStatus.ACTIVE,
                )
            )
        ).all()
    )
    not_enrolled = [
        str(item.student_id)
        for item in body.records
        if item.student_id not in enrolled_student_ids
    ]
    if not_enrolled:
        raise HTTPException(
            status_code=400,
            detail=f"One or more students are not actively enrolled in this group: {', '.join(not_enrolled[:5])}",
        )

    existing_rows = (
        await db.scalars(
            select(AttendanceRecord).where(
                AttendanceRecord.group_id == group_id,
                AttendanceRecord.session_date == body.session_date,
            )
        )
    ).all()
    existing_by_student = {r.student_id: r for r in existing_rows}

    for item in body.records:
        row = existing_by_student.get(item.student_id)
        if not row:
            row = AttendanceRecord(
                group_id=group_id,
                student_id=item.student_id,
                session_date=body.session_date,
            )
            db.add(row)
        row.status = item.status
        row.note = item.note.strip() if item.note else None
        row.marked_by_id = current_user.id

    await db.commit()
    return {"group_id": group_id, "session_date": body.session_date.isoformat(), "saved": len(body.records)}


@router.get("/student/attendance")
async def get_my_attendance(
    student: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(AttendanceRecord)
        .options(selectinload(AttendanceRecord.group))
        .where(AttendanceRecord.student_id == student.id)
        .order_by(AttendanceRecord.session_date.desc())
        .limit(60)
    )
    rows = (await db.scalars(stmt)).all()
    counts = {"present": 0, "late": 0, "excused": 0, "absent": 0}
    for r in rows:
        counts[r.status.value] += 1
    total = len(rows)
    rate = round(((counts["present"] + counts["late"]) / total) * 100) if total > 0 else None

    return {
        "summary": {**counts, "total": total, "attendance_rate_pct": rate},
        "records": [
            {
                "id": r.id,
                "group_id": r.group_id,
                "group_name": r.group.name if r.group else "",
                "session_date": r.session_date.isoformat(),
                "status": r.status.value,
                "note": r.note,
            }
            for r in rows
        ],
    }
