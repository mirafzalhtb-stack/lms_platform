from __future__ import annotations

import argparse
import asyncio
from datetime import datetime, timezone

from sqlalchemy import delete, select, update

from app.core.database import AsyncSessionLocal
from app.models.user import MfaBackupCode, MfaChallenge, RefreshToken, User
from app.services.audit_service import audit


async def reset_user_mfa_by_email(email: str) -> bool:
    normalized = email.strip().lower()
    async with AsyncSessionLocal() as db:
        user = await db.scalar(select(User).where(User.email == normalized))
        if not user:
            print(f"ERROR: User not found: {normalized}")
            return False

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
            None,
            "mfa.reset",
            ("user", user.id),
            f"Server CLI orqali {user.full_name} ({user.email}) uchun MFA tiklandi (o'chirildi)",
            changes={"mfa_enabled": {"old": old_enabled, "new": False}, "source": {"old": None, "new": "server_cli"}},
            actor_name="Server CLI",
            actor_role="system",
        )
        await db.commit()
        print(
            f"MFA reset complete for {user.email} (role={user.role.value}). "
            "All refresh tokens and backup codes were revoked. "
            "Next login will require setting up a new authenticator app."
        )
        return True


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Emergency server-side MFA reset (use when the only SUPER_ADMIN loses phone & backup codes)."
    )
    parser.add_argument("--email", required=True, help="Email address of the user whose MFA should be reset")
    args = parser.parse_args()
    ok = asyncio.run(reset_user_mfa_by_email(args.email))
    if not ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
