from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, Header, HTTPException, Request, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import (
    ensure_group_access,
    ensure_group_feature_enabled,
    get_current_user,
    require_roles,
)
from app.core.sanitize import safe_download_filename, sanitize_text
from app.core.storage import get_storage_provider, stream_and_save_upload
from app.models.assignment import Assignment, IeltsQuestion, IeltsSection, PythonTaskConfig
from app.models.enums import (
    AssignmentType,
    EnrollmentStatus,
    IeltsQuestionType,
    MaterialType,
    PythonRuntime,
    SubmissionStatus,
    UserRole,
)
from app.models.group import GroupEnrollment, StudyGroup
from app.models.lesson import Lesson, MediaAsset
from app.models.submission import (
    IeltsAnswer,
    PythonSubmission,
    Submission,
    SubmissionComment,
    SubmissionFile,
)
from app.models.user import User
from app.services.audit_service import audit, role_label_uz
from app.services.lesson_access_service import (
    get_group_unlocked_lesson_ids,
    is_lesson_unlocked_for_group,
)
from app.services.quiz_service import QuizSettingsModel

router = APIRouter(tags=["Assignments & Submissions"])

MAX_HOMEWORK_FILES_PER_SUBMISSION = 5
MAX_SUBMISSIONS_PER_ASSIGNMENT = 10

OBJECTIVE_IELTS_TYPES = {
    IeltsQuestionType.MULTIPLE_CHOICE,
    IeltsQuestionType.TRUE_FALSE_NOT_GIVEN,
    IeltsQuestionType.YES_NO_NOT_GIVEN,
    IeltsQuestionType.MATCHING_HEADINGS,
    IeltsQuestionType.GAP_FILL,
    IeltsQuestionType.SUMMARY_COMPLETION,
}


def _ensure_student_can_open_assignment(assignment: Assignment) -> None:
    if not assignment.is_published:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Assignment is not published yet",
        )


def _is_past_due(assignment: Assignment) -> bool:
    if assignment.due_at is None:
        return False
    due = assignment.due_at
    if due.tzinfo is None:
        due = due.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) > due


def _ensure_student_can_submit_assignment(assignment: Assignment) -> None:
    _ensure_student_can_open_assignment(assignment)
    allow_late = bool((assignment.settings_json or {}).get("allow_late_submission", False))
    if _is_past_due(assignment) and not allow_late:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Assignment due date has passed and late submissions are not allowed",
        )


def _can_reveal_ielts_results(assignment: Assignment, sub: Submission) -> bool:
    if sub.status == SubmissionStatus.GRADED:
        return True
    if bool((assignment.settings_json or {}).get("results_published", False)):
        return True
    return _is_past_due(assignment)


async def _ensure_student_lesson_unlocked_for_assignment(
    db: AsyncSession, assignment: Assignment
) -> None:
    if assignment.lesson_id is None:
        return
    group = await db.get(StudyGroup, assignment.group_id)
    lesson = await db.get(Lesson, assignment.lesson_id)
    if not group or not lesson:
        return
    unlock = await is_lesson_unlocked_for_group(db, group, lesson)
    if not unlock.is_unlocked:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=unlock.lock_reason
            or "Ushbu vazifa biriktirilgan dars hali ochilmagan. Ustoz darsni 'O'tildi' deb belgilaganda ochiladi.",
        )


def _tag_client_reported_test_results(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    tagged: list[dict[str, Any]] = []
    for item in results:
        if isinstance(item, dict):
            tagged.append({**item, "source": "client_reported", "client_reported": True})
    return tagged


def _has_non_empty_json_value(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, (int, float, Decimal, bool)):
        return True
    if isinstance(value, (list, tuple, set)):
        return any(_has_non_empty_json_value(v) for v in value)
    if isinstance(value, dict):
        return any(_has_non_empty_json_value(v) for v in value.values())
    return bool(value)


def _compute_python_public_auto_score(
    assignment: Assignment,
    test_results: list[dict[str, Any]] | None,
) -> tuple[Decimal, int, int] | None:
    """
    Computes a provisional score proportional to passed PUBLIC test cases only.
    Hidden test cases are never counted from client-reported data.
    """
    py_cfg = getattr(assignment, "python_config", None)
    configured_cases = list(py_cfg.test_cases or []) if py_cfg else []
    public_cases = [
        tc for tc in configured_cases if isinstance(tc, dict) and not tc.get("is_hidden")
    ]
    if not public_cases:
        return None

    hidden_ids = {
        str(tc["id"])
        for tc in configured_cases
        if isinstance(tc, dict) and tc.get("is_hidden") and tc.get("id") is not None
    }
    hidden_names = {
        str(tc["name"])
        for tc in configured_cases
        if isinstance(tc, dict) and tc.get("is_hidden") and tc.get("name") is not None
    }

    public_id_to_idx: dict[str, int] = {}
    public_name_to_idx: dict[str, int] = {}
    for idx, tc in enumerate(public_cases):
        if tc.get("id") is not None:
            public_id_to_idx[str(tc["id"])] = idx
        if tc.get("name") is not None:
            public_name_to_idx[str(tc["name"])] = idx

    has_identifiers = bool(public_id_to_idx or public_name_to_idx)
    matched_public_indices: set[int] = set()

    for pos, item in enumerate(test_results or []):
        if not isinstance(item, dict):
            continue
        if item.get("is_hidden"):
            continue
        if item.get("passed") is not True:
            continue

        item_id = str(item["id"]) if item.get("id") is not None else None
        item_name = str(item["name"]) if item.get("name") is not None else None
        if (item_id and item_id in hidden_ids) or (item_name and item_name in hidden_names):
            continue

        if has_identifiers:
            if item_id is not None and item_id in public_id_to_idx:
                matched_public_indices.add(public_id_to_idx[item_id])
            elif item_name is not None and item_name in public_name_to_idx:
                matched_public_indices.add(public_name_to_idx[item_name])
        elif pos < len(public_cases):
            matched_public_indices.add(pos)

    total_public = len(public_cases)
    passed_public = min(len(matched_public_indices), total_public)
    proportional = (
        (Decimal(passed_public) * assignment.max_score) / Decimal(total_public)
    ).quantize(Decimal("0.01"))
    final_score = min(assignment.max_score, max(Decimal("0.00"), proportional))
    return final_score, passed_public, total_public


def _apply_auto_grade_if_enabled(
    assignment: Assignment,
    sub: Submission,
    *,
    objective_points: Decimal | None = None,
    file_count: int | None = None,
    source_code: str | None = None,
    test_results: list[dict[str, Any]] | None = None,
    has_ielts_content: bool | None = None,
) -> str | None:
    """
    When grading_mode == 'auto', grades non-empty submissions within [0, max_score]:
      - Never awards points for empty submissions (empty code / no files / empty text).
      - PYTHON + auto: scores proportionally from passed PUBLIC test cases only,
        marks it 'auto_client_reported', and keeps status SUBMITTED for teacher confirmation.
      - FILE + auto: scores only when at least one file is uploaded.
      - IELTS + auto: scores objective answers (or auto_grade_score for non-empty writing).
    """
    settings = assignment.settings_json or {}
    if settings.get("grading_mode") != "auto":
        return None

    now = datetime.now(timezone.utc)

    if assignment.assignment_type == AssignmentType.PYTHON:
        py_sub = getattr(sub, "python_submission", None)
        effective_code = source_code if source_code is not None else (py_sub.source_code if py_sub else "")
        if not (effective_code or "").strip():
            return None
        effective_results = (
            test_results
            if test_results is not None
            else (py_sub.test_results_json if py_sub else [])
        )
        computed = _compute_python_public_auto_score(assignment, effective_results)
        if computed is None:
            return None
        final_score, passed_public, total_public = computed
        sub.score = final_score
        sub.status = SubmissionStatus.SUBMITTED
        sub.graded_at = None
        sub.teacher_feedback = (
            f"auto_client_reported ({passed_public}/{total_public} public test o'tdi — o'qituvchi tasdiqlashi kerak)"
        )
        return "auto_client_reported"

    if assignment.assignment_type == AssignmentType.FILE_UPLOAD:
        effective_files = file_count if file_count is not None else len(getattr(sub, "files", []) or [])
        if effective_files < 1:
            return None
    elif assignment.assignment_type == AssignmentType.IELTS:
        if has_ielts_content is None:
            answers = getattr(sub, "ielts_answers", []) or []
            has_ielts_content = any(_has_non_empty_json_value(a.answer_json) for a in answers)
        if not has_ielts_content:
            return None
        if objective_points is not None:
            final_score = min(assignment.max_score, max(Decimal("0"), objective_points))
            sub.score = final_score
            sub.status = SubmissionStatus.GRADED
            sub.graded_at = now
            sub.teacher_feedback = "Avtomatik baholandi (test javoblari asosida)"
            return "auto"

    raw_auto = settings.get("auto_grade_score", assignment.max_score)
    try:
        auto_score = Decimal(str(raw_auto))
    except (InvalidOperation, TypeError, ValueError):
        auto_score = assignment.max_score
    final_score = min(assignment.max_score, max(Decimal("0"), auto_score))
    sub.score = final_score
    sub.status = SubmissionStatus.GRADED
    sub.graded_at = now
    sub.teacher_feedback = "Avtomatik baholandi (topshiriq yuklangani asosida)"
    return "auto"


class PythonConfigInput(BaseModel):
    starter_code: str = ""
    reference_solution: str | None = None
    time_limit_ms: int = 5000
    test_cases: list[dict[str, Any]] = Field(default_factory=list)


class IeltsQuestionInput(BaseModel):
    question_type: IeltsQuestionType
    prompt: str
    options_json: dict[str, Any] = Field(default_factory=dict)
    correct_answer_json: dict[str, Any] | None = None
    points: Decimal = Decimal("1.00")


class IeltsSectionInput(BaseModel):
    title: str
    instructions: str | None = None
    passage_text: str | None = None
    questions: list[IeltsQuestionInput] = Field(default_factory=list)


class CreateAssignmentRequest(BaseModel):
    title: str
    instructions: str | None = None
    lesson_id: uuid.UUID | None = None
    assignment_type: AssignmentType
    max_score: Decimal = Decimal("100.00")
    due_at: datetime | None = None
    settings_json: dict[str, Any] = Field(default_factory=dict)
    python_config: PythonConfigInput | None = None
    ielts_sections: list[IeltsSectionInput] = Field(default_factory=list)


class UpdateAssignmentRequest(BaseModel):
    title: str | None = None
    instructions: str | None = None
    lesson_id: uuid.UUID | None = None
    max_score: Decimal | None = None
    due_at: datetime | None = None
    is_published: bool | None = None
    settings_json: dict[str, Any] | None = None
    python_config: PythonConfigInput | None = None
    ielts_sections: list[IeltsSectionInput] | None = None


class SubmitPythonRequest(BaseModel):
    source_code: str
    stdout: str | None = None
    stderr: str | None = None
    exit_code: int | None = None
    execution_runtime: PythonRuntime = PythonRuntime.PYODIDE
    execution_time_ms: int | None = None
    test_results_json: list[dict[str, Any]] = Field(default_factory=list)


class IeltsAnswerItem(BaseModel):
    question_id: uuid.UUID
    answer_json: dict[str, Any]


class SubmitIeltsRequest(BaseModel):
    answers: list[IeltsAnswerItem]


class GradeSubmissionRequest(BaseModel):
    score: Decimal
    teacher_feedback: str | None = None


class AutoGradeRequest(BaseModel):
    mode: Literal["objective", "fixed_score"] = "fixed_score"
    score: Decimal | None = None
    grade_missing_zero: bool = False
    overwrite_graded: bool = False
    teacher_feedback: str | None = None


class CommentCreateRequest(BaseModel):
    body: str = Field(min_length=1, max_length=2000)


@router.get("/groups/{group_id}/assignments")
async def list_group_assignments(
    group_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, group_id)
    stmt = select(Assignment).where(Assignment.group_id == group_id).order_by(Assignment.created_at.desc())
    if current_user.role == UserRole.STUDENT:
        stmt = stmt.where(Assignment.is_published.is_(True))
    rows = (await db.scalars(stmt)).all()

    linked_lesson_ids = list({a.lesson_id for a in rows if a.lesson_id is not None})
    unlock_map = (
        await get_group_unlocked_lesson_ids(db, group_id, linked_lesson_ids)
        if linked_lesson_ids
        else {}
    )
    lesson_titles = (
        {
            l.id: l.title
            for l in (await db.scalars(select(Lesson).where(Lesson.id.in_(linked_lesson_ids)))).all()
        }
        if linked_lesson_ids
        else {}
    )

    is_staff = current_user.role != UserRole.STUDENT
    total_students = 0
    sub_stats: dict[uuid.UUID, dict[str, set[uuid.UUID]]] = {}
    if is_staff and rows:
        total_students = (
            await db.scalar(
                select(func.count(GroupEnrollment.id)).where(
                    GroupEnrollment.group_id == group_id,
                    GroupEnrollment.status == EnrollmentStatus.ACTIVE,
                )
            )
            or 0
        )
        all_subs = (
            await db.scalars(
                select(Submission).where(Submission.assignment_id.in_([a.id for a in rows]))
            )
        ).all()
        for s in all_subs:
            bucket = sub_stats.setdefault(s.assignment_id, {"submitted": set(), "graded": set()})
            if s.attempt_number > 0:
                bucket["submitted"].add(s.student_id)
            if s.status == SubmissionStatus.GRADED:
                bucket["graded"].add(s.student_id)

    output = []
    for a in rows:
        if a.lesson_id is not None and a.lesson_id in unlock_map:
            unlock = unlock_map[a.lesson_id]
            is_unlocked = unlock.is_unlocked
            lock_reason = unlock.lock_reason
        else:
            is_unlocked = True
            lock_reason = None
        grading_mode = (a.settings_json or {}).get("grading_mode", "manual")
        entry: dict[str, Any] = {
            "id": a.id,
            "title": a.title,
            "assignment_type": a.assignment_type,
            "max_score": a.max_score,
            "due_at": a.due_at,
            "lesson_id": a.lesson_id,
            "lesson_title": lesson_titles.get(a.lesson_id) if a.lesson_id else None,
            "grading_mode": grading_mode,
            "is_unlocked": is_unlocked,
            "lock_reason": lock_reason,
        }
        if is_staff:
            st = sub_stats.get(a.id, {"submitted": set(), "graded": set()})
            entry["total_students"] = total_students
            entry["submitted_count"] = len(st["submitted"])
            entry["graded_count"] = len(st["graded"])
        output.append(entry)
    return output


@router.post("/groups/{group_id}/assignments", status_code=status.HTTP_201_CREATED)
async def create_assignment(
    group_id: uuid.UUID,
    body: CreateAssignmentRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    await ensure_group_access(db, current_user, group_id, require_teach_access=True)

    if body.assignment_type == AssignmentType.PYTHON:
        await ensure_group_feature_enabled(db, current_user, group_id, "python_compiler_enabled")
    elif body.assignment_type == AssignmentType.IELTS:
        await ensure_group_feature_enabled(db, current_user, group_id, "ielts_module_enabled")

    settings_to_save = dict(body.settings_json or {})
    if body.assignment_type == AssignmentType.QUIZ:
        try:
            qcfg = QuizSettingsModel.model_validate(settings_to_save.get("quiz") or {})
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"Invalid quiz settings: {exc}") from exc
        if qcfg.selection_mode == "fixed" and not qcfg.question_ids:
            raise HTTPException(status_code=400, detail="Fixed quiz requires at least one question_id")
        if qcfg.selection_mode == "random" and not qcfg.random_count:
            raise HTTPException(status_code=400, detail="Random quiz requires random_count >= 1")
        settings_to_save["quiz"] = qcfg.model_dump()
        settings_to_save["grading_mode"] = "auto"

    assignment = Assignment(
        group_id=group_id,
        lesson_id=body.lesson_id,
        created_by_id=current_user.id,
        title=body.title,
        instructions=body.instructions,
        assignment_type=body.assignment_type,
        max_score=body.max_score,
        due_at=body.due_at,
        settings_json=settings_to_save,
    )
    db.add(assignment)
    await db.flush()

    if body.assignment_type == AssignmentType.PYTHON and body.python_config:
        db.add(PythonTaskConfig(assignment_id=assignment.id, **body.python_config.model_dump()))

    if body.assignment_type == AssignmentType.IELTS:
        for s_idx, sec in enumerate(body.ielts_sections):
            section = IeltsSection(
                assignment_id=assignment.id,
                title=sec.title,
                instructions=sec.instructions,
                passage_text=sec.passage_text,
                order_index=s_idx,
            )
            db.add(section)
            await db.flush()
            for q_idx, q in enumerate(sec.questions):
                db.add(IeltsQuestion(section_id=section.id, order_index=q_idx, **q.model_dump()))

    await db.commit()
    return {"id": assignment.id, "assignment_type": assignment.assignment_type}


@router.get("/assignments/{assignment_id}")
async def get_assignment_detail(
    assignment_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Assignment)
        .options(
            selectinload(Assignment.python_config),
            selectinload(Assignment.ielts_sections).selectinload(IeltsSection.questions),
        )
        .where(Assignment.id == assignment_id)
    )
    assignment = await db.scalar(stmt)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")

    await ensure_group_access(db, current_user, assignment.group_id)
    is_student = current_user.role == UserRole.STUDENT
    if is_student:
        _ensure_student_can_open_assignment(assignment)
        await _ensure_student_lesson_unlocked_for_assignment(db, assignment)

    python_payload = None
    if assignment.python_config:
        visible_tests = [
            tc for tc in assignment.python_config.test_cases
            if not (is_student and isinstance(tc, dict) and tc.get("is_hidden"))
        ]
        python_payload = {
            "starter_code": assignment.python_config.starter_code,
            "time_limit_ms": assignment.python_config.time_limit_ms,
            "test_cases": visible_tests,
            **({} if is_student else {"reference_solution": assignment.python_config.reference_solution}),
        }

    ielts_payload = [
        {
            "id": sec.id,
            "title": sec.title,
            "instructions": sec.instructions,
            "passage_text": sec.passage_text,
            "questions": [
                {
                    "id": q.id,
                    "question_type": q.question_type,
                    "prompt": q.prompt,
                    "options_json": q.options_json,
                    "points": q.points,
                    **({} if is_student else {"correct_answer_json": q.correct_answer_json}),
                }
                for q in sec.questions
            ],
        }
        for sec in assignment.ielts_sections
    ]

    exposed_settings = dict(assignment.settings_json or {})
    if is_student and assignment.assignment_type == AssignmentType.QUIZ:
        quiz_cfg = dict(exposed_settings.get("quiz") or {})
        quiz_cfg.pop("question_ids", None)
        exposed_settings["quiz"] = quiz_cfg

    return {
        "id": assignment.id,
        "title": assignment.title,
        "instructions": assignment.instructions,
        "lesson_id": assignment.lesson_id,
        "assignment_type": assignment.assignment_type,
        "max_score": assignment.max_score,
        "due_at": assignment.due_at,
        "settings_json": exposed_settings,
        "python_config": python_payload,
        "ielts_sections": ielts_payload,
    }


@router.put("/assignments/{assignment_id}")
async def update_assignment(
    assignment_id: uuid.UUID,
    body: UpdateAssignmentRequest,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Assignment)
        .options(
            selectinload(Assignment.python_config),
            selectinload(Assignment.ielts_sections).selectinload(IeltsSection.questions),
        )
        .where(Assignment.id == assignment_id)
    )
    assignment = await db.scalar(stmt)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
    await ensure_group_access(db, current_user, assignment.group_id, require_teach_access=True)

    if body.title is not None:
        assignment.title = body.title
    if body.instructions is not None:
        assignment.instructions = body.instructions
    if "lesson_id" in body.model_fields_set:
        assignment.lesson_id = body.lesson_id
    if body.max_score is not None:
        assignment.max_score = body.max_score
    if "due_at" in body.model_fields_set:
        assignment.due_at = body.due_at
    if body.is_published is not None:
        assignment.is_published = body.is_published
    if body.settings_json is not None:
        settings_to_save = dict(body.settings_json)
        if assignment.assignment_type == AssignmentType.QUIZ and "quiz" in settings_to_save:
            try:
                qcfg = QuizSettingsModel.model_validate(settings_to_save.get("quiz") or {})
            except Exception as exc:
                raise HTTPException(status_code=422, detail=f"Invalid quiz settings: {exc}") from exc
            if qcfg.selection_mode == "fixed" and not qcfg.question_ids:
                raise HTTPException(status_code=400, detail="Fixed quiz requires at least one question_id")
            if qcfg.selection_mode == "random" and not qcfg.random_count:
                raise HTTPException(status_code=400, detail="Random quiz requires random_count >= 1")
            settings_to_save["quiz"] = qcfg.model_dump()
        assignment.settings_json = settings_to_save

    if assignment.assignment_type == AssignmentType.PYTHON and body.python_config is not None:
        if assignment.python_config:
            assignment.python_config.starter_code = body.python_config.starter_code
            assignment.python_config.reference_solution = body.python_config.reference_solution
            assignment.python_config.time_limit_ms = body.python_config.time_limit_ms
            assignment.python_config.test_cases = body.python_config.test_cases
        else:
            db.add(PythonTaskConfig(assignment_id=assignment.id, **body.python_config.model_dump()))

    if assignment.assignment_type == AssignmentType.IELTS and body.ielts_sections is not None:
        for old_sec in list(assignment.ielts_sections):
            await db.delete(old_sec)
        await db.flush()
        for s_idx, sec in enumerate(body.ielts_sections):
            section = IeltsSection(
                assignment_id=assignment.id,
                title=sec.title,
                instructions=sec.instructions,
                passage_text=sec.passage_text,
                order_index=s_idx,
            )
            db.add(section)
            await db.flush()
            for q_idx, q in enumerate(sec.questions):
                db.add(IeltsQuestion(section_id=section.id, order_index=q_idx, **q.model_dump()))

    await db.commit()
    return {"id": assignment.id, "title": assignment.title}


@router.delete("/assignments/{assignment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_assignment(
    assignment_id: uuid.UUID,
    current_user: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    assignment = await db.get(Assignment, assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
    await ensure_group_access(db, current_user, assignment.group_id, require_teach_access=True)
    await db.delete(assignment)
    await db.commit()


@router.get("/assignments/{assignment_id}/my-submission")
async def get_my_submission(
    assignment_id: uuid.UUID,
    student: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    assignment = await db.get(Assignment, assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
    await ensure_group_access(db, student, assignment.group_id)
    _ensure_student_can_open_assignment(assignment)
    await _ensure_student_lesson_unlocked_for_assignment(db, assignment)

    stmt = (
        select(Submission)
        .options(
            selectinload(Submission.python_submission),
            selectinload(Submission.ielts_answers),
            selectinload(Submission.files).selectinload(SubmissionFile.media_asset),
            selectinload(Submission.comments),
        )
        .where(Submission.assignment_id == assignment_id, Submission.student_id == student.id)
        .order_by(Submission.attempt_number.desc())
        .limit(1)
    )
    sub = await db.scalar(stmt)
    if not sub:
        return None

    reveal_ielts = _can_reveal_ielts_results(assignment, sub)
    return {
        "id": sub.id,
        "attempt_number": sub.attempt_number,
        "status": sub.status,
        "submitted_at": sub.submitted_at,
        "score": sub.score,
        "teacher_feedback": sub.teacher_feedback,
        "graded_at": sub.graded_at,
        "results_visible": reveal_ielts,
        "python_submission": (
            {
                "source_code": sub.python_submission.source_code,
                "stdout": sub.python_submission.stdout,
                "stderr": sub.python_submission.stderr,
                "execution_runtime": sub.python_submission.execution_runtime,
                "test_results_json": sub.python_submission.test_results_json,
                "results_source": "client_reported",
            }
            if sub.python_submission
            else None
        ),
        "ielts_answers": [
            {
                "question_id": a.question_id,
                "answer_json": a.answer_json,
                "word_count": a.word_count,
                "is_correct": a.is_correct if reveal_ielts else None,
                "awarded_points": a.awarded_points if reveal_ielts else None,
                "teacher_note": a.teacher_note,
            }
            for a in sub.ielts_answers
        ],
        "files": [
            {"id": f.id, "filename": f.media_asset.original_filename, "size_bytes": f.media_asset.size_bytes}
            for f in sub.files
        ],
        "comments": [
            {"id": c.id, "author_id": c.author_id, "body": c.body, "created_at": c.created_at}
            for c in sub.comments
        ],
    }


@router.post("/assignments/{assignment_id}/submit/files", status_code=status.HTTP_201_CREATED)
async def submit_file_assignment(
    assignment_id: uuid.UUID,
    files: list[UploadFile] = File(...),
    student: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    assignment = await db.get(Assignment, assignment_id)
    if not assignment or assignment.assignment_type != AssignmentType.FILE_UPLOAD:
        raise HTTPException(status_code=404, detail="File upload assignment not found")
    await ensure_group_access(db, student, assignment.group_id)
    _ensure_student_can_submit_assignment(assignment)
    await _ensure_student_lesson_unlocked_for_assignment(db, assignment)

    if not files:
        raise HTTPException(status_code=400, detail="At least one file is required")
    if len(files) > MAX_HOMEWORK_FILES_PER_SUBMISSION:
        raise HTTPException(
            status_code=400,
            detail=f"Maximum {MAX_HOMEWORK_FILES_PER_SUBMISSION} files allowed per submission",
        )

    existing_count = (
        await db.scalar(
            select(func.count(Submission.id)).where(
                Submission.assignment_id == assignment.id,
                Submission.student_id == student.id,
            )
        )
        or 0
    )
    if existing_count >= MAX_SUBMISSIONS_PER_ASSIGNMENT:
        raise HTTPException(
            status_code=400,
            detail=f"Maximum {MAX_SUBMISSIONS_PER_ASSIGNMENT} submissions allowed per assignment",
        )

    next_attempt = (
        await db.scalar(
            select(Submission.attempt_number)
            .where(Submission.assignment_id == assignment.id, Submission.student_id == student.id)
            .order_by(Submission.attempt_number.desc())
            .limit(1)
        )
        or 0
    ) + 1
    sub = Submission(
        assignment_id=assignment.id,
        student_id=student.id,
        attempt_number=next_attempt,
        status=SubmissionStatus.SUBMITTED,
        submitted_at=datetime.now(timezone.utc),
    )
    db.add(sub)
    await db.flush()

    storage = get_storage_provider()
    allowed = {MaterialType.PDF, MaterialType.DOCX, MaterialType.IMAGE}
    saved_keys: list[str] = []
    try:
        for file in files:
            stored = await stream_and_save_upload(
                file,
                storage,
                f"submissions/{assignment.id}/{student.id}",
                allowed_types=allowed,
            )
            saved_keys.append(stored.storage_key)
            asset = MediaAsset(
                uploaded_by_id=student.id,
                storage_backend=storage.backend,
                storage_key=stored.storage_key,
                original_filename=file.filename or f"homework{stored.extension}",
                mime_type=stored.mime_type,
                file_extension=stored.extension,
                size_bytes=stored.size_bytes,
                sha256_checksum=stored.sha256_checksum,
            )
            db.add(asset)
            await db.flush()
            db.add(SubmissionFile(submission_id=sub.id, media_asset_id=asset.id))
    except Exception:
        for saved_key in saved_keys:
            await storage.delete(saved_key)
        raise

    _apply_auto_grade_if_enabled(assignment, sub, file_count=len(saved_keys))
    await db.commit()
    return {"submission_id": sub.id, "status": sub.status, "file_count": len(saved_keys), "score": sub.score}


@router.post("/assignments/{assignment_id}/submit/python", status_code=status.HTTP_201_CREATED)
async def submit_python_assignment(
    assignment_id: uuid.UUID,
    body: SubmitPythonRequest,
    student: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    assignment = await db.scalar(
        select(Assignment)
        .options(selectinload(Assignment.python_config))
        .where(Assignment.id == assignment_id)
    )
    if not assignment or assignment.assignment_type != AssignmentType.PYTHON:
        raise HTTPException(status_code=404, detail="Python assignment not found")
    await ensure_group_access(db, student, assignment.group_id)
    _ensure_student_can_submit_assignment(assignment)
    await _ensure_student_lesson_unlocked_for_assignment(db, assignment)

    existing_count = (
        await db.scalar(
            select(func.count(Submission.id)).where(
                Submission.assignment_id == assignment.id,
                Submission.student_id == student.id,
            )
        )
        or 0
    )
    if existing_count >= MAX_SUBMISSIONS_PER_ASSIGNMENT:
        raise HTTPException(
            status_code=400,
            detail=f"Maximum {MAX_SUBMISSIONS_PER_ASSIGNMENT} submissions allowed per assignment",
        )

    next_attempt = (
        await db.scalar(
            select(Submission.attempt_number)
            .where(Submission.assignment_id == assignment.id, Submission.student_id == student.id)
            .order_by(Submission.attempt_number.desc())
            .limit(1)
        )
        or 0
    ) + 1
    sub = Submission(
        assignment_id=assignment.id,
        student_id=student.id,
        attempt_number=next_attempt,
        status=SubmissionStatus.SUBMITTED,
        submitted_at=datetime.now(timezone.utc),
    )
    db.add(sub)
    await db.flush()
    payload = body.model_dump()
    payload["execution_runtime"] = PythonRuntime.PYODIDE
    payload["test_results_json"] = _tag_client_reported_test_results(body.test_results_json)
    db.add(PythonSubmission(submission_id=sub.id, **payload))
    grading_source = _apply_auto_grade_if_enabled(
        assignment,
        sub,
        source_code=body.source_code,
        test_results=body.test_results_json,
    )
    await db.commit()
    return {
        "submission_id": sub.id,
        "status": sub.status,
        "score": sub.score,
        "grading_source": grading_source,
    }


@router.post("/assignments/{assignment_id}/submit/ielts", status_code=status.HTTP_201_CREATED)
async def submit_ielts_assignment(
    assignment_id: uuid.UUID,
    body: SubmitIeltsRequest,
    student: User = Depends(require_roles(UserRole.STUDENT)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Assignment)
        .options(selectinload(Assignment.ielts_sections).selectinload(IeltsSection.questions))
        .where(Assignment.id == assignment_id)
    )
    assignment = await db.scalar(stmt)
    if not assignment or assignment.assignment_type != AssignmentType.IELTS:
        raise HTTPException(status_code=404, detail="IELTS assignment not found")
    await ensure_group_access(db, student, assignment.group_id)
    _ensure_student_can_submit_assignment(assignment)
    await _ensure_student_lesson_unlocked_for_assignment(db, assignment)

    raw_max_attempts = (assignment.settings_json or {}).get("max_attempts", 1)
    try:
        max_attempts = max(1, int(raw_max_attempts))
    except (TypeError, ValueError):
        max_attempts = 1

    existing_count = (
        await db.scalar(
            select(func.count(Submission.id)).where(
                Submission.assignment_id == assignment.id,
                Submission.student_id == student.id,
            )
        )
        or 0
    )
    if existing_count >= max_attempts:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Maximum IELTS attempts ({max_attempts}) reached for this assignment",
        )

    question_map = {q.id: q for sec in assignment.ielts_sections for q in sec.questions}

    next_attempt = (
        await db.scalar(
            select(Submission.attempt_number)
            .where(Submission.assignment_id == assignment.id, Submission.student_id == student.id)
            .order_by(Submission.attempt_number.desc())
            .limit(1)
        )
        or 0
    ) + 1
    sub = Submission(
        assignment_id=assignment.id,
        student_id=student.id,
        attempt_number=next_attempt,
        status=SubmissionStatus.SUBMITTED,
        submitted_at=datetime.now(timezone.utc),
    )
    db.add(sub)
    await db.flush()

    total_objective_points = Decimal("0.00")
    has_objective = False
    for item in body.answers:
        q = question_map.get(item.question_id)
        if not q:
            raise HTTPException(status_code=400, detail=f"Unknown question_id: {item.question_id}")

        word_count = None
        is_correct = None
        awarded_points = None

        if q.question_type in {IeltsQuestionType.WRITING_TASK_1, IeltsQuestionType.WRITING_TASK_2}:
            essay = str(item.answer_json.get("text", "")).strip()
            word_count = len(essay.split()) if essay else 0
        elif q.question_type in OBJECTIVE_IELTS_TYPES and q.correct_answer_json is not None:
            is_correct = item.answer_json == q.correct_answer_json
            awarded_points = q.points if is_correct else Decimal("0.00")
            total_objective_points += awarded_points
            has_objective = True

        db.add(
            IeltsAnswer(
                submission_id=sub.id,
                question_id=q.id,
                answer_json=item.answer_json,
                word_count=word_count,
                is_correct=is_correct,
                awarded_points=awarded_points,
            )
        )

    has_ielts_content = any(_has_non_empty_json_value(item.answer_json) for item in body.answers)
    _apply_auto_grade_if_enabled(
        assignment,
        sub,
        objective_points=total_objective_points if has_objective else None,
        has_ielts_content=has_ielts_content,
    )
    await db.commit()
    return {"submission_id": sub.id, "status": sub.status, "score": sub.score}


@router.get("/assignments/{assignment_id}/submissions")
async def list_assignment_submissions(
    assignment_id: uuid.UUID,
    teacher: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    assignment = await db.get(Assignment, assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
    await ensure_group_access(db, teacher, assignment.group_id, require_teach_access=True)

    stmt = (
        select(Submission)
        .options(
            selectinload(Submission.python_submission),
            selectinload(Submission.ielts_answers),
            selectinload(Submission.files).selectinload(SubmissionFile.media_asset),
            selectinload(Submission.comments),
        )
        .where(Submission.assignment_id == assignment_id)
        .order_by(Submission.submitted_at.desc().nullslast())
    )
    subs = (await db.scalars(stmt)).all()
    return [
        {
            "id": s.id,
            "student_id": s.student_id,
            "status": s.status,
            "submitted_at": s.submitted_at,
            "score": s.score,
            "teacher_feedback": s.teacher_feedback,
            "python_submission": (
                {
                    "source_code": s.python_submission.source_code,
                    "stdout": s.python_submission.stdout,
                    "stderr": s.python_submission.stderr,
                    "execution_runtime": s.python_submission.execution_runtime,
                    "test_results_json": s.python_submission.test_results_json,
                    "results_source": "client_reported",
                }
                if s.python_submission
                else None
            ),
            "ielts_answers": [
                {
                    "question_id": a.question_id,
                    "answer_json": a.answer_json,
                    "word_count": a.word_count,
                    "is_correct": a.is_correct,
                    "awarded_points": a.awarded_points,
                }
                for a in s.ielts_answers
            ],
            "files": [
                {"id": f.id, "filename": f.media_asset.original_filename, "size_bytes": f.media_asset.size_bytes}
                for f in s.files
            ],
            "comments": [
                {"id": c.id, "author_id": c.author_id, "body": c.body, "created_at": c.created_at}
                for c in s.comments
            ],
        }
        for s in subs
    ]


@router.get("/submission-files/{file_id}/content")
async def download_submission_file(
    file_id: uuid.UUID,
    range_header: str | None = Header(default=None, alias="Range"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(SubmissionFile)
        .options(
            selectinload(SubmissionFile.media_asset),
            selectinload(SubmissionFile.submission).selectinload(Submission.assignment),
        )
        .where(SubmissionFile.id == file_id)
    )
    sf = await db.scalar(stmt)
    if not sf or not sf.media_asset:
        raise HTTPException(status_code=404, detail="Submission file not found")

    if current_user.role == UserRole.STUDENT and sf.submission.student_id != current_user.id:
        raise HTTPException(status_code=403, detail="Cannot access another student's file")
    await ensure_group_access(db, current_user, sf.submission.assignment.group_id)

    storage = get_storage_provider()
    return storage.build_download_response(
        sf.media_asset.storage_key,
        media_type=sf.media_asset.mime_type,
        headers={
            "Content-Disposition": f'attachment; filename="{safe_download_filename(sf.media_asset.original_filename)}"',
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "X-Content-Type-Options": "nosniff",
        },
        range_header=range_header,
    )


@router.patch("/submissions/{submission_id}/grade")
async def grade_submission(
    submission_id: uuid.UUID,
    body: GradeSubmissionRequest,
    request: Request,
    teacher: User = Depends(require_roles(UserRole.TEACHER, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Submission)
        .options(selectinload(Submission.assignment))
        .where(Submission.id == submission_id)
    )
    sub = await db.scalar(stmt)
    if not sub:
        raise HTTPException(status_code=404, detail="Submission not found")
    await ensure_group_access(db, teacher, sub.assignment.group_id, require_teach_access=True)

    if body.score < Decimal("0") or body.score > sub.assignment.max_score:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Score must be between 0 and {sub.assignment.max_score}",
        )

    old_score = sub.score
    old_status = sub.status.value if sub.status else None
    sub.score = body.score
    sub.teacher_feedback = sanitize_text(body.teacher_feedback, max_length=4000)
    sub.status = SubmissionStatus.GRADED
    sub.graded_by_id = teacher.id
    sub.graded_at = datetime.now(timezone.utc)

    group = await db.get(StudyGroup, sub.assignment.group_id)
    student = await db.get(User, sub.student_id)
    group_label = group.name if group else str(sub.assignment.group_id)
    student_label = student.full_name if student else str(sub.student_id)
    action = "grade.create" if old_score is None else "grade.update"
    if old_score is None:
        summary = f"{role_label_uz(teacher.role)} {teacher.full_name} '{group_label}' guruhida {student_label} ga {body.score} ball qo'ydi"
    else:
        summary = f"{role_label_uz(teacher.role)} {teacher.full_name} '{group_label}' guruhida {student_label} bahosini {old_score} dan {body.score} ga o'zgartirdi"
    await audit(
        db,
        teacher,
        action,
        ("submission", sub.id),
        summary,
        changes={
            "score": {"old": old_score, "new": body.score},
            "status": {"old": old_status, "new": SubmissionStatus.GRADED.value},
            "assignment_id": {"old": None, "new": sub.assignment_id},
            "student_id": {"old": None, "new": sub.student_id},
        },
        request=request,
    )
    await db.commit()
    return {"submission_id": sub.id, "score": sub.score, "status": sub.status}


@router.get("/assignments/{assignment_id}/roster")
async def get_assignment_roster(
    assignment_id: uuid.UUID,
    teacher: User = Depends(require_roles(UserRole.TEACHER, UserRole.ADMIN, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns ALL actively enrolled students in the assignment's group alongside their submission status
    (not_submitted / submitted / graded), attempt count, score, and latest submission payload.
    """
    assignment = await db.get(Assignment, assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
    await ensure_group_access(db, teacher, assignment.group_id, require_teach_access=True)
    group = await db.get(StudyGroup, assignment.group_id)

    enrollments = (
        await db.scalars(
            select(GroupEnrollment)
            .options(selectinload(GroupEnrollment.student))
            .where(
                GroupEnrollment.group_id == assignment.group_id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
            )
        )
    ).all()

    subs = (
        await db.scalars(
            select(Submission)
            .options(
                selectinload(Submission.python_submission),
                selectinload(Submission.ielts_answers),
                selectinload(Submission.files).selectinload(SubmissionFile.media_asset),
                selectinload(Submission.comments),
            )
            .where(Submission.assignment_id == assignment_id)
            .order_by(Submission.attempt_number.asc(), Submission.created_at.asc())
        )
    ).all()

    subs_by_student: dict[uuid.UUID, list[Submission]] = {}
    for s in subs:
        subs_by_student.setdefault(s.student_id, []).append(s)

    roster_items = []
    counts = {"total": 0, "not_submitted": 0, "submitted": 0, "graded": 0}
    sorted_enrollments = sorted(
        enrollments,
        key=lambda e: (e.student.full_name.lower() if e.student else ""),
    )

    for en in sorted_enrollments:
        student = en.student
        if not student:
            continue
        student_subs = subs_by_student.get(en.student_id, [])
        attempts = sum(1 for s in student_subs if s.attempt_number > 0)
        latest = student_subs[-1] if student_subs else None

        if latest is None:
            row_status = "not_submitted"
        elif latest.status == SubmissionStatus.GRADED:
            row_status = "graded"
        else:
            row_status = "submitted"

        counts["total"] += 1
        counts[row_status] += 1

        sub_payload = (
            {
                "id": latest.id,
                "student_id": latest.student_id,
                "status": latest.status,
                "submitted_at": latest.submitted_at,
                "score": latest.score,
                "teacher_feedback": latest.teacher_feedback,
                "graded_at": latest.graded_at,
                "python_submission": (
                    {
                        "source_code": latest.python_submission.source_code,
                        "stdout": latest.python_submission.stdout,
                        "stderr": latest.python_submission.stderr,
                        "execution_runtime": latest.python_submission.execution_runtime,
                        "test_results_json": latest.python_submission.test_results_json,
                        "results_source": "client_reported",
                    }
                    if latest.python_submission
                    else None
                ),
                "ielts_answers": [
                    {
                        "question_id": a.question_id,
                        "answer_json": a.answer_json,
                        "word_count": a.word_count,
                        "is_correct": a.is_correct,
                        "awarded_points": a.awarded_points,
                    }
                    for a in latest.ielts_answers
                ],
                "files": [
                    {
                        "id": f.id,
                        "filename": f.media_asset.original_filename,
                        "size_bytes": f.media_asset.size_bytes,
                    }
                    for f in latest.files
                    if f.media_asset
                ],
                "comments": [
                    {
                        "id": c.id,
                        "author_id": c.author_id,
                        "body": c.body,
                        "created_at": c.created_at,
                    }
                    for c in latest.comments
                ],
            }
            if latest
            else None
        )

        roster_items.append({
            "student_id": student.id,
            "full_name": student.full_name,
            "email": student.email,
            "status": row_status,
            "attempts": attempts,
            "score": latest.score if latest else None,
            "submitted_at": latest.submitted_at if latest else None,
            "submission": sub_payload,
        })

    return {
        "assignment": {
            "id": assignment.id,
            "group_id": assignment.group_id,
            "group_name": group.name if group else "",
            "title": assignment.title,
            "assignment_type": assignment.assignment_type,
            "max_score": assignment.max_score,
            "due_at": assignment.due_at,
            "grading_mode": (assignment.settings_json or {}).get("grading_mode", "manual"),
        },
        "counts": counts,
        "students": roster_items,
    }


@router.post("/assignments/{assignment_id}/students/{student_id}/grade")
async def grade_student_direct(
    assignment_id: uuid.UUID,
    student_id: uuid.UUID,
    body: GradeSubmissionRequest,
    request: Request,
    teacher: User = Depends(require_roles(UserRole.TEACHER, UserRole.ADMIN, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """Grades any actively enrolled student directly from the roster (even without a prior file upload)."""
    assignment = await db.get(Assignment, assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
    await ensure_group_access(db, teacher, assignment.group_id, require_teach_access=True)

    if body.score < Decimal("0") or body.score > assignment.max_score:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Score must be between 0 and {assignment.max_score}",
        )

    enrolled = await db.scalar(
        select(GroupEnrollment.id).where(
            GroupEnrollment.group_id == assignment.group_id,
            GroupEnrollment.student_id == student_id,
            GroupEnrollment.status == EnrollmentStatus.ACTIVE,
        )
    )
    if not enrolled:
        raise HTTPException(status_code=400, detail="Student is not actively enrolled in this group")

    sub = await db.scalar(
        select(Submission)
        .where(Submission.assignment_id == assignment_id, Submission.student_id == student_id)
        .order_by(Submission.attempt_number.desc())
        .limit(1)
    )
    now = datetime.now(timezone.utc)
    old_score = sub.score if sub else None
    old_status = sub.status.value if sub and sub.status else None
    if not sub:
        sub = Submission(
            assignment_id=assignment_id,
            student_id=student_id,
            attempt_number=0,
            status=SubmissionStatus.GRADED,
        )
        db.add(sub)
        await db.flush()

    sub.score = body.score
    sub.teacher_feedback = sanitize_text(body.teacher_feedback, max_length=4000)
    sub.status = SubmissionStatus.GRADED
    sub.graded_by_id = teacher.id
    sub.graded_at = now

    group = await db.get(StudyGroup, assignment.group_id)
    student = await db.get(User, student_id)
    group_label = group.name if group else str(assignment.group_id)
    student_label = student.full_name if student else str(student_id)
    action = "grade.create" if old_score is None else "grade.update"
    if old_score is None:
        summary = f"{role_label_uz(teacher.role)} {teacher.full_name} '{group_label}' guruhida {student_label} ga {body.score} ball qo'ydi"
    else:
        summary = f"{role_label_uz(teacher.role)} {teacher.full_name} '{group_label}' guruhida {student_label} bahosini {old_score} dan {body.score} ga o'zgartirdi"
    await audit(
        db,
        teacher,
        action,
        ("submission", sub.id),
        summary,
        changes={
            "score": {"old": old_score, "new": body.score},
            "status": {"old": old_status, "new": SubmissionStatus.GRADED.value},
            "assignment_id": {"old": None, "new": assignment_id},
            "student_id": {"old": None, "new": student_id},
        },
        request=request,
    )
    await db.commit()
    return {"submission_id": sub.id, "student_id": student_id, "score": sub.score, "status": sub.status}


@router.post("/assignments/{assignment_id}/auto-grade")
async def auto_grade_assignment(
    assignment_id: uuid.UUID,
    body: AutoGradeRequest,
    request: Request,
    teacher: User = Depends(require_roles(UserRole.TEACHER, UserRole.ADMIN, UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """
    Batch auto-grading endpoint supporting two modes:
      - objective: computes IELTS objective points per student's latest submission (capped at max_score)
      - fixed_score: awards `body.score` (default `assignment.max_score`) to all submitted students
    Optionally sets 0 for enrolled students who did not submit (`grade_missing_zero=True`).
    """
    assignment = await db.get(Assignment, assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
    await ensure_group_access(db, teacher, assignment.group_id, require_teach_access=True)

    fixed_score = body.score if body.score is not None else assignment.max_score
    if body.mode == "fixed_score" and (fixed_score < Decimal("0") or fixed_score > assignment.max_score):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Score must be between 0 and {assignment.max_score}",
        )

    enrolled_ids = list(
        (
            await db.scalars(
                select(GroupEnrollment.student_id).where(
                    GroupEnrollment.group_id == assignment.group_id,
                    GroupEnrollment.status == EnrollmentStatus.ACTIVE,
                )
            )
        ).all()
    )

    subs = (
        await db.scalars(
            select(Submission)
            .options(selectinload(Submission.ielts_answers))
            .where(Submission.assignment_id == assignment_id)
            .order_by(Submission.attempt_number.asc())
        )
    ).all()
    latest_by_student: dict[uuid.UUID, Submission] = {}
    for s in subs:
        latest_by_student[s.student_id] = s

    now = datetime.now(timezone.utc)
    feedback = sanitize_text(body.teacher_feedback, max_length=4000) or "Avtomatik baholandi"
    graded_count = 0
    missing_zero_count = 0

    for sid in enrolled_ids:
        sub = latest_by_student.get(sid)
        if sub is None:
            if body.grade_missing_zero:
                db.add(
                    Submission(
                        assignment_id=assignment_id,
                        student_id=sid,
                        attempt_number=0,
                        status=SubmissionStatus.GRADED,
                        score=Decimal("0.00"),
                        teacher_feedback="Topshiriq bajarilmagan (avtomatik 0 ball)",
                        graded_by_id=teacher.id,
                        graded_at=now,
                    )
                )
                missing_zero_count += 1
            continue

        if sub.status == SubmissionStatus.GRADED and not body.overwrite_graded:
            continue

        if body.mode == "objective":
            pts = sum(
                (a.awarded_points or Decimal("0")) for a in sub.ielts_answers
            )
            computed = min(assignment.max_score, max(Decimal("0"), pts))
        else:
            computed = fixed_score

        sub.score = computed
        sub.status = SubmissionStatus.GRADED
        sub.graded_by_id = teacher.id
        sub.graded_at = now
        if not sub.teacher_feedback:
            sub.teacher_feedback = feedback
        graded_count += 1

    group = await db.get(StudyGroup, assignment.group_id)
    group_label = group.name if group else str(assignment.group_id)
    await audit(
        db,
        teacher,
        "grade.bulk",
        ("assignment", assignment.id),
        f"{role_label_uz(teacher.role)} {teacher.full_name} '{group_label}' guruhida '{assignment.title}' topshirig'ini ommaviy baholadi ({graded_count} baholandi, {missing_zero_count} ta 0 ball)",
        changes={
            "mode": {"old": None, "new": body.mode},
            "graded_count": {"old": 0, "new": graded_count},
            "missing_zero_count": {"old": 0, "new": missing_zero_count},
        },
        request=request,
    )
    await db.commit()
    return {
        "assignment_id": assignment_id,
        "mode": body.mode,
        "graded_count": graded_count,
        "missing_zero_count": missing_zero_count,
    }


@router.post("/submissions/{submission_id}/comments", status_code=status.HTTP_201_CREATED)
async def add_submission_comment(
    submission_id: uuid.UUID,
    body: CommentCreateRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(Submission).options(selectinload(Submission.assignment)).where(Submission.id == submission_id)
    sub = await db.scalar(stmt)
    if not sub:
        raise HTTPException(status_code=404, detail="Submission not found")

    if current_user.role == UserRole.STUDENT and sub.student_id != current_user.id:
        raise HTTPException(status_code=403, detail="Cannot comment on another student's submission")
    await ensure_group_access(db, current_user, sub.assignment.group_id)

    comment = SubmissionComment(
        submission_id=sub.id,
        author_id=current_user.id,
        body=sanitize_text(body.body, max_length=2000) or "",
    )
    db.add(comment)
    await db.commit()
    return {"id": comment.id, "body": comment.body, "created_at": comment.created_at}
