# Neonage CRM — Google Cloud Run Deployment, Cost Control & Backup Runbook

## 1. Google Cloud Run Production Deployment

### Prerequisites
1. A Google Cloud project on the **Blaze (pay-as-you-go)** billing plan (required for Cloud Run, Secret Manager, Firebase Storage, and Managed Firestore Backups).
2. Firebase Authentication enabled with **Google Sign-In** and **Email/Password** providers enabled, plus your Cloud Run domain added to **Authorized Domains**.
3. Deployed Firestore security rules (`firestore.rules`), composite indexes (`firestore.indexes.json`), and (if Firebase Storage is enabled) Storage security rules (`storage.rules`).
4. Server secrets stored in **Google Cloud Secret Manager** (never baked into container images or frontend bundles):
   - `META_APP_ID`, `META_APP_SECRET`, `META_WEBHOOK_VERIFY_TOKEN`, `META_TOKEN_ENCRYPTION_KEY` (if Meta Lead Ads is enabled)
   - `BOOTSTRAP_SUPER_ADMIN_EMAIL`

### Recommended Low Initial Resource Limits (Cost-Controlled)
Start with conservative limits suitable for SMB multi-tenant workloads and scale up only with observed metrics:

| Parameter | Recommended Initial Value | Rationale |
|---|---|---|
| `--cpu` | `1` | Sufficient for Express API, Firebase token verification, and webhook routing |
| `--memory` | `512Mi` | Adequate for Node 22 + Express + static SPA serving + bounded rate-limiter |
| `--min-instances` | `0` | Scales to zero when idle (zero idle instance billing); set `1` only if strict sub-second webhook cold-start SLO is required |
| `--max-instances` | `3` | Hard ceiling preventing runaway autoscaling bills under traffic spikes or abuse |
| `--concurrency` | `80` | Handles up to 80 concurrent HTTP requests per container before scaling out |
| `--timeout` | `60` | Fails stuck upstream calls cleanly (Meta Graph API timeout is 12s) |
| `--cpu-throttling` | enabled (default) | Charges CPU only while handling requests (lowest cost tier) |

### Deployment Command
```bash
# 1. Build and push container image via Cloud Build
gcloud builds submit --tag asia-south1-docker.pkg.dev/YOUR_PROJECT_ID/neonage-crm/web:v1 .

# 2. Deploy to Cloud Run with conservative scaling and resource limits
gcloud run deploy neonage-crm \
  --image asia-south1-docker.pkg.dev/YOUR_PROJECT_ID/neonage-crm/web:v1 \
  --region asia-south1 \
  --platform managed \
  --allow-unauthenticated \
  --port 8080 \
  --cpu 1 \
  --memory 512Mi \
  --min-instances 0 \
  --max-instances 3 \
  --concurrency 80 \
  --timeout 60 \
  --cpu-throttling \
  --set-env-vars "NODE_ENV=production,APP_URL=https://YOUR_CLOUD_RUN_URL,BOOTSTRAP_SUPER_ADMIN_EMAIL=amit.port@gmail.com" \
  --set-secrets "META_APP_ID=META_APP_ID:latest,META_APP_SECRET=META_APP_SECRET:latest,META_WEBHOOK_VERIFY_TOKEN=META_WEBHOOK_VERIFY_TOKEN:latest,META_TOKEN_ENCRYPTION_KEY=META_TOKEN_ENCRYPTION_KEY:latest"
```

### Important Scaling & Webhook State Architecture Note
- **Scale-to-zero (`--min-instances=0`)** keeps Cloud Run costs near ₹0 / $0 during quiet periods, with a typical ~1–2 second cold start on the first request.
- **Important Launch Caveat**: In the current Starter-Tier-compatible backend, Meta OAuth tokens, Google Ads webhook keys, and pending webhook queues are held in server process memory (because AI Studio Starter projects do not grant Firebase Admin SDK Firestore write IAM). On Cloud Run with `--min-instances=0` or `--max-instances > 1`, an instance recycle or horizontal scale-out will reset in-memory webhook credentials/queues. **Before enabling live Meta Ads / Google Ads / Website inbound webhooks in production**, migrate integration credential/queue persistence to Firestore (via Firebase Admin SDK on your Blaze project) or Cloud Secret Manager + Firestore.

---

## 2. Billing Budget Alerts (Critical Warning)

1. Open **Google Cloud Console → Billing → Budgets & alerts → Create Budget**.
2. Scope the budget to your Neonage CRM project (e.g., ₹2,000 / $25 monthly target).
3. Configure threshold email/Pub/Sub alerts at **50%**, **80%**, **100%**, and **120% (forecasted)**.

> **CRITICAL BILLING WARNING:** **Google Cloud billing budget alerts DO NOT automatically stop charges or disable services.** Budget alerts only send notifications (email or Pub/Sub). To cap runaway usage, combine:
> - Cloud Run `--max-instances=3`
> - Express rate limiting (`server/rateLimiter.ts`)
> - Firestore pagination, composite indexes, and minimal real-time listeners
> - Optional automated Pub/Sub Cloud Function cap (only if you intentionally want hard service shutdown on budget breach).

---

## 3. Firestore Composite Indexes & Security Rules Deployment

```bash
# Deploy Firestore security rules and composite indexes
firebase deploy --only firestore:rules,firestore:indexes

# Deploy Firebase Storage security rules (when Blaze Storage is enabled)
firebase deploy --only storage
```

---

## 4. Backup & Restoration Strategy

### Billing Requirements for Managed Firestore Backups
- Managed Firestore scheduled backups and GCS exports/imports **require the Google Cloud Blaze (pay-as-you-go) billing plan**.
- Costs incurred:
  1. Firestore backup storage (per GiB-month) or Cloud Storage bucket storage (`STANDARD` / `NEARLINE` in the same region, e.g., `asia-south1`).
  2. Firestore read operations during manual `gcloud firestore export` (1 document read per exported document) and write operations during `gcloud firestore import` (1 document write per imported document).

### Layer A — Automated Managed Firestore Daily Backups (Recommended Production Default)
```bash
# Enable daily managed Firestore backups retained for 7 days
gcloud firestore backups schedules create \
  --database="(default)" \
  --recurrence=daily \
  --retention=7d

# Verify active schedules
gcloud firestore backups schedules list --database="(default)"
```

### Layer B — Point-in-Time / Pre-Migration GCS Export
```bash
# Export entire Firestore database to a private, CMEK/IAM-protected GCS bucket
gcloud firestore export gs://YOUR_PRIVATE_BACKUP_BUCKET/neonage-crm/$(date +%Y-%m-%d) \
  --database="(default)"
```

### Layer C — Authorized Tenant-Level JSON Backup (In-App)
- Each Client Administrator can download a tenant-scoped, checksum-verified JSON backup (`neonage_crm_backup_v1`) directly from **Settings → Data Privacy, Retention & Backup**.
- Contains ONLY that company's profile, members, leads, and follow-ups — zero OAuth tokens, webhook secrets, or cross-tenant data.

### Restoration Procedure (Disaster Recovery)
1. **Managed Firestore Restore (New Database Recommended First)**:
   ```bash
   # List available backups
   gcloud firestore backups list --location=asia-south1

   # Restore into a staging/recovery database first to verify integrity before cutover
   gcloud firestore databases restore \
     --source-backup=projects/YOUR_PROJECT_ID/locations/asia-south1/backups/BACKUP_ID \
     --destination-database=neonage-crm-restore-test
   ```
2. **GCS Import Restore**:
   ```bash
   gcloud firestore import gs://YOUR_PRIVATE_BACKUP_BUCKET/neonage-crm/YYYY-MM-DD \
     --database="neonage-crm-restore-test"
   ```
3. **Tenant JSON Backup Verification & Restore**:
   - Validate the JSON file checksum, schema, and `companyId` match using `validateAndPlanBackupRestore()` (`src/lib/backupRestore.ts`).
   - Restore missing leads/follow-ups non-destructively (skips existing duplicates automatically and blocks any cross-tenant `companyId` mismatch).
4. **Verification Checklist After Any Restore**:
   - Verify record counts (`companies`, `members`, `leads`, `followups`).
   - Run cross-tenant isolation probe from Settings.
   - Confirm `firestore.rules` and `firestore.indexes.json` are active on the restored database.
