import asyncio
from sqlalchemy import select

from app.core.config import get_settings
from app.core.database import AsyncSessionLocal
from app.core.security import hash_password
from app.models.enums import UserRole
from app.models.user import User


async def seed() -> None:
    settings = get_settings()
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
        )
        db.add(admin)
        await db.commit()
        print(f"Created Super Admin: {admin.email}")


if __name__ == "__main__":
    asyncio.run(seed())
