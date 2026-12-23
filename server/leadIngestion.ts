import crypto from 'node:crypto';
import type {
  CapturedExternalLeadPayload,
  GoogleAdsConnectionStatus,
  GoogleAdsFieldMapping,
  IntegrationEventStatus,
  IntegrationEventType,
  IntegrationProvider,
  MetaAssignmentMode,
  MetaAutomaticStrategy,
  WebsiteCaptureStatus,
} from '../src/types/crm.ts';
import {
  decryptSecret,
  encryptSecret,
  formatNormalizedPhoneDisplay,
  getPublicAppBaseUrl,
  normalizeEmailKey,
  normalizePhoneKey,
} from './metaLeadAds.ts';
import type { LeadSink, SavedLead } from './leadCapture.ts';

// ============================================================================
// Constants & Default Mappings
// ============================================================================

export const DEFAULT_GOOGLE_ADS_FIELD_MAPPING: GoogleAdsFieldMapping = {
  fullName: 'FULL_NAME',
  phone: 'PHONE_NUMBER',
  alternatePhone: 'ALTERNATIVE_PHONE',
  email: 'EMAIL',
  city: 'CITY',
  productInterest: 'PRODUCT_INTEREST',
  notesSummary: 'COMMENTS',
};

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SAFE_ORIGIN_PATTERN = /^https?:\/\/[a-zA-Z0-9.-]+(?::\d{1,5})?$/;
const HONEYPOT_FIELD_NAMES = ['_hp', 'website_url', 'fax_number', 'company_website_hp'] as const;

// ============================================================================
// PII-Safe & Secret-Safe Integration Event Log Sanitizer
// ============================================================================

export function sanitizeServerLogMessage(raw: string, maxLength = 460): string {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(
      /(?:google_key|webhook_key|api_key|access_token|app_secret|secret|token|bearer)\s*[:=]\s*[^\s,;]+/gi,
      '[redacted-secret]'
    )
    .replace(/\b(?:ngads_|EAAG)[A-Za-z0-9_-]{6,}\b/g, '[redacted-secret]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    .replace(/(?:\+?\d[\d\s\-().]{6,}\d)/g, '[redacted-phone]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanText(raw: unknown, maxLength: number): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function cleanMultilineText(raw: unknown, maxLength: number): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLength);
}

export function timingSafeCompare(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function maskSecretHint(secret: string): string {
  if (!secret || secret.length < 4) return '••••';
  return `••••••••${secret.slice(-4)}`;
}

// ============================================================================
// Concurrency-Safe Round-Robin Coordinator (Per-Company Serialized Lock)
// ============================================================================

export interface RoundRobinMember {
  uid: string;
  displayName: string;
}

export interface AssignmentRoutingPolicy {
  assignmentMode: MetaAssignmentMode;
  automaticStrategy: MetaAutomaticStrategy;
  defaultAssigneeUid: string;
  defaultAssigneeName: string;
  roundRobinMembers: RoundRobinMember[];
}

export class RoundRobinCoordinator {
  // Per-company async mutex chain so concurrent requests NEVER race on cursor reads/writes
  private locks = new Map<string, Promise<void>>();
  // Monotonic slot counter keyed by `${companyId}:${channel}`
  private cursors = new Map<string, number>();

  async withCompanyLock<T>(companyId: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.locks.get(companyId) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.locks.set(companyId, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(companyId) === tail) {
        this.locks.delete(companyId);
      }
    }
  }

  /**
   * Atomically allocates the next eligible sales executive under the per-company lock.
   * Safe under concurrent Promise.all bursts across Meta Ads, Google Ads, and Website Forms.
   */
  async allocateAssignee(
    companyId: string,
    channel: IntegrationProvider | 'shared',
    policy: AssignmentRoutingPolicy
  ): Promise<{ uid: string; name: string; slotIndex: number }> {
    return this.withCompanyLock(companyId, () => {
      if (policy.assignmentMode === 'manual') {
        return { uid: 'unassigned', name: 'Unassigned', slotIndex: -1 };
      }

      const eligible = (policy.roundRobinMembers || []).filter(
        (m) => Boolean(m.uid) && m.uid !== 'unassigned' && Boolean(m.displayName)
      );

      if (policy.automaticStrategy === 'round_robin' && eligible.length > 0) {
        const key = `${companyId}:${channel}`;
        const current = this.cursors.get(key) ?? 0;
        const slotIndex = current % eligible.length;
        const chosen = eligible[slotIndex];
        this.cursors.set(key, current + 1);
        return {
          uid: chosen.uid.slice(0, 128),
          name: chosen.displayName.slice(0, 100),
          slotIndex,
        };
      }

      if (policy.defaultAssigneeUid && policy.defaultAssigneeUid !== 'unassigned') {
        return {
          uid: policy.defaultAssigneeUid.slice(0, 128),
          name: (policy.defaultAssigneeName || 'Assigned Sales Executive').slice(0, 100),
          slotIndex: -1,
        };
      }

      if (eligible.length > 0) {
        return {
          uid: eligible[0].uid.slice(0, 128),
          name: eligible[0].displayName.slice(0, 100),
          slotIndex: 0,
        };
      }

      return { uid: 'unassigned', name: 'Unassigned', slotIndex: -1 };
    });
  }

  getSharedCursor(companyId: string): number {
    return this.cursors.get(`${companyId}:shared`) ?? 0;
  }

  /** Never moves back: Google Ads and website forms share one cursor but are stored separately. */
  advanceSharedCursor(companyId: string, value: number): void {
    this.cursors.set(`${companyId}:shared`, Math.max(this.getSharedCursor(companyId), value));
  }

  resetCursor(companyId: string, channel?: IntegrationProvider | 'shared'): void {
    if (channel) {
      this.cursors.delete(`${companyId}:${channel}`);
    } else {
      for (const key of this.cursors.keys()) {
        if (key.startsWith(`${companyId}:`)) {
          this.cursors.delete(key);
        }
      }
    }
  }
}

export const sharedRoundRobinCoordinator = new RoundRobinCoordinator();

// ============================================================================
// Shared Sanitized Event Log Shape
// ============================================================================

export interface ServerIntegrationEventRecord {
  id: string;
  companyId: string;
  provider: IntegrationProvider;
  eventType: IntegrationEventType;
  status: IntegrationEventStatus;
  providerLeadId: string;
  pageId: string;
  formId: string;
  errorCode: string;
  errorMessage: string;
  retryCount: number;
  isSynthetic: boolean;
  createdAt: string;
  updatedAt: string;
}

// ============================================================================
// 1. Official Google Ads Lead-Form Webhook Engine
// ============================================================================

export interface GoogleAdsUserColumnData {
  column_id?: string;
  column_name?: string;
  string_value?: string;
}

export interface GoogleAdsLeadFormWebhookPayload {
  lead_id?: string;
  user_column_data?: GoogleAdsUserColumnData[];
  api_version?: string;
  form_id?: string | number;
  campaign_id?: string | number;
  adgroup_id?: string | number;
  creative_id?: string | number;
  gcl_id?: string;
  google_key?: string;
  is_test?: boolean;
  // External tenant/company fields on webhook payloads are ALWAYS ignored!
  companyId?: string;
  tenantId?: string;
}

export interface ServerTenantGoogleAdsConfig {
  companyId: string;
  status: GoogleAdsConnectionStatus;
  endpointId: string;
  encryptedWebhookKey: string;
  keyHash: string;
  keyHint: string;
  defaultCampaignName: string;
  fieldMapping: GoogleAdsFieldMapping;
  assignmentMode: MetaAssignmentMode;
  automaticStrategy: MetaAutomaticStrategy;
  defaultAssigneeUid: string;
  defaultAssigneeName: string;
  roundRobinMembers: RoundRobinMember[];
  lastSubmissionAt: string;
  lastLeadId: string;
  /** CRM id of the lead saved from the last submission. */
  lastCrmLeadId: string;
  totalLeadsCaptured: number;
  lastTestAt: string;
  lastTestStatus: string;
  updatedAt: string;
}

export interface GoogleAdsIngestionOutcome {
  httpStatus: number;
  accepted: boolean;
  isSynthetic: boolean;
  isGoogleOfficialTest: boolean;
  processed: boolean;
  duplicateSkipped: boolean;
  errorCode: string;
  detail: string;
  capturedLead?: CapturedExternalLeadPayload;
  event?: ServerIntegrationEventRecord;
}

export function applyGoogleAdsFieldMapping(
  columns: GoogleAdsUserColumnData[],
  mapping: GoogleAdsFieldMapping
): {
  fullName: string;
  phone: string;
  alternatePhone: string;
  email: string;
  city: string;
  productInterest: string;
  notesSummary: string;
} {
  const byId = new Map<string, string>();
  const byName = new Map<string, string>();

  for (const col of columns || []) {
    const val = cleanText(col.string_value, 400);
    if (!val) continue;
    const idKey = cleanText(col.column_id, 80).toUpperCase();
    const nameKey = cleanText(col.column_name, 80).toLowerCase();
    if (idKey && !byId.has(idKey)) byId.set(idKey, val);
    if (nameKey && !byName.has(nameKey)) byName.set(nameKey, val);
  }

  const pick = (mappedKey: string, fallbackIds: string[], fallbackNames: string[]): string => {
    const cleanMapped = cleanText(mappedKey, 80);
    if (cleanMapped) {
      const upper = cleanMapped.toUpperCase();
      const lower = cleanMapped.toLowerCase();
      if (byId.has(upper)) return byId.get(upper) || '';
      if (byName.has(lower)) return byName.get(lower) || '';
    }
    for (const id of fallbackIds) {
      if (byId.has(id)) return byId.get(id) || '';
    }
    for (const nm of fallbackNames) {
      if (byName.has(nm)) return byName.get(nm) || '';
    }
    return '';
  };

  let fullName = pick(
    mapping.fullName,
    ['FULL_NAME', 'NAME'],
    ['full name', 'name', 'customer name']
  );
  if (!fullName) {
    const first = byId.get('FIRST_NAME') || byName.get('first name') || '';
    const last = byId.get('LAST_NAME') || byName.get('last name') || '';
    fullName = `${first} ${last}`.trim();
  }

  const rawPhone = pick(
    mapping.phone,
    ['PHONE_NUMBER', 'MOBILE_NUMBER', 'PHONE'],
    ['phone number', 'mobile number', 'phone']
  );
  const rawAltPhone = pick(
    mapping.alternatePhone,
    ['ALTERNATIVE_PHONE', 'SECONDARY_PHONE', 'WORK_PHONE'],
    ['alternative phone', 'alternate phone', 'work phone']
  );
  const rawEmail = pick(
    mapping.email,
    ['EMAIL', 'WORK_EMAIL'],
    ['email', 'email address', 'work email']
  );
  const city = pick(
    mapping.city,
    ['CITY', 'REGION', 'POSTAL_CODE'],
    ['city', 'location', 'region']
  ).slice(0, 80);
  const productInterest = pick(
    mapping.productInterest,
    ['PRODUCT_INTEREST', 'SERVICE_INTEREST', 'COMPANY_NAME', 'JOB_TITLE'],
    ['product interest', 'service interest', 'product', 'service', 'model']
  ).slice(0, 160);
  const mappedNotes = pick(
    mapping.notesSummary,
    ['COMMENTS', 'NOTES', 'MESSAGE'],
    ['comments', 'notes', 'message', 'requirement']
  );

  const usedIds = new Set(
    [
      mapping.fullName,
      mapping.phone,
      mapping.alternatePhone,
      mapping.email,
      mapping.city,
      mapping.productInterest,
      mapping.notesSummary,
      'FULL_NAME',
      'FIRST_NAME',
      'LAST_NAME',
      'PHONE_NUMBER',
      'EMAIL',
      'CITY',
    ]
      .map((s) => cleanText(s, 80).toUpperCase())
      .filter(Boolean)
  );

  const extras: string[] = [];
  for (const col of columns || []) {
    const idKey = cleanText(col.column_id, 80).toUpperCase();
    const label = cleanText(col.column_name || col.column_id, 60);
    const val = cleanText(col.string_value, 200);
    if (val && idKey && !usedIds.has(idKey)) {
      extras.push(`${label}: ${val}`);
    }
  }

  const notesSummary = [mappedNotes, ...extras].filter(Boolean).join(' | ').slice(0, 900);

  return {
    fullName: cleanText(fullName, 120),
    phone: formatNormalizedPhoneDisplay(rawPhone),
    alternatePhone: formatNormalizedPhoneDisplay(rawAltPhone),
    email: normalizeEmailKey(rawEmail),
    city,
    productInterest,
    notesSummary,
  };
}

export class GoogleAdsLeadEngine {
  private configsByCompany = new Map<string, ServerTenantGoogleAdsConfig>();
  // Strict server-side routing: opaque endpointId -> companyId (NEVER trusts payload.companyId)
  private endpointToCompany = new Map<string, string>();
  // Per-company idempotency ledger on Google provider lead_id
  private processedLeadIdsByCompany = new Map<string, Set<string>>();
  private eventLogsByCompany = new Map<string, ServerIntegrationEventRecord[]>();
  private pendingCapturedLeadsByCompany = new Map<string, CapturedExternalLeadPayload[]>();
  private coordinator: RoundRobinCoordinator;

  /** Saves each lead to the database as it arrives. Without it, leads wait in memory for a browser. */
  leadSink: LeadSink | null = null;
  private touched = new Set<string>();

  exportState(companyId: string): Record<string, unknown> {
    return {
      ...(this.configsByCompany.get(companyId) ?? this.getOrCreateConfig(companyId)),
      _events: this.eventLogsByCompany.get(companyId) || [],
      _cursor: this.coordinator.getSharedCursor(companyId),
    };
  }

  importState(companyId: string, state: Record<string, unknown>): void {
    const { _events, _cursor, ...config } = state;
    const cfg = this.getOrCreateConfig(companyId);
    if (this.endpointToCompany.get(cfg.endpointId) === companyId) this.endpointToCompany.delete(cfg.endpointId);
    // Updated in place: a request in progress may hold this object.
    Object.assign(cfg, config, { companyId });
    if (cfg.endpointId) this.endpointToCompany.set(cfg.endpointId, companyId);
    this.eventLogsByCompany.set(companyId, (_events as ServerIntegrationEventRecord[]) || []);
    this.coordinator.advanceSharedCursor(companyId, Number(_cursor) || 0);
  }

  takeTouched(): string[] {
    const ids = [...this.touched];
    this.touched.clear();
    return ids;
  }

  constructor(coordinator: RoundRobinCoordinator = sharedRoundRobinCoordinator) {
    this.coordinator = coordinator;
  }

  getOrCreateConfig(companyId: string): ServerTenantGoogleAdsConfig {
    this.touched.add(companyId);
    const existing = this.configsByCompany.get(companyId);
    if (existing) return existing;

    const fresh: ServerTenantGoogleAdsConfig = {
      companyId,
      status: 'not_configured',
      endpointId: '',
      encryptedWebhookKey: '',
      keyHash: '',
      keyHint: '',
      defaultCampaignName: 'Google Ads Lead Form',
      fieldMapping: { ...DEFAULT_GOOGLE_ADS_FIELD_MAPPING },
      assignmentMode: 'automatic',
      automaticStrategy: 'default_executive',
      defaultAssigneeUid: 'unassigned',
      defaultAssigneeName: 'Unassigned',
      roundRobinMembers: [],
      lastSubmissionAt: '',
      lastLeadId: '',
      lastCrmLeadId: '',
      totalLeadsCaptured: 0,
      lastTestAt: '',
      lastTestStatus: '',
      updatedAt: new Date().toISOString(),
    };
    this.configsByCompany.set(companyId, fresh);
    return fresh;
  }

  /**
   * Generates or rotates the tenant-specific opaque webhook endpoint & cryptographically random google_key.
   * Returns the raw google_key ONCE so the Client Admin can copy it into Google Ads Lead Form Asset settings.
   */
  provisionOrRotateKey(
    companyId: string,
    options?: { keepEndpointId?: boolean }
  ): {
    endpointId: string;
    webhookUrl: string;
    webhookKey: string;
    keyHint: string;
    status: GoogleAdsConnectionStatus;
  } {
    const cfg = this.getOrCreateConfig(companyId);
    if (!options?.keepEndpointId || !cfg.endpointId) {
      if (cfg.endpointId && this.endpointToCompany.get(cfg.endpointId) === companyId) {
        this.endpointToCompany.delete(cfg.endpointId);
      }
      cfg.endpointId = `gads_${crypto.randomBytes(12).toString('hex')}`;
      this.endpointToCompany.set(cfg.endpointId, companyId);
    }

    const rawKey = `ngads_${crypto.randomBytes(24).toString('base64url')}`;
    cfg.encryptedWebhookKey = encryptSecret(rawKey);
    cfg.keyHash = crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
    cfg.keyHint = maskSecretHint(rawKey);
    // Honest status: key is configured, awaiting genuine verified delivery from Google Ads
    cfg.status = 'awaiting_verification';
    cfg.updatedAt = new Date().toISOString();

    this.recordEventLog({
      id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
      companyId,
      provider: 'google_ads',
      eventType: 'oauth',
      status: 'resolved',
      providerLeadId: '',
      pageId: cfg.endpointId.slice(0, 64),
      formId: '',
      errorCode: '',
      errorMessage: `Generated new Google Ads webhook key (${cfg.keyHint}). Status set to Awaiting Verification until Google Ads delivers a signed submission.`,
      retryCount: 0,
      isSynthetic: false,
      createdAt: cfg.updatedAt,
      updatedAt: cfg.updatedAt,
    });

    return {
      endpointId: cfg.endpointId,
      webhookUrl: `${getPublicAppBaseUrl()}/api/webhooks/google-ads/lead-form/${cfg.endpointId}`,
      webhookKey: rawKey,
      keyHint: cfg.keyHint,
      status: cfg.status,
    };
  }

  updateConfig(
    companyId: string,
    patch: {
      defaultCampaignName?: string;
      fieldMapping?: Partial<GoogleAdsFieldMapping>;
      assignmentMode?: MetaAssignmentMode;
      automaticStrategy?: MetaAutomaticStrategy;
      defaultAssigneeUid?: string;
      defaultAssigneeName?: string;
      roundRobinMembers?: RoundRobinMember[];
      hydrateEndpointId?: string;
    }
  ): ServerTenantGoogleAdsConfig {
    const cfg = this.getOrCreateConfig(companyId);
    if (patch.defaultCampaignName !== undefined) {
      cfg.defaultCampaignName = cleanText(patch.defaultCampaignName, 120) || 'Google Ads Lead Form';
    }
    if (patch.fieldMapping) {
      cfg.fieldMapping = {
        fullName: cleanText(patch.fieldMapping.fullName ?? cfg.fieldMapping.fullName, 80) || 'FULL_NAME',
        phone: cleanText(patch.fieldMapping.phone ?? cfg.fieldMapping.phone, 80) || 'PHONE_NUMBER',
        alternatePhone: cleanText(
          patch.fieldMapping.alternatePhone ?? cfg.fieldMapping.alternatePhone,
          80
        ),
        email: cleanText(patch.fieldMapping.email ?? cfg.fieldMapping.email, 80) || 'EMAIL',
        city: cleanText(patch.fieldMapping.city ?? cfg.fieldMapping.city, 80) || 'CITY',
        productInterest: cleanText(
          patch.fieldMapping.productInterest ?? cfg.fieldMapping.productInterest,
          80
        ),
        notesSummary: cleanText(
          patch.fieldMapping.notesSummary ?? cfg.fieldMapping.notesSummary,
          80
        ),
      };
    }
    if (patch.assignmentMode === 'automatic' || patch.assignmentMode === 'manual') {
      cfg.assignmentMode = patch.assignmentMode;
    }
    if (
      patch.automaticStrategy === 'default_executive' ||
      patch.automaticStrategy === 'round_robin'
    ) {
      cfg.automaticStrategy = patch.automaticStrategy;
    }
    if (patch.defaultAssigneeUid !== undefined) {
      cfg.defaultAssigneeUid = cleanText(patch.defaultAssigneeUid, 128) || 'unassigned';
    }
    if (patch.defaultAssigneeName !== undefined) {
      cfg.defaultAssigneeName = cleanText(patch.defaultAssigneeName, 100) || 'Unassigned';
    }
    if (Array.isArray(patch.roundRobinMembers)) {
      cfg.roundRobinMembers = patch.roundRobinMembers
        .filter((m) => Boolean(m.uid && m.displayName))
        .map((m) => ({
          uid: cleanText(m.uid, 128),
          displayName: cleanText(m.displayName, 100),
        }))
        .slice(0, 100);
    }
    if (
      patch.hydrateEndpointId &&
      !cfg.endpointId &&
      /^gads_[a-f0-9]{16,40}$/.test(patch.hydrateEndpointId)
    ) {
      const owner = this.endpointToCompany.get(patch.hydrateEndpointId);
      if (!owner || owner === companyId) {
        cfg.endpointId = patch.hydrateEndpointId;
        this.endpointToCompany.set(patch.hydrateEndpointId, companyId);
      }
    }
    cfg.updatedAt = new Date().toISOString();
    return cfg;
  }

  /**
   * Returns strictly sanitized config & events for UI — NEVER returns the raw webhook key!
   */
  getSanitizedStatus(companyId: string) {
    const cfg = this.getOrCreateConfig(companyId);
    const hasKeyOnServer = Boolean(cfg.encryptedWebhookKey);
    const derivedStatus: GoogleAdsConnectionStatus = !cfg.endpointId || !hasKeyOnServer
      ? 'not_configured'
      : cfg.status;

    return {
      companyId,
      webhookUrl: cfg.endpointId
        ? `${getPublicAppBaseUrl()}/api/webhooks/google-ads/lead-form/${cfg.endpointId}`
        : '',
      connection: {
        status: derivedStatus,
        endpointId: cfg.endpointId,
        keyConfigured: hasKeyOnServer,
        keyHint: cfg.keyHint,
        defaultCampaignName: cfg.defaultCampaignName,
        fieldMapping: { ...cfg.fieldMapping },
        assignmentMode: cfg.assignmentMode,
        automaticStrategy: cfg.automaticStrategy,
        defaultAssigneeUid: cfg.defaultAssigneeUid,
        defaultAssigneeName: cfg.defaultAssigneeName,
        lastSubmissionAt: cfg.lastSubmissionAt,
        lastLeadId: cfg.lastLeadId,
        lastCrmLeadId: cfg.lastCrmLeadId,
        totalLeadsCaptured: cfg.totalLeadsCaptured,
        lastTestAt: cfg.lastTestAt,
        lastTestStatus: cfg.lastTestStatus,
        updatedAt: cfg.updatedAt,
      },
      events: (this.eventLogsByCompany.get(companyId) || []).slice(0, 40),
      pendingCapturedLeads: [...(this.pendingCapturedLeadsByCompany.get(companyId) || [])],
    };
  }

  getDecryptedKeyForInternalTest(companyId: string): string {
    const cfg = this.getOrCreateConfig(companyId);
    if (!cfg.encryptedWebhookKey) return '';
    try {
      return decryptSecret(cfg.encryptedWebhookKey);
    } catch {
      return '';
    }
  }

  recordEventLog(log: ServerIntegrationEventRecord): void {
    const sanitized: ServerIntegrationEventRecord = {
      ...log,
      errorMessage: sanitizeServerLogMessage(log.errorMessage),
    };
    this.touched.add(sanitized.companyId);
    const list = this.eventLogsByCompany.get(sanitized.companyId) || [];
    list.unshift(sanitized);
    this.eventLogsByCompany.set(sanitized.companyId, list.slice(0, 100));
  }

  acknowledgeCapturedLeads(companyId: string, captureIds: string[]): number {
    const current = this.pendingCapturedLeadsByCompany.get(companyId) || [];
    const ackSet = new Set(captureIds);
    const remaining = current.filter((item) => !ackSet.has(item.captureId));
    this.pendingCapturedLeadsByCompany.set(companyId, remaining);
    return current.length - remaining.length;
  }

  /**
   * Processes an incoming Google Ads Lead Form webhook delivery.
   * Resolves tenant strictly from server-side endpointId -> companyId (ignores any external companyId).
   * Validates google_key using constant-time comparison before accepting payload.
   */
  async processWebhookDelivery(params: {
    endpointId: string;
    payload: unknown;
    isSynthetic?: boolean;
  }): Promise<GoogleAdsIngestionOutcome> {
    const isSynthetic = Boolean(params.isSynthetic);
    const endpointId = cleanText(params.endpointId, 80);
    const companyId = this.endpointToCompany.get(endpointId) || '';

    if (!endpointId || !companyId) {
      return {
        httpStatus: 404,
        accepted: false,
        isSynthetic,
        isGoogleOfficialTest: false,
        processed: false,
        duplicateSkipped: false,
        errorCode: 'UNKNOWN_WEBHOOK_ENDPOINT',
        detail: 'Webhook endpoint is not recognized or not provisioned for any active workspace.',
      };
    }

    const cfg = this.getOrCreateConfig(companyId);
    const nowIso = new Date().toISOString();

    if (!cfg.encryptedWebhookKey) {
      const evt: ServerIntegrationEventRecord = {
        id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'google_ads',
        eventType: isSynthetic ? 'synthetic_test' : 'api_error',
        status: 'failed',
        providerLeadId: '',
        pageId: endpointId.slice(0, 64),
        formId: '',
        errorCode: 'WEBHOOK_KEY_NOT_CONFIGURED',
        errorMessage: 'Webhook rejected: Google Ads webhook key is not configured on the server.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 503,
        accepted: false,
        isSynthetic,
        isGoogleOfficialTest: false,
        processed: false,
        duplicateSkipped: false,
        errorCode: evt.errorCode,
        detail: evt.errorMessage,
        event: evt,
      };
    }

    // Validate JSON object shape
    if (!params.payload || typeof params.payload !== 'object' || Array.isArray(params.payload)) {
      const evt: ServerIntegrationEventRecord = {
        id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'google_ads',
        eventType: isSynthetic ? 'synthetic_test' : 'api_error',
        status: 'failed',
        providerLeadId: '',
        pageId: endpointId.slice(0, 64),
        formId: '',
        errorCode: 'MALFORMED_PAYLOAD',
        errorMessage: 'Rejected malformed Google Ads webhook payload: expected JSON object.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        isGoogleOfficialTest: false,
        processed: false,
        duplicateSkipped: false,
        errorCode: evt.errorCode,
        detail: evt.errorMessage,
        event: evt,
      };
    }

    const body = params.payload as GoogleAdsLeadFormWebhookPayload;
    const providedKey = typeof body.google_key === 'string' ? body.google_key.trim() : '';
    let expectedKey = '';
    try {
      expectedKey = decryptSecret(cfg.encryptedWebhookKey);
    } catch {
      expectedKey = '';
    }

    // Server-side constant-time webhook key validation (HTTP 401 on mismatch)
    if (!providedKey || !expectedKey || !timingSafeCompare(expectedKey, providedKey)) {
      const evt: ServerIntegrationEventRecord = {
        id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'google_ads',
        eventType: isSynthetic ? 'synthetic_test' : 'api_error',
        status: 'failed',
        providerLeadId: cleanText(body.lead_id, 128),
        pageId: endpointId.slice(0, 64),
        formId: cleanText(body.form_id, 64),
        errorCode: 'INVALID_WEBHOOK_KEY',
        errorMessage: 'Webhook rejected: missing or invalid Google Ads google_key.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 401,
        accepted: false,
        isSynthetic,
        isGoogleOfficialTest: false,
        processed: false,
        duplicateSkipped: false,
        errorCode: evt.errorCode,
        detail: evt.errorMessage,
        event: evt,
      };
    }

    const leadId = cleanText(body.lead_id, 128);
    const formId = cleanText(body.form_id, 64);
    const campaignId = cleanText(body.campaign_id, 64);
    const adGroupId = cleanText(body.adgroup_id, 64);
    const creativeId = cleanText(body.creative_id, 64);
    const gclid = cleanText(body.gcl_id, 150);
    const isGoogleOfficialTest = Boolean(body.is_test);

    if (!leadId || !Array.isArray(body.user_column_data) || body.user_column_data.length === 0) {
      const evt: ServerIntegrationEventRecord = {
        id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'google_ads',
        eventType: isSynthetic ? 'synthetic_test' : 'api_error',
        status: 'failed',
        providerLeadId: leadId,
        pageId: endpointId.slice(0, 64),
        formId,
        errorCode: 'MALFORMED_LEAD_FIELDS',
        errorMessage: 'Rejected Google Ads submission: missing lead_id or user_column_data array.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        isGoogleOfficialTest,
        processed: false,
        duplicateSkipped: false,
        errorCode: evt.errorCode,
        detail: evt.errorMessage,
        event: evt,
      };
    }

    // Map & validate lead fields
    const mapped = applyGoogleAdsFieldMapping(body.user_column_data, cfg.fieldMapping);
    const phoneNormalized = normalizePhoneKey(mapped.phone);
    const emailNormalized = normalizeEmailKey(mapped.email);

    if (mapped.fullName.length < 2) {
      const evt: ServerIntegrationEventRecord = {
        id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'google_ads',
        eventType: isSynthetic ? 'synthetic_test' : 'api_error',
        status: 'failed',
        providerLeadId: leadId,
        pageId: endpointId.slice(0, 64),
        formId,
        errorCode: 'MISSING_CUSTOMER_NAME',
        errorMessage: 'Rejected Google Ads submission: mapped customer name is missing or under 2 characters.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        isGoogleOfficialTest,
        processed: false,
        duplicateSkipped: false,
        errorCode: evt.errorCode,
        detail: evt.errorMessage,
        event: evt,
      };
    }

    if (!phoneNormalized && (!emailNormalized || !EMAIL_PATTERN.test(emailNormalized))) {
      const evt: ServerIntegrationEventRecord = {
        id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'google_ads',
        eventType: isSynthetic ? 'synthetic_test' : 'api_error',
        status: 'failed',
        providerLeadId: leadId,
        pageId: endpointId.slice(0, 64),
        formId,
        errorCode: 'MISSING_CONTACT_INFO',
        errorMessage: 'Rejected Google Ads submission: at least one valid phone number or email address is required.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        isGoogleOfficialTest,
        processed: false,
        duplicateSkipped: false,
        errorCode: evt.errorCode,
        detail: evt.errorMessage,
        event: evt,
      };
    }

    // Provider lead_id deduplication + concurrency-safe round-robin assignment inside per-company lock
    let duplicateSkipped = false;
    let assignee = { uid: 'unassigned', name: 'Unassigned', slotIndex: -1 };

    await this.coordinator.withCompanyLock(companyId, () => {
      const seenSet = this.processedLeadIdsByCompany.get(companyId) || new Set<string>();
      if (seenSet.has(leadId)) {
        duplicateSkipped = true;
        return;
      }
      seenSet.add(leadId);
      this.processedLeadIdsByCompany.set(companyId, seenSet);
    });

    const skipDuplicate = (): GoogleAdsIngestionOutcome => {
      const dupEvt: ServerIntegrationEventRecord = {
        id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'google_ads',
        eventType: isSynthetic ? 'synthetic_test' : 'live_webhook',
        status: 'duplicate_skipped',
        providerLeadId: leadId,
        pageId: endpointId.slice(0, 64),
        formId,
        errorCode: 'DUPLICATE_GOOGLE_LEAD_ID',
        errorMessage: `Idempotency check skipped already-processed Google Ads lead_id ${leadId}.`,
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(dupEvt);
      return {
        httpStatus: 200,
        accepted: true,
        isSynthetic,
        isGoogleOfficialTest,
        processed: false,
        duplicateSkipped: true,
        errorCode: dupEvt.errorCode,
        detail: dupEvt.errorMessage,
        event: dupEvt,
      };
    };
    if (duplicateSkipped) return skipDuplicate();

    if (this.leadSink) {
      cfg.roundRobinMembers = await this.leadSink.activeMembers(companyId, true).catch(() => cfg.roundRobinMembers);
    }
    assignee = await this.coordinator.allocateAssignee(companyId, 'shared', {
      assignmentMode: cfg.assignmentMode,
      automaticStrategy: cfg.automaticStrategy,
      defaultAssigneeUid: cfg.defaultAssigneeUid,
      defaultAssigneeName: cfg.defaultAssigneeName,
      roundRobinMembers: cfg.roundRobinMembers,
    });

    const campaignName = campaignId
      ? `Google Ads Campaign ${campaignId}`.slice(0, 120)
      : cfg.defaultCampaignName || 'Google Ads Lead Form';

    const captured: CapturedExternalLeadPayload = {
      captureId: `gcap_${crypto.randomBytes(8).toString('hex')}`,
      provider: 'google_ads',
      source: 'Google Ads',
      companyId,
      providerLeadId: leadId,
      formId,
      formName: formId ? `Google Lead Form ${formId}` : 'Google Ads Lead Form',
      campaignId,
      campaignName,
      adGroupId,
      creativeId,
      gclid,
      fullName: mapped.fullName,
      phone: mapped.phone,
      alternatePhone: mapped.alternatePhone,
      email: mapped.email,
      city: mapped.city,
      productInterest: mapped.productInterest,
      notesSummary: mapped.notesSummary,
      phoneNormalized,
      emailNormalized,
      assignedToUid: assignee.uid,
      assignedToName: assignee.name,
      isSynthetic,
      capturedAt: nowIso,
    };

    let saved: SavedLead | null = null;
    if (this.leadSink) {
      try {
        saved = await this.leadSink.save(captured);
      } catch (err) {
        console.error('[google-ads] lead could not be saved:', err instanceof Error ? err.message : err);
        // Forget the delivery and answer with an error, so that Google Ads sends it again.
        this.processedLeadIdsByCompany.get(companyId)?.delete(leadId);
        const failEvt: ServerIntegrationEventRecord = {
          id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
          companyId,
          provider: 'google_ads',
          eventType: isSynthetic ? 'synthetic_test' : 'api_error',
          status: 'failed',
          providerLeadId: leadId,
          pageId: endpointId.slice(0, 64),
          formId,
          errorCode: 'LEAD_SAVE_FAILED',
          errorMessage: 'The lead could not be saved. Google Ads was asked to send it again.',
          retryCount: 0,
          isSynthetic,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        this.recordEventLog(failEvt);
        return {
          httpStatus: 500,
          accepted: false,
          isSynthetic,
          isGoogleOfficialTest,
          processed: false,
          duplicateSkipped: false,
          errorCode: failEvt.errorCode,
          detail: failEvt.errorMessage,
          event: failEvt,
        };
      }
      // Already in the database, e.g. received before a restart or by another server process.
      if (saved.outcome === 'duplicate') return skipDuplicate();
      cfg.lastCrmLeadId = saved.leadId;
    } else {
      const queue = this.pendingCapturedLeadsByCompany.get(companyId) || [];
      queue.push(captured);
      this.pendingCapturedLeadsByCompany.set(companyId, queue.slice(-200));
    }

    // Only transition to 'connected' on genuine external webhook delivery (NOT CRM synthetic simulator!)
    if (!isSynthetic) {
      cfg.status = 'connected';
      cfg.lastSubmissionAt = nowIso;
      cfg.totalLeadsCaptured += 1;
    } else {
      cfg.lastTestAt = nowIso;
      cfg.lastTestStatus = `Test submission captured (${leadId})`;
    }
    cfg.lastLeadId = leadId;
    cfg.updatedAt = nowIso;

    // Sanitized event log — ZERO raw customer PII (no phone, no email, no message body)
    const okEvt: ServerIntegrationEventRecord = {
      id: `gads_evt_${crypto.randomBytes(8).toString('hex')}`,
      companyId,
      provider: 'google_ads',
      eventType: isSynthetic ? 'synthetic_test' : 'live_webhook',
      status: 'processed',
      providerLeadId: leadId,
      pageId: endpointId.slice(0, 64),
      formId,
      errorCode: '',
      errorMessage: `${isSynthetic ? '[TEST SUBMISSION] ' : isGoogleOfficialTest ? '[GOOGLE TEST WEBHOOK] ' : ''}Captured Google Ads lead (${leadId}) for campaign ${campaignId || 'untagged'}; assigned to ${assignee.name}.`,
      retryCount: 0,
      isSynthetic,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.recordEventLog(okEvt);

    return {
      httpStatus: 200,
      accepted: true,
      isSynthetic,
      isGoogleOfficialTest,
      processed: true,
      duplicateSkipped: false,
      errorCode: '',
      detail: okEvt.errorMessage,
      capturedLead: captured,
      event: okEvt,
    };
  }
}

// ============================================================================
// 2. Secure Public Website Lead Capture Engine (Rate Limit + Spam Protection)
// ============================================================================

export interface WebsiteLeadSubmissionInput {
  name?: unknown;
  fullName?: unknown;
  phone?: unknown;
  mobile?: unknown;
  alternatePhone?: unknown;
  email?: unknown;
  city?: unknown;
  product?: unknown;
  productInterest?: unknown;
  service?: unknown;
  message?: unknown;
  notes?: unknown;
  consent?: unknown;
  consentText?: unknown;
  utm_source?: unknown;
  utm_medium?: unknown;
  utm_campaign?: unknown;
  utm_content?: unknown;
  utm_term?: unknown;
  gclid?: unknown;
  // Spam protection fields (honeypot & form render timestamp)
  _hp?: unknown;
  website_url?: unknown;
  fax_number?: unknown;
  company_website_hp?: unknown;
  _ts?: unknown;
  _formLoadedAt?: unknown;
  // External tenant/company fields are ALWAYS ignored!
  companyId?: unknown;
  tenantId?: unknown;
}

export interface ServerTenantWebsiteCaptureConfig {
  companyId: string;
  status: WebsiteCaptureStatus;
  enabled: boolean;
  formToken: string;
  formLabel: string;
  allowedOrigins: string[];
  requireConsent: boolean;
  honeypotEnabled: boolean;
  defaultCampaignName: string;
  assignmentMode: MetaAssignmentMode;
  automaticStrategy: MetaAutomaticStrategy;
  defaultAssigneeUid: string;
  defaultAssigneeName: string;
  roundRobinMembers: RoundRobinMember[];
  lastSubmissionAt: string;
  lastLeadId: string;
  /** CRM id of the lead saved from the last submission. */
  lastCrmLeadId: string;
  totalLeadsCaptured: number;
  spamBlockedCount: number;
  rateLimitedCount: number;
  updatedAt: string;
}

export interface WebsiteCaptureOutcome {
  httpStatus: number;
  accepted: boolean;
  isSynthetic: boolean;
  processed: boolean;
  duplicateSkipped: boolean;
  spamBlocked: boolean;
  rateLimited: boolean;
  retryAfterSeconds?: number;
  errorCode: string;
  detail: string;
  capturedLead?: CapturedExternalLeadPayload;
  event?: ServerIntegrationEventRecord;
}

export class WebsiteLeadCaptureEngine {
  private configsByCompany = new Map<string, ServerTenantWebsiteCaptureConfig>();
  // Strict server-side routing: publishable formToken -> companyId (NEVER trusts external companyId)
  private tokenToCompany = new Map<string, string>();
  // Sliding-window rate limiters: key -> timestamps (ms)
  private ipRateWindows = new Map<string, number[]>();
  private tokenRateWindows = new Map<string, number[]>();
  // Short-window duplicate burst guard: `${companyId}:${fingerprint}` -> expiry ms
  private recentSubmissions = new Map<string, number>();
  private eventLogsByCompany = new Map<string, ServerIntegrationEventRecord[]>();
  private pendingCapturedLeadsByCompany = new Map<string, CapturedExternalLeadPayload[]>();
  private coordinator: RoundRobinCoordinator;
  private maxPerIpPerMinute: number;
  private maxPerTokenPerMinute: number;

  /** Saves each lead to the database as it arrives. Without it, leads wait in memory for a browser. */
  leadSink: LeadSink | null = null;
  private touched = new Set<string>();

  exportState(companyId: string): Record<string, unknown> {
    return {
      ...(this.configsByCompany.get(companyId) ?? this.getOrCreateConfig(companyId)),
      _events: this.eventLogsByCompany.get(companyId) || [],
      _cursor: this.coordinator.getSharedCursor(companyId),
    };
  }

  importState(companyId: string, state: Record<string, unknown>): void {
    const { _events, _cursor, ...config } = state;
    const cfg = this.getOrCreateConfig(companyId);
    if (this.tokenToCompany.get(cfg.formToken) === companyId) this.tokenToCompany.delete(cfg.formToken);
    // Updated in place: a request in progress may hold this object.
    Object.assign(cfg, config, { companyId });
    if (cfg.formToken) this.tokenToCompany.set(cfg.formToken, companyId);
    this.eventLogsByCompany.set(companyId, (_events as ServerIntegrationEventRecord[]) || []);
    this.coordinator.advanceSharedCursor(companyId, Number(_cursor) || 0);
  }

  takeTouched(): string[] {
    const ids = [...this.touched];
    this.touched.clear();
    return ids;
  }

  constructor(options?: {
    coordinator?: RoundRobinCoordinator;
    maxPerIpPerMinute?: number;
    maxPerTokenPerMinute?: number;
  }) {
    this.coordinator = options?.coordinator || sharedRoundRobinCoordinator;
    this.maxPerIpPerMinute = options?.maxPerIpPerMinute ?? 10;
    this.maxPerTokenPerMinute = options?.maxPerTokenPerMinute ?? 60;
  }

  getOrCreateConfig(companyId: string): ServerTenantWebsiteCaptureConfig {
    this.touched.add(companyId);
    const existing = this.configsByCompany.get(companyId);
    if (existing) return existing;

    const fresh: ServerTenantWebsiteCaptureConfig = {
      companyId,
      status: 'not_configured',
      enabled: false,
      formToken: '',
      formLabel: 'Website Enquiry Form',
      allowedOrigins: [],
      requireConsent: false,
      honeypotEnabled: true,
      defaultCampaignName: 'Website Enquiry',
      assignmentMode: 'automatic',
      automaticStrategy: 'default_executive',
      defaultAssigneeUid: 'unassigned',
      defaultAssigneeName: 'Unassigned',
      roundRobinMembers: [],
      lastSubmissionAt: '',
      lastLeadId: '',
      lastCrmLeadId: '',
      totalLeadsCaptured: 0,
      spamBlockedCount: 0,
      rateLimitedCount: 0,
      updatedAt: new Date().toISOString(),
    };
    this.configsByCompany.set(companyId, fresh);
    return fresh;
  }

  provisionOrRotateToken(
    companyId: string,
    options?: { enable?: boolean }
  ): {
    formToken: string;
    endpointUrl: string;
    status: WebsiteCaptureStatus;
    enabled: boolean;
  } {
    const cfg = this.getOrCreateConfig(companyId);
    if (cfg.formToken && this.tokenToCompany.get(cfg.formToken) === companyId) {
      this.tokenToCompany.delete(cfg.formToken);
    }

    cfg.formToken = `web_${crypto.randomBytes(12).toString('hex')}`;
    this.tokenToCompany.set(cfg.formToken, companyId);
    cfg.enabled = options?.enable !== undefined ? options.enable : true;
    cfg.status = cfg.enabled ? 'ready' : 'disabled';
    cfg.updatedAt = new Date().toISOString();

    this.recordEventLog({
      id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
      companyId,
      provider: 'website_capture',
      eventType: 'oauth',
      status: 'resolved',
      providerLeadId: '',
      pageId: cfg.formToken.slice(0, 64),
      formId: cfg.formLabel.slice(0, 64),
      errorCode: '',
      errorMessage: `Provisioned public website form endpoint (${cfg.enabled ? 'Ready — awaiting first live submission' : 'Disabled'}).`,
      retryCount: 0,
      isSynthetic: false,
      createdAt: cfg.updatedAt,
      updatedAt: cfg.updatedAt,
    });

    return {
      formToken: cfg.formToken,
      endpointUrl: `${getPublicAppBaseUrl()}/api/public/website-leads/${cfg.formToken}`,
      status: cfg.status,
      enabled: cfg.enabled,
    };
  }

  updateConfig(
    companyId: string,
    patch: {
      enabled?: boolean;
      formLabel?: string;
      allowedOrigins?: string[];
      requireConsent?: boolean;
      honeypotEnabled?: boolean;
      defaultCampaignName?: string;
      assignmentMode?: MetaAssignmentMode;
      automaticStrategy?: MetaAutomaticStrategy;
      defaultAssigneeUid?: string;
      defaultAssigneeName?: string;
      roundRobinMembers?: RoundRobinMember[];
      hydrateFormToken?: string;
    }
  ): ServerTenantWebsiteCaptureConfig {
    const cfg = this.getOrCreateConfig(companyId);

    if (
      patch.hydrateFormToken &&
      !cfg.formToken &&
      /^web_[a-f0-9]{16,40}$/.test(patch.hydrateFormToken)
    ) {
      const owner = this.tokenToCompany.get(patch.hydrateFormToken);
      if (!owner || owner === companyId) {
        cfg.formToken = patch.hydrateFormToken;
        this.tokenToCompany.set(patch.hydrateFormToken, companyId);
      }
    }

    if (patch.enabled !== undefined) {
      cfg.enabled = Boolean(patch.enabled);
      if (!cfg.formToken) {
        cfg.status = 'not_configured';
      } else if (!cfg.enabled) {
        cfg.status = 'disabled';
      } else if (cfg.lastSubmissionAt) {
        cfg.status = 'connected';
      } else {
        cfg.status = 'ready';
      }
    }
    if (patch.formLabel !== undefined) {
      cfg.formLabel = cleanText(patch.formLabel, 120) || 'Website Enquiry Form';
    }
    if (Array.isArray(patch.allowedOrigins)) {
      cfg.allowedOrigins = patch.allowedOrigins
        .map((o) => cleanText(o, 200).replace(/\/+$/, ''))
        .filter((o) => SAFE_ORIGIN_PATTERN.test(o))
        .slice(0, 10);
    }
    if (patch.requireConsent !== undefined) cfg.requireConsent = Boolean(patch.requireConsent);
    if (patch.honeypotEnabled !== undefined) cfg.honeypotEnabled = Boolean(patch.honeypotEnabled);
    if (patch.defaultCampaignName !== undefined) {
      cfg.defaultCampaignName = cleanText(patch.defaultCampaignName, 120) || 'Website Enquiry';
    }
    if (patch.assignmentMode === 'automatic' || patch.assignmentMode === 'manual') {
      cfg.assignmentMode = patch.assignmentMode;
    }
    if (
      patch.automaticStrategy === 'default_executive' ||
      patch.automaticStrategy === 'round_robin'
    ) {
      cfg.automaticStrategy = patch.automaticStrategy;
    }
    if (patch.defaultAssigneeUid !== undefined) {
      cfg.defaultAssigneeUid = cleanText(patch.defaultAssigneeUid, 128) || 'unassigned';
    }
    if (patch.defaultAssigneeName !== undefined) {
      cfg.defaultAssigneeName = cleanText(patch.defaultAssigneeName, 100) || 'Unassigned';
    }
    if (Array.isArray(patch.roundRobinMembers)) {
      cfg.roundRobinMembers = patch.roundRobinMembers
        .filter((m) => Boolean(m.uid && m.displayName))
        .map((m) => ({
          uid: cleanText(m.uid, 128),
          displayName: cleanText(m.displayName, 100),
        }))
        .slice(0, 100);
    }

    cfg.updatedAt = new Date().toISOString();
    return cfg;
  }

  resolveCorsOriginForToken(formToken: string, requestOrigin: string | undefined): string | null {
    const companyId = this.tokenToCompany.get(cleanText(formToken, 80));
    if (!companyId) return null;
    const cfg = this.configsByCompany.get(companyId);
    if (!cfg || !cfg.enabled) return null;

    const cleanOrigin = cleanText(requestOrigin, 200).replace(/\/+$/, '');
    if (cfg.allowedOrigins.length === 0) {
      return cleanOrigin && SAFE_ORIGIN_PATTERN.test(cleanOrigin) ? cleanOrigin : '*';
    }
    if (cleanOrigin && cfg.allowedOrigins.includes(cleanOrigin)) {
      return cleanOrigin;
    }
    return null;
  }

  getSanitizedStatus(companyId: string) {
    const cfg = this.getOrCreateConfig(companyId);
    const derivedStatus: WebsiteCaptureStatus = !cfg.formToken
      ? 'not_configured'
      : !cfg.enabled
        ? 'disabled'
        : cfg.lastSubmissionAt
          ? 'connected'
          : 'ready';

    return {
      companyId,
      endpointUrl: cfg.formToken
        ? `${getPublicAppBaseUrl()}/api/public/website-leads/${cfg.formToken}`
        : '',
      connection: {
        status: derivedStatus,
        enabled: cfg.enabled,
        formToken: cfg.formToken,
        formLabel: cfg.formLabel,
        allowedOrigins: [...cfg.allowedOrigins],
        requireConsent: cfg.requireConsent,
        honeypotEnabled: cfg.honeypotEnabled,
        defaultCampaignName: cfg.defaultCampaignName,
        assignmentMode: cfg.assignmentMode,
        automaticStrategy: cfg.automaticStrategy,
        defaultAssigneeUid: cfg.defaultAssigneeUid,
        defaultAssigneeName: cfg.defaultAssigneeName,
        lastSubmissionAt: cfg.lastSubmissionAt,
        lastLeadId: cfg.lastLeadId,
        lastCrmLeadId: cfg.lastCrmLeadId,
        totalLeadsCaptured: cfg.totalLeadsCaptured,
        spamBlockedCount: cfg.spamBlockedCount,
        rateLimitedCount: cfg.rateLimitedCount,
        updatedAt: cfg.updatedAt,
      },
      events: (this.eventLogsByCompany.get(companyId) || []).slice(0, 40),
      pendingCapturedLeads: [...(this.pendingCapturedLeadsByCompany.get(companyId) || [])],
    };
  }

  recordEventLog(log: ServerIntegrationEventRecord): void {
    const sanitized: ServerIntegrationEventRecord = {
      ...log,
      errorMessage: sanitizeServerLogMessage(log.errorMessage),
    };
    this.touched.add(sanitized.companyId);
    const list = this.eventLogsByCompany.get(sanitized.companyId) || [];
    list.unshift(sanitized);
    this.eventLogsByCompany.set(sanitized.companyId, list.slice(0, 100));
  }

  acknowledgeCapturedLeads(companyId: string, captureIds: string[]): number {
    const current = this.pendingCapturedLeadsByCompany.get(companyId) || [];
    const ackSet = new Set(captureIds);
    const remaining = current.filter((item) => !ackSet.has(item.captureId));
    this.pendingCapturedLeadsByCompany.set(companyId, remaining);
    return current.length - remaining.length;
  }

  private checkRateLimit(
    formToken: string,
    clientIp: string,
    nowMs: number
  ): { allowed: boolean; retryAfterSeconds: number; scope: 'ip' | 'token' | '' } {
    const windowMs = 60_000;
    const cutoff = nowMs - windowMs;

    const ipKey = `${formToken}:${clientIp || 'unknown'}`;
    const ipTimestamps = (this.ipRateWindows.get(ipKey) || []).filter((t) => t > cutoff);
    if (ipTimestamps.length >= this.maxPerIpPerMinute) {
      const oldest = ipTimestamps[0] || nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      this.ipRateWindows.set(ipKey, ipTimestamps);
      return { allowed: false, retryAfterSeconds, scope: 'ip' };
    }

    const tokTimestamps = (this.tokenRateWindows.get(formToken) || []).filter((t) => t > cutoff);
    if (tokTimestamps.length >= this.maxPerTokenPerMinute) {
      const oldest = tokTimestamps[0] || nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      this.tokenRateWindows.set(formToken, tokTimestamps);
      return { allowed: false, retryAfterSeconds, scope: 'token' };
    }

    ipTimestamps.push(nowMs);
    tokTimestamps.push(nowMs);
    this.ipRateWindows.set(ipKey, ipTimestamps);
    this.tokenRateWindows.set(formToken, tokTimestamps);
    return { allowed: true, retryAfterSeconds: 0, scope: '' };
  }

  async processPublicSubmission(params: {
    formToken: string;
    payload: unknown;
    clientIp: string;
    origin?: string;
    isSynthetic?: boolean;
    nowMs?: number;
  }): Promise<WebsiteCaptureOutcome> {
    const isSynthetic = Boolean(params.isSynthetic);
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const formToken = cleanText(params.formToken, 80);
    const companyId = this.tokenToCompany.get(formToken) || '';

    if (!formToken || !companyId) {
      return {
        httpStatus: 404,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: false,
        rateLimited: false,
        errorCode: 'INVALID_FORM_TOKEN',
        detail: 'Website capture form endpoint not found.',
      };
    }

    const cfg = this.getOrCreateConfig(companyId);
    if (!cfg.enabled) {
      return {
        httpStatus: 403,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: false,
        rateLimited: false,
        errorCode: 'FORM_DISABLED',
        detail: 'Website lead capture endpoint is currently disabled by the workspace administrator.',
      };
    }

    // 1. Origin allowlist check when configured (ignored for admin synthetic tests)
    if (!isSynthetic && cfg.allowedOrigins.length > 0) {
      const cleanOrigin = cleanText(params.origin, 200).replace(/\/+$/, '');
      if (!cleanOrigin || !cfg.allowedOrigins.includes(cleanOrigin)) {
        const evt: ServerIntegrationEventRecord = {
          id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
          companyId,
          provider: 'website_capture',
          eventType: 'spam_blocked',
          status: 'failed',
          providerLeadId: '',
          pageId: formToken.slice(0, 64),
          formId: cfg.formLabel.slice(0, 64),
          errorCode: 'ORIGIN_NOT_ALLOWED',
          errorMessage: `Blocked website submission from unauthorized origin (${cleanOrigin || 'missing Origin header'}).`,
          retryCount: 0,
          isSynthetic: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        cfg.spamBlockedCount += 1;
        this.recordEventLog(evt);
        return {
          httpStatus: 403,
          accepted: false,
          isSynthetic: false,
          processed: false,
          duplicateSkipped: false,
          spamBlocked: true,
          rateLimited: false,
          errorCode: evt.errorCode,
          detail: 'Submission origin is not on this workspace allowed domains list.',
          event: evt,
        };
      }
    }

    // 2. Sliding-window rate limit check
    const rateCheck = this.checkRateLimit(formToken, params.clientIp, nowMs);
    if (!rateCheck.allowed) {
      cfg.rateLimitedCount += 1;
      const evt: ServerIntegrationEventRecord = {
        id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'website_capture',
        eventType: 'rate_limited',
        status: 'failed',
        providerLeadId: '',
        pageId: formToken.slice(0, 64),
        formId: cfg.formLabel.slice(0, 64),
        errorCode: 'RATE_LIMITED',
        errorMessage: `Rate limit exceeded (${rateCheck.scope} window). Retry after ${rateCheck.retryAfterSeconds}s.`,
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 429,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: false,
        rateLimited: true,
        retryAfterSeconds: rateCheck.retryAfterSeconds,
        errorCode: evt.errorCode,
        detail: `Too many requests. Please retry after ${rateCheck.retryAfterSeconds} seconds.`,
        event: evt,
      };
    }

    // 3. Payload type check
    if (!params.payload || typeof params.payload !== 'object' || Array.isArray(params.payload)) {
      const evt: ServerIntegrationEventRecord = {
        id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'website_capture',
        eventType: isSynthetic ? 'synthetic_test' : 'api_error',
        status: 'failed',
        providerLeadId: '',
        pageId: formToken.slice(0, 64),
        formId: cfg.formLabel.slice(0, 64),
        errorCode: 'MALFORMED_PAYLOAD',
        errorMessage: 'Rejected website enquiry: expected JSON object body.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: false,
        rateLimited: false,
        errorCode: evt.errorCode,
        detail: evt.errorMessage,
        event: evt,
      };
    }

    const body = params.payload as WebsiteLeadSubmissionInput;

    // 4. Spam protection: Honeypot field check
    if (cfg.honeypotEnabled) {
      for (const hpKey of HONEYPOT_FIELD_NAMES) {
        const hpVal = cleanText(body[hpKey], 100);
        if (hpVal.length > 0) {
          cfg.spamBlockedCount += 1;
          const evt: ServerIntegrationEventRecord = {
            id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
            companyId,
            provider: 'website_capture',
            eventType: 'spam_blocked',
            status: 'failed',
            providerLeadId: '',
            pageId: formToken.slice(0, 64),
            formId: cfg.formLabel.slice(0, 64),
            errorCode: 'HONEYPOT_TRIGGERED',
            errorMessage: `${isSynthetic ? '[TEST] ' : ''}Blocked automated spam submission (honeypot field populated).`,
            retryCount: 0,
            isSynthetic,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          this.recordEventLog(evt);
          return {
            httpStatus: 422,
            accepted: false,
            isSynthetic,
            processed: false,
            duplicateSkipped: false,
            spamBlocked: true,
            rateLimited: false,
            errorCode: evt.errorCode,
            detail: 'Submission rejected by spam protection.',
            event: evt,
          };
        }
      }

      // 5. Spam protection: Too-fast bot submit timing check (optional _ts / _formLoadedAt ms)
      const loadedAtRaw = body._formLoadedAt ?? body._ts;
      if (loadedAtRaw !== undefined && loadedAtRaw !== null && loadedAtRaw !== '') {
        const loadedAtMs = Number(loadedAtRaw);
        if (Number.isFinite(loadedAtMs) && loadedAtMs > 0) {
          const elapsedMs = nowMs - loadedAtMs;
          if (elapsedMs >= 0 && elapsedMs < 1200) {
            cfg.spamBlockedCount += 1;
            const evt: ServerIntegrationEventRecord = {
              id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
              companyId,
              provider: 'website_capture',
              eventType: 'spam_blocked',
              status: 'failed',
              providerLeadId: '',
              pageId: formToken.slice(0, 64),
              formId: cfg.formLabel.slice(0, 64),
              errorCode: 'BOT_TIMING_TOO_FAST',
              errorMessage: 'Blocked automated submission completed faster than human interaction threshold.',
              retryCount: 0,
              isSynthetic,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
            this.recordEventLog(evt);
            return {
              httpStatus: 422,
              accepted: false,
              isSynthetic,
              processed: false,
              duplicateSkipped: false,
              spamBlocked: true,
              rateLimited: false,
              errorCode: evt.errorCode,
              detail: 'Submission rejected by spam timing protection.',
              event: evt,
            };
          }
        }
      }
    }

    // 6. Server-side input validation & normalization
    const fullName = cleanText(body.name ?? body.fullName, 120);
    const rawPhone = cleanText(body.phone ?? body.mobile, 32);
    const rawAltPhone = cleanText(body.alternatePhone, 32);
    const rawEmail = normalizeEmailKey(cleanText(body.email, 160));
    const city = cleanText(body.city, 80);
    const productInterest = cleanText(body.product ?? body.productInterest ?? body.service, 160);
    const message = cleanMultilineText(body.message ?? body.notes, 900);

    const consentGiven =
      body.consent === true ||
      body.consent === 'true' ||
      body.consent === '1' ||
      body.consent === 1 ||
      body.consent === 'yes';
    const consentText = cleanText(body.consentText, 300);

    const utmSource = cleanText(body.utm_source, 100);
    const utmMedium = cleanText(body.utm_medium, 100);
    const utmCampaign = cleanText(body.utm_campaign, 120);
    const utmContent = cleanText(body.utm_content, 120);
    const utmTerm = cleanText(body.utm_term, 120);
    const gclid = cleanText(body.gclid, 150);

    // Heuristic check against HTML/script injection & multi-link spam
    const combinedCheck = `${fullName} ${message}`;
    const urlMatches = combinedCheck.match(/https?:\/\/|www\./gi) || [];
    if (/<script\b|javascript:/i.test(combinedCheck) || urlMatches.length > 2) {
      cfg.spamBlockedCount += 1;
      const evt: ServerIntegrationEventRecord = {
        id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'website_capture',
        eventType: 'spam_blocked',
        status: 'failed',
        providerLeadId: '',
        pageId: formToken.slice(0, 64),
        formId: cfg.formLabel.slice(0, 64),
        errorCode: 'SPAM_CONTENT_BLOCKED',
        errorMessage: 'Blocked website submission containing disallowed script tags or excessive external links.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(evt);
      return {
        httpStatus: 422,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: true,
        rateLimited: false,
        errorCode: evt.errorCode,
        detail: 'Submission rejected by spam content filter.',
        event: evt,
      };
    }

    if (fullName.length < 2) {
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: false,
        rateLimited: false,
        errorCode: 'INVALID_NAME',
        detail: 'Customer name is required and must be at least 2 characters.',
      };
    }

    const phone = formatNormalizedPhoneDisplay(rawPhone);
    const alternatePhone = formatNormalizedPhoneDisplay(rawAltPhone);
    const phoneNormalized = normalizePhoneKey(phone);
    if (rawEmail && !EMAIL_PATTERN.test(rawEmail)) {
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: false,
        rateLimited: false,
        errorCode: 'INVALID_EMAIL',
        detail: 'Provided email address format is invalid.',
      };
    }

    if (!phoneNormalized && !rawEmail) {
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: false,
        rateLimited: false,
        errorCode: 'MISSING_CONTACT_INFO',
        detail: 'Provide at least a valid phone number or email address.',
      };
    }

    if (cfg.requireConsent && !consentGiven) {
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        processed: false,
        duplicateSkipped: false,
        spamBlocked: false,
        rateLimited: false,
        errorCode: 'CONSENT_REQUIRED',
        detail: 'Customer marketing/contact consent is required for this form.',
      };
    }

    // 7. Short-window duplicate burst guard (10 min window per company + normalized phone/email)
    const dedupeFingerprint = `${companyId}:${phoneNormalized || rawEmail}`;
    let duplicateSkipped = false;
    await this.coordinator.withCompanyLock(companyId, () => {
      // Prune expired entries lazily
      for (const [k, exp] of this.recentSubmissions.entries()) {
        if (exp <= nowMs) this.recentSubmissions.delete(k);
      }
      const existingExp = this.recentSubmissions.get(dedupeFingerprint);
      if (existingExp && existingExp > nowMs) {
        duplicateSkipped = true;
        return;
      }
      this.recentSubmissions.set(dedupeFingerprint, nowMs + 10 * 60 * 1000);
    });

    if (duplicateSkipped) {
      const dupEvt: ServerIntegrationEventRecord = {
        id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
        companyId,
        provider: 'website_capture',
        eventType: isSynthetic ? 'synthetic_test' : 'public_form',
        status: 'duplicate_skipped',
        providerLeadId: '',
        pageId: formToken.slice(0, 64),
        formId: cfg.formLabel.slice(0, 64),
        errorCode: 'DUPLICATE_SUBMISSION_BURST',
        errorMessage: 'Duplicate website enquiry within 10-minute window skipped idempotently.',
        retryCount: 0,
        isSynthetic,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      this.recordEventLog(dupEvt);
      return {
        httpStatus: 200,
        accepted: true,
        isSynthetic,
        processed: false,
        duplicateSkipped: true,
        spamBlocked: false,
        rateLimited: false,
        errorCode: dupEvt.errorCode,
        detail: 'Enquiry already received.',
        event: dupEvt,
      };
    }

    if (this.leadSink) {
      cfg.roundRobinMembers = await this.leadSink.activeMembers(companyId, true).catch(() => cfg.roundRobinMembers);
    }

    // 8. Concurrency-safe assignment allocation (shared company-wide round-robin cursor)
    const assignee = await this.coordinator.allocateAssignee(companyId, 'shared', {
      assignmentMode: cfg.assignmentMode,
      automaticStrategy: cfg.automaticStrategy,
      defaultAssigneeUid: cfg.defaultAssigneeUid,
      defaultAssigneeName: cfg.defaultAssigneeName,
      roundRobinMembers: cfg.roundRobinMembers,
    });

    const submissionId = `websub_${crypto.randomBytes(8).toString('hex')}`;
    const campaignName = utmCampaign || cfg.defaultCampaignName || 'Website Enquiry';

    const captured: CapturedExternalLeadPayload = {
      captureId: `wcap_${crypto.randomBytes(8).toString('hex')}`,
      provider: 'website_capture',
      source: 'Website',
      companyId,
      providerLeadId: submissionId,
      formId: formToken.slice(0, 64),
      formName: cfg.formLabel,
      campaignId: '',
      campaignName: campaignName.slice(0, 120),
      utmSource,
      utmMedium,
      utmCampaign,
      utmContent,
      utmTerm,
      gclid,
      consentGiven,
      consentText: consentText || (consentGiven ? 'Website form consent confirmed' : ''),
      fullName,
      phone,
      alternatePhone,
      email: rawEmail,
      city,
      productInterest,
      notesSummary: message,
      phoneNormalized,
      emailNormalized: rawEmail,
      assignedToUid: assignee.uid,
      assignedToName: assignee.name,
      isSynthetic,
      capturedAt: nowIso,
    };

    let saved: SavedLead | null = null;
    if (this.leadSink) {
      try {
        saved = await this.leadSink.save(captured);
      } catch (err) {
        console.error('[website-capture] lead could not be saved:', err instanceof Error ? err.message : err);
        // Let the visitor submit the same details again straight away.
        this.recentSubmissions.delete(dedupeFingerprint);
        const failEvt: ServerIntegrationEventRecord = {
          id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
          companyId,
          provider: 'website_capture',
          eventType: isSynthetic ? 'synthetic_test' : 'api_error',
          status: 'failed',
          providerLeadId: submissionId,
          pageId: formToken.slice(0, 64),
          formId: cfg.formLabel.slice(0, 64),
          errorCode: 'LEAD_SAVE_FAILED',
          errorMessage: 'The website enquiry could not be saved. The visitor was asked to try again.',
          retryCount: 0,
          isSynthetic,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        this.recordEventLog(failEvt);
        return {
          httpStatus: 500,
          accepted: false,
          isSynthetic,
          processed: false,
          duplicateSkipped: false,
          spamBlocked: false,
          rateLimited: false,
          errorCode: failEvt.errorCode,
          detail: 'We could not save your enquiry. Please try again.',
          event: failEvt,
        };
      }
      cfg.lastCrmLeadId = saved.leadId;
    } else {
      const queue = this.pendingCapturedLeadsByCompany.get(companyId) || [];
      queue.push(captured);
      this.pendingCapturedLeadsByCompany.set(companyId, queue.slice(-200));
    }

    if (!isSynthetic) {
      cfg.status = 'connected';
      cfg.lastSubmissionAt = nowIso;
      cfg.totalLeadsCaptured += 1;
    }
    cfg.lastLeadId = submissionId;
    cfg.updatedAt = nowIso;

    // Sanitized event log — ZERO raw customer PII (no name/phone/email/message)
    const okEvt: ServerIntegrationEventRecord = {
      id: `web_evt_${crypto.randomBytes(8).toString('hex')}`,
      companyId,
      provider: 'website_capture',
      eventType: isSynthetic ? 'synthetic_test' : 'public_form',
      status: 'processed',
      providerLeadId: submissionId,
      pageId: formToken.slice(0, 64),
      formId: cfg.formLabel.slice(0, 64),
      errorCode: '',
      errorMessage: `${isSynthetic ? '[TEST FORM] ' : ''}Captured website enquiry (${submissionId}, source: ${utmSource || 'direct'}, consent: ${consentGiven ? 'yes' : 'no'}); assigned to ${assignee.name}.`,
      retryCount: 0,
      isSynthetic,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.recordEventLog(okEvt);

    return {
      httpStatus: 201,
      accepted: true,
      isSynthetic,
      processed: true,
      duplicateSkipped: false,
      spamBlocked: false,
      rateLimited: false,
      errorCode: '',
      detail: 'Enquiry received successfully.',
      capturedLead: captured,
      event: okEvt,
    };
  }
}

export const googleAdsLeadEngine = new GoogleAdsLeadEngine(sharedRoundRobinCoordinator);
export const websiteLeadCaptureEngine = new WebsiteLeadCaptureEngine({
  coordinator: sharedRoundRobinCoordinator,
});
