import asyncio
from contextlib import asynccontextmanager
import logging
import re
import time
import uuid
from fastapi import Depends, FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints import (
    admin,
    analytics,
    announcements,
    assignments,
    attendance,
    audit,
    auth,
    courses,
    finance,
    lessons,
    materials,
    payments,
    presentations,
    quizzes,
    reminders,
    requests,
    schedule,
    templates,
)
from app.core.config import Settings, get_settings, validate_startup_settings
from app.core.database import get_db
from app.core.i18n import infer_error_code
from app.core.observability import configure_json_logging, init_sentry
from app.core.storage import get_storage_provider
from app.services.crm_import_service import run_scheduled_crm_sync_tick

logger = logging.getLogger("lms.api")
http_logger = logging.getLogger("lms.http")
SAFE_REQUEST_ID_RE = re.compile(r"[^A-Za-z0-9._-]")
HEALTH_CHECK_TIMEOUT_SECONDS = 2.0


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
    configure_json_logging()
    init_sentry(active_settings)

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
        raw_rid = request.headers.get("X-Request-ID") or ""
        cleaned_rid = SAFE_REQUEST_ID_RE.sub("", raw_rid)[:64]
        request_id = cleaned_rid or uuid.uuid4().hex[:16]
        request.state.request_id = request_id
        start = time.perf_counter()

        try:
            response = await call_next(request)
        except Exception:
            duration_ms = round((time.perf_counter() - start) * 1000, 2)
            http_logger.error(
                "http_request_error",
                extra={
                    "request_id": request_id,
                    "method": request.method,
                    "path": request.url.path,
                    "status": 500,
                    "duration_ms": duration_ms,
                    "user_id": getattr(request.state, "user_id", None),
                },
            )
            raise

        duration_ms = round((time.perf_counter() - start) * 1000, 2)
        response.headers["X-Request-ID"] = request_id
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        http_logger.info(
            "http_request",
            extra={
                "request_id": request_id,
                "method": request.method,
                "path": request.url.path,
                "status": response.status_code,
                "duration_ms": duration_ms,
                "user_id": getattr(request.state, "user_id", None),
            },
        )
        return response

    @application.exception_handler(StarletteHTTPException)
    async def http_exception_handler(_: Request, exc: StarletteHTTPException):
        if isinstance(exc.detail, dict):
            code = str(exc.detail.get("code") or infer_error_code(exc.status_code, str(exc.detail)))
            message = str(exc.detail.get("message") or exc.detail.get("detail") or code)
            return JSONResponse(
                status_code=exc.status_code,
                content={"code": code, "message": message, "detail": exc.detail},
                headers=exc.headers,
            )
        msg = str(exc.detail or "")
        code = infer_error_code(exc.status_code, msg)
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": code, "message": msg, "detail": exc.detail},
            headers=exc.headers,
        )

    @application.exception_handler(IntegrityError)
    async def integrity_error_handler(_: Request, exc: IntegrityError):
        logger.warning("Database integrity error: %s", exc)
        msg = "Record already exists or violates a relational constraint."
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"code": "CONFLICT", "message": msg, "detail": msg},
        )

    @application.exception_handler(RequestValidationError)
    async def validation_error_handler(_: Request, exc: RequestValidationError):
        return JSONResponse(
            status_code=422,
            content={
                "code": "VALIDATION_ERROR",
                "message": "Validation failed",
                "detail": "Validation failed",
                "errors": exc.errors(),
            },
        )

    @application.exception_handler(Exception)
    async def unhandled_exception_handler(_: Request, exc: Exception):
        logger.exception("Unhandled server exception: %s", exc)
        msg = "Internal server error. Please try again later."
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content={"code": "INTERNAL_ERROR", "message": msg, "detail": msg},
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
        audit.router,
        finance.router,
        quizzes.router,
    ):
        application.include_router(router, prefix=active_settings.API_V1_PREFIX)

    @application.get("/health")
    async def health():
        return {"status": "ok"}

    @application.get("/health/ready")
    async def health_ready(db: AsyncSession = Depends(get_db)):
        checks: dict[str, str] = {"database": "ok", "storage": "ok"}

        # 1. Database connectivity check (SELECT 1 with 2s timeout)
        try:
            await asyncio.wait_for(db.execute(text("SELECT 1")), timeout=HEALTH_CHECK_TIMEOUT_SECONDS)
        except Exception as exc:
            logger.warning("Readiness DB check failed: %s", type(exc).__name__)
            checks["database"] = "failed"

        # 2. Storage write/read/delete probe with a tiny temp file
        probe_key = f".healthcheck/ready_{uuid.uuid4().hex}.tmp"
        probe_payload = b"ok"
        storage = None
        try:
            storage = get_storage_provider()
            await asyncio.wait_for(
                storage.save(probe_key, probe_payload, "text/plain"),
                timeout=HEALTH_CHECK_TIMEOUT_SECONDS,
            )
            read_back = await asyncio.wait_for(
                storage.read(probe_key),
                timeout=HEALTH_CHECK_TIMEOUT_SECONDS,
            )
            if read_back != probe_payload:
                checks["storage"] = "failed"
        except Exception as exc:
            logger.warning("Readiness storage check failed: %s", type(exc).__name__)
            checks["storage"] = "failed"
        finally:
            if storage is not None:
                try:
                    await asyncio.wait_for(storage.delete(probe_key), timeout=HEALTH_CHECK_TIMEOUT_SECONDS)
                except Exception:
                    pass

        failed = [name for name, state in checks.items() if state != "ok"]
        if failed:
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content={"status": "unhealthy", "checks": checks, "failed": failed},
            )
        return {"status": "ok", "checks": checks}

    return application


app = create_app()
