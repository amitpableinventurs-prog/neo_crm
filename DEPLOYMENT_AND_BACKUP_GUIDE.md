# Neonage CRM — Deployment & Backup Guide (PostgreSQL)

Neonage CRM is one Node.js app (Express API + the built React frontend) backed by **PostgreSQL**.
Logins, CRM data and uploaded logos all live in that one database; tables are created
automatically the first time the server starts.

---

## 1. Requirements

| Item | Requirement |
|------|-------------|
| Node.js | **22.18 or newer** (24 LTS recommended). The server runs its TypeScript files directly with `node server.ts`, which older versions cannot do. |
| PostgreSQL | 13 or newer. One database plus one user that owns it. |
| Hosting | Any host that can run a long-lived Node.js process: cPanel "Setup Node.js App" (MilesWeb Cloud), a VPS with PM2, etc. |

---

## 2. Deploying on MilesWeb (cPanel)

Menu names below are the standard cPanel ones; if your panel differs, ask MilesWeb support for the equivalent.

### 2.1 Create the database
1. cPanel → **PostgreSQL Databases**.
2. Create a database (cPanel adds your account prefix, e.g. `cpuser_neonage`).
3. Create a user with a strong password, then **add the user to the database** with all privileges.
4. Your connection string is:
   ```
   postgres://cpuser_neonageuser:PASSWORD@localhost:5432/cpuser_neonage
   ```
   URL-encode special characters in the password (`@` → `%40`, `#` → `%23`, `/` → `%2F`).

### 2.2 Upload the code
Clone the GitHub repository into a folder **outside** `public_html` (e.g. `~/neo_crm`) using cPanel
**Git Version Control** or Terminal. Never upload `.env`, `node_modules/`, `data/` or `backups/`.

### 2.3 Create the Node.js app
cPanel → **Setup Node.js App** → Create Application:
- **Node.js version:** the newest offered (must be ≥ 22.18).
- **Application mode:** Production.
- **Application root:** the folder from 2.2.
- **Application URL:** your domain or subdomain.
- **Application startup file:** `app.cjs` (a small wrapper in the repository that loads `server.ts`;
  Passenger cannot load the `.ts` file itself).
- **Environment variables** (add each one):

| Name | Value |
|------|-------|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | the connection string from 2.1 |
| `APP_URL` | `https://your-domain` (no trailing slash) |
| `SEED_SUPER_ADMIN_EMAIL` | the Super Admin's email: this login is created on first start |
| `SEED_SUPER_ADMIN_PASSWORD` | a strong first password for that login (change it after first sign-in). In production no login is created without it |
| `BOOTSTRAP_SUPER_ADMIN_EMAIL` | the same email (comma-separate to allow more Super Admins) |
| `ALLOW_SYNTHETIC_TESTS` | `false` |

Add the `META_*` variables from `.env.example` only if you use the Meta Lead Ads integration.

### 2.4 Install, build, start
In the Node.js app page click **Run NPM Install**, then in Terminal (after running the
"enter virtual environment" command the panel shows):
```bash
npm run build      # builds the frontend into dist/
```
Click **Restart**. Open your URL and sign in as the Super Admin.

### 2.4b MilesWeb "Apps → Deploy from GitHub" panel (instead of 2.2–2.4)
Some MilesWeb plans have an Apps page instead of cPanel's Setup Node.js App. It clones one commit
into a fresh `deploys/<commit>` folder on every deploy and has no environment-variable settings, so the
**Build script** writes `.env` (keep it there: never commit `.env`, the repository may be public):
```
echo 'NODE_ENV=production' > .env
echo 'DATABASE_URL=postgres://USER:PASSWORD@localhost:5432/DATABASE' >> .env
echo 'APP_URL=https://your-domain' >> .env
echo 'SEED_SUPER_ADMIN_EMAIL=you@example.com' >> .env
echo 'SEED_SUPER_ADMIN_PASSWORD=a-strong-password' >> .env
echo 'BOOTSTRAP_SUPER_ADMIN_EMAIL=you@example.com' >> .env
echo 'ALLOW_SYNTHETIC_TESTS=false' >> .env
npm install && npm run build
```
Worker process **Node.js**, mode **Automatic (Production)**, Node 22.18 or newer, startup command
`npm start`, working directory `deploys/current`, Proxy on with a blank path and port `3000`.
Do not use `'` inside the values.

### 2.5 Move your existing data in
**Easiest — import a .sql file (no commands on the server).** On the development PC (stop `npm run dev` first):
```bash
npm run db:export-sql          # backups/neonage_crm-<time>.sql
```
In cPanel → **phpPgAdmin**, open your (still empty) database → **SQL** → upload/paste that file → Execute.
It creates the tables and loads all data in one transaction. Do this **before** the first app start
or before anyone signs up, because it only inserts rows; if any row already exists, nothing is imported.

**Alternative — restore with Node on the server.** If your data is still only in the old MongoDB, on that PC run:
```bash
npm run db:migrate-from-mongo          # reads MongoDB (unchanged), writes backups/from-mongo-<time>.json.gz
```
Upload that file to the server (e.g. into `~/neo_crm/backups/`), then in the server Terminal:
```bash
npm run db:restore -- backups/from-mongo-<time>.json.gz --yes
```
Restart the app. Users keep their passwords and the uploaded logo comes across.
The restore replaces all data, so do it **before** anyone starts using the live site.

### 2.6 Updating to a new version
```bash
git pull
npm install
npm run build
```
then **Restart** the app. New tables or indexes are created automatically on start.

---

## 3. Other hosts

- **VPS:** install Node.js 24 and PostgreSQL, set the variables above in `.env`, then
  `npm install && npm run build && npm start` under PM2 or systemd, behind Nginx with HTTPS.
- Running several server processes (Passenger, PM2 cluster) is supported: live updates are
  shared between processes through PostgreSQL `LISTEN/NOTIFY`, and writes are serialised with a
  PostgreSQL advisory lock.

---

## 4. Backups

### Layer A — Full database backup (recommended daily)
```bash
npm run db:backup                       # backups/neonage_crm-<time>.json.gz
npm run db:backup -- /path/to/file.json.gz
```
Contains every table: CRM data, logins (password hashes), the session signing secret and
uploaded files. **Treat backup files as secret**, keep copies off the server, and never commit them
(`backups/` is git-ignored).

On cPanel, schedule it with **Cron Jobs**, e.g. daily at 02:30:
```
30 2 * * * cd ~/neo_crm && npm run db:backup >> ~/neo_crm_backup.log 2>&1
```
Delete old files now and then. If your host offers PostgreSQL backups or `pg_dump`, those work as
well and are a good second layer.

### Layer B — Per-company export (in the app)
Client Administrators can download their own company's data from
**Settings → Data Privacy, Retention & Backup → Download Tenant Backup (JSON)**. It contains only
that company's records and no secrets.

### Restoring
```bash
npm run db:restore -- backups/neonage_crm-<time>.json.gz          # preview only, changes nothing
npm run db:restore -- backups/neonage_crm-<time>.json.gz --yes    # replace the data
```
The restore runs in a single transaction and first saves the current data to
`backups/before-restore-<time>.json.gz`. Stop the app (or restart it afterwards) so open browser
sessions reload. Practise a restore on a test database before you need it.

---

## 5. Local development

No PostgreSQL install is needed on a development PC: with `DATABASE_URL` empty (and
`NODE_ENV` not `production`) the server uses an embedded PostgreSQL (PGlite) stored in `./data/pglite`.
To use a real local PostgreSQL instead, set `DATABASE_URL` in `.env`.

Only one process can open `./data/pglite` at a time, so stop `npm run dev` before running
`npm run db:backup`, `db:restore` or `user:password` against it.

Reset a password or create a login from the command line:
```bash
npm run user:password -- someone@example.com 'New-Password-123' "Display Name"
```
