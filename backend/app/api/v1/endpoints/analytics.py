from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import ensure_group_access, get_current_user, require_roles
from app.models.assignment import Assignment
from app.models.attendance import AttendanceRecord
from app.models.enums import (
    AssignmentType,
    AttendanceStatus,
    EnrollmentStatus,
    SubmissionStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.submission import Submission
from app.models.user import User
from app.services.quiz_service import select_score_by_policy

router = APIRouter(tags=["Analytics, Gradebook & Leaderboard"])


async def _compute_group_metrics(db: AsyncSession, group_id: uuid.UUID) -> dict[str, Any]:
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Group not found")

    enrollments = (
        await db.scalars(
            select(GroupEnrollment)
            .options(selectinload(GroupEnrollment.student))
            .where(
                GroupEnrollment.group_id == group_id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
            )
        )
    ).all()

    assignments = (
        await db.scalars(
            select(Assignment)
            .where(Assignment.group_id == group_id, Assignment.is_published.is_(True))
            .order_by(Assignment.created_at.asc())
        )
    ).all()
    assignment_ids = [a.id for a in assignments]

    submissions = (
        (
            await db.scalars(
                select(Submission)
                .where(Submission.assignment_id.in_(assignment_ids))
                .order_by(Submission.attempt_number.asc(), Submission.created_at.asc())
            )
        ).all()
        if assignment_ids
        else []
    )

    attendance_rows = (
        await db.scalars(
            select(AttendanceRecord)
            .where(AttendanceRecord.group_id == group_id)
            .order_by(AttendanceRecord.session_date.desc())
        )
    ).all()

    assignments_by_id = {a.id: a for a in assignments}

    # Count a submission's score ONLY when status == GRADED.
    # Provisional "auto_client_reported" scores (status == SUBMITTED) must NOT affect
    # total_points, rank, averages, or at-risk flags; expose them to teachers as pending confirmation.
    # For QUIZ assignments, apply quiz.score_policy ('best' | 'last' | 'first', default 'best').
    graded_scores_by_key: dict[tuple[uuid.UUID, uuid.UUID], list[float]] = {}
    pending_confirmations_map: dict[tuple[uuid.UUID, uuid.UUID], dict[str, Any]] = {}
    submitted_set: dict[uuid.UUID, set[uuid.UUID]] = {}
    for s in submissions:
        key = (s.student_id, s.assignment_id)
        is_provisional = s.status != SubmissionStatus.GRADED and (
            s.score is not None or "auto_client_reported" in (s.teacher_feedback or "")
        )
        if s.attempt_number > 0 and not is_provisional:
            submitted_set.setdefault(s.student_id, set()).add(s.assignment_id)

        if s.status == SubmissionStatus.GRADED and s.score is not None:
            graded_scores_by_key.setdefault(key, []).append(float(s.score))
            pending_confirmations_map.pop(key, None)
        elif s.status == SubmissionStatus.SUBMITTED and s.score is not None:
            pending_confirmations_map[key] = {
                "provisional_score": float(s.score),
                "status": "pending_confirmation",
                "label": "pending confirmation",
            }

    latest_graded_score: dict[tuple[uuid.UUID, uuid.UUID], float] = {}
    for key, scores_list in graded_scores_by_key.items():
        asgn = assignments_by_id.get(key[1])
        if asgn and asgn.assignment_type == AssignmentType.QUIZ:
            policy = ((asgn.settings_json or {}).get("quiz") or {}).get("score_policy", "best")
            chosen = select_score_by_policy(scores_list, str(policy))
            if chosen is not None:
                latest_graded_score[key] = chosen
        else:
            latest_graded_score[key] = scores_list[-1]

    att_by_student: dict[uuid.UUID, list[AttendanceRecord]] = {}
    for rec in attendance_rows:
        att_by_student.setdefault(rec.student_id, []).append(rec)

    max_possible_assignment_points = sum(float(a.max_score) for a in assignments)
    rows = []
    for en in enrollments:
        if not en.student:
            continue
        sid = en.student_id
        recs = att_by_student.get(sid, [])
        total_sessions = len(recs)
        attended = sum(
            1 for r in recs if r.status in {AttendanceStatus.PRESENT, AttendanceStatus.LATE}
        )
        attendance_pct = round((attended / total_sessions) * 100) if total_sessions > 0 else None

        # Consecutive recent absences (attendance_rows sorted desc by session_date)
        consecutive_absences = 0
        for r in recs:
            if r.status == AttendanceStatus.ABSENT:
                consecutive_absences += 1
            else:
                break

        act_scores = [r.activity_score for r in recs if r.activity_score is not None]
        activity_points = sum(act_scores)
        avg_activity = round(activity_points / len(act_scores), 1) if act_scores else None

        per_assignment_scores: dict[str, float | None] = {}
        per_assignment_pending: dict[str, dict[str, Any]] = {}
        assignment_points = 0.0
        for a in assignments:
            sc = latest_graded_score.get((sid, a.id))
            per_assignment_scores[str(a.id)] = sc
            if sc is not None:
                assignment_points += sc
            pending_info = pending_confirmations_map.get((sid, a.id))
            if pending_info is not None:
                per_assignment_pending[str(a.id)] = pending_info

        assignments_completed = len(submitted_set.get(sid, set()))
        total_points = round(assignment_points + activity_points, 1)

        risk_reasons: list[str] = []
        if consecutive_absences >= 2:
            risk_reasons.append(f"Ketma-ket {consecutive_absences} ta darsga kelmadi")
        if attendance_pct is not None and total_sessions >= 3 and attendance_pct < 70:
            risk_reasons.append(f"Davomat past ({attendance_pct}%)")
        if len(assignments) >= 2 and (assignments_completed / len(assignments)) < 0.5:
            risk_reasons.append(f"Vazifalar kam ({assignments_completed}/{len(assignments)})")

        rows.append({
            "student_id": sid,
            "full_name": en.student.full_name,
            "email": en.student.email,
            "assignment_points": round(assignment_points, 1),
            "activity_points": activity_points,
            "avg_activity_score": avg_activity,
            "total_points": total_points,
            "attendance_rate_pct": attendance_pct,
            "attended_sessions": attended,
            "total_sessions": total_sessions,
            "consecutive_absences": consecutive_absences,
            "assignments_completed": assignments_completed,
            "assignments_total": len(assignments),
            "assignment_scores": per_assignment_scores,
            "pending_confirmations": per_assignment_pending,
            "at_risk": len(risk_reasons) > 0,
            "risk_reasons": risk_reasons,
        })

    rows.sort(
        key=lambda r: (
            -r["total_points"],
            -(r["attendance_rate_pct"] if r["attendance_rate_pct"] is not None else -1),
            r["full_name"].lower(),
        )
    )
    for idx, row in enumerate(rows, start=1):
        row["rank"] = idx

    return {
        "group": {
            "id": group.id,
            "name": group.name,
            "code": group.code,
            "subject": group.subject,
        },
        "assignments": [
            {
                "id": a.id,
                "title": a.title,
                "assignment_type": a.assignment_type,
                "max_score": float(a.max_score),
            }
            for a in assignments
        ],
        "max_possible_assignment_points": round(max_possible_assignment_points, 1),
        "students": rows,
    }


@router.get("/groups/{group_id}/leaderboard")
async def get_group_leaderboard(
    group_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns the ranked student leaderboard for a study group.
    Accessible to enrolled students (without leaking peers' emails/private info), assigned teachers, and admins.
    """
    await ensure_group_access(db, current_user, group_id, check_payment_lock=False)
    data = await _compute_group_metrics(db, group_id)

    is_student = current_user.role == UserRole.STUDENT
    leaderboard: list[dict[str, Any]] = []
    for s in data["students"]:
        is_me = s["student_id"] == current_user.id
        if is_student and not is_me:
            leaderboard.append({
                "rank": s["rank"],
                "full_name": s["full_name"],
                "total_points": s["total_points"],
                "is_me": False,
            })
        else:
            leaderboard.append({
                "rank": s["rank"],
                "student_id": s["student_id"],
                "full_name": s["full_name"],
                "is_me": is_me,
                "total_points": s["total_points"],
                "assignment_points": s["assignment_points"],
                "activity_points": s["activity_points"],
                "avg_activity_score": s["avg_activity_score"],
                "attendance_rate_pct": s["attendance_rate_pct"],
                "assignments_completed": s["assignments_completed"],
                "assignments_total": s["assignments_total"],
            })
    my_entry = next((x for x in leaderboard if x["is_me"]), None)
    return {
        "group": data["group"],
        "total_students": len(leaderboard),
        "my_rank": my_entry["rank"] if my_entry else None,
        "my_points": my_entry["total_points"] if my_entry else None,
        "leaderboard": leaderboard,
    }


@router.get("/groups/{group_id}/gradebook")
async def get_group_gradebook(
    group_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    """Full group gradebook ('Nazorat qaydnomasi') with per-assignment scores, attendance, activity, and risk flags."""
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)
    return await _compute_group_metrics(db, group_id)


@router.get("/analytics/performance")
async def get_performance_overview(
    current_user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    """Cross-group student performance dashboard: KPIs, at-risk students, top performers, and group averages."""
    if current_user.role == UserRole.TEACHER:
        group_ids = list(
            (
                await db.scalars(
                    select(GroupTeacher.group_id).where(GroupTeacher.teacher_id == current_user.id)
                )
            ).all()
        )
        groups = (
            (await db.scalars(select(StudyGroup).where(StudyGroup.id.in_(group_ids)))).all()
            if group_ids
            else []
        )
    else:
        groups = (
            await db.scalars(
                select(StudyGroup)
                .where(StudyGroup.is_archived.is_(False))
                .order_by(StudyGroup.created_at.desc())
            )
        ).all()

    at_risk_students: list[dict[str, Any]] = []
    top_students: list[dict[str, Any]] = []
    group_summaries: list[dict[str, Any]] = []
    total_enrollments = 0
    attendance_vals: list[int] = []

    for g in groups:
        metrics = await _compute_group_metrics(db, g.id)
        students = metrics["students"]
        total_enrollments += len(students)
        grp_att = [s["attendance_rate_pct"] for s in students if s["attendance_rate_pct"] is not None]
        attendance_vals.extend(grp_att)
        grp_risk_count = sum(1 for s in students if s["at_risk"])
        avg_points = (
            round(sum(s["total_points"] for s in students) / len(students), 1) if students else 0.0
        )

        group_summaries.append({
            "group_id": g.id,
            "group_name": g.name,
            "group_code": g.code,
            "subject": g.subject,
            "student_count": len(students),
            "assignment_count": len(metrics["assignments"]),
            "avg_attendance_pct": round(sum(grp_att) / len(grp_att)) if grp_att else None,
            "avg_points": avg_points,
            "at_risk_count": grp_risk_count,
        })

        for s in students:
            if s["at_risk"]:
                at_risk_students.append({
                    "student_id": s["student_id"],
                    "full_name": s["full_name"],
                    "email": s["email"],
                    "group_id": g.id,
                    "group_name": g.name,
                    "attendance_rate_pct": s["attendance_rate_pct"],
                    "assignments_completed": s["assignments_completed"],
                    "assignments_total": s["assignments_total"],
                    "risk_reasons": s["risk_reasons"],
                })
            if s["total_points"] > 0:
                top_students.append({
                    "student_id": s["student_id"],
                    "full_name": s["full_name"],
                    "group_id": g.id,
                    "group_name": g.name,
                    "total_points": s["total_points"],
                    "attendance_rate_pct": s["attendance_rate_pct"],
                })

    top_students.sort(key=lambda x: (-x["total_points"], x["full_name"].lower()))
    return {
        "generated_at": datetime.now(timezone.utc),
        "summary": {
            "total_groups": len(groups),
            "total_enrollments": total_enrollments,
            "at_risk_count": len(at_risk_students),
            "avg_attendance_pct": round(sum(attendance_vals) / len(attendance_vals))
            if attendance_vals
            else None,
        },
        "groups": group_summaries,
        "at_risk_students": at_risk_students[:50],
        "top_students": top_students[:15],
    }
