import { describe, expect, it } from 'vitest';
import {
  applyMetaFieldMapping,
  buildMetaOAuthAuthorizationUrl,
  computeAppSecretProof,
  decryptSecret,
  DEFAULT_META_FIELD_MAPPING,
  encryptSecret,
  getMetaServerEnvStatus,
  MetaLeadAdsEngine,
  signMetaWebhookBody,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
  type MetaGraphLeadDetails,
} from './metaLeadAds.ts';

const TEST_APP_SECRET = 'test_meta_app_secret_9876543210';

function makeSignedLeadgenWebhook(params: {
  pageId: string;
  leadgenId: string;
  formId?: string;
  adId?: string;
  spoofedCompanyId?: string;
  secret?: string;
}) {
  const payload: Record<string, unknown> = {
    object: 'page',
    ...(params.spoofedCompanyId
      ? { companyId: params.spoofedCompanyId, tenantId: params.spoofedCompanyId }
      : {}),
    entry: [
      {
        id: params.pageId,
        time: Math.floor(Date.now() / 1000),
        changes: [
          {
            field: 'leadgen',
            value: {
              leadgen_id: params.leadgenId,
              page_id: params.pageId,
              form_id: params.formId || 'form_101',
              ad_id: params.adId || 'ad_202',
              created_time: Math.floor(Date.now() / 1000),
            },
          },
        ],
      },
    ],
  };
  const rawBody = JSON.stringify(payload);
  const signatureHeader = signMetaWebhookBody(rawBody, params.secret || TEST_APP_SECRET);
  return { rawBody, signatureHeader };
}

describe('Neonage CRM — Stage 7 Official Meta Lead Ads Engine & Security Verification', () => {
  it('verifies Meta webhook GET challenge strictly with timing-safe token comparison', () => {
    const ok = verifyMetaWebhookChallenge('subscribe', 'secret_verify_tok', '991122', 'secret_verify_tok');
    expect(ok).toEqual({ valid: true, statusCode: 200, challenge: '991122' });

    const wrongToken = verifyMetaWebhookChallenge('subscribe', 'wrong_tok', '991122', 'secret_verify_tok');
    expect(wrongToken.valid).toBe(false);
    expect(wrongToken.statusCode).toBe(403);

    const missingEnv = verifyMetaWebhookChallenge('subscribe', 'any', '991122', '');
    expect(missingEnv.valid).toBe(false);
    expect(missingEnv.statusCode).toBe(503);

    const badMode = verifyMetaWebhookChallenge('unsubscribe', 'secret_verify_tok', '991122', 'secret_verify_tok');
    expect(badMode.valid).toBe(false);
    expect(badMode.statusCode).toBe(400);
  });

  it('signs and verifies X-Hub-Signature-256 HMAC signatures and rejects tampered payloads', () => {
    const body = JSON.stringify({ object: 'page', entry: [{ id: '123456' }] });
    const sig = signMetaWebhookBody(body, TEST_APP_SECRET);
    expect(sig.startsWith('sha256=')).toBe(true);
    expect(verifyMetaWebhookSignature(body, sig, TEST_APP_SECRET)).toBe(true);

    // Tampered body must fail
    const tamperedBody = JSON.stringify({ object: 'page', entry: [{ id: '999999' }] });
    expect(verifyMetaWebhookSignature(tamperedBody, sig, TEST_APP_SECRET)).toBe(false);

    // Forged or missing signature must fail
    expect(verifyMetaWebhookSignature(body, undefined, TEST_APP_SECRET)).toBe(false);
    expect(verifyMetaWebhookSignature(body, 'sha256=deadbeef', TEST_APP_SECRET)).toBe(false);
    expect(computeAppSecretProof('tok_123', TEST_APP_SECRET)).toMatch(/^[a-f0-9]{64}$/);
  });

  it('encrypts and decrypts OAuth tokens using AES-256-GCM and never leaks tokens in sanitized tenant status', () => {
    const rawUserToken = 'EAAG_SECRET_USER_ACCESS_TOKEN_DO_NOT_LEAK';
    const rawPageToken = 'EAAG_SECRET_PAGE_ACCESS_TOKEN_DO_NOT_LEAK';

    const ciphertext = encryptSecret(rawUserToken);
    expect(ciphertext.startsWith('v1:')).toBe(true);
    expect(ciphertext).not.toContain(rawUserToken);
    expect(decryptSecret(ciphertext)).toBe(rawUserToken);
    expect(() => decryptSecret('invalid-payload')).toThrow();

    const engine = new MetaLeadAdsEngine();
    engine.saveOAuthConnection({
      companyId: 'comp_apex_motors',
      userId: 'meta_usr_1',
      userName: 'Vikram Deshmukh',
      userAccessToken: rawUserToken,
      expiresInSeconds: 5184000,
      pages: [
        {
          id: '100200300400',
          name: 'Apex Motors Pune',
          category: 'Car Dealership',
          accessToken: rawPageToken,
          instagramUsername: 'apexmotors_pune',
        },
      ],
    });

    const sanitized = engine.getSanitizedTenantStatus('comp_apex_motors');
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain(rawUserToken);
    expect(serialized).not.toContain(rawPageToken);
    expect(serialized).not.toContain('encryptedUserAccessToken');
    expect(serialized).not.toContain('encryptedPageAccessToken');
    expect(sanitized.connection.isLiveConnected).toBe(true);
    expect(sanitized.availablePages).toHaveLength(1);
    expect(sanitized.availablePages[0].instagramUsername).toBe('apexmotors_pune');
  });

  it('builds official Facebook Login OAuth URL with required Lead Ads scopes and validates one-time CSRF state', () => {
    const engine = new MetaLeadAdsEngine();
    const state = engine.createOAuthState(
      'comp_apex_motors',
      'uid_admin_1',
      'https://app.example.run.app/api/integrations/meta/oauth/callback'
    );
    const url = buildMetaOAuthAuthorizationUrl({
      appId: '1234567890',
      redirectUri: 'https://app.example.run.app/api/integrations/meta/oauth/callback',
      state,
    });

    expect(url).toContain('https://www.facebook.com/');
    expect(url).toContain('/dialog/oauth?');
    expect(url).toContain('leads_retrieval');
    expect(url).toContain('pages_manage_metadata');
    expect(url).toContain(`state=${state}`);

    const consumed = engine.consumeOAuthState(state);
    expect(consumed?.companyId).toBe('comp_apex_motors');
    // One-time state cannot be replayed
    expect(engine.consumeOAuthState(state)).toBeNull();
  });

  it('enforces strict tenant isolation: ignores external webhook companyId and prevents cross-tenant Page hijacking', async () => {
    const engine = new MetaLeadAdsEngine();
    engine.saveOAuthConnection({
      companyId: 'comp_apex_motors',
      userId: 'usr_a',
      userName: 'Apex Admin',
      userAccessToken: 'tok_a',
      expiresInSeconds: 3600,
      pages: [{ id: '111122223333', name: 'Apex Page', accessToken: 'ptok_a' }],
    });
    expect(
      engine.bindPageToCompany({
        companyId: 'comp_apex_motors',
        pageId: '111122223333',
        pageName: 'Apex Page',
        webhookSubscribed: true,
      }).ok
    ).toBe(true);

    // Company B cannot claim a Page already bound to Company A
    const hijack = engine.bindPageToCompany({
      companyId: 'comp_verdant_clinics',
      pageId: '111122223333',
      pageName: 'Apex Page',
      webhookSubscribed: true,
    });
    expect(hijack.ok).toBe(false);

    // Webhook referencing unmapped Page ID with spoofed companyId must be rejected
    const { rawBody, signatureHeader } = makeSignedLeadgenWebhook({
      pageId: '999988887777',
      leadgenId: 'lg_spoofed_1',
      spoofedCompanyId: 'comp_apex_motors',
    });
    const unmappedOutcome = await engine.processWebhookDelivery({
      rawBody,
      signatureHeader,
      appSecret: TEST_APP_SECRET,
      isSynthetic: false,
    });
    expect(unmappedOutcome.processedCount).toBe(0);
    expect(unmappedOutcome.failedCount).toBe(1);
    expect(unmappedOutcome.events[0].errorCode).toBe('UNMAPPED_PAGE');

    // Webhook for Apex's bound Page with spoofed companyId='comp_verdant_clinics' MUST still route strictly to Apex!
    const { rawBody: body2, signatureHeader: sig2 } = makeSignedLeadgenWebhook({
      pageId: '111122223333',
      leadgenId: 'lg_apex_real_1',
      spoofedCompanyId: 'comp_verdant_clinics',
    });
    const routedOutcome = await engine.processWebhookDelivery({
      rawBody: body2,
      signatureHeader: sig2,
      appSecret: TEST_APP_SECRET,
      isSynthetic: false,
      leadFetcher: async () => ({
        ok: true,
        transient: false,
        errorCode: '',
        errorMessage: '',
        lead: {
          id: 'lg_apex_real_1',
          platform: 'fb',
          campaign_id: 'cmp_55',
          campaign_name: 'Monsoon SUV Launch',
          ad_id: 'ad_77',
          ad_name: 'SUV Instant Ad',
          form_id: 'form_101',
          field_data: [
            { name: 'full_name', values: ['Sneha Deshmukh'] },
            { name: 'phone_number', values: ['098220-77123'] },
            { name: 'email', values: ['SNEHA@EXAMPLE.IN'] },
            { name: 'city', values: ['Pune'] },
          ],
        },
      }),
    });
    expect(routedOutcome.processedCount).toBe(1);
    expect(routedOutcome.capturedLeads[0].companyId).toBe('comp_apex_motors');
    expect(routedOutcome.capturedLeads[0].phoneNormalized).toBe('9822077123');
    expect(routedOutcome.capturedLeads[0].phone).toBe('+91 98220 77123');
    expect(routedOutcome.capturedLeads[0].email).toBe('sneha@example.in');
    expect(routedOutcome.capturedLeads[0].campaignName).toBe('Monsoon SUV Launch');
    expect(routedOutcome.capturedLeads[0].platform).toBe('facebook');
  });

  it('supports custom field mapping, round-robin & manual assignment, idempotent duplicate leadgen_id skipping, and transient retry recovery', async () => {
    const mapped = applyMetaFieldMapping(
      [
        { name: 'buyer_name', values: ['Rohan Patil'] },
        { name: 'whatsapp_num', values: ['+91 98450-11223'] },
        { name: 'work_email', values: ['Rohan@Clinic.IN'] },
        { name: 'car_model', values: ['Electric SUV'] },
        { name: 'budget_bracket', values: ['20-25L'] },
      ],
      {
        ...DEFAULT_META_FIELD_MAPPING,
        fullName: 'buyer_name',
        phone: 'whatsapp_num',
        productInterest: 'car_model',
      }
    );
    expect(mapped.fullName).toBe('Rohan Patil');
    expect(mapped.phone).toBe('+91 98450 11223');
    expect(mapped.email).toBe('rohan@clinic.in');
    expect(mapped.productInterest).toBe('Electric SUV');
    expect(mapped.notesSummary).toContain('budget bracket: 20-25L');

    const engine = new MetaLeadAdsEngine();
    engine.saveOAuthConnection({
      companyId: 'comp_apex_motors',
      userId: 'usr_a',
      userName: 'Apex Admin',
      userAccessToken: 'tok_a',
      expiresInSeconds: 3600,
      pages: [{ id: '444555666', name: 'Apex Page', accessToken: 'ptok_a' }],
    });
    engine.bindPageToCompany({
      companyId: 'comp_apex_motors',
      pageId: '444555666',
      pageName: 'Apex Page',
      webhookSubscribed: true,
    });

    // Configure Round-Robin across 2 sales executives
    engine.updateRoutingConfig('comp_apex_motors', {
      assignmentMode: 'automatic',
      automaticStrategy: 'round_robin',
      roundRobinMembers: [
        { uid: 'exec_ananya', displayName: 'Ananya Patil' },
        { uid: 'exec_siddharth', displayName: 'Siddharth Joshi' },
      ],
    });

    const makeFetcher = (lead: MetaGraphLeadDetails) => async () => ({
      ok: true,
      transient: false,
      errorCode: '',
      errorMessage: '',
      lead,
    });

    // Lead 1 -> Ananya
    const w1 = makeSignedLeadgenWebhook({ pageId: '444555666', leadgenId: 'lg_rr_1' });
    const o1 = await engine.processWebhookDelivery({
      rawBody: w1.rawBody,
      signatureHeader: w1.signatureHeader,
      appSecret: TEST_APP_SECRET,
      isSynthetic: false,
      leadFetcher: makeFetcher({
        id: 'lg_rr_1',
        platform: 'ig',
        field_data: [{ name: 'full_name', values: ['Lead One'] }],
      }),
    });
    expect(o1.capturedLeads[0].assignedToUid).toBe('exec_ananya');
    expect(o1.capturedLeads[0].platform).toBe('instagram');

    // Duplicate replay of lg_rr_1 -> skipped idempotently
    const o1Dup = await engine.processWebhookDelivery({
      rawBody: w1.rawBody,
      signatureHeader: w1.signatureHeader,
      appSecret: TEST_APP_SECRET,
      isSynthetic: false,
      leadFetcher: makeFetcher({
        id: 'lg_rr_1',
        platform: 'ig',
        field_data: [{ name: 'full_name', values: ['Lead One'] }],
      }),
    });
    expect(o1Dup.processedCount).toBe(0);
    expect(o1Dup.duplicateCount).toBe(1);

    // Lead 2 -> Siddharth (round-robin rotated!)
    const w2 = makeSignedLeadgenWebhook({ pageId: '444555666', leadgenId: 'lg_rr_2' });
    const o2 = await engine.processWebhookDelivery({
      rawBody: w2.rawBody,
      signatureHeader: w2.signatureHeader,
      appSecret: TEST_APP_SECRET,
      isSynthetic: false,
      leadFetcher: makeFetcher({
        id: 'lg_rr_2',
        platform: 'fb',
        field_data: [{ name: 'full_name', values: ['Lead Two'] }],
      }),
    });
    expect(o2.capturedLeads[0].assignedToUid).toBe('exec_siddharth');

    // Switch to manual mode -> unassigned
    engine.updateRoutingConfig('comp_apex_motors', { assignmentMode: 'manual' });
    const w3 = makeSignedLeadgenWebhook({ pageId: '444555666', leadgenId: 'lg_manual_3' });
    const o3 = await engine.processWebhookDelivery({
      rawBody: w3.rawBody,
      signatureHeader: w3.signatureHeader,
      appSecret: TEST_APP_SECRET,
      isSynthetic: false,
      leadFetcher: makeFetcher({
        id: 'lg_manual_3',
        platform: 'fb',
        field_data: [{ name: 'full_name', values: ['Manual Queue Lead'] }],
      }),
    });
    expect(o3.capturedLeads[0].assignedToUid).toBe('unassigned');

    // Transient failure logs retryable event, then manual retry recovers it cleanly
    let fetchCalls = 0;
    const w4 = makeSignedLeadgenWebhook({ pageId: '444555666', leadgenId: 'lg_retry_4' });
    const o4Fail = await engine.processWebhookDelivery({
      rawBody: w4.rawBody,
      signatureHeader: w4.signatureHeader,
      appSecret: TEST_APP_SECRET,
      isSynthetic: false,
      leadFetcher: async () => {
        fetchCalls++;
        return {
          ok: false,
          transient: true,
          errorCode: 'HTTP_429',
          errorMessage: 'Meta rate limit reached',
        };
      },
    });
    expect(fetchCalls).toBe(3); // Automatic 3-attempt transient retry
    expect(o4Fail.failedCount).toBe(1);
    const failedEventId = o4Fail.events[0].id;
    expect(o4Fail.events[0].status).toBe('failed');

    const retryRes = await engine.retryFailedEvent({
      companyId: 'comp_apex_motors',
      eventId: failedEventId,
      appSecret: TEST_APP_SECRET,
      leadFetcher: makeFetcher({
        id: 'lg_retry_4',
        platform: 'fb',
        field_data: [{ name: 'full_name', values: ['Recovered Lead'] }],
      }),
    });
    expect(retryRes.ok).toBe(true);
    expect(retryRes.capturedLead?.fullName).toBe('Recovered Lead');
    expect(retryRes.event?.status).toBe('resolved');
  });

  it('honestly reports Setup Required when Meta server secrets are missing and never fakes a live connection', () => {
    const prevId = process.env.META_APP_ID;
    const prevSecret = process.env.META_APP_SECRET;
    const prevVerify = process.env.META_WEBHOOK_VERIFY_TOKEN;
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
    delete process.env.META_WEBHOOK_VERIFY_TOKEN;

    try {
      const env = getMetaServerEnvStatus();
      expect(env.configured).toBe(false);
      expect(env.missingSecrets).toEqual([
        'META_APP_ID',
        'META_APP_SECRET',
        'META_WEBHOOK_VERIFY_TOKEN',
      ]);

      const engine = new MetaLeadAdsEngine();
      const status = engine.getSanitizedTenantStatus('comp_apex_motors');
      expect(status.connection.status).toBe('setup_required');
      expect(status.connection.isLiveConnected).toBe(false);
    } finally {
      if (prevId !== undefined) process.env.META_APP_ID = prevId;
      if (prevSecret !== undefined) process.env.META_APP_SECRET = prevSecret;
      if (prevVerify !== undefined) process.env.META_WEBHOOK_VERIFY_TOKEN = prevVerify;
    }
  });
});
