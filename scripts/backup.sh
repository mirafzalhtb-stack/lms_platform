#!/usr/bin/env bash
set -Eeuo pipefail

# Prevent Git Bash on Windows from rewriting Linux container paths (e.g. /backups, /config/rclone).
export MSYS_NO_PATHCONV=1

# Daily PostgreSQL + uploads volume backup with encrypted Google Drive upload.
# Works on Linux servers and Windows laptops (Docker Desktop + Git Bash / WSL)
# without requiring rclone to be installed on the host.
#
# Retention:
#   - Local backups:        14 days
#   - Google Drive backups: 30 days (encrypted via rclone crypt remote `gdrive-crypt`)
#
# See DEPLOY.md for one-time Google Drive OAuth + crypt setup, cron / Windows Task
# Scheduler examples, Telegram alert configuration, and restore instructions.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_DIR="${APP_DIR:-$DEFAULT_APP_DIR}"
BACKUP_DIR="${BACKUP_DIR:-${APP_DIR}/backups}"
RCLONE_DIR="${RCLONE_DIR:-${APP_DIR}/rclone}"
RCLONE_CONF="${RCLONE_DIR}/rclone.conf"
RCLONE_IMAGE="${RCLONE_IMAGE:-rclone/rclone:latest}"
LOCAL_RETENTION_DAYS=14
DRIVE_RETENTION_DAYS=30
TIMESTAMP="$(date -u +%Y-%m-%d_%H%M%S)"

CURRENT_STEP="initialization"
TELEGRAM_BOT_TOKEN=""
TELEGRAM_ALERT_CHAT_ID=""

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

human_size() {
  local bytes="$1"
  awk -v b="$bytes" 'BEGIN {
    if (b >= 1073741824) printf "%.2f GB", b / 1073741824;
    else if (b >= 1048576) printf "%.2f MB", b / 1048576;
    else if (b >= 1024) printf "%.1f KB", b / 1024;
    else printf "%d B", b;
  }'
}

send_telegram() {
  local message="$1"
  if [[ -z "${TELEGRAM_BOT_TOKEN}" || -z "${TELEGRAM_ALERT_CHAT_ID}" ]]; then
    return 0
  fi

  local curl_cfg
  curl_cfg="$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN")"

  if command -v curl >/dev/null 2>&1; then
    printf '%s\n' "$curl_cfg" | curl --silent --max-time 15 --config - \
      --data-urlencode "chat_id=${TELEGRAM_ALERT_CHAT_ID}" \
      --data-urlencode "text=${message}" \
      --output /dev/null 2>/dev/null || echo "WARNING: Failed to send Telegram notification." >&2
  else
    printf '%s\n' "$curl_cfg" | docker run --rm -i curlimages/curl:8.11.1 \
      --silent --max-time 15 --config - \
      --data-urlencode "chat_id=${TELEGRAM_ALERT_CHAT_ID}" \
      --data-urlencode "text=${message}" \
      --output /dev/null 2>/dev/null || echo "WARNING: Failed to send Telegram notification." >&2
  fi
}

on_error() {
  local exit_code="$?"
  local line_no="${1:-unknown}"
  local host_name
  host_name="$(hostname 2>/dev/null || echo 'lms-server')"
  echo "ERROR: Backup failed during '${CURRENT_STEP}' (line ${line_no}, exit ${exit_code})." >&2
  trap - ERR
  send_telegram "❌ LMS Backup FAILED on ${host_name} (${TIMESTAMP} UTC)
Step: ${CURRENT_STEP} (line ${line_no}, exit ${exit_code})"
  exit "$exit_code"
}
trap 'on_error "$LINENO"' ERR

run_rclone() {
  docker run --rm \
    -v "${HOST_RCLONE_DIR}:/config/rclone" \
    -v "${HOST_BACKUP_DIR}:/backups:ro" \
    "$RCLONE_IMAGE" \
    "$@"
}

ensure_crypt_remote_configured() {
  if [[ ! -f "$RCLONE_CONF" ]]; then
    echo "ERROR: rclone config not found at ${RCLONE_CONF}. See DEPLOY.md for Google Drive setup." >&2
    return 1
  fi
  chmod 600 "$RCLONE_CONF" 2>/dev/null || true

  local remote_type
  remote_type="$(awk -v target="[${RCLONE_REMOTE}]" '
    $0 == target { in_sec=1; next }
    /^\[/ { in_sec=0 }
    in_sec && /^[[:space:]]*type[[:space:]]*=/ {
      sub(/^[^=]*=[[:space:]]*/, "")
      sub(/[[:space:]\r]*$/, "")
      print
      exit
    }
  ' "$RCLONE_CONF")"

  if [[ "$remote_type" != "crypt" ]]; then
    echo "ERROR: Remote '${RCLONE_REMOTE}' in ${RCLONE_CONF} must exist and have 'type = crypt' so backups are encrypted before upload." >&2
    return 1
  fi
}

verify_drive_file() {
  local filename="$1"
  local local_file="${BACKUP_DIR}/${filename}"
  local local_size
  local_size="$(wc -c < "$local_file" | tr -d '[:space:]')"

  if [[ -z "$local_size" || "$local_size" -le 0 ]]; then
    echo "ERROR: Local backup file '${filename}' is empty." >&2
    return 1
  fi

  # Compare local and encrypted-remote plaintext size via rclone check --size-only
  run_rclone check --size-only --include "/${filename}" /backups "${RCLONE_REMOTE}:"

  # Cross-check remote size via lsjson
  local remote_size
  remote_size="$(run_rclone lsjson "${RCLONE_REMOTE}:${filename}" \
    | sed -n 's/.*"Size"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' | head -n 1)"

  if [[ -z "$remote_size" || "$remote_size" != "$local_size" ]]; then
    echo "ERROR: Size verification failed for ${filename} (local=${local_size}, drive=${remote_size:-missing})." >&2
    return 1
  fi
  echo "    Verified ${filename}: ${remote_size} bytes"
}

cd "$APP_DIR"
mkdir -p "$BACKUP_DIR"

CURRENT_STEP="load .env configuration"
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

TELEGRAM_BOT_TOKEN="$(read_env_var TELEGRAM_BOT_TOKEN)"
TELEGRAM_ALERT_CHAT_ID="$(read_env_var TELEGRAM_ALERT_CHAT_ID)"

HOST_BACKUP_DIR="$(docker_host_path "$BACKUP_DIR")"
HOST_RCLONE_DIR="$(docker_host_path "$RCLONE_DIR")"

DB_BACKUP_NAME="lms_db_${TIMESTAMP}.sql.gz"
UPLOADS_BACKUP_NAME="lms_uploads_${TIMESTAMP}.tar.gz"
DB_BACKUP_FILE="${BACKUP_DIR}/${DB_BACKUP_NAME}"
UPLOADS_BACKUP_FILE="${BACKUP_DIR}/${UPLOADS_BACKUP_NAME}"

CURRENT_STEP="validate rclone crypt configuration"
ensure_crypt_remote_configured

CURRENT_STEP="prune login_attempts older than 7 days"
echo "==> [${TIMESTAMP}] Pruning login_attempts older than 7 days..."
docker compose -f "$COMPOSE_FILE" exec -T postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
  -c "DELETE FROM login_attempts WHERE attempted_at < NOW() - INTERVAL '7 days';"

CURRENT_STEP="PostgreSQL pg_dump"
echo "==> [${TIMESTAMP}] Backing up PostgreSQL database (${POSTGRES_DB})..."
if command -v gzip >/dev/null 2>&1; then
  docker compose -f "$COMPOSE_FILE" exec -T postgres \
    pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists \
    | gzip -9 > "$DB_BACKUP_FILE"
else
  docker compose -f "$COMPOSE_FILE" exec -T postgres \
    pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists \
    | docker run --rm -i alpine:3.20 gzip -9 > "$DB_BACKUP_FILE"
fi
chmod 600 "$DB_BACKUP_FILE" 2>/dev/null || true

CURRENT_STEP="uploads volume archive"
echo "==> [${TIMESTAMP}] Backing up uploads volume..."
UPLOADS_VOLUME="$(docker inspect -f '{{ range .Mounts }}{{ if eq .Destination "/app/uploads" }}{{ .Name }}{{ end }}{{ end }}' lms-backend)"
if [[ -z "$UPLOADS_VOLUME" ]]; then
  echo "ERROR: Could not detect Docker volume mounted at /app/uploads on lms-backend." >&2
  exit 1
fi

docker run --rm \
  -v "${UPLOADS_VOLUME}:/uploads:ro" \
  -v "${HOST_BACKUP_DIR}:/backups" \
  alpine:3.20 \
  tar -czf "/backups/${UPLOADS_BACKUP_NAME}" -C /uploads .
chmod 600 "$UPLOADS_BACKUP_FILE" 2>/dev/null || true

CURRENT_STEP="upload encrypted backups to Google Drive"
echo "==> [${TIMESTAMP}] Uploading encrypted backups to ${RCLONE_REMOTE}: ..."
run_rclone copyto "/backups/${DB_BACKUP_NAME}" "${RCLONE_REMOTE}:${DB_BACKUP_NAME}"
run_rclone copyto "/backups/${UPLOADS_BACKUP_NAME}" "${RCLONE_REMOTE}:${UPLOADS_BACKUP_NAME}"

CURRENT_STEP="verify uploaded backup sizes on Google Drive"
echo "==> [${TIMESTAMP}] Verifying uploaded files on ${RCLONE_REMOTE}: ..."
verify_drive_file "$DB_BACKUP_NAME"
verify_drive_file "$UPLOADS_BACKUP_NAME"

CURRENT_STEP="apply 14-day local retention"
echo "==> Removing local backups older than ${LOCAL_RETENTION_DAYS} days..."
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'lms_db_*.sql.gz' -o -name 'lms_uploads_*.tar.gz' \) -mtime +"$LOCAL_RETENTION_DAYS" -delete

CURRENT_STEP="apply 30-day Google Drive retention"
echo "==> Removing Google Drive backups older than ${DRIVE_RETENTION_DAYS} days..."
run_rclone delete --min-age "${DRIVE_RETENTION_DAYS}d" \
  --include "lms_db_*.sql.gz" \
  --include "lms_uploads_*.tar.gz" \
  "${RCLONE_REMOTE}:"

DB_BYTES="$(wc -c < "$DB_BACKUP_FILE" | tr -d '[:space:]')"
UPLOADS_BYTES="$(wc -c < "$UPLOADS_BACKUP_FILE" | tr -d '[:space:]')"
DB_HUMAN="$(human_size "$DB_BYTES")"
UPLOADS_HUMAN="$(human_size "$UPLOADS_BYTES")"

echo "==> Backup completed and verified:"
echo "    DB:      ${DB_BACKUP_FILE} (${DB_HUMAN})"
echo "    Uploads: ${UPLOADS_BACKUP_FILE} (${UPLOADS_HUMAN})"

HOST_NAME="$(hostname 2>/dev/null || echo 'lms-server')"
send_telegram "✅ LMS Backup OK on ${HOST_NAME} (${TIMESTAMP} UTC)
• ${DB_BACKUP_NAME} (${DB_HUMAN})
• ${UPLOADS_BACKUP_NAME} (${UPLOADS_HUMAN})
☁️ Encrypted & verified on Google Drive (${RCLONE_REMOTE}:)"
