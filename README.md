# Neonage CRM

**Neonage CRM** is a multi-tenant, white-label B2B Sales & Lead Management CRM built by **Neonage Solutions Pvt. Ltd.** Each client company operates inside a strictly isolated tenant workspace with its own branding, sales pipeline, team roles, lead analytics, follow-up automation, reporting, and integrations — while Neonage Super Admins manage client onboarding, commercial subscriptions, and platform governance without access to client customer PII.

---

## 1. Architecture

Neonage CRM uses a clean, low-cost two-tier web architecture with **zero LLM/AI API usage** in normal CRM operations:

- **Frontend SPA (`src/`)**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Recharts and Lucide icons. Data access goes through a small Firestore-compatible client (`src/lib/db/*`) that calls the server's `/api/auth`, `/api/db` and `/api/files` endpoints.
  - Client-side CSV and native XLSX parser/exporter (`src/lib/leadImportExport.ts`, `fflate`) — avoids uploading raw customer spreadsheets to third-party servers.
  - Strictly typed data access layer (`src/services/crmService.ts`, `src/services/dashboardService.ts`) with bounded queries, cursor pagination, and short-TTL read caching.
  - Runtime environment guard (`src/lib/runtimeEnv.ts`) that unconditionally disables synthetic demo company seeding, sample lead loading, and Super Admin QA shortcuts in production builds (`import.meta.env.PROD === true`).
- **Backend Security & Integration Gateway (`server.ts`, `server/`)**: Express 4 on Node.js (22.18+) serving the compiled Vite SPA and authenticated `/api/*` endpoints:
  - Email + password accounts with scrypt-hashed passwords and signed session tokens (`server/db/localAuth.ts`), plus server-side tenant membership, account suspension and RBAC checks on every read and write (`server/db/accessPolicy.ts`, `server.ts`).
  - Sliding-window rate limiting (`server/rateLimiter.ts`) across session, tenant API, integration, and public webhook routes.
  - Official **Meta Lead Ads** OAuth & HMAC-SHA256 webhook engine (`server/metaLeadAds.ts`), **Google Ads Lead Form** webhook engine (`server/googleAdsLeads.ts`), and **Website Lead Capture** endpoint with honeypot spam defense & UTM/GCLID capture (`server/websiteLeadCapture.ts`).
  - Production security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store` on `/api/*`, and `Strict-Transport-Security` in `NODE_ENV=production`).
- **Database**: PostgreSQL (`server/db/*`). Documents keep their Firestore-style paths in a `documents` table (JSONB); logins, the session signing secret and uploaded images have their own tables. The field validators in `firestore.rules` are enforced by the server on every write (`server/db/dataRules.ts`); the file is not deployed anywhere.

---

## 2. Setup Instructions

### Prerequisites
- Node.js `>= 22.18` and `npm`
- PostgreSQL for production. For local development nothing else is needed: with `DATABASE_URL` empty the server uses an embedded PostgreSQL (PGlite) in `./data/pglite`.

### Local Development
1. Clone the repository and install dependencies:
   ```bash
   npm install
   ```
2. Copy the environment variable template and set local values (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
3. Verify TypeScript and automated tests (the tests also check that the server can read the field validators in `firestore.rules`, which it enforces on every write):
   ```bash
   npm run lint
   npm test
   ```
4. Start the full-stack development server (Express + Vite middleware on port `3000`):
   ```bash
   npm run dev
   ```
5. Open `http://localhost:3000` (or `http://localhost:3000/?company=<companyId>` to preview a tenant's white-label login screen).
6. Create a login or reset a password from the command line (stop `npm run dev` first when using the embedded database):
   ```bash
   npm run user:password -- someone@example.com 'New-Password-123' "Display Name"
   ```

### Sandbox Testing Mode (Local Dev Only)
Synthetic demo company provisioning (`comp_apex_motors`, `comp_verdant_clinics`), sample lead loading, and Super Admin `QA as` shortcuts are **disabled by default** and **permanently blocked in production builds**. To opt in during local non-production development only, set `VITE_ENABLE_SANDBOX_TOOLS="true"` in your local `.env` (never in production).

---

## 3. Database Structure

All tenant business data is isolated under `companies/{companyId}/...` with matching `companyId` field invariants validated by `firestore.rules`:

| Path | Scope | Purpose & Key Access Rules |
|---|---|---|
| `platformAdmins/{uid}` | Platform | Active Neonage Super Admin directory. Self-bootstrap allowed only for verified `BOOTSTRAP_SUPER_ADMIN_EMAIL`. |
| `platformAuditLogs/{logId}` | Platform | Immutable governance & commercial lifecycle audit trail (create-only by Super Admin; no updates/deletes). |
| `publicBranding/{companyId}` | Public Read | Non-sensitive tenant branding (`name`, `logoUrl`, `faviconUrl`, brand colors) for pre-login white-label screens. |
| `companies/{companyId}` | Tenant / Platform | Tenant profile, subscription lifecycle, seat limit (`maxUsers`), enabled integrations, pipeline stages, automation intervals, and retention policy. |
| `userMemberships/{uid}` | Global Auth Lookup | Maps each login UID to exactly one `companyId`, `role`, and `status`. |
| `companyInvites/{inviteId}` | Controlled Claim | Pending/claimed employee invites verified by matching authenticated email on first sign-in (zero passwords stored). |
| `companies/{companyId}/members/{memberId}` | Tenant | Employee roster (`client_admin`, `sales_manager`, `sales_executive`), status, designation, and joining date. |
| `companies/{companyId}/leads/{leadId}` | Tenant | Customer leads with normalized phone/email duplicate keys, temperature (`unclassified`, `cold`, `warm`, `hot`), sales stage, expected deal value, UTM/GCLID attribution, and soft-archive metadata. **Super Admin denied.** |
| `companies/{companyId}/followups/{followUpId}` | Tenant | Follow-up tasks (`phone_call`, `whatsapp`, `email`, `meeting`, `demo`, `test_drive`, `general`), due date/time, priority, and completion status. **Super Admin denied.** |
| `companies/{companyId}/interactions/{interactionId}` | Tenant | Append-only lead activity timeline (calls, stage moves, reassignments, notes). **Super Admin denied.** |
| `companies/{companyId}/notifications/{notifId}` | Tenant | Recipient-scoped in-app alerts (assignments, hot-lead reminders, overdue tasks). |
| `companies/{companyId}/automation_rules/{ruleId}` | Tenant | Automation rules, managed by Client Admins and Sales Managers (**Automation** page). They run on the server (`server/automation.ts`): lead events are queued in the `automation_jobs` table in the same transaction as the lead write; stale-lead and overdue rules are checked every 15 minutes. |
| `companies/{companyId}/automation_logs/{logId}` | Tenant | History of rule runs, written only by the server and kept for 90 days. |
| `companies/{companyId}/auditLogs/{logId}` | Tenant | Immutable company-level security & operational audit log (imports, exports, erasures, settings changes). |
| `companies/{companyId}/brandingAssets/{assetId}` | Tenant | Resized inline brand logo/favicon storage. Uploaded images are stored in the `stored_files` table and served from `/api/files/<id>`. |

These paths are rows of the PostgreSQL `documents` table (`path`, `parent`, `data` JSONB).

---

## 4. User Roles

Neonage CRM enforces a 4-tier RBAC model simultaneously in the **server access policy** (`server/db/accessPolicy.ts`), **Express server middleware**, and **React UI**:

| Role | Scope | Permissions | Restrictions |
|---|---|---|---|
| **Super Admin** (`super_admin`) | Platform-wide (`SuperAdminConsole`) | Create/edit/suspend/reactivate client companies, track subscriptions/payments, set `maxUsers` & enabled integrations, assign Client Admins, view `platformAuditLogs`, run isolation probes. | **Zero access to client lead PII, follow-ups, or interactions** (enforced in `server/db/accessPolicy.ts`). |
| **Client Administrator** (`client_admin`) | Single `companyId` | Full company workspace access: all leads, bulk CSV/XLSX import & export, team management & invites (up to `maxUsers`), white-label branding, pipeline stages, integrations (Meta/Google/Website), reports, retention policy, tenant JSON backup & lead erasure. | Strictly locked to their own `companyId`; blocked immediately if company is suspended or subscription expired. |
| **Sales Manager** (`sales_manager`) | Single `companyId` | View & edit all company leads, assign/reassign leads across executives, manage pipeline & follow-ups, import leads, view & export team reports. | Cannot modify company branding/settings, cannot configure integrations, cannot manage user invites/roles, cannot erase leads or change retention policy. |
| **Sales Executive** (`sales_executive`) | Single `companyId` (assigned records only) | View & update **only leads assigned to their UID**, create new leads (assigned to self), move assigned leads across pipeline stages, manage own follow-ups, view personal dashboard KPIs. | Cannot read or modify unassigned or other executives' leads, cannot bulk-export CSVs, cannot access Settings, Users, or full team reports. |

---

## 5. Deployment Instructions

See `/PRODUCTION_PILOT_CHECKLIST.md` and `/DEPLOYMENT_AND_BACKUP_GUIDE.md` for the full 17-point pilot checklist and client onboarding runbook.

Step-by-step hosting (MilesWeb cPanel / any Node.js host with PostgreSQL), data migration from the old MongoDB build, and backups are in `/DEPLOYMENT_AND_BACKUP_GUIDE.md`. In short:
```bash
npm install
npm run lint && npm test
npm run build                      # frontend -> dist/
NODE_ENV=production DATABASE_URL=postgres://... npm start
```

---

## 6. Environment Variable Names (No Secret Values)

All variables are listed in `/.env.example`. Never commit real values to Git and never expose server secrets with a `VITE_` prefix.

| Variable Name | Scope | Required? | Purpose |
|---|---|---|---|
| `NODE_ENV` | Server | Yes (Prod) | Set to `production` to enable HSTS, production static serving, and strict test guards. |
| `DATABASE_URL` | Server Secret | Yes (Prod) | PostgreSQL connection string, e.g. `postgres://user:password@localhost:5432/neonage_crm`. Empty in development = embedded PGlite in `./data/pglite`. |
| `PG_POOL_MAX` | Server | Optional | Maximum PostgreSQL connections per server process (default `10`). |
| `LOCAL_AUTH_SECRET` | Server Secret | Optional | Fixed session-token signing secret (≥ 32 chars). If unset, one is generated once and kept in the database. |
| `SEED_SUPER_ADMIN_EMAIL` / `SEED_SUPER_ADMIN_PASSWORD` | Server Secret | Recommended | Super Admin login created on first start if it does not exist. Change the password after first sign-in. |
| `PORT` | Server | Optional | Listening port (defaults to `3000`; injected by most Node.js hosts). |
| `APP_URL` | Server | Yes (Prod) | Public HTTPS origin (no trailing slash) used for OAuth callbacks and webhook URL generation. |
| `BOOTSTRAP_SUPER_ADMIN_EMAIL` | Server | Yes | Comma-separated emails allowed to bootstrap the initial `/platformAdmins/{uid}` record. These accounts cannot self-register; set their password with `npm run user:password`. |
| `ALLOW_SYNTHETIC_TESTS` | Server | Optional | Must be `false` (default) in production; blocks `/api/integrations/*/synthetic-test` and `/test` routes. |
| `META_APP_ID` | Server Secret | Meta Ads only | Official Meta Business App ID. |
| `META_APP_SECRET` | Server Secret | Meta Ads only | Official Meta App Secret used for OAuth exchange and `X-Hub-Signature-256` HMAC verification. |
| `META_WEBHOOK_VERIFY_TOKEN` | Server Secret | Meta Ads only | Secret token verified during Meta `GET /api/webhooks/meta` hub challenge. |
| `META_GRAPH_API_VERSION` | Server | Meta Ads only | Meta Graph API version (default `v21.0`). |
| `META_TOKEN_ENCRYPTION_KEY` | Server Secret | Recommended | 64-char (32-byte) hex key for AES-256-GCM encryption at rest of server-held integration tokens/keys. Without it a key generated once and stored in the database is used. Changing it later makes saved Meta/Google connections unreadable: reconnect them. |
| `VITE_ENABLE_SANDBOX_TOOLS` | Client (Dev Only) | No | Local dev opt-in only (`false`/unset in prod). Permanently ignored in Vite production builds. |

---

## 7. Backup Process

1. **Full database backup** (all tables, including logins and uploaded files; keep the files secret):
   ```bash
   npm run db:backup                                   # backups/neonage_crm-<time>.json.gz
   npm run db:restore -- backups/<file>.json.gz --yes   # replace all data (saves the current data first)
   npm run db:export-sql                               # backups/neonage_crm-<time>.sql for phpPgAdmin / psql import
   ```
   Schedule `db:backup` daily (cPanel Cron Jobs or cron). Host-level PostgreSQL backups or `pg_dump` are a good second layer.
2. **In-App Tenant Backup**: Client Administrators can download **Settings → Data Privacy, Retention & Backup → Download Tenant Backup (JSON)**, an integrity-checked (`SHA-256` checksum, schema v1.0) snapshot of their company profile, members, invites, leads, follow-ups, interactions, and audit logs (`validateTenantBackupPayload()` in `src/lib/backupRestore.ts`).
3. **Moving data from the old MongoDB build**: `npm run db:migrate-from-mongo` reads MongoDB without changing it and writes a backup file for `db:restore`.

---

## 8. Maintenance Instructions

- **Weekly**:
  - Review the server logs for HTTP `5xx` errors or abnormal `429` rate-limit spikes.
  - Check Super Admin Console subscription expiry alerts (`Expiring Soon` / `Expired`) and update manual payment/renewal records.
  - Check that the daily `npm run db:backup` files are being created and copied off the server.
- **Monthly**:
  - Run `npm audit` and review dependency security advisories.
  - Check PostgreSQL database size and hosting resource usage against your plan limits.
  - Review tenant `auditLogs` and `platformAuditLogs` for unusual export or role-change activity.
- **Quarterly (Every 90 Days)**:
  - Rotate `META_WEBHOOK_VERIFY_TOKEN`, `META_TOKEN_ENCRYPTION_KEY`, Google Ads per-tenant `google_key`s, and Website Capture form tokens.
  - Run a backup restoration drill against a test database.
  - Audit active user lists against each client's current staff roster and deactivate departed employees.

---

## 9. Known Limitations

1. **Webhook Persistence**: Meta, Google Ads and website leads are saved in PostgreSQL before the webhook is answered (`server/leadCapture.ts`); if saving fails the sender gets an error and can send again. Connection settings, encrypted tokens/keys and assignment rotation are stored in the `integration_state` table (`server/integrationStore.ts`) and survive restarts. The website form's rate-limit counters and 10-minute repeat guard are still kept per server process.
2. **Client-Side Analytics & Report Cap**: Dashboard and report queries enforce a cost-safety cap of **2,000 leads per query window** (with explicit truncation indicators in the UI). High-volume enterprise tenants exceeding 2,000 leads within a single date range will require server-side pre-aggregated rollup counters in a future phase.
3. **Google Ads Webhook Scope**: Google Ads Lead Form webhooks deliver **only** submissions from Google Ads Lead Form Assets; they do not automatically pull all Google Ads website conversions (use the built-in Website Lead Capture endpoint with GCLID/UTM tracking for website enquiries).
4. **Manual Commercial Billing**: Subscription amounts, payment statuses, and renewal dates in Super Admin Console are tracked manually by Neonage operations; no automated payment gateway (Razorpay/Stripe) is attached by design.
5. **No Google sign-in or password-reset emails**: accounts use email + password only; admins set or reset passwords in the app or with `npm run user:password`.
