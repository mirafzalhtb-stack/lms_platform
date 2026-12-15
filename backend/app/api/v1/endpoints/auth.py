from __future__ import annotations

from datetime import datetime, timedelta, timezone
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db
from app.core.permissions import get_current_user
from app.core.security import (
    create_access_token,
    generate_refresh_token,
    hash_opaque_token,
    verify_password,
)
from app.models.enums import UserRole
from app.models.user import RefreshToken, User
from app.services.feature_service import get_teacher_default_features

router = APIRouter(prefix="/auth", tags=["Auth"])
settings = get_settings()


class LoginRequest(BaseModel):
    email: str
    password: str


class TokenPairResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class RefreshRequest(BaseModel):
    refresh_token: str


@router.post("/login", response_model=TokenPairResponse)
async def login(
    body: LoginRequest,
    user_agent: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> TokenPairResponse:
    user = await db.scalar(select(User).where(User.email == body.email.lower()))
    if not user or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    now = datetime.now(timezone.utc)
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
    await db.commit()

    return TokenPairResponse(
        access_token=create_access_token(user.id, user.role.value),
        refresh_token=raw_refresh,
    )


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
        "role": current_user.role,
        "features": features.__dict__ if features else None,
    }
