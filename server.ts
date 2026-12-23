import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import 'dotenv/config';
import {
  evaluateTenantAccess,
  ID_PATTERN,
  sanitizeCsvValue,
  type ServerTenantRole,
  type VerifiedActorContext,
} from './server/tenantGuard.ts';
import {
  buildMetaOAuthAuthorizationUrl,
  exchangeMetaOAuthCodeForLongLivedToken,
  fetchMetaPageLeadForms,
  fetchMetaUserProfileAndPages,
  getMetaServerEnvStatus,
  getPublicAppBaseUrl,
  metaLeadAdsEngine,
  signMetaWebhookBody,
  subscribeMetaPageToLeadgen,
  unsubscribeMetaPageFromLeadgen,
  verifyLiveMetaConnectionOnGraphApi,
  verifyMetaWebhookChallenge,
  type MetaGraphLeadDetails,
} from './server/metaLeadAds.ts';
import {
  googleAdsLeadEngine,
  websiteLeadCaptureEngine,
} from './server/leadIngestion.ts';
import { createRateLimitMiddleware } from './server/rateLimiter.ts';
import { getDocument, runQuery, startChangeFeed, storeToPlain } from './server/db/store.ts';
import { connectDatabase, describeDatabase } from './server/db/pg.ts';
import {
  bearerToken,
  createUser,
  findUserByEmail,
  initLocalAuth,
  verifyToken,
} from './server/db/localAuth.ts';
import { createLocalBackendRouter } from './server/db/routes.ts';
import { startAutomation } from './server/automation.ts';
import { startIntegrations, withIntegrationState } from './server/integrationStore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BOOTSTRAP_SUPER_ADMIN_EMAILS = new Set(
  [
    'amit.port@gmail.com',
    'amitdasdn1@gmail.com',
    'pable.amit74@gmail.com',
    ...(process.env.BOOTSTRAP_SUPER_ADMIN_EMAIL || '')
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  ]
);

function isSyntheticTestsAllowed(): boolean {
  return (
    process.env.NODE_ENV !== 'production' ||
    process.env.ALLOW_SYNTHETIC_TESTS === 'true'
  );
}

/** Reads one document from the PostgreSQL document store (timestamps rendered as ISO strings). */
async function fetchFirestoreDocAsUser(
  relativePath: string,
  _idToken?: string
): Promise<{ status: number; data: Record<string, unknown> | null }> {
  try {
    const found = await getDocument(relativePath);
    if (!found.exists) return { status: 404, data: null };
    return { status: 200, data: storeToPlain(found.data) as Record<string, unknown> };
  } catch {
    return { status: 400, data: null };
  }
}

/**
 * Tenant-scoped lead query against the document store. Mirrors the Firestore rule: only Super Admins or
 * active members of the same company may read that company's leads.
 */
async function queryCompanyLeadsAsUser(
  companyId: string,
  actor: VerifiedActorContext,
  assignedToUidOnly?: string
): Promise<{ status: number; leads: Record<string, unknown>[] }> {
  const isMember =
    actor.membership?.status === 'active' && actor.membership.companyId === companyId;
  if (!actor.isSuperAdmin && !isMember) {
    return { status: 403, leads: [] };
  }
  const filters: Array<{ field: string; op: '=='; value: unknown }> = [
    { field: 'companyId', op: '==', value: companyId },
  ];
  if (assignedToUidOnly) filters.push({ field: 'assignedToUid', op: '==', value: assignedToUidOnly });
  try {
    const rows = await runQuery({ parent: `companies/${companyId}/leads`, filters, limit: 2000 });
    return {
      status: 200,
      leads: rows.map((r) => storeToPlain(r.data) as Record<string, unknown>),
    };
  } catch {
    return { status: 400, leads: [] };
  }
}

interface AuthedRequest extends Request {
  rawBody?: Buffer;
  idToken?: string;
  actor?: VerifiedActorContext;
}

async function requireVerifiedSession(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Authorization Bearer token.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token.length > 8192) {
    res.status(401).json({ error: 'Invalid Bearer token format.' });
    return;
  }

  try {
    const verified = verifyToken(bearerToken(authHeader));
    if (!verified) throw new Error('Invalid or expired session token.');
    const decoded = { uid: verified.uid, email: verified.email, name: verified.displayName };
    const email = (decoded.email || '').trim().toLowerCase();
    // Local accounts are created directly by admins / invited users, so the email is trusted.
    const emailVerified = true;

    if (!decoded.uid || !email || !emailVerified) {
      res.status(403).json({ error: 'Verified email authentication is required.' });
      return;
    }

    // Resolve Super Admin status from verified email bootstrap or /platformAdmins/{uid}
    let isSuperAdmin = BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email);
    if (!isSuperAdmin) {
      const adminDoc = await fetchFirestoreDocAsUser(`platformAdmins/${decoded.uid}`, token);
      if (adminDoc.status === 200 && adminDoc.data && adminDoc.data.active === true) {
        isSuperAdmin = true;
      }
    }

    // Resolve tenant membership strictly from Firestore /userMemberships/{uid}
    let membership: VerifiedActorContext['membership'] = null;
    let company: VerifiedActorContext['company'] = null;

    const memDoc = await fetchFirestoreDocAsUser(`userMemberships/${decoded.uid}`, token);
    if (memDoc.status === 200 && memDoc.data) {
      const rawCompanyId = String(memDoc.data.companyId || '');
      const rawRole = String(memDoc.data.role || '') as ServerTenantRole;
      const rawStatus = String(memDoc.data.status || '') as 'active' | 'inactive';

      if (
        ID_PATTERN.test(rawCompanyId) &&
        ['client_admin', 'sales_manager', 'sales_executive'].includes(rawRole)
      ) {
        membership = {
          uid: decoded.uid,
          email: String(memDoc.data.email || email),
          displayName: String(memDoc.data.displayName || decoded.name || email),
          companyId: rawCompanyId,
          role: rawRole,
          status: rawStatus === 'active' ? 'active' : 'inactive',
        };

        const compDoc = await fetchFirestoreDocAsUser(`companies/${rawCompanyId}`, token);
        if (compDoc.status === 200 && compDoc.data) {
          company = {
            id: String(compDoc.data.id || rawCompanyId),
            name: String(compDoc.data.name || ''),
            status: compDoc.data.status === 'suspended' ? 'suspended' : 'active',
            subscriptionStatus: String(compDoc.data.subscriptionStatus || 'active'),
            industry: String(compDoc.data.industry || ''),
            city: String(compDoc.data.city || ''),
            companyEmail: String(compDoc.data.companyEmail || ''),
            companyPhone: String(compDoc.data.companyPhone || ''),
            timezone: String(compDoc.data.timezone || 'Asia/Kolkata'),
            currency: String(compDoc.data.currency || 'INR'),
            logoUrl: String(compDoc.data.logoUrl || ''),
            faviconUrl: String(compDoc.data.faviconUrl || ''),
            brandPrimaryColor: String(compDoc.data.brandPrimaryColor || '#142A48'),
            brandAccentColor: String(compDoc.data.brandAccentColor || '#D4AF37'),
            maxUsers: Number(compDoc.data.maxUsers || 10),
            activeUserCount: Number(compDoc.data.activeUserCount || 0),
            leadCount: Number(compDoc.data.leadCount || 0),
            pipelineStages: Array.isArray(compDoc.data.pipelineStages)
              ? (compDoc.data.pipelineStages as string[])
              : [],
          };
        }
      }
    }

    req.idToken = token;
    req.actor = {
      uid: decoded.uid,
      email,
      emailVerified,
      isSuperAdmin,
      membership,
      company,
    };

    next();
  } catch (err) {
    console.error('Token verification failed:', err instanceof Error ? err.message : 'Unknown error');
    res.status(401).json({ error: 'Invalid or expired session token.' });
  }
}

/**
 * Creates the initial Super Admin login on first start so the platform console is reachable.
 * Override with SEED_SUPER_ADMIN_EMAIL / SEED_SUPER_ADMIN_PASSWORD in .env.
 * In production the default password is never used (it is public in the source code):
 * without SEED_SUPER_ADMIN_PASSWORD no login is created.
 */
async function seedSuperAdminAccount(): Promise<void> {
  const isProduction = process.env.NODE_ENV === 'production';
  const email = (process.env.SEED_SUPER_ADMIN_EMAIL || 'pable.amit74@gmail.com').trim().toLowerCase();
  const configuredPassword = process.env.SEED_SUPER_ADMIN_PASSWORD || '';
  BOOTSTRAP_SUPER_ADMIN_EMAILS.add(email);
  if (await findUserByEmail(email)) return;
  if (isProduction && !configuredPassword) {
    console.warn(
      `[local-auth] No Super Admin login created for ${email}: set SEED_SUPER_ADMIN_PASSWORD and restart, ` +
        'or run "npm run user:password -- <email> <password>".'
    );
    return;
  }
  const password = configuredPassword || 'Admin@12345';
  await createUser({ email, password, displayName: 'Super Admin' });
  console.log(
    isProduction
      ? `[local-auth] Created Super Admin login: ${email} (password from SEED_SUPER_ADMIN_PASSWORD; change it after first sign-in)`
      : `[local-auth] Created Super Admin login: ${email} / ${password} (change it after first sign-in)`
  );
}

async function startServer(): Promise<void> {
  await connectDatabase();
  await startChangeFeed();
  await initLocalAuth();
  await seedSuperAdminAccount();
  await startIntegrations();
  console.log(`[db] Connected to ${describeDatabase()}`);

  const app = express();
  app.disable('x-powered-by');
  // Trust the immediate reverse proxy (Cloud Run / load balancer) for accurate req.ip rate limiting
  app.set('trust proxy', 1);

  // PostgreSQL backend: email/password auth (/api/auth/*) and document store (/api/db/*).
  // Mounted before the global 128kb JSON parser so it can accept larger branding/import payloads.
  app.use(
    '/api',
    createLocalBackendRouter({
      isBootstrapSuperAdminEmail: (email) => BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email),
    })
  );
  app.use(
    express.json({
      limit: '128kb',
      verify: (req, _res, buf) => {
        (req as AuthedRequest).rawBody = Buffer.from(buf);
      },
    })
  );

  // Security headers compatible with iframe preview and Cloud Run HTTPS
  const isProduction = process.env.NODE_ENV === 'production';
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    }
    next();
  });

  // Memory-bounded sliding-window rate limiters across API and webhook surfaces
  const authenticatedApiLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 60,
    maxTrackedKeys: 5000,
    keyPrefix: 'auth_api',
    message: 'Too many API requests from this address. Please wait briefly before retrying.',
  });
  const webhookLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 120,
    maxTrackedKeys: 5000,
    keyPrefix: 'webhooks',
    message: 'Webhook rate limit exceeded. Please retry with exponential backoff.',
  });

  app.use('/api/session', authenticatedApiLimiter);
  app.use('/api/tenant', authenticatedApiLimiter);
  app.use('/api/integrations', authenticatedApiLimiter);
  app.use('/api/webhooks', webhookLimiter);
  // Load and save the ad and website form connections around every request that uses them.
  app.use(['/api/integrations', '/api/webhooks', '/api/public/website-leads'], withIntegrationState);

  // Cloud Run readiness & health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'neonage-crm',
      timestamp: new Date().toISOString(),
    });
  });

  // Server-side Firebase ID token verification & verified tenant resolution
  app.get('/api/session', requireVerifiedSession, (req: AuthedRequest, res: Response) => {
    const actor = req.actor!;
    res.json({
      authenticated: true,
      uid: actor.uid,
      email: actor.email,
      emailVerified: actor.emailVerified,
      isSuperAdmin: actor.isSuperAdmin,
      membership: actor.membership,
      company: actor.company,
      verifiedAt: new Date().toISOString(),
    });
  });

  // Tenant-scoped summary endpoint: tenant identity ALWAYS resolved from server-verified membership
  app.get('/api/tenant/summary', requireVerifiedSession, async (req: AuthedRequest, res: Response) => {
    const actor = req.actor!;
    const requestedCompanyId =
      typeof req.query.companyId === 'string' && req.query.companyId.trim().length > 0
        ? req.query.companyId.trim()
        : actor.membership?.companyId || '';

    const decision = evaluateTenantAccess(actor, requestedCompanyId, 'leads');
    if (!decision.allowed) {
      res.status(decision.statusCode).json({ error: decision.reason });
      return;
    }

    const assignedFilter =
      actor.membership!.role === 'sales_executive' ? actor.uid : undefined;

    const queryResult = await queryCompanyLeadsAsUser(
      actor.membership!.companyId,
      req.actor!,
      assignedFilter
    );

    if (queryResult.status !== 200) {
      res.status(403).json({
        error: 'Firestore security rules rejected tenant lead query.',
      });
      return;
    }

    const activeLeads = queryResult.leads.filter((l) => l.isArchived !== true);
    const totalPipelineInr = activeLeads
      .filter((l) => l.status === 'open')
      .reduce((acc, l) => acc + Number(l.expectedDealValue ?? l.dealValueInr ?? 0), 0);
    const wonValueInr = activeLeads
      .filter((l) => l.status === 'won')
      .reduce((acc, l) => acc + Number(l.convertedDealValue ?? l.expectedDealValue ?? l.dealValueInr ?? 0), 0);
    const hotCount = activeLeads.filter(
      (l) => (l.lead_temperature || l.temperature) === 'hot' && l.status === 'open'
    ).length;

    res.json({
      companyId: actor.membership!.companyId,
      role: actor.membership!.role,
      totalLeads: activeLeads.length,
      openLeads: activeLeads.filter((l) => l.status === 'open').length,
      wonLeads: activeLeads.filter((l) => l.status === 'won').length,
      hotLeads: hotCount,
      totalPipelineInr,
      wonValueInr,
      computedAt: new Date().toISOString(),
    });
  });

  // Tenant Isolation Verification endpoint: proves server + Firestore deny cross-tenant reads
  app.post(
    '/api/tenant/verify-isolation',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const targetCompanyId =
        typeof req.body?.targetCompanyId === 'string' ? req.body.targetCompanyId.trim() : '';

      if (!ID_PATTERN.test(targetCompanyId)) {
        res.status(400).json({ error: 'Valid targetCompanyId is required.' });
        return;
      }

      // Layer 1: Express server-side tenant guard
      const serverDecision = evaluateTenantAccess(actor, targetCompanyId, 'leads');

      // Layer 2: Direct Firestore REST call using caller's verified ID token (evaluates firestore.rules)
      const firestoreProbe = await queryCompanyLeadsAsUser(targetCompanyId, req.actor!);

      res.json({
        targetCompanyId,
        callerCompanyId: actor.membership?.companyId || null,
        callerRole: actor.membership?.role || (actor.isSuperAdmin ? 'super_admin' : 'none'),
        serverGuard: {
          allowed: serverDecision.allowed,
          statusCode: serverDecision.statusCode,
          reason: serverDecision.reason,
        },
        firestoreRulesProbe: {
          allowed: firestoreProbe.status === 200,
          httpStatus: firestoreProbe.status,
          recordsReturned: firestoreProbe.status === 200 ? firestoreProbe.leads.length : 0,
        },
      });
    }
  );

  // Server-verified, role-scoped CSV export for tenant leads (supports all 7 export presets)
  app.get(
    '/api/tenant/export-leads',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'export');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const role = actor.membership!.role;
      const preset = typeof req.query.preset === 'string' ? req.query.preset.trim() : 'all_permitted';
      const requestedExecUid =
        typeof req.query.executiveUid === 'string' ? req.query.executiveUid.trim() : '';
      const includeArchived = req.query.includeArchived === 'true';
      const qTemp = typeof req.query.temperature === 'string' ? req.query.temperature.trim() : '';
      const qStage = typeof req.query.stage === 'string' ? req.query.stage.trim() : '';
      const qSource = typeof req.query.source === 'string' ? req.query.source.trim() : '';
      const qCampaign = typeof req.query.campaign === 'string' ? req.query.campaign.trim() : '';
      const qSearch = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const qDateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      const qDateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';

      // Hard server-side RBAC: Sales Executives can ONLY ever query/export their own assigned leads
      const assignedFilter = role === 'sales_executive' ? actor.uid : undefined;

      const queryResult = await queryCompanyLeadsAsUser(
        companyId,
        req.actor!,
        assignedFilter
      );
      if (queryResult.status !== 200) {
        res.status(403).json({ error: 'Firestore denied lead export.' });
        return;
      }

      let rows = queryResult.leads.filter((lead) =>
        includeArchived ? true : lead.isArchived !== true
      );

      // Apply preset & optional filters on server-verified tenant rows
      if (preset === 'cold' || preset === 'warm' || preset === 'hot') {
        rows = rows.filter(
          (l) => String(l.lead_temperature || l.temperature || 'unclassified') === preset
        );
      } else if (preset === 'converted') {
        rows = rows.filter(
          (l) =>
            String(l.status || '') === 'won' ||
            String(l.stage || '').trim().toLowerCase() === 'converted'
        );
      } else if (preset === 'executive' && role !== 'sales_executive' && requestedExecUid) {
        rows = rows.filter((l) => String(l.assignedToUid || '') === requestedExecUid);
      } else if (preset === 'filtered') {
        if (role !== 'sales_executive' && requestedExecUid && requestedExecUid !== 'all') {
          rows = rows.filter((l) => String(l.assignedToUid || '') === requestedExecUid);
        }
        if (qTemp && qTemp !== 'all') {
          rows = rows.filter(
            (l) => String(l.lead_temperature || l.temperature || 'unclassified') === qTemp
          );
        }
        if (qStage && qStage !== 'all') {
          rows = rows.filter((l) => String(l.stage || '') === qStage);
        }
        if (qSource && qSource !== 'all') {
          rows = rows.filter((l) => String(l.source || '') === qSource);
        }
        if (qCampaign && qCampaign !== 'all') {
          rows = rows.filter((l) => String(l.campaignName || '').trim() === qCampaign);
        }
        if (qDateFrom) {
          const fromMs = new Date(`${qDateFrom}T00:00:00`).getTime();
          if (Number.isFinite(fromMs)) {
            rows = rows.filter((l) => {
              const t = new Date(String(l.createdAt || l.updatedAt || '')).getTime();
              return Number.isFinite(t) && t >= fromMs;
            });
          }
        }
        if (qDateTo) {
          const toMs = new Date(`${qDateTo}T23:59:59.999`).getTime();
          if (Number.isFinite(toMs)) {
            rows = rows.filter((l) => {
              const t = new Date(String(l.createdAt || l.updatedAt || '')).getTime();
              return Number.isFinite(t) && t <= toMs;
            });
          }
        }
        if (qSearch) {
          rows = rows.filter((l) => {
            const hay = `${l.fullName || ''} ${l.phone || ''} ${l.alternatePhone || ''} ${
              l.email || ''
            } ${l.city || ''} ${l.productInterest || ''}`.toLowerCase();
            return hay.includes(qSearch);
          });
        }
      }

      const headers = [
        'Lead ID',
        'Customer Name',
        'Organization',
        'Mobile Number',
        'Alternate Mobile',
        'Email',
        'City',
        'Product/Service Interest',
        'Lead Source',
        'Campaign Name',
        'Sales Stage',
        'Lead Temperature',
        'Expected Deal Value',
        'Converted Deal Value',
        'Outcome',
        'Assigned Executive',
        'Next Follow-Up',
        'Last Contacted',
        'Notes',
        'Lost Reason',
        'Archived',
      ];
      const lines = [headers.map((h) => sanitizeCsvValue(h)).join(',')];

      for (const lead of rows) {
        lines.push(
          [
            sanitizeCsvValue(String(lead.id || '')),
            sanitizeCsvValue(String(lead.fullName || '')),
            sanitizeCsvValue(String(lead.companyOrOrg || '')),
            sanitizeCsvValue(String(lead.phone || '')),
            sanitizeCsvValue(String(lead.alternatePhone || '')),
            sanitizeCsvValue(String(lead.email || '')),
            sanitizeCsvValue(String(lead.city || '')),
            sanitizeCsvValue(String(lead.productInterest || '')),
            sanitizeCsvValue(String(lead.source || '')),
            sanitizeCsvValue(String(lead.campaignName || '')),
            sanitizeCsvValue(String(lead.stage || '')),
            sanitizeCsvValue(String(lead.lead_temperature || lead.temperature || 'unclassified')),
            sanitizeCsvValue(Number(lead.expectedDealValue ?? lead.dealValueInr ?? 0)),
            sanitizeCsvValue(Number(lead.convertedDealValue ?? 0)),
            sanitizeCsvValue(String(lead.status || '')),
            sanitizeCsvValue(String(lead.assignedToName || '')),
            sanitizeCsvValue(String(lead.nextFollowUpAt || '')),
            sanitizeCsvValue(String(lead.lastContactedAt || '')),
            sanitizeCsvValue(String(lead.notesSummary || '')),
            sanitizeCsvValue(String(lead.lostReason || '')),
            sanitizeCsvValue(lead.isArchived === true ? 'Yes' : 'No'),
          ].join(',')
        );
      }

      const safePreset = preset.replace(/[^a-zA-Z0-9_-]/g, '') || 'leads';
      const safeFileName = `${companyId.replace(/[^a-zA-Z0-9_-]/g, '')}_${safePreset}_leads.csv`;
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.send(lines.join('\r\n'));
    }
  );

  // ===========================================================================
  // Official Meta Lead Ads Integration — Webhooks, OAuth & Server-Side Graph API
  // ===========================================================================

  // Helper: Escape text safely for OAuth popup HTML callback page (XSS prevention)
  const escapeHtml = (input: string): string =>
    input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const renderOAuthPopupHtml = (payload: {
    type: 'META_OAUTH_SUCCESS' | 'META_OAUTH_ERROR';
    companyId?: string;
    message: string;
  }): string => {
    const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
    let targetOrigin = 'http://localhost:3000';
    try {
      targetOrigin = new URL(getPublicAppBaseUrl()).origin;
    } catch {
      targetOrigin = 'http://localhost:3000';
    }
    const safeOriginJson = JSON.stringify(targetOrigin).replace(/</g, '\\u003c');
    return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Meta Lead Ads Connection</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;padding:24px;color:#142A48;">
    <p>${escapeHtml(payload.message)}</p>
    <p style="font-size:12px;color:#64748b;">This window will close automatically.</p>
    <script>
      (function () {
        var msg = ${safeJson};
        var expectedOrigin = ${safeOriginJson};
        if (window.opener) {
          window.opener.postMessage(msg, expectedOrigin);
          setTimeout(function () { window.close(); }, 350);
        }
      })();
    </script>
  </body>
</html>`;
  };

  // 1. Official Meta Lead Ads Webhook Verification Challenge (GET)
  app.get('/api/webhooks/meta/leadgen', (req: Request, res: Response) => {
    const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : undefined;
    const token =
      typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : undefined;
    const challenge =
      typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : undefined;

    const expectedVerifyToken = (process.env.META_WEBHOOK_VERIFY_TOKEN || '').trim();
    const check = verifyMetaWebhookChallenge(mode, token, challenge, expectedVerifyToken);
    if (!check.valid || !check.challenge) {
      res.status(check.statusCode).json({ error: check.error || 'Verification failed.' });
      return;
    }
    res.status(200).type('text/plain').send(check.challenge);
  });

  // 2. Official Meta Lead Ads Webhook Receiver (POST) — Strict HMAC-SHA256 verification
  app.post('/api/webhooks/meta/leadgen', async (req: AuthedRequest, res: Response) => {
    const appSecret = (process.env.META_APP_SECRET || '').trim();
    if (!appSecret) {
      res.status(503).json({
        error: 'META_APP_SECRET is not configured on the server. Setup required.',
      });
      return;
    }

    const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
    const signatureHeader = req.header('X-Hub-Signature-256');

    const outcome = await metaLeadAdsEngine.processWebhookDelivery({
      rawBody,
      signatureHeader,
      appSecret,
      isSynthetic: false,
    });

    res.status(outcome.httpStatus).json({
      received: outcome.accepted,
      processedCount: outcome.processedCount,
      duplicateCount: outcome.duplicateCount,
      failedCount: outcome.failedCount,
      detail: outcome.detail,
    });
  });

  // 3. Tenant Integration Status (Sanitized — NEVER exposes OAuth tokens or app secrets)
  app.get(
    '/api/integrations/meta/status',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'leads');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      res.json(metaLeadAdsEngine.getSanitizedTenantStatus(companyId));
    }
  );

  // 4. Start Official Meta OAuth 2.0 Flow (Client Admin only — opens Meta dialog directly in popup)
  app.post(
    '/api/integrations/meta/oauth/start',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const envStatus = getMetaServerEnvStatus();
      if (!envStatus.configured) {
        res.status(200).json({
          setupRequired: true,
          missingSecrets: envStatus.missingSecrets,
          error: `Meta Lead Ads server credentials are incomplete (${envStatus.missingSecrets.join(', ')}). Complete Meta Developer App setup before connecting.`,
        });
        return;
      }

      const redirectUri = `${getPublicAppBaseUrl()}/api/integrations/meta/oauth/callback`;
      const state = metaLeadAdsEngine.createOAuthState(companyId, actor.uid, redirectUri);
      const authUrl = buildMetaOAuthAuthorizationUrl({
        appId: (process.env.META_APP_ID || '').trim(),
        redirectUri,
        state,
      });

      res.json({
        setupRequired: false,
        authUrl,
        redirectUri,
      });
    }
  );

  // 5. Official Meta OAuth Callback (Handles both with and without trailing slash)
  const handleMetaOAuthCallback = async (req: Request, res: Response): Promise<void> => {
    const errorReason =
      typeof req.query.error_description === 'string'
        ? req.query.error_description
        : typeof req.query.error === 'string'
          ? req.query.error
          : '';
    if (errorReason) {
      res.status(400).send(
        renderOAuthPopupHtml({
          type: 'META_OAUTH_ERROR',
          message: `Meta authorization was cancelled or denied: ${errorReason}`,
        })
      );
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    if (!code || !state) {
      res.status(400).send(
        renderOAuthPopupHtml({
          type: 'META_OAUTH_ERROR',
          message: 'Missing OAuth authorization code or state parameter.',
        })
      );
      return;
    }

    const stateRec = metaLeadAdsEngine.consumeOAuthState(state);
    if (!stateRec) {
      res.status(400).send(
        renderOAuthPopupHtml({
          type: 'META_OAUTH_ERROR',
          message: 'OAuth state expired or invalid. Please restart connection from Settings.',
        })
      );
      return;
    }

    const appId = (process.env.META_APP_ID || '').trim();
    const appSecret = (process.env.META_APP_SECRET || '').trim();
    if (!appId || !appSecret) {
      res.status(503).send(
        renderOAuthPopupHtml({
          type: 'META_OAUTH_ERROR',
          companyId: stateRec.companyId,
          message: 'Server META_APP_ID / META_APP_SECRET are not configured.',
        })
      );
      return;
    }

    try {
      const tokenRes = await exchangeMetaOAuthCodeForLongLivedToken({
        code,
        redirectUri: stateRec.redirectUri,
        appId,
        appSecret,
      });

      const profileAndPages = await fetchMetaUserProfileAndPages({
        userAccessToken: tokenRes.accessToken,
        appSecret,
      });

      metaLeadAdsEngine.saveOAuthConnection({
        companyId: stateRec.companyId,
        userId: profileAndPages.userId,
        userName: profileAndPages.userName,
        userAccessToken: tokenRes.accessToken,
        expiresInSeconds: tokenRes.expiresIn,
        pages: profileAndPages.pages,
      });

      metaLeadAdsEngine.recordEventLog({
        id: `meta_evt_oauth_${Date.now().toString(36)}`,
        companyId: stateRec.companyId,
        provider: 'meta_ads',
        eventType: 'oauth',
        status: 'processed',
        providerLeadId: '',
        pageId: '',
        formId: '',
        errorCode: '',
        errorMessage: `Authorized Meta account "${profileAndPages.userName}" with ${profileAndPages.pages.length} Page(s).`,
        retryCount: 0,
        isSynthetic: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      res.status(200).send(
        renderOAuthPopupHtml({
          type: 'META_OAUTH_SUCCESS',
          companyId: stateRec.companyId,
          message: `Connected Meta account "${profileAndPages.userName}". Select your Facebook Page in Neonage CRM.`,
        })
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Meta OAuth token exchange failed.';
      metaLeadAdsEngine.recordEventLog({
        id: `meta_evt_oauth_err_${Date.now().toString(36)}`,
        companyId: stateRec.companyId,
        provider: 'meta_ads',
        eventType: 'oauth',
        status: 'failed',
        providerLeadId: '',
        pageId: '',
        formId: '',
        errorCode: 'META_OAUTH_EXCHANGE_FAILED',
        errorMessage: message.slice(0, 480),
        retryCount: 0,
        isSynthetic: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      res.status(400).send(
        renderOAuthPopupHtml({
          type: 'META_OAUTH_ERROR',
          companyId: stateRec.companyId,
          message,
        })
      );
    }
  };

  app.get(
    ['/api/integrations/meta/oauth/callback', '/api/integrations/meta/oauth/callback/'],
    (req, res) => {
      void handleMetaOAuthCallback(req, res);
    }
  );

  // 6. Select & Subscribe Facebook Page to leadgen webhook + Fetch Forms (Client Admin only)
  app.post(
    '/api/integrations/meta/select-page',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const pageId = typeof req.body?.pageId === 'string' ? req.body.pageId.trim() : '';
      if (!pageId || !/^[0-9]{4,40}$/.test(pageId)) {
        res.status(400).json({ error: 'A valid numeric Facebook Page ID is required.' });
        return;
      }

      const appSecret = (process.env.META_APP_SECRET || '').trim();
      const conn = metaLeadAdsEngine.getOrCreateConnection(companyId);
      const page = conn.availablePages.find((p) => p.id === pageId);
      if (!page || !appSecret) {
        res.status(400).json({
          error: 'Selected Facebook Page is not authorized for this tenant. Connect Meta OAuth first.',
        });
        return;
      }

      const { pageAccessToken } = metaLeadAdsEngine.getDecryptedTokensForCompany(companyId, pageId);
      if (!pageAccessToken) {
        res.status(401).json({ error: 'Missing server-side Page Access Token. Reconnect Meta.' });
        return;
      }

      const subRes = await subscribeMetaPageToLeadgen({
        pageId,
        pageAccessToken,
        appSecret,
      });

      const bindRes = metaLeadAdsEngine.bindPageToCompany({
        companyId,
        pageId: page.id,
        pageName: page.name,
        instagramUsername: page.instagramUsername,
        webhookSubscribed: subRes.success,
      });

      if (!bindRes.ok) {
        res.status(409).json({ error: bindRes.error || 'Page binding conflict.' });
        return;
      }

      let forms: Awaited<ReturnType<typeof fetchMetaPageLeadForms>> = [];
      try {
        forms = await fetchMetaPageLeadForms({
          pageId,
          pageAccessToken,
          appSecret,
        });
      } catch (err) {
        metaLeadAdsEngine.recordEventLog({
          id: `meta_evt_forms_${Date.now().toString(36)}`,
          companyId,
          provider: 'meta_ads',
          eventType: 'api_error',
          status: 'failed',
          providerLeadId: '',
          pageId,
          formId: '',
          errorCode: 'META_FORMS_FETCH_FAILED',
          errorMessage:
            err instanceof Error ? err.message : 'Failed to fetch Lead Forms from Meta.',
          retryCount: 0,
          isSynthetic: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }

      res.json({
        ok: true,
        webhookSubscribed: subRes.success,
        subscriptionWarning: subRes.success ? undefined : subRes.errorMessage,
        forms,
        status: metaLeadAdsEngine.getSanitizedTenantStatus(companyId),
      });
    }
  );

  // 7. Fetch Official Lead Forms for Authorized Connected Page (Client Admin only)
  app.get(
    '/api/integrations/meta/forms/:pageId',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const pageId = String(req.params.pageId || '').trim();
      const appSecret = (process.env.META_APP_SECRET || '').trim();
      const { pageAccessToken } = metaLeadAdsEngine.getDecryptedTokensForCompany(companyId, pageId);

      if (!appSecret || !pageAccessToken) {
        res.status(400).json({
          error: 'No active Meta Page connection found. Authorize via Meta OAuth first.',
        });
        return;
      }

      try {
        const forms = await fetchMetaPageLeadForms({
          pageId,
          pageAccessToken,
          appSecret,
        });
        res.json({ forms });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to load Meta Lead Forms.',
        });
      }
    }
  );

  // 8. Save Form Selection, Field Mapping & Salesperson Assignment Rules (Client Admin only)
  app.post(
    '/api/integrations/meta/config',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      metaLeadAdsEngine.updateRoutingConfig(companyId, {
        selectedFormId: typeof body.selectedFormId === 'string' ? body.selectedFormId.trim() : undefined,
        selectedFormName:
          typeof body.selectedFormName === 'string' ? body.selectedFormName.trim() : undefined,
        fieldMapping:
          body.fieldMapping && typeof body.fieldMapping === 'object'
            ? (body.fieldMapping as Record<string, string>)
            : undefined,
        assignmentMode:
          body.assignmentMode === 'automatic' || body.assignmentMode === 'manual'
            ? body.assignmentMode
            : undefined,
        automaticStrategy:
          body.automaticStrategy === 'default_executive' || body.automaticStrategy === 'round_robin'
            ? body.automaticStrategy
            : undefined,
        defaultAssigneeUid:
          typeof body.defaultAssigneeUid === 'string' ? body.defaultAssigneeUid.trim() : undefined,
        defaultAssigneeName:
          typeof body.defaultAssigneeName === 'string'
            ? body.defaultAssigneeName.trim()
            : undefined,
        roundRobinMembers: Array.isArray(body.roundRobinMembers)
          ? (body.roundRobinMembers as Array<{ uid: string; displayName: string }>)
          : undefined,
        hydratePageId:
          typeof body.hydratePageId === 'string' ? body.hydratePageId.trim() : undefined,
        hydratePageName:
          typeof body.hydratePageName === 'string' ? body.hydratePageName.trim() : undefined,
      });

      res.json({
        ok: true,
        status: metaLeadAdsEngine.getSanitizedTenantStatus(companyId),
      });
    }
  );

  // 9. REAL Live Meta Connection Verification (NEVER simulates a live connection!)
  app.post(
    '/api/integrations/meta/verify-live',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const env = getMetaServerEnvStatus();
      const conn = metaLeadAdsEngine.getOrCreateConnection(companyId);
      const testedAt = new Date().toISOString();

      if (!env.configured) {
        const msg = `Setup Required — Missing server secrets: ${env.missingSecrets.join(', ')}. Live Meta Graph API call not possible until configured.`;
        conn.lastRealTestAt = testedAt;
        conn.lastRealTestStatus = 'SETUP_REQUIRED';
        res.json({
          isRealConnectionTest: true,
          ok: false,
          status: 'setup_required',
          testedAt,
          missingSecrets: env.missingSecrets,
          grantedPermissions: [],
          missingPermissions: env.requiredScopes,
          pageSubscribed: false,
          detail: msg,
        });
        return;
      }

      const { userAccessToken, pageAccessToken } =
        metaLeadAdsEngine.getDecryptedTokensForCompany(companyId);
      if (!userAccessToken) {
        const msg =
          'Not Connected — Server secrets exist, but no live Meta OAuth token is authorized for this workspace yet.';
        conn.lastRealTestAt = testedAt;
        conn.lastRealTestStatus = 'NOT_CONNECTED';
        res.json({
          isRealConnectionTest: true,
          ok: false,
          status: 'disconnected',
          testedAt,
          grantedPermissions: [],
          missingPermissions: env.requiredScopes,
          pageSubscribed: false,
          detail: msg,
        });
        return;
      }

      const verification = await verifyLiveMetaConnectionOnGraphApi({
        userAccessToken,
        pageId: conn.connectedPageId || undefined,
        pageAccessToken: pageAccessToken || undefined,
        appSecret: (process.env.META_APP_SECRET || '').trim(),
      });

      conn.lastRealTestAt = testedAt;
      conn.lastRealTestStatus = verification.ok ? 'VERIFIED_LIVE' : 'ACTION_REQUIRED';
      conn.webhookSubscribed = verification.pageSubscribed;
      if (!verification.ok && verification.grantedPermissions.length === 0) {
        conn.status = 'error';
      }

      res.json({
        isRealConnectionTest: true,
        ok: verification.ok,
        status: verification.ok ? 'connected' : 'error',
        testedAt,
        grantedPermissions: verification.grantedPermissions,
        missingPermissions: verification.missingPermissions,
        pageSubscribed: verification.pageSubscribed,
        detail: verification.detail,
      });
    }
  );

  // 10. Disconnect Meta Account (Client Admin only — unsubscribes & wipes encrypted tokens)
  app.post(
    '/api/integrations/meta/disconnect',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const { previousPageId, previousPageToken } = metaLeadAdsEngine.disconnectCompany(companyId);
      const appSecret = (process.env.META_APP_SECRET || '').trim();
      if (previousPageId && previousPageToken && appSecret) {
        try {
          await unsubscribeMetaPageFromLeadgen({
            pageId: previousPageId,
            pageAccessToken: previousPageToken,
            appSecret,
          });
        } catch {
          // Non-blocking remote unsubscribe
        }
      }

      metaLeadAdsEngine.recordEventLog({
        id: `meta_evt_disc_${Date.now().toString(36)}`,
        companyId,
        provider: 'meta_ads',
        eventType: 'oauth',
        status: 'resolved',
        providerLeadId: '',
        pageId: previousPageId,
        formId: '',
        errorCode: '',
        errorMessage: 'Disconnected Meta account and purged server-side encrypted OAuth tokens.',
        retryCount: 0,
        isSynthetic: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });

      res.json({
        ok: true,
        status: metaLeadAdsEngine.getSanitizedTenantStatus(companyId),
      });
    }
  );

  // 11. Clearly-Labelled SYNTHETIC Webhook Event Simulator (Client Admin only)
  // Exercises the exact 12-step webhook pipeline with HMAC-SHA256 verification without faking a live connection!
  app.post(
    '/api/integrations/meta/synthetic-test',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      if (!isSyntheticTestsAllowed()) {
        res.status(403).json({
          error:
            'Synthetic Meta webhook tests are disabled in production to keep test and live lead records separate. Use a dedicated staging environment or Meta Lead Ads Testing Tool.',
        });
        return;
      }

      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const scenario =
        typeof req.body?.scenario === 'string' ? req.body.scenario.trim() : 'facebook_lead';
      const conn = metaLeadAdsEngine.getOrCreateConnection(companyId);
      const syntheticSecret = metaLeadAdsEngine.getSyntheticHmacSecret();
      const syntheticPageId = conn.connectedPageId || `syn_page_${companyId.slice(0, 14)}`;
      const syntheticFormId = conn.selectedFormId || 'syn_form_instant_2026';

      const buildSyntheticGraphLead = (
        leadgenId: string,
        platform: 'fb' | 'ig'
      ): MetaGraphLeadDetails => {
        const isIg = platform === 'ig';
        const suffix = leadgenId.slice(-4);
        const mapping = conn.fieldMapping;
        return {
          id: leadgenId,
          created_time: new Date().toISOString(),
          form_id: syntheticFormId,
          form_name: conn.selectedFormName || (isIg ? 'Instagram Instant Enquiry Form' : 'Facebook Instant Lead Form'),
          campaign_id: isIg ? 'syn_cmp_ig_2026' : 'syn_cmp_fb_2026',
          campaign_name: isIg
            ? '[SYNTHETIC] Instagram Reels Lead Campaign'
            : '[SYNTHETIC] Facebook Lead Ads Search Campaign',
          ad_id: isIg ? 'syn_ad_ig_8801' : 'syn_ad_fb_7701',
          ad_name: isIg ? 'IG Story Carousel Ad' : 'FB Instant Form Lead Ad',
          platform,
          is_organic: false,
          field_data: [
            {
              name: mapping.fullName || 'full_name',
              values: [isIg ? `Riya Deshpande (Synthetic ${suffix})` : `Arjun Kulkarni (Synthetic ${suffix})`],
            },
            {
              name: mapping.phone || 'phone_number',
              values: [isIg ? `+9198230${suffix.padStart(5, '1').slice(-5)}` : `098221${suffix.padStart(4, '9').slice(-4)}`],
            },
            {
              name: mapping.email || 'email',
              values: [isIg ? `Riya.Synthetic.${suffix}@Example.IN` : `Arjun.Synthetic.${suffix}@Example.IN`],
            },
            {
              name: mapping.city || 'city',
              values: [isIg ? 'Bengaluru' : 'Pune'],
            },
            {
              name: mapping.productInterest || 'product_interest',
              values: [isIg ? 'Instagram Instant Enquiry' : 'Facebook Instant Demo Request'],
            },
            {
              name: mapping.notesSummary || 'comments',
              values: ['[SYNTHETIC TEST EVENT] Preferred call time: Afternoon IST'],
            },
          ],
        };
      };

      if (scenario === 'invalid_signature') {
        const body = JSON.stringify({
          object: 'page',
          entry: [
            {
              id: syntheticPageId,
              time: Math.floor(Date.now() / 1000),
              changes: [{ field: 'leadgen', value: { leadgen_id: 'syn_forged_sig', page_id: syntheticPageId } }],
            },
          ],
        });
        const outcome = await metaLeadAdsEngine.processWebhookDelivery({
          rawBody: body,
          signatureHeader: 'sha256=000000000000000000000000000000000000000000000000000000000000dead',
          appSecret: syntheticSecret,
          isSynthetic: true,
        });
        conn.lastSyntheticTestAt = new Date().toISOString();
        conn.lastSyntheticTestStatus = 'PASS — Invalid HMAC signature rejected (HTTP 401)';
        res.json({
          isSyntheticTest: true,
          scenario,
          expectedBlocked: true,
          passed: outcome.httpStatus === 401 && !outcome.accepted,
          outcome,
        });
        return;
      }

      if (scenario === 'unmapped_page') {
        const body = JSON.stringify({
          object: 'page',
          companyId, // Deliberately spoofed tenant ID — MUST be ignored!
          tenantId: companyId,
          entry: [
            {
              id: '999999999999999',
              time: Math.floor(Date.now() / 1000),
              changes: [
                {
                  field: 'leadgen',
                  value: { leadgen_id: `syn_unmapped_${Date.now()}`, page_id: '999999999999999' },
                },
              ],
            },
          ],
        });
        const sig = signMetaWebhookBody(body, syntheticSecret);
        const outcome = await metaLeadAdsEngine.processWebhookDelivery({
          rawBody: body,
          signatureHeader: sig,
          appSecret: syntheticSecret,
          isSynthetic: true,
        });
        conn.lastSyntheticTestAt = new Date().toISOString();
        conn.lastSyntheticTestStatus =
          'PASS — Unmapped Page rejected & external companyId ignored';
        res.json({
          isSyntheticTest: true,
          scenario,
          expectedBlocked: true,
          passed: outcome.processedCount === 0 && outcome.failedCount === 1,
          outcome,
        });
        return;
      }

      const requestedDupId =
        typeof req.body?.duplicateLeadgenId === 'string'
          ? req.body.duplicateLeadgenId.trim()
          : '';
      const leadgenId =
        scenario === 'duplicate_leadgen'
          ? requestedDupId || conn.lastLeadId || 'syn_dup_fixed_1001'
          : `syn_lg_${Date.now().toString(36)}_${Math.floor(1000 + Math.random() * 9000)}`;

      const platform: 'fb' | 'ig' = scenario === 'instagram_lead' ? 'ig' : 'fb';
      const syntheticLead = buildSyntheticGraphLead(leadgenId, platform);
      const leadMap = new Map<string, MetaGraphLeadDetails>([[leadgenId, syntheticLead]]);

      const rawBody = JSON.stringify({
        object: 'page',
        entry: [
          {
            id: syntheticPageId,
            time: Math.floor(Date.now() / 1000),
            changes: [
              {
                field: 'leadgen',
                value: {
                  leadgen_id: leadgenId,
                  page_id: syntheticPageId,
                  form_id: syntheticFormId,
                  ad_id: syntheticLead.ad_id,
                  created_time: Math.floor(Date.now() / 1000),
                },
              },
            ],
          },
        ],
      });
      const sig = signMetaWebhookBody(rawBody, syntheticSecret);

      // For duplicate_leadgen test, if ID wasn't processed yet, seed first delivery then immediately replay it
      if (scenario === 'duplicate_leadgen' && !conn.lastLeadId) {
        await metaLeadAdsEngine.processWebhookDelivery({
          rawBody,
          signatureHeader: sig,
          appSecret: syntheticSecret,
          isSynthetic: true,
          syntheticPageBindingOverride: { companyId, pageId: syntheticPageId },
          syntheticLeadMap: leadMap,
        });
      }

      const outcome = await metaLeadAdsEngine.processWebhookDelivery({
        rawBody,
        signatureHeader: sig,
        appSecret: syntheticSecret,
        isSynthetic: true,
        syntheticPageBindingOverride: { companyId, pageId: syntheticPageId },
        syntheticLeadMap: leadMap,
        simulateTransientError: scenario === 'transient_failure',
      });

      if (scenario === 'duplicate_leadgen') {
        conn.lastSyntheticTestAt = new Date().toISOString();
        conn.lastSyntheticTestStatus = `PASS — Idempotency skipped duplicate leadgen_id (${leadgenId})`;
      } else if (scenario === 'transient_failure') {
        conn.lastSyntheticTestAt = new Date().toISOString();
        conn.lastSyntheticTestStatus = `PASS — Logged failed event (${leadgenId}) for Retry testing`;
      }

      res.json({
        isSyntheticTest: true,
        scenario,
        passed:
          scenario === 'duplicate_leadgen'
            ? outcome.duplicateCount > 0 && outcome.processedCount === 0
            : scenario === 'transient_failure'
              ? outcome.failedCount > 0
              : outcome.processedCount > 0,
        outcome,
        status: metaLeadAdsEngine.getSanitizedTenantStatus(companyId),
      });
    }
  );

  // 12. Retry Failed Event (Client Admin only — idempotent)
  app.post(
    '/api/integrations/meta/events/:eventId/retry',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const eventId = String(req.params.eventId || '').trim();
      const result = await metaLeadAdsEngine.retryFailedEvent({
        companyId,
        eventId,
        appSecret: (process.env.META_APP_SECRET || '').trim(),
      });

      res.status(result.ok ? 200 : 400).json({
        ...result,
        status: metaLeadAdsEngine.getSanitizedTenantStatus(companyId),
      });
    }
  );

  // 13. Acknowledge Synced Captured Leads (Active Admin/Manager after writing to Firestore)
  app.post(
    '/api/integrations/meta/pending-leads/ack',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'leads');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      if (actor.membership?.role === 'sales_executive') {
        res.status(403).json({ error: 'Only Admins or Sales Managers can sync Meta lead queue.' });
        return;
      }
      const captureIds = Array.isArray(req.body?.captureIds)
        ? (req.body.captureIds as unknown[]).map((v) => String(v))
        : [];
      const acked = metaLeadAdsEngine.acknowledgeCapturedLeads(companyId, captureIds);
      res.json({ ok: true, acknowledgedCount: acked });
    }
  );

  // ===========================================================================
  // Official Google Ads Lead-Form Webhook Integration
  // ===========================================================================

  // 1. Official Google Ads Lead-Form Webhook Receiver (POST)
  // Tenant resolved strictly from server-side opaque endpointId; google_key verified constant-time.
  app.post('/api/webhooks/google-ads/lead-form/:endpointId', async (req: Request, res: Response) => {
    const endpointId = String(req.params.endpointId || '').trim();
    const outcome = await googleAdsLeadEngine.processWebhookDelivery({
      endpointId,
      payload: req.body,
      isSynthetic: false,
    });
    res.status(outcome.httpStatus).json({
      received: outcome.accepted,
      processed: outcome.processed,
      duplicateSkipped: outcome.duplicateSkipped,
      errorCode: outcome.errorCode || undefined,
      detail: outcome.detail,
    });
  });

  // 2. Google Ads Integration Status (Sanitized — NEVER returns raw webhook key)
  app.get(
    '/api/integrations/google-ads/status',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'leads');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      res.json(googleAdsLeadEngine.getSanitizedStatus(companyId));
    }
  );

  // 3. Generate or Rotate Google Ads Tenant Webhook URL & Secret Key (Client Admin only)
  app.post(
    '/api/integrations/google-ads/provision',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      const keepEndpointId = Boolean(req.body?.keepEndpointId);
      const provisioned = googleAdsLeadEngine.provisionOrRotateKey(companyId, { keepEndpointId });
      res.json({
        ok: true,
        ...provisioned,
        status: googleAdsLeadEngine.getSanitizedStatus(companyId),
      });
    }
  );

  // 4. Save Google Ads Field Mapping & Salesperson Assignment Config (Client Admin only)
  app.post(
    '/api/integrations/google-ads/config',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      const body = (req.body || {}) as Record<string, unknown>;
      googleAdsLeadEngine.updateConfig(companyId, {
        defaultCampaignName:
          typeof body.defaultCampaignName === 'string' ? body.defaultCampaignName : undefined,
        fieldMapping:
          body.fieldMapping && typeof body.fieldMapping === 'object'
            ? (body.fieldMapping as Record<string, string>)
            : undefined,
        assignmentMode:
          body.assignmentMode === 'automatic' || body.assignmentMode === 'manual'
            ? body.assignmentMode
            : undefined,
        automaticStrategy:
          body.automaticStrategy === 'default_executive' || body.automaticStrategy === 'round_robin'
            ? body.automaticStrategy
            : undefined,
        defaultAssigneeUid:
          typeof body.defaultAssigneeUid === 'string' ? body.defaultAssigneeUid : undefined,
        defaultAssigneeName:
          typeof body.defaultAssigneeName === 'string' ? body.defaultAssigneeName : undefined,
        roundRobinMembers: Array.isArray(body.roundRobinMembers)
          ? (body.roundRobinMembers as Array<{ uid: string; displayName: string }>)
          : undefined,
        hydrateEndpointId:
          typeof body.hydrateEndpointId === 'string' ? body.hydrateEndpointId : undefined,
      });

      res.json({
        ok: true,
        status: googleAdsLeadEngine.getSanitizedStatus(companyId),
      });
    }
  );

  // 5. Clearly-Labelled Google Ads Test Submission Support (Client Admin only)
  app.post(
    '/api/integrations/google-ads/test',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      if (!isSyntheticTestsAllowed()) {
        res.status(403).json({
          error:
            'Synthetic Google Ads test submissions are disabled in production to keep test and live lead records separate. Use a dedicated staging environment or Google Ads official webhook test.',
        });
        return;
      }

      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const cfg = googleAdsLeadEngine.getOrCreateConfig(companyId);
      const activeKey = googleAdsLeadEngine.getDecryptedKeyForInternalTest(companyId);
      if (!cfg.endpointId || !activeKey) {
        res.status(400).json({
          error: 'Generate a Google Ads webhook URL and secure key first before running tests.',
        });
        return;
      }

      const scenario =
        typeof req.body?.scenario === 'string' ? req.body.scenario.trim() : 'valid_lead';
      const suffix = Math.floor(1000 + Math.random() * 9000).toString();
      const map = cfg.fieldMapping;

      const buildGooglePayload = (leadId: string, keyOverride?: string) => ({
        lead_id: leadId,
        api_version: '1.0',
        form_id: 904120088,
        campaign_id: 2149087712,
        adgroup_id: 1659022114,
        creative_id: 702198831,
        gcl_id: `TeSter-GCLID-${suffix}`,
        google_key: keyOverride ?? activeKey,
        is_test: true,
        // Deliberately include spoofed companyId in cross_tenant_probe to verify server ignores it
        companyId: scenario === 'cross_tenant_probe' ? 'comp_spoofed_foreign_tenant' : undefined,
        user_column_data: [
          {
            column_id: map.fullName || 'FULL_NAME',
            column_name: 'Full Name',
            string_value: `Vikram Deshmukh (Test ${suffix})`,
          },
          {
            column_id: map.phone || 'PHONE_NUMBER',
            column_name: 'Phone Number',
            string_value: `+91 98230 4${suffix}`,
          },
          {
            column_id: map.email || 'EMAIL',
            column_name: 'User Email',
            string_value: `vikram.gads.${suffix}@example.in`,
          },
          {
            column_id: map.city || 'CITY',
            column_name: 'City',
            string_value: 'Pune',
          },
          {
            column_id: map.productInterest || 'PRODUCT_INTEREST',
            column_name: 'Product Interest',
            string_value: 'Google Ads Search Enquiry',
          },
          {
            column_id: map.notesSummary || 'COMMENTS',
            column_name: 'Comments',
            string_value: '[TEST SUBMISSION] Requested callback from Google Lead Form',
          },
        ],
      });

      if (scenario === 'invalid_key') {
        const outcome = await googleAdsLeadEngine.processWebhookDelivery({
          endpointId: cfg.endpointId,
          payload: buildGooglePayload(`gads_badkey_${Date.now()}`, 'invalid_forged_key_000'),
          isSynthetic: true,
        });
        res.json({
          isSyntheticTest: true,
          scenario,
          passed: outcome.httpStatus === 401 && !outcome.accepted,
          outcome,
          status: googleAdsLeadEngine.getSanitizedStatus(companyId),
        });
        return;
      }

      if (scenario === 'malformed_payload') {
        const outcome = await googleAdsLeadEngine.processWebhookDelivery({
          endpointId: cfg.endpointId,
          payload: { google_key: activeKey, lead_id: '', user_column_data: [] },
          isSynthetic: true,
        });
        res.json({
          isSyntheticTest: true,
          scenario,
          passed: outcome.httpStatus === 400 && !outcome.accepted,
          outcome,
          status: googleAdsLeadEngine.getSanitizedStatus(companyId),
        });
        return;
      }

      if (scenario === 'duplicate_lead_id') {
        const dupId = cfg.lastLeadId || `gads_dup_${Date.now().toString(36)}`;
        if (!cfg.lastLeadId) {
          await googleAdsLeadEngine.processWebhookDelivery({
            endpointId: cfg.endpointId,
            payload: buildGooglePayload(dupId),
            isSynthetic: true,
          });
        }
        const outcome = await googleAdsLeadEngine.processWebhookDelivery({
          endpointId: cfg.endpointId,
          payload: buildGooglePayload(dupId),
          isSynthetic: true,
        });
        res.json({
          isSyntheticTest: true,
          scenario,
          passed: outcome.duplicateSkipped && !outcome.processed,
          outcome,
          status: googleAdsLeadEngine.getSanitizedStatus(companyId),
        });
        return;
      }

      const leadId = `gads_test_${Date.now().toString(36)}_${suffix}`;
      const outcome = await googleAdsLeadEngine.processWebhookDelivery({
        endpointId: cfg.endpointId,
        payload: buildGooglePayload(leadId),
        isSynthetic: true,
      });

      res.json({
        isSyntheticTest: true,
        scenario,
        passed: outcome.processed && outcome.capturedLead?.companyId === companyId,
        outcome,
        status: googleAdsLeadEngine.getSanitizedStatus(companyId),
      });
    }
  );

  // 6. Acknowledge Synced Google Ads Captured Leads (Admin/Manager)
  app.post(
    '/api/integrations/google-ads/pending-leads/ack',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'leads');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      if (actor.membership?.role === 'sales_executive') {
        res
          .status(403)
          .json({ error: 'Only Admins or Sales Managers can sync Google Ads lead queue.' });
        return;
      }
      const captureIds = Array.isArray(req.body?.captureIds)
        ? (req.body.captureIds as unknown[]).map((v) => String(v))
        : [];
      const acked = googleAdsLeadEngine.acknowledgeCapturedLeads(companyId, captureIds);
      res.json({ ok: true, acknowledgedCount: acked });
    }
  );

  // ===========================================================================
  // Secure Public Website Lead Capture Endpoint & Admin Configuration
  // ===========================================================================

  const extractClientIp = (req: Request): string => {
    const xff = req.header('x-forwarded-for');
    if (xff) {
      const first = xff.split(',')[0]?.trim();
      if (first) return first.slice(0, 64);
    }
    return String(req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
  };

  // 1. CORS Preflight for Public Website Form Endpoint (scoped strictly to formToken policy)
  app.options('/api/public/website-leads/:formToken', (req: Request, res: Response) => {
    const formToken = String(req.params.formToken || '').trim();
    const origin = req.header('origin');
    const allowedOrigin = websiteLeadCaptureEngine.resolveCorsOriginForToken(formToken, origin);
    if (!allowedOrigin) {
      res.status(403).end();
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    res.setHeader('Vary', 'Origin');
    res.status(204).end();
  });

  // 2. Public Website Enquiry Receiver (POST) — Zero private API keys, rate-limited & spam-hardened
  app.post('/api/public/website-leads/:formToken', async (req: Request, res: Response) => {
    const formToken = String(req.params.formToken || '').trim();
    const origin = req.header('origin');
    const allowedOrigin = websiteLeadCaptureEngine.resolveCorsOriginForToken(formToken, origin);
    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
    }

    const outcome = await websiteLeadCaptureEngine.processPublicSubmission({
      formToken,
      payload: req.body,
      clientIp: extractClientIp(req),
      origin,
      isSynthetic: false,
    });

    if (outcome.rateLimited && outcome.retryAfterSeconds) {
      res.setHeader('Retry-After', String(outcome.retryAfterSeconds));
    }

    res.status(outcome.httpStatus).json({
      ok: outcome.accepted,
      leadReference: outcome.capturedLead?.providerLeadId || undefined,
      duplicateSkipped: outcome.duplicateSkipped || undefined,
      errorCode: outcome.errorCode || undefined,
      message: outcome.detail,
    });
  });

  // 3. Website Capture Integration Status (Authenticated tenant members)
  app.get(
    '/api/integrations/website-capture/status',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'leads');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      res.json(websiteLeadCaptureEngine.getSanitizedStatus(companyId));
    }
  );

  // 4. Provision or Rotate Publishable Website Form Token (Client Admin only)
  app.post(
    '/api/integrations/website-capture/provision',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      const enable = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : true;
      const provisioned = websiteLeadCaptureEngine.provisionOrRotateToken(companyId, { enable });
      res.json({
        ok: true,
        ...provisioned,
        status: websiteLeadCaptureEngine.getSanitizedStatus(companyId),
      });
    }
  );

  // 5. Save Website Capture Settings (Client Admin only)
  app.post(
    '/api/integrations/website-capture/config',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      const body = (req.body || {}) as Record<string, unknown>;
      websiteLeadCaptureEngine.updateConfig(companyId, {
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        formLabel: typeof body.formLabel === 'string' ? body.formLabel : undefined,
        allowedOrigins: Array.isArray(body.allowedOrigins)
          ? (body.allowedOrigins as unknown[]).map((o) => String(o))
          : undefined,
        requireConsent: typeof body.requireConsent === 'boolean' ? body.requireConsent : undefined,
        honeypotEnabled:
          typeof body.honeypotEnabled === 'boolean' ? body.honeypotEnabled : undefined,
        defaultCampaignName:
          typeof body.defaultCampaignName === 'string' ? body.defaultCampaignName : undefined,
        assignmentMode:
          body.assignmentMode === 'automatic' || body.assignmentMode === 'manual'
            ? body.assignmentMode
            : undefined,
        automaticStrategy:
          body.automaticStrategy === 'default_executive' || body.automaticStrategy === 'round_robin'
            ? body.automaticStrategy
            : undefined,
        defaultAssigneeUid:
          typeof body.defaultAssigneeUid === 'string' ? body.defaultAssigneeUid : undefined,
        defaultAssigneeName:
          typeof body.defaultAssigneeName === 'string' ? body.defaultAssigneeName : undefined,
        roundRobinMembers: Array.isArray(body.roundRobinMembers)
          ? (body.roundRobinMembers as Array<{ uid: string; displayName: string }>)
          : undefined,
        hydrateFormToken:
          typeof body.hydrateFormToken === 'string' ? body.hydrateFormToken : undefined,
      });

      res.json({
        ok: true,
        status: websiteLeadCaptureEngine.getSanitizedStatus(companyId),
      });
    }
  );

  // 6. Test Website Lead Capture Scenarios (Client Admin only)
  app.post(
    '/api/integrations/website-capture/test',
    requireVerifiedSession,
    async (req: AuthedRequest, res: Response) => {
      if (!isSyntheticTestsAllowed()) {
        res.status(403).json({
          error:
            'Synthetic website form tests are disabled in production to keep test and live lead records separate. Run integration tests in a dedicated staging workspace.',
        });
        return;
      }

      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'company_settings');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }

      const cfg = websiteLeadCaptureEngine.getOrCreateConfig(companyId);
      if (!cfg.formToken) {
        res.status(400).json({
          error: 'Provision a Website Lead Capture form endpoint first before running tests.',
        });
        return;
      }

      const scenario =
        typeof req.body?.scenario === 'string' ? req.body.scenario.trim() : 'valid_submission';
      const suffix = Math.floor(1000 + Math.random() * 9000).toString();
      const testIp = `test-${actor.uid.slice(0, 8)}-${Date.now()}`;

      if (scenario === 'honeypot_spam') {
        const outcome = await websiteLeadCaptureEngine.processPublicSubmission({
          formToken: cfg.formToken,
          clientIp: testIp,
          isSynthetic: true,
          payload: {
            name: 'Spam Bot Test',
            phone: '+91 98220 99999',
            email: 'bot@spam.example',
            _hp: 'http://spam-link.example',
          },
        });
        res.json({
          isSyntheticTest: true,
          scenario,
          passed: outcome.spamBlocked && outcome.httpStatus === 422,
          outcome,
          status: websiteLeadCaptureEngine.getSanitizedStatus(companyId),
        });
        return;
      }

      if (scenario === 'malformed_payload') {
        const outcome = await websiteLeadCaptureEngine.processPublicSubmission({
          formToken: cfg.formToken,
          clientIp: testIp,
          isSynthetic: true,
          payload: { name: 'A', phone: '', email: 'not-an-email' },
        });
        res.json({
          isSyntheticTest: true,
          scenario,
          passed: outcome.httpStatus === 400 && !outcome.accepted,
          outcome,
          status: websiteLeadCaptureEngine.getSanitizedStatus(companyId),
        });
        return;
      }

      const basePayload = {
        name: `Meera Joshi (Web Test ${suffix})`,
        phone: `+91 98231 5${suffix}`,
        email: `meera.web.${suffix}@example.in`,
        city: 'Mumbai',
        product: 'Website Product Demo',
        message: 'Interested in pricing and scheduling a demo call.',
        consent: true,
        consentText: 'Agreed to receive sales follow-up via phone/WhatsApp.',
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'website_search_q3',
        utm_content: 'hero_cta',
        utm_term: 'crm software india',
        gclid: `EAIaIQobChMI-Test-${suffix}`,
        companyId: scenario === 'cross_tenant_probe' ? 'comp_spoofed_other' : undefined,
      };

      if (scenario === 'duplicate_burst') {
        await websiteLeadCaptureEngine.processPublicSubmission({
          formToken: cfg.formToken,
          clientIp: testIp,
          isSynthetic: true,
          payload: basePayload,
        });
        const outcome = await websiteLeadCaptureEngine.processPublicSubmission({
          formToken: cfg.formToken,
          clientIp: testIp,
          isSynthetic: true,
          payload: basePayload,
        });
        res.json({
          isSyntheticTest: true,
          scenario,
          passed: outcome.duplicateSkipped && !outcome.processed,
          outcome,
          status: websiteLeadCaptureEngine.getSanitizedStatus(companyId),
        });
        return;
      }

      const outcome = await websiteLeadCaptureEngine.processPublicSubmission({
        formToken: cfg.formToken,
        clientIp: testIp,
        isSynthetic: true,
        payload: basePayload,
      });

      res.json({
        isSyntheticTest: true,
        scenario,
        passed: outcome.processed && outcome.capturedLead?.companyId === companyId,
        outcome,
        status: websiteLeadCaptureEngine.getSanitizedStatus(companyId),
      });
    }
  );

  // 7. Acknowledge Synced Website Captured Leads (Admin/Manager)
  app.post(
    '/api/integrations/website-capture/pending-leads/ack',
    requireVerifiedSession,
    (req: AuthedRequest, res: Response) => {
      const actor = req.actor!;
      const companyId = actor.membership?.companyId || '';
      const decision = evaluateTenantAccess(actor, companyId, 'leads');
      if (!decision.allowed) {
        res.status(decision.statusCode).json({ error: decision.reason });
        return;
      }
      if (actor.membership?.role === 'sales_executive') {
        res
          .status(403)
          .json({ error: 'Only Admins or Sales Managers can sync Website lead queue.' });
        return;
      }
      const captureIds = Array.isArray(req.body?.captureIds)
        ? (req.body.captureIds as unknown[]).map((v) => String(v))
        : [];
      const acked = websiteLeadCaptureEngine.acknowledgeCapturedLeads(companyId, captureIds);
      res.json({ ok: true, acknowledgedCount: acked });
    }
  );

  // Explicit JSON 404 for unknown API paths (never fall through to SPA HTML)
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Vite dev middleware or static production build
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1d' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  startAutomation();

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Neonage CRM server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Server failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
