#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/lms"
COMPOSE_FILE="docker-compose.prod.yml"
HEALTH_TIMEOUT_SECONDS=60
HEALTH_INTERVAL_SECONDS=3

cd "$APP_DIR"

if [[ ! -f .env ]]; then
  echo "ERROR: $APP_DIR/.env not found. Create it from .env.example before deploying." >&2
  exit 1
fi

# Read DOMAIN from .env without printing any secrets
DOMAIN="$(grep -E '^DOMAIN=' .env | tail -n 1 | cut -d '=' -f 2- | tr -d '"' | tr -d "'" | tr -d '\r' | xargs)"
if [[ -z "$DOMAIN" ]]; then
  echo "ERROR: DOMAIN is missing in $APP_DIR/.env" >&2
  exit 1
fi

PREV_COMMIT="$(git rev-parse HEAD)"
echo "==> Current commit: $PREV_COMMIT"

echo "==> Fetching latest origin/main..."
git fetch origin main
git reset --hard origin/main
NEW_COMMIT="$(git rev-parse HEAD)"
echo "==> Deploying commit: $NEW_COMMIT"

rollback() {
  echo "ERROR: Health check failed after ${HEALTH_TIMEOUT_SECONDS}s. Rolling back to $PREV_COMMIT..." >&2
  docker compose -f "$COMPOSE_FILE" logs --tail=40 backend caddy || true
  git reset --hard "$PREV_COMMIT"
  docker compose -f "$COMPOSE_FILE" up -d --build
  echo "==> Rollback to $PREV_COMMIT completed." >&2
  exit 1
}

echo "==> Building and starting containers natively on ARM64..."
if ! docker compose -f "$COMPOSE_FILE" up -d --build; then
  rollback
fi

HEALTH_URL="https://${DOMAIN}/health"
echo "==> Waiting for $HEALTH_URL (timeout ${HEALTH_TIMEOUT_SECONDS}s)..."

elapsed=0
healthy=0
while (( elapsed < HEALTH_TIMEOUT_SECONDS )); do
  if curl -fsS --max-time 5 "$HEALTH_URL" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep "$HEALTH_INTERVAL_SECONDS"
  elapsed=$((elapsed + HEALTH_INTERVAL_SECONDS))
done

if (( healthy != 1 )); then
  rollback
fi

echo "==> Health check passed ($HEALTH_URL)."
echo "==> Pruning dangling Docker images..."
docker image prune -f

echo "==> Deployment successful (commit $NEW_COMMIT)."
