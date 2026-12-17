from __future__ import annotations

import io
import random
import uuid
from collections import Counter
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile, status
from openpyxl import Workbook, load_workbook
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.export_utils import append_safe_xlsx_row
from app.core.i18n import (
    QUIZ_RESULTS_QUESTION_HEADERS,
    QUIZ_RESULTS_STUDENT_HEADERS,
    get_request_language,
)
from app.core.permissions import ensure_group_access, get_current_user, require_roles
from app.core.sanitize import sanitize_text
from app.models.assignment import Assignment
from app.models.enums import (
    AssignmentType,
    EnrollmentStatus,
    QuizDifficulty,
    QuizQuestionType,
    SubmissionStatus,
    UserRole,
)
from app.models.group import GroupEnrollment
from app.models.lesson import Lesson
from app.models.quiz import QuizAttempt, QuizQuestion
from app.models.submission import Submission
from app.models.user import User
from app.services.audit_service import audit, role_label_uz
from app.services.lesson_access_service import ensure_student_lesson_and_payment_access
from app.services.quiz_service import (
    GRACE_PERIOD_SECONDS,
    build_attempt_questions_payload,
    can_reveal_correct_answers,
    get_hard_deadline,
    grade_attempt_against_questions,
    is_attempt_expired,
    parse_quiz_settings,
    sanitize_and_validate_question_payload,
    select_score_by_policy,
)

router = APIRouter(tags=["Quizzes & Question Bank"])

MAX_XLSX_IMPORT_BYTES = 5 * 1024 * 1024


# ---------------------------------------------------------------------------
# Pydantic Schemas
# ---------------------------------------------------------------------------


class QuizQuestionCreateRequest(BaseModel):
    subject: str = "General"
    topic: str = ""
    difficulty: QuizDifficulty = QuizDifficulty.MEDIUM
    question_type: QuizQuestionType
    text: str = Field(min_length=1, max_length=4000)
    options_json: list[dict[str, Any]] = Field(default_factory=list)
    correct_answer_json: dict[str, Any]
    points: Decimal = Field(default=Decimal("1.00"), gt=Decimal("0"))
    explanation: str | None = Field(default=None, max_length=4000)
    is_shared: bool = True


class QuizQuestionUpdateRequest(BaseModel):
    subject: str | None = None
    topic: str | None = None
    difficulty: QuizDifficulty | None = None
    question_type: QuizQuestionType | None = None
    text: str | None = None
    options_json: list[dict[str, Any]] | None = None
    correct_answer_json: dict[str, Any] | None = None
    points: Decimal | None = Field(default=None, gt=Decimal("0"))
    explanation: str | None = None
    is_shared: bool | None = None


class SaveQuizAnswersRequest(BaseModel):
    answers: dict[str, Any] = Field(default_factory=dict)
    tab_switch_count: int | None = Field(default=None, ge=0, le=10000)


class SubmitQuizRequest(BaseModel):
    answers: dict[str, Any] | None = None
    tab_switch_count: int | None = Field(default=None, ge=0, le=10000)


class RegradeQuestionPatch(BaseModel):
    question_id: uuid.UUID
    correct_answer_json: dict[str, Any] | None = None
    points: Decimal | None = Field(default=None, gt=Decimal("0"))
    explanation: str | None = None


class RegradeQuizRequest(BaseModel):
    question_update: RegradeQuestionPatch | None = None
    reason: str | None = Field(default=None, max_length=500)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _serialize_question_bank_item(q: QuizQuestion) -> dict[str, Any]:
    return {
        "id": q.id,
        "owner_id": q.owner_id,
        "subject": q.subject,
        "topic": q.topic,
        "difficulty": q.difficulty,
        "question_type": q.question_type,
        "text": q.text,
        "options_json": q.options_json,
        "correct_answer_json": q.correct_answer_json,
        "points": float(q.points),
        "explanation": q.explanation,
        "is_shared": q.is_shared,
        "created_at": q.created_at,
    }


def _is_assignment_past_due(assignment: Assignment, now: datetime) -> bool:
    if assignment.due_at is None:
        return False
    due = assignment.due_at
    if due.tzinfo is None:
        due = due.replace(tzinfo=timezone.utc)
    return now > due


async def _load_questions_map(
    db: AsyncSession,
    question_ids: list[str],
) -> dict[str, QuizQuestion]:
    parsed_ids: list[uuid.UUID] = []
    for raw in question_ids:
        try:
            parsed_ids.append(uuid.UUID(str(raw)))
        except (ValueError, TypeError):
            continue
    if not parsed_ids:
        return {}
    rows = (await db.scalars(select(QuizQuestion).where(QuizQuestion.id.in_(parsed_ids)))).all()
    return {str(q.id): q for q in rows}


async def _auto_finalize_if_expired(
    db: AsyncSession,
    attempt: QuizAttempt,
    assignment: Assignment,
    now: datetime,
) -> bool:
    """If an in_progress attempt is past deadline + 30s grace, grade it automatically."""
    if attempt.status != "in_progress":
        return False
    if not is_attempt_expired(attempt, now):
        return False

    qids = [str(e.get("question_id")) for e in (attempt.question_order_json or [])]
    qmap = await _load_questions_map(db, qids)
    sub = await db.get(Submission, attempt.submission_id)
    grade_attempt_against_questions(
        attempt,
        assignment,
        qmap,
        sub,
        now=now,
        auto_submitted=True,
    )
    return True


def _remaining_seconds(attempt: QuizAttempt, now: datetime) -> int | None:
    if attempt.deadline_at is None:
        return None
    dl = attempt.deadline_at
    if dl.tzinfo is None:
        dl = dl.replace(tzinfo=timezone.utc)
    return max(0, int((dl - now).total_seconds()))


def _serialize_attempt_response(
    attempt: QuizAttempt,
    assignment: Assignment,
    questions_by_id: dict[str, QuizQuestion],
    *,
    reveal_answers: bool,
    now: datetime,
) -> dict[str, Any]:
    settings = parse_quiz_settings(assignment)
    questions = build_attempt_questions_payload(
        attempt,
        questions_by_id,
        reveal_answers=reveal_answers,
    )
    payload: dict[str, Any] = {
        "attempt_id": attempt.id,
        "assignment_id": attempt.assignment_id,
        "submission_id": attempt.submission_id,
        "attempt_number": attempt.attempt_number,
        "status": attempt.status,
        "started_at": attempt.started_at,
        "deadline_at": attempt.deadline_at,
        "remaining_seconds": _remaining_seconds(attempt, now) if attempt.status == "in_progress" else 0,
        "grace_period_seconds": GRACE_PERIOD_SECONDS,
        "submitted_at": attempt.submitted_at,
        "auto_submitted": attempt.auto_submitted,
        "tab_switch_count": attempt.tab_switch_count,
        "time_limit_minutes": settings.time_limit_minutes,
        "pass_score_pct": settings.pass_score_pct,
        "show_correct_answers": settings.show_correct_answers,
        "answers_revealed": reveal_answers,
        "max_score": float(assignment.max_score),
        "questions": questions,
    }
    if attempt.status == "graded":
        payload["raw_score"] = float(attempt.raw_score)
        payload["raw_max_score"] = float(attempt.raw_max_score)
        payload["scaled_score"] = float(attempt.scaled_score)
        payload["percentage"] = float(attempt.percentage)
        payload["passed"] = attempt.passed
    return payload


def _sanitize_student_answers_dict(raw: dict[str, Any]) -> dict[str, Any]:
    cleaned: dict[str, Any] = {}
    for qid, val in (raw or {}).items():
        key_str = str(qid).strip()
        if not key_str:
            continue
        if isinstance(val, dict):
            sub_clean: dict[str, Any] = {}
            for k, v in val.items():
                if isinstance(v, str):
                    sub_clean[k] = sanitize_text(v)
                elif isinstance(v, list):
                    sub_clean[k] = [sanitize_text(x) if isinstance(x, str) else x for x in v]
                else:
                    sub_clean[k] = v
            cleaned[key_str] = sub_clean
        elif isinstance(val, str):
            cleaned[key_str] = sanitize_text(val)
        else:
            cleaned[key_str] = val
    return cleaned


# ---------------------------------------------------------------------------
# Question Bank Endpoints (Teachers & Super Admin)
# ---------------------------------------------------------------------------


@router.get("/quiz-questions")
async def list_quiz_questions(
    subject: str | None = Query(default=None),
    topic: str | None = Query(default=None),
    difficulty: QuizDifficulty | None = Query(default=None),
    question_type: QuizQuestionType | None = Query(default=None),
    search: str | None = Query(default=None),
    mine_only: bool = Query(default=False),
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(QuizQuestion).order_by(QuizQuestion.created_at.desc())
    if current_user.role != UserRole.SUPER_ADMIN:
        if mine_only:
            stmt = stmt.where(QuizQuestion.owner_id == current_user.id)
        else:
            stmt = stmt.where(
                or_(QuizQuestion.owner_id == current_user.id, QuizQuestion.is_shared.is_(True))
            )
    elif mine_only:
        stmt = stmt.where(QuizQuestion.owner_id == current_user.id)

    if subject:
        stmt = stmt.where(QuizQuestion.subject == subject)
    if topic:
        stmt = stmt.where(QuizQuestion.topic == topic)
    if difficulty:
        stmt = stmt.where(QuizQuestion.difficulty == difficulty.value)
    if question_type:
        stmt = stmt.where(QuizQuestion.question_type == question_type.value)

    rows = list((await db.scalars(stmt)).all())
    if search and search.strip():
        needle = search.strip().lower()
        rows = [
            q
            for q in rows
            if needle in q.text.lower()
            or needle in q.subject.lower()
            or needle in q.topic.lower()
        ]
    return [_serialize_question_bank_item(q) for q in rows]


@router.post("/quiz-questions", status_code=status.HTTP_201_CREATED)
async def create_quiz_question(
    body: QuizQuestionCreateRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    try:
        cleaned = sanitize_and_validate_question_payload(
            question_type=body.question_type.value,
            subject=body.subject,
            topic=body.topic,
            difficulty=body.difficulty.value,
            text=body.text,
            options=body.options_json,
            correct_answer=body.correct_answer_json,
            points=body.points,
            explanation=body.explanation,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    q = QuizQuestion(
        owner_id=current_user.id,
        is_shared=body.is_shared,
        **cleaned,
    )
    db.add(q)
    await db.commit()
    await db.refresh(q)
    return _serialize_question_bank_item(q)


@router.patch("/quiz-questions/{question_id}")
async def update_quiz_question(
    question_id: uuid.UUID,
    body: QuizQuestionUpdateRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    q = await db.get(QuizQuestion, question_id)
    if not q:
        raise HTTPException(status_code=404, detail="Question not found")
    if current_user.role != UserRole.SUPER_ADMIN and q.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the question owner or Super Admin can edit")

    try:
        cleaned = sanitize_and_validate_question_payload(
            question_type=(body.question_type.value if body.question_type else q.question_type),
            subject=body.subject if body.subject is not None else q.subject,
            topic=body.topic if body.topic is not None else q.topic,
            difficulty=(body.difficulty.value if body.difficulty else q.difficulty),
            text=body.text if body.text is not None else q.text,
            options=body.options_json if body.options_json is not None else q.options_json,
            correct_answer=(
                body.correct_answer_json
                if body.correct_answer_json is not None
                else q.correct_answer_json
            ),
            points=body.points if body.points is not None else q.points,
            explanation=body.explanation if body.explanation is not None else q.explanation,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    for field, val in cleaned.items():
        setattr(q, field, val)
    if body.is_shared is not None:
        q.is_shared = body.is_shared

    await db.commit()
    return _serialize_question_bank_item(q)


@router.delete("/quiz-questions/{question_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_quiz_question(
    question_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    q = await db.get(QuizQuestion, question_id)
    if not q:
        raise HTTPException(status_code=404, detail="Question not found")
    if current_user.role != UserRole.SUPER_ADMIN and q.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Only the question owner or Super Admin can delete")
    await db.delete(q)
    await db.commit()


_XLSX_HEADERS = [
    "subject",
    "topic",
    "difficulty",
    "question_type",
    "text",
    "option_a",
    "option_b",
    "option_c",
    "option_d",
    "option_e",
    "correct_answer",
    "tolerance",
    "points",
    "explanation",
    "is_shared",
]


@router.get("/quiz-questions/template.xlsx")
async def download_quiz_questions_template(
    _user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
):
    wb = Workbook()
    ws = wb.active
    ws.title = "Savollar"
    ws.append(_XLSX_HEADERS)
    ws.append([
        "Python", "Loops", "easy", "single_choice",
        "Python tilida ro'yxat uzunligini qaysi funksiya qaytaradi?",
        "len()", "size()", "count()", "length()", "",
        "A", "", 1, "len() built-in funksiyasi elementlar sonini qaytaradi.", "true",
    ])
    ws.append([
        "Python", "Data Types", "medium", "multiple_choice",
        "Qaysi ma'lumot turlari o'zgarmas (immutable) hisoblanadi?",
        "tuple", "list", "str", "dict", "",
        "A,C", "", 2, "tuple va str o'zgarmas (immutable) turlardir.", "true",
    ])
    ws.append([
        "English", "Grammar", "easy", "true_false",
        "'She don't like coffee' gapi grammatik jihatdan to'g'ri.",
        "", "", "", "", "",
        "false", "", 1, "To'g'ri shakli: 'She doesn't like coffee'.", "true",
    ])
    ws.append([
        "Geography", "Capitals", "easy", "short_answer",
        "O'zbekiston poytaxti qaysi shahar?",
        "", "", "", "", "",
        "Toshkent|Tashkent", "", 1, "O'zbekiston poytaxti — Toshkent.", "true",
    ])
    ws.append([
        "Math", "Geometry", "medium", "numeric",
        "Pi sonining qiymatini 2 xona aniqlikda yozing.",
        "", "", "", "", "",
        "3.14", "0.01", 2, "Pi ≈ 3.14159 (3.13 dan 3.15 gacha qabul qilinadi).", "true",
    ])

    buf = io.BytesIO()
    wb.save(buf)
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="savollar_shablon.xlsx"'},
    )


@router.post("/quiz-questions/import-xlsx")
async def import_quiz_questions_xlsx(
    file: UploadFile = File(...),
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    raw = await file.read(MAX_XLSX_IMPORT_BYTES + 1)
    if len(raw) > MAX_XLSX_IMPORT_BYTES:
        raise HTTPException(status_code=413, detail="XLSX file exceeds 5 MB limit")

    try:
        wb = load_workbook(io.BytesIO(raw), read_only=True, data_only=True)
        ws = wb.active
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Invalid XLSX workbook") from exc

    rows_iter = ws.iter_rows(values_only=True)
    header_row = next(rows_iter, None)
    if not header_row:
        raise HTTPException(status_code=400, detail="Empty workbook")

    col_idx = {
        str(cell).strip().lower(): i
        for i, cell in enumerate(header_row)
        if cell is not None and str(cell).strip()
    }
    if "question_type" not in col_idx or "text" not in col_idx or "correct_answer" not in col_idx:
        raise HTTPException(
            status_code=400,
            detail="Missing required columns: question_type, text, correct_answer",
        )

    def _cell(row: tuple[Any, ...], name: str, default: Any = None) -> Any:
        i = col_idx.get(name)
        if i is None or i >= len(row):
            return default
        val = row[i]
        return default if val is None else val

    created = 0
    errors: list[dict[str, Any]] = []

    for row_num, row in enumerate(rows_iter, start=2):
        if not any(c is not None and str(c).strip() for c in row):
            continue
        try:
            qtype = str(_cell(row, "question_type", "")).strip().lower()
            text_val = str(_cell(row, "text", "")).strip()
            subject = str(_cell(row, "subject", "General")).strip() or "General"
            topic = str(_cell(row, "topic", "")).strip()
            difficulty = str(_cell(row, "difficulty", "medium")).strip().lower() or "medium"
            explanation = _cell(row, "explanation")
            explanation_str = str(explanation).strip() if explanation not in (None, "") else None
            points_raw = _cell(row, "points", 1)
            points = Decimal(str(points_raw).strip().replace(",", ".")) if str(points_raw).strip() else Decimal("1")
            shared_raw = str(_cell(row, "is_shared", "true")).strip().lower()
            is_shared = shared_raw not in {"false", "0", "no", "yo'q"}

            options: list[dict[str, str]] = []
            for key_letter in ("A", "B", "C", "D", "E"):
                opt_val = _cell(row, f"option_{key_letter.lower()}")
                if opt_val is not None and str(opt_val).strip():
                    options.append({"key": key_letter, "label": str(opt_val).strip()})

            raw_correct = _cell(row, "correct_answer", "")
            raw_tol = _cell(row, "tolerance", 0)
            correct_dict: dict[str, Any]
            if qtype == "single_choice":
                correct_dict = {"key": str(raw_correct).strip().upper()}
            elif qtype == "multiple_choice":
                correct_dict = {"keys": [k.strip().upper() for k in str(raw_correct).split(",") if k.strip()]}
            elif qtype == "true_false":
                correct_dict = {"value": str(raw_correct).strip().lower()}
            elif qtype == "short_answer":
                correct_dict = {"accepted": [s.strip() for s in str(raw_correct).split("|") if s.strip()]}
            elif qtype == "numeric":
                correct_dict = {"value": raw_correct, "tolerance": raw_tol}
            else:
                raise ValueError(f"Unsupported question_type '{qtype}'")

            cleaned = sanitize_and_validate_question_payload(
                question_type=qtype,
                subject=subject,
                topic=topic,
                difficulty=difficulty,
                text=text_val,
                options=options,
                correct_answer=correct_dict,
                points=points,
                explanation=explanation_str,
            )
            db.add(QuizQuestion(owner_id=current_user.id, is_shared=is_shared, **cleaned))
            created += 1
        except Exception as exc:
            errors.append({"row": row_num, "error": str(exc)})

    await db.commit()
    return {"created": created, "errors": errors}


@router.get("/quiz-questions/export-xlsx")
async def export_quiz_questions_xlsx(
    subject: str | None = Query(default=None),
    topic: str | None = Query(default=None),
    difficulty: QuizDifficulty | None = Query(default=None),
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(QuizQuestion).order_by(QuizQuestion.subject.asc(), QuizQuestion.topic.asc())
    if current_user.role != UserRole.SUPER_ADMIN:
        stmt = stmt.where(
            or_(QuizQuestion.owner_id == current_user.id, QuizQuestion.is_shared.is_(True))
        )
    if subject:
        stmt = stmt.where(QuizQuestion.subject == subject)
    if topic:
        stmt = stmt.where(QuizQuestion.topic == topic)
    if difficulty:
        stmt = stmt.where(QuizQuestion.difficulty == difficulty.value)

    rows = (await db.scalars(stmt)).all()
    wb = Workbook()
    ws = wb.active
    ws.title = "Savollar banki"
    append_safe_xlsx_row(ws, _XLSX_HEADERS)

    for q in rows:
        opts_by_key = {str(o.get("key")).upper(): str(o.get("label", "")) for o in (q.options_json or [])}
        ca = q.correct_answer_json or {}
        tol = ""
        if q.question_type == "single_choice":
            correct_str = str(ca.get("key", ""))
        elif q.question_type == "multiple_choice":
            correct_str = ",".join(ca.get("keys") or [])
        elif q.question_type == "true_false":
            correct_str = "true" if ca.get("value") else "false"
        elif q.question_type == "short_answer":
            correct_str = "|".join(ca.get("accepted") or [])
        elif q.question_type == "numeric":
            correct_str = str(ca.get("value", ""))
            tol = str(ca.get("tolerance", 0))
        else:
            correct_str = ""

        append_safe_xlsx_row(ws, [
            q.subject,
            q.topic,
            q.difficulty,
            q.question_type,
            q.text,
            opts_by_key.get("A", ""),
            opts_by_key.get("B", ""),
            opts_by_key.get("C", ""),
            opts_by_key.get("D", ""),
            opts_by_key.get("E", ""),
            correct_str,
            tol,
            float(q.points),
            q.explanation or "",
            "true" if q.is_shared else "false",
        ])

    buf = io.BytesIO()
    wb.save(buf)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="savollar_banki_{stamp}.xlsx"'},
    )


# ---------------------------------------------------------------------------
# Student Quiz Attempt Flow (Server-Enforced)
# ---------------------------------------------------------------------------


async def _load_quiz_assignment_for_user(
    db: AsyncSession,
    assignment_id: uuid.UUID,
    user: User,
    *,
    require_teach_access: bool = False,
) -> Assignment:
    assignment = await db.get(Assignment, assignment_id)
    if not assignment or assignment.assignment_type != AssignmentType.QUIZ:
        raise HTTPException(status_code=404, detail="Quiz assignment not found")
    await ensure_group_access(
        db,
        user,
        assignment.group_id,
        require_teach_access=require_teach_access,
        check_payment_lock=False,
    )

    if user.role == UserRole.STUDENT:
        if not assignment.is_published:
            raise HTTPException(status_code=403, detail="Quiz is not published yet")
        await ensure_student_lesson_and_payment_access(
            db,
            user.id,
            assignment.group_id,
            assignment.lesson_id,
        )
    return assignment


async def _count_student_graded_attempts(
    db: AsyncSession,
    assignment_id: uuid.UUID,
    student_id: uuid.UUID,
) -> int:
    rows = list(
        (
            await db.scalars(
                select(QuizAttempt).where(
                    QuizAttempt.assignment_id == assignment_id,
                    QuizAttempt.student_id == student_id,
                    QuizAttempt.status == "graded",
                )
            )
        ).all()
    )
    return len(rows)


@router.get("/quizzes/{assignment_id}/summary")
async def get_quiz_summary(
    assignment_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    assignment = await _load_quiz_assignment_for_user(db, assignment_id, current_user)
    settings = parse_quiz_settings(assignment)
    now = datetime.now(timezone.utc)

    attempts = list(
        (
            await db.scalars(
                select(QuizAttempt)
                .where(
                    QuizAttempt.assignment_id == assignment.id,
                    QuizAttempt.student_id == current_user.id,
                )
                .order_by(QuizAttempt.attempt_number.desc())
            )
        ).all()
    )

    changed = False
    for att in attempts:
        if await _auto_finalize_if_expired(db, att, assignment, now):
            changed = True
    if changed:
        await db.commit()

    open_attempt = next((a for a in attempts if a.status == "in_progress"), None)
    completed = [a for a in attempts if a.status == "graded"]
    allow_late = bool((assignment.settings_json or {}).get("allow_late_submission", False))
    past_due = _is_assignment_past_due(assignment, now) and not allow_late

    question_count = (
        len(settings.question_ids)
        if settings.selection_mode == "fixed"
        else (settings.random_count or 0)
    )

    return {
        "assignment_id": assignment.id,
        "title": assignment.title,
        "instructions": assignment.instructions,
        "max_score": float(assignment.max_score),
        "due_at": assignment.due_at,
        "is_past_due": past_due,
        "question_count": question_count,
        "time_limit_minutes": settings.time_limit_minutes,
        "max_attempts": settings.max_attempts,
        "attempts_used": len(completed),
        "attempts_remaining": max(0, settings.max_attempts - len(completed)),
        "pass_score_pct": settings.pass_score_pct,
        "show_correct_answers": settings.show_correct_answers,
        "score_policy": settings.score_policy,
        "open_attempt_id": open_attempt.id if open_attempt else None,
        "open_attempt_remaining_seconds": (
            _remaining_seconds(open_attempt, now) if open_attempt else None
        ),
        "attempts": [
            {
                "attempt_id": a.id,
                "attempt_number": a.attempt_number,
                "status": a.status,
                "started_at": a.started_at,
                "submitted_at": a.submitted_at,
                "auto_submitted": a.auto_submitted,
                "raw_score": float(a.raw_score),
                "raw_max_score": float(a.raw_max_score),
                "scaled_score": float(a.scaled_score),
                "percentage": float(a.percentage),
                "passed": a.passed,
                "can_view_answers": can_reveal_correct_answers(
                    assignment, a, now, attempts_used=len(completed)
                ),
            }
            for a in attempts
        ],
    }


@router.post("/quizzes/{assignment_id}/start")
async def start_quiz_attempt(
    assignment_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    assignment = await _load_quiz_assignment_for_user(db, assignment_id, current_user)
    settings = parse_quiz_settings(assignment)
    now = datetime.now(timezone.utc)

    existing_attempts = list(
        (
            await db.scalars(
                select(QuizAttempt)
                .where(
                    QuizAttempt.assignment_id == assignment.id,
                    QuizAttempt.student_id == current_user.id,
                )
                .order_by(QuizAttempt.attempt_number.desc())
                .with_for_update()
            )
        ).all()
    )

    # 1. Finalize any expired open attempt; return active open attempt if still valid (only 1 open!)
    finalized_any = False
    for att in existing_attempts:
        if att.status == "in_progress":
            if await _auto_finalize_if_expired(db, att, assignment, now):
                finalized_any = True
            else:
                qids = [str(e.get("question_id")) for e in (att.question_order_json or [])]
                qmap = await _load_questions_map(db, qids)
                return _serialize_attempt_response(
                    att, assignment, qmap, reveal_answers=False, now=now
                )
    if finalized_any:
        await db.commit()

    # 2. Enforce due date
    allow_late = bool((assignment.settings_json or {}).get("allow_late_submission", False))
    if current_user.role == UserRole.STUDENT and _is_assignment_past_due(assignment, now) and not allow_late:
        raise HTTPException(
            status_code=403,
            detail="Test muddati tugagan (due date passed)",
        )

    # 3. Enforce max attempts (count both in_progress + graded attempts)
    used_attempts_count = sum(
        1 for a in existing_attempts if a.status in ("in_progress", "graded")
    )
    if used_attempts_count >= settings.max_attempts:
        raise HTTPException(
            status_code=403,
            detail=f"Maksimal urinishlar soni ({settings.max_attempts}) tugadi",
        )

    # 4. Resolve question set (fixed list OR random N from bank by topic/difficulty)
    selected_questions: list[QuizQuestion] = []
    if settings.selection_mode == "fixed":
        qmap_fixed = await _load_questions_map(db, settings.question_ids)
        for qid in settings.question_ids:
            q = qmap_fixed.get(str(qid))
            if q is not None:
                selected_questions.append(q)
        if not selected_questions:
            raise HTTPException(status_code=400, detail="Quiz has no valid questions configured")
        if settings.shuffle_questions:
            random.shuffle(selected_questions)
    else:
        pool_stmt = select(QuizQuestion)
        if assignment.created_by_id is not None:
            pool_stmt = pool_stmt.where(
                or_(
                    QuizQuestion.owner_id == assignment.created_by_id,
                    QuizQuestion.is_shared.is_(True),
                )
            )
        else:
            pool_stmt = pool_stmt.where(QuizQuestion.is_shared.is_(True))
        if settings.filter_subject:
            pool_stmt = pool_stmt.where(QuizQuestion.subject == settings.filter_subject)
        if settings.filter_topic:
            pool_stmt = pool_stmt.where(QuizQuestion.topic == settings.filter_topic)
        if settings.filter_difficulty:
            pool_stmt = pool_stmt.where(QuizQuestion.difficulty == settings.filter_difficulty)

        pool = list((await db.scalars(pool_stmt)).all())
        if not pool:
            raise HTTPException(status_code=400, detail="No matching questions found in question bank")
        count = min(settings.random_count or len(pool), len(pool))
        selected_questions = random.sample(pool, k=count)
        if settings.shuffle_questions:
            random.shuffle(selected_questions)

    # 5. Freeze exact question order & option order for this attempt
    question_order: list[dict[str, Any]] = []
    qmap: dict[str, QuizQuestion] = {}
    for q in selected_questions:
        qmap[str(q.id)] = q
        opt_keys = [str(o.get("key")) for o in (q.options_json or []) if isinstance(o, dict)]
        if (
            settings.shuffle_options
            and opt_keys
            and q.question_type in (QuizQuestionType.SINGLE_CHOICE.value, QuizQuestionType.MULTIPLE_CHOICE.value)
        ):
            random.shuffle(opt_keys)
        question_order.append({"question_id": str(q.id), "option_order": opt_keys})

    # 6. Create Submission (DRAFT) + QuizAttempt (in_progress)
    max_sub_attempt = (
        await db.scalar(
            select(func.max(Submission.attempt_number)).where(
                Submission.assignment_id == assignment.id,
                Submission.student_id == current_user.id,
            )
        )
        or 0
    )
    next_attempt_num = max(max_sub_attempt, len(existing_attempts)) + 1

    sub = Submission(
        assignment_id=assignment.id,
        student_id=current_user.id,
        attempt_number=next_attempt_num,
        status=SubmissionStatus.DRAFT,
    )
    deadline_at = (
        now + timedelta(minutes=settings.time_limit_minutes)
        if settings.time_limit_minutes is not None
        else None
    )
    try:
        db.add(sub)
        await db.flush()
        attempt = QuizAttempt(
            assignment_id=assignment.id,
            submission_id=sub.id,
            student_id=current_user.id,
            attempt_number=next_attempt_num,
            status="in_progress",
            started_at=now,
            deadline_at=deadline_at,
            auto_submitted=False,
            tab_switch_count=0,
            question_order_json=question_order,
            answers_json={},
            grading_details_json=[],
        )
        db.add(attempt)
        await db.commit()
    except IntegrityError:
        await db.rollback()
        existing_open = await db.scalar(
            select(QuizAttempt)
            .where(
                QuizAttempt.assignment_id == assignment.id,
                QuizAttempt.student_id == current_user.id,
                QuizAttempt.status == "in_progress",
            )
            .order_by(QuizAttempt.attempt_number.desc())
        )
        if existing_open is None:
            raise
        open_qids = [str(e.get("question_id")) for e in (existing_open.question_order_json or [])]
        open_qmap = await _load_questions_map(db, open_qids)
        return _serialize_attempt_response(
            existing_open, assignment, open_qmap, reveal_answers=False, now=now
        )

    return _serialize_attempt_response(
        attempt, assignment, qmap, reveal_answers=False, now=now
    )


@router.put("/quiz-attempts/{attempt_id}/answers")
async def autosave_quiz_answers(
    attempt_id: uuid.UUID,
    body: SaveQuizAnswersRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    attempt = await db.get(QuizAttempt, attempt_id)
    if not attempt:
        raise HTTPException(status_code=404, detail="Quiz attempt not found")
    if attempt.student_id != current_user.id:
        raise HTTPException(status_code=403, detail="Cannot modify another student's attempt")
    if attempt.status != "in_progress":
        raise HTTPException(status_code=409, detail="Attempt is already closed")

    assignment = await db.get(Assignment, attempt.assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Quiz assignment not found")
    if current_user.role == UserRole.STUDENT:
        await ensure_student_lesson_and_payment_access(
            db, current_user.id, assignment.group_id, assignment.lesson_id
        )

    now = datetime.now(timezone.utc)

    # Server-enforced time limit (+ 30s grace): ignore late answers and auto-submit!
    if is_attempt_expired(attempt, now):
        qids = [str(e.get("question_id")) for e in (attempt.question_order_json or [])]
        qmap = await _load_questions_map(db, qids)
        sub = await db.get(Submission, attempt.submission_id)
        grade_attempt_against_questions(
            attempt, assignment, qmap, sub, now=now, auto_submitted=True
        )
        await db.commit()
        used = await _count_student_graded_attempts(db, assignment.id, current_user.id)
        reveal = can_reveal_correct_answers(assignment, attempt, now, attempts_used=used)
        return {
            "code": "QUIZ_TIME_OVER",
            "status": "graded",
            "auto_submitted": True,
            "late_answers_ignored": True,
            "detail": "Vaqt tugadi. Kechikkan javoblar qabul qilinmadi va test avtomatik topshirildi.",
            "attempt": _serialize_attempt_response(
                attempt, assignment, qmap, reveal_answers=reveal, now=now
            ),
        }

    # Restrict answer keys strictly to questions in this attempt
    allowed_qids = {str(e.get("question_id")) for e in (attempt.question_order_json or [])}
    sanitized = _sanitize_student_answers_dict(body.answers)
    merged = dict(attempt.answers_json or {})
    for qid, ans_val in sanitized.items():
        if qid in allowed_qids:
            merged[qid] = ans_val
    attempt.answers_json = merged

    if body.tab_switch_count is not None:
        attempt.tab_switch_count = max(attempt.tab_switch_count or 0, body.tab_switch_count)

    await db.commit()
    return {
        "status": "in_progress",
        "auto_submitted": False,
        "saved_at": now,
        "answered_count": len(merged),
        "remaining_seconds": _remaining_seconds(attempt, now),
        "tab_switch_count": attempt.tab_switch_count,
    }


@router.post("/quiz-attempts/{attempt_id}/submit")
async def submit_quiz_attempt(
    attempt_id: uuid.UUID,
    body: SubmitQuizRequest | None = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    attempt = await db.get(QuizAttempt, attempt_id)
    if not attempt:
        raise HTTPException(status_code=404, detail="Quiz attempt not found")
    if attempt.student_id != current_user.id:
        raise HTTPException(status_code=403, detail="Cannot submit another student's attempt")

    assignment = await db.get(Assignment, attempt.assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Quiz assignment not found")
    if current_user.role == UserRole.STUDENT:
        await ensure_student_lesson_and_payment_access(
            db, current_user.id, assignment.group_id, assignment.lesson_id
        )

    now = datetime.now(timezone.utc)
    qids = [str(e.get("question_id")) for e in (attempt.question_order_json or [])]
    qmap = await _load_questions_map(db, qids)

    if attempt.status == "graded":
        used = await _count_student_graded_attempts(db, assignment.id, current_user.id)
        reveal = can_reveal_correct_answers(assignment, attempt, now, attempts_used=used)
        return _serialize_attempt_response(
            attempt, assignment, qmap, reveal_answers=reveal, now=now
        )

    expired = is_attempt_expired(attempt, now)
    if not expired and body is not None:
        if body.answers:
            allowed_qids = {str(e.get("question_id")) for e in (attempt.question_order_json or [])}
            sanitized = _sanitize_student_answers_dict(body.answers)
            merged = dict(attempt.answers_json or {})
            for qid, ans_val in sanitized.items():
                if qid in allowed_qids:
                    merged[qid] = ans_val
            attempt.answers_json = merged
        if body.tab_switch_count is not None:
            attempt.tab_switch_count = max(attempt.tab_switch_count or 0, body.tab_switch_count)

    sub = await db.get(Submission, attempt.submission_id)
    grade_attempt_against_questions(
        attempt,
        assignment,
        qmap,
        sub,
        now=now,
        auto_submitted=expired,
    )
    await db.commit()

    used = await _count_student_graded_attempts(db, assignment.id, current_user.id)
    reveal = can_reveal_correct_answers(assignment, attempt, now, attempts_used=used)
    resp = _serialize_attempt_response(
        attempt, assignment, qmap, reveal_answers=reveal, now=now
    )
    if expired:
        resp["late_answers_ignored"] = True
        resp["code"] = "QUIZ_TIME_OVER"
    return resp


@router.get("/quiz-attempts/{attempt_id}")
async def get_quiz_attempt(
    attempt_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    attempt = await db.get(QuizAttempt, attempt_id)
    if not attempt:
        raise HTTPException(status_code=404, detail="Quiz attempt not found")

    assignment = await db.get(Assignment, attempt.assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Quiz assignment not found")

    is_owner = attempt.student_id == current_user.id
    if not is_owner:
        await ensure_group_access(db, current_user, assignment.group_id, require_teach_access=True)
    elif current_user.role == UserRole.STUDENT:
        await ensure_student_lesson_and_payment_access(
            db, current_user.id, assignment.group_id, assignment.lesson_id
        )

    now = datetime.now(timezone.utc)
    if await _auto_finalize_if_expired(db, attempt, assignment, now):
        await db.commit()

    qids = [str(e.get("question_id")) for e in (attempt.question_order_json or [])]
    qmap = await _load_questions_map(db, qids)
    if current_user.role in (UserRole.TEACHER, UserRole.SUPER_ADMIN) and not is_owner:
        reveal = True
    else:
        used = await _count_student_graded_attempts(db, assignment.id, attempt.student_id)
        reveal = can_reveal_correct_answers(assignment, attempt, now, attempts_used=used)
    return _serialize_attempt_response(
        attempt, assignment, qmap, reveal_answers=reveal, now=now
    )


# ---------------------------------------------------------------------------
# Teacher Results, Per-Question Statistics, Re-grade & XLSX Export
# ---------------------------------------------------------------------------


async def _build_quiz_results_payload(
    db: AsyncSession,
    assignment: Assignment,
) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    settings = parse_quiz_settings(assignment)

    attempts = list(
        (
            await db.scalars(
                select(QuizAttempt)
                .where(QuizAttempt.assignment_id == assignment.id)
                .order_by(QuizAttempt.started_at.desc())
            )
        ).all()
    )

    changed = False
    for att in attempts:
        if await _auto_finalize_if_expired(db, att, assignment, now):
            changed = True
    if changed:
        await db.commit()

    # Load enrolled students + any student who attempted
    enrollments = list(
        (
            await db.scalars(
                select(GroupEnrollment).where(
                    GroupEnrollment.group_id == assignment.group_id,
                    GroupEnrollment.status == EnrollmentStatus.ACTIVE,
                )
            )
        ).all()
    )
    student_ids = {e.student_id for e in enrollments} | {a.student_id for a in attempts}
    users = (
        list((await db.scalars(select(User).where(User.id.in_(list(student_ids))))).all())
        if student_ids
        else []
    )
    users_by_id = {u.id: u for u in users}

    attempts_by_student: dict[uuid.UUID, list[QuizAttempt]] = {}
    for a in attempts:
        attempts_by_student.setdefault(a.student_id, []).append(a)

    student_results: list[dict[str, Any]] = []
    graded_percentages: list[float] = []
    passed_students = 0

    for sid in student_ids:
        u = users_by_id.get(sid)
        s_attempts = sorted(
            attempts_by_student.get(sid, []),
            key=lambda x: x.attempt_number,
            reverse=True,
        )
        graded = [a for a in s_attempts if a.status == "graded"]
        graded_asc = sorted(graded, key=lambda x: x.attempt_number)
        latest = graded[0] if graded else (s_attempts[0] if s_attempts else None)
        best = max(graded, key=lambda x: x.scaled_score) if graded else None
        effective_score = select_score_by_policy(
            [a.scaled_score for a in graded_asc], settings.score_policy
        )

        duration_sec = None
        if latest and latest.started_at and latest.submitted_at:
            duration_sec = max(0, int((latest.submitted_at - latest.started_at).total_seconds()))

        if latest and latest.status == "graded":
            graded_percentages.append(float(latest.percentage))
            if latest.passed:
                passed_students += 1

        student_results.append({
            "student_id": sid,
            "full_name": u.full_name if u else "Unknown",
            "email": u.email if u else "",
            "attempts_count": len(s_attempts),
            "status": latest.status if latest else "not_started",
            "latest_attempt_id": latest.id if latest else None,
            "effective_score": effective_score,
            "latest_score": float(latest.scaled_score) if latest and latest.status == "graded" else None,
            "best_score": float(best.scaled_score) if best else None,
            "raw_score": float(latest.raw_score) if latest and latest.status == "graded" else None,
            "raw_max_score": float(latest.raw_max_score) if latest and latest.status == "graded" else None,
            "percentage": float(latest.percentage) if latest and latest.status == "graded" else None,
            "passed": latest.passed if latest and latest.status == "graded" else None,
            "auto_submitted": latest.auto_submitted if latest else False,
            "tab_switch_count": latest.tab_switch_count if latest else 0,
            "duration_seconds": duration_sec,
            "submitted_at": latest.submitted_at if latest else None,
        })

    student_results.sort(
        key=lambda r: (
            -(r["latest_score"] if r["latest_score"] is not None else -1.0),
            r["full_name"].lower(),
        )
    )

    # Per-question statistics across all graded attempts
    all_qids: set[str] = set(settings.question_ids or [])
    for a in attempts:
        for entry in a.question_order_json or []:
            all_qids.add(str(entry.get("question_id")))
    qmap = await _load_questions_map(db, list(all_qids))

    stats_buckets: dict[str, dict[str, Any]] = {}
    for a in attempts:
        if a.status != "graded":
            continue
        for d in a.grading_details_json or []:
            qid = str(d.get("question_id"))
            b = stats_buckets.setdefault(
                qid,
                {
                    "total_answered": 0,
                    "correct_count": 0,
                    "partial_count": 0,
                    "wrong_choices": Counter(),
                },
            )
            b["total_answered"] += 1
            if d.get("is_correct"):
                b["correct_count"] += 1
            else:
                if d.get("is_partial"):
                    b["partial_count"] += 1
                chosen = d.get("chosen_key_for_stats")
                if chosen:
                    b["wrong_choices"][str(chosen)] += 1

    question_stats: list[dict[str, Any]] = []
    ordered_qids = list(settings.question_ids or []) + [
        qid for qid in stats_buckets.keys() if qid not in (settings.question_ids or [])
    ]
    seen_qids: set[str] = set()
    for qid in ordered_qids:
        if qid in seen_qids:
            continue
        seen_qids.add(qid)
        q = qmap.get(qid)
        if not q:
            continue
        b = stats_buckets.get(
            qid,
            {"total_answered": 0, "correct_count": 0, "partial_count": 0, "wrong_choices": Counter()},
        )
        total_ans = b["total_answered"]
        corr = b["correct_count"]
        correct_rate = round((corr / total_ans) * 100, 1) if total_ans > 0 else 0.0
        most_wrong_opt, most_wrong_cnt = (
            b["wrong_choices"].most_common(1)[0] if b["wrong_choices"] else (None, 0)
        )
        question_stats.append({
            "question_id": qid,
            "subject": q.subject,
            "topic": q.topic,
            "difficulty": q.difficulty,
            "question_type": q.question_type,
            "text": q.text,
            "options_json": q.options_json,
            "correct_answer_json": q.correct_answer_json,
            "points": float(q.points),
            "explanation": q.explanation,
            "total_answered": total_ans,
            "correct_count": corr,
            "partial_count": b["partial_count"],
            "correct_rate_pct": correct_rate,
            "most_chosen_wrong_option": most_wrong_opt,
            "most_chosen_wrong_count": most_wrong_cnt,
        })

    return {
        "assignment": {
            "id": assignment.id,
            "group_id": assignment.group_id,
            "title": assignment.title,
            "max_score": float(assignment.max_score),
            "due_at": assignment.due_at,
            "settings": settings.model_dump(),
        },
        "summary": {
            "total_students": len(student_ids),
            "attempted_students": sum(1 for r in student_results if r["attempts_count"] > 0),
            "passed_students": passed_students,
            "average_pct": round(sum(graded_percentages) / len(graded_percentages), 1)
            if graded_percentages
            else 0.0,
            "highest_pct": max(graded_percentages) if graded_percentages else 0.0,
            "lowest_pct": min(graded_percentages) if graded_percentages else 0.0,
        },
        "student_results": student_results,
        "question_stats": question_stats,
    }


@router.get("/quizzes/{assignment_id}/results")
async def get_quiz_results(
    assignment_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    assignment = await _load_quiz_assignment_for_user(
        db, assignment_id, current_user, require_teach_access=True
    )
    return await _build_quiz_results_payload(db, assignment)


@router.post("/quizzes/{assignment_id}/regrade")
async def regrade_quiz_attempts(
    assignment_id: uuid.UUID,
    body: RegradeQuizRequest,
    request: Request,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    assignment = await _load_quiz_assignment_for_user(
        db, assignment_id, current_user, require_teach_access=True
    )

    question_change_diff: dict[str, Any] = {}
    if body.question_update is not None:
        patch = body.question_update
        q = await db.get(QuizQuestion, patch.question_id)
        if not q:
            raise HTTPException(status_code=404, detail="Question not found")
        if current_user.role != UserRole.SUPER_ADMIN and q.owner_id != current_user.id and not q.is_shared:
            raise HTTPException(status_code=403, detail="No permission to edit this question")

        old_ans = q.correct_answer_json
        old_pts = float(q.points)
        try:
            cleaned = sanitize_and_validate_question_payload(
                question_type=q.question_type,
                subject=q.subject,
                topic=q.topic,
                difficulty=q.difficulty,
                text=q.text,
                options=q.options_json,
                correct_answer=(
                    patch.correct_answer_json
                    if patch.correct_answer_json is not None
                    else q.correct_answer_json
                ),
                points=patch.points if patch.points is not None else q.points,
                explanation=(
                    patch.explanation if patch.explanation is not None else q.explanation
                ),
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        q.correct_answer_json = cleaned["correct_answer_json"]
        q.points = cleaned["points"]
        q.explanation = cleaned["explanation"]
        question_change_diff = {
            "question_id": str(q.id),
            "correct_answer": {"old": old_ans, "new": q.correct_answer_json},
            "points": {"old": old_pts, "new": float(q.points)},
        }

    attempts = list(
        (
            await db.scalars(
                select(QuizAttempt).where(
                    QuizAttempt.assignment_id == assignment.id,
                    QuizAttempt.status == "graded",
                )
            )
        ).all()
    )

    all_qids = list({
        str(e.get("question_id"))
        for a in attempts
        for e in (a.question_order_json or [])
    })
    qmap = await _load_questions_map(db, all_qids)
    now = datetime.now(timezone.utc)

    changed_attempts = 0
    score_changes: list[dict[str, Any]] = []
    for att in attempts:
        old_scaled = float(att.scaled_score)
        old_pct = float(att.percentage)
        sub = await db.get(Submission, att.submission_id)
        grade_attempt_against_questions(
            att,
            assignment,
            qmap,
            sub,
            now=now,
            preserve_submitted_at=True,
        )
        new_scaled = float(att.scaled_score)
        if new_scaled != old_scaled:
            changed_attempts += 1
            score_changes.append({
                "attempt_id": str(att.id),
                "student_id": str(att.student_id),
                "old_score": old_scaled,
                "new_score": new_scaled,
                "old_pct": old_pct,
                "new_pct": float(att.percentage),
            })

    reason_text = sanitize_text(body.reason).strip() if body.reason else ""
    await audit(
        db,
        current_user,
        "quiz.regrade",
        ("assignment", assignment.id),
        f"{role_label_uz(current_user.role)} {current_user.full_name} '{assignment.title}' testini qayta baholadi "
        f"({len(attempts)} ta urinish tekshirildi, {changed_attempts} ta natija o'zgardi)",
        changes={
            "regraded_attempts": {"old": None, "new": len(attempts)},
            "changed_attempts": {"old": None, "new": changed_attempts},
            **({"question_update": question_change_diff} if question_change_diff else {}),
            **({"reason": {"old": None, "new": reason_text}} if reason_text else {}),
        },
        request=request,
    )
    await db.commit()

    return {
        "assignment_id": assignment.id,
        "regraded_attempts": len(attempts),
        "changed_attempts": changed_attempts,
        "changes": score_changes,
    }


@router.get("/quizzes/{assignment_id}/results/export")
async def export_quiz_results_xlsx(
    assignment_id: uuid.UUID,
    request: Request,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    assignment = await _load_quiz_assignment_for_user(
        db, assignment_id, current_user, require_teach_access=True
    )
    data = await _build_quiz_results_payload(db, assignment)

    await audit(
        db,
        current_user,
        "quiz.export",
        ("assignment", assignment.id),
        f"{role_label_uz(current_user.role)} {current_user.full_name} '{assignment.title}' test natijalarini XLSX ga eksport qildi",
        changes={"students": {"old": None, "new": len(data["student_results"])}},
        request=request,
    )
    await db.commit()

    lang = get_request_language(request)
    wb = Workbook()
    ws_s = wb.active
    ws_s.title = "Student Results" if lang == "en" else ("Результаты" if lang == "ru" else "Talabalar natijalari")
    append_safe_xlsx_row(ws_s, QUIZ_RESULTS_STUDENT_HEADERS.get(lang, QUIZ_RESULTS_STUDENT_HEADERS["uz"]))
    for r in data["student_results"]:
        append_safe_xlsx_row(ws_s, [
            r["full_name"],
            r["email"],
            r["status"],
            r["attempts_count"],
            r["latest_score"] if r["latest_score"] is not None else "",
            r["best_score"] if r["best_score"] is not None else "",
            r["percentage"] if r["percentage"] is not None else "",
            "O'tdi" if r["passed"] is True else ("O'tmadi" if r["passed"] is False else ""),
            "Ha" if r["auto_submitted"] else "Yo'q",
            r["tab_switch_count"],
            r["duration_seconds"] if r["duration_seconds"] is not None else "",
            r["submitted_at"].strftime("%Y-%m-%d %H:%M") if r["submitted_at"] else "",
        ])

    ws_q = wb.create_sheet(
        "Question Stats" if lang == "en" else ("Статистика вопросов" if lang == "ru" else "Savollar statistikasi")
    )
    append_safe_xlsx_row(ws_q, QUIZ_RESULTS_QUESTION_HEADERS.get(lang, QUIZ_RESULTS_QUESTION_HEADERS["uz"]))
    for idx, q in enumerate(data["question_stats"], start=1):
        append_safe_xlsx_row(ws_q, [
            idx,
            q["text"],
            q["question_type"],
            q["difficulty"],
            q["points"],
            q["total_answered"],
            q["correct_count"],
            q["partial_count"],
            q["correct_rate_pct"],
            q["most_chosen_wrong_option"] or "",
            q["most_chosen_wrong_count"],
        ])

    buf = io.BytesIO()
    wb.save(buf)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="test_natijalari_{stamp}.xlsx"'},
    )
