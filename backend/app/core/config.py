from functools import lru_cache
from typing import Literal
from pydantic_settings import BaseSettings, SettingsConfigDict

WEAK_SECRET_MARKERS = (
    "change_me",
    "change-me",
    "dev-insecure",
    "replace-with",
    "replace_with",
    "default",
    "example",
    "supersecret",
    "mysecret",
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    ENVIRONMENT: Literal["development", "production"] = "development"
    APP_NAME: str = "LMS Platform API"
    API_V1_PREFIX: str = "/api/v1"
    FRONTEND_ORIGINS: list[str] = ["http://localhost:5173", "http://localhost:8080"]

    DATABASE_URL: str = "postgresql+asyncpg://lms:lms_secret@localhost:5432/lms_db"

    JWT_SECRET_KEY: str = "CHANGE_ME_TO_A_64_CHAR_RANDOM_SECRET"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    REFRESH_TOKEN_EXPIRE_DAYS: int = 14
    PRESENTATION_TOKEN_EXPIRE_MINUTES: int = 15

    STORAGE_BACKEND: Literal["local", "s3", "r2"] = "local"
    LOCAL_STORAGE_ROOT: str = "./uploads"
    S3_BUCKET: str = "lms-media"
    S3_ENDPOINT_URL: str | None = None
    S3_ACCESS_KEY_ID: str = ""
    S3_SECRET_ACCESS_KEY: str = ""
    S3_REGION: str = "auto"

    MAX_DOCUMENT_BYTES: int = 25 * 1024 * 1024
    MAX_HTML_BYTES: int = 15 * 1024 * 1024
    MAX_VIDEO_BYTES: int = 200 * 1024 * 1024

    HTML_PRESENTATION_ALLOW_HTTPS_ASSETS: bool = False

    SEED_ADMIN_EMAIL: str = "admin@lms.com"
    SEED_ADMIN_PASSWORD: str = "Admin12345!"
    SEED_ADMIN_NAME: str = "Super Admin"

    # Optional observability (enabled only when SENTRY_DSN is set)
    SENTRY_DSN: str = ""

    # MFA TOTP secret encryption (Fernet key; REQUIRED in production)
    # Generate with: python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
    MFA_ENCRYPTION_KEY: str = ""


def validate_startup_settings(cfg: Settings) -> None:
    """Enforces strong secret configuration when ENVIRONMENT == 'production'."""
    if cfg.ENVIRONMENT != "production":
        return

    secret = (cfg.JWT_SECRET_KEY or "").strip()
    lowered = secret.lower()
    if len(secret) < 48:
        raise RuntimeError(
            "Production startup blocked: JWT_SECRET_KEY must be at least 48 characters long."
        )
    if any(marker in lowered for marker in WEAK_SECRET_MARKERS):
        raise RuntimeError(
            "Production startup blocked: JWT_SECRET_KEY contains a known placeholder value."
        )

    mfa_key = (cfg.MFA_ENCRYPTION_KEY or "").strip()
    if not mfa_key or any(marker in mfa_key.lower() for marker in WEAK_SECRET_MARKERS):
        raise RuntimeError(
            "Production startup blocked: MFA_ENCRYPTION_KEY must be set to a valid Fernet key."
        )
    try:
        from cryptography.fernet import Fernet

        Fernet(mfa_key.encode("utf-8"))
    except Exception as exc:
        raise RuntimeError(
            "Production startup blocked: MFA_ENCRYPTION_KEY is not a valid Fernet key."
        ) from exc


@lru_cache
def get_settings() -> Settings:
    return Settings()
