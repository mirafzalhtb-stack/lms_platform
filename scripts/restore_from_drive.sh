#!/usr/bin/env bash
set -Eeuo pipefail

# Prevent Git Bash on Windows from rewriting Linux container paths.
export MSYS_NO_PATHCONV=1

# Interactive restore helper for encrypted Google Drive backups created by scripts/backup.sh.
# Runs entirely through Docker (no host rclone or gunzip required).
#
# Usage:
#   ./scripts/restore_from_drive.sh                      # list backups and choose interactively
#   ./scripts/restore_from_drive.sh 2026-12-17_033000    # restore a specific backup timestamp

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_DIR="${APP_DIR:-$DEFAULT_APP_DIR}"
RCLONE_DIR="${RCLONE_DIR:-${APP_DIR}/rclone}"
RCLONE_CONF="${RCLONE_DIR}/rclone.conf"
RCLONE_IMAGE="${RCLONE_IMAGE:-rclone/rclone:latest}"
REQUESTED_TS="${1:-}"

docker_host_path() {
  local target="$1"
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -w "$target"
  else
    printf '%s' "$target"
  fi
}

read_env_var() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" .env | tail -n 1 || true)"
  if [[ -z "$line" ]]; then
    return 0
  fi
  line="${line#*=}"
  line="${line%$'\r'}"
  printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
}

cd "$APP_DIR"

if [[ ! -f .env ]]; then
  echo "ERROR: ${APP_DIR}/.env not found." >&2
  exit 1
fi

POSTGRES_USER="$(read_env_var POSTGRES_USER)"
POSTGRES_DB="$(read_env_var POSTGRES_DB)"
POSTGRES_USER="${POSTGRES_USER:-lms}"
POSTGRES_DB="${POSTGRES_DB:-lms_db}"

ENV_COMPOSE_FILE="$(read_env_var BACKUP_COMPOSE_FILE)"
COMPOSE_FILE="${COMPOSE_FILE:-${ENV_COMPOSE_FILE:-docker-compose.prod.yml}}"

ENV_RCLONE_REMOTE="$(read_env_var RCLONE_REMOTE)"
RCLONE_REMOTE="${RCLONE_REMOTE:-${ENV_RCLONE_REMOTE:-gdrive-crypt}}"

if [[ ! -f "$RCLONE_CONF" ]]; then
  echo "ERROR: rclone config not found at ${RCLONE_CONF}. See DEPLOY.md for Google Drive setup." >&2
  exit 1
fi
chmod 600 "$RCLONE_CONF" 2>/dev/null || true

HOST_RCLONE_DIR="$(docker_host_path "$RCLONE_DIR")"

echo "==> Listing encrypted backups on ${RCLONE_REMOTE}: ..."
REMOTE_FILES="$(docker run --rm \
  -v "${HOST_RCLONE_DIR}:/config/rclone" \
  "$RCLONE_IMAGE" \
  lsf --files-only "${RCLONE_REMOTE}:" | tr -d '\r')"

if [[ -z "$REMOTE_FILES" ]]; then
  echo "ERROR: No backup files found on ${RCLONE_REMOTE}:." >&2
  exit 1
fi

# Extract unique timestamps from lms_db_<TS>.sql.gz and lms_uploads_<TS>.tar.gz (newest first)
mapfile -t TIMESTAMPS < <(
  printf '%s\n' "$REMOTE_FILES" \
    | sed -n -e 's/^lms_db_\([0-9_-]*\)\.sql\.gz$/\1/p' -e 's/^lms_uploads_\([0-9_-]*\)\.tar\.gz$/\1/p' \
    | sort -u -r
)

if [[ "${#TIMESTAMPS[@]}" -eq 0 ]]; then
  echo "ERROR: No LMS backup timestamps found on ${RCLONE_REMOTE}:." >&2
  exit 1
fi

echo ""
echo "Available backups on ${RCLONE_REMOTE}: (newest first):"
for idx in "${!TIMESTAMPS[@]}"; do
  ts="${TIMESTAMPS[$idx]}"
  has_db="missing"
  has_up="missing"
  if printf '%s\n' "$REMOTE_FILES" | grep -qx "lms_db_${ts}.sql.gz"; then
    has_db="DB"
  fi
  if printf '%s\n' "$REMOTE_FILES" | grep -qx "lms_uploads_${ts}.tar.gz"; then
    has_up="Uploads"
  fi
  printf "  [%2d] %s  (%s + %s)\n" "$((idx + 1))" "$ts" "$has_db" "$has_up"
done
echo ""

SELECTED_TS="$REQUESTED_TS"
if [[ -z "$SELECTED_TS" ]]; then
  read -r -p "Enter backup number [1-${#TIMESTAMPS[@]}] or timestamp (empty to cancel): " CHOICE
  if [[ -z "$CHOICE" ]]; then
    echo "Cancelled."
    exit 0
  fi
  if [[ "$CHOICE" =~ ^[0-9]+$ ]] && (( CHOICE >= 1 && CHOICE <= ${#TIMESTAMPS[@]} )); then
    SELECTED_TS="${TIMESTAMPS[$((CHOICE - 1))]}"
  else
    SELECTED_TS="$CHOICE"
  fi
fi

DB_FILE="lms_db_${SELECTED_TS}.sql.gz"
UPLOADS_FILE="lms_uploads_${SELECTED_TS}.tar.gz"

HAS_DB=0
HAS_UPLOADS=0
if printf '%s\n' "$REMOTE_FILES" | grep -qx "$DB_FILE"; then HAS_DB=1; fi
if printf '%s\n' "$REMOTE_FILES" | grep -qx "$UPLOADS_FILE"; then HAS_UPLOADS=1; fi

if [[ "$HAS_DB" -eq 0 && "$HAS_UPLOADS" -eq 0 ]]; then
  echo "ERROR: Backup timestamp '${SELECTED_TS}' not found on ${RCLONE_REMOTE}:." >&2
  exit 1
fi

RESTORE_DIR="${APP_DIR}/backups/.restore_${SELECTED_TS}_$$"
mkdir -p "$RESTORE_DIR"
chmod 700 "$RESTORE_DIR" 2>/dev/null || true
trap 'rm -rf "$RESTORE_DIR"' EXIT

HOST_RESTORE_DIR="$(docker_host_path "$RESTORE_DIR")"

echo "==> Downloading and decrypting backup ${SELECTED_TS}..."
if [[ "$HAS_DB" -eq 1 ]]; then
  docker run --rm \
    -v "${HOST_RCLONE_DIR}:/config/rclone" \
    -v "${HOST_RESTORE_DIR}:/restore" \
    "$RCLONE_IMAGE" \
    copyto "${RCLONE_REMOTE}:${DB_FILE}" "/restore/${DB_FILE}"
  chmod 600 "${RESTORE_DIR}/${DB_FILE}" 2>/dev/null || true
  echo "    Verifying gzip integrity of ${DB_FILE}..."
  docker run --rm -v "${HOST_RESTORE_DIR}:/restore:ro" alpine:3.20 gzip -t "/restore/${DB_FILE}"
fi

if [[ "$HAS_UPLOADS" -eq 1 ]]; then
  docker run --rm \
    -v "${HOST_RCLONE_DIR}:/config/rclone" \
    -v "${HOST_RESTORE_DIR}:/restore" \
    "$RCLONE_IMAGE" \
    copyto "${RCLONE_REMOTE}:${UPLOADS_FILE}" "/restore/${UPLOADS_FILE}"
  chmod 600 "${RESTORE_DIR}/${UPLOADS_FILE}" 2>/dev/null || true
  echo "    Verifying tar.gz integrity of ${UPLOADS_FILE}..."
  docker run --rm -v "${HOST_RESTORE_DIR}:/restore:ro" alpine:3.20 sh -c "tar -tzf '/restore/${UPLOADS_FILE}' >/dev/null"
fi

UPLOADS_VOLUME=""
if [[ "$HAS_UPLOADS" -eq 1 ]]; then
  UPLOADS_VOLUME="$(docker inspect -f '{{ range .Mounts }}{{ if eq .Destination "/app/uploads" }}{{ .Name }}{{ end }}{{ end }}' lms-backend)"
  if [[ -z "$UPLOADS_VOLUME" ]]; then
    echo "ERROR: Could not detect Docker volume mounted at /app/uploads on lms-backend." >&2
    exit 1
  fi
fi

echo ""
echo "================================================================="
echo "  WARNING: THIS WILL OVERWRITE LIVE DATA!"
echo "  Backup timestamp : ${SELECTED_TS}"
echo "  Compose file     : ${COMPOSE_FILE}"
if [[ "$HAS_DB" -eq 1 ]]; then
  echo "  Target Postgres  : database '${POSTGRES_DB}' (user '${POSTGRES_USER}')"
fi
if [[ "$HAS_UPLOADS" -eq 1 ]]; then
  echo "  Target Uploads   : Docker volume '${UPLOADS_VOLUME}'"
fi
echo "================================================================="
read -r -p "Type YES (all caps) to overwrite live data and restore: " CONFIRM
if [[ "$CONFIRM" != "YES" ]]; then
  echo "Restore aborted. No live data was modified."
  exit 1
fi

echo "==> Stopping backend container..."
docker compose -f "$COMPOSE_FILE" stop backend

RESTORE_STATUS=0
if [[ "$HAS_DB" -eq 1 ]]; then
  echo "==> Restoring PostgreSQL database (${POSTGRES_DB})..."
  if ! docker run --rm \
    -v "${HOST_RESTORE_DIR}:/restore:ro" \
    alpine:3.20 \
    gunzip -c "/restore/${DB_FILE}" \
    | docker compose -f "$COMPOSE_FILE" exec -T postgres \
      psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1; then
    RESTORE_STATUS=1
  fi
fi

if [[ "$RESTORE_STATUS" -eq 0 && "$HAS_UPLOADS" -eq 1 ]]; then
  echo "==> Restoring uploads volume (${UPLOADS_VOLUME})..."
  if ! docker run --rm \
    -v "${UPLOADS_VOLUME}:/uploads" \
    -v "${HOST_RESTORE_DIR}:/restore:ro" \
    alpine:3.20 \
    sh -c "rm -rf /uploads/* /uploads/.[!.]* /uploads/..?* 2>/dev/null || true; tar -xzf '/restore/${UPLOADS_FILE}' -C /uploads"; then
    RESTORE_STATUS=1
  fi
fi

echo "==> Starting backend container..."
docker compose -f "$COMPOSE_FILE" start backend

if [[ "$RESTORE_STATUS" -ne 0 ]]; then
  echo "ERROR: Restore encountered an error. Inspect logs above." >&2
  exit "$RESTORE_STATUS"
fi

echo "==> Restore of backup ${SELECTED_TS} completed successfully!"
echo "    Temporary decrypted files will now be removed."
echo "    Next: verify /health and sign in to confirm restored data."
