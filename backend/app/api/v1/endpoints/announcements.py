from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import ensure_group_access, get_current_user, require_roles
from app.core.sanitize import sanitize_text
from app.models.center import Announcement, AnnouncementRead
from app.models.enums import EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.user import User
from app.services.audit_service import audit, role_label_uz

router = APIRouter(prefix="/announcements", tags=["Announcements / Bildirishnomalar"])


class CreateAnnouncementRequest(BaseModel):
    title: str = Field(min_length=2, max_length=200)
    body: str = Field(min_length=3, max_length=3000)
    priority: Literal["normal", "important", "urgent"] = "normal"
    target_scope: Literal["all", "students", "teachers", "group"] = "all"
    target_group_id: uuid.UUID | None = None


async def _visible_announcements_for_user(db: AsyncSession, user: User) -> list[Announcement]:
    stmt = (
        select(Announcement)
        .options(selectinload(Announcement.target_group), selectinload(Announcement.created_by))
        .order_by(Announcement.created_at.desc())
        .limit(100)
    )
    if user.role in {UserRole.SUPER_ADMIN, UserRole.ADMIN}:
        return list((await db.scalars(stmt)).all())

    if user.role == UserRole.TEACHER:
        group_ids = list(
            (
                await db.scalars(
                    select(GroupTeacher.group_id).where(GroupTeacher.teacher_id == user.id)
                )
            ).all()
        )
        filters = [
            Announcement.target_scope.in_(["all", "teachers"]),
            Announcement.created_by_id == user.id,
        ]
        if group_ids:
            filters.append(Announcement.target_group_id.in_(group_ids))
        stmt = stmt.where(or_(*filters))
        return list((await db.scalars(stmt)).all())

    # Student
    group_ids = list(
        (
            await db.scalars(
                select(GroupEnrollment.group_id).where(
                    GroupEnrollment.student_id == user.id,
                    GroupEnrollment.status == EnrollmentStatus.ACTIVE,
                )
            )
        ).all()
    )
    filters = [Announcement.target_scope.in_(["all", "students"])]
    if group_ids:
        filters.append(Announcement.target_group_id.in_(group_ids))
    stmt = stmt.where(or_(*filters))
    return list((await db.scalars(stmt)).all())


async def _is_announcement_visible_to_user(
    db: AsyncSession,
    user: User,
    ann: Announcement,
) -> bool:
    if user.role in {UserRole.SUPER_ADMIN, UserRole.ADMIN}:
        return True
    if user.role == UserRole.TEACHER:
        if ann.target_scope in {"all", "teachers"} or ann.created_by_id == user.id:
            return True
        if ann.target_scope == "group" and ann.target_group_id is not None:
            assigned = await db.scalar(
                select(GroupTeacher.id).where(
                    GroupTeacher.group_id == ann.target_group_id,
                    GroupTeacher.teacher_id == user.id,
                )
            )
            return assigned is not None
        return False

    # Student
    if ann.target_scope in {"all", "students"}:
        return True
    if ann.target_scope == "group" and ann.target_group_id is not None:
        enrolled = await db.scalar(
            select(GroupEnrollment.id).where(
                GroupEnrollment.group_id == ann.target_group_id,
                GroupEnrollment.student_id == user.id,
                GroupEnrollment.status == EnrollmentStatus.ACTIVE,
            )
        )
        return enrolled is not None
    return False


@router.get("")
async def list_announcements(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    rows = await _visible_announcements_for_user(db, current_user)
    if not rows:
        return {"unread_count": 0, "items": []}

    ann_ids = [r.id for r in rows]
    read_ids = set(
        (
            await db.scalars(
                select(AnnouncementRead.announcement_id).where(
                    AnnouncementRead.user_id == current_user.id,
                    AnnouncementRead.announcement_id.in_(ann_ids),
                )
            )
        ).all()
    )

    items = []
    unread_count = 0
    for r in rows:
        is_read = (r.id in read_ids) or (r.created_by_id == current_user.id)
        if not is_read:
            unread_count += 1
        items.append({
            "id": r.id,
            "title": r.title,
            "body": r.body,
            "priority": r.priority,
            "target_scope": r.target_scope,
            "target_group_id": r.target_group_id,
            "target_group_name": r.target_group.name if r.target_group else None,
            "created_by_id": r.created_by_id,
            "created_by_name": r.created_by.full_name if r.created_by else "Ma'muriyat",
            "created_at": r.created_at,
            "is_read": is_read,
        })
    return {"unread_count": unread_count, "items": items}


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_announcement(
    body: CreateAnnouncementRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    if body.target_scope == "group":
        if not body.target_group_id:
            if actor.role == UserRole.TEACHER:
                raise HTTPException(
                    status_code=403,
                    detail="Ustoz faqat o'z guruhlariga e'lon yubora oladi.",
                )
            raise HTTPException(status_code=400, detail="Guruh tanlanishi kerak")
        target_group = await db.get(StudyGroup, body.target_group_id)
        if not target_group:
            raise HTTPException(status_code=404, detail="Guruh topilmadi")
        if actor.role == UserRole.TEACHER:
            await ensure_group_access(db, actor, body.target_group_id, require_teach_access=True)
    elif actor.role == UserRole.TEACHER:
        raise HTTPException(
            status_code=403,
            detail="Ustoz faqat o'z guruhlariga e'lon yubora oladi.",
        )

    ann = Announcement(
        title=sanitize_text(body.title, max_length=200) or body.title[:200],
        body=sanitize_text(body.body, max_length=3000) or "",
        priority=body.priority,
        target_scope=body.target_scope,
        target_group_id=body.target_group_id if body.target_scope == "group" else None,
        created_by_id=actor.id,
    )
    db.add(ann)
    await db.flush()
    await audit(
        db,
        actor,
        "announcement.create",
        ("announcement", ann.id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{ann.title}' e'lonini yaratdi (auditoriya: {ann.target_scope})",
        changes={
            "title": {"old": None, "new": ann.title},
            "priority": {"old": None, "new": ann.priority},
            "target_scope": {"old": None, "new": ann.target_scope},
            "target_group_id": {"old": None, "new": ann.target_group_id},
        },
        request=request,
    )
    await db.commit()
    return {"id": ann.id, "title": ann.title}


@router.post("/{announcement_id}/read")
async def mark_announcement_read(
    announcement_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    ann = await db.get(Announcement, announcement_id)
    if not ann or not await _is_announcement_visible_to_user(db, current_user, ann):
        raise HTTPException(status_code=404, detail="E'lon topilmadi")

    existing = await db.scalar(
        select(AnnouncementRead).where(
            AnnouncementRead.announcement_id == announcement_id,
            AnnouncementRead.user_id == current_user.id,
        )
    )
    if not existing:
        db.add(
            AnnouncementRead(
                announcement_id=announcement_id,
                user_id=current_user.id,
                read_at=datetime.now(timezone.utc),
            )
        )
        await db.commit()
    return {"status": "read"}


@router.post("/read-all")
async def mark_all_announcements_read(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    rows = await _visible_announcements_for_user(db, current_user)
    if not rows:
        return {"marked": 0}
    ann_ids = [r.id for r in rows]
    already = set(
        (
            await db.scalars(
                select(AnnouncementRead.announcement_id).where(
                    AnnouncementRead.user_id == current_user.id,
                    AnnouncementRead.announcement_id.in_(ann_ids),
                )
            )
        ).all()
    )
    now = datetime.now(timezone.utc)
    marked = 0
    for aid in ann_ids:
        if aid not in already:
            db.add(AnnouncementRead(announcement_id=aid, user_id=current_user.id, read_at=now))
            marked += 1
    await db.commit()
    return {"marked": marked}


@router.delete("/{announcement_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_announcement(
    announcement_id: uuid.UUID,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.TEACHER)),
    db: AsyncSession = Depends(get_db),
):
    ann = await db.get(Announcement, announcement_id)
    if not ann:
        raise HTTPException(status_code=404, detail="E'lon topilmadi")
    if actor.role == UserRole.TEACHER and ann.created_by_id != actor.id:
        raise HTTPException(status_code=403, detail="Faqat o'zingiz yaratgan e'lonni o'chira olasiz")
    ann_title = ann.title
    ann_scope = ann.target_scope
    await db.delete(ann)
    await audit(
        db,
        actor,
        "announcement.delete",
        ("announcement", announcement_id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{ann_title}' e'lonini o'chirdi",
        changes={"title": {"old": ann_title, "new": None}, "target_scope": {"old": ann_scope, "new": None}},
        request=request,
    )
    await db.commit()
