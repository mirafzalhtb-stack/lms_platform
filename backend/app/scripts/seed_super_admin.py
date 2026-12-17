import asyncio
from sqlalchemy import select

from app.core.config import Settings, get_settings
from app.core.database import AsyncSessionLocal
from app.core.security import hash_password
from app.models.enums import UserRole
from app.models.user import User

DEFAULT_INSECURE_SEED_PASSWORD = "Admin12345!"
MIN_PROD_SEED_PASSWORD_LENGTH = 12


def validate_seed_admin_password(cfg: Settings) -> None:
    """Refuses weak/default SEED_ADMIN_PASSWORD in production."""
    if cfg.ENVIRONMENT != "production":
        return
    pwd = cfg.SEED_ADMIN_PASSWORD or ""
    if len(pwd) < MIN_PROD_SEED_PASSWORD_LENGTH or pwd == DEFAULT_INSECURE_SEED_PASSWORD:
        raise RuntimeError(
            "Production seed blocked: SEED_ADMIN_PASSWORD must be at least 12 characters "
            "and must not be 'Admin12345!'."
        )


async def seed() -> None:
    settings = get_settings()
    validate_seed_admin_password(settings)
    async with AsyncSessionLocal() as db:
        existing = await db.scalar(select(User).where(User.email == settings.SEED_ADMIN_EMAIL.lower()))
        if existing:
            print(f"Super Admin already exists: {existing.email}")
            return

        admin = User(
            email=settings.SEED_ADMIN_EMAIL.lower(),
            password_hash=hash_password(settings.SEED_ADMIN_PASSWORD),
            full_name=settings.SEED_ADMIN_NAME,
            role=UserRole.SUPER_ADMIN,
            is_active=True,
            must_change_password=True,
        )
        db.add(admin)
        await db.commit()
        print(f"Created Super Admin: {admin.email}")


if __name__ == "__main__":
    asyncio.run(seed())
