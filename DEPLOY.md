# Production Deployment Guide (Oracle Cloud Always Free ARM64 VM)

This guide deploys the LMS Platform on a single **Oracle Cloud Always Free** VM (**Ubuntu 24.04**, **ARM64 Ampere A1**, **2 OCPU**, **12 GB RAM**) with automatic HTTPS via **Caddy** and automatic deployments from **GitHub Actions** on every push to `main`.

Architecture on the VM:
```
Internet (TCP 80 / 443)
   └── Caddy (automatic Let's Encrypt HTTPS + HSTS)
         └── Frontend (nginx-unprivileged:8080, rate limiting, SPA + /api proxy)
               └── Backend (FastAPI non-root uid 10001, Alembic migrations on startup)
                     └── PostgreSQL 16 (internal Docker network only)
```

---

## Step 1: Create the Oracle Cloud Always Free VM

1. Log in to [Oracle Cloud Console](https://cloud.oracle.com) → **Compute** → **Instances** → **Create instance**.
2. **Name:** `lms-prod`
3. **Image and shape:**
   - **Image:** Canonical Ubuntu **24.04** (Minimal or Standard, `aarch64` / ARM64)
   - **Shape:** **Ampere** → `VM.Standard.A1.Flex`
   - **OCPUs:** `2`
   - **Memory (GB):** `12`
   > Staying at or under 4 OCPU / 24 GB total across your tenancy keeps it Always Free (`2 OCPU / 12 GB` is well inside the limit).
4. **Networking:** Assign a **public IPv4 address**.
5. **Add SSH keys:** Upload your personal public key (`~/.ssh/id_ed25519.pub`) or generate a key pair and download the private key.
6. **Boot volume:** 50–100 GB (Always Free includes up to 200 GB total block storage).
7. Click **Create** and note the VM's **Public IP address**.

Connect from your computer as `ubuntu`:
```bash
ssh ubuntu@<VM_PUBLIC_IP>
```

---

## Step 2: Open TCP 80 and 443 in the VCN Security List

1. In Oracle Cloud Console, open your instance → click its **Subnet** → click the attached **Security List** (usually `Default Security List`).
2. Click **Add Ingress Rules** and add **two** rules:
   - **HTTP (for Let's Encrypt ACME & HTTPS redirect):**
     - Source CIDR: `0.0.0.0/0`
     - IP Protocol: `TCP`
     - Destination Port Range: `80`
   - **HTTPS:**
     - Source CIDR: `0.0.0.0/0`
     - IP Protocol: `TCP`
     - Destination Port Range: `443`
3. Verify that TCP `22` (SSH) is allowed. **Do NOT open ports `5432` (PostgreSQL) or `8000` (FastAPI backend).**

---

## Step 3: Open Ports 80 and 443 in Ubuntu `iptables`

Oracle's Ubuntu images ship with strict `iptables` rules that block HTTP/HTTPS even after you update the VCN Security List. Open **only** 80 and 443 (never 5432 or 8000) and persist the rules across reboots:

```bash
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent netfilter-persistent

# Insert ACCEPT rules before the REJECT rule in INPUT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT

# Save persistently
sudo netfilter-persistent save
sudo iptables -L INPUT --line-numbers -n
```

---

## Step 4: Install Docker, Create the `deploy` User, and Harden SSH

Run these commands as `ubuntu` on the VM:

### 4.1 Install Docker Engine + Docker Compose plugin
```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl gnupg git fail2ban unattended-upgrades

sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg
sudo chmod a+r /etc/apt/keyrings/docker.gpg

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
```

### 4.2 Enable `fail2ban` and automatic security updates
```bash
sudo systemctl enable --now fail2ban
sudo dpkg-reconfigure -f noninteractive unattended-upgrades
```

### 4.3 Create the `deploy` user and add it to the `docker` group
```bash
sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG docker deploy

# Copy your personal SSH key so you can log in as deploy
sudo mkdir -p /home/deploy/.ssh
sudo cp /home/ubuntu/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
sudo chown -R deploy:deploy /home/deploy/.ssh
sudo chmod 700 /home/deploy/.ssh
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

### 4.4 Disable SSH password login (`PasswordAuthentication no`)
```bash
sudo tee /etc/ssh/sshd_config.d/99-hardening.conf > /dev/null << 'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
EOF

sudo sshd -t
sudo systemctl reload ssh
```

Test logging in as `deploy` in a **new terminal** before closing your current session:
```bash
ssh deploy@<VM_PUBLIC_IP>
docker compose version
```

---

## Step 5: Clone the Repo to `/opt/lms` and Create `.env`

First create `/opt/lms` owned by `deploy` (as `ubuntu`):
```bash
sudo mkdir -p /opt/lms
sudo chown deploy:deploy /opt/lms
```

Now switch to `deploy` (`ssh deploy@<VM_PUBLIC_IP>`):
```bash
cd /opt/lms
git clone https://github.com/mirafzalhtb-stack/lms_platform.git .
cp .env.example .env
chmod 600 .env
```

Generate strong random secrets:
```bash
python3 -c "import secrets; print('JWT_SECRET_KEY=' + secrets.token_urlsafe(64))"
python3 -c "from cryptography.fernet import Fernet; print('MFA_ENCRYPTION_KEY=' + Fernet.generate_key().decode())"
python3 -c "import secrets; print('POSTGRES_PASSWORD=' + secrets.token_urlsafe(32))"
python3 -c "import secrets; print('SEED_ADMIN_PASSWORD=' + secrets.token_urlsafe(20))"
```

Edit `/opt/lms/.env` (`nano /opt/lms/.env`) and set **all** required production values:
- `ENVIRONMENT=production`
- `DOMAIN=lms.yourdomain.com` (no `https://`, no trailing slash)
- `ACME_EMAIL=admin@yourdomain.com` (for Let's Encrypt certificate expiry warnings)
- `POSTGRES_USER=lms`
- `POSTGRES_PASSWORD=<generated strong password>`
- `POSTGRES_DB=lms_db`
- `JWT_SECRET_KEY=<generated 64+ char secret>`
- `MFA_ENCRYPTION_KEY=<generated Fernet key — required in production for encrypting TOTP secrets>`
- `SEED_ADMIN_EMAIL=admin@yourdomain.com`
- `SEED_ADMIN_PASSWORD=<generated strong password>`

> **Important:** `.env` stays **only** on the server (`/opt/lms/.env`, `chmod 600`) and is ignored by Git. Never commit `.env`.

---

## Step 6: Point Your Domain DNS to the VM

At your domain registrar / DNS provider (Cloudflare, Namecheap, etc.), create an **A record**:
- **Type:** `A`
- **Name:** `lms` (for `lms.yourdomain.com`) or `@` (for root domain)
- **Value:** `<VM_PUBLIC_IP>`
- **TTL:** Auto / 300s
- *(If using Cloudflare, start with DNS-only / grey cloud so Caddy can issue the Let's Encrypt certificate directly.)*

Verify DNS propagation before the first deploy:
```bash
dig +short lms.yourdomain.com
```
It should return `<VM_PUBLIC_IP>`.

---

## Step 7: Run the First Deploy Manually

On the server as `deploy`:
```bash
cd /opt/lms
chmod +x scripts/deploy.sh scripts/backup.sh scripts/restore_from_drive.sh scripts/healthcheck_alert.sh
./scripts/deploy.sh
```

What this does automatically:
1. Pulls the latest `origin/main` commit.
2. Builds the backend and frontend Docker images natively on ARM64.
3. Starts `postgres`, `backend` (which runs `alembic upgrade head` and seeds the initial Super Admin), `frontend`, and `caddy` (which obtains the Let's Encrypt TLS certificate for `${DOMAIN}`).
4. Polls `https://${DOMAIN}/health` for up to 60 seconds and automatically rolls back if the check fails.
5. Prunes dangling Docker images.

Open `https://lms.yourdomain.com` in your browser and sign in with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`.

---

## Step 8: Set Up Automatic Deploys from GitHub Actions

Create a **dedicated SSH key pair** just for GitHub Actions (on your local computer):
```bash
ssh-keygen -t ed25519 -C "github-actions-lms-deploy" -f ~/.ssh/lms_github_deploy -N ""
```

1. **Add the public key** (`~/.ssh/lms_github_deploy.pub`) to `/home/deploy/.ssh/authorized_keys` on the VM:
   ```bash
   # On the VM as deploy:
   echo "<paste contents of lms_github_deploy.pub>" >> ~/.ssh/authorized_keys
   chmod 600 ~/.ssh/authorized_keys
   ```
2. **Add 4 secrets in GitHub:**
   Go to your GitHub repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**:

   | Secret name | Value |
   | --- | --- |
   | `ORACLE_HOST` | Your VM public IP (or domain) |
   | `ORACLE_USER` | `deploy` |
   | `ORACLE_SSH_KEY` | Full contents of the **private** key (`~/.ssh/lms_github_deploy`) |
   | `ORACLE_SSH_PORT` | `22` |

---

## Step 9: Automatic Deploys on Push to `main`

From now on, every push to `main` (or manual click on **Actions → Test and Deploy to Oracle Cloud → Run workflow**):
1. Runs backend `alembic upgrade head` + `pytest` against a PostgreSQL 16 service container.
2. Runs frontend `npm ci && npm run build`.
3. Only if all tests and builds pass, connects via SSH to the VM and runs `/opt/lms/scripts/deploy.sh`.
4. Uses `concurrency: production` so two deployments never run at the same time.

---

## Daily Encrypted Backups to Google Drive (`scripts/backup.sh`)

`scripts/backup.sh` creates a daily PostgreSQL dump (`.sql.gz`) and uploads archive (`.tar.gz`), **encrypts both with `rclone` crypt**, uploads them to Google Drive via the official `rclone/rclone` Docker image (no host `rclone` installation needed), verifies uploaded sizes, keeps **14 days locally** and **30 days on Google Drive**, and sends optional Telegram alerts.

> **Important (Personal Google Accounts):** Google **service accounts cannot store files in a personal "My Drive"** (they have zero personal Drive storage quota and require a paid Google Workspace Shared Drive). For a personal Google account, always use **OAuth**.

### 1. One-time Google Drive + Encryption Setup (Docker only)

All rclone config lives in `./rclone/rclone.conf` (ignored by Git, `chmod 600`).

#### A) Create the `rclone` folder and start interactive config
On **Linux / macOS / Git Bash** (from the repo root, e.g. `/opt/lms`):
```bash
mkdir -p ./rclone
docker run --rm -it -v ./rclone:/config/rclone rclone/rclone config
```
*(In **Windows PowerShell**, use `-v "${PWD}/rclone:/config/rclone"` instead of `./rclone`.)*

If your server has **no web browser** (headless Oracle Cloud VM), run the wizard on your **laptop** (which has a browser) — or run `rclone authorize "drive"` on your laptop via Docker:
```bash
# On a laptop with a browser (exposes rclone's temporary OAuth callback port 53682):
docker run --rm -it -p 53682:53682 -v ./rclone:/config/rclone rclone/rclone config
```
If you configured `rclone.conf` on your laptop, copy it securely to the Linux server:
```bash
scp ./rclone/rclone.conf deploy@<VM_PUBLIC_IP>:/opt/lms/rclone/rclone.conf
ssh deploy@<VM_PUBLIC_IP> "chmod 700 /opt/lms/rclone && chmod 600 /opt/lms/rclone/rclone.conf"
```

#### B) Step 1 inside `rclone config`: Create the `gdrive` remote (OAuth)
1. Press `n` (New remote) → Name: `gdrive`
2. Storage type: `drive` (Google Drive)
3. `client_id` / `client_secret`: press Enter to leave blank (or enter your own Google Cloud OAuth desktop credentials)
4. `scope`: choose `1` (`Full access all files`, or `drive.file` if restricted to rclone-created files)
5. `service_account_file`: **leave blank** (press Enter — do NOT use a service account on personal Drive)
6. `Edit advanced config?`: `n`
7. `Use web browser to automatically authenticate rclone with remote?`:
   - On a machine **with a browser** (and `-p 53682:53682`): choose `y`, complete Google OAuth sign-in in the browser.
   - On a **headless server**: choose `n`, run `docker run --rm -it -p 53682:53682 rclone/rclone authorize "drive"` on your laptop, and paste the resulting JSON token back into the server terminal.
8. `Configure this as a Shared Drive (Team Drive)?`: `n`
9. Confirm with `y`.

#### C) Step 2 inside `rclone config`: Create the encrypted `gdrive-crypt` remote
The database dump contains personal student/teacher data and password hashes, so it **must** be encrypted before leaving the server:
1. Press `n` (New remote) → Name: `gdrive-crypt`
2. Storage type: `crypt` (Encrypt/Decrypt a remote)
3. `remote`: `gdrive:lms-backups`
4. `filename_encryption`: `standard` (encrypts filenames on Drive)
5. `directory_name_encryption`: `true`
6. `Password`: choose `g` (generate a strong random password, e.g. 128-bit or 256-bit) — **COPY THIS PASSWORD NOW**
7. `Password2 (salt)`: choose `g` (generate a strong random salt password) — **COPY THIS PASSWORD NOW**
8. Confirm with `y`, then `q` to quit.

Lock down permissions on Linux:
```bash
chmod 700 ./rclone
chmod 600 ./rclone/rclone.conf
```

> **CRITICAL WARNING — Save Your Crypt Passwords Outside Git!**
> Store both the `gdrive-crypt` password and salt password (and a secure offline copy of `rclone.conf`) in a **password manager** or encrypted offline vault — **never commit them to Git**.
> **If you lose these crypt passwords, every encrypted backup on Google Drive is permanently unrecoverable.**

### 2. Optional Telegram Backup Notifications

To receive a Telegram alert on failure and a short daily confirmation (file names + sizes) on success:
1. Create a bot via `@BotFather` and copy the bot token.
2. Send a message to your bot (or add it to your private ops group) and get the chat ID (e.g. via `@userinfobot` or `getUpdates`).
3. Add both to `.env` (leave them blank to skip notifications; tokens are never printed in logs):
   ```env
   TELEGRAM_BOT_TOKEN=123456789:ABCDEF...
   TELEGRAM_ALERT_CHAT_ID=-1001234567890
   ```
   *(If running on a laptop with `docker-compose.yml` instead of `docker-compose.prod.yml`, also set `BACKUP_COMPOSE_FILE=docker-compose.yml` in `.env`.)*

Test one backup manually right now:
```bash
./scripts/backup.sh
ls -lh ./backups
```

---

### 3. Schedule Automatic Daily Backups

#### Option A: Linux `cron` Example (Ubuntu / Oracle Cloud VM)
On the server as `deploy`:
```bash
mkdir -p /opt/lms/backups
crontab -e
```
Add this line to run daily at **03:30 UTC**:
```cron
30 3 * * * /opt/lms/scripts/backup.sh >> /opt/lms/backups/backup.log 2>&1
```

#### Option B: Windows Task Scheduler Example (Windows Laptop + Docker Desktop)
Requires **Docker Desktop** running and **Git for Windows** (`C:\Program Files\Git\bin\bash.exe`).

**Quick PowerShell setup (run once in PowerShell as Administrator):**
```powershell
$RepoDir = "C:\lms-platform"   # Change to your actual repo path
$BashExe = "C:\Program Files\Git\bin\bash.exe"
$Action = New-ScheduledTaskAction `
  -Execute $BashExe `
  -Argument "-lc 'cd ""$RepoDir"" && ./scripts/backup.sh >> ./backups/backup.log 2>&1'"
$Trigger = New-ScheduledTaskTrigger -Daily -At 3:30AM
$Settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -WakeToRun `
  -ExecutionTimeLimit (New-TimeSpan -Hours 1)
Register-ScheduledTask `
  -TaskName "LMS Daily Encrypted Backup" `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "Daily PostgreSQL + uploads encrypted backup to Google Drive"
```

**Or via Task Scheduler GUI (`taskschd.msc`):**
1. Click **Create Task...** → Name: `LMS Daily Encrypted Backup`.
2. **Triggers** → New → Daily at `03:30`.
3. **Actions** → New → Start a program:
   - **Program/script:** `C:\Program Files\Git\bin\bash.exe`
   - **Add arguments:** `-lc "./scripts/backup.sh >> ./backups/backup.log 2>&1"`
   - **Start in:** `C:\lms-platform` *(your repo folder)*
4. **Settings** → check **"Run task as soon as possible after a scheduled start is missed"** (helpful if the laptop was asleep at 03:30).

---

### 4. Restore from Google Drive (`scripts/restore_from_drive.sh`)

To list available encrypted backups on Google Drive, download & decrypt one, verify integrity, and restore both PostgreSQL and the uploads volume (with an explicit `YES` confirmation prompt before overwriting live data):

```bash
cd /opt/lms
./scripts/restore_from_drive.sh
```
Or pass a specific timestamp directly:
```bash
./scripts/restore_from_drive.sh 2026-12-17_033000
```

#### Restore from a local backup file (without Drive)
1. **Restore PostgreSQL database:**
   ```bash
   cd /opt/lms
   source <(grep -E '^(POSTGRES_USER|POSTGRES_DB)=' .env)
   docker compose -f docker-compose.prod.yml stop backend
   gunzip -c /opt/lms/backups/lms_db_YYYY-MM-DD_HHMMSS.sql.gz \
     | docker compose -f docker-compose.prod.yml exec -T postgres \
       psql -U "${POSTGRES_USER:-lms}" -d "${POSTGRES_DB:-lms_db}"
   docker compose -f docker-compose.prod.yml start backend
   ```
2. **Restore uploaded files (`uploaded_files` volume):**
   ```bash
   cd /opt/lms
   docker compose -f docker-compose.prod.yml stop backend
   UPLOADS_VOL="$(docker inspect -f '{{ range .Mounts }}{{ if eq .Destination "/app/uploads" }}{{ .Name }}{{ end }}{{ end }}' lms-backend)"
   docker run --rm \
     -v "${UPLOADS_VOL}:/uploads" \
     -v /opt/lms/backups:/backups:ro \
     alpine:3.20 \
     sh -c "rm -rf /uploads/* && tar -xzf /backups/lms_uploads_YYYY-MM-DD_HHMMSS.tar.gz -C /uploads"
   docker compose -f docker-compose.prod.yml start backend
   ```

---

### 5. Monthly "Test Restore" Checklist

A backup is only real if you have tested restoring it. Once a month (takes ~5 minutes, **does not touch production data**):

- [ ] **1. Check Drive & encryption:** Open Google Drive → `lms-backups` folder in a browser and confirm filenames are encrypted gibberish (not readable `lms_db_*.sql.gz`) and recent files exist within the last 24 hours.
- [ ] **2. Verify crypt password backup:** Confirm you can still access your saved `gdrive-crypt` password + salt in your password manager (outside Git).
- [ ] **3. Download & decrypt the latest backup into a temp folder:**
  ```bash
  mkdir -p /tmp/lms-restore-test
  LATEST_DB=$(docker run --rm -v ./rclone:/config/rclone rclone/rclone lsf --files-only gdrive-crypt: | grep '^lms_db_' | sort -r | head -n 1)
  LATEST_UP=$(docker run --rm -v ./rclone:/config/rclone rclone/rclone lsf --files-only gdrive-crypt: | grep '^lms_uploads_' | sort -r | head -n 1)
  docker run --rm -v ./rclone:/config/rclone -v /tmp/lms-restore-test:/out rclone/rclone copyto "gdrive-crypt:${LATEST_DB}" "/out/${LATEST_DB}"
  docker run --rm -v ./rclone:/config/rclone -v /tmp/lms-restore-test:/out rclone/rclone copyto "gdrive-crypt:${LATEST_UP}" "/out/${LATEST_UP}"
  ```
- [ ] **4. Test-restore the SQL dump into a disposable PostgreSQL 16 container:**
  ```bash
  docker run -d --name lms-restore-verify -e POSTGRES_USER=lms -e POSTGRES_PASSWORD=verifypass -e POSTGRES_DB=lms_db postgres:16-alpine
  sleep 5
  gunzip -c "/tmp/lms-restore-test/${LATEST_DB}" | docker exec -i lms-restore-verify psql -U lms -d lms_db -v ON_ERROR_STOP=1 >/dev/null
  docker exec lms-restore-verify psql -U lms -d lms_db -c "SELECT count(*) AS users FROM users; SELECT count(*) AS groups FROM study_groups; SELECT count(*) AS submissions FROM submissions;"
  ```
- [ ] **5. Verify uploads archive integrity:**
  ```bash
  tar -tzf "/tmp/lms-restore-test/${LATEST_UP}" | head -n 20
  ```
- [ ] **6. Clean up disposable container and decrypted temp files:**
  ```bash
  docker rm -f lms-restore-verify
  rm -rf /tmp/lms-restore-test
  ```
- [ ] **7. Verify alerts & logs:** Confirm Telegram daily success notifications are arriving and `./backups/backup.log` shows no errors. Record the test date in your ops log.

---

## Monitoring & Alerting (Free & Simple)

### 1. Health Endpoints
- **`GET /health`** — lightweight liveness check (no DB or disk I/O), used by load balancers, tunnels, and external uptime monitors.
- **`GET /health/ready`** — readiness check that tests PostgreSQL (`SELECT 1`, 2s timeout) and writes/reads/deletes a tiny temp file in storage. Returns `200` when healthy or `503` listing which check failed (without leaking secrets).

### 2. Local Health, Disk & Backup Alerts (`scripts/healthcheck_alert.sh`)
`scripts/healthcheck_alert.sh` runs every **5 minutes** and checks:
1. `GET /health/ready` returns HTTP `200`.
2. Free disk space on the app filesystem is at least **15%**.
3. Latest local DB backup (`backups/lms_db_*.sql.gz`) is younger than **26 hours**.

Alerts are sent via Telegram (`TELEGRAM_BOT_TOKEN` and `TELEGRAM_ALERT_CHAT_ID` in `.env`), throttled to **at most once per hour** per check (state stored in `backups/.healthcheck_alert.state`), with an automatic **`RECOVERED`** message when the check passes again.

**Linux `cron` (every 5 minutes):**
```cron
*/5 * * * * /opt/lms/scripts/healthcheck_alert.sh >> /opt/lms/backups/healthcheck.log 2>&1
```

**Windows Task Scheduler (every 5 minutes via PowerShell as Administrator):**
```powershell
$RepoDir = "C:\lms-platform"   # Change to your actual repo path
$BashExe = "C:\Program Files\Git\bin\bash.exe"
$Action = New-ScheduledTaskAction `
  -Execute $BashExe `
  -Argument "-lc 'cd ""$RepoDir"" && ./scripts/healthcheck_alert.sh >> ./backups/healthcheck.log 2>&1'"
$Trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
  -RepetitionInterval (New-TimeSpan -Minutes 5) `
  -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask `
  -TaskName "LMS Healthcheck Alert" `
  -Action $Action `
  -Trigger $Trigger `
  -Description "Checks /health/ready, disk space, and backup freshness every 5 minutes"
```

### 3. Free External Uptime Monitor (UptimeRobot → Telegram)

> **Why an external monitor is required:** `scripts/healthcheck_alert.sh` runs on the same laptop or VM as the LMS. If that laptop loses power, goes to sleep, loses internet, or freezes, the local script cannot run to tell you it is down. An external monitor pings your public URL from outside and alerts you immediately.

Set up **UptimeRobot** (free tier: 50 monitors, 5-minute interval):
1. Sign up at [uptimerobot.com](https://uptimerobot.com) (Free plan).
2. Add a Telegram notification channel:
   - Go to **Integrations & API** (or **My Settings → Alert Contacts**) → **Add Alert Contact**.
   - Choose **Telegram** (or use UptimeRobot's official Telegram bot / Webhook to your Telegram bot) and follow the one-click link to bind your Telegram account or ops group.
3. Click **+ New Monitor**:
   - **Monitor Type:** `HTTP(s)`
   - **Friendly Name:** `LMS Platform`
   - **URL:** `https://<YOUR_DOMAIN>/health` *(use `/health`, not `/health/ready`, so external pings stay cheap and never hammer the DB)*
   - **Monitoring Interval:** `5 minutes`
   - **Alert Contacts to Notify:** select your Telegram contact.
4. Click **Create Monitor**. Test by briefly stopping Caddy (`docker compose -f docker-compose.prod.yml stop caddy`) and confirming you receive both the **Down** alert and the **Up** recovery alert in Telegram.

### 4. Optional Error Tracking (Sentry) & Structured Logs
- **Sentry (optional, free Developer tier):** set `SENTRY_DSN` (backend) and `VITE_SENTRY_DSN` (frontend) in `.env` and rebuild (`docker compose -f docker-compose.prod.yml up -d --build`). Leave both empty to keep Sentry completely disabled.
  - Configured with `traces_sample_rate=0.1`, `send_default_pii=False`, no session replay, and scrubbing for `Authorization`, cookies, passwords, and tokens.
- **Structured JSON logs & rotation:** the backend logs every HTTP request as single-line JSON (`request_id`, `method`, `path`, `status`, `duration_ms`, `user_id`) and returns `X-Request-ID`. All services in `docker-compose.prod.yml` use Docker `json-file` log rotation (`max-size: 10m`, `max-file: 5`) so logs never fill the disk.

---

## Emergency MFA Recovery (Lost Phone & Backup Codes)

MFA (TOTP) is **mandatory** for `SUPER_ADMIN` and `ADMIN` accounts.
- If an `ADMIN` (or teacher/student) loses their phone and backup codes, a `SUPER_ADMIN` can click **MFA tiklash** next to that user in **Admin Panel → Users** (this disables their MFA, deletes old backup codes, revokes active refresh tokens, and logs `mfa.reset` to the Audit Log).
- If the **only `SUPER_ADMIN`** loses both their authenticator phone AND all 10 backup codes, SSH into the server and run the CLI recovery script inside the backend container:
  ```bash
  cd /opt/lms
  docker compose -f docker-compose.prod.yml exec backend \
    python -m app.scripts.reset_mfa --email admin@yourdomain.com
  ```
  *(On a local `docker-compose.yml` setup, omit `-f docker-compose.prod.yml`.)*

  What this script does:
  1. Clears `mfa_enabled`, `mfa_secret_encrypted`, and `mfa_last_used_step` for that user.
  2. Deletes all existing backup codes and pending MFA challenges.
  3. Revokes all active refresh tokens (forces re-login).
  4. Records a system `mfa.reset` entry in `audit_logs`.
  5. On next login, the `SUPER_ADMIN` will be redirected immediately to `/mfa-setup` to enroll a new authenticator app and save 10 fresh backup codes.
