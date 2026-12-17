from __future__ import annotations

import hashlib
import re
import secrets
import string
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt
from pwdlib import PasswordHash

from app.core.config import get_settings

settings = get_settings()
password_hasher = PasswordHash.recommended()
DUMMY_PASSWORD_HASH: str = password_hasher.hash("dummy-constant-time-verification-placeholder")
INITIAL_PASSWORD_VALIDITY_DAYS = 14

CYRILLIC_TO_LATIN_FIRST: dict[str, str] = {
    "А": "A", "Б": "B", "В": "V", "Г": "G", "Д": "D", "Е": "E", "Ё": "Y",
    "Ж": "J", "З": "Z", "И": "I", "Й": "Y", "К": "K", "Л": "L", "М": "M",
    "Н": "N", "О": "O", "П": "P", "Р": "R", "С": "S", "Т": "T", "У": "U",
    "Ф": "F", "Х": "X", "Ц": "S", "Ч": "C", "Ш": "S", "Щ": "S", "Э": "E",
    "Ю": "Y", "Я": "Y",
    # Uzbek Cyrillic extras
    "Ў": "O", "Қ": "Q", "Ғ": "G", "Ҳ": "H",
}

APOSTROPHES_RE = re.compile(r"['’`ʻʼʹ]")


def hash_password(plain_password: str) -> str:
    return password_hasher.hash(plain_password)


def verify_password(plain_password: str, hashed_password: str) -> bool:
    return password_hasher.verify(plain_password, hashed_password)


def hash_opaque_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_refresh_token() -> tuple[str, str]:
    raw = secrets.token_urlsafe(48)
    return raw, hash_opaque_token(raw)


def _extract_first_latin_letter(word: str) -> str | None:
    cleaned = APOSTROPHES_RE.sub("", word.strip())
    for ch in cleaned:
        upper = ch.upper()
        if "A" <= upper <= "Z":
            return upper
        if upper in CYRILLIC_TO_LATIN_FIRST:
            return CYRILLIC_TO_LATIN_FIRST[upper]
    return None


def _generate_random_password(length: int = 10) -> str:
    alphabet = string.ascii_letters + string.digits
    while True:
        pwd = "".join(secrets.choice(alphabet) for _ in range(length))
        if any(c.isalpha() for c in pwd) and any(c.isdigit() for c in pwd):
            return pwd


def extract_phone_digits(phone: str | None) -> str:
    return re.sub(r"\D", "", phone or "")


def build_initial_password(full_name: str, phone: str | None) -> tuple[str, bool]:
    """
    Returns (password, is_random).

    Format: UPPER(first Latin letter of surname) + lower(first Latin letter of first name)
            + last 9 digits of phone.
    Falls back to a random 10-character alphanumeric password if the name has < 2 valid words
    or phone has < 9 digits.
    """
    tokens = [t for t in (full_name or "").strip().split() if t]
    digits = extract_phone_digits(phone)

    if len(tokens) >= 2 and len(digits) >= 9:
        surname_letter = _extract_first_latin_letter(tokens[0])
        first_letter = _extract_first_latin_letter(tokens[1])
        if surname_letter and first_letter:
            return f"{surname_letter.upper()}{first_letter.lower()}{digits[-9:]}", False

    return _generate_random_password(10), True


def validate_new_password(
    new_password: str,
    *,
    full_name: str,
    phone: str | None,
    email: str | None = None,
) -> None:
    """Raises ValueError with an Uzbek error message if password policy is violated."""
    if len(new_password) < 8:
        raise ValueError("Yangi parol kamida 8 ta belgidan iborat bo'lishi kerak.")
    if not any(c.isalpha() for c in new_password) or not any(c.isdigit() for c in new_password):
        raise ValueError("Yangi parolda kamida bitta harf va bitta raqam bo'lishi kerak.")

    initial_pwd, is_random = build_initial_password(full_name, phone)
    if not is_random and new_password == initial_pwd:
        raise ValueError("Yangi parol boshlang'ich parol bilan bir xil bo'lishi mumkin emas.")

    digits = extract_phone_digits(phone)
    if len(digits) >= 9 and digits[-9:] in new_password:
        raise ValueError("Yangi parol ichida telefon raqamingiz bo'lishi mumkin emas.")
    elif len(digits) >= 7 and digits in new_password:
        raise ValueError("Yangi parol ichida telefon raqamingiz bo'lishi mumkin emas.")

    # Also guard against phone-derived login emails like student.901234567@lms.com
    if email:
        local_part = email.split("@", 1)[0]
        email_digits = re.sub(r"\D", "", local_part)
        if len(email_digits) >= 9 and email_digits[-9:] in new_password:
            raise ValueError("Yangi parol ichida telefon raqamingiz bo'lishi mumkin emas.")


def create_access_token(user_id: uuid.UUID, role: str) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "role": role,
        "type": "access",
        "iat": now,
        "exp": now + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def create_presentation_token(user_id: uuid.UUID, material_id: uuid.UUID) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "material_id": str(material_id),
        "type": "presentation",
        "iat": now,
        "exp": now + timedelta(minutes=settings.PRESENTATION_TOKEN_EXPIRE_MINUTES),
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def create_media_token(user_id: uuid.UUID, material_id: uuid.UUID) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "material_id": str(material_id),
        "type": "media",
        "iat": now,
        "exp": now + timedelta(minutes=settings.PRESENTATION_TOKEN_EXPIRE_MINUTES),
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def create_mfa_pending_token(
    user_id: uuid.UUID,
    challenge_id: uuid.UUID,
    *,
    expire_minutes: int = 5,
) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "jti": str(challenge_id),
        "type": "mfa_pending",
        "iat": now,
        "exp": now + timedelta(minutes=expire_minutes),
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def decode_token(token: str, expected_type: str) -> dict[str, Any]:
    try:
        payload = jwt.decode(
            token,
            settings.JWT_SECRET_KEY,
            algorithms=[settings.JWT_ALGORITHM],
        )
    except jwt.PyJWTError as exc:
        raise ValueError("Invalid or expired token") from exc

    if payload.get("type") != expected_type:
        raise ValueError(f"Unexpected token type; expected '{expected_type}'")
    return payload
