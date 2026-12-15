from __future__ import annotations

import hashlib
import os
import uuid
from pathlib import Path
from typing import Protocol

import aiofiles
from fastapi import HTTPException, UploadFile

from app.core.config import get_settings
from app.models.enums import MaterialType, StorageBackend

settings = get_settings()

ALLOWED_EXTENSIONS: dict[str, tuple[MaterialType, set[str], int]] = {
    ".html": (MaterialType.HTML_PRESENTATION, {"text/html", "application/xhtml+xml"}, settings.MAX_HTML_BYTES),
    ".htm": (MaterialType.HTML_PRESENTATION, {"text/html"}, settings.MAX_HTML_BYTES),
    ".pdf": (MaterialType.PDF, {"application/pdf"}, settings.MAX_DOCUMENT_BYTES),
    ".docx": (
        MaterialType.DOCX,
        {"application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream"},
        settings.MAX_DOCUMENT_BYTES,
    ),
    ".jpg": (MaterialType.IMAGE, {"image/jpeg"}, settings.MAX_DOCUMENT_BYTES),
    ".jpeg": (MaterialType.IMAGE, {"image/jpeg"}, settings.MAX_DOCUMENT_BYTES),
    ".png": (MaterialType.IMAGE, {"image/png"}, settings.MAX_DOCUMENT_BYTES),
    ".mp4": (MaterialType.SERVER_VIDEO, {"video/mp4"}, settings.MAX_VIDEO_BYTES),
    ".webm": (MaterialType.SERVER_VIDEO, {"video/webm"}, settings.MAX_VIDEO_BYTES),
}


class StorageProvider(Protocol):
    backend: StorageBackend

    async def save(self, key: str, data: bytes, content_type: str) -> None: ...
    async def read(self, key: str) -> bytes: ...
    async def delete(self, key: str) -> None: ...


class LocalDiskStorage:
    backend = StorageBackend.LOCAL

    def __init__(self, root: str) -> None:
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _safe_path(self, key: str) -> Path:
        target = (self.root / key).resolve()
        if not str(target).startswith(str(self.root)):
            raise HTTPException(status_code=400, detail="Invalid storage key")
        return target

    async def save(self, key: str, data: bytes, content_type: str) -> None:
        path = self._safe_path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        async with aiofiles.open(path, "wb") as f:
            await f.write(data)

    async def read(self, key: str) -> bytes:
        path = self._safe_path(key)
        if not path.exists():
            raise HTTPException(status_code=404, detail="Stored asset not found")
        async with aiofiles.open(path, "rb") as f:
            return await f.read()

    async def delete(self, key: str) -> None:
        path = self._safe_path(key)
        if path.exists():
            os.remove(path)


class S3CompatibleStorage:
    """Supports AWS S3, Cloudflare R2, and local MinIO via aioboto3."""

    def __init__(
        self,
        backend: StorageBackend,
        bucket: str,
        endpoint_url: str | None,
        access_key_id: str,
        secret_access_key: str,
        region: str,
    ) -> None:
        self.backend = backend
        self.bucket = bucket
        self.endpoint_url = endpoint_url
        self.access_key_id = access_key_id
        self.secret_access_key = secret_access_key
        self.region = region

    def _client_kwargs(self) -> dict:
        return {
            "service_name": "s3",
            "endpoint_url": self.endpoint_url,
            "aws_access_key_id": self.access_key_id,
            "aws_secret_access_key": self.secret_access_key,
            "region_name": self.region,
        }

    async def save(self, key: str, data: bytes, content_type: str) -> None:
        import aioboto3

        session = aioboto3.Session()
        async with session.client(**self._client_kwargs()) as client:
            await client.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType=content_type)

    async def read(self, key: str) -> bytes:
        import aioboto3

        session = aioboto3.Session()
        async with session.client(**self._client_kwargs()) as client:
            try:
                resp = await client.get_object(Bucket=self.bucket, Key=key)
                return await resp["Body"].read()
            except Exception as exc:
                raise HTTPException(status_code=404, detail="Stored object not found") from exc

    async def delete(self, key: str) -> None:
        import aioboto3

        session = aioboto3.Session()
        async with session.client(**self._client_kwargs()) as client:
            await client.delete_object(Bucket=self.bucket, Key=key)


def get_storage_provider() -> StorageProvider:
    if settings.STORAGE_BACKEND == "local":
        return LocalDiskStorage(settings.LOCAL_STORAGE_ROOT)
    backend = StorageBackend.R2 if settings.STORAGE_BACKEND == "r2" else StorageBackend.S3
    return S3CompatibleStorage(
        backend=backend,
        bucket=settings.S3_BUCKET,
        endpoint_url=settings.S3_ENDPOINT_URL,
        access_key_id=settings.S3_ACCESS_KEY_ID,
        secret_access_key=settings.S3_SECRET_ACCESS_KEY,
        region=settings.S3_REGION,
    )


def _verify_magic_bytes(data: bytes, ext: str) -> None:
    """Blocks renamed HTML/JS polyglots disguised as images, PDFs, or DOCX files."""
    if ext in {".jpg", ".jpeg"} and not data.startswith(b"\xff\xd8\xff"):
        raise HTTPException(status_code=400, detail="Invalid JPEG file signature")
    if ext == ".png" and not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise HTTPException(status_code=400, detail="Invalid PNG file signature")
    if ext == ".pdf" and not data.lstrip().startswith(b"%PDF-"):
        raise HTTPException(status_code=400, detail="Invalid PDF file signature")
    if ext == ".docx" and not data.startswith(b"PK\x03\x04"):
        raise HTTPException(status_code=400, detail="Invalid DOCX archive signature")
    if ext == ".webm" and not data.startswith(b"\x1a\x45\xdf\xa3"):
        raise HTTPException(status_code=400, detail="Invalid WebM file signature")
    if ext == ".mp4" and b"ftyp" not in data[:32]:
        raise HTTPException(status_code=400, detail="Invalid MP4 file signature")


async def validate_and_read_upload(
    file: UploadFile,
    *,
    allowed_types: set[MaterialType] | None = None,
) -> tuple[bytes, MaterialType, str, str, str]:
    filename = file.filename or "upload"
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=400, detail=f"Unsupported file extension: '{ext}'")

    material_type, valid_mimes, max_bytes = ALLOWED_EXTENSIONS[ext]
    if allowed_types and material_type not in allowed_types:
        raise HTTPException(status_code=400, detail=f"File type '{material_type.value}' is not allowed here")

    content_type = (file.content_type or "application/octet-stream").lower()
    if content_type not in valid_mimes:
        raise HTTPException(status_code=400, detail=f"Invalid MIME type '{content_type}' for '{ext}'")

    data = await file.read()
    if len(data) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty")
    if len(data) > max_bytes:
        raise HTTPException(status_code=413, detail=f"File exceeds size limit ({max_bytes // (1024 * 1024)} MB)")

    _verify_magic_bytes(data, ext)
    sha256 = hashlib.sha256(data).hexdigest()
    return data, material_type, ext, content_type, sha256


def build_storage_key(prefix: str, ext: str) -> str:
    return f"{prefix}/{uuid.uuid4().hex}{ext}"
