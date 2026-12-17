from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import uuid
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.database import get_db
from app.core.permissions import require_roles
from app.core.security import INITIAL_PASSWORD_VALIDITY_DAYS, build_initial_password, hash_password
from app.models.course import CourseModule
from app.models.enums import EnrollmentStatus, UserRole
from app.models.group import GroupEnrollment, GroupTeacher, StudyGroup
from app.models.user import MfaBackupCode, MfaChallenge, RefreshToken, TeacherFeaturePermission, User
from app.services.audit_service import audit, role_label_uz

router = APIRouter(
    prefix="/admin",
    tags=["Admin & Super Admin"],
    dependencies=[Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN))],
)


class CreateUserRequest(BaseModel):
    email: EmailStr
    password: str | None = Field(default=None)
    full_name: str = Field(min_length=2, max_length=150)
    phone: str | None = Field(default=None, max_length=40)
    role: UserRole


class UpdateUserRequest(BaseModel):
    full_name: str | None = Field(default=None, min_length=2, max_length=150)
    phone: str | None = Field(default=None, max_length=40)
    is_active: bool | None = None
    role: UserRole | None = None


class ArchiveGroupRequest(BaseModel):
    is_archived: bool = True


class TeacherFeatureToggleRequest(BaseModel):
    python_compiler_enabled: bool = False
    ielts_module_enabled: bool = False
    server_video_upload_enabled: bool = False


class CreateGroupRequest(BaseModel):
    name: str = Field(min_length=2, max_length=180)
    code: str = Field(min_length=2, max_length=32)
    subject: str | None = None
    description: str | None = None
    monthly_fee: Decimal | None = Field(default=None, ge=Decimal("0"))
    course_module_id: uuid.UUID | None = None
    python_compiler_override: bool | None = None
    ielts_module_override: bool | None = None
    server_video_upload_override: bool | None = None


class UpdateGroupFeeRequest(BaseModel):
    monthly_fee: Decimal | None = Field(default=None, ge=Decimal("0"))


class UpdateEnrollmentBillingRequest(BaseModel):
    custom_monthly_fee: Decimal | None = Field(default=None, ge=Decimal("0"))
    discount_percent: int | None = Field(default=None, ge=0, le=100)
    billing_start_month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    billing_end_month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")


class GroupModuleLinkRequest(BaseModel):
    course_module_id: uuid.UUID | None = None


@router.get("/users")
async def list_users(
    role: UserRole | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(User).options(selectinload(User.feature_permissions)).order_by(User.created_at.desc())
    if role:
        stmt = stmt.where(User.role == role)
    users = (await db.scalars(stmt)).all()
    return [
        {
            "id": u.id,
            "email": u.email,
            "full_name": u.full_name,
            "phone": u.phone,
            "role": u.role,
            "is_active": u.is_active,
            "must_change_password": u.must_change_password,
            "mfa_enabled": bool(u.mfa_enabled),
            "features": (
                {
                    "python_compiler_enabled": u.feature_permissions.python_compiler_enabled,
                    "ielts_module_enabled": u.feature_permissions.ielts_module_enabled,
                    "server_video_upload_enabled": u.feature_permissions.server_video_upload_enabled,
                }
                if u.feature_permissions
                else None
            ),
        }
        for u in users
    ]


@router.post("/users", status_code=status.HTTP_201_CREATED)
async def create_user(
    body: CreateUserRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    if actor.role == UserRole.ADMIN and body.role not in {UserRole.TEACHER, UserRole.STUDENT}:
        raise HTTPException(
            status_code=403,
            detail="Admin faqat Teacher va Student hisoblarini yarata oladi. Admin yaratish uchun Super Admin kerak.",
        )

    exists = await db.scalar(select(User.id).where(User.email == body.email.lower()))
    if exists:
        raise HTTPException(status_code=409, detail="Email already registered")

    now = datetime.now(timezone.utc)
    raw_password = (body.password or "").strip()
    if raw_password:
        if len(raw_password) < 8:
            raise HTTPException(status_code=400, detail="Password must be at least 8 characters")
        plain_pwd = raw_password
        password_type = "custom"
        generated_password = None
        must_change = False
        expires_at = None
    else:
        plain_pwd, is_random = build_initial_password(body.full_name, body.phone)
        password_type = "random" if is_random else "initial"
        generated_password = plain_pwd if is_random else None
        must_change = True
        expires_at = now + timedelta(days=INITIAL_PASSWORD_VALIDITY_DAYS)

    user = User(
        email=body.email.lower(),
        password_hash=hash_password(plain_pwd),
        full_name=body.full_name,
        phone=body.phone.strip() if body.phone else None,
        role=body.role,
        must_change_password=must_change,
        initial_password_expires_at=expires_at,
        created_by_id=actor.id,
    )
    db.add(user)
    await db.flush()

    if user.role == UserRole.TEACHER:
        db.add(TeacherFeaturePermission(teacher_id=user.id, updated_by_id=actor.id))

    await audit(
        db,
        actor,
        "user.create",
        ("user", user.id),
        f"{role_label_uz(actor.role)} {actor.full_name} yangi {role_label_uz(user.role)} hisobini yaratdi: {user.full_name} ({user.email})",
        changes={
            "email": {"old": None, "new": user.email},
            "full_name": {"old": None, "new": user.full_name},
            "role": {"old": None, "new": user.role.value},
            "phone": {"old": None, "new": user.phone},
            "password": {"old": None, "new": "***"},
        },
        request=request,
    )
    await db.commit()
    return {
        "id": user.id,
        "email": user.email,
        "full_name": user.full_name,
        "phone": user.phone,
        "role": user.role,
        "must_change_password": user.must_change_password,
        "password_type": password_type,
        "random_password": generated_password,
    }


@router.patch("/users/{user_id}")
async def update_user(
    user_id: uuid.UUID,
    body: UpdateUserRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if actor.role == UserRole.ADMIN and user.role not in {UserRole.TEACHER, UserRole.STUDENT}:
        raise HTTPException(status_code=403, detail="Admin faqat Teacher va Student hisoblarini tahrirlay oladi.")
    if body.role is not None and body.role != user.role and actor.role != UserRole.SUPER_ADMIN:
        raise HTTPException(status_code=403, detail="Faqat Super Admin foydalanuvchi rolini o'zgartira oladi.")

    changes: dict[str, dict[str, object]] = {}
    if body.full_name is not None and body.full_name != user.full_name:
        changes["full_name"] = {"old": user.full_name, "new": body.full_name}
        user.full_name = body.full_name
    if body.phone is not None:
        new_phone = body.phone.strip() or None
        if new_phone != user.phone:
            changes["phone"] = {"old": user.phone, "new": new_phone}
            user.phone = new_phone
    if body.is_active is not None and body.is_active != user.is_active:
        changes["is_active"] = {"old": user.is_active, "new": body.is_active}
        user.is_active = body.is_active
    if body.role is not None and body.role != user.role:
        changes["role"] = {"old": user.role.value, "new": body.role.value}
        user.role = body.role

    if changes:
        if "role" in changes:
            action = "user.role_change"
            summary = (
                f"{role_label_uz(actor.role)} {actor.full_name} {user.full_name} rolini "
                f"{changes['role']['old']} dan {changes['role']['new']} ga o'zgartirdi"
            )
        elif "is_active" in changes and len(changes) == 1:
            action = "user.activate" if user.is_active else "user.deactivate"
            state_uz = "faollashtirdi" if user.is_active else "blokladi (o'chirdi)"
            summary = f"{role_label_uz(actor.role)} {actor.full_name} {user.full_name} ({user.email}) hisobini {state_uz}"
        else:
            action = "user.update"
            summary = f"{role_label_uz(actor.role)} {actor.full_name} {user.full_name} profilini tahrirladi"
        await audit(db, actor, action, ("user", user.id), summary, changes=changes, request=request)

    await db.commit()
    return {
        "id": user.id,
        "full_name": user.full_name,
        "phone": user.phone,
        "is_active": user.is_active,
        "role": user.role,
    }


@router.post("/users/{user_id}/reset-password")
async def reset_user_password(
    user_id: uuid.UUID,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if actor.role == UserRole.ADMIN and user.role not in {UserRole.TEACHER, UserRole.STUDENT}:
        raise HTTPException(
            status_code=403,
            detail="Admin faqat Teacher va Student parolini tiklay oladi.",
        )

    now = datetime.now(timezone.utc)
    old_must_change = user.must_change_password
    plain_pwd, is_random = build_initial_password(user.full_name, user.phone)
    user.password_hash = hash_password(plain_pwd)
    user.must_change_password = True
    user.initial_password_expires_at = now + timedelta(days=INITIAL_PASSWORD_VALIDITY_DAYS)

    await db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    await audit(
        db,
        actor,
        "user.password_reset",
        ("user", user.id),
        f"{role_label_uz(actor.role)} {actor.full_name} {user.full_name} ({user.email}) parolini tikladi",
        changes={
            "password": {"old": "***", "new": "***"},
            "must_change_password": {"old": old_must_change, "new": True},
        },
        request=request,
    )
    await db.commit()
    return {
        "id": user.id,
        "email": user.email,
        "must_change_password": user.must_change_password,
        "password_type": "random" if is_random else "initial",
        "random_password": plain_pwd if is_random else None,
        "initial_password_expires_at": user.initial_password_expires_at,
    }


@router.post("/users/{user_id}/reset-mfa")
async def reset_user_mfa(
    user_id: uuid.UUID,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    """Allows SUPER_ADMIN to reset another user's MFA (never their own without code) and revokes refresh tokens."""
    if user_id == actor.id:
        raise HTTPException(
            status_code=400,
            detail="O'zingizning MFA sozlamangizni bu yerdan tiklay olmaysiz. Favqulodda holatda server CLI skriptidan foydalaning.",
        )

    user = await db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    now = datetime.now(timezone.utc)
    old_enabled = bool(user.mfa_enabled)
    user.mfa_enabled = False
    user.mfa_secret_encrypted = None
    user.mfa_last_used_step = None

    await db.execute(delete(MfaBackupCode).where(MfaBackupCode.user_id == user.id))
    await db.execute(delete(MfaChallenge).where(MfaChallenge.user_id == user.id))
    await db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user.id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    await audit(
        db,
        actor,
        "mfa.reset",
        ("user", user.id),
        f"{role_label_uz(actor.role)} {actor.full_name} {user.full_name} ({user.email}) uchun MFA ni tikladi",
        changes={"mfa_enabled": {"old": old_enabled, "new": False}},
        request=request,
    )
    await db.commit()
    return {"id": user.id, "email": user.email, "mfa_enabled": False}


@router.put("/teachers/{teacher_id}/permissions")
async def update_teacher_permissions(
    teacher_id: uuid.UUID,
    body: TeacherFeatureToggleRequest,
    admin: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    teacher = await db.get(User, teacher_id)
    if not teacher or teacher.role != UserRole.TEACHER:
        raise HTTPException(status_code=404, detail="Teacher not found")

    perms = await db.get(TeacherFeaturePermission, teacher_id)
    if not perms:
        perms = TeacherFeaturePermission(teacher_id=teacher_id)
        db.add(perms)

    perms.python_compiler_enabled = body.python_compiler_enabled
    perms.ielts_module_enabled = body.ielts_module_enabled
    perms.server_video_upload_enabled = body.server_video_upload_enabled
    perms.updated_by_id = admin.id
    await db.commit()
    return {"teacher_id": teacher_id, **body.model_dump()}


@router.get("/groups")
async def list_all_groups(db: AsyncSession = Depends(get_db)):
    stmt = (
        select(StudyGroup)
        .options(
            selectinload(StudyGroup.teachers),
            selectinload(StudyGroup.enrollments),
            selectinload(StudyGroup.course_module).selectinload(CourseModule.course),
        )
        .order_by(StudyGroup.created_at.desc())
    )
    groups = (await db.scalars(stmt)).all()
    return [
        {
            "id": g.id,
            "name": g.name,
            "code": g.code,
            "subject": g.subject,
            "monthly_fee": g.monthly_fee,
            "is_archived": g.is_archived,
            "course_module_id": g.course_module_id,
            "course_title": g.course_module.course.title if g.course_module and g.course_module.course else None,
            "module_title": g.course_module.title if g.course_module else None,
            "teacher_ids": [t.teacher_id for t in g.teachers],
            "student_count": len(g.enrollments),
            "overrides": {
                "python_compiler_override": g.python_compiler_override,
                "ielts_module_override": g.ielts_module_override,
                "server_video_upload_override": g.server_video_upload_override,
            },
        }
        for g in groups
    ]


@router.patch("/groups/{group_id}/module")
async def update_group_course_module(
    group_id: uuid.UUID,
    body: GroupModuleLinkRequest,
    db: AsyncSession = Depends(get_db),
):
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Study group not found")
    if body.course_module_id is not None:
        mod = await db.get(CourseModule, body.course_module_id)
        if not mod:
            raise HTTPException(status_code=404, detail="Course module not found")
    group.course_module_id = body.course_module_id
    await db.commit()
    return {"group_id": group.id, "course_module_id": group.course_module_id}


@router.post("/groups", status_code=status.HTTP_201_CREATED)
async def create_group(
    body: CreateGroupRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    data = body.model_dump()
    if actor.role == UserRole.ADMIN:
        data["python_compiler_override"] = None
        data["ielts_module_override"] = None
        data["server_video_upload_override"] = None
    group = StudyGroup(**data, created_by_id=actor.id)
    db.add(group)
    await db.flush()
    await audit(
        db,
        actor,
        "group.create",
        ("study_group", group.id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{group.name}' ({group.code}) guruhini yaratdi",
        changes={"name": {"old": None, "new": group.name}, "code": {"old": None, "new": group.code}},
        request=request,
    )
    await db.commit()
    return {"id": group.id, "name": group.name, "code": group.code}


@router.patch("/groups/{group_id}/archive")
async def archive_group(
    group_id: uuid.UUID,
    body: ArchiveGroupRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Study group not found")
    old_archived = group.is_archived
    group.is_archived = body.is_archived
    verb = "arxivladi" if body.is_archived else "arxivdan chiqardi"
    await audit(
        db,
        actor,
        "group.archive",
        ("study_group", group.id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{group.name}' guruhini {verb}",
        changes={"is_archived": {"old": old_archived, "new": body.is_archived}},
        request=request,
    )
    await db.commit()
    return {"id": group.id, "is_archived": group.is_archived}


@router.post("/groups/{group_id}/teachers/{teacher_id}", status_code=status.HTTP_201_CREATED)
async def assign_teacher_to_group(
    group_id: uuid.UUID,
    teacher_id: uuid.UUID,
    request: Request,
    is_primary: bool = True,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    teacher = await db.get(User, teacher_id)
    if not teacher or teacher.role != UserRole.TEACHER:
        raise HTTPException(status_code=404, detail="Teacher not found")
    group = await db.get(StudyGroup, group_id)
    group_name = group.name if group else str(group_id)

    db.add(GroupTeacher(group_id=group_id, teacher_id=teacher_id, is_primary=is_primary))
    await audit(
        db,
        actor,
        "group.assign_teacher",
        ("study_group", group_id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{group_name}' guruhiga o'qituvchi {teacher.full_name} ni biriktirdi",
        changes={"teacher_id": {"old": None, "new": teacher_id}, "is_primary": {"old": None, "new": is_primary}},
        request=request,
    )
    await db.commit()
    return {"group_id": group_id, "teacher_id": teacher_id, "is_primary": is_primary}


class GroupFeatureOverrideRequest(BaseModel):
    python_compiler_override: bool | None = None
    ielts_module_override: bool | None = None
    server_video_upload_override: bool | None = None


@router.patch("/groups/{group_id}/features")
async def update_group_feature_overrides(
    group_id: uuid.UUID,
    body: GroupFeatureOverrideRequest,
    _: User = Depends(require_roles(UserRole.SUPER_ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Study group not found")
    group.python_compiler_override = body.python_compiler_override
    group.ielts_module_override = body.ielts_module_override
    group.server_video_upload_override = body.server_video_upload_override
    await db.commit()
    return {"group_id": group_id, **body.model_dump()}


@router.patch("/groups/{group_id}/fee")
async def update_group_monthly_fee(
    group_id: uuid.UUID,
    body: UpdateGroupFeeRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    group = await db.get(StudyGroup, group_id)
    if not group:
        raise HTTPException(status_code=404, detail="Study group not found")
    old_fee = group.monthly_fee
    group.monthly_fee = body.monthly_fee
    await audit(
        db,
        actor,
        "group.fee_update",
        ("study_group", group.id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{group.name}' guruhi oylik narxini {old_fee} dan {body.monthly_fee} so'm ga o'zgartirdi",
        changes={"monthly_fee": {"old": old_fee, "new": body.monthly_fee}},
        request=request,
    )
    await db.commit()
    return {"group_id": group.id, "monthly_fee": group.monthly_fee}


@router.patch("/enrollments/{enrollment_id}/billing")
async def update_enrollment_billing(
    enrollment_id: uuid.UUID,
    body: UpdateEnrollmentBillingRequest,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    enrollment = await db.get(GroupEnrollment, enrollment_id)
    if not enrollment:
        raise HTTPException(status_code=404, detail="Enrollment not found")

    changes: dict[str, dict[str, object]] = {}
    if "custom_monthly_fee" in body.model_fields_set and body.custom_monthly_fee != enrollment.custom_monthly_fee:
        changes["custom_monthly_fee"] = {"old": enrollment.custom_monthly_fee, "new": body.custom_monthly_fee}
        enrollment.custom_monthly_fee = body.custom_monthly_fee
    if body.discount_percent is not None and body.discount_percent != enrollment.discount_percent:
        changes["discount_percent"] = {"old": enrollment.discount_percent, "new": body.discount_percent}
        enrollment.discount_percent = body.discount_percent
    if "billing_start_month" in body.model_fields_set and body.billing_start_month != enrollment.billing_start_month:
        changes["billing_start_month"] = {"old": enrollment.billing_start_month, "new": body.billing_start_month}
        enrollment.billing_start_month = body.billing_start_month
    if "billing_end_month" in body.model_fields_set and body.billing_end_month != enrollment.billing_end_month:
        changes["billing_end_month"] = {"old": enrollment.billing_end_month, "new": body.billing_end_month}
        enrollment.billing_end_month = body.billing_end_month

    if changes:
        student = await db.get(User, enrollment.student_id)
        group = await db.get(StudyGroup, enrollment.group_id)
        await audit(
            db,
            actor,
            "enrollment.billing_update",
            ("group_enrollment", enrollment.id),
            f"{role_label_uz(actor.role)} {actor.full_name} '{group.name if group else enrollment.group_id}' guruhida {student.full_name if student else enrollment.student_id} ning to'lov shartlarini yangiladi",
            changes=changes,
            request=request,
        )
    await db.commit()
    return {
        "enrollment_id": enrollment.id,
        "custom_monthly_fee": enrollment.custom_monthly_fee,
        "discount_percent": enrollment.discount_percent,
        "billing_start_month": enrollment.billing_start_month,
        "billing_end_month": enrollment.billing_end_month,
    }


@router.get("/groups/{group_id}/members")
async def list_group_members(
    group_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
):
    stmt = (
        select(StudyGroup)
        .options(
            selectinload(StudyGroup.teachers).selectinload(GroupTeacher.teacher),
            selectinload(StudyGroup.enrollments).selectinload(GroupEnrollment.student),
        )
        .where(StudyGroup.id == group_id)
    )
    group = await db.scalar(stmt)
    if not group:
        raise HTTPException(status_code=404, detail="Study group not found")
    return {
        "group_id": group.id,
        "teachers": [
            {"id": gt.teacher.id, "full_name": gt.teacher.full_name, "email": gt.teacher.email}
            for gt in group.teachers
        ],
        "students": [
            {
                "id": en.student.id,
                "enrollment_id": en.id,
                "full_name": en.student.full_name,
                "email": en.student.email,
                "phone": en.student.phone,
                "status": en.status,
                "custom_monthly_fee": en.custom_monthly_fee,
                "discount_percent": en.discount_percent,
                "billing_start_month": en.billing_start_month,
                "billing_end_month": en.billing_end_month,
            }
            for en in group.enrollments
        ],
    }


@router.delete("/groups/{group_id}/teachers/{teacher_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_teacher_from_group(
    group_id: uuid.UUID,
    teacher_id: uuid.UUID,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    row = await db.scalar(
        select(GroupTeacher).where(
            GroupTeacher.group_id == group_id,
            GroupTeacher.teacher_id == teacher_id,
        )
    )
    if not row:
        raise HTTPException(status_code=404, detail="Teacher assignment not found")
    group = await db.get(StudyGroup, group_id)
    teacher = await db.get(User, teacher_id)
    await db.delete(row)
    await audit(
        db,
        actor,
        "group.remove_teacher",
        ("study_group", group_id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{group.name if group else group_id}' guruhidan o'qituvchi {teacher.full_name if teacher else teacher_id} ni olib tashladi",
        changes={"teacher_id": {"old": teacher_id, "new": None}},
        request=request,
    )
    await db.commit()


@router.delete("/groups/{group_id}/enrollments/{student_id}", status_code=status.HTTP_204_NO_CONTENT)
async def unenroll_student(
    group_id: uuid.UUID,
    student_id: uuid.UUID,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    row = await db.scalar(
        select(GroupEnrollment).where(
            GroupEnrollment.group_id == group_id,
            GroupEnrollment.student_id == student_id,
        )
    )
    if not row:
        raise HTTPException(status_code=404, detail="Enrollment not found")
    group = await db.get(StudyGroup, group_id)
    student = await db.get(User, student_id)
    await db.delete(row)
    await audit(
        db,
        actor,
        "group.unenroll_student",
        ("study_group", group_id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{group.name if group else group_id}' guruhidan talaba {student.full_name if student else student_id} ni chiqardi",
        changes={"student_id": {"old": student_id, "new": None}},
        request=request,
    )
    await db.commit()


@router.post("/groups/{group_id}/enrollments/{student_id}", status_code=status.HTTP_201_CREATED)
async def enroll_student(
    group_id: uuid.UUID,
    student_id: uuid.UUID,
    request: Request,
    actor: User = Depends(require_roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)),
    db: AsyncSession = Depends(get_db),
):
    student = await db.get(User, student_id)
    if not student or student.role != UserRole.STUDENT:
        raise HTTPException(status_code=404, detail="Student not found")
    group = await db.get(StudyGroup, group_id)

    now_ym = datetime.now(timezone.utc).strftime("%Y-%m")
    db.add(
        GroupEnrollment(
            group_id=group_id,
            student_id=student_id,
            status=EnrollmentStatus.ACTIVE,
            billing_start_month=now_ym,
            enrolled_by_id=actor.id,
        )
    )
    await audit(
        db,
        actor,
        "group.enroll_student",
        ("study_group", group_id),
        f"{role_label_uz(actor.role)} {actor.full_name} '{group.name if group else group_id}' guruhiga talaba {student.full_name} ni qo'shdi",
        changes={"student_id": {"old": None, "new": student_id}, "status": {"old": None, "new": EnrollmentStatus.ACTIVE.value}},
        request=request,
    )
    await db.commit()
    return {"group_id": group_id, "student_id": student_id, "status": EnrollmentStatus.ACTIVE}
