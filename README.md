# Multi-Role LMS Platform

Decoupled **FastAPI + PostgreSQL (SQLAlchemy 2.0 + Alembic)** backend and **React + TypeScript + Vite + Tailwind CSS + Monaco Editor + Pyodide** frontend.

## Key Capabilities
- **Roles & Dynamic Feature Permissions (RBAC + FBAC):** Super Admin toggles `python_compiler_enabled`, `ielts_module_enabled`, and `server_video_upload_enabled` per teacher (with optional per-group overrides).
- **Safe Interactive `.html` Presentations:** Scoped short-lived launch tokens + CSP `sandbox allow-scripts allow-forms` + fullscreen `<iframe sandbox>` without `allow-same-origin`.
- **Teacher Workspace:** Assigned groups, personal Reminders panel, drag-and-drop materials (`.html`, `.pdf`, `.docx`, `.jpg`/`.png`, server videos, YouTube links), dynamic File / Python / IELTS assignment builders, and submission grading with comments.
- **Student Workspace:** Enrolled groups, interactive lesson player, timestamped **Video Reminder Questions**, in-browser **Python (Pyodide Web Worker)** with test-case runner, **IELTS** text/option/gap/writing submission form (no audio/speaking), and drag-and-drop homework uploads.

## 1. Run Everything with Docker Compose (Recommended)
```bash
cp .env.example .env
docker compose up --build
```
- **Web App (Nginx + React):** `http://localhost:8080`
- **FastAPI Docs (Swagger):** `http://localhost:8000/docs`
- **MinIO Console (S3 storage):** `http://localhost:9001`
- **Default Super Admin:** `admin@lms.com` / `Admin12345!`

## 2. Local Development (Without Docker for App)
### Backend
```bash
cd backend
python -m venv .venv
# PowerShell: .venv\Scripts\Activate.ps1
pip install -e ".[s3]"
alembic upgrade head
python -m app.scripts.seed_super_admin
uvicorn app.main:app --reload
```

### Frontend
```bash
cd frontend
npm install
npm run dev
```
Frontend dev server runs at `http://localhost:5173` and proxies `/api` to `http://localhost:8000`.
