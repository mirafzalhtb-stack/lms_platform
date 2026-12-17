import asyncio
from contextlib import asynccontextmanager
import logging
import uuid
from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError

from app.api.v1.endpoints import (
    admin,
    analytics,
    announcements,
    assignments,
    attendance,
    auth,
    courses,
    lessons,
    materials,
    payments,
    presentations,
    reminders,
    requests,
    schedule,
    templates,
)
from app.core.config import Settings, get_settings, validate_startup_settings
from app.services.crm_import_service import run_scheduled_crm_sync_tick

logger = logging.getLogger("lms.api")


async def _crm_auto_sync_loop() -> None:
    while True:
        try:
            await run_scheduled_crm_sync_tick()
        except Exception as exc:
            logger.warning("Auto-sync loop error: %s", exc)
        await asyncio.sleep(30)


def create_app(cfg: Settings | None = None) -> FastAPI:
    active_settings = cfg or get_settings()
    validate_startup_settings(active_settings)

    is_prod = active_settings.ENVIRONMENT == "production"

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        try:
            await auth.cleanup_old_login_attempts()
        except Exception as exc:
            logger.warning("Startup login_attempts cleanup skipped: %s", exc)
        task = asyncio.create_task(_crm_auto_sync_loop())
        try:
            yield
        finally:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    application = FastAPI(
        title=active_settings.APP_NAME,
        version="1.0.0",
        lifespan=lifespan,
        docs_url=None if is_prod else "/docs",
        redoc_url=None if is_prod else "/redoc",
        openapi_url=None if is_prod else "/openapi.json",
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=active_settings.FRONTEND_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.middleware("http")
    async def add_security_and_trace_headers(request: Request, call_next):
        request_id = request.headers.get("X-Request-ID") or uuid.uuid4().hex[:12]
        response = await call_next(request)
        response.headers["X-Request-ID"] = request_id
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        return response

    @application.exception_handler(IntegrityError)
    async def integrity_error_handler(_: Request, exc: IntegrityError):
        logger.warning("Database integrity error: %s", exc)
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"detail": "Record already exists or violates a relational constraint."},
        )

    @application.exception_handler(RequestValidationError)
    async def validation_error_handler(_: Request, exc: RequestValidationError):
        return JSONResponse(
            status_code=422,
            content={"detail": "Validation failed", "errors": exc.errors()},
        )

    @application.exception_handler(Exception)
    async def unhandled_exception_handler(_: Request, exc: Exception):
        logger.exception("Unhandled server exception: %s", exc)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"detail": "Internal server error. Please try again later."},
        )

    for router in (
        auth.router,
        admin.router,
        courses.router,
        reminders.router,
        lessons.router,
        materials.router,
        presentations.router,
        assignments.router,
        attendance.router,
        schedule.router,
        payments.router,
        requests.router,
        analytics.router,
        announcements.router,
        templates.router,
    ):
        application.include_router(router, prefix=active_settings.API_V1_PREFIX)

    @application.get("/health")
    async def health():
        return {"status": "ok"}

    return application


app = create_app()
