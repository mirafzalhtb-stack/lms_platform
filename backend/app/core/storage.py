from __future__ import annotations

import hashlib
import os
import re
import tempfile
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import aiofiles
from fastapi import HTTPException, UploadFile, status
from fastapi.responses import FileResponse, StreamingResponse

from app.core.config import get_settings
from app.models.enums import MaterialType, StorageBackend

settings = get_settings()

UPLOAD_CHUNK_BYTES = 1024 * 1024  # 1 MB upload streaming chunks
DOWNLOAD_CHUNK_BYTES = 64 * 1024  # 64 KB download streaming chunks
RANGE_HEADER_RE = re.compile(r"^bytes=(\d*)-(\d*)$")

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


@dataclass(frozen=True)
class StoredUploadResult:
    storage_key: str
    material_type: MaterialType
    extension: str
    mime_type: str
    size_bytes: int
    sha256_checksum: str


class StorageProvider(Protocol):
    backend: StorageBackend

    async def save(self, key: str, data: bytes, content_type: str) -> None: ...
    async def save_from_path(self, key: str, src_path: Path, content_type: str) -> None: ...
    async def read(self, key: str) -> bytes: ...
    async def get_size(self, key: str) -> int: ...
    async def delete(self, key: str) -> None: ...
    def build_download_response(
        self,
        key: str,
        *,
        media_type: str,
        headers: dict[str, str],
        range_header: str | None = None,
    ) -> FileResponse | StreamingResponse: ...


def _parse_byte_range(range_header: str, total_size: int) -> tuple[int, int] | None:
    match = RANGE_HEADER_RE.match(range_header.strip())
    if not match:
        return None
    start_str, end_str = match.groups()
    if start_str == "" and end_str == "":
        return None
    if start_str == "":
        # Suffix byte range: bytes=-500
        suffix = int(end_str)
        start = max(0, total_size - suffix)
        end = total_size - 1
    else:
        start = int(start_str)
        end = int(end_str) if end_str else total_size - 1
    if start >= total_size or end < start:
        raise HTTPException(
            status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
            headers={"Content-Range": f"bytes */{total_size}"},
        )
    return start, min(end, total_size - 1)


async def _iter_local_file_range(path: Path, start: int, end: int) -> AsyncIterator[bytes]:
    remaining = end - start + 1
    async with aiofiles.open(path, "rb") as f:
        await f.seek(start)
        while remaining > 0:
            chunk = await f.read(min(DOWNLOAD_CHUNK_BYTES, remaining))
            if not chunk:
                break
            remaining -= len(chunk)
            yield chunk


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

    async def save_from_path(self, key: str, src_path: Path, content_type: str) -> None:
        dest = self._safe_path(key)
        dest.parent.mkdir(parents=True, exist_ok=True)
        os.replace(src_path, dest)

    async def read(self, key: str) -> bytes:
        path = self._safe_path(key)
        if not path.exists():
            raise HTTPException(status_code=404, detail="Stored asset not found")
        async with aiofiles.open(path, "rb") as f:
            return await f.read()

    async def get_size(self, key: str) -> int:
        path = self._safe_path(key)
        if not path.exists():
            raise HTTPException(status_code=404, detail="Stored asset not found")
        return path.stat().st_size

    async def delete(self, key: str) -> None:
        path = self._safe_path(key)
        if path.exists():
            os.remove(path)

    def build_download_response(
        self,
        key: str,
        *,
        media_type: str,
        headers: dict[str, str],
        range_header: str | None = None,
    ) -> FileResponse | StreamingResponse:
        path = self._safe_path(key)
        if not path.exists():
            raise HTTPException(status_code=404, detail="Stored asset not found")
        total_size = path.stat().st_size

        if range_header:
            byte_range = _parse_byte_range(range_header, total_size)
            if byte_range is not None:
                start, end = byte_range
                length = end - start + 1
                return StreamingResponse(
                    _iter_local_file_range(path, start, end),
                    status_code=status.HTTP_206_PARTIAL_CONTENT,
                    media_type=media_type,
                    headers={
                        **headers,
                        "Accept-Ranges": "bytes",
                        "Content-Range": f"bytes {start}-{end}/{total_size}",
                        "Content-Length": str(length),
                    },
                )

        return FileResponse(
            path=path,
            media_type=media_type,
            headers={**headers, "Accept-Ranges": "bytes"},
        )


class S3CompatibleStorage:
    """Supports AWS S3, Cloudflare R2, and local MinIO with streamed uploads and ranged GetObject."""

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

    async def save_from_path(self, key: str, src_path: Path, content_type: str) -> None:
        import aioboto3

        session = aioboto3.Session()
        async with session.client(**self._client_kwargs()) as client:
            with open(src_path, "rb") as f:
                await client.upload_fileobj(
                    f,
                    self.bucket,
                    key,
                    ExtraArgs={"ContentType": content_type},
                )

    async def read(self, key: str) -> bytes:
        import aioboto3

        session = aioboto3.Session()
        async with session.client(**self._client_kwargs()) as client:
            try:
                resp = await client.get_object(Bucket=self.bucket, Key=key)
                return await resp["Body"].read()
            except Exception as exc:
                raise HTTPException(status_code=404, detail="Stored object not found") from exc

    async def get_size(self, key: str) -> int:
        import aioboto3

        session = aioboto3.Session()
        async with session.client(**self._client_kwargs()) as client:
            try:
                head = await client.head_object(Bucket=self.bucket, Key=key)
                return int(head["ContentLength"])
            except Exception as exc:
                raise HTTPException(status_code=404, detail="Stored object not found") from exc

    async def delete(self, key: str) -> None:
        import aioboto3

        session = aioboto3.Session()
        async with session.client(**self._client_kwargs()) as client:
            await client.delete_object(Bucket=self.bucket, Key=key)

    def build_download_response(
        self,
        key: str,
        *,
        media_type: str,
        headers: dict[str, str],
        range_header: str | None = None,
    ) -> StreamingResponse:
        import aioboto3

        get_kwargs: dict[str, str] = {"Bucket": self.bucket, "Key": key}
        response_status = status.HTTP_200_OK
        extra_headers = {**headers, "Accept-Ranges": "bytes"}
        if range_header and RANGE_HEADER_RE.match(range_header.strip()):
            get_kwargs["Range"] = range_header.strip()
            response_status = status.HTTP_206_PARTIAL_CONTENT

        async def _stream_s3() -> AsyncIterator[bytes]:
            session = aioboto3.Session()
            async with session.client(**self._client_kwargs()) as client:
                resp = await client.get_object(**get_kwargs)
                body = resp["Body"]
                while True:
                    chunk = await body.read(DOWNLOAD_CHUNK_BYTES)
                    if not chunk:
                        break
                    yield chunk

        return StreamingResponse(
            _stream_s3(),
            status_code=response_status,
            media_type=media_type,
            headers=extra_headers,
        )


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


def build_storage_key(prefix: str, ext: str) -> str:
    return f"{prefix}/{uuid.uuid4().hex}{ext}"


def inspect_upload_metadata(
    file: UploadFile,
    *,
    allowed_types: set[MaterialType] | None = None,
) -> tuple[MaterialType, str, str, int]:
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

    return material_type, ext, content_type, max_bytes


async def stream_and_save_upload(
    file: UploadFile,
    storage: StorageProvider,
    prefix: str,
    *,
    allowed_types: set[MaterialType] | None = None,
) -> StoredUploadResult:
    """
    Streams UploadFile to disk in 1 MB chunks, verifies magic bytes on the first chunk,
    tracks size incrementally, and deletes partial temp files immediately on failure.
    """
    material_type, ext, content_type, max_bytes = inspect_upload_metadata(
        file, allowed_types=allowed_types
    )

    tmp_dir = (
        Path(settings.LOCAL_STORAGE_ROOT).resolve()
        if storage.backend == StorageBackend.LOCAL
        else Path(tempfile.gettempdir())
    )
    tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp_path = tmp_dir / f".upload_{uuid.uuid4().hex}{ext}.part"

    hasher = hashlib.sha256()
    total_bytes = 0
    checked_magic = False

    try:
        async with aiofiles.open(tmp_path, "wb") as out:
            while True:
                chunk = await file.read(UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                if not checked_magic:
                    _verify_magic_bytes(chunk, ext)
                    checked_magic = True
                total_bytes += len(chunk)
                if total_bytes > max_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds size limit ({max_bytes // (1024 * 1024)} MB)",
                    )
                hasher.update(chunk)
                await out.write(chunk)

        if total_bytes == 0:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")

        storage_key = build_storage_key(prefix, ext)
        await storage.save_from_path(storage_key, tmp_path, content_type)
        return StoredUploadResult(
            storage_key=storage_key,
            material_type=material_type,
            extension=ext,
            mime_type=content_type,
            size_bytes=total_bytes,
            sha256_checksum=hasher.hexdigest(),
        )
    finally:
        if tmp_path.exists():
            try:
                os.remove(tmp_path)
            except OSError:
                pass
