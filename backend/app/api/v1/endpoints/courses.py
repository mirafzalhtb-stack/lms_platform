from __future__ import annotations

import uuid
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import get_current_user, require_roles
from app.models.course import Course, CourseModule
from app.models.enums import UserRole
from app.models.group import GroupTeacher, StudyGroup
from app.models.lesson import Lesson
from app.models.user import User

router = APIRouter(tags=["Courses & Level Modules"])


class CreateCourseRequest(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    code: str = Field(min_length=2, max_length=32)
    description: str | None = None
    initial_modules: list[str] = Field(default_factory=list)


class CreateModuleRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    level_code: str | None = Field(default=None, max_length=32)
    description: str | None = None
    order_index: int | None = None


class CreateModuleLessonRequest(BaseModel):
    title: str = Field(min_length=1, max_length=220)
    description: str | None = None
    order_index: int | None = None


def _serialize_course_summary(c: Course, creator_name: str | None) -> dict:
    teacher_names: dict[uuid.UUID, str] = {}
    student_ids: set[uuid.UUID] = set()
    total_lessons = 0
    total_materials = 0
    total_groups = 0

    modules_out = []
    for m in sorted(c.modules, key=lambda x: x.order_index):
        mod_lessons = sorted(m.lessons, key=lambda x: x.order_index)
        total_lessons += len(mod_lessons)
        for l in mod_lessons:
            total_materials += sum(1 for mat in l.materials if mat.override_group_id is None)
        total_groups += len(m.groups)
        for g in m.groups:
            for gt in g.teachers:
                if gt.teacher:
                    teacher_names[gt.teacher.id] = gt.teacher.full_name
            for en in g.enrollments:
                student_ids.add(en.student_id)

        modules_out.append({
            "id": m.id,
            "title": m.title,
            "level_code": m.level_code,
            "description": m.description,
            "order_index": m.order_index,
            "lesson_count": len(mod_lessons),
            "group_count": len(m.groups),
        })

    return {
        "id": c.id,
        "title": c.title,
        "code": c.code,
        "description": c.description,
        "is_active": c.is_active,
        "created_at": c.created_at,
        "created_by_name": creator_name,
        "total_modules": len(modules_out),
        "total_lessons": total_lessons,
        "total_materials": total_materials,
        "total_groups": total_groups,
        "total_students": len(student_ids),
        "teachers": list(teacher_names.values()),
        "modules": modules_out,
    }


@router.get("/courses")
async def list_courses(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Course)
        .options(
            selectinload(Course.modules).selectinload(CourseModule.lessons).selectinload(Lesson.materials),
            selectinload(Course.modules)
            .selectinload(CourseModule.groups)
            .selectinload(StudyGroup.teachers)
            .selectinload(GroupTeacher.teacher),
            selectinload(Course.modules).selectinload(CourseModule.groups).selectinload(StudyGroup.enrollments),
        )
        .order_by(Course.created_at.desc())
    )
    courses = (await db.scalars(stmt)).all()
    creator_ids = {c.created_by_id for c in courses if c.created_by_id}
    creators = (
        {u.id: u.full_name for u in (await db.scalars(select(User).where(User.id.in_(creator_ids)))).all()}
        if creator_ids
        else {}
    )
    return [_serialize_course_summary(c, creators.get(c.created_by_id)) for c in courses]


@router.get("/courses/{course_id}")
async def get_course_detail(
    course_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Course)
        .options(
            selectinload(Course.modules).selectinload(CourseModule.lessons).selectinload(Lesson.materials),
            selectinload(Course.modules)
            .selectinload(CourseModule.groups)
            .selectinload(StudyGroup.teachers)
            .selectinload(GroupTeacher.teacher),
            selectinload(Course.modules).selectinload(CourseModule.groups).selectinload(StudyGroup.enrollments),
        )
        .where(Course.id == course_id)
    )
    course = await db.scalar(stmt)
    if not course:
        raise HTTPException(status_code=404, detail="Course not found")

    creator = await db.get(User, course.created_by_id) if course.created_by_id else None
    summary = _serialize_course_summary(course, creator.full_name if creator else None)

    detailed_modules = []
    all_groups = []
    for m in sorted(course.modules, key=lambda x: x.order_index):
        mod_groups = [
            {
                "id": g.id,
                "name": g.name,
                "code": g.code,
                "module_id": m.id,
                "module_title": m.title,
                "student_count": len(g.enrollments),
                "teachers": [gt.teacher.full_name for gt in g.teachers if gt.teacher],
            }
            for g in m.groups
        ]
        all_groups.extend(mod_groups)
        detailed_modules.append({
            "id": m.id,
            "title": m.title,
            "level_code": m.level_code,
            "description": m.description,
            "order_index": m.order_index,
            "group_count": len(mod_groups),
            "lessons": [
                {
                    "id": l.id,
                    "title": l.title,
                    "description": l.description,
                    "order_index": l.order_index,
                    "materials": [
                        {
                            "id": mat.id,
                            "title": mat.title,
                            "description": mat.description,
                            "material_type": mat.material_type,
                            "youtube_video_id": mat.youtube_video_id,
                            "duration_seconds": mat.duration_seconds,
                            "is_downloadable": mat.is_downloadable,
                        }
                        for mat in sorted(l.materials, key=lambda x: x.order_index)
                        if mat.override_group_id is None
                    ],
                }
                for l in sorted(m.lessons, key=lambda x: x.order_index)
            ],
        })

    return {
        **summary,
        "modules": detailed_modules,
        "groups": all_groups,
    }


@router.post("/courses", status_code=status.HTTP_201_CREATED)
async def create_course(
    body: CreateCourseRequest,
    admin: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    course = Course(
        title=body.title,
        code=body.code.upper(),
        description=body.description,
        created_by_id=admin.id,
    )
    db.add(course)
    await db.flush()

    for idx, mod_title in enumerate(body.initial_modules):
        clean = mod_title.strip()
        if clean:
            db.add(
                CourseModule(
                    course_id=course.id,
                    title=clean,
                    level_code=f"L{idx + 1}",
                    order_index=idx,
                )
            )

    await db.commit()
    return {"id": course.id, "title": course.title, "code": course.code}


@router.delete("/courses/{course_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_course(
    course_id: uuid.UUID,
    _: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    course = await db.get(Course, course_id)
    if not course:
        raise HTTPException(status_code=404, detail="Course not found")
    await db.delete(course)
    await db.commit()


@router.post("/courses/{course_id}/modules", status_code=status.HTTP_201_CREATED)
async def create_course_module(
    course_id: uuid.UUID,
    body: CreateModuleRequest,
    _: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    course = await db.get(Course, course_id)
    if not course:
        raise HTTPException(status_code=404, detail="Course not found")

    existing = (await db.scalars(select(CourseModule).where(CourseModule.course_id == course_id))).all()
    order_idx = body.order_index if body.order_index is not None else len(existing)
    module = CourseModule(
        course_id=course_id,
        title=body.title,
        level_code=body.level_code or f"L{order_idx + 1}",
        description=body.description,
        order_index=order_idx,
    )
    db.add(module)
    await db.commit()
    return {"id": module.id, "title": module.title, "level_code": module.level_code}


@router.delete("/modules/{module_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_course_module(
    module_id: uuid.UUID,
    _: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    module = await db.get(CourseModule, module_id)
    if not module:
        raise HTTPException(status_code=404, detail="Course module not found")
    await db.delete(module)
    await db.commit()


@router.get("/modules/{module_id}/lessons")
async def list_module_shared_lessons(
    module_id: uuid.UUID,
    _: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(Lesson)
        .options(selectinload(Lesson.materials))
        .where(Lesson.course_module_id == module_id)
        .order_by(Lesson.order_index.asc(), Lesson.created_at.asc())
    )
    lessons = (await db.scalars(stmt)).all()
    return [
        {
            "id": l.id,
            "title": l.title,
            "description": l.description,
            "order_index": l.order_index,
            "materials": [
                {
                    "id": m.id,
                    "title": m.title,
                    "material_type": m.material_type,
                    "youtube_video_id": m.youtube_video_id,
                }
                for m in l.materials
                if m.override_group_id is None
            ],
        }
        for l in lessons
    ]


@router.post("/modules/{module_id}/lessons", status_code=status.HTTP_201_CREATED)
async def create_module_shared_lesson(
    module_id: uuid.UUID,
    body: CreateModuleLessonRequest,
    admin: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    module = await db.get(CourseModule, module_id)
    if not module:
        raise HTTPException(status_code=404, detail="Course module not found")

    existing = (await db.scalars(select(Lesson).where(Lesson.course_module_id == module_id))).all()
    lesson = Lesson(
        course_module_id=module_id,
        group_id=None,
        created_by_id=admin.id,
        title=body.title,
        description=body.description,
        order_index=body.order_index if body.order_index is not None else len(existing),
    )
    db.add(lesson)
    await db.commit()
    return {"id": lesson.id, "title": lesson.title}
