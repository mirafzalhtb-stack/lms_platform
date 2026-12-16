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
chmod +x scripts/deploy.sh scripts/backup.sh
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

## Daily Backups & Restore (`scripts/backup.sh`)

### Enable daily automatic backups (14-day retention)
On the VM as `deploy`, create the backup folder and open crontab:
```bash
mkdir -p /opt/lms/backups
crontab -e
```
Add this line to run daily at **03:30 UTC**:
```cron
30 3 * * * /opt/lms/scripts/backup.sh >> /opt/lms/backups/backup.log 2>&1
```
Run once manually to verify:
```bash
/opt/lms/scripts/backup.sh
ls -lh /opt/lms/backups
```

### Restore from a backup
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
