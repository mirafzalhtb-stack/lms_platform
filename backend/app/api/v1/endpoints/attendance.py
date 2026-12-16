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
from app.models.assignment import Assignment
from app.models.attendance import AttendanceRecord
from app.models.enums import AttendanceStatus, EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment
from app.models.submission import Submission
from app.models.user import User

router = APIRouter(tags=["Attendance / Davomat"])


class AttendanceItemInput(BaseModel):
    student_id: uuid.UUID
    status: AttendanceStatus
    activity_score: int | None = Field(default=None, ge=0, le=100)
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

    group_assignments = (
        await db.scalars(
            select(Assignment).where(
                Assignment.group_id == group_id,
                Assignment.is_published.is_(True),
            )
        )
    ).all()
    assignment_ids = [a.id for a in group_assignments]
    group_submissions = (
        (
            await db.scalars(
                select(Submission).where(Submission.assignment_id.in_(assignment_ids))
            )
        ).all()
        if assignment_ids
        else []
    )
    # Track per-student distinct submitted assignments and latest graded score per assignment
    submitted_by_student: dict[uuid.UUID, set[uuid.UUID]] = {}
    scores_by_student: dict[uuid.UUID, dict[uuid.UUID, float]] = {}
    for s in sorted(group_submissions, key=lambda x: x.attempt_number):
        if s.attempt_number > 0:
            submitted_by_student.setdefault(s.student_id, set()).add(s.assignment_id)
        if s.score is not None:
            scores_by_student.setdefault(s.student_id, {})[s.assignment_id] = float(s.score)

    recorded_dates = sorted({r.session_date.isoformat() for r in all_records}, reverse=True)
    day_map = {r.student_id: r for r in all_records if r.session_date == target_date}

    stats_map: dict[uuid.UUID, dict[str, int]] = {}
    activity_scores_map: dict[uuid.UUID, list[int]] = {}
    for r in all_records:
        bucket = stats_map.setdefault(
            r.student_id, {"present": 0, "late": 0, "excused": 0, "absent": 0, "total": 0}
        )
        bucket[r.status.value] += 1
        bucket["total"] += 1
        if r.activity_score is not None:
            activity_scores_map.setdefault(r.student_id, []).append(r.activity_score)

    roster = []
    total_assignments = len(assignment_ids)
    for en in enrollments:
        rec = day_map.get(en.student_id)
        st = stats_map.get(
            en.student_id, {"present": 0, "late": 0, "excused": 0, "absent": 0, "total": 0}
        )
        attended = st["present"] + st["late"]
        rate = round((attended / st["total"]) * 100) if st["total"] > 0 else None
        act_list = activity_scores_map.get(en.student_id, [])
        avg_activity = round(sum(act_list) / len(act_list), 1) if act_list else None
        sub_count = len(submitted_by_student.get(en.student_id, set()))
        stu_scores = list(scores_by_student.get(en.student_id, {}).values())
        avg_assignment_score = (
            round(sum(stu_scores) / len(stu_scores), 1) if stu_scores else None
        )
        roster.append({
            "student_id": en.student_id,
            "full_name": en.student.full_name,
            "email": en.student.email,
            "status": rec.status.value if rec else None,
            "activity_score": rec.activity_score if rec else None,
            "note": rec.note if rec else "",
            "stats": {
                **st,
                "attendance_rate_pct": rate,
                "avg_activity_score": avg_activity,
                "activity_total_points": sum(act_list),
                "assignments_submitted": sub_count,
                "assignments_total": total_assignments,
                "avg_assignment_score": avg_assignment_score,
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
        row.activity_score = item.activity_score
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
    act_scores: list[int] = []
    for r in rows:
        counts[r.status.value] += 1
        if r.activity_score is not None:
            act_scores.append(r.activity_score)
    total = len(rows)
    rate = round(((counts["present"] + counts["late"]) / total) * 100) if total > 0 else None
    avg_act = round(sum(act_scores) / len(act_scores), 1) if act_scores else None

    return {
        "summary": {
            **counts,
            "total": total,
            "attendance_rate_pct": rate,
            "avg_activity_score": avg_act,
            "activity_total_points": sum(act_scores),
        },
        "records": [
            {
                "id": r.id,
                "group_id": r.group_id,
                "group_name": r.group.name if r.group else "",
                "session_date": r.session_date.isoformat(),
                "status": r.status.value,
                "activity_score": r.activity_score,
                "note": r.note,
            }
            for r in rows
        ],
    }
