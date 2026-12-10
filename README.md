# Neonage CRM

**Neonage CRM** is a multi-tenant, white-label B2B Sales & Lead Management CRM built by **Neonage Solutions Pvt. Ltd.** Each client company operates inside a strictly isolated tenant workspace with its own branding, sales pipeline, team roles, lead analytics, follow-up automation, reporting, and integrations — while Neonage Super Admins manage client onboarding, commercial subscriptions, and platform governance without access to client customer PII.

---

## 1. Architecture

Neonage CRM uses a clean, low-cost two-tier web architecture with **zero LLM/AI API usage** in normal CRM operations:

- **Frontend SPA (`src/`)**: React 19, TypeScript, Vite 8, Tailwind CSS v4, Recharts, Lucide icons, and Firebase Modular Web SDK v13 (`firebase/auth`, `firebase/firestore`, `firebase/storage`).
  - Client-side CSV and native XLSX parser/exporter (`src/lib/leadImportExport.ts`, `fflate`) — avoids uploading raw customer spreadsheets to third-party servers.
  - Strictly typed Firestore access layer (`src/services/crmService.ts`, `src/services/dashboardService.ts`) with bounded queries, cursor pagination, and short-TTL read caching.
  - Runtime environment guard (`src/lib/runtimeEnv.ts`) that unconditionally disables synthetic demo company seeding, sample lead loading, and Super Admin QA shortcuts in production builds (`import.meta.env.PROD === true`).
- **Backend Security & Integration Gateway (`server.ts`, `server/`)**: Express 4 on Node.js 22 serving the compiled Vite SPA and authenticated `/api/*` endpoints:
  - Cryptographic Firebase ID token verification via `firebase-admin` / Identity Toolkit with server-side tenant membership, account suspension, and RBAC enforcement (`server/securityGuard.ts`).
  - Sliding-window rate limiting (`server/rateLimiter.ts`) across session, tenant API, integration, and public webhook routes.
  - Official **Meta Lead Ads** OAuth & HMAC-SHA256 webhook engine (`server/metaLeadAds.ts`), **Google Ads Lead Form** webhook engine (`server/googleAdsLeads.ts`), and **Website Lead Capture** endpoint with honeypot spam defense & UTM/GCLID capture (`server/websiteLeadCapture.ts`).
  - Production security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store` on `/api/*`, and `Strict-Transport-Security` in `NODE_ENV=production`).
- **Database & Auth**: Firebase Authentication + Cloud Firestore with strict tenant-scoped security rules (`firestore.rules`) and storage rules (`storage.rules`).

---

## 2. Setup Instructions

### Prerequisites
- Node.js `>= 22` and `npm`
- Access to the Firebase project configured in `/firebase-applet-config.json` (or your own Firebase project for staging/production)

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
| `userMemberships/{uid}` | Global Auth Lookup | Maps each Firebase Auth UID to exactly one `companyId`, `role`, and `status`. |
| `companyInvites/{inviteId}` | Controlled Claim | Pending/claimed employee invites verified by matching authenticated email on first sign-in (zero passwords stored). |
| `companies/{companyId}/members/{memberId}` | Tenant | Employee roster (`client_admin`, `sales_manager`, `sales_executive`), status, designation, and joining date. |
| `companies/{companyId}/leads/{leadId}` | Tenant | Customer leads with normalized phone/email duplicate keys, temperature (`unclassified`, `cold`, `warm`, `hot`), sales stage, expected deal value, UTM/GCLID attribution, and soft-archive metadata. **Super Admin denied.** |
| `companies/{companyId}/followups/{followUpId}` | Tenant | Follow-up tasks (`phone_call`, `whatsapp`, `email`, `meeting`, `demo`, `test_drive`, `general`), due date/time, priority, and completion status. **Super Admin denied.** |
| `companies/{companyId}/interactions/{interactionId}` | Tenant | Append-only lead activity timeline (calls, stage moves, reassignments, notes). **Super Admin denied.** |
| `companies/{companyId}/notifications/{notifId}` | Tenant | Recipient-scoped in-app alerts (assignments, hot-lead reminders, overdue tasks). |
| `companies/{companyId}/auditLogs/{logId}` | Tenant | Immutable company-level security & operational audit log (imports, exports, erasures, settings changes). |
| `companies/{companyId}/brandingAssets/{assetId}` | Tenant | Resized inline brand logo/favicon storage fallback when Firebase Storage is unavailable on Starter Tier. |

All 20 required composite indexes are tracked in `/firestore.indexes.json`.

---

## 4. User Roles

Neonage CRM enforces a 4-tier RBAC model simultaneously in **Firestore Security Rules**, **Express server middleware**, and **React UI**:

| Role | Scope | Permissions | Restrictions |
|---|---|---|---|
| **Super Admin** (`super_admin`) | Platform-wide (`SuperAdminConsole`) | Create/edit/suspend/reactivate client companies, track subscriptions/payments, set `maxUsers` & enabled integrations, assign Client Admins, view `platformAuditLogs`, run isolation probes. | **Zero access to client lead PII, follow-ups, or interactions** (enforced in `firestore.rules` and `server/securityGuard.ts`). |
| **Client Administrator** (`client_admin`) | Single `companyId` | Full company workspace access: all leads, bulk CSV/XLSX import & export, team management & invites (up to `maxUsers`), white-label branding, pipeline stages, integrations (Meta/Google/Website), reports, retention policy, tenant JSON backup & lead erasure. | Strictly locked to their own `companyId`; blocked immediately if company is suspended or subscription expired. |
| **Sales Manager** (`sales_manager`) | Single `companyId` | View & edit all company leads, assign/reassign leads across executives, manage pipeline & follow-ups, import leads, view & export team reports. | Cannot modify company branding/settings, cannot configure integrations, cannot manage user invites/roles, cannot erase leads or change retention policy. |
| **Sales Executive** (`sales_executive`) | Single `companyId` (assigned records only) | View & update **only leads assigned to their UID**, create new leads (assigned to self), move assigned leads across pipeline stages, manage own follow-ups, view personal dashboard KPIs. | Cannot read or modify unassigned or other executives' leads, cannot bulk-export CSVs, cannot access Settings, Users, or full team reports. |

---

## 5. Deployment Instructions

See `/PRODUCTION_PILOT_CHECKLIST.md` and `/DEPLOYMENT_AND_BACKUP_GUIDE.md` for the full 17-point pilot checklist and client onboarding runbook.

### Option A: Google AI Studio Supported Workflow (Recommended for Pilot)
1. Validate code, rules, and tests before publishing:
   ```bash
   npm run lint
   npm test
   npm run build
   ```
2. Deploy Firestore rules and composite indexes:
   ```bash
   firebase deploy --only firestore:rules,firestore:indexes --project <PROJECT_ID>
   ```
3. Use Google AI Studio's built-in **Share App** (Starter Tier, zero cost for core CRM) or **Deploy to Cloud Run** (Blaze tier for custom HTTPS domain, Secret Manager, and persistent webhooks) workflow.

### Option B: Cloud Run Container Deployment (Blaze Tier)
The repository includes a production multi-stage `/Dockerfile` (`node:22-slim`, non-root user, built SPA + Express gateway):
```bash
gcloud run deploy neonage-crm \
  --source . \
  --region asia-south1 \
  --cpu 1 \
  --memory 512Mi \
  --min-instances 0 \
  --max-instances 3 \
  --concurrency 80 \
  --timeout 60 \
  --allow-unauthenticated \
  --set-env-vars "NODE_ENV=production,APP_URL=https://<your-url>,BOOTSTRAP_SUPER_ADMIN_EMAIL=<admin-email>,ALLOW_SYNTHETIC_TESTS=false,META_GRAPH_API_VERSION=v21.0" \
  --set-secrets "META_APP_ID=META_APP_ID:latest,META_APP_SECRET=META_APP_SECRET:latest,META_WEBHOOK_VERIFY_TOKEN=META_WEBHOOK_VERIFY_TOKEN:latest,META_TOKEN_ENCRYPTION_KEY=META_TOKEN_ENCRYPTION_KEY:latest"
```

---

## 6. Environment Variable Names (No Secret Values)

All variables are listed in `/.env.example`. Never commit real values to Git and never expose server secrets with a `VITE_` prefix.

| Variable Name | Scope | Required? | Purpose |
|---|---|---|---|
| `NODE_ENV` | Server | Yes (Prod) | Set to `production` in Cloud Run to enable HSTS, production static serving, and strict test guards. |
| `PORT` | Server | Optional | Listening port (defaults to `3000`; automatically injected by Cloud Run). |
| `APP_URL` | Server | Yes (Prod) | Public HTTPS origin (no trailing slash) used for OAuth callbacks and webhook URL generation. |
| `BOOTSTRAP_SUPER_ADMIN_EMAIL` | Server | Yes | Verified Google account email allowed to bootstrap the initial `/platformAdmins/{uid}` record. No password is ever stored. |
| `ALLOW_SYNTHETIC_TESTS` | Server | Optional | Must be `false` (default) in production; blocks `/api/integrations/*/synthetic-test` and `/test` routes. |
| `META_APP_ID` | Server Secret | Meta Ads only | Official Meta Business App ID. |
| `META_APP_SECRET` | Server Secret | Meta Ads only | Official Meta App Secret used for OAuth exchange and `X-Hub-Signature-256` HMAC verification. |
| `META_WEBHOOK_VERIFY_TOKEN` | Server Secret | Meta Ads only | Secret token verified during Meta `GET /api/webhooks/meta` hub challenge. |
| `META_GRAPH_API_VERSION` | Server | Meta Ads only | Meta Graph API version (default `v21.0`). |
| `META_TOKEN_ENCRYPTION_KEY` | Server Secret | Recommended | 64-char (32-byte) hex key for AES-256-GCM encryption at rest of server-held integration tokens/keys. |
| `VITE_ENABLE_SANDBOX_TOOLS` | Client (Dev Only) | No | Local dev opt-in only (`false`/unset in prod). Permanently ignored in Vite production builds. |

---

## 7. Backup Process

1. **In-App Tenant Backup (Starter Tier & Blaze)**:
   - Client Administrators can navigate to **Settings → Data Privacy, Retention & Backup → Download Tenant Backup (JSON)** to export an integrity-checked (`SHA-256` checksum, schema v1.0) snapshot of their company profile, members, invites, leads, follow-ups, interactions, and audit logs.
   - Integrity verification helper: `validateTenantBackupPayload()` in `src/lib/backupRestore.ts`.
2. **Managed Firestore Backups & GCS Exports (Blaze Production)**:
   - Enable daily managed Firestore backups (7–30 day retention) in Google Cloud Console.
   - Export full snapshots to a private regional Cloud Storage bucket:
     ```bash
     gcloud firestore export gs://<BACKUP_BUCKET>/backups/$(date +%Y-%m-%d) \
       --database="ai-studio-f0fcd93c-844d-4300-8e35-99505990e8ef" \
       --project="<PROJECT_ID>"
     ```
   - Restore drills must always be tested against a **non-production staging project** first. Full recovery steps are documented in `/DEPLOYMENT_AND_BACKUP_GUIDE.md`.

---

## 8. Maintenance Instructions

- **Weekly**:
  - Review Cloud Logging for HTTP `5xx` errors or abnormal `429` rate-limit spikes.
  - Check Super Admin Console subscription expiry alerts (`Expiring Soon` / `Expired`) and update manual payment/renewal records.
  - If on Starter Tier, perform a weekly Client Admin JSON backup export for active pilot tenants.
- **Monthly**:
  - Run `npm audit` and review dependency security advisories.
  - Review Firestore daily read/write/storage metrics and Google Cloud billing reports against pilot budget thresholds.
  - Review tenant `auditLogs` and `platformAuditLogs` for unusual export or role-change activity.
- **Quarterly (Every 90 Days)**:
  - Rotate `META_WEBHOOK_VERIFY_TOKEN`, `META_TOKEN_ENCRYPTION_KEY`, Google Ads per-tenant `google_key`s, and Website Capture form tokens.
  - Run a backup restoration drill in a non-production project.
  - Audit active user lists against each client's current staff roster and deactivate departed employees.

---

## 9. Known Limitations

1. **Webhook Persistence on Starter Tier**: Meta Ads OAuth tokens, Google Ads per-tenant webhook keys, Website Capture tokens, and pending webhook ingestion queues currently reside in Node.js server memory (`server/metaLeadAds.ts`, `server/googleAdsLeads.ts`, `server/websiteLeadCapture.ts`). A Cloud Run cold restart or multi-instance scale-out resets in-memory integration state until Firebase Admin Firestore persistence + Secret Manager are provisioned on Blaze.
2. **Client-Side Analytics & Report Cap**: Dashboard and report queries enforce a cost-safety cap of **2,000 leads per query window** (with explicit truncation indicators in the UI). High-volume enterprise tenants exceeding 2,000 leads within a single date range will require server-side pre-aggregated rollup counters in a future phase.
3. **Google Ads Webhook Scope**: Google Ads Lead Form webhooks deliver **only** submissions from Google Ads Lead Form Assets; they do not automatically pull all Google Ads website conversions (use the built-in Website Lead Capture endpoint with GCLID/UTM tracking for website enquiries).
4. **Manual Commercial Billing**: Subscription amounts, payment statuses, and renewal dates in Super Admin Console are tracked manually by Neonage operations; no automated payment gateway (Razorpay/Stripe) is attached by design.
5. **Transitive Client SDK Dependency Note**: `@firebase/firestore` v13 transitively pulls `@grpc/grpc-js` (moderate advisory noted in `npm audit`); browser bundles do not invoke Node gRPC transport, and updating `firebase` as upstream releases patch versions is recommended during monthly maintenance.
6. **Firebase Storage on Starter Tier**: Direct Firebase Storage logo uploads require the Blaze plan; on Starter Tier, brand logos automatically fall back to resized inline storage inside `companies/{companyId}/brandingAssets/{assetId}`.
