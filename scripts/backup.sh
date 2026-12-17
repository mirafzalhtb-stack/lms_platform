#!/usr/bin/env bash
set -euo pipefail

# Daily PostgreSQL + uploads volume backup for /opt/lms (14-day retention).
#
# Cron example (run daily at 03:30 UTC as the `deploy` user — `crontab -e`):
#   30 3 * * * /opt/lms/scripts/backup.sh >> /opt/lms/backups/backup.log 2>&1
#
# Restore PostgreSQL backup:
#   cd /opt/lms
#   gunzip -c /opt/lms/backups/lms_db_YYYY-MM-DD_HHMMSS.sql.gz \
#     | docker compose -f docker-compose.prod.yml exec -T postgres \
#       psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"
#
# Restore uploads volume backup:
#   cd /opt/lms
#   docker compose -f docker-compose.prod.yml stop backend
#   UPLOADS_VOL="$(docker inspect -f '{{ range .Mounts }}{{ if eq .Destination "/app/uploads" }}{{ .Name }}{{ end }}{{ end }}' lms-backend)"
#   docker run --rm -v "${UPLOADS_VOL}:/uploads" -v /opt/lms/backups:/backups:ro alpine:3.20 \
#     sh -c "rm -rf /uploads/* && tar -xzf /backups/lms_uploads_YYYY-MM-DD_HHMMSS.tar.gz -C /uploads"
#   docker compose -f docker-compose.prod.yml start backend

APP_DIR="/opt/lms"
COMPOSE_FILE="docker-compose.prod.yml"
BACKUP_DIR="${BACKUP_DIR:-/opt/lms/backups}"
RETENTION_DAYS=14
TIMESTAMP="$(date -u +%Y-%m-%d_%H%M%S)"

cd "$APP_DIR"
mkdir -p "$BACKUP_DIR"

if [[ ! -f .env ]]; then
  echo "ERROR: $APP_DIR/.env not found." >&2
  exit 1
fi

POSTGRES_USER="$(grep -E '^POSTGRES_USER=' .env | tail -n 1 | cut -d '=' -f 2- | tr -d '"' | tr -d "'" | tr -d '\r' | xargs)"
POSTGRES_DB="$(grep -E '^POSTGRES_DB=' .env | tail -n 1 | cut -d '=' -f 2- | tr -d '"' | tr -d "'" | tr -d '\r' | xargs)"
POSTGRES_USER="${POSTGRES_USER:-lms}"
POSTGRES_DB="${POSTGRES_DB:-lms_db}"

DB_BACKUP_FILE="${BACKUP_DIR}/lms_db_${TIMESTAMP}.sql.gz"
UPLOADS_BACKUP_FILE="${BACKUP_DIR}/lms_uploads_${TIMESTAMP}.tar.gz"

echo "==> [${TIMESTAMP}] Pruning login_attempts older than 7 days..."
docker compose -f "$COMPOSE_FILE" exec -T postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 \
  -c "DELETE FROM login_attempts WHERE attempted_at < NOW() - INTERVAL '7 days';"

echo "==> [${TIMESTAMP}] Backing up PostgreSQL database (${POSTGRES_DB})..."
docker compose -f "$COMPOSE_FILE" exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists \
  | gzip -9 > "$DB_BACKUP_FILE"
chmod 600 "$DB_BACKUP_FILE"

echo "==> [${TIMESTAMP}] Backing up uploads volume..."
UPLOADS_VOLUME="$(docker inspect -f '{{ range .Mounts }}{{ if eq .Destination "/app/uploads" }}{{ .Name }}{{ end }}{{ end }}' lms-backend)"
if [[ -z "$UPLOADS_VOLUME" ]]; then
  echo "ERROR: Could not detect Docker volume mounted at /app/uploads on lms-backend." >&2
  exit 1
fi

docker run --rm \
  -v "${UPLOADS_VOLUME}:/uploads:ro" \
  -v "${BACKUP_DIR}:/backups" \
  alpine:3.20 \
  tar -czf "/backups/lms_uploads_${TIMESTAMP}.tar.gz" -C /uploads .
chmod 600 "$UPLOADS_BACKUP_FILE"

echo "==> Removing backups older than ${RETENTION_DAYS} days..."
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'lms_db_*.sql.gz' -o -name 'lms_uploads_*.tar.gz' \) -mtime +"$RETENTION_DAYS" -delete

echo "==> Backup completed:"
echo "    DB:      $DB_BACKUP_FILE"
echo "    Uploads: $UPLOADS_BACKUP_FILE"
