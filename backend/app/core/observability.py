from __future__ import annotations

import json
import logging
import re
import sys
from datetime import datetime, timezone
from typing import Any

from app.core.config import Settings

SENSITIVE_KEY_MARKERS = (
    "authorization",
    "cookie",
    "password",
    "passwd",
    "secret",
    "token",
    "api_key",
    "apikey",
    "webhook",
    "session",
)

SENSITIVE_QUERY_RE = re.compile(
    r"((?:access_|refresh_|media_)?token|password|secret|key)=[^&\s]+",
    re.IGNORECASE,
)

FILTERED = "[Filtered]"


def _is_sensitive_key(key: str) -> bool:
    lowered = key.lower()
    return any(marker in lowered for marker in SENSITIVE_KEY_MARKERS)


def scrub_sensitive_data(obj: Any, *, _depth: int = 0) -> Any:
    """Recursively redacts Authorization headers, cookies, passwords, secrets, and tokens."""
    if _depth > 10:
        return obj
    if isinstance(obj, dict):
        cleaned: dict[Any, Any] = {}
        for k, v in obj.items():
            if isinstance(k, str) and _is_sensitive_key(k):
                cleaned[k] = FILTERED
            else:
                cleaned[k] = scrub_sensitive_data(v, _depth=_depth + 1)
        return cleaned
    if isinstance(obj, list):
        return [scrub_sensitive_data(item, _depth=_depth + 1) for item in obj]
    if isinstance(obj, str):
        return SENSITIVE_QUERY_RE.sub(r"\1=[Filtered]", obj)
    return obj


def scrub_sentry_event(event: dict[str, Any], _hint: dict[str, Any] | None = None) -> dict[str, Any]:
    """Sentry before_send / before_send_transaction hook that strips PII and credentials."""
    req = event.get("request")
    if isinstance(req, dict):
        req.pop("cookies", None)
        if "headers" in req:
            req["headers"] = scrub_sensitive_data(req["headers"])
        if "data" in req:
            req["data"] = scrub_sensitive_data(req["data"])
        if isinstance(req.get("query_string"), str):
            req["query_string"] = SENSITIVE_QUERY_RE.sub(r"\1=[Filtered]", req["query_string"])
        if isinstance(req.get("url"), str):
            req["url"] = SENSITIVE_QUERY_RE.sub(r"\1=[Filtered]", req["url"])

    for section in ("extra", "contexts", "tags"):
        if section in event:
            event[section] = scrub_sensitive_data(event[section])

    breadcrumbs = event.get("breadcrumbs")
    if isinstance(breadcrumbs, dict) and isinstance(breadcrumbs.get("values"), list):
        breadcrumbs["values"] = scrub_sensitive_data(breadcrumbs["values"])

    # Drop user PII fields if anything attached them (keep opaque id only if present)
    user = event.get("user")
    if isinstance(user, dict):
        for pii_field in ("email", "username", "ip_address", "name"):
            user.pop(pii_field, None)

    return event


def init_sentry(cfg: Settings) -> bool:
    """Initializes Sentry only when SENTRY_DSN is explicitly configured."""
    dsn = (cfg.SENTRY_DSN or "").strip()
    if not dsn:
        return False

    try:
        import sentry_sdk
        from sentry_sdk.integrations.fastapi import FastApiIntegration
    except ImportError:
        logging.getLogger("lms.api").warning("SENTRY_DSN is set but sentry-sdk is not installed.")
        return False

    sentry_sdk.init(
        dsn=dsn,
        environment=cfg.ENVIRONMENT,
        integrations=[FastApiIntegration()],
        traces_sample_rate=0.1,
        send_default_pii=False,
        before_send=scrub_sentry_event,
        before_send_transaction=scrub_sentry_event,
    )
    return True


class JsonLogFormatter(logging.Formatter):
    """Formats log records as single-line JSON for Docker json-file log rotation."""

    STRUCTURED_FIELDS = (
        "request_id",
        "method",
        "path",
        "status",
        "duration_ms",
        "user_id",
    )

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for field in self.STRUCTURED_FIELDS:
            val = getattr(record, field, None)
            if val is not None:
                payload[field] = val
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, ensure_ascii=False, default=str)


def configure_json_logging(level: int = logging.INFO) -> None:
    """Configures structured JSON logging on stdout for application loggers."""
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonLogFormatter())

    for logger_name in ("lms.api", "lms.http", "lms.payments.webhook"):
        log = logging.getLogger(logger_name)
        log.handlers.clear()
        log.addHandler(handler)
        log.setLevel(level)
        log.propagate = False
