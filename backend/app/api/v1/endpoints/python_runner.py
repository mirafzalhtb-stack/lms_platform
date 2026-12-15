from __future__ import annotations

import asyncio
import os
import sys
import tempfile
import time
import uuid
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.permissions import ensure_group_access, ensure_group_feature_enabled, get_current_user
from app.models.assignment import Assignment
from app.models.user import User

router = APIRouter(prefix="/python", tags=["Python Sandbox"])

MAX_OUTPUT_CHARS = 32_000


class PythonExecuteRequest(BaseModel):
    assignment_id: uuid.UUID
    source_code: str = Field(max_length=50_000)
    stdin: str = Field(default="", max_length=10_000)


class PythonExecuteResponse(BaseModel):
    stdout: str
    stderr: str
    exit_code: int
    execution_time_ms: int
    timed_out: bool = False


def _apply_posix_limits() -> None:
    try:
        import resource

        resource.setrlimit(resource.RLIMIT_CPU, (5, 5))
        resource.setrlimit(resource.RLIMIT_AS, (256 * 1024 * 1024, 256 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_FSIZE, (1 * 1024 * 1024, 1 * 1024 * 1024))
    except Exception:
        pass


@router.post("/execute", response_model=PythonExecuteResponse)
async def execute_python_sandbox(
    body: PythonExecuteRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> PythonExecuteResponse:
    """Optional server-side isolated subprocess runner gated by python_compiler_enabled."""
    assignment = await db.get(Assignment, body.assignment_id)
    if not assignment:
        raise HTTPException(status_code=404, detail="Assignment not found")
    await ensure_group_access(db, current_user, assignment.group_id)
    await ensure_group_feature_enabled(db, current_user, assignment.group_id, "python_compiler_enabled")

    started = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="lms_py_") as tmpdir:
        script_path = os.path.join(tmpdir, "solution.py")
        with open(script_path, "w", encoding="utf-8") as f:
            f.write(body.source_code)

        safe_env = {"PYTHONIOENCODING": "utf-8", "PYTHONDONTWRITEBYTECODE": "1"}
        preexec = _apply_posix_limits if os.name == "posix" else None

        proc = await asyncio.create_subprocess_exec(
            sys.executable,
            "-I",  # isolated mode: ignore user site-packages and PYTHONPATH
            script_path,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=tmpdir,
            env=safe_env,
            preexec_fn=preexec,
        )

        timed_out = False
        try:
            stdout_b, stderr_b = await asyncio.wait_for(
                proc.communicate(input=body.stdin.encode("utf-8")),
                timeout=5.0,
            )
            exit_code = proc.returncode or 0
        except asyncio.TimeoutError:
            timed_out = True
            proc.kill()
            await proc.communicate()
            stdout_b = b""
            stderr_b = b"Execution timed out (5s server limit)."
            exit_code = 124

    elapsed_ms = int((time.perf_counter() - started) * 1000)
    return PythonExecuteResponse(
        stdout=stdout_b.decode("utf-8", errors="replace")[:MAX_OUTPUT_CHARS],
        stderr=stderr_b.decode("utf-8", errors="replace")[:MAX_OUTPUT_CHARS],
        exit_code=exit_code,
        execution_time_ms=elapsed_ms,
        timed_out=timed_out,
    )
