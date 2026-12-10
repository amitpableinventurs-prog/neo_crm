import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  evaluateTenantAccess,
  ID_PATTERN,
  sanitizeCsvValue,
  type VerifiedActorContext,
} from './tenantGuard.ts';
import {
  SlidingWindowRateLimiter,
  createRateLimitMiddleware,
} from './rateLimiter.ts';
import {
  MetaLeadAdsEngine,
  signMetaWebhookBody,
} from './metaLeadAds.ts';
import {
  GoogleAdsLeadEngine,
  RoundRobinCoordinator,
  WebsiteLeadCaptureEngine,
} from './leadIngestion.ts';
import { isSandboxToolsEnabled } from '../src/lib/runtimeEnv.ts';

function makeActor(overrides: Partial<VerifiedActorContext> = {}): VerifiedActorContext {
  return {
    uid: 'uid_alpha_exec',
    email: 'rep@alpha.example',
    emailVerified: true,
    isSuperAdmin: false,
    membership: {
      uid: 'uid_alpha_exec',
      email: 'rep@alpha.example',
      displayName: 'Alpha Rep',
      companyId: 'comp_alpha',
      role: 'sales_executive',
      status: 'active',
    },
    company: {
      id: 'comp_alpha',
      name: 'Alpha Motors',
      status: 'active',
      subscriptionStatus: 'active',
      industry: 'Automotive',
      city: 'Pune',
      brandPrimaryColor: '#142A48',
      brandAccentColor: '#D4AF37',
      maxUsers: 25,
      activeUserCount: 3,
      leadCount: 10,
      pipelineStages: ['New Lead', 'Contacted', 'Converted', 'Lost'],
    },
    ...overrides,
  };
}

describe('Security Audit — Adversarial Cross-Tenant, RBAC & Privilege Escalation Tests', () => {
  it('blocks malicious path traversal and encoded company IDs in tenant guards', () => {
    const admin = makeActor({
      membership: {
        uid: 'uid_alpha_admin',
        email: 'admin@alpha.example',
        displayName: 'Alpha Admin',
        companyId: 'comp_alpha',
        role: 'client_admin',
        status: 'active',
      },
    });

    const maliciousTargets = [
      '../companies/comp_beta',
      'comp_alpha/../comp_beta',
      '%2e%2e%2fcomp_beta',
      'comp_beta/leads/lead_1',
      'comp_beta?bypass=true',
      'comp_beta#admin',
      '',
      '   ',
    ];

    for (const target of maliciousTargets) {
      expect(ID_PATTERN.test(target)).toBe(false);
      const decision = evaluateTenantAccess(admin, target, 'leads');
      expect(decision.allowed).toBe(false);
      expect(decision.statusCode).toBeGreaterThanOrEqual(400);
    }
  });

  it('blocks cross-tenant access when a verified user supplies another company ID', () => {
    const alphaAdmin = makeActor({
      membership: {
        uid: 'uid_alpha_admin',
        email: 'admin@alpha.example',
        displayName: 'Alpha Admin',
        companyId: 'comp_alpha',
        role: 'client_admin',
        status: 'active',
      },
    });

    for (const resource of ['leads', 'export', 'company_settings', 'team'] as const) {
      const decision = evaluateTenantAccess(alphaAdmin, 'comp_beta', resource);
      expect(decision.allowed).toBe(false);
      expect(decision.statusCode).toBe(403);
    }
  });

  it('blocks Super Admin from reading or exporting tenant customer leads by default', () => {
    const superAdmin = makeActor({
      uid: 'uid_super',
      email: 'amit.port@gmail.com',
      isSuperAdmin: true,
      membership: null,
      company: null,
    });

    expect(evaluateTenantAccess(superAdmin, 'comp_alpha', 'leads').allowed).toBe(false);
    expect(evaluateTenantAccess(superAdmin, 'comp_alpha', 'export').allowed).toBe(false);
    expect(evaluateTenantAccess(superAdmin, 'comp_alpha', 'interactions').allowed).toBe(false);
  });

  it('prevents vertical privilege escalation from sales_executive and sales_manager to client_admin', () => {
    const exec = makeActor();
    const manager = makeActor({
      uid: 'uid_alpha_mgr',
      membership: {
        uid: 'uid_alpha_mgr',
        email: 'mgr@alpha.example',
        displayName: 'Alpha Manager',
        companyId: 'comp_alpha',
        role: 'sales_manager',
        status: 'active',
      },
    });

    expect(evaluateTenantAccess(exec, 'comp_alpha', 'company_settings').allowed).toBe(false);
    expect(evaluateTenantAccess(exec, 'comp_alpha', 'company_settings').statusCode).toBe(403);
    expect(evaluateTenantAccess(manager, 'comp_alpha', 'company_settings').allowed).toBe(false);
    expect(evaluateTenantAccess(manager, 'comp_alpha', 'company_settings').statusCode).toBe(403);
  });

  it('blocks unverified emails, deactivated users, suspended companies, and expired subscriptions', () => {
    const unverified = makeActor({ emailVerified: false });
    expect(evaluateTenantAccess(unverified, 'comp_alpha', 'leads').statusCode).toBe(401);

    const inactiveMember = makeActor({
      membership: {
        uid: 'uid_alpha_exec',
        email: 'rep@alpha.example',
        displayName: 'Alpha Rep',
        companyId: 'comp_alpha',
        role: 'sales_executive',
        status: 'inactive',
      },
    });
    expect(evaluateTenantAccess(inactiveMember, 'comp_alpha', 'leads').statusCode).toBe(403);

    const baseCompany = makeActor().company!;
    const suspendedAdmin = makeActor({
      membership: {
        uid: 'uid_alpha_admin',
        email: 'admin@alpha.example',
        displayName: 'Alpha Admin',
        companyId: 'comp_alpha',
        role: 'client_admin',
        status: 'active',
      },
      company: {
        ...baseCompany,
        status: 'suspended',
        subscriptionStatus: 'suspended',
      },
    });
    expect(evaluateTenantAccess(suspendedAdmin, 'comp_alpha', 'leads').allowed).toBe(false);
    expect(evaluateTenantAccess(suspendedAdmin, 'comp_alpha', 'company_settings').allowed).toBe(false);
    // Preserved read-only export portal remains available strictly to the company's Client Admin
    expect(evaluateTenantAccess(suspendedAdmin, 'comp_alpha', 'export').allowed).toBe(true);

    const expiredExec = makeActor({
      company: {
        ...baseCompany,
        status: 'active',
        subscriptionStatus: 'expired',
      },
    });
    expect(evaluateTenantAccess(expiredExec, 'comp_alpha', 'leads').allowed).toBe(false);
    expect(evaluateTenantAccess(expiredExec, 'comp_alpha', 'export').allowed).toBe(false);
  });

  it('neutralizes CSV spreadsheet formula injection payloads', () => {
    expect(sanitizeCsvValue('=CMD|" /C calc"!A0')).toBe('"\'=CMD|"" /C calc""!A0"');
    expect(sanitizeCsvValue("+2+5+cmd|' /C calc'!A0")).toBe("'+2+5+cmd|' /C calc'!A0");
    expect(sanitizeCsvValue('-1+1')).toBe("'-1+1");
    expect(sanitizeCsvValue('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvValue('Regular Customer')).toBe('Regular Customer');
  });
});

describe('Security Audit — Sliding-Window Rate Limiter & Memory Bounds', () => {
  it('blocks burst traffic with retryAfterSeconds and resets cleanly after window expires', () => {
    const limiter = new SlidingWindowRateLimiter({
      windowMs: 10_000,
      maxRequests: 3,
      maxTrackedKeys: 100,
    });

    expect(limiter.check('ip_1', 1000).allowed).toBe(true);
    expect(limiter.check('ip_1', 2000).allowed).toBe(true);
    expect(limiter.check('ip_1', 3000).allowed).toBe(true);

    const blocked = limiter.check('ip_1', 4000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(7);

    // After sliding window passes oldest timestamp (1000 + 10000 = 11000)
    const recovered = limiter.check('ip_1', 11_500);
    expect(recovered.allowed).toBe(true);
  });

  it('bounds tracked IP buckets so random-IP flood attacks cannot exhaust memory', () => {
    const limiter = new SlidingWindowRateLimiter({
      windowMs: 60_000,
      maxRequests: 10,
      maxTrackedKeys: 100,
    });

    for (let i = 0; i < 350; i++) {
      limiter.check(`flood_ip_${i}`, 10_000 + i);
    }
    expect(limiter.size()).toBeLessThanOrEqual(100);
  });

  it('Express rate-limit middleware responds HTTP 429 with Retry-After header when exceeded', () => {
    const middleware = createRateLimitMiddleware({
      windowMs: 60_000,
      maxRequests: 2,
      keyPrefix: 'test_mw',
    });

    let nextCalls = 0;
    let lastStatus = 200;
    const headers: Record<string, string> = {};
    let lastJson: unknown = null;

    const req = { ip: '203.0.113.42', socket: { remoteAddress: '203.0.113.42' } } as never;
    const res = {
      setHeader(name: string, value: string) {
        headers[name] = value;
      },
      status(code: number) {
        lastStatus = code;
        return this;
      },
      json(body: unknown) {
        lastJson = body;
        return this;
      },
    } as never;

    middleware(req, res, () => {
      nextCalls++;
    });
    middleware(req, res, () => {
      nextCalls++;
    });
    middleware(req, res, () => {
      nextCalls++;
    });

    expect(nextCalls).toBe(2);
    expect(lastStatus).toBe(429);
    expect(Number(headers['Retry-After'])).toBeGreaterThanOrEqual(1);
    expect((lastJson as { error?: string })?.error).toContain('Too many requests');
  });
});

describe('Security Audit — Webhook Spoofing & Cross-Tenant Injection Probes', () => {
  it('rejects Meta webhook with forged signature and ignores spoofed companyId in payload', async () => {
    const engine = new MetaLeadAdsEngine();
    const secret = 'test_meta_app_secret_12345';
    engine.saveOAuthConnection({
      companyId: 'comp_alpha',
      userId: 'meta_u1',
      userName: 'Alpha Meta Admin',
      userAccessToken: 'test_user_token_alpha',
      expiresInSeconds: 3600,
      pages: [
        {
          id: 'page_alpha_1',
          name: 'Alpha Page',
          accessToken: 'test_page_token_alpha',
        },
      ],
    });
    engine.bindPageToCompany({
      companyId: 'comp_alpha',
      pageId: 'page_alpha_1',
      pageName: 'Alpha Page',
      webhookSubscribed: true,
    });

    const payload = JSON.stringify({
      object: 'page',
      companyId: 'comp_beta',
      tenantId: 'comp_beta',
      entry: [
        {
          id: 'page_alpha_1',
          changes: [{ field: 'leadgen', value: { leadgen_id: 'lg_1', page_id: 'page_alpha_1' } }],
        },
      ],
    });

    const forgedRes = await engine.processWebhookDelivery({
      rawBody: payload,
      signatureHeader: 'sha256=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      appSecret: secret,
      isSynthetic: false,
    });
    expect(forgedRes.httpStatus).toBe(401);
    expect(forgedRes.accepted).toBe(false);

    const validSig = signMetaWebhookBody(payload, secret);
    const validRes = await engine.processWebhookDelivery({
      rawBody: payload,
      signatureHeader: validSig,
      appSecret: secret,
      isSynthetic: false,
      leadFetcher: async () => ({
        ok: true,
        transient: false,
        errorCode: '',
        errorMessage: '',
        lead: {
          id: 'lg_1',
          field_data: [
            { name: 'full_name', values: ['Riya Sharma'] },
            { name: 'phone_number', values: ['+919876543210'] },
          ],
        },
      }),
    });

    expect(validRes.accepted).toBe(true);
    expect(validRes.capturedLeads).toHaveLength(1);
    // Must route strictly to bound tenant comp_alpha, NEVER spoofed comp_beta!
    expect(validRes.capturedLeads[0].companyId).toBe('comp_alpha');
  });

  it('rejects Google Ads webhook with invalid google_key and ignores spoofed companyId', async () => {
    const engine = new GoogleAdsLeadEngine(new RoundRobinCoordinator());
    const provisioned = engine.provisionOrRotateKey('comp_alpha');

    const badKey = await engine.processWebhookDelivery({
      endpointId: provisioned.endpointId,
      payload: {
        lead_id: 'g_attack_1',
        google_key: 'wrong_key',
        companyId: 'comp_beta',
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Test Lead' },
          { column_id: 'PHONE_NUMBER', string_value: '+919822112233' },
        ],
      },
    });
    expect(badKey.httpStatus).toBe(401);
    expect(badKey.accepted).toBe(false);

    const valid = await engine.processWebhookDelivery({
      endpointId: provisioned.endpointId,
      payload: {
        lead_id: 'g_valid_1',
        google_key: provisioned.webhookKey,
        companyId: 'comp_beta', // Malicious spoof attempt
        user_column_data: [
          { column_id: 'FULL_NAME', string_value: 'Nikhil Rao' },
          { column_id: 'PHONE_NUMBER', string_value: '+919822112233' },
        ],
      },
    });
    expect(valid.httpStatus).toBe(200);
    expect(valid.capturedLead?.companyId).toBe('comp_alpha');
  });

  it('blocks unauthorized CORS origins and honeypot spam on public website lead capture', async () => {
    const engine = new WebsiteLeadCaptureEngine({
      coordinator: new RoundRobinCoordinator(),
      maxPerIpPerMinute: 5,
    });
    const prov = engine.provisionOrRotateToken('comp_alpha', { enable: true });
    engine.updateConfig('comp_alpha', {
      allowedOrigins: ['https://alphamotors.in'],
      honeypotEnabled: true,
    });

    const badOrigin = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '198.51.100.7',
      origin: 'https://evil-phishing.example',
      payload: { name: 'Attacker', phone: '+919811112222', companyId: 'comp_beta' },
    });
    expect(badOrigin.httpStatus).toBe(403);
    expect(badOrigin.processed).toBe(false);

    const honeypot = await engine.processPublicSubmission({
      formToken: prov.formToken,
      clientIp: '198.51.100.8',
      origin: 'https://alphamotors.in',
      payload: {
        name: 'Spam Bot',
        phone: '+919811112223',
        website_url: 'http://spam.example',
      },
    });
    expect(honeypot.spamBlocked).toBe(true);
    expect(honeypot.processed).toBe(false);
  });
});

describe('Security & Cost Audit — Static Repository Invariants', () => {
  const root = process.cwd();

  it('verifies no wildcard postMessage or wildcard .run.app origin trust remains', () => {
    const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
    const metaPanelSrc = fs.readFileSync(
      path.join(root, 'src/components/MetaAdsIntegrationPanel.tsx'),
      'utf8'
    );

    expect(serverSrc).not.toContain("postMessage(msg, '*')");
    expect(serverSrc).toContain("app.set('trust proxy', 1)");
    expect(serverSrc).toContain('Cache-Control');
    expect(metaPanelSrc).not.toContain("endsWith('.run.app')");
  });

  it('verifies hardened storage.rules and firestore.rules defaults', () => {
    const storageRules = fs.readFileSync(path.join(root, 'storage.rules'), 'utf8');
    const firestoreRules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');

    expect(storageRules).toContain('allow read, write: if false;');
    expect(storageRules).toContain('request.resource.size <= 1048576');
    expect(storageRules).toContain("'image/png', 'image/jpeg', 'image/webp'");
    expect(storageRules).toContain('isCompanyAdmin(companyId)');

    expect(firestoreRules).toContain('allow read, write: if false;');
    expect(firestoreRules).toContain('dataRetentionDays');
    expect(firestoreRules).toContain('archivedLeadRetentionDays');
  });

  it('verifies zero Gemini API calls in normal CRM code and masked console error PII', () => {
    const firebaseSrc = fs.readFileSync(path.join(root, 'src/lib/firebase.ts'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
    const crmSrc = fs.readFileSync(path.join(root, 'src/services/crmService.ts'), 'utf8');

    expect(firebaseSrc).toContain('maskEmailForLog');
    expect(firebaseSrc).not.toContain("doc(db, 'test', 'connection')");
    expect(serverSrc).not.toContain('@google/genai');
    expect(crmSrc).not.toContain('@google/genai');
  });

  it('enforces production separation: disables demo seeding, sample leads, QA shortcuts, and synthetic webhook tests in production', () => {
    // 1. Runtime guard unit checks
    expect(isSandboxToolsEnabled({ PROD: true, VITE_ENABLE_SANDBOX_TOOLS: 'true' })).toBe(false);
    expect(isSandboxToolsEnabled({ PROD: true, VITE_ENABLE_SANDBOX_TOOLS: 'false' })).toBe(false);
    expect(isSandboxToolsEnabled({ PROD: false, VITE_ENABLE_SANDBOX_TOOLS: 'false' })).toBe(false);
    expect(isSandboxToolsEnabled({ PROD: false })).toBe(false);
    expect(isSandboxToolsEnabled({ PROD: false, VITE_ENABLE_SANDBOX_TOOLS: 'true' })).toBe(true);

    // 2. Static checks on UI, service, server, and env template
    const settingsSrc = fs.readFileSync(path.join(root, 'src/components/SettingsView.tsx'), 'utf8');
    const dashboardSrc = fs.readFileSync(path.join(root, 'src/components/DashboardView.tsx'), 'utf8');
    const superAdminSrc = fs.readFileSync(
      path.join(root, 'src/components/SuperAdminConsole.tsx'),
      'utf8'
    );
    const crmSrc = fs.readFileSync(path.join(root, 'src/services/crmService.ts'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
    const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');

    expect(settingsSrc).not.toContain('comp_apex_motors');
    expect(settingsSrc).not.toContain('comp_verdant_clinics');
    expect(dashboardSrc).toContain('isSandboxToolsEnabled()');
    expect(superAdminSrc).toContain('isSandboxToolsEnabled()');
    expect(crmSrc).toContain('if (!isSandboxToolsEnabled())');
    expect(serverSrc).toContain('function isSyntheticTestsAllowed()');
    expect(serverSrc).toContain("process.env.ALLOW_SYNTHETIC_TESTS === 'true'");

    // 3. Zero hardcoded production passwords or personal defaults in .env.example
    expect(envExample).not.toMatch(/ADMIN_PASSWORD|SUPER_ADMIN_PASSWORD/i);
    expect(envExample).toContain('BOOTSTRAP_SUPER_ADMIN_EMAIL=""');
    expect(envExample).toContain('ALLOW_SYNTHETIC_TESTS="false"');
    expect(envExample).toContain('VITE_ENABLE_SANDBOX_TOOLS="false"');
  });
});

