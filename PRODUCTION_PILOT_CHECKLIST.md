# Neonage CRM — Controlled Production Pilot Deployment Checklist & Client Onboarding Guide

This operational checklist prepares **Neonage CRM** (`Neonage Solutions Pvt. Ltd.`) for its first controlled production pilot (1–3 client companies, <50 active users) using Google AI Studio's supported deployment workflow.

> **Important Cloud Billing Policy**
> - Prefer the **Google Cloud Starter Tier (Spark / No-Cost)** if your pilot only requires core CRM operations (Companies, White-Label Branding via Firestore fallback, Users/RBAC, Leads, CSV/XLSX Import & Export, Dashboard, Pipeline, Follow-Ups, Reports, Commercial Subscriptions, and In-App JSON Backups).
> - **Do NOT enable paid billing (Blaze) or deploy paid Cloud Run / Secret Manager / GCS resources until you have reviewed the cost table in Section 1 and explicitly authorized billing.**

---

## Tier & Cost Decision Matrix (Starter Tier vs. Blaze Pay-As-You-Go)

| Capability | Google Cloud Starter Tier (Spark / Free) | Blaze (Pay-As-You-Go) Required? | Estimated Pilot Monthly Cost (1–3 Companies, <50 Users) |
|---|---|---|---|
| Core CRM Web App (AI Studio Share / Deploy) | **Eligible** | No | **$0 / ₹0** |
| Firebase Auth (Google Sign-In + Email/Password) | **Eligible** (up to 50,000 MAU free) | No | **$0 / ₹0** |
| Cloud Firestore Core Operations (within free daily quotas) | **Eligible** (50k reads / 20k writes / 20k deletes per day, 1 GiB storage) | Only if exceeding free quota | **$0 – $3 (~₹0 – ₹250)** |
| White-Label Brand Logos (Firestore `brandingAssets` fallback) | **Eligible** | No (Firebase Storage requires Blaze) | **$0 / ₹0** |
| Standalone Google Cloud Run Service (`--min-instances=0`) | Not included | **Yes** | **$0 – $5 (~₹0 – ₹450)** (within 2M req + 180k vCPU-s free tier) |
| Always-Warm Cloud Run (`--min-instances=1`, eliminates cold starts) | Not included | **Yes** | **$15 – $30 (~₹1,300 – ₹2,600)** |
| Google Cloud Secret Manager (Meta/Webhook secrets) | Not included | **Yes** | **< $1 (~₹85)** (6 active secret versions free/low cost) |
| Managed Firestore Scheduled Backups + GCS Export Bucket | Not included | **Yes** | **$1 – $3 (~₹85 – ₹250)** (<1 GiB pilot database) |
| Persistent Meta Ads / Google Ads / Website Webhook Ingestion | In-memory only on single dev process | **Yes** (Blaze + Cloud Run + Secret Manager + Firestore Admin persistence) | Included in Cloud Run + Secret Manager above |

- **Recommended Pilot Tier**:
  - **Option A — Zero-Cost Pilot (Starter Tier)**: Use Google AI Studio's built-in **Share** workflow on the existing Firebase project (`buoyant-alchemy-fw2pc`) if Meta/Google Ads live webhooks and automated GCS backups are deferred to Phase 2.
  - **Option B — Full Production Pilot (Blaze + Cloud Run, `--min-instances=0`)**: Required if you need custom HTTPS domain mapping, persistent Meta/Google Ads/Website webhooks, Firebase Storage logo uploads, or scheduled managed Firestore backups. **Estimated total: ~$2 – $12/month (~₹170 – ₹1,000/month)** under normal pilot volume (1–3 companies, <50 users).

---

## 17-Point Production Pilot Deployment Checklist

### 1. Google Cloud Project Configuration
- [ ] Confirm dedicated Google Cloud / Firebase project ID for **Production** (currently provisioned workspace project: `buoyant-alchemy-fw2pc`, Firestore database `ai-studio-f0fcd93c-844d-4300-8e35-99505990e8ef`).
- [ ] **Separate Testing and Production Projects**: Do **not** test new features or synthetic webhooks inside the production Firebase project. Maintain a separate non-production/staging Google Cloud project (or separate Firestore database) for QA and integration experiments.
- [ ] Verify IAM principle of least privilege: only designated platform administrators hold `Owner`/`Editor`; Cloud Run runtime service account holds only required roles (`Cloud Datastore User` if server-side Firestore writes are enabled, `Secret Manager Secret Accessor`, `Logs Writer`).
- [ ] Confirm required APIs are enabled: `firestore.googleapis.com`, `identitytoolkit.googleapis.com`, and (if using Blaze Cloud Run) `run.googleapis.com`, `secretmanager.googleapis.com`, `logging.googleapis.com`, `monitoring.googleapis.com`.

### 2. Firebase Authentication Configuration
- [ ] Open **Firebase Console → Authentication → Sign-in method**.
- [ ] Confirm **Google** sign-in provider is **Enabled** (primary recommended passwordless authentication with Google 2-Step Verification).
- [ ] *(Optional — only if pilot clients do not use Google Workspace/Gmail)*: Enable **Email/Password** provider and turn **OFF** "Email link (passwordless sign-in)" unless explicitly configured.
- [ ] Verify **Anonymous** and **Phone** providers remain **Disabled**.
- [ ] Under **Authentication → Settings → User actions**, disable self-service account enumeration ("Email enumeration protection" **ON**).

### 3. Authorized Authentication Domains
- [ ] Open **Firebase Console → Authentication → Settings → Authorized domains**.
- [ ] Ensure **only** verified production and required preview domains are listed:
  - `localhost` (only for local development; remove on pure-production Firebase projects)
  - AI Studio Dev URL (if testing): `ais-dev-vlmn5lgs6fmlw5fpnfvy7j-1016707763784.asia-east1.run.app`
  - AI Studio Shared URL: `ais-pre-vlmn5lgs6fmlw5fpnfvy7j-1016707763784.asia-east1.run.app`
  - Production Cloud Run URL (`<service>-<hash>-<region>.a.run.app`) and/or verified custom domain (`crm.<yourdomain>.com`).
- [ ] Remove any unused legacy preview or third-party domains.

### 4. Firestore Database Configuration
- [ ] Confirm Firestore database (`ai-studio-f0fcd93c-844d-4300-8e35-99505990e8ef` or production `(default)` database) is provisioned in the target low-latency region (e.g., `asia-south1` Mumbai or `asia-east1` for India-focused B2B pilots).
- [ ] **Clean Out Any Pre-Pilot Synthetic Demo Data**:
  - Production builds automatically disable `provisionTwoFictionalCompanies()`, `seedSampleLeadsForCompany()`, and Super Admin `QA as` workspace shortcuts (`import.meta.env.PROD === true` in `src/lib/runtimeEnv.ts`).
  - Before onboarding your first real client, inspect Firestore via Firebase Console and delete any previously created synthetic test documents if they exist from development:
    - `companies/comp_apex_motors` (and its subcollections: `members`, `leads`, `followups`, `interactions`, `notifications`, `auditLogs`, `brandingAssets`)
    - `companies/comp_verdant_clinics` (and its subcollections)
    - `publicBranding/comp_apex_motors` and `publicBranding/comp_verdant_clinics`
    - Any test `companyInvites/*` or `userMemberships/*` pointing to synthetic test companies.

### 5. Security Rules Deployment
- [ ] Validate Firestore rules locally with zero errors:
  ```bash
  npx eslint firestore.rules
  ```
- [ ] Run automated security, RBAC, and isolation tests before deploying:
  ```bash
  npm test
  ```
- [ ] Deploy `firestore.rules` to the target Firebase project (`firebase deploy --only firestore:rules` or via AI Studio Firebase deployment).
- [ ] *(If Blaze + Firebase Storage is enabled for brand logos)*: Deploy `storage.rules` (`firebase deploy --only storage`) to enforce `<= 1 MB`, `image/*` MIME validation, and tenant-scoped `companies/{companyId}/branding/*` write access.
- [ ] Confirm the default catch-all deny rule (`match /{document=**} { allow read, write: if false; }`) is intact in both `firestore.rules` and `storage.rules`.

### 6. Required Indexes
- [ ] Verify all **20 composite indexes** defined in `/firestore.indexes.json` are deployed to the production Firestore database:
  ```bash
  firebase deploy --only firestore:indexes --project <PROJECT_ID>
  ```
  - Covers: `leads` (14 composite indexes across `companyId`, `assignedToUid`, `createdAt`, `updatedAt`, `isArchived`, `source`, `campaignName`, `status`, `temperature`), `followups` (4 indexes), `interactions` (1 index), `notifications` (1 index).
- [ ] In **Firebase Console → Firestore → Indexes**, confirm every composite index shows status **Enabled** (not Building or Error) before inviting pilot users.

### 7. Server-Side Environment Variables
- [ ] Configure required server environment variables (see `.env.example` — **never** commit values to Git and **never** expose secrets with a `VITE_` prefix):
  - `NODE_ENV=production`
  - `APP_URL=https://<your-production-domain-or-cloud-run-url>` (no trailing slash)
  - `PORT=3000` (Cloud Run injects `PORT` automatically)
  - `BOOTSTRAP_SUPER_ADMIN_EMAIL=<verified-super-admin-email>`
  - `ALLOW_SYNTHETIC_TESTS=false` (blocks `/api/integrations/*/synthetic-test` and `/test` routes in production)
  - `META_GRAPH_API_VERSION=v21.0`
- [ ] Confirm `VITE_ENABLE_SANDBOX_TOOLS` is **unset** or `"false"` in production builds.

### 8. Secure Secret Management
- [ ] Store all sensitive integration credentials strictly in **Google Cloud Secret Manager** (or AI Studio Secrets for non-Blaze preview), mounted into Cloud Run via `--set-secrets` rather than plain-text env vars:
  - `META_APP_ID`
  - `META_APP_SECRET`
  - `META_WEBHOOK_VERIFY_TOKEN`
  - `META_TOKEN_ENCRYPTION_KEY` (32-byte hex key generated via `openssl rand -hex 32`)
- [ ] Document a 90-day rotation schedule for `META_WEBHOOK_VERIFY_TOKEN`, `META_TOKEN_ENCRYPTION_KEY`, Google Ads per-tenant `google_key`s, and Website Capture form tokens.
- [ ] Verify zero secrets exist in Git history, `.env.example`, `dist/`, or frontend source files.

### 9. Cloud Run Deployment (Using Google AI Studio Supported Workflow)
- [ ] **Recommended Path**: Use Google AI Studio's built-in **Deploy to Cloud Run** (or **Share App** for zero-cost Starter Tier pilot) workflow directly from the AI Studio toolbar so the repository, container build (`Dockerfile`), and service URL stay managed end-to-end.
- [ ] If configuring Cloud Run settings manually after authorizing Blaze billing, apply conservative pilot cost caps:
  - Region: `asia-south1` (or `asia-east1`)
  - CPU: `1 vCPU`, Memory: `512 MiB`
  - Concurrency: `80`
  - Min instances: `0` (scale-to-zero for lowest cost)
  - Max instances: `3` (hard spend ceiling against traffic spikes or DDoS)
  - Request timeout: `60s`
  - Ingress: `All` (required for client browser access + Meta/Google webhooks)
  - Authentication: Allow unauthenticated HTTP invocations to Express (Express enforces Firebase ID token verification on every `/api/session`, `/api/tenant/*`, and `/api/integrations/*` route, and cryptographic signatures/keys on public webhook routes).
- [ ] Post-deploy smoke test:
  - `GET https://<prod-url>/api/health` → HTTP `200` JSON `{ "status": "ok" }`
  - `GET https://<prod-url>/api/session` (no token) → HTTP `401`
  - `GET https://<prod-url>/api/nonexistent` → HTTP `404` JSON

### 10. HTTPS
- [ ] Confirm Cloud Run / AI Studio serves all traffic exclusively over **HTTPS (TLS 1.2+)** with automatic Google-managed SSL certificates.
- [ ] Verify Express emits `Strict-Transport-Security: max-age=31536000; includeSubDomains` in `NODE_ENV=production` (already configured in `server.ts`), plus `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Cache-Control: no-store` on `/api/*`.
- [ ] *(Optional Custom Domain)*: Map `crm.<yourdomain>.com` in Cloud Run Domain Mappings, create DNS `CNAME`/`A` records, wait for managed certificate provisioning, update `APP_URL`, and add the custom domain to Firebase Authorized Domains (Step 3).

### 11. Logging and Monitoring
- [ ] Verify Cloud Run stdout/stderr streams cleanly into **Google Cloud Logging** (no PII, tokens, emails, or lead phone numbers in logs — `src/lib/firebase.ts` masks emails and `server.ts` strips secrets from integration logs).
- [ ] Create a **Cloud Monitoring Uptime Check**:
  - Target: `HTTPS` → `https://<prod-url>/api/health`
  - Interval: `5 minutes`
  - Alert policy: Notify platform admin email on 2 consecutive failures.
- [ ] Create a **Cloud Monitoring Log-Based Alert**:
  - Trigger on HTTP `5xx` rate > 5 errors in 5 minutes or elevated HTTP `429` rate-limit hits (potential abuse/scraping).

### 12. Billing and Budget Alerts
- [ ] Open **Google Cloud Console → Billing → Budgets & alerts** (required if Blaze is enabled).
- [ ] Create a monthly pilot budget (e.g., **$15 / ₹1,250** per month) with email alerts at **50%**, **80%**, **100%**, and **120%** of actual and forecasted spend.
- [ ] **CRITICAL BILLING NOTICE**: **Google Cloud billing budget alerts do NOT automatically stop charges or disable services.** They only send notifications. Pair budget alerts with Cloud Run `--max-instances=3` and daily Firestore quota monitoring to prevent unexpected bills.

### 13. Initial Super Admin Account Creation
- [ ] **Zero Hardcoded Passwords**: Neonage CRM never stores or hardcodes an administrator password in source code or environment variables.
- [ ] Set `BOOTSTRAP_SUPER_ADMIN_EMAIL` to your verified corporate Google account email (e.g., `founder@neonagesolutions.com` or `amit.port@gmail.com`) and enforce **Google 2-Step Verification (2SV / MFA)** on that Google account.
- [ ] Sign in once via **Continue with Google** on the production URL.
- [ ] Confirm the platform automatically bootstraps `/platformAdmins/{uid}` with `status: "active"` and `role: "super_admin"` and opens the **Neonage Super Admin Console**.
- [ ] Confirm the Super Admin account is **NOT** also assigned as a member of any live client company (`userMemberships/{uid}` should not point to a live client workspace), preserving strict zero-access privacy over client lead PII.

### 14. Backup and Restoration
- [ ] **In-App Tenant Backup (Available on Starter Tier & Blaze)**:
  - Each Client Administrator can export a checksum-verified (`SHA-256`) JSON backup of their company's leads, follow-ups, interactions, members, invites, and audit logs from **Settings → Data Privacy, Retention & Backup → Download Tenant Backup (JSON)**.
  - Schedule a weekly manual export during a Starter Tier pilot and store encrypted offline copies.
- [ ] **Managed Automated Firestore Backups (Blaze Only)**:
  - Enable Firestore **Daily Scheduled Backups** (7-day to 30-day retention) and/or **Point-in-Time Recovery (PITR)** in Google Cloud Console.
  - Provision a private, uniform-access GCS bucket (`gs://<project>-firestore-backups`) in the same region with 30-day lifecycle retention and run a scheduled weekly `gcloud firestore export` job.
- [ ] **Restore Drill (Mandatory Before Go-Live)**:
  - Verify a backup file can be parsed and validated via `validateTenantBackupPayload()` / restored into a **non-production test project** before onboarding live clients. See `/DEPLOYMENT_AND_BACKUP_GUIDE.md` for full restore commands.

### 15. GitHub Source-Code Backup
- [ ] Push the repository to a **private GitHub repository** owned by Neonage Solutions.
- [ ] Verify `.gitignore` excludes `node_modules/`, `dist/`, `.env`, `.env.local`, `*.pem`, and service-account JSON key files.
- [ ] Enable **GitHub Secret Scanning** and **Push Protection** on the private repository.
- [ ] Enable branch protection on `main` (require pull request / CI checks: `npm run lint`, `npm test`, `npx eslint firestore.rules`, `npm run build`).
- [ ] Tag the pilot release (e.g., `v1.0.0-pilot`) so you can roll back cleanly at any time.

### 16. Meta Webhook Configuration *(Only if Enabling Meta Lead Ads)*
- [ ] **Prerequisite**: Requires Blaze Cloud Run deployment + Secret Manager + Firestore Admin persistence so OAuth Page tokens and dedupe state persist across container restarts.
- [ ] In **Meta for Developers → Your Business App → App Settings**:
  - Set **Valid OAuth Redirect URI**:
    `https://<prod-url>/api/integrations/meta/oauth/callback`
  - Configure **Webhooks → Page → `leadgen` subscription**:
    - Callback URL: `https://<prod-url>/api/webhooks/meta`
    - Verify Token: exact value stored in Secret Manager (`META_WEBHOOK_VERIFY_TOKEN`)
- [ ] Complete **Meta App Review** for `pages_show_list`, `pages_read_engagement`, `leads_retrieval`, and `pages_manage_metadata` before connecting external client Pages.
- [ ] Confirm HMAC-SHA256 (`X-Hub-Signature-256`) verification passes using Meta's official **Lead Ads Testing Tool** against a staging workspace first.

### 17. Google Ads Webhook Configuration *(Only if Enabling Google Ads Lead Forms)*
- [ ] **Prerequisite**: Requires Blaze Cloud Run deployment + Firestore Admin persistence so per-tenant endpoint keys and provider lead ID dedupe history survive restarts.
- [ ] In **Client CRM → Settings → Integrations → Google Ads**, click **Generate Webhook URL & Key** (Client Admin only).
- [ ] Copy the tenant-specific HTTPS Webhook URL (`https://<prod-url>/api/webhooks/google-ads/<endpointId>`) and server-generated `google_key` into **Google Ads → Assets → Lead Form → Export leads from Google Ads → Webhook integration**.
- [ ] Use Google Ads' built-in **Send test data** button (which sends `is_test: true` signed with the tenant's `google_key`) to confirm delivery, then verify the lead appears with source `Google Ads` and temperature `Unclassified` — and delete/archive the test lead after verification.
- [ ] Remember scope accuracy: Google Ads lead-form webhooks capture **only** submissions from Google Ads Lead Form Assets (not general website conversions; use the **Website Lead Capture** endpoint for website forms).

---

## Step-by-Step Guide: Securely Onboarding Your First Client Company

Follow this exact sequence to onboard Pilot Client #1 with zero synthetic data, strict tenant isolation, and clean audit trails:

### Phase A — Platform Provisioning (Neonage Super Admin)
1. Sign in to the production URL with your verified **Super Admin** Google account.
2. Open **Super Admin Console → Client Companies** and click **New Client Company**.
3. Fill in real commercial details:
   - **Company Name**, **Industry**, **City**, **Official Email & Phone**, **Timezone** (e.g., `Asia/Kolkata`), **Currency** (`INR`).
   - **Primary Administrator Name & Verified Email** (use the client's real corporate email that they will sign in with via Google Sign-In or Email/Password).
   - **Subscription Plan**, **Status** (`Trial` or `Active`), **Start & Expiry Dates**, **Subscription Amount**, **Payment Status**, **Maximum Users** (seat cap, e.g., `10`), and **Enabled Integrations** (enable only what the client is authorized to use).
4. Submit to create `companies/{companyId}`, `publicBranding/{companyId}`, the pending `companyInvites/{inviteId}` for the Client Administrator, and an immutable entry in `platformAuditLogs`.
5. Note the generated **Company ID** (`comp_...`) and share the white-label login URL with the Client Administrator:
   `https://<prod-url>/?company=<companyId>`

### Phase B — Client Administrator Activation & White-Label Setup
6. Have the Client Administrator open `https://<prod-url>/?company=<companyId>` and sign in using the **exact invited email** (no passwords shared over chat/email).
7. On first sign-in, the app verifies the Firebase Auth email against `companyInvites/{inviteId}`, atomically creates `userMemberships/{uid}` + `companies/{companyId}/members/{uid}` (`role: client_admin`), and marks the invite `claimed`.
8. In **Settings → Branding & Profile**, have the Client Admin:
   - Upload the company logo (`PNG/JPG/WebP <= 1 MB`), set **Brand Primary** & **Accent** hex colors, and verify the workspace header/login screen reflect their brand (no Neonage branding shown to end users).
   - Review and customize **Sales Pipeline Stages** and **Follow-Up Automation Intervals** (e.g., Hot = 24h, Warm = 3d, Cold = 7d).
   - Review **Data Privacy & Retention Policy** (default 730 days active, 365 days archived).

### Phase C — Team Onboarding & Role Verification
9. In **Users & Roles**, the Client Admin invites pilot team members using their real corporate emails:
   - At least one **Sales Manager** (visibility across team leads, assignment & reports; cannot change billing/branding/integrations).
   - One or more **Sales Executives** (visibility strictly restricted to leads & follow-ups assigned to them; cannot export CSVs or edit team settings).
10. Each invited user signs in via the company's login URL and automatically claims their invite (enforcing the company's `maxUsers` seat limit).

### Phase D — Pre-Handover Security & Functional Smoke Test (Authorized Test Accounts)
11. Confirm **Super Admin Privacy**: While signed in as Super Admin, navigate to **Tenant Isolation Proof → Run Isolation Suite** and confirm Super Admin receives `PERMISSION_DENIED` when probing client leads.
12. Confirm **Sales Executive Scope**: Sign in as a Sales Executive and verify they see **only** leads assigned to their UID, cannot access **Settings**, and cannot bulk-export leads.
13. Confirm **First Real Lead + Follow-Up + Report + Backup**:
    - Create or import (CSV/XLSX) initial real leads, classify temperature (`Hot`/`Warm`/`Cold`), move a lead across Kanban stages, complete a follow-up task, print/export a report, and download a baseline **Tenant Backup (JSON)** from Settings.

---

## Remaining Launch Blockers to Review Before Going Live

1. **Meta Ads / Google Ads / Website Webhook Durability**: Currently, server-side OAuth tokens, Google Ads keys, Website Capture tokens, and pending webhook queues live in Node.js server memory (`server/metaLeadAds.ts`, `server/googleAdsLeads.ts`, `server/websiteLeadCapture.ts`) because Starter Tier does not provision server-side Firebase Admin Firestore write credentials or Cloud Secret Manager. **Action**: Keep Meta/Google Ads/Website webhooks disabled for a Starter Tier pilot, OR authorize Blaze + Secret Manager + Firestore Admin persistence before activating live external ad webhooks.
2. **Firestore Composite Indexes & Rules Deployment**: Confirm `firestore.indexes.json` is deployed to the exact target production database (`ai-studio-f0fcd93c-844d-4300-8e35-99505990e8ef` or production `(default)`) and all 20 indexes show **Enabled**.
3. **Firebase Auth Providers & Authorized Domains**: Confirm Google Sign-In (and Email/Password if required) and the final production domain are explicitly enabled in Firebase Console.
4. **Interactive Multi-Role Browser Verification**: Before inviting Client #1, perform one manual sign-in pass in the browser using authorized accounts for each role (Super Admin, Client Admin, Sales Manager, Sales Executive) — automated unit tests cannot replace live Google OAuth sign-in verification.
