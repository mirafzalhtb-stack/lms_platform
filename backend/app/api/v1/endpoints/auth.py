from __future__ import annotations

from datetime import datetime, timedelta, timezone
import uuid
from typing import Literal
from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal, get_db
from app.core.permissions import MFA_REQUIRED_ROLES, get_current_user
from app.core.security import (
    DUMMY_PASSWORD_HASH,
    create_access_token,
    create_mfa_pending_token,
    decode_token,
    generate_refresh_token,
    hash_opaque_token,
    hash_password,
    validate_new_password,
    verify_password,
)
from app.models.enums import UserRole
from app.models.user import LoginAttempt, MfaBackupCode, MfaChallenge, RefreshToken, User
from app.services.audit_service import audit, role_label_uz
from app.services.feature_service import get_teacher_default_features
from app.services.mfa_service import (
    build_otpauth_uri,
    decrypt_totp_secret,
    encrypt_totp_secret,
    generate_backup_codes,
    generate_totp_secret,
    normalize_backup_code,
    render_qr_data_url,
    verify_totp_code,
)

router = APIRouter(prefix="/auth", tags=["Auth"])
settings = get_settings()

RATE_LIMIT_WINDOW_MINUTES = 15
MAX_FAILED_PER_LOGIN = 5
MAX_FAILED_PER_IP = 20
LOGIN_ATTEMPT_RETENTION_DAYS = 7
MFA_MAX_FAILED_ATTEMPTS = 5
MFA_LOCK_WINDOW_MINUTES = 15
MFA_PENDING_EXPIRE_MINUTES = 5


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
    access_token: str | None = None
    refresh_token: str | None = None
    token_type: str = "bearer"
    must_change_password: bool = False
    mfa_required: bool = False
    mfa_token: str | None = None
    mfa_setup_required: bool = False


class MfaEnableRequest(BaseModel):
    code: str
    current_refresh_token: str | None = None


class MfaVerifyRequest(BaseModel):
    mfa_token: str
    code: str | None = None
    backup_code: str | None = None


class MfaDisableRequest(BaseModel):
    password: str
    code: str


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

    # If MFA is enabled, do NOT issue real access/refresh tokens yet — issue single-use 5-min mfa_pending token
    if bool(user.mfa_enabled):
        challenge = MfaChallenge(
            id=uuid.uuid4(),
            user_id=user.id,
            failed_attempts=0,
            expires_at=now + timedelta(minutes=MFA_PENDING_EXPIRE_MINUTES),
            created_at=now,
        )
        db.add(challenge)
        await db.commit()
        return TokenPairResponse(
            access_token=None,
            refresh_token=None,
            must_change_password=user.must_change_password,
            mfa_required=True,
            mfa_token=create_mfa_pending_token(
                user.id, challenge.id, expire_minutes=MFA_PENDING_EXPIRE_MINUTES
            ),
            mfa_setup_required=False,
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
        mfa_required=False,
        mfa_setup_required=user.role in MFA_REQUIRED_ROLES and not bool(user.mfa_enabled),
    )


@router.post("/mfa/setup")
async def setup_mfa(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Generates a new encrypted TOTP secret, otpauth URI, and QR PNG data URL without enabling MFA yet."""
    if bool(current_user.mfa_enabled):
        raise HTTPException(status_code=400, detail="MFA allaqachon yoqilgan.")

    secret = generate_totp_secret()
    current_user.mfa_secret_encrypted = encrypt_totp_secret(secret)
    current_user.mfa_last_used_step = None

    otpauth_uri = build_otpauth_uri(secret, current_user.email)
    qr_data_url = render_qr_data_url(otpauth_uri)

    await audit(
        db,
        current_user,
        "mfa.setup",
        ("user", current_user.id),
        f"{role_label_uz(current_user.role)} {current_user.full_name} MFA sozlashni boshladi",
        changes={"mfa_secret": {"old": None, "new": "***"}},
        request=request,
    )
    await db.commit()
    return {
        "otpauth_uri": otpauth_uri,
        "qr_data_url": qr_data_url,
        "manual_key": secret,
        "issuer": "LMS Platform",
    }


@router.post("/mfa/enable")
async def enable_mfa(
    body: MfaEnableRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Verifies a TOTP code, enables MFA, revokes other sessions, and returns 10 one-time backup codes ONCE."""
    user = await db.scalar(select(User).where(User.id == current_user.id).with_for_update())
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Account inactive or not found")
    if bool(user.mfa_enabled):
        raise HTTPException(status_code=400, detail="MFA allaqachon yoqilgan.")
    if not user.mfa_secret_encrypted:
        raise HTTPException(status_code=400, detail="Avval MFA sozlash (setup) bosqichini bajaring.")

    try:
        secret = decrypt_totp_secret(user.mfa_secret_encrypted)
    except ValueError as exc:
        raise HTTPException(status_code=500, detail="MFA kalitini o'qib bo'lmadi.") from exc

    matched_step = verify_totp_code(
        secret,
        body.code,
        last_used_step=user.mfa_last_used_step,
    )
    if matched_step is None:
        await audit(
            db,
            user,
            "mfa.verify_failed",
            ("user", user.id),
            f"{role_label_uz(user.role)} {user.full_name} MFA yoqishda noto'g'ri kod kiritdi",
            changes={"stage": {"old": None, "new": "enable"}},
            request=request,
        )
        await db.commit()
        raise HTTPException(status_code=400, detail="Tasdiqlash kodi noto'g'ri yoki muddati o'tgan.")

    now = datetime.now(timezone.utc)
    user.mfa_enabled = True
    user.mfa_last_used_step = matched_step

    await db.execute(delete(MfaBackupCode).where(MfaBackupCode.user_id == user.id))
    plain_codes = generate_backup_codes(10)
    for code in plain_codes:
        db.add(
            MfaBackupCode(
                id=uuid.uuid4(),
                user_id=user.id,
                code_hash=hash_password(normalize_backup_code(code)),
                used_at=None,
                created_at=now,
            )
        )

    # Revoke all existing refresh tokens of this user except the current session
    keep_hash = hash_opaque_token(body.current_refresh_token) if body.current_refresh_token else None
    revoke_stmt = (
        update(RefreshToken)
        .where(
            RefreshToken.user_id == user.id,
            RefreshToken.revoked_at.is_(None),
        )
        .values(revoked_at=now)
    )
    if keep_hash:
        revoke_stmt = revoke_stmt.where(RefreshToken.token_hash != keep_hash)
    await db.execute(revoke_stmt)

    await audit(
        db,
        user,
        "mfa.enable",
        ("user", user.id),
        f"{role_label_uz(user.role)} {user.full_name} ikki bosqichli tasdiqlashni (MFA) yoqdi",
        changes={
            "mfa_enabled": {"old": False, "new": True},
            "backup_codes": {"old": None, "new": "***"},
        },
        request=request,
    )
    await db.commit()
    return {
        "mfa_enabled": True,
        "backup_codes": plain_codes,
    }


@router.post("/mfa/verify", response_model=TokenPairResponse)
async def verify_mfa_login(
    body: MfaVerifyRequest,
    request: Request,
    user_agent: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> TokenPairResponse:
    """Completes MFA login by exchanging a single-use mfa_pending token + TOTP/backup code for real tokens."""
    if not (body.code or "").strip() and not (body.backup_code or "").strip():
        raise HTTPException(status_code=400, detail="Tasdiqlash kodi yoki zaxira kod kiritilishi kerak.")

    try:
        payload = decode_token(body.mfa_token, expected_type="mfa_pending")
        user_id = uuid.UUID(payload["sub"])
        challenge_id = uuid.UUID(payload["jti"])
    except (ValueError, KeyError):
        raise HTTPException(status_code=401, detail="MFA token yaroqsiz yoki muddati tugagan.")

    now = datetime.now(timezone.utc)
    # Lock MfaChallenge and User rows so parallel requests cannot reuse the same challenge or TOTP step
    challenge = await db.scalar(
        select(MfaChallenge).where(MfaChallenge.id == challenge_id).with_for_update()
    )
    if (
        not challenge
        or challenge.user_id != user_id
        or challenge.used_at is not None
        or now > challenge.expires_at
    ):
        raise HTTPException(status_code=401, detail="MFA token yaroqsiz yoki allaqachon ishlatilgan.")

    user = await db.scalar(select(User).where(User.id == user_id).with_for_update())
    if not user or not user.is_active or not bool(user.mfa_enabled) or not user.mfa_secret_encrypted:
        raise HTTPException(status_code=401, detail="Foydalanuvchi faol emas yoki MFA yoqilmagan.")

    mfa_login_key = f"mfa:{user.id}"
    window_start = now - timedelta(minutes=MFA_LOCK_WINDOW_MINUTES)
    recent_failed = (
        await db.scalar(
            select(func.count(LoginAttempt.id)).where(
                LoginAttempt.login_identifier == mfa_login_key,
                LoginAttempt.succeeded.is_(False),
                LoginAttempt.attempted_at >= window_start,
            )
        )
        or 0
    )
    if challenge.failed_attempts >= MFA_MAX_FAILED_ATTEMPTS or recent_failed >= MFA_MAX_FAILED_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Juda ko'p noto'g'ri MFA urinishlari. 15 daqiqadan keyin qayta urinib ko'ring.",
        )

    client_ip = _extract_client_ip(request)
    used_backup_code = False
    remaining_backup_codes: int | None = None

    if (body.code or "").strip():
        try:
            secret = decrypt_totp_secret(user.mfa_secret_encrypted)
        except ValueError as exc:
            raise HTTPException(status_code=500, detail="MFA kalitini o'qib bo'lmadi.") from exc
        matched_step = verify_totp_code(
            secret,
            body.code or "",
            last_used_step=user.mfa_last_used_step,
            now=now,
        )
        verified = matched_step is not None
        if verified:
            user.mfa_last_used_step = matched_step
    else:
        normalized = normalize_backup_code(body.backup_code or "")
        unused_codes = (
            await db.scalars(
                select(MfaBackupCode).where(
                    MfaBackupCode.user_id == user.id,
                    MfaBackupCode.used_at.is_(None),
                )
            )
        ).all()
        matched_row: MfaBackupCode | None = None
        for row in unused_codes:
            if verify_password(normalized, row.code_hash):
                matched_row = row
                break
        verified = matched_row is not None
        if matched_row is not None:
            matched_row.used_at = now
            used_backup_code = True
            remaining_backup_codes = max(0, len(unused_codes) - 1)

    if not verified:
        challenge.failed_attempts += 1
        db.add(
            LoginAttempt(
                login_identifier=mfa_login_key,
                ip_address=client_ip,
                succeeded=False,
                attempted_at=now,
            )
        )
        await audit(
            db,
            user,
            "mfa.verify_failed",
            ("user", user.id),
            f"{role_label_uz(user.role)} {user.full_name} kirishda noto'g'ri MFA kodi kiritdi",
            changes={"method": {"old": None, "new": "backup_code" if (body.backup_code or "").strip() else "totp"}},
            request=request,
        )
        await db.commit()
        if challenge.failed_attempts >= MFA_MAX_FAILED_ATTEMPTS or (recent_failed + 1) >= MFA_MAX_FAILED_ATTEMPTS:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Juda ko'p noto'g'ri MFA urinishlari. 15 daqiqadan keyin qayta urinib ko'ring.",
            )
        raise HTTPException(status_code=401, detail="MFA kodi noto'g'ri yoki allaqachon ishlatilgan.")

    # Mark single-use challenge as consumed
    challenge.used_at = now
    db.add(
        LoginAttempt(
            login_identifier=user.email.lower(),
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
    if used_backup_code:
        await audit(
            db,
            user,
            "mfa.backup_code_used",
            ("user", user.id),
            f"{role_label_uz(user.role)} {user.full_name} bir martalik zaxira koddan foydalandi ({remaining_backup_codes} ta qoldi)",
            changes={"remaining_backup_codes": {"old": None, "new": remaining_backup_codes}},
            request=request,
        )
    if user.role in {UserRole.ADMIN, UserRole.SUPER_ADMIN}:
        await audit(
            db,
            user,
            "auth.admin_login_success",
            ("user", user.id),
            f"{role_label_uz(user.role)} {user.full_name} ({user.email}) MFA orqali tizimga kirdi",
            changes={"last_login_at": {"old": prev_login, "new": now}},
            request=request,
        )
    await db.commit()

    return TokenPairResponse(
        access_token=create_access_token(user.id, user.role.value),
        refresh_token=raw_refresh,
        must_change_password=user.must_change_password,
        mfa_required=False,
        mfa_setup_required=False,
    )


@router.post("/mfa/disable")
async def disable_mfa(
    body: MfaDisableRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Disables MFA for TEACHER/STUDENT accounts after verifying password + current TOTP code."""
    user = await db.scalar(select(User).where(User.id == current_user.id).with_for_update())
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Account inactive or not found")
    if user.role in MFA_REQUIRED_ROLES:
        raise HTTPException(
            status_code=403,
            detail="Administratorlar uchun MFA majburiy — uni o'chirib bo'lmaydi.",
        )
    if not bool(user.mfa_enabled) or not user.mfa_secret_encrypted:
        raise HTTPException(status_code=400, detail="MFA yoqilmagan.")
    if not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=400, detail="Joriy parol noto'g'ri.")

    try:
        secret = decrypt_totp_secret(user.mfa_secret_encrypted)
    except ValueError as exc:
        raise HTTPException(status_code=500, detail="MFA kalitini o'qib bo'lmadi.") from exc

    matched_step = verify_totp_code(
        secret,
        body.code,
        last_used_step=user.mfa_last_used_step,
    )
    if matched_step is None:
        await audit(
            db,
            user,
            "mfa.verify_failed",
            ("user", user.id),
            f"{role_label_uz(user.role)} {user.full_name} MFA o'chirishda noto'g'ri kod kiritdi",
            changes={"stage": {"old": None, "new": "disable"}},
            request=request,
        )
        await db.commit()
        raise HTTPException(status_code=400, detail="Tasdiqlash kodi noto'g'ri.")

    user.mfa_enabled = False
    user.mfa_secret_encrypted = None
    user.mfa_last_used_step = None
    await db.execute(delete(MfaBackupCode).where(MfaBackupCode.user_id == user.id))
    await db.execute(delete(MfaChallenge).where(MfaChallenge.user_id == user.id))

    await audit(
        db,
        user,
        "mfa.disable",
        ("user", user.id),
        f"{role_label_uz(user.role)} {user.full_name} ikki bosqichli tasdiqlashni (MFA) o'chirdi",
        changes={"mfa_enabled": {"old": True, "new": False}},
        request=request,
    )
    await db.commit()
    return {"mfa_enabled": False}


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
        "preferred_language": getattr(current_user, "preferred_language", None) or "uz",
        "must_change_password": current_user.must_change_password,
        "mfa_enabled": bool(current_user.mfa_enabled),
        "mfa_required": current_user.role in MFA_REQUIRED_ROLES,
        "features": features.__dict__ if features else None,
    }


class UpdatePreferencesRequest(BaseModel):
    preferred_language: Literal["uz", "ru", "en"]


@router.patch("/me/preferences")
async def update_my_preferences(
    body: UpdatePreferencesRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    current_user.preferred_language = body.preferred_language
    await db.commit()
    return {"preferred_language": current_user.preferred_language}
