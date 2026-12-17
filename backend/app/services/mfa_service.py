from __future__ import annotations

import base64
import hashlib
import io
import re
import secrets
from datetime import datetime, timezone

import pyotp
import qrcode
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import Settings, get_settings

TOTP_INTERVAL_SECONDS = 30
TOTP_VALID_WINDOW_STEPS = 1  # allow ±1 step (previous, current, next)
BACKUP_CODE_COUNT = 10
BACKUP_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # excludes 0, O, 1, I, L
TOTP_DIGITS_RE = re.compile(r"^\d{6}$")


def _get_fernet(cfg: Settings | None = None) -> Fernet:
    active = cfg or get_settings()
    raw_key = (active.MFA_ENCRYPTION_KEY or "").strip()
    if raw_key and not raw_key.upper().startswith("CHANGE_ME"):
        return Fernet(raw_key.encode("utf-8"))
    if active.ENVIRONMENT == "production":
        raise RuntimeError("MFA_ENCRYPTION_KEY is required in production.")
    # Deterministic dev/test fallback derived from JWT_SECRET_KEY
    digest = hashlib.sha256((active.JWT_SECRET_KEY or "dev-fallback").encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_totp_secret(secret: str, cfg: Settings | None = None) -> str:
    return _get_fernet(cfg).encrypt(secret.encode("utf-8")).decode("utf-8")


def decrypt_totp_secret(encrypted: str, cfg: Settings | None = None) -> str:
    try:
        return _get_fernet(cfg).decrypt(encrypted.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise ValueError("Unable to decrypt stored MFA secret") from exc


def generate_totp_secret() -> str:
    return pyotp.random_base32()


def build_otpauth_uri(secret: str, email: str, issuer: str = "LMS Platform") -> str:
    totp = pyotp.TOTP(secret, interval=TOTP_INTERVAL_SECONDS)
    return totp.provisioning_uri(name=email, issuer_name=issuer)


def render_qr_data_url(otpauth_uri: str) -> str:
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=3,
    )
    qr.add_data(otpauth_uri)
    qr.make(fit=True)
    img = qr.make_image(fill_color="black", back_color="white")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def verify_totp_code(
    secret: str,
    code: str,
    *,
    last_used_step: int | None = None,
    now: datetime | None = None,
) -> int | None:
    """
    Verifies a 6-digit TOTP code with 30s steps and ±1 step clock skew tolerance.
    Rejects any step <= `last_used_step` to prevent replay attacks.
    Returns the accepted integer time-step on success, or None on failure.
    """
    clean = re.sub(r"[\s-]+", "", (code or "").strip())
    if not TOTP_DIGITS_RE.match(clean):
        return None

    ts = int((now or datetime.now(timezone.utc)).timestamp())
    current_step = ts // TOTP_INTERVAL_SECONDS
    totp = pyotp.TOTP(secret, interval=TOTP_INTERVAL_SECONDS)

    for offset in range(-TOTP_VALID_WINDOW_STEPS, TOTP_VALID_WINDOW_STEPS + 1):
        candidate_step = current_step + offset
        expected = totp.at(candidate_step * TOTP_INTERVAL_SECONDS)
        if secrets.compare_digest(expected, clean):
            if last_used_step is not None and candidate_step <= last_used_step:
                return None
            return candidate_step
    return None


def generate_backup_codes(count: int = BACKUP_CODE_COUNT) -> list[str]:
    """Generates `count` one-time recovery codes formatted XXXX-XXXX."""
    codes: list[str] = []
    seen: set[str] = set()
    while len(codes) < count:
        part1 = "".join(secrets.choice(BACKUP_CODE_ALPHABET) for _ in range(4))
        part2 = "".join(secrets.choice(BACKUP_CODE_ALPHABET) for _ in range(4))
        code = f"{part1}-{part2}"
        if code not in seen:
            seen.add(code)
            codes.append(code)
    return codes


def normalize_backup_code(raw_code: str) -> str:
    return re.sub(r"[\s-]+", "", (raw_code or "").strip()).upper()
