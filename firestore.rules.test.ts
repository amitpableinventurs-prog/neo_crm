import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateTenantAccess,
  ID_PATTERN,
  sanitizeCsvValue,
  type VerifiedActorContext,
} from './server/tenantGuard.ts';
import {
  detectImageMimeFromBytes,
  formatCurrency,
  isSafeLogoUrl,
  isValidEmail,
  isValidHexColor,
} from './src/lib/validation.ts';

const COMPANY_A: NonNullable<VerifiedActorContext['company']> = {
  id: 'comp_apex_motors',
  name: 'Apex Motors India',
  status: 'active',
  industry: 'Automobile Dealership',
  city: 'Pune, Maharashtra',
  companyEmail: 'sales@apexmotors.in',
  companyPhone: '+91 20 6721 4400',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  brandPrimaryColor: '#142A48',
  brandAccentColor: '#D4AF37',
  maxUsers: 15,
  activeUserCount: 3,
  leadCount: 4,
  pipelineStages: ['Showroom Inquiry', 'Test Drive Scheduled', 'Closed Won'],
};

const COMPANY_B: NonNullable<VerifiedActorContext['company']> = {
  id: 'comp_verdant_clinics',
  name: 'Verdant Health Clinics',
  status: 'active',
  industry: 'Specialty Clinics',
  city: 'Bengaluru, Karnataka',
  companyEmail: 'care@verdantclinics.in',
  companyPhone: '+91 80 4128 5500',
  timezone: 'Asia/Kolkata',
  currency: 'INR',
  brandPrimaryColor: '#143D36',
  brandAccentColor: '#C9A227',
  maxUsers: 12,
  activeUserCount: 2,
  leadCount: 4,
  pipelineStages: ['Patient Inquiry', 'Consultation Booked', 'Enrolled'],
};

const companyAAdmin: VerifiedActorContext = {
  uid: 'uid_apex_admin',
  email: 'vikram.deshmukh@apexmotors.in',
  emailVerified: true,
  isSuperAdmin: false,
  membership: {
    uid: 'uid_apex_admin',
    email: 'vikram.deshmukh@apexmotors.in',
    displayName: 'Vikram Deshmukh',
    companyId: COMPANY_A.id,
    role: 'client_admin',
    status: 'active',
  },
  company: COMPANY_A,
};

const companyBExec: VerifiedActorContext = {
  uid: 'uid_verdant_exec',
  email: 'karthik.rao@verdantclinics.in',
  emailVerified: true,
  isSuperAdmin: false,
  membership: {
    uid: 'uid_verdant_exec',
    email: 'karthik.rao@verdantclinics.in',
    displayName: 'Karthik Rao',
    companyId: COMPANY_B.id,
    role: 'sales_executive',
    status: 'active',
  },
  company: COMPANY_B,
};

const superAdminWithoutCompany: VerifiedActorContext = {
  uid: 'uid_super_admin',
  email: 'amit.port@gmail.com',
  emailVerified: true,
  isSuperAdmin: true,
  membership: null,
  company: null,
};

describe('Neonage CRM — Multi-Tenant Isolation, White-Label & Team Security Verification', () => {
  it('allows Company A Client Admin to access Company A leads, team, and white-label settings', () => {
    expect(evaluateTenantAccess(companyAAdmin, COMPANY_A.id, 'leads').allowed).toBe(true);
    expect(evaluateTenantAccess(companyAAdmin, COMPANY_A.id, 'team').allowed).toBe(true);
    expect(evaluateTenantAccess(companyAAdmin, COMPANY_A.id, 'company_settings').allowed).toBe(true);
  });

  it('Dirty Dozen #1 & #2: DENIES Company A Client Admin from accessing Company B leads, follow-ups, team, or white-label settings', () => {
    const leadDecision = evaluateTenantAccess(companyAAdmin, COMPANY_B.id, 'leads');
    expect(leadDecision.allowed).toBe(false);
    expect(leadDecision.statusCode).toBe(403);
    expect(leadDecision.reason).toContain('Cross-tenant access denied');

    const settingsDecision = evaluateTenantAccess(companyAAdmin, COMPANY_B.id, 'company_settings');
    expect(settingsDecision.allowed).toBe(false);
    expect(settingsDecision.statusCode).toBe(403);

    const teamDecision = evaluateTenantAccess(companyAAdmin, COMPANY_B.id, 'team');
    expect(teamDecision.allowed).toBe(false);
    expect(teamDecision.statusCode).toBe(403);

    const fuDecision = evaluateTenantAccess(companyAAdmin, COMPANY_B.id, 'followups');
    expect(fuDecision.allowed).toBe(false);
    expect(fuDecision.statusCode).toBe(403);

    const reverseDecision = evaluateTenantAccess(companyBExec, COMPANY_A.id, 'leads');
    expect(reverseDecision.allowed).toBe(false);
    expect(reverseDecision.statusCode).toBe(403);
  });

  it('Dirty Dozen #3: DENIES Neonage Super Admin from reading customer contact leads by default', () => {
    const decision = evaluateTenantAccess(superAdminWithoutCompany, COMPANY_B.id, 'leads');
    expect(decision.allowed).toBe(false);
    expect(decision.statusCode).toBe(403);
    expect(decision.reason).toContain('Platform administrators cannot access customer contact records');
  });

  it('Dirty Dozen #4 & #7: DENIES Sales Executive from modifying company settings', () => {
    const decision = evaluateTenantAccess(companyBExec, COMPANY_B.id, 'company_settings');
    expect(decision.allowed).toBe(false);
    expect(decision.statusCode).toBe(403);
  });

  it('Dirty Dozen #5: DENIES unverified email tokens even with matching admin email', () => {
    const spoofedActor: VerifiedActorContext = {
      ...companyAAdmin,
      emailVerified: false,
    };
    const decision = evaluateTenantAccess(spoofedActor, COMPANY_A.id, 'leads');
    expect(decision.allowed).toBe(false);
    expect(decision.statusCode).toBe(401);
  });

  it('Dirty Dozen #9: DENIES active member access when company is suspended or member is deactivated', () => {
    const suspendedActor: VerifiedActorContext = {
      ...companyAAdmin,
      company: { ...COMPANY_A, status: 'suspended' },
    };
    expect(evaluateTenantAccess(suspendedActor, COMPANY_A.id, 'leads').statusCode).toBe(403);

    const deactivatedActor: VerifiedActorContext = {
      ...companyAAdmin,
      membership: { ...companyAAdmin.membership!, status: 'inactive' },
    };
    expect(evaluateTenantAccess(deactivatedActor, COMPANY_A.id, 'leads').statusCode).toBe(403);
  });

  it('Dirty Dozen #10: Rejects poisoned IDs, unsafe logo URLs, and invalid colors', () => {
    expect(ID_PATTERN.test('../companies/comp_verdant_clinics')).toBe(false);
    expect(ID_PATTERN.test('a'.repeat(120))).toBe(false);
    expect(ID_PATTERN.test('comp_apex_motors')).toBe(true);

    expect(isSafeLogoUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeLogoUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeLogoUrl('https://cdn.apexmotors.in/logo.png')).toBe(true);
    expect(isSafeLogoUrl('/src/assets/images/logo_apex_motors_1795594823077.jpg')).toBe(true);

    expect(isValidHexColor('#142A48')).toBe(true);
    expect(isValidHexColor('red; background:url(x)')).toBe(false);
    expect(isValidEmail('vikram.deshmukh@apexmotors.in')).toBe(true);
    expect(isValidEmail('not-an-email')).toBe(false);
  });

  it('Validates binary image signatures (PNG, JPEG, WebP) and rejects spoofed HTML/SVG uploads', () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const webpBytes = new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);
    const svgSpoof = new TextEncoder().encode('<svg onload="alert(1)"></svg>');
    const htmlSpoof = new TextEncoder().encode('<html><script>alert(1)</script></html>');

    expect(detectImageMimeFromBytes(pngBytes)).toBe('image/png');
    expect(detectImageMimeFromBytes(jpgBytes)).toBe('image/jpeg');
    expect(detectImageMimeFromBytes(webpBytes)).toBe('image/webp');
    expect(detectImageMimeFromBytes(svgSpoof)).toBeNull();
    expect(detectImageMimeFromBytes(htmlSpoof)).toBeNull();
  });

  it('Formats multi-currency values cleanly with INR as default', () => {
    expect(formatCurrency(1250000)).toContain('12,50,000');
    expect(formatCurrency(1250000, 'INR')).toContain('₹');
    expect(formatCurrency(5000, 'USD')).toContain('$');
    expect(formatCurrency(5000, 'EUR')).toContain('€');
  });

  it('Sanitizes CSV formula injection payloads before export', () => {
    expect(sanitizeCsvValue('=cmd|"/C calc"!A0')).toBe('"\'=cmd|""/C calc""!A0"');
    expect(sanitizeCsvValue('+SUM(A1:A10)')).toBe("'+SUM(A1:A10)");
    expect(sanitizeCsvValue('Apex Motors, Pune')).toBe('"Apex Motors, Pune"');
  });

  it('Verifies firestore.rules covers every blueprint collection with deny-by-default, tenant branding isolation, and append-only audit logs', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
    const blueprint = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf-8')
    ) as { firestore: Record<string, unknown> };

    // 1. Default deny catch-all exists
    expect(rules).toContain('match /{document=**} {\n      allow read, write: if false;');

    // 2. Every collection in blueprint has an explicit match block
    const expectedMatches = [
      'match /platformAdmins/{uid}',
      'match /userMemberships/{uid}',
      'match /companyInvites/{inviteId}',
      'match /publicBranding/{companyId}',
      'match /companies/{companyId}',
      'match /brandingAssets/{assetId}',
      'match /members/{memberId}',
      'match /leads/{leadId}',
      'match /interactions/{interactionId}',
      'match /followups/{followupId}',
      'match /importHistory/{importId}',
      'match /notifications/{notificationId}',
      'match /integrations/{integrationId}',
      'match /integrationEvents/{eventId}',
      'match /workforce_states/{employeeUid}',
      'match /attendance_sessions/{sessionId}',
      'match /break_sessions/{breakId}',
      'match /employee_activity_events/{eventId}',
      'match /field_meetings/{meetingId}',
      'match /meeting_reports/{reportId}',
      'match /attendance_settings/{settingId}',
      'match /attendance_correction_requests/{requestId}',
      'match /employee_teams/{teamId}',
      'match /holidays/{holidayId}',
      'match /approved_leave_records/{leaveId}',
      'match /auditLogs/{logId}',
      'match /platformAuditLogs/{logId}',
    ];
    expect(Object.keys(blueprint.firestore).length).toBe(expectedMatches.length);
    for (const m of expectedMatches) {
      expect(rules).toContain(m);
    }

    // 3. Public branding blocks enumeration (allow list: if false)
    const publicBrandStart = rules.indexOf('match /publicBranding/{companyId}');
    const companiesStart = rules.indexOf('match /companies/{companyId}');
    const publicBrandSection = rules.slice(publicBrandStart, companiesStart);
    expect(publicBrandSection).toContain('allow list: if false;');
    expect(publicBrandSection).toContain('isCompanyAdmin(companyId)');

    // 4. Branding assets restricted strictly to active tenant members (read) and Client Admin (write)
    const brandingAssetsStart = rules.indexOf('match /brandingAssets/{assetId}');
    const membersStart = rules.indexOf('match /members/{memberId}');
    const brandingAssetsSection = rules.slice(brandingAssetsStart, membersStart);
    expect(brandingAssetsSection).toContain('isActiveCompanyMember(companyId)');
    expect(brandingAssetsSection).toContain('isCompanyAdmin(companyId)');

    // 5. Super Admin has ZERO default access in leads, interactions, followups, and notifications blocks
    const leadsSectionStart = rules.indexOf('match /leads/{leadId}');
    const platformAuditStart = rules.indexOf('match /platformAuditLogs/{logId}');
    const customerDataRules = rules.slice(leadsSectionStart, platformAuditStart);
    expect(customerDataRules.length).toBeGreaterThan(200);
    expect(customerDataRules).not.toContain('isSuperAdmin()');

    // 6. Company-scoped audit logs are restricted to Client Admin and append-only
    const companyAuditStart = rules.indexOf('match /auditLogs/{logId}');
    const companyAuditSection = rules.slice(companyAuditStart, leadsSectionStart);
    expect(companyAuditSection).toContain('isCompanyAdmin(companyId)');
    expect(companyAuditSection).toContain('allow update: if false;');
    expect(companyAuditSection).toContain('allow delete: if false;');

    // 7. Platform audit logs are strictly append-only (no update or delete)
    const platformAuditSection = rules.slice(platformAuditStart);
    expect(platformAuditSection).toContain('allow update: if false;');
    expect(platformAuditSection).toContain('allow delete: if false;');

    // 8. Email verification and server timestamp integrity enforced
    expect(rules).toContain('request.auth.token.email_verified == true');
    expect(rules).toContain('incoming().createdAt == request.time');
    expect(rules).toContain('incoming().updatedAt == request.time');

    // 9. Stage 3 Lead rules: 4 temperature values, archive/restore restricted to managers/admins, execs cannot reassign
    expect(rules).toContain("data.temperature in ['unclassified', 'cold', 'warm', 'hot']");
    expect(rules).toContain("data.lead_temperature in ['unclassified', 'cold', 'warm', 'hot']");
    expect(rules).toContain("data.channel in ['call', 'meeting', 'email', 'whatsapp', 'note', 'activity']");
    expect(customerDataRules).toContain('incoming().assignedToUid == existing().assignedToUid');
    expect(customerDataRules).toContain('incoming().assignedToName == existing().assignedToName');
    const execUpdateBlockStart = customerDataRules.indexOf('incoming().assignedToName == existing().assignedToName');
    const deleteBlockStart = customerDataRules.indexOf('allow delete:', execUpdateBlockStart);
    const execUpdateBlock = customerDataRules.slice(execUpdateBlockStart, deleteBlockStart);
    expect(execUpdateBlock.length).toBeGreaterThan(50);
    expect(execUpdateBlock).not.toContain("'isArchived'");
    expect(execUpdateBlock).not.toContain("'archivedAt'");
    expect(execUpdateBlock).not.toContain("'assignedToUid'");
    expect(execUpdateBlock).not.toContain("'assignedToName'");

    // 10. Stage 4 Bulk Import History rules: append-only, admin/manager only, zero Super Admin access
    const importHistoryStart = customerDataRules.indexOf('match /importHistory/{importId}');
    expect(importHistoryStart).toBeGreaterThan(-1);
    const notificationsStart = customerDataRules.indexOf('match /notifications/{notificationId}');
    expect(notificationsStart).toBeGreaterThan(importHistoryStart);
    const importHistorySection = customerDataRules.slice(importHistoryStart, notificationsStart);
    expect(importHistorySection).toContain('isValidImportHistory(incoming())');
    expect(importHistorySection).toContain('isCompanyAdminOrManager(companyId)');
    expect(importHistorySection).toContain('allow update: if false;');
    expect(importHistorySection).toContain('allow delete: if false;');
    expect(importHistorySection).not.toContain('isSuperAdmin()');

    // 11. Stage 6 Follow-up Automation, Opt-Outs & Notifications rules
    expect(rules).toContain(
      "data.type in ['call', 'whatsapp', 'email', 'meeting', 'demo', 'test_drive', 'general_followup', 'proposal', 'check_in']"
    );
    expect(rules).toContain("data.priority in ['low', 'medium', 'high']");
    expect(rules).toContain('optOutCall');
    expect(rules).toContain('optOutWhatsApp');
    expect(rules).toContain('optOutEmail');
    expect(rules).toContain('doNotContact');
    expect(rules).toContain('followUpDateAgreed');
    expect(rules).toContain('hotFollowUpHours');
    expect(rules).toContain('warmFollowUpDays');
    expect(rules).toContain('coldFollowUpDays');

    const notificationsSection = customerDataRules.slice(notificationsStart);
    expect(notificationsSection).toContain('resource.data.recipientUid == request.auth.uid');
    expect(notificationsSection).toContain('isValidNotification(incoming())');
    expect(notificationsSection).toContain('allow delete: if false;');
    expect(notificationsSection).not.toContain('isSuperAdmin()');

    // 12. Stage 7 & 8 Integrations rules: Meta Ads, Google Ads & Website Capture — zero secrets in Firestore, strict tenant isolation
    expect(rules).toContain(
      "data.source in ['Meta Ads', 'Google Ads', 'Website', 'Walk-in', 'Referral', 'Phone Inquiry', 'Partner', 'Campaign', 'Other']"
    );
    expect(rules).toContain("'metaLeadId'");
    expect(rules).toContain("'metaPlatform'");
    expect(rules).toContain("'googleLeadId'");
    expect(rules).toContain("'googleFormId'");
    expect(rules).toContain("'googleCampaignId'");
    expect(rules).toContain("'googleAdGroupId'");
    expect(rules).toContain("'googleCreativeId'");
    expect(rules).toContain("'utmSource'");
    expect(rules).toContain("'utmMedium'");
    expect(rules).toContain("'utmCampaign'");
    expect(rules).toContain("'utmContent'");
    expect(rules).toContain("'utmTerm'");
    expect(rules).toContain("'gclid'");
    expect(rules).toContain("'consentGiven'");
    expect(rules).toContain("'consentText'");

    const metaValidatorStart = rules.indexOf('function isValidMetaIntegration(data)');
    const googleValidatorStart = rules.indexOf('function isValidGoogleAdsIntegration(data)');
    const webValidatorStart = rules.indexOf('function isValidWebsiteCaptureIntegration(data)');
    const metaEventValidatorStart = rules.indexOf('function isValidIntegrationEvent(data)');
    expect(googleValidatorStart).toBeGreaterThan(metaValidatorStart);
    expect(webValidatorStart).toBeGreaterThan(googleValidatorStart);
    expect(metaEventValidatorStart).toBeGreaterThan(webValidatorStart);

    const metaValidatorSection = rules.slice(metaValidatorStart, googleValidatorStart);
    expect(metaValidatorSection).toContain("data.id == 'meta_ads'");
    expect(metaValidatorSection).not.toContain('accessToken');
    expect(metaValidatorSection).not.toContain('pageAccessToken');
    expect(metaValidatorSection).not.toContain('appSecret');

    const googleValidatorSection = rules.slice(googleValidatorStart, webValidatorStart);
    expect(googleValidatorSection).toContain("data.id == 'google_ads'");
    expect(googleValidatorSection).toContain("data.provider == 'google_ads'");
    expect(googleValidatorSection).not.toContain('webhookKey');
    expect(googleValidatorSection).not.toContain('googleKey');
    expect(googleValidatorSection).not.toContain('apiSecret');

    const webValidatorSection = rules.slice(webValidatorStart, metaEventValidatorStart);
    expect(webValidatorSection).toContain("data.id == 'website_capture'");
    expect(webValidatorSection).toContain("data.provider == 'website_capture'");
    expect(webValidatorSection).toContain('data.allowedOrigins.size() <= 10');
    expect(webValidatorSection).not.toContain('apiSecret');
    expect(webValidatorSection).not.toContain('privateKey');

    const eventValidatorSection = rules.slice(
      metaEventValidatorStart,
      rules.indexOf('match /platformAdmins/{uid}')
    );
    expect(eventValidatorSection).toContain(
      "data.provider in ['meta_ads', 'google_ads', 'website_capture']"
    );
    expect(eventValidatorSection).toContain("'public_form'");
    expect(eventValidatorSection).toContain("'spam_blocked'");
    expect(eventValidatorSection).toContain("'rate_limited'");

    const integrationsStart = customerDataRules.indexOf('match /integrations/{integrationId}');
    const integrationEventsStart = customerDataRules.indexOf('match /integrationEvents/{eventId}');
    expect(integrationsStart).toBeGreaterThan(-1);
    expect(integrationEventsStart).toBeGreaterThan(integrationsStart);
    const integrationsRulesBlock = customerDataRules.slice(integrationsStart);
    expect(integrationsRulesBlock).toContain(
      "integrationId in ['meta_ads', 'google_ads', 'website_capture']"
    );
    expect(integrationsRulesBlock).toContain('isCompanyAdmin(companyId)');
    expect(integrationsRulesBlock).toContain('isCompanyAdminOrManager(companyId)');
    expect(integrationsRulesBlock).toContain('allow delete: if false;');
    expect(integrationsRulesBlock).not.toContain('isSuperAdmin()');
  });
});

describe('Neonage CRM — Stage 3 Lead Management, Temperature, Normalization, Duplicates & Filters', () => {
  it('defaults newly created or invalid lead temperatures to unclassified and preserves valid manual temperatures', async () => {
    const {
      DEFAULT_PIPELINE_STAGES,
      LEAD_TEMPERATURE_META,
      normalizeLeadTemperature,
      getLeadTemperature,
    } = await import('./src/lib/validation.ts');

    expect(DEFAULT_PIPELINE_STAGES).toEqual([
      'New Enquiry',
      'Not Reachable',
      'Contacted',
      'Interested',
      'Follow-up Scheduled',
      'Demo or Test Drive Scheduled',
      'Negotiation',
      'Ready to Purchase',
      'Converted',
      'Lost',
    ]);

    expect(normalizeLeadTemperature(undefined)).toBe('unclassified');
    expect(normalizeLeadTemperature('')).toBe('unclassified');
    expect(normalizeLeadTemperature('invalid_ai_score')).toBe('unclassified');
    expect(normalizeLeadTemperature('cold')).toBe('cold');
    expect(normalizeLeadTemperature('warm')).toBe('warm');
    expect(normalizeLeadTemperature('hot')).toBe('hot');

    expect(LEAD_TEMPERATURE_META.unclassified.colorName).toBe('Grey');
    expect(LEAD_TEMPERATURE_META.cold.colorName).toBe('Blue');
    expect(LEAD_TEMPERATURE_META.warm.colorName).toBe('Amber');
    expect(LEAD_TEMPERATURE_META.hot.colorName).toBe('Red');

    expect(getLeadTemperature({ temperature: 'cold', lead_temperature: 'hot' })).toBe('hot');
    expect(getLeadTemperature({ temperature: 'warm' })).toBe('warm');
  });

  it('normalizes Indian & international phone numbers for tel: links, WhatsApp click-to-chat, and duplicate detection', async () => {
    const {
      buildWhatsAppUrl,
      normalizePhoneForDuplicate,
      normalizePhoneForTel,
      normalizePhoneForWhatsApp,
    } = await import('./src/lib/validation.ts');

    // Duplicate normalization across formats
    expect(normalizePhoneForDuplicate('+91 98220-61409')).toBe('9822061409');
    expect(normalizePhoneForDuplicate('09822061409')).toBe('9822061409');
    expect(normalizePhoneForDuplicate('98220 61409')).toBe('9822061409');
    expect(normalizePhoneForDuplicate('123')).toBe('');

    // WhatsApp E.164 normalization
    expect(normalizePhoneForWhatsApp('9822061409')).toBe('919822061409');
    expect(normalizePhoneForWhatsApp('098220 61409')).toBe('919822061409');
    expect(normalizePhoneForWhatsApp('+91 98220 61409')).toBe('919822061409');
    expect(normalizePhoneForWhatsApp('+1 (415) 555-2671')).toBe('14155552671');
    expect(normalizePhoneForWhatsApp('bad')).toBeNull();

    expect(buildWhatsAppUrl('9822061409')).toBe('https://wa.me/919822061409');
    expect(buildWhatsAppUrl('+91 98220 61409', 'Hello')).toBe(
      'https://wa.me/919822061409?text=Hello'
    );
    expect(normalizePhoneForTel('98220 61409')).toBe('tel:+919822061409');
  });

  it('detects duplicate leads across primary mobile, alternate mobile, and email while excluding self during edit', async () => {
    const { findDuplicateLeads } = await import('./src/lib/validation.ts');
    const existing = [
      {
        id: 'lead_1',
        companyId: 'comp_apex_motors',
        fullName: 'Rajeshwar Chitale',
        companyOrOrg: 'Chitale Auto',
        email: 'rajeshwar@chitaleprecision.in',
        phone: '+91 98220 61409',
        alternatePhone: '+91 98220 61410',
        source: 'Walk-in' as const,
        stage: 'Interested',
        lead_temperature: 'hot' as const,
        temperature: 'hot' as const,
        dealValueInr: 2450000,
        assignedToUid: 'uid_exec_1',
        assignedToName: 'Ananya Patil',
        nextFollowUpAt: '',
        notesSummary: '',
        status: 'open' as const,
        createdByUid: 'uid_admin',
      },
    ];

    // Match by differently formatted phone
    const byPhone = findDuplicateLeads({ phone: '09822061409' }, existing);
    expect(byPhone).toHaveLength(1);
    expect(byPhone[0].reasons).toContain('Mobile number match');

    // Match by alternate phone
    const byAlt = findDuplicateLeads({ phone: '98220-61410' }, existing);
    expect(byAlt).toHaveLength(1);

    // Match by case-insensitive email
    const byEmail = findDuplicateLeads({ email: 'RAJESHWAR@CHITALEPRECISION.IN' }, existing);
    expect(byEmail).toHaveLength(1);
    expect(byEmail[0].reasons).toContain('Email match');

    // Excludes self when editing lead_1
    const selfEdit = findDuplicateLeads(
      { phone: '+91 98220 61409', email: 'rajeshwar@chitaleprecision.in' },
      existing,
      'lead_1'
    );
    expect(selfEdit).toHaveLength(0);
  });

  it('filters and sorts leads accurately across date range, executive, temperature, stage, source, campaign, follow-up status, and archived toggle', async () => {
    const { filterAndSortLeads } = await import('./src/lib/validation.ts');
    const now = new Date('2026-06-15T12:00:00');
    const leads = [
      {
        id: 'lead_a',
        companyId: 'comp_apex_motors',
        fullName: 'Aarav Mehta',
        companyOrOrg: 'Mehta Infra',
        email: 'aarav@mehta.in',
        phone: '+91 98220 11111',
        city: 'Pune',
        productInterest: 'Hybrid SUV',
        source: 'Campaign' as const,
        campaignName: 'Festive SUV Ads',
        stage: 'Negotiation',
        lead_temperature: 'hot' as const,
        temperature: 'hot' as const,
        expectedDealValue: 3200000,
        dealValueInr: 3200000,
        assignedToUid: 'exec_1',
        assignedToName: 'Ananya',
        nextFollowUpAt: '2026-06-14T10:00', // overdue
        notesSummary: '',
        status: 'open' as const,
        isArchived: false,
        createdByUid: 'admin_1',
        createdAt: '2026-06-10T09:00:00Z',
        updatedAt: '2026-06-14T09:00:00Z',
      },
      {
        id: 'lead_b',
        companyId: 'comp_apex_motors',
        fullName: 'Bhavna Deshmukh',
        companyOrOrg: 'Individual',
        email: 'bhavna@example.in',
        phone: '+91 98220 22222',
        city: 'Mumbai',
        productInterest: 'EV Sedan',
        source: 'Website' as const,
        campaignName: 'Organic Web',
        stage: 'New Enquiry',
        lead_temperature: 'unclassified' as const,
        temperature: 'unclassified' as const,
        expectedDealValue: 1800000,
        dealValueInr: 1800000,
        assignedToUid: 'exec_2',
        assignedToName: 'Siddharth',
        nextFollowUpAt: '2026-06-15T16:30', // due today
        notesSummary: '',
        status: 'open' as const,
        isArchived: false,
        createdByUid: 'admin_1',
        createdAt: '2026-06-01T09:00:00Z',
        updatedAt: '2026-06-15T08:00:00Z',
      },
      {
        id: 'lead_archived',
        companyId: 'comp_apex_motors',
        fullName: 'Chetan Joshi',
        companyOrOrg: 'Old Inquiry',
        email: 'chetan@example.in',
        phone: '+91 98220 33333',
        source: 'Walk-in' as const,
        campaignName: 'Festive SUV Ads',
        stage: 'Lost',
        lead_temperature: 'cold' as const,
        temperature: 'cold' as const,
        expectedDealValue: 900000,
        dealValueInr: 900000,
        assignedToUid: 'exec_1',
        assignedToName: 'Ananya',
        nextFollowUpAt: '',
        notesSummary: '',
        status: 'lost' as const,
        isArchived: true,
        createdByUid: 'admin_1',
        createdAt: '2026-05-15T09:00:00Z',
        updatedAt: '2026-05-20T09:00:00Z',
      },
    ];

    // Active vs Archived
    expect(filterAndSortLeads(leads, { showArchived: false }, 'updatedAt', 'desc', now).map((l) => l.id)).toEqual([
      'lead_b',
      'lead_a',
    ]);
    expect(filterAndSortLeads(leads, { showArchived: true }, 'updatedAt', 'desc', now).map((l) => l.id)).toEqual([
      'lead_archived',
    ]);

    // Filter by temperature + executive + campaign + follow-up overdue
    expect(
      filterAndSortLeads(
        leads,
        {
          temperature: 'hot',
          executiveUid: 'exec_1',
          campaign: 'Festive SUV Ads',
          followUpStatus: 'overdue',
        },
        'expectedDealValue',
        'desc',
        now
      ).map((l) => l.id)
    ).toEqual(['lead_a']);

    // Filter by date range + due_today + search by phone digits
    expect(
      filterAndSortLeads(
        leads,
        {
          dateFrom: '2026-05-30',
          dateTo: '2026-06-05',
          followUpStatus: 'due_today',
          search: '9822022222',
        },
        'fullName',
        'asc',
        now
      ).map((l) => l.id)
    ).toEqual(['lead_b']);
  });

  it('Verifies Stage 9 commercial fields, expired/suspended write lock, and read-only Client Admin export rules', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');

    // All 5 subscription statuses supported in isValidCompany
    expect(rules).toContain(
      "data.subscriptionStatus in ['trial', 'active', 'expiring_soon', 'expired', 'suspended', 'past_due']"
    );
    // Bounded enabledIntegrations array & manual payment statuses
    expect(rules).toContain('data.enabledIntegrations is list && data.enabledIntegrations.size() <= 10');
    expect(rules).toContain("data.paymentStatus in ['paid', 'pending', 'overdue', 'trial', 'waived']");

    // Active check enforces non-suspended and non-expired
    expect(rules).toContain("subscriptionStatus != 'suspended'");
    expect(rules).toContain("subscriptionStatus != 'expired'");

    // Read-only export helper allows Client Admin reads without allowing writes or Super Admin access
    expect(rules).toContain('function isCompanyAdminReadOnlyExport(companyId)');
    const leadsSectionStart = rules.indexOf('match /leads/{leadId}');
    const interactionsStart = rules.indexOf('match /interactions/{interactionId}');
    const leadsRules = rules.slice(leadsSectionStart, interactionsStart);
    expect(leadsRules).toContain('isCompanyAdminReadOnlyExport(companyId)');
    // Create/update/delete inside leads MUST remain gated by isActiveCompanyMember / isCompanyAdmin (NOT read-only export)
    const createIdx = leadsRules.indexOf('allow create:');
    expect(leadsRules.slice(createIdx)).not.toContain('isCompanyAdminReadOnlyExport');
    expect(leadsRules).not.toContain('isSuperAdmin()');

    // Never allow deleting companies (data preservation guarantee)
    const companiesStart = rules.indexOf('match /companies/{companyId}');
    const brandingStart = rules.indexOf('match /brandingAssets/{assetId}');
    expect(rules.slice(companiesStart, brandingStart)).toContain('allow delete: if false;');
  });

  it('Verifies company update rules use existing() status checks, case-insensitive email matching, and synced logo URL bounds', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');

    // Case-insensitive caller email normalization helper is used instead of raw case-sensitive checks
    expect(rules).toContain('function callerEmailLower()');
    expect(rules).not.toContain('== request.auth.token.email');

    // companies/{companyId} update evaluates active status directly on existing() and supports Client Admin updates
    const companiesStart = rules.indexOf('match /companies/{companyId}');
    const brandingStart = rules.indexOf('match /brandingAssets/{assetId}');
    const companiesBlock = rules.slice(companiesStart, brandingStart);
    expect(companiesBlock).toContain('isExistingCompanyAdmin(companyId)');
    expect(companiesBlock).toContain('isExistingCompanyMember(companyId)');
    expect(companiesBlock).toContain("'dataRetentionDays', 'archivedLeadRetentionDays'");

    // Long signed HTTPS logo URLs up to 1000 chars are accepted while unsafe schemes remain blocked
    const longHttpsUrl = `https://firebasestorage.googleapis.com/v0/b/demo/o/${'a'.repeat(550)}?alt=media`;
    expect(isSafeLogoUrl(longHttpsUrl)).toBe(true);
    expect(isSafeLogoUrl(`https://example.com/${'a'.repeat(1000)}`)).toBe(false);
    expect(isSafeLogoUrl('http://insecure.example.com/logo.png')).toBe(false);
  });

  it('Allows google_sheets as a first-class importHistory fileFormat restricted to active admins and managers', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
    const blueprint = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf-8')
    ) as {
      entities: {
        ImportHistory: {
          properties: {
            fileFormat: { enum: string[] };
          };
        };
      };
    };

    expect(blueprint.entities.ImportHistory.properties.fileFormat.enum).toEqual([
      'csv',
      'xlsx',
      'google_sheets',
    ]);
    expect(rules).toContain("data.fileFormat in ['csv', 'xlsx', 'google_sheets']");

    const importStart = rules.indexOf('match /importHistory/{importId}');
    const notifStart = rules.indexOf('match /notifications/{notificationId}');
    const importBlock = rules.slice(importStart, notifStart);
    expect(importBlock).toContain('isCompanyAdminOrManager(companyId)');
    expect(importBlock).toContain('allow update: if false;');
    expect(importBlock).toContain('allow delete: if false;');
  });

  it('Verifies Workforce, Attendance & Field Sales rules enforce strict tenant isolation, immutable records, and ZERO Super Admin access', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
    const workforceStart = rules.indexOf('match /workforce_states/{employeeUid}');
    const platformAuditStart = rules.indexOf('match /platformAuditLogs/{logId}');
    expect(workforceStart).toBeGreaterThan(-1);
    expect(platformAuditStart).toBeGreaterThan(workforceStart);

    const workforceSection = rules.slice(workforceStart, platformAuditStart);
    expect(workforceSection).not.toContain('isSuperAdmin()');

    // Immutable history guarantees (no client-side delete on attendance, breaks, events, meetings, reports, corrections)
    const immutableCollections = [
      'match /attendance_sessions/{sessionId}',
      'match /break_sessions/{breakId}',
      'match /employee_activity_events/{eventId}',
      'match /field_meetings/{meetingId}',
      'match /meeting_reports/{reportId}',
      'match /attendance_correction_requests/{requestId}',
    ];
    for (const col of immutableCollections) {
      const idx = workforceSection.indexOf(col);
      expect(idx).toBeGreaterThan(-1);
      const nextMatch = workforceSection.indexOf('match /', idx + col.length);
      const block = nextMatch > -1 ? workforceSection.slice(idx, nextMatch) : workforceSection.slice(idx);
      expect(block).toContain('allow delete: if false;');
    }

    // Company governance supports toggling workforceModuleEnabled
    expect(rules).toContain('workforceModuleEnabled');
    expect(rules).toContain('isCompanyManager(companyId)');
  });
});



