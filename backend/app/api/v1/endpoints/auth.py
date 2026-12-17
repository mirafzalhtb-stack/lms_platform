from __future__ import annotations

from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.permissions import get_current_user
from app.core.security import (
    DUMMY_PASSWORD_HASH,
    create_access_token,
    generate_refresh_token,
    hash_opaque_token,
    hash_password,
    validate_new_password,
    verify_password,
)
from app.models.enums import UserRole
from app.models.user import LoginAttempt, RefreshToken, User
from app.services.audit_service import audit, role_label_uz
from app.services.feature_service import get_teacher_default_features

router = APIRouter(prefix="/auth", tags=["Auth"])
settings = get_settings()

RATE_LIMIT_WINDOW_MINUTES = 15
MAX_FAILED_PER_LOGIN = 5
MAX_FAILED_PER_IP = 20
LOGIN_ATTEMPT_RETENTION_DAYS = 7


async def cleanup_old_login_attempts(
    db: AsyncSession | None = None,
    *,
    retention_days: int = LOGIN_ATTEMPT_RETENTION_DAYS,
) -> int:
    """Deletes login_attempts records older than `retention_days` (default 7 days)."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=retention_days)
    stmt = delete(LoginAttempt).where(LoginAttempt.attempted_at < cutoff)
    if db is not None:
        result = await db.execute(stmt)
        await db.commit()
        return int(result.rowcount or 0)
    async with AsyncSessionLocal() as session:
        result = await session.execute(stmt)
        await session.commit()
        return int(result.rowcount or 0)


class LoginRequest(BaseModel):
    email: str
    password: str


class TokenPairResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    must_change_password: bool = False


class RefreshRequest(BaseModel):
    refresh_token: str


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str
    current_refresh_token: str | None = None


def _extract_client_ip(request: Request) -> str:
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    if request.client and request.client.host:
        return request.client.host[:64]
    return "unknown"


@router.post("/login", response_model=TokenPairResponse)
async def login(
    body: LoginRequest,
    request: Request,
    user_agent: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> TokenPairResponse:
    now = datetime.now(timezone.utc)
    window_start = now - timedelta(minutes=RATE_LIMIT_WINDOW_MINUTES)
    login_id = body.email.strip().lower()
    client_ip = _extract_client_ip(request)

    failed_for_login = await db.scalar(
        select(func.count(LoginAttempt.id)).where(
            LoginAttempt.login_identifier == login_id,
            LoginAttempt.succeeded.is_(False),
            LoginAttempt.attempted_at >= window_start,
        )
    ) or 0
    if failed_for_login >= MAX_FAILED_PER_LOGIN:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Juda ko'p noto'g'ri urinishlar. 15 daqiqadan keyin qayta urinib ko'ring.",
        )

    failed_for_ip = await db.scalar(
        select(func.count(LoginAttempt.id)).where(
            LoginAttempt.ip_address == client_ip,
            LoginAttempt.succeeded.is_(False),
            LoginAttempt.attempted_at >= window_start,
        )
    ) or 0
    if failed_for_ip >= MAX_FAILED_PER_IP:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Ushbu IP manzildan juda ko'p urinishlar bo'ldi. Keyinroq urinib ko'ring.",
        )

    user = await db.scalar(select(User).where(User.email == login_id))
    # Constant-time password check even when user does not exist or is inactive
    password_valid = verify_password(
        body.password,
        user.password_hash if user is not None else DUMMY_PASSWORD_HASH,
    )
    if not user or not user.is_active or not password_valid:
        db.add(
            LoginAttempt(
                login_identifier=login_id,
                ip_address=client_ip,
                succeeded=False,
                attempted_at=now,
            )
        )
        if user is not None and user.role in {UserRole.ADMIN, UserRole.SUPER_ADMIN}:
            await audit(
                db,
                user,
                "auth.admin_login_failed",
                ("user", user.id),
                f"{role_label_uz(user.role)} {user.full_name} ({user.email}) tizimga kirishda muvaffaqiyatsiz urinish qildi",
                changes={"reason": {"old": None, "new": "invalid_password_or_inactive"}},
                request=request,
            )
        await db.commit()
        raise HTTPException(status_code=401, detail="Invalid email or password")

    if (
        user.must_change_password
        and user.initial_password_expires_at is not None
        and now > user.initial_password_expires_at
    ):
        if user.role in {UserRole.ADMIN, UserRole.SUPER_ADMIN}:
            await audit(
                db,
                user,
                "auth.admin_login_failed",
                ("user", user.id),
                f"{role_label_uz(user.role)} {user.full_name} boshlang'ich parol muddati tugagani sababli kira olmadi",
                changes={"reason": {"old": None, "new": "initial_password_expired"}},
                request=request,
            )
            await db.commit()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Boshlang'ich parol muddati tugagan. Administratorga murojaat qiling.",
        )

    db.add(
        LoginAttempt(
            login_identifier=login_id,
            ip_address=client_ip,
            succeeded=True,
            attempted_at=now,
        )
    )
    prev_login = user.last_login_at
    user.last_login_at = now
    raw_refresh, token_hash = generate_refresh_token()
    db.add(
        RefreshToken(
            user_id=user.id,
            token_hash=token_hash,
            user_agent=(user_agent or "")[:300],
            created_at=now,
            expires_at=now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
        )
    )
    if user.role in {UserRole.ADMIN, UserRole.SUPER_ADMIN}:
        await audit(
            db,
            user,
            "auth.admin_login_success",
            ("user", user.id),
            f"{role_label_uz(user.role)} {user.full_name} ({user.email}) tizimga muvaffaqiyatli kirdi",
            changes={"last_login_at": {"old": prev_login, "new": now}},
            request=request,
        )
    await db.commit()

    return TokenPairResponse(
        access_token=create_access_token(user.id, user.role.value),
        refresh_token=raw_refresh,
        must_change_password=user.must_change_password,
    )


@router.post("/change-password")
async def change_password(
    body: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if not verify_password(body.current_password, current_user.password_hash):
        raise HTTPException(status_code=400, detail="Joriy parol noto'g'ri.")
    if body.new_password == body.current_password:
        raise HTTPException(
            status_code=400,
            detail="Yangi parol joriy parol bilan bir xil bo'lishi mumkin emas.",
        )

    try:
        validate_new_password(
            body.new_password,
            full_name=current_user.full_name,
            phone=current_user.phone,
            email=current_user.email,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    now = datetime.now(timezone.utc)
    current_user.password_hash = hash_password(body.new_password)
    current_user.must_change_password = False
    current_user.initial_password_expires_at = None

    # Revoke all other active refresh tokens of this user
    keep_hash = hash_opaque_token(body.current_refresh_token) if body.current_refresh_token else None
    revoke_stmt = (
        update(RefreshToken)
        .where(
            RefreshToken.user_id == current_user.id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )
    if keep_hash:
        revoke_stmt = revoke_stmt.where(RefreshToken.token_hash != keep_hash)
    await db.execute(revoke_stmt)
    await db.commit()

    return {"status": "password_changed", "must_change_password": False}


@router.post("/refresh", response_model=TokenPairResponse)
async def refresh_tokens(
    body: RefreshRequest,
    user_agent: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> TokenPairResponse:
    now = datetime.now(timezone.utc)
    existing = await db.scalar(
        select(RefreshToken).where(
            RefreshToken.token_hash == hash_opaque_token(body.refresh_token),
            RefreshToken.revoked_at.is_(None),
            RefreshToken.expires_at > now,
        )
    )
    if not existing:
        raise HTTPException(status_code=401, detail="Refresh token invalid or expired")

    user = await db.get(User, existing.user_id)
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Account inactive")

    existing.revoked_at = now
    raw_refresh, token_hash = generate_refresh_token()
    db.add(
        RefreshToken(
            user_id=user.id,
            token_hash=token_hash,
            user_agent=(user_agent or "")[:300],
            created_at=now,
            expires_at=now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS),
        )
    )
    await db.commit()

    return TokenPairResponse(
        access_token=create_access_token(user.id, user.role.value),
        refresh_token=raw_refresh,
        must_change_password=user.must_change_password,
    )


@router.post("/logout")
async def logout(
    body: RefreshRequest,
    db: AsyncSession = Depends(get_db),
):
    existing = await db.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == hash_opaque_token(body.refresh_token))
    )
    if existing and existing.revoked_at is None:
        existing.revoked_at = datetime.now(timezone.utc)
        await db.commit()
    return {"status": "logged_out"}


@router.get("/me")
async def get_me(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    features = (
        await get_teacher_default_features(db, current_user.id)
        if current_user.role == UserRole.TEACHER
        else None
    )
    return {
        "id": current_user.id,
        "email": current_user.email,
        "full_name": current_user.full_name,
        "phone": current_user.phone,
        "role": current_user.role,
        "must_change_password": current_user.must_change_password,
        "features": features.__dict__ if features else None,
    }
