import { describe, expect, it } from 'vitest';
import {
  GoogleAdsLeadEngine,
  RoundRobinCoordinator,
  WebsiteLeadCaptureEngine,
  sanitizeServerLogMessage,
} from './leadIngestion';

describe('Neonage CRM — Stage 8: Google Ads Lead-Form Webhook Engine', () => {
  it('enforces honest status progression (never connected on synthetic test; connected only after verified live delivery)', async () => {
    const rr = new RoundRobinCoordinator();
    const engine = new GoogleAdsLeadEngine(rr);
    const companyId = 'comp_apex_motors';

    // Initially not configured
    expect(engine.getSanitizedStatus(companyId).connection.status).toBe('not_configured');

    // Provision URL & secure webhook key -> awaiting_verification (NEVER connected yet)
    const prov = engine.provisionOrRotateKey(companyId);
    expect(prov.status).toBe('awaiting_verification');
    expect(prov.webhookKey).toMatch(/^ngads_/);
    expect(engine.getSanitizedStatus(companyId).connection.status).toBe('awaiting_verification');

    // Sanitized status MUST NEVER expose raw webhook key
    const sanitizedJson = JSON.stringify(engine.getSanitizedStatus(companyId));
    expect(sanitizedJson).not.toContain(prov.webhookKey);

    // Synthetic test delivery processes lead but keeps status at awaiting_verification
    const synthRes = await engine.processWebhookDelivery({
      endpointId: prov.endpointId,
      isSynthetic: true,
      payload: {
        lead_id: 'gads_synth_1001',
        google_key: prov.webhookKey,
        form_id: 990011,
        campaign_id: 220033,
        adgroup_id: 440055,
        creative_id: 660077,
        gcl_id: 'GCLID-SYNTH-001',
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Rohan Kulkarni' },
          { column_id: 'PHONE_NUMBER', string_value: '+91 98220 11223' },
          { column_id: 'EMAIL', string_value: 'rohan.k@example.in' },
          { column_id: 'CITY', string_value: 'Pune' },
        ],
      },
    });
    expect(synthRes.httpStatus).toBe(200);
    expect(synthRes.processed).toBe(true);
    expect(synthRes.capturedLead?.source).toBe('Google Ads');
    expect(synthRes.capturedLead?.campaignId).toBe('220033');
    expect(synthRes.capturedLead?.adGroupId).toBe('440055');
    expect(synthRes.capturedLead?.creativeId).toBe('660077');
    expect(synthRes.capturedLead?.gclid).toBe('GCLID-SYNTH-001');
    expect(engine.getSanitizedStatus(companyId).connection.status).toBe('awaiting_verification');

    // Genuine live webhook delivery flips status to connected
    const liveRes = await engine.processWebhookDelivery({
      endpointId: prov.endpointId,
      isSynthetic: false,
      payload: {
        lead_id: 'gads_live_2001',
        google_key: prov.webhookKey,
        form_id: 990011,
        campaign_id: 220033,
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Sneha Patil' },
          { column_id: 'PHONE_NUMBER', string_value: '+91 98220 33445' },
          { column_id: 'EMAIL', string_value: 'sneha.p@example.in' },
          { column_id: 'CITY', string_value: 'Nagpur' },
        ],
      },
    });
    expect(liveRes.httpStatus).toBe(200);
    expect(liveRes.processed).toBe(true);
    expect(engine.getSanitizedStatus(companyId).connection.status).toBe('connected');
    expect(engine.getSanitizedStatus(companyId).connection.totalLeadsCaptured).toBe(1);
  });

  it('rejects invalid/missing google_key (401), malformed payloads (400), skips duplicate lead_id, and isolates tenants', async () => {
    const rr = new RoundRobinCoordinator();
    const engine = new GoogleAdsLeadEngine(rr);
    const tenantA = engine.provisionOrRotateKey('comp_apex_motors');
    const tenantB = engine.provisionOrRotateKey('comp_verdant_clinics');

    // 1. Invalid key rejected with 401
    const badKeyRes = await engine.processWebhookDelivery({
      endpointId: tenantA.endpointId,
      payload: {
        lead_id: 'gads_badkey_1',
        google_key: 'ngads_wrong_secret_key_999',
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Invalid Key Test' },
          { column_id: 'PHONE_NUMBER', string_value: '9822011223' },
        ],
      },
    });
    expect(badKeyRes.httpStatus).toBe(401);
    expect(badKeyRes.accepted).toBe(false);
    expect(badKeyRes.errorCode).toBe('INVALID_WEBHOOK_KEY');

    // 2. Cross-tenant key mismatch (Tenant B's key sent to Tenant A's endpoint -> 401)
    const crossKeyRes = await engine.processWebhookDelivery({
      endpointId: tenantA.endpointId,
      payload: {
        lead_id: 'gads_crosskey_1',
        google_key: tenantB.webhookKey,
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Cross Tenant Attack' },
          { column_id: 'PHONE_NUMBER', string_value: '9822099887' },
        ],
      },
    });
    expect(crossKeyRes.httpStatus).toBe(401);
    expect(crossKeyRes.accepted).toBe(false);

    // 3. Malformed payload (missing lead_id / empty columns -> 400)
    const malformedRes = await engine.processWebhookDelivery({
      endpointId: tenantA.endpointId,
      payload: {
        lead_id: '',
        google_key: tenantA.webhookKey,
        user_column_data: [],
      },
    });
    expect(malformedRes.httpStatus).toBe(400);
    expect(malformedRes.accepted).toBe(false);

    // 4. Spoofed companyId in webhook body is strictly ignored (routed ONLY via endpointId)
    const validRes = await engine.processWebhookDelivery({
      endpointId: tenantA.endpointId,
      payload: {
        lead_id: 'gads_dup_check_501',
        google_key: tenantA.webhookKey,
        companyId: 'comp_verdant_clinics',
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Priya Sharma' },
          { column_id: 'PHONE_NUMBER', string_value: '+91 98230 77889' },
          { column_id: 'EMAIL', string_value: 'priya.secret@example.in' },
        ],
      },
    });
    expect(validRes.httpStatus).toBe(200);
    expect(validRes.processed).toBe(true);
    expect(validRes.capturedLead?.companyId).toBe('comp_apex_motors');
    expect(engine.getSanitizedStatus('comp_verdant_clinics').pendingCapturedLeads).toHaveLength(0);

    // 5. Duplicate provider lead_id skipped idempotently
    const dupRes = await engine.processWebhookDelivery({
      endpointId: tenantA.endpointId,
      payload: {
        lead_id: 'gads_dup_check_501',
        google_key: tenantA.webhookKey,
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Priya Sharma' },
          { column_id: 'PHONE_NUMBER', string_value: '+91 98230 77889' },
        ],
      },
    });
    expect(dupRes.httpStatus).toBe(200);
    expect(dupRes.duplicateSkipped).toBe(true);
    expect(dupRes.processed).toBe(false);

    // 6. Sanitized event logs never leak raw customer emails, phones, or webhook keys
    const logsText = JSON.stringify(engine.getSanitizedStatus('comp_apex_motors').events);
    expect(logsText).not.toContain('priya.secret@example.in');
    expect(logsText).not.toContain('9823077889');
    expect(logsText).not.toContain(tenantA.webhookKey);
  });
});

describe('Neonage CRM — Stage 8: Website Lead Capture Engine (Validation, Spam, Rate Limit & Isolation)', () => {
  it('captures full website lead fields, UTM parameters, GCLID, and consent with strict tenant isolation', async () => {
    const rr = new RoundRobinCoordinator();
    const engine = new WebsiteLeadCaptureEngine({ coordinator: rr });
    const prov = engine.provisionOrRotateToken('comp_apex_motors');
    engine.updateConfig('comp_apex_motors', {
      allowedOrigins: ['https://www.apexmotors.in'],
      requireConsent: true,
    });

    expect(engine.getSanitizedStatus('comp_apex_motors').connection.status).toBe('ready');

    // Unauthorized Origin rejected with 403
    const badOrigin = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '203.0.113.10',
      origin: 'https://evil-phishing.example',
      payload: {
        name: 'Aarav Mehta',
        phone: '+91 98220 55443',
        consent: true,
      },
    });
    expect(badOrigin.httpStatus).toBe(403);
    expect(badOrigin.errorCode).toBe('ORIGIN_NOT_ALLOWED');

    // Missing required consent rejected with 400
    const noConsent = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '203.0.113.11',
      origin: 'https://www.apexmotors.in',
      payload: {
        name: 'Aarav Mehta',
        phone: '+91 98220 55443',
        consent: false,
      },
    });
    expect(noConsent.httpStatus).toBe(400);
    expect(noConsent.errorCode).toBe('CONSENT_REQUIRED');

    // Valid live enquiry with full UTM + GCLID + spoofed companyId (ignored)
    const nowMs = Date.now();
    const okRes = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '203.0.113.12',
      origin: 'https://www.apexmotors.in',
      nowMs,
      payload: {
        name: 'Aarav Mehta',
        phone: '+91 98220 55443',
        email: 'aarav.mehta@example.in',
        city: 'Pune',
        product: 'EV SUV Test Drive',
        message: 'Looking for weekend showroom appointment.',
        consent: true,
        consentText: 'Agreed via website footer checkbox',
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'pune_ev_launch',
        utm_content: 'hero_form',
        utm_term: 'electric suv pune',
        gclid: 'EAIaIQobChMI-Live-9911',
        _hp: '',
        _formLoadedAt: nowMs - 4500,
        companyId: 'comp_verdant_clinics',
      },
    });
    expect(okRes.httpStatus).toBe(201);
    expect(okRes.processed).toBe(true);
    expect(okRes.capturedLead?.companyId).toBe('comp_apex_motors');
    expect(okRes.capturedLead?.source).toBe('Website');
    expect(okRes.capturedLead?.utmSource).toBe('google');
    expect(okRes.capturedLead?.utmMedium).toBe('cpc');
    expect(okRes.capturedLead?.utmCampaign).toBe('pune_ev_launch');
    expect(okRes.capturedLead?.utmContent).toBe('hero_form');
    expect(okRes.capturedLead?.utmTerm).toBe('electric suv pune');
    expect(okRes.capturedLead?.gclid).toBe('EAIaIQobChMI-Live-9911');
    expect(okRes.capturedLead?.consentGiven).toBe(true);
    expect(engine.getSanitizedStatus('comp_apex_motors').connection.status).toBe('connected');

    // Immediate duplicate burst skipped idempotently
    const dupBurst = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '203.0.113.12',
      origin: 'https://www.apexmotors.in',
      nowMs: nowMs + 5000,
      payload: {
        name: 'Aarav Mehta',
        phone: '+91 98220 55443',
        email: 'aarav.mehta@example.in',
        consent: true,
      },
    });
    expect(dupBurst.httpStatus).toBe(200);
    expect(dupBurst.duplicateSkipped).toBe(true);
    expect(dupBurst.processed).toBe(false);

    // Event logs redact customer PII
    const logsStr = JSON.stringify(engine.getSanitizedStatus('comp_apex_motors').events);
    expect(logsStr).not.toContain('aarav.mehta@example.in');
    expect(logsStr).not.toContain('9822055443');
  });

  it('blocks honeypot, fast-bot timing, script injection (422) and enforces sliding-window IP rate limit (429)', async () => {
    const rr = new RoundRobinCoordinator();
    const engine = new WebsiteLeadCaptureEngine({ coordinator: rr });
    const prov = engine.provisionOrRotateToken('comp_verdant_clinics');

    // 1. Honeypot filled -> 422
    const hpRes = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '198.51.100.1',
      payload: {
        name: 'Bot User',
        phone: '+91 98220 00001',
        _hp: 'http://spam-site.example',
      },
    });
    expect(hpRes.httpStatus).toBe(422);
    expect(hpRes.spamBlocked).toBe(true);

    // 2. Submitted faster than 800ms after render -> 422
    const now = Date.now();
    const fastRes = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '198.51.100.2',
      nowMs: now,
      payload: {
        name: 'Fast Bot',
        phone: '+91 98220 00002',
        _formLoadedAt: now - 150,
      },
    });
    expect(fastRes.httpStatus).toBe(422);
    expect(fastRes.spamBlocked).toBe(true);

    // 3. Script injection in message -> 422
    const xssRes = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '198.51.100.3',
      payload: {
        name: 'Script Attacker',
        phone: '+91 98220 00003',
        message: '<script>alert(1)</script>',
      },
    });
    expect(xssRes.httpStatus).toBe(422);
    expect(xssRes.spamBlocked).toBe(true);

    // 4. Sliding-window per-IP rate limit (10/min -> 11th returns 429 + retryAfterSeconds)
    const rateIp = '198.51.100.99';
    const t0 = Date.now();
    for (let i = 0; i < 10; i++) {
      const r = await engine.processPublicSubmission({
        formToken: prov.formToken,
        clientIp: rateIp,
        nowMs: t0 + i * 100,
        payload: {
          name: `Valid Lead ${i}`,
          phone: `+91 98220 100${String(i).padStart(2, '0')}`,
        },
      });
      expect(r.httpStatus).toBe(201);
    }

    const blocked = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: rateIp,
      nowMs: t0 + 2000,
      payload: {
        name: 'Over Limit Lead',
        phone: '+91 98220 10099',
      },
    });
    expect(blocked.httpStatus).toBe(429);
    expect(blocked.rateLimited).toBe(true);
    expect((blocked.retryAfterSeconds || 0) > 0).toBe(true);
  });
});

describe('Neonage CRM — Stage 8: Concurrency-Safe Round-Robin & PII Log Sanitization', () => {
  it('distributes 20 concurrent lead ingestions strictly evenly across 3 active executives with zero race conditions', async () => {
    const rr = new RoundRobinCoordinator();
    const gEngine = new GoogleAdsLeadEngine(rr);
    const wEngine = new WebsiteLeadCaptureEngine({ coordinator: rr });

    const gProv = gEngine.provisionOrRotateKey('comp_apex_motors');
    const wProv = wEngine.provisionOrRotateToken('comp_apex_motors');

    const roster = [
      { uid: 'uid_rep_1', displayName: 'Rep One' },
      { uid: 'uid_rep_2', displayName: 'Rep Two' },
      { uid: 'uid_rep_3', displayName: 'Rep Three' },
    ];

    gEngine.updateConfig('comp_apex_motors', {
      assignmentMode: 'automatic',
      automaticStrategy: 'round_robin',
      roundRobinMembers: roster,
    });
    wEngine.updateConfig('comp_apex_motors', {
      assignmentMode: 'automatic',
      automaticStrategy: 'round_robin',
      roundRobinMembers: roster,
    });

    // Fire 10 Google Ads webhooks + 10 Website submissions simultaneously via Promise.all
    const tasks = [
      ...Array.from({ length: 10 }, (_, idx) =>
        gEngine.processWebhookDelivery({
          endpointId: gProv.endpointId,
          payload: {
            lead_id: `rr_gads_${idx}`,
            google_key: gProv.webhookKey,
            user_column_data: [
              { column_id: 'FULL_NAME', string_value: `Google Lead ${idx}` },
              { column_id: 'PHONE_NUMBER', string_value: `+91 98221 000${String(idx).padStart(2, '0')}` },
            ],
          },
        })
      ),
      ...Array.from({ length: 10 }, (_, idx) =>
        wEngine.processPublicSubmission({
          formToken: wProv.formToken,
          clientIp: `192.0.2.${idx + 1}`,
          payload: {
            name: `Website Lead ${idx}`,
            phone: `+91 98222 000${String(idx).padStart(2, '0')}`,
          },
        })
      ),
    ];

    const outcomes = await Promise.all(tasks);
    const counts = new Map<string, number>();
    for (const o of outcomes) {
      expect(o.processed).toBe(true);
      const uid = o.capturedLead?.assignedToUid || '';
      counts.set(uid, (counts.get(uid) || 0) + 1);
    }

    const sortedCounts = Array.from(counts.values()).sort((a, b) => b - a);
    // 20 total leads across 3 executives -> strictly [7, 7, 6]
    expect(sortedCounts).toEqual([7, 7, 6]);
  });

  it('redacts emails, phone numbers, and webhook keys from integration event log messages', () => {
    const raw =
      'Lead failed for priya@company.in phone +91 98220-61409 using ngads_secret1234567890abcdef token=EAAG_secret';
    const clean = sanitizeServerLogMessage(raw);
    expect(clean).not.toContain('priya@company.in');
    expect(clean).not.toContain('98220-61409');
    expect(clean).not.toContain('ngads_secret1234567890abcdef');
    expect(clean).not.toContain('EAAG_secret');
  });
});
