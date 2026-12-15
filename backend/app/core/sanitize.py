from __future__ import annotations

import re
from pathlib import Path
from urllib.parse import urlparse

SCRIPT_BLOCK_RE = re.compile(r"<\s*(script|iframe|object|embed|style)[^>]*>.*?<\s*/\s*\1\s*>", re.IGNORECASE | re.DOTALL)
HTML_TAG_RE = re.compile(r"<[^>]+>")
CTRL_CHARS_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._ -]+")


def sanitize_text(value: str | None, *, max_length: int | None = None) -> str | None:
    """Strips embedded script/HTML tags and control characters from plain-text fields."""
    if value is None:
        return None
    cleaned = CTRL_CHARS_RE.sub("", value)
    cleaned = SCRIPT_BLOCK_RE.sub("", cleaned)
    cleaned = HTML_TAG_RE.sub("", cleaned)
    cleaned = cleaned.strip()
    if max_length is not None:
        cleaned = cleaned[:max_length]
    return cleaned or None


def validate_http_url(url: str | None, *, field_name: str = "URL") -> str | None:
    """Strictly allows only http:// or https:// URLs (blocks javascript:, data:, vbscript:)."""
    if url is None:
        return None
    trimmed = CTRL_CHARS_RE.sub("", url).strip()
    if not trimmed:
        return None
    parsed = urlparse(trimmed)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"{field_name} faqat http:// yoki https:// havola bo'lishi kerak.")
    return trimmed


def safe_download_filename(filename: str | None, fallback: str = "file") -> str:
    """Prevents HTTP header injection / CRLF smuggling in Content-Disposition headers."""
    name = Path(filename or fallback).name
    name = CTRL_CHARS_RE.sub("", name).replace('"', "").replace("'", "")
    name = SAFE_FILENAME_RE.sub("_", name).strip(" .")
    return (name or fallback)[:180]
