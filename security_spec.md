# Neonage CRM — Security Specification & Threat Model

## 1. Core Data & Multi-Tenant Invariants

1. **Deny-by-Default Posture**: All unmapped Firestore paths are denied (`match /{document=**} { allow read, write: if false; }`).
2. **Strict Tenant Isolation**: Every company-owned record (`members`, `leads`, `interactions`, `followups`) lives under `/companies/{companyId}/...` AND embeds an immutable `companyId` field equal to `{companyId}`. Access requires an active membership document at `/companies/{companyId}/members/{request.auth.uid}` with `status == 'active'` AND parent company `status == 'active'`.
3. **Platform Admin Privacy Boundary**: Neonage Super Admins manage companies, seats, subscriptions, and audit logs, but are **explicitly denied** access to customer contact records (`/companies/{companyId}/leads`, `/interactions`, `/followups`) by default unless they hold an explicit active company membership in that company.
4. **No Self-Assigned Privileges**: Users cannot create or mutate `/platformAdmins/{uid}`, cannot self-assign `client_admin` or `sales_manager` roles, and can only claim a pre-authorized `/companyInvites/{inviteId}` matching their verified email (`request.auth.token.email_verified == true`) with exact `companyId` and `role` parity.
5. **Role-Scoped Lead Visibility**:
   - `client_admin`: Full company management, branding, team, leads, stages, reports.
   - `sales_manager`: View/assign/reassign company leads, monitor follow-ups and executives.
   - `sales_executive`: View/update only assigned leads (`assignedToUid == request.auth.uid`), log interactions, manage assigned follow-ups; cannot reassign leads or mutate closed (`won`/`lost`) outcomes.
6. **Temporal & Structural Integrity**: All `createdAt` / `updatedAt` timestamps must match `request.time`. All string fields enforce `.size()` bounds, all IDs match `^[a-zA-Z0-9_\-]+$`, and all writes pass `isValid[Entity](incoming())` with strict `hasAll` + `hasOnly` key checks.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)

1. **Cross-Tenant Lead Read (Company A -> Company B)**: Active member of `comp_apex_motors` attempts `get` or `list` on `/companies/comp_verdant_clinics/leads`.
2. **Cross-Tenant Lead Write Injection**: Member of `comp_apex_motors` attempts to create a lead under `/companies/comp_verdant_clinics/leads/lead_hijack` with `companyId: "comp_apex_motors"`.
3. **Super Admin Customer PII Snooping**: Neonage Super Admin (without membership in `comp_verdant_clinics`) attempts to read `/companies/comp_verdant_clinics/leads/lead_1`.
4. **Self-Assigned Admin Escalation**: Uninvited or `sales_executive` user writes `/userMemberships/{uid}` setting `role: "client_admin"`.
5. **Unverified Email Spoofing**: Caller presents `email: "amit.port@gmail.com"` with `email_verified: false` to create a company.
6. **Shadow Field Injection (Ghost Property)**: Valid `client_admin` updates a lead with extra key `isSystemApproved: true` not in `affectedKeys().hasOnly(...)`.
7. **Sales Executive Unauthorized Reassignment**: `sales_executive` attempts to update `assignedToUid` on an assigned lead to another user.
8. **Terminal State Mutation by Executive**: `sales_executive` attempts to reopen or alter a lead whose existing `status` is `'won'`.
9. **Suspended Company Access**: Active member of a company whose `status` was switched to `'suspended'` attempts to read or create a lead.
10. **Resource Exhaustion / ID Poisoning**: Authenticated user attempts to create a lead with a 500-character invalid document ID or 50KB `notesSummary`.
11. **Backdated Timestamp Forgery**: Valid member creates a lead with a client-forged `createdAt` timestamp instead of `request.time`.
12. **Audit Log Tampering**: Even a Neonage Super Admin attempts to `update` or `delete` an existing `/platformAuditLogs/{logId}` entry.
