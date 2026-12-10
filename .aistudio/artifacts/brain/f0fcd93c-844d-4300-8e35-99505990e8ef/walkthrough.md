# Security Summary

We audited Neonage CRM across authentication, server-side token verification, tenant isolation, role-based access control, Firestore & Storage rules, webhook security, rate limiting, PII logging, cost efficiency, Cloud Run deployment readiness, backup restoration, and data privacy.

### Issues Found and Fixed
1. **Overly Broad Meta OAuth Popup Origin Handling (`server.ts`, `src/components/MetaAdsIntegrationPanel.tsx`)**:
   - The OAuth callback HTML posted messages with a wildcard target origin (`'*'`), and the frontend listener accepted messages from any `*.run.app` origin.
   - **Fix**: Restricted `window.opener.postMessage` in `server.ts` to the exact origin of `APP_URL` and locked `isTrustedOAuthOrigin()` in `MetaAdsIntegrationPanel.tsx` to require an exact `origin === window.location.origin` match.
2. **Missing Express Rate Limiting & Proxy Trust Configuration (`server.ts`, `server/rateLimiter.ts`)**:
   - Only the public website enquiry form had rate limiting; authenticated session, tenant export, integration management, and Meta/Google Ads webhook endpoints lacked rate limiting, and Express did not set `trust proxy` for Cloud Run.
   - **Fix**: Implemented a memory-bounded sliding-window rate limiter (`server/rateLimiter.ts`, max 5,000 tracked keys to prevent OOM under IP floods), enabled `app.set('trust proxy', 1)`, and applied rate limits across `/api/session`, `/api/tenant`, `/api/integrations`, and `/api/webhooks`.
3. **Missing Sensitive API Cache-Control, Permissions-Policy, HSTS & API 404 Handling (`server.ts`)**:
   - API responses lacked `Cache-Control: no-store`, production `Strict-Transport-Security`, and `Permissions-Policy`, and unknown `/api/*` paths fell through to the SPA HTML handler in production.
   - **Fix**: Added `Cache-Control: no-store` on `/api/*`, `Permissions-Policy`, production HSTS, and an explicit JSON 404 handler for `/api/*`.
4. **Missing Tenant-Scoped Firebase Storage Rules (`storage.rules`)**:
   - Logo/favicon upload code supports Firebase Storage on Blaze projects, but no `storage.rules` file existed in the repository.
   - **Fix**: Added hardened `storage.rules` with global default-deny, verified-auth checks, active tenant membership validation, Client Admin write-only permissions, 1 MB file-size limit, safe filename validation, and strict PNG/JPEG/WebP content-type allow-list.
5. **Browser Console Email PII Logging & Unnecessary Startup Read (`src/lib/firebase.ts`)**:
   - `handleFirestoreError` logged full user email addresses to browser console, and an unauthenticated startup read probed `test/connection` on every page load.
   - **Fix**: Masked user emails in error logs (`maskEmailForLog`) and removed the redundant startup read.
6. **Data Privacy, Retention & Authorized Customer Data Erasure (`firestore.rules`, `src/services/crmService.ts`, `src/lib/backupRestore.ts`, `src/components/SettingsView.tsx`)**:
   - Added configurable active and archived lead retention windows per company, checksum-verified tenant JSON backup exports (excluding secrets/tokens), and Client Admin permanent customer data erasure (cascading across lead, follow-ups, and interactions with PII-free immutable audit logging).

### Remaining External Risks & Launch Blockers (Honestly Reported)
- **In-Memory Webhook & OAuth Credential Storage**: On Starter Tier (without Admin SDK Firestore IAM), Meta OAuth tokens, Google Ads webhook keys, and pending webhook queues live in Node process memory. On multi-instance or scale-to-zero Cloud Run, instance recycling resets those in-memory credentials. Persisting encrypted credentials/queues in Secret Manager + Firestore via Admin SDK on a Blaze project is required before production live webhook traffic.
- **Transitive Dependency Advisory**: `bun audit` reported a transitive `@grpc/grpc-js@1.9.16` advisory pulled in via `firebase` (`@firebase/firestore-compat`); server-side `firebase-admin` already uses patched `@grpc/grpc-js@1.14.7`.

---

## PoC Verification

### 1. Cross-Tenant Access & Path Traversal Probing (`server/securityAudit.test.ts`)
- **Attack Tested**: Verified `client_admin` of `comp_alpha` attempting to access `comp_beta`, `../companies/comp_beta`, `%2e%2e%2fcomp_beta`, and `comp_alpha/../comp_beta` across `leads`, `export`, `company_settings`, and `readonly_export`.
- **Result**: Every probe denied with HTTP `400`/`403`; `ID_PATTERN` rejected all path-traversal and encoded inputs.

### 2. Privilege Escalation, Account Suspension & Super Admin Lead Access (`server/securityAudit.test.ts`)
- **Attack Tested**: `sales_executive` and `sales_manager` requesting `company_settings`; unverified email; inactive member; suspended company member; expired company member; Super Admin attempting `leads`, `export`, and `readonly_export`.
- **Result**: All unauthorized requests denied with HTTP `403`. Suspended company `client_admin` retained strictly `readonly_export` access while normal workspace writes remained blocked.

### 3. Rate Limiting & Memory Ceiling Under IP Flood (`server/securityAudit.test.ts`)
- **Attack Tested**: Burst traffic exceeding sliding window threshold, plus 350 unique random IPs against a 100-key cap.
- **Result**: Excess requests returned HTTP `429` with `Retry-After` header; tracked bucket count remained strictly `<= 100`.

### 4. Meta OAuth Origin Lock & Webhook Spoofing (`server/securityAudit.test.ts`)
- **Attack Tested**: Forged Meta `X-Hub-Signature-256`, invalid Google Ads `google_key`, spoofed `companyId: 'comp_beta'` inside valid Meta/Google/Website webhook payloads, unauthorized CORS origin, and honeypot bot submission.
- **Result**: Forged signatures/keys rejected with HTTP `401`; unauthorized CORS origin rejected with HTTP `403`; honeypot blocked; spoofed `companyId` ignored in favor of server-bound `comp_alpha`. Static check confirmed zero `postMessage(msg, '*')` and zero `.endsWith('.run.app')` wildcard origin trust.

### 5. Synthetic Backup & Restoration Round-Trip (`src/lib/backupRestore.test.ts`)
- **Scenario Tested**: Exported synthetic tenant workspace (with an injected cross-tenant member to verify stripping), verified checksum & absence of secrets, restored into an empty workspace, re-restored with partial existing data (verifying duplicate skip), and tested cross-tenant restore rejection + 1-byte tamper detection.
- **Result**: Clean round-trip restoration succeeded; foreign member stripped; cross-tenant restore and tampered checksum both rejected.
