from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.v1.endpoints.assignments import IeltsSectionInput, PythonConfigInput
from app.core.database import get_db
from app.core.permissions import ensure_group_access, ensure_group_feature_enabled, require_roles
from app.core.sanitize import sanitize_text
from app.models.assignment import Assignment, IeltsQuestion, IeltsSection, PythonTaskConfig
from app.models.center import AssignmentTemplate
from app.models.course import CourseModule
from app.models.enums import AssignmentType, IeltsQuestionType, UserRole
from app.models.group import StudyGroup
from app.models.lesson import Lesson
from app.models.user import User

router = APIRouter(prefix="/assignment-templates", tags=["Assignment Bank / Topshiriqlar bazasi"])


def _sanitize_nested(value: Any, *, max_length: int = 2000) -> Any:
    if isinstance(value, str):
        return sanitize_text(value, max_length=max_length) or ""
    if isinstance(value, list):
        return [_sanitize_nested(v, max_length=max_length) for v in value]
    if isinstance(value, dict):
        return {
            (sanitize_text(str(k), max_length=120) or str(k)[:120]): _sanitize_nested(v, max_length=max_length)
            for k, v in value.items()
        }
    return value


def _sanitize_ielts_sections(sections: list[IeltsSectionInput]) -> list[dict[str, Any]]:
    sanitized: list[dict[str, Any]] = []
    for s_idx, sec in enumerate(sections):
        sanitized_questions: list[dict[str, Any]] = []
        for q in sec.questions:
            sanitized_questions.append({
                "question_type": q.question_type.value,
                "prompt": sanitize_text(q.prompt, max_length=4000) or "",
                "options_json": _sanitize_nested(q.options_json or {}, max_length=1000),
                "correct_answer_json": (
                    _sanitize_nested(q.correct_answer_json, max_length=1000)
                    if q.correct_answer_json is not None
                    else None
                ),
                "points": str(q.points),
            })
        sanitized.append({
            "title": sanitize_text(sec.title, max_length=220) or f"Section {s_idx + 1}",
            "instructions": sanitize_text(sec.instructions, max_length=4000),
            "passage_text": sanitize_text(sec.passage_text, max_length=20000),
            "questions": sanitized_questions,
        })
    return sanitized


class CreateTemplateRequest(BaseModel):
    title: str = Field(min_length=2, max_length=220)
    subject: str | None = Field(default=None, max_length=120)
    instructions: str | None = None
    assignment_type: AssignmentType
    max_score: Decimal = Field(default=Decimal("100.00"), ge=Decimal("0"))
    is_shared: bool = True
    settings_json: dict[str, Any] = Field(default_factory=dict)
    python_config_json: PythonConfigInput | None = None
    ielts_sections_json: list[IeltsSectionInput] | None = None


class AssignTemplateToGroupRequest(BaseModel):
    group_id: uuid.UUID
    lesson_id: uuid.UUID | None = None
    due_at: datetime | None = None
    custom_title: str | None = Field(default=None, max_length=220)


@router.get("")
async def list_assignment_templates(
    assignment_type: AssignmentType | None = Query(default=None),
    subject: str | None = Query(default=None),
    current_user: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(AssignmentTemplate)
        .options(selectinload(AssignmentTemplate.created_by))
        .order_by(AssignmentTemplate.created_at.desc())
    )
    if current_user.role == UserRole.TEACHER:
        stmt = stmt.where(
            or_(
                AssignmentTemplate.is_shared.is_(True),
                AssignmentTemplate.created_by_id == current_user.id,
            )
        )
    if assignment_type:
        stmt = stmt.where(AssignmentTemplate.assignment_type == assignment_type)
    if subject:
        stmt = stmt.where(AssignmentTemplate.subject.ilike(f"%{subject.strip()}%"))

    rows = (await db.scalars(stmt)).all()
    return [
        {
            "id": t.id,
            "title": t.title,
            "subject": t.subject,
            "instructions": t.instructions,
            "assignment_type": t.assignment_type,
            "max_score": t.max_score,
            "is_shared": t.is_shared,
            "grading_mode": (t.settings_json or {}).get("grading_mode", "manual"),
            "created_by_id": t.created_by_id,
            "created_by_name": t.created_by.full_name if t.created_by else None,
            "created_at": t.created_at,
        }
        for t in rows
    ]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_assignment_template(
    body: CreateTemplateRequest,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    py_json = body.python_config_json.model_dump(mode="json") if body.python_config_json is not None else None
    ielts_json = (
        _sanitize_ielts_sections(body.ielts_sections_json)
        if body.ielts_sections_json is not None
        else None
    )

    tpl = AssignmentTemplate(
        created_by_id=actor.id,
        is_shared=body.is_shared,
        subject=sanitize_text(body.subject, max_length=120),
        title=sanitize_text(body.title, max_length=220) or body.title[:220],
        instructions=sanitize_text(body.instructions, max_length=4000),
        assignment_type=body.assignment_type,
        max_score=body.max_score,
        settings_json=body.settings_json,
        python_config_json=py_json,
        ielts_sections_json=ielts_json,
    )
    db.add(tpl)
    await db.commit()
    return {"id": tpl.id, "title": tpl.title}


@router.post("/from-assignment/{assignment_id}", status_code=status.HTTP_201_CREATED)
async def save_assignment_as_template(
    assignment_id: uuid.UUID,
    is_shared: bool = True,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    """Snapshots an existing group assignment (including Python config or IELTS sections) into the reusable bank."""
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
    await ensure_group_access(db, actor, assignment.group_id, require_teach_access=True)

    group = await db.get(StudyGroup, assignment.group_id)
    py_json = (
        {
            "starter_code": assignment.python_config.starter_code,
            "reference_solution": assignment.python_config.reference_solution,
            "time_limit_ms": assignment.python_config.time_limit_ms,
            "test_cases": assignment.python_config.test_cases,
        }
        if assignment.python_config
        else None
    )
    ielts_json = (
        _sanitize_ielts_sections([
            IeltsSectionInput(
                title=sec.title,
                instructions=sec.instructions,
                passage_text=sec.passage_text,
                questions=[
                    {
                        "question_type": q.question_type,
                        "prompt": q.prompt,
                        "options_json": q.options_json or {},
                        "correct_answer_json": q.correct_answer_json,
                        "points": q.points,
                    }
                    for q in sec.questions
                ],
            )
            for sec in assignment.ielts_sections
        ])
        if assignment.ielts_sections
        else None
    )

    tpl = AssignmentTemplate(
        created_by_id=actor.id,
        is_shared=is_shared,
        subject=group.subject if group else None,
        title=assignment.title,
        instructions=assignment.instructions,
        assignment_type=assignment.assignment_type,
        max_score=assignment.max_score,
        settings_json=assignment.settings_json or {},
        python_config_json=py_json,
        ielts_sections_json=ielts_json,
    )
    db.add(tpl)
    await db.commit()
    return {"id": tpl.id, "title": tpl.title}


@router.post("/{template_id}/assign", status_code=status.HTTP_201_CREATED)
async def assign_template_to_group(
    template_id: uuid.UUID,
    body: AssignTemplateToGroupRequest,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    """Clones a reusable assignment template into a target study group in one click."""
    tpl = await db.get(AssignmentTemplate, template_id)
    if not tpl:
        raise HTTPException(status_code=404, detail="Topshiriq shabloni topilmadi")
    if actor.role == UserRole.TEACHER and not tpl.is_shared and tpl.created_by_id != actor.id:
        raise HTTPException(status_code=403, detail="Ushbu shablonga ruxsatingiz yo'q")

    await ensure_group_access(db, actor, body.group_id, require_teach_access=True)
    if tpl.assignment_type == AssignmentType.PYTHON:
        await ensure_group_feature_enabled(db, actor, body.group_id, "python_compiler_enabled")
    elif tpl.assignment_type == AssignmentType.IELTS:
        await ensure_group_feature_enabled(db, actor, body.group_id, "ielts_module_enabled")

    if body.lesson_id is not None:
        lesson = await db.get(Lesson, body.lesson_id)
        if not lesson:
            raise HTTPException(status_code=404, detail="Dars topilmadi")
        lesson_belongs = False
        if lesson.group_id is not None:
            lesson_belongs = lesson.group_id == body.group_id
        elif lesson.course_module_id is not None:
            target_group = await db.get(StudyGroup, body.group_id)
            if target_group and target_group.course_module_id is not None:
                if lesson.course_module_id == target_group.course_module_id:
                    lesson_belongs = True
                else:
                    lesson_mod = await db.get(CourseModule, lesson.course_module_id)
                    group_mod = await db.get(CourseModule, target_group.course_module_id)
                    if lesson_mod and group_mod and lesson_mod.course_id == group_mod.course_id:
                        lesson_belongs = True
        if not lesson_belongs:
            raise HTTPException(
                status_code=400,
                detail="Tanlangan dars ushbu guruhga tegishli emas.",
            )

    validated_py: PythonConfigInput | None = None
    if tpl.assignment_type == AssignmentType.PYTHON and tpl.python_config_json:
        try:
            validated_py = PythonConfigInput.model_validate(tpl.python_config_json)
        except ValidationError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid template python_config_json: {exc}") from exc

    validated_ielts: list[dict[str, Any]] | None = None
    if tpl.assignment_type == AssignmentType.IELTS and tpl.ielts_sections_json:
        try:
            parsed_sections = [IeltsSectionInput.model_validate(s) for s in tpl.ielts_sections_json]
        except ValidationError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid template ielts_sections_json: {exc}") from exc
        validated_ielts = _sanitize_ielts_sections(parsed_sections)

    assignment = Assignment(
        group_id=body.group_id,
        lesson_id=body.lesson_id,
        created_by_id=actor.id,
        title=(sanitize_text(body.custom_title, max_length=220) if body.custom_title else None) or tpl.title,
        instructions=tpl.instructions,
        assignment_type=tpl.assignment_type,
        max_score=tpl.max_score,
        due_at=body.due_at,
        settings_json=dict(tpl.settings_json or {}),
    )
    db.add(assignment)
    await db.flush()

    if validated_py is not None:
        db.add(PythonTaskConfig(assignment_id=assignment.id, **validated_py.model_dump()))

    if validated_ielts is not None:
        for s_idx, sec_data in enumerate(validated_ielts):
            sec = IeltsSection(
                assignment_id=assignment.id,
                title=sec_data["title"],
                instructions=sec_data["instructions"],
                passage_text=sec_data["passage_text"],
                order_index=s_idx,
            )
            db.add(sec)
            await db.flush()
            for q_idx, q_data in enumerate(sec_data["questions"]):
                db.add(
                    IeltsQuestion(
                        section_id=sec.id,
                        order_index=q_idx,
                        question_type=IeltsQuestionType(q_data["question_type"]),
                        prompt=q_data["prompt"],
                        options_json=dict(q_data["options_json"] or {}),
                        correct_answer_json=q_data["correct_answer_json"],
                        points=Decimal(str(q_data["points"])),
                    )
                )

    await db.commit()
    return {"id": assignment.id, "title": assignment.title, "group_id": body.group_id}


@router.delete("/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_assignment_template(
    template_id: uuid.UUID,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    tpl = await db.get(AssignmentTemplate, template_id)
    if not tpl:
        raise HTTPException(status_code=404, detail="Topshiriq shabloni topilmadi")
    if actor.role == UserRole.TEACHER and tpl.created_by_id != actor.id:
        raise HTTPException(status_code=403, detail="Faqat o'zingiz yaratgan shablonni o'chira olasiz")
    await db.delete(tpl)
    await db.commit()
