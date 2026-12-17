#!/usr/bin/env bash
set -Eeuo pipefail

# Periodic health, disk, and backup freshness monitor with Telegram alerts.
# Designed to run every 5 minutes via cron (Linux) or Task Scheduler (Windows + Git Bash).
#
# Checks:
#   1. GET /health/ready returns HTTP 200 (verifies DB + storage)
#   2. Free disk space on APP_DIR filesystem is >= 15%
#   3. Latest local DB backup (lms_db_*.sql.gz) is younger than 26 hours
#
# Alert throttling:
#   - Repeats the same active alert at most once per hour (state stored in backups/.healthcheck_alert.state).
#   - Sends a "RECOVERED" Telegram message when a failing check becomes healthy again.
#   - Skips Telegram silently if TELEGRAM_BOT_TOKEN or TELEGRAM_ALERT_CHAT_ID is empty.

export MSYS_NO_PATHCONV=1

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEFAULT_APP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_DIR="${APP_DIR:-$DEFAULT_APP_DIR}"
BACKUP_DIR="${BACKUP_DIR:-${APP_DIR}/backups}"
STATE_FILE="${STATE_FILE:-${BACKUP_DIR}/.healthcheck_alert.state}"

MIN_FREE_DISK_PCT=15
MAX_BACKUP_AGE_HOURS=26
ALERT_COOLDOWN_SECONDS=3600

read_env_var() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" "${APP_DIR}/.env" 2>/dev/null | tail -n 1 || true)"
  if [[ -z "$line" ]]; then
    return 0
  fi
  line="${line#*=}"
  line="${line%$'\r'}"
  printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"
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
      --output /dev/null 2>/dev/null || echo "WARNING: Telegram send failed." >&2
  else
    printf '%s\n' "$curl_cfg" | docker run --rm -i curlimages/curl:8.11.1 \
      --silent --max-time 15 --config - \
      --data-urlencode "chat_id=${TELEGRAM_ALERT_CHAT_ID}" \
      --data-urlencode "text=${message}" \
      --output /dev/null 2>/dev/null || echo "WARNING: Telegram send failed." >&2
  fi
}

get_file_mtime() {
  local filepath="$1"
  if stat -c %Y "$filepath" >/dev/null 2>&1; then
    stat -c %Y "$filepath"
  else
    stat -f %m "$filepath"
  fi
}

get_state_status() {
  local key="$1"
  if [[ ! -f "$STATE_FILE" ]]; then
    echo "ok"
    return 0
  fi
  awk -F'|' -v k="$key" '$1 == k { print $2; found=1; exit } END { if (!found) print "ok" }' "$STATE_FILE"
}

get_state_last_sent() {
  local key="$1"
  if [[ ! -f "$STATE_FILE" ]]; then
    echo "0"
    return 0
  fi
  awk -F'|' -v k="$key" '$1 == k { print $3; found=1; exit } END { if (!found) print "0" }' "$STATE_FILE"
}

save_state_entry() {
  local key="$1"
  local status="$2"
  local sent_ts="$3"
  mkdir -p "$(dirname "$STATE_FILE")"
  local tmp_file="${STATE_FILE}.tmp.$$"
  if [[ -f "$STATE_FILE" ]]; then
    awk -F'|' -v k="$key" '$1 != k' "$STATE_FILE" > "$tmp_file"
  else
    : > "$tmp_file"
  fi
  printf '%s|%s|%s\n' "$key" "$status" "$sent_ts" >> "$tmp_file"
  mv "$tmp_file" "$STATE_FILE"
  chmod 600 "$STATE_FILE" 2>/dev/null || true
}

handle_check_result() {
  local key="$1"
  local is_ok="$2"       # "1" if healthy, "0" if failing
  local detail="$3"
  local prev_status prev_sent elapsed

  prev_status="$(get_state_status "$key")"
  prev_sent="$(get_state_last_sent "$key")"
  [[ "$prev_sent" =~ ^[0-9]+$ ]] || prev_sent=0

  if [[ "$is_ok" == "1" ]]; then
    if [[ "$prev_status" == "alert" ]]; then
      echo "[${NOW_ISO}] RECOVERED [${key}]: ${detail}"
      send_telegram "✅ LMS RECOVERED [${key}] on ${HOST_NAME}
${detail}"
    fi
    save_state_entry "$key" "ok" "0"
  else
    elapsed=$(( NOW_EPOCH - prev_sent ))
    if [[ "$prev_status" != "alert" || "$elapsed" -ge "$ALERT_COOLDOWN_SECONDS" ]]; then
      echo "[${NOW_ISO}] ALERT [${key}]: ${detail}"
      send_telegram "🚨 LMS ALERT [${key}] on ${HOST_NAME}
${detail}"
      save_state_entry "$key" "alert" "$NOW_EPOCH"
    else
      echo "[${NOW_ISO}] SUPPRESSED [${key}] (sent ${elapsed}s ago): ${detail}"
    fi
  fi
}

mkdir -p "$BACKUP_DIR"

DOMAIN="$(read_env_var DOMAIN)"
ENV_HEALTH_URL="$(read_env_var HEALTHCHECK_URL)"
TELEGRAM_BOT_TOKEN="$(read_env_var TELEGRAM_BOT_TOKEN)"
TELEGRAM_ALERT_CHAT_ID="$(read_env_var TELEGRAM_ALERT_CHAT_ID)"

if [[ -n "${HEALTHCHECK_URL:-}" ]]; then
  TARGET_URL="$HEALTHCHECK_URL"
elif [[ -n "$ENV_HEALTH_URL" ]]; then
  TARGET_URL="$ENV_HEALTH_URL"
elif [[ -n "$DOMAIN" && "$DOMAIN" != "lms.example.com" ]]; then
  TARGET_URL="https://${DOMAIN}/health/ready"
else
  TARGET_URL="http://127.0.0.1:8080/health/ready"
fi

NOW_EPOCH="$(date -u +%s)"
NOW_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
HOST_NAME="$(hostname 2>/dev/null || echo 'lms-server')"

# ---------------- Check 1: /health/ready ----------------
HTTP_BODY=""
HTTP_CODE="000"
if command -v curl >/dev/null 2>&1; then
  RAW_RESP="$(curl --silent --max-time 10 -w $'\n%{http_code}' "$TARGET_URL" 2>/dev/null || printf '\n000')"
else
  RAW_RESP="$(docker run --rm curlimages/curl:8.11.1 --silent --max-time 10 -w $'\n%{http_code}' "$TARGET_URL" 2>/dev/null || printf '\n000')"
fi
HTTP_CODE="$(printf '%s' "$RAW_RESP" | tail -n 1 | tr -d '\r')"
HTTP_BODY="$(printf '%s' "$RAW_RESP" | sed '$d' | tr -d '\r\n' | cut -c 1-200)"

if [[ "$HTTP_CODE" == "200" ]]; then
  handle_check_result "health_ready" "1" "${TARGET_URL} returned HTTP 200 OK"
else
  handle_check_result "health_ready" "0" "${TARGET_URL} returned HTTP ${HTTP_CODE} (${HTTP_BODY:-unreachable})"
fi

# ---------------- Check 2: Free disk space (< 15% = alert) ----------------
USED_PCT="$(df -P "$APP_DIR" | awk 'NR==2 { gsub(/%/, "", $5); print $5 }')"
if [[ "$USED_PCT" =~ ^[0-9]+$ ]]; then
  FREE_PCT=$(( 100 - USED_PCT ))
  if (( FREE_PCT >= MIN_FREE_DISK_PCT )); then
    handle_check_result "disk_space" "1" "Free disk space is ${FREE_PCT}% (>= ${MIN_FREE_DISK_PCT}%)"
  else
    handle_check_result "disk_space" "0" "Low disk space: only ${FREE_PCT}% free (< ${MIN_FREE_DISK_PCT}% threshold) on ${APP_DIR}"
  fi
else
  handle_check_result "disk_space" "0" "Could not determine free disk space for ${APP_DIR}"
fi

# ---------------- Check 3: Latest DB backup age (< 26 hours) ----------------
LATEST_BACKUP=""
LATEST_MTIME=0
for f in "${BACKUP_DIR}"/lms_db_*.sql.gz; do
  [[ -f "$f" ]] || continue
  mt="$(get_file_mtime "$f")"
  if [[ "$mt" =~ ^[0-9]+$ ]] && (( mt > LATEST_MTIME )); then
    LATEST_MTIME="$mt"
    LATEST_BACKUP="$f"
  fi
done

if [[ -z "$LATEST_BACKUP" ]]; then
  handle_check_result "backup_age" "0" "No DB backup files (lms_db_*.sql.gz) found in ${BACKUP_DIR}"
else
  AGE_SECONDS=$(( NOW_EPOCH - LATEST_MTIME ))
  AGE_HOURS=$(( AGE_SECONDS / 3600 ))
  MAX_AGE_SECONDS=$(( MAX_BACKUP_AGE_HOURS * 3600 ))
  if (( AGE_SECONDS <= MAX_AGE_SECONDS )); then
    handle_check_result "backup_age" "1" "Latest backup $(basename "$LATEST_BACKUP") is ${AGE_HOURS}h old (<= ${MAX_BACKUP_AGE_HOURS}h)"
  else
    handle_check_result "backup_age" "0" "Latest backup $(basename "$LATEST_BACKUP") is ${AGE_HOURS}h old (> ${MAX_BACKUP_AGE_HOURS}h limit)"
  fi
fi
