import crypto from 'node:crypto';
import type {
  CapturedMetaLeadPayload,
  IntegrationEventStatus,
  IntegrationEventType,
  MetaAssignmentMode,
  MetaAutomaticStrategy,
  MetaConnectionStatus,
  MetaFieldMapping,
  MetaLeadFormSummary,
  MetaPageSummary,
} from '../src/types/crm.ts';
import { metaLeadToCapturedLead, type LeadSink, type SavedLead } from './leadCapture.ts';

export const DEFAULT_META_GRAPH_VERSION = process.env.META_GRAPH_API_VERSION || 'v21.0';

export const META_REQUIRED_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_metadata',
  'leads_retrieval',
  'ads_read',
] as const;

export const DEFAULT_META_FIELD_MAPPING: MetaFieldMapping = {
  fullName: 'full_name',
  phone: 'phone_number',
  alternatePhone: 'alternative_phone',
  email: 'email',
  city: 'city',
  productInterest: 'product_interest',
  notesSummary: 'comments',
};

export interface MetaServerEnvStatus {
  configured: boolean;
  hasAppId: boolean;
  hasAppSecret: boolean;
  hasVerifyToken: boolean;
  hasEncryptionKey: boolean;
  missingSecrets: string[];
  graphApiVersion: string;
  requiredScopes: string[];
}

export interface ServerMetaPageRecord {
  id: string;
  name: string;
  category?: string;
  instagramAccountId?: string;
  instagramUsername?: string;
  webhookSubscribed: boolean;
  encryptedPageAccessToken: string;
}

export interface ServerMetaEventLog {
  id: string;
  companyId: string;
  provider: 'meta_ads';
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
  retryPayload?: {
    leadgenId: string;
    pageId: string;
    formId: string;
    adId?: string;
    adName?: string;
    campaignId?: string;
    campaignName?: string;
    platform?: 'facebook' | 'instagram' | 'unknown';
    syntheticGraphLead?: MetaGraphLeadDetails;
  };
}

export interface ServerTenantMetaConnection {
  companyId: string;
  status: MetaConnectionStatus;
  metaUserId: string;
  metaAccountName: string;
  encryptedUserAccessToken: string;
  tokenExpiresAt: string;
  availablePages: ServerMetaPageRecord[];
  connectedPageId: string;
  connectedPageName: string;
  instagramAccountUsername: string;
  webhookSubscribed: boolean;
  selectedFormId: string;
  selectedFormName: string;
  fieldMapping: MetaFieldMapping;
  assignmentMode: MetaAssignmentMode;
  automaticStrategy: MetaAutomaticStrategy;
  defaultAssigneeUid: string;
  defaultAssigneeName: string;
  roundRobinMembers: Array<{ uid: string; displayName: string }>;
  roundRobinCursor: number;
  lastLeadReceivedAt: string;
  lastLeadName: string;
  lastLeadId: string;
  /** CRM id of the lead saved from the last delivery. */
  lastCrmLeadId: string;
  totalLeadsCaptured: number;
  lastRealTestAt: string;
  lastRealTestStatus: string;
  lastSyntheticTestAt: string;
  lastSyntheticTestStatus: string;
  updatedAt: string;
}

export interface MetaGraphFieldDataItem {
  name: string;
  values: string[];
}

export interface MetaGraphLeadDetails {
  id: string;
  created_time?: string;
  field_data: MetaGraphFieldDataItem[];
  ad_id?: string;
  ad_name?: string;
  adset_id?: string;
  adset_name?: string;
  campaign_id?: string;
  campaign_name?: string;
  form_id?: string;
  form_name?: string;
  is_organic?: boolean;
  platform?: string;
}

export interface MetaWebhookLeadgenChange {
  field: string;
  value: {
    leadgen_id?: string;
    page_id?: string;
    form_id?: string;
    ad_id?: string;
    adgroup_id?: string;
    created_time?: number;
  };
}

export interface MetaWebhookPayload {
  object?: string;
  // External tenant/company IDs on webhook payloads are intentionally ignored
  companyId?: string;
  tenantId?: string;
  entry?: Array<{
    id?: string;
    time?: number;
    changes?: MetaWebhookLeadgenChange[];
  }>;
}

export interface MetaOAuthStateRecord {
  state: string;
  companyId: string;
  uid: string;
  redirectUri: string;
  expiresAt: number;
}

// ============================================================================
// Server-Side Secret Encryption (AES-256-GCM) — Never exposed to frontend
// ============================================================================

// Replaced at startup by a key kept in the database, so stored secrets stay readable after a restart.
let fallbackKey = crypto.randomBytes(32);

export function setFallbackEncryptionKey(key: Buffer): void {
  if (key.length !== 32) throw new Error('The fallback encryption key must be 32 bytes.');
  fallbackKey = Buffer.from(key);
}

const SYNTHETIC_HMAC_SECRET = crypto.randomBytes(32).toString('hex');

function resolveEncryptionKey(): Buffer {
  const configured = (process.env.META_TOKEN_ENCRYPTION_KEY || '').trim();
  if (!configured) {
    return fallbackKey;
  }
  if (/^[a-fA-F0-9]{64}$/.test(configured)) {
    return Buffer.from(configured, 'hex');
  }
  return crypto.createHash('sha256').update(configured, 'utf8').digest();
}

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return '';
  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(ciphertext: string): string {
  if (!ciphertext) return '';
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Malformed encrypted token payload.');
  }
  const key = resolveEncryptionKey();
  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString('utf8');
}

// ============================================================================
// Official Meta Cryptography: X-Hub-Signature-256 & appsecret_proof
// ============================================================================

export function signMetaWebhookBody(rawBody: Buffer | string, appSecret: string): string {
  const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const digest = crypto.createHmac('sha256', appSecret).update(buf).digest('hex');
  return `sha256=${digest}`;
}

export function verifyMetaWebhookSignature(
  rawBody: Buffer | string,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!appSecret || !signatureHeader || typeof signatureHeader !== 'string') {
    return false;
  }
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith('sha256=')) {
    return false;
  }
  const expected = signMetaWebhookBody(rawBody, appSecret);
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(trimmed, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function computeAppSecretProof(accessToken: string, appSecret: string): string {
  return crypto.createHmac('sha256', appSecret).update(accessToken, 'utf8').digest('hex');
}

export function getMetaServerEnvStatus(): MetaServerEnvStatus {
  const hasAppId = Boolean((process.env.META_APP_ID || '').trim());
  const hasAppSecret = Boolean((process.env.META_APP_SECRET || '').trim());
  const hasVerifyToken = Boolean((process.env.META_WEBHOOK_VERIFY_TOKEN || '').trim());
  const hasEncryptionKey = Boolean((process.env.META_TOKEN_ENCRYPTION_KEY || '').trim());
  const missingSecrets: string[] = [];
  if (!hasAppId) missingSecrets.push('META_APP_ID');
  if (!hasAppSecret) missingSecrets.push('META_APP_SECRET');
  if (!hasVerifyToken) missingSecrets.push('META_WEBHOOK_VERIFY_TOKEN');

  return {
    configured: hasAppId && hasAppSecret && hasVerifyToken,
    hasAppId,
    hasAppSecret,
    hasVerifyToken,
    hasEncryptionKey,
    missingSecrets,
    graphApiVersion: DEFAULT_META_GRAPH_VERSION,
    requiredScopes: [...META_REQUIRED_SCOPES],
  };
}

export function getPublicAppBaseUrl(): string {
  const raw = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  return raw || 'http://localhost:3000';
}

export function buildMetaOAuthAuthorizationUrl(params: {
  appId: string;
  redirectUri: string;
  state: string;
  graphVersion?: string;
}): string {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const query = new URLSearchParams({
    client_id: params.appId,
    redirect_uri: params.redirectUri,
    state: params.state,
    response_type: 'code',
    scope: META_REQUIRED_SCOPES.join(','),
    auth_type: 'rerequest',
  });
  return `https://www.facebook.com/${encodeURIComponent(version)}/dialog/oauth?${query.toString()}`;
}

export function verifyMetaWebhookChallenge(
  mode: string | undefined,
  verifyToken: string | undefined,
  challenge: string | undefined,
  expectedVerifyToken: string
): { valid: boolean; statusCode: number; challenge?: string; error?: string } {
  if (!expectedVerifyToken) {
    return {
      valid: false,
      statusCode: 503,
      error: 'META_WEBHOOK_VERIFY_TOKEN is not configured on the server.',
    };
  }
  if (mode !== 'subscribe' || !verifyToken || !challenge) {
    return {
      valid: false,
      statusCode: 400,
      error: 'Missing or invalid hub.mode, hub.verify_token, or hub.challenge parameters.',
    };
  }
  const expectedBuf = Buffer.from(expectedVerifyToken, 'utf8');
  const actualBuf = Buffer.from(verifyToken, 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return {
      valid: false,
      statusCode: 403,
      error: 'Webhook verify token mismatch.',
    };
  }
  return { valid: true, statusCode: 200, challenge };
}

// ============================================================================
// Normalization, Mapping & Assignment Helpers (12-Step Lead Ingestion)
// ============================================================================

export function normalizePhoneKey(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

export function formatNormalizedPhoneDisplay(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10) return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  if (digits.length === 11 && digits.startsWith('0')) {
    return `+91 ${digits.slice(1, 6)} ${digits.slice(6)}`;
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  }
  return trimmed.slice(0, 32);
}

export function normalizeEmailKey(raw: string): string {
  return String(raw || '').trim().toLowerCase().slice(0, 160);
}

export function normalizeMetaPlatform(raw?: string): 'facebook' | 'instagram' | 'unknown' {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'ig' || val === 'instagram') return 'instagram';
  if (val === 'fb' || val === 'facebook') return 'facebook';
  return 'unknown';
}

export function applyMetaFieldMapping(
  fieldData: MetaGraphFieldDataItem[],
  mapping: MetaFieldMapping
): {
  fullName: string;
  phone: string;
  alternatePhone: string;
  email: string;
  city: string;
  productInterest: string;
  notesSummary: string;
  unmappedNotes: string[];
} {
  const lookup = new Map<string, string>();
  for (const item of fieldData || []) {
    const key = String(item.name || '').trim().toLowerCase();
    const val = Array.isArray(item.values) ? item.values.map((v) => String(v || '').trim()).filter(Boolean).join(', ') : '';
    if (key && val) {
      lookup.set(key, val);
    }
  }

  const pick = (mappedKey: string, fallbacks: string[]): string => {
    const cleanMapped = String(mappedKey || '').trim().toLowerCase();
    if (cleanMapped && lookup.has(cleanMapped)) {
      return lookup.get(cleanMapped) || '';
    }
    for (const fb of fallbacks) {
      if (lookup.has(fb)) {
        return lookup.get(fb) || '';
      }
    }
    return '';
  };

  let fullName = pick(mapping.fullName, ['full_name', 'name']);
  if (!fullName) {
    const first = lookup.get('first_name') || '';
    const last = lookup.get('last_name') || '';
    fullName = `${first} ${last}`.trim();
  }
  if (!fullName) {
    fullName = 'Meta Ads Lead';
  }

  const rawPhone = pick(mapping.phone, ['phone_number', 'mobile_number', 'phone', 'contact_number']);
  const rawAltPhone = pick(mapping.alternatePhone, ['alternative_phone', 'alt_phone', 'secondary_phone']);
  const rawEmail = pick(mapping.email, ['email', 'work_email', 'email_address']);
  const city = pick(mapping.city, ['city', 'location', 'state']).slice(0, 80);
  const productInterest = pick(mapping.productInterest, [
    'product_interest',
    'service_interest',
    'model',
    'vehicle_model',
    'treatment',
    'service',
  ]).slice(0, 160);
  const mappedNotes = pick(mapping.notesSummary, ['comments', 'notes', 'message', 'requirement']);

  const usedKeys = new Set(
    [
      mapping.fullName,
      mapping.phone,
      mapping.alternatePhone,
      mapping.email,
      mapping.city,
      mapping.productInterest,
      mapping.notesSummary,
      'full_name',
      'first_name',
      'last_name',
      'name',
      'phone_number',
      'mobile_number',
      'phone',
      'email',
      'city',
    ]
      .map((k) => String(k || '').trim().toLowerCase())
      .filter(Boolean)
  );

  const unmappedNotes: string[] = [];
  for (const [k, v] of lookup.entries()) {
    if (!usedKeys.has(k)) {
      unmappedNotes.push(`${k.replace(/_/g, ' ')}: ${v}`);
    }
  }

  const combinedNotes = [mappedNotes, ...unmappedNotes].filter(Boolean).join(' | ').slice(0, 900);

  return {
    fullName: fullName.slice(0, 120),
    phone: formatNormalizedPhoneDisplay(rawPhone),
    alternatePhone: formatNormalizedPhoneDisplay(rawAltPhone),
    email: normalizeEmailKey(rawEmail),
    city,
    productInterest,
    notesSummary: combinedNotes,
    unmappedNotes,
  };
}

export function resolveMetaLeadAssignee(conn: ServerTenantMetaConnection): {
  uid: string;
  name: string;
  nextCursor: number;
} {
  if (conn.assignmentMode === 'manual') {
    return {
      uid: 'unassigned',
      name: 'Unassigned',
      nextCursor: conn.roundRobinCursor,
    };
  }

  if (conn.automaticStrategy === 'round_robin' && conn.roundRobinMembers.length > 0) {
    const idx = conn.roundRobinCursor % conn.roundRobinMembers.length;
    const chosen = conn.roundRobinMembers[idx];
    return {
      uid: chosen.uid,
      name: chosen.displayName,
      nextCursor: (idx + 1) % conn.roundRobinMembers.length,
    };
  }

  if (conn.defaultAssigneeUid && conn.defaultAssigneeUid !== 'unassigned') {
    return {
      uid: conn.defaultAssigneeUid,
      name: conn.defaultAssigneeName || 'Assigned Sales Executive',
      nextCursor: conn.roundRobinCursor,
    };
  }

  if (conn.roundRobinMembers.length > 0) {
    const chosen = conn.roundRobinMembers[0];
    return {
      uid: chosen.uid,
      name: chosen.displayName,
      nextCursor: conn.roundRobinCursor,
    };
  }

  return {
    uid: 'unassigned',
    name: 'Unassigned',
    nextCursor: conn.roundRobinCursor,
  };
}

// ============================================================================
// Official Meta Graph API v21.0 Server-Side Calls (Zero Browser Scraping)
// ============================================================================

async function graphApiFetchJson<T>(
  url: string,
  options?: RequestInit
): Promise<{ ok: boolean; status: number; data: T | null; errorCode: string; errorMessage: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(options?.headers || {}),
      },
    });
    const json = (await res.json().catch(() => null)) as
      | (T & { error?: { message?: string; code?: number; error_subcode?: number } })
      | null;
    if (!res.ok || (json && json.error)) {
      const code = json?.error?.code ? `META_${json.error.code}` : `HTTP_${res.status}`;
      const message = json?.error?.message || `Meta Graph API returned HTTP ${res.status}.`;
      return { ok: false, status: res.status, data: null, errorCode: code, errorMessage: message };
    }
    return { ok: true, status: res.status, data: json, errorCode: '', errorMessage: '' };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 504 : 502,
      data: null,
      errorCode: isAbort ? 'META_TIMEOUT' : 'META_NETWORK_ERROR',
      errorMessage: err instanceof Error ? err.message : 'Network error calling Meta Graph API.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function exchangeMetaOAuthCodeForLongLivedToken(params: {
  code: string;
  redirectUri: string;
  appId: string;
  appSecret: string;
  graphVersion?: string;
}): Promise<{ accessToken: string; expiresIn: number }> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const shortParams = new URLSearchParams({
    client_id: params.appId,
    client_secret: params.appSecret,
    redirect_uri: params.redirectUri,
    code: params.code,
  });

  const shortRes = await graphApiFetchJson<{ access_token?: string; expires_in?: number }>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/oauth/access_token?${shortParams.toString()}`
  );
  if (!shortRes.ok || !shortRes.data?.access_token) {
    throw new Error(shortRes.errorMessage || 'Failed to exchange Meta OAuth authorization code.');
  }

  // Upgrade short-lived user token to long-lived user token (~60 days)
  const longParams = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: params.appId,
    client_secret: params.appSecret,
    fb_exchange_token: shortRes.data.access_token,
  });

  const longRes = await graphApiFetchJson<{ access_token?: string; expires_in?: number }>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/oauth/access_token?${longParams.toString()}`
  );

  if (longRes.ok && longRes.data?.access_token) {
    return {
      accessToken: longRes.data.access_token,
      expiresIn: Number(longRes.data.expires_in || 5184000),
    };
  }

  return {
    accessToken: shortRes.data.access_token,
    expiresIn: Number(shortRes.data.expires_in || 3600),
  };
}

export async function fetchMetaUserProfileAndPages(params: {
  userAccessToken: string;
  appSecret: string;
  graphVersion?: string;
}): Promise<{
  userId: string;
  userName: string;
  pages: Array<{
    id: string;
    name: string;
    category?: string;
    accessToken: string;
    instagramAccountId?: string;
    instagramUsername?: string;
  }>;
}> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const proof = computeAppSecretProof(params.userAccessToken, params.appSecret);

  const meRes = await graphApiFetchJson<{ id?: string; name?: string }>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/me?fields=id,name&access_token=${encodeURIComponent(params.userAccessToken)}&appsecret_proof=${encodeURIComponent(proof)}`
  );
  if (!meRes.ok || !meRes.data?.id) {
    throw new Error(meRes.errorMessage || 'Failed to read Meta user profile.');
  }

  const pagesRes = await graphApiFetchJson<{
    data?: Array<{
      id: string;
      name: string;
      category?: string;
      access_token?: string;
      instagram_business_account?: { id?: string; username?: string };
    }>;
  }>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/me/accounts?fields=id,name,category,access_token,instagram_business_account{id,username}&limit=50&access_token=${encodeURIComponent(params.userAccessToken)}&appsecret_proof=${encodeURIComponent(proof)}`
  );
  if (!pagesRes.ok) {
    throw new Error(pagesRes.errorMessage || 'Failed to fetch authorized Facebook Pages.');
  }

  const pages = (pagesRes.data?.data || [])
    .filter((p) => Boolean(p.id && p.access_token))
    .map((p) => ({
      id: String(p.id),
      name: String(p.name || 'Facebook Page'),
      category: p.category ? String(p.category) : '',
      accessToken: String(p.access_token),
      instagramAccountId: p.instagram_business_account?.id || '',
      instagramUsername: p.instagram_business_account?.username || '',
    }));

  return {
    userId: String(meRes.data.id),
    userName: String(meRes.data.name || 'Meta Account'),
    pages,
  };
}

export async function subscribeMetaPageToLeadgen(params: {
  pageId: string;
  pageAccessToken: string;
  appSecret: string;
  graphVersion?: string;
}): Promise<{ success: boolean; errorMessage?: string }> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const proof = computeAppSecretProof(params.pageAccessToken, params.appSecret);
  const body = new URLSearchParams({
    subscribed_fields: 'leadgen',
    access_token: params.pageAccessToken,
    appsecret_proof: proof,
  });

  const res = await graphApiFetchJson<{ success?: boolean }>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(params.pageId)}/subscribed_apps`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }
  );
  if (!res.ok || !res.data?.success) {
    return {
      success: false,
      errorMessage: res.errorMessage || 'Failed to subscribe Facebook Page to leadgen webhooks.',
    };
  }
  return { success: true };
}

export async function unsubscribeMetaPageFromLeadgen(params: {
  pageId: string;
  pageAccessToken: string;
  appSecret: string;
  graphVersion?: string;
}): Promise<void> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const proof = computeAppSecretProof(params.pageAccessToken, params.appSecret);
  const query = new URLSearchParams({
    access_token: params.pageAccessToken,
    appsecret_proof: proof,
  });
  await graphApiFetchJson<{ success?: boolean }>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(params.pageId)}/subscribed_apps?${query.toString()}`,
    { method: 'DELETE' }
  );
}

export async function fetchMetaPageLeadForms(params: {
  pageId: string;
  pageAccessToken: string;
  appSecret: string;
  graphVersion?: string;
}): Promise<MetaLeadFormSummary[]> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const proof = computeAppSecretProof(params.pageAccessToken, params.appSecret);
  const query = new URLSearchParams({
    fields: 'id,name,status,leads_count,questions',
    limit: '50',
    access_token: params.pageAccessToken,
    appsecret_proof: proof,
  });

  const res = await graphApiFetchJson<{
    data?: Array<{
      id: string;
      name: string;
      status?: string;
      leads_count?: number;
      questions?: Array<{ key?: string; label?: string; type?: string }>;
    }>;
  }>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(params.pageId)}/leadgen_forms?${query.toString()}`
  );
  if (!res.ok) {
    throw new Error(res.errorMessage || 'Failed to retrieve Lead Ads Instant Forms from Meta.');
  }

  return (res.data?.data || []).map((form) => ({
    id: String(form.id),
    name: String(form.name || `Form ${form.id}`),
    status: String(form.status || 'ACTIVE'),
    leadsCount: Number(form.leads_count || 0),
    questions: (form.questions || []).map((q) => ({
      key: String(q.key || '').trim(),
      label: String(q.label || q.key || '').trim(),
      type: String(q.type || 'CUSTOM'),
    })),
  }));
}

export async function fetchMetaLeadDetailsById(params: {
  leadgenId: string;
  pageAccessToken: string;
  appSecret: string;
  graphVersion?: string;
}): Promise<{
  ok: boolean;
  transient: boolean;
  lead?: MetaGraphLeadDetails;
  errorCode: string;
  errorMessage: string;
}> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const proof = computeAppSecretProof(params.pageAccessToken, params.appSecret);
  const query = new URLSearchParams({
    fields:
      'id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform',
    access_token: params.pageAccessToken,
    appsecret_proof: proof,
  });

  const res = await graphApiFetchJson<MetaGraphLeadDetails>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(params.leadgenId)}?${query.toString()}`
  );
  if (!res.ok || !res.data) {
    const transient =
      res.status === 429 ||
      res.status >= 500 ||
      res.errorCode === 'META_TIMEOUT' ||
      res.errorCode === 'META_NETWORK_ERROR';
    return {
      ok: false,
      transient,
      errorCode: res.errorCode,
      errorMessage: res.errorMessage,
    };
  }
  return {
    ok: true,
    transient: false,
    lead: res.data,
    errorCode: '',
    errorMessage: '',
  };
}

export async function verifyLiveMetaConnectionOnGraphApi(params: {
  userAccessToken: string;
  pageId?: string;
  pageAccessToken?: string;
  appSecret: string;
  graphVersion?: string;
}): Promise<{
  ok: boolean;
  grantedPermissions: string[];
  missingPermissions: string[];
  pageSubscribed: boolean;
  detail: string;
}> {
  const version = params.graphVersion || DEFAULT_META_GRAPH_VERSION;
  const userProof = computeAppSecretProof(params.userAccessToken, params.appSecret);

  const permRes = await graphApiFetchJson<{
    data?: Array<{ permission: string; status: string }>;
  }>(
    `https://graph.facebook.com/${encodeURIComponent(version)}/me/permissions?access_token=${encodeURIComponent(params.userAccessToken)}&appsecret_proof=${encodeURIComponent(userProof)}`
  );

  if (!permRes.ok) {
    return {
      ok: false,
      grantedPermissions: [],
      missingPermissions: [...META_REQUIRED_SCOPES],
      pageSubscribed: false,
      detail: `Meta Graph API rejected token verification (${permRes.errorCode}): ${permRes.errorMessage}`,
    };
  }

  const granted = (permRes.data?.data || [])
    .filter((p) => p.status === 'granted')
    .map((p) => p.permission);
  const missing = META_REQUIRED_SCOPES.filter((scope) => !granted.includes(scope));

  let pageSubscribed = false;
  if (params.pageId && params.pageAccessToken) {
    const pageProof = computeAppSecretProof(params.pageAccessToken, params.appSecret);
    const subRes = await graphApiFetchJson<{
      data?: Array<{ subscribed_fields?: string[] }>;
    }>(
      `https://graph.facebook.com/${encodeURIComponent(version)}/${encodeURIComponent(params.pageId)}/subscribed_apps?access_token=${encodeURIComponent(params.pageAccessToken)}&appsecret_proof=${encodeURIComponent(pageProof)}`
    );
    if (subRes.ok) {
      pageSubscribed = (subRes.data?.data || []).some((app) =>
        (app.subscribed_fields || []).includes('leadgen')
      );
    }
  }

  const ok = missing.length === 0 && (!params.pageId || pageSubscribed);
  const detail = ok
    ? 'Live Meta Graph API token, required Lead Ads permissions, and Page leadgen subscription verified.'
    : missing.length > 0
      ? `Connected to Meta, but missing required permissions: ${missing.join(', ')}. Complete App Review or re-authorize.`
      : 'Connected to Meta with required permissions, but selected Facebook Page is not subscribed to leadgen webhooks yet.';

  return {
    ok,
    grantedPermissions: granted,
    missingPermissions: missing,
    pageSubscribed,
    detail,
  };
}

// ============================================================================
// Server-Side Multi-Tenant Meta Lead Ads Manager (Idempotent & Tenant-Isolated)
// ============================================================================

export type LeadFetcherFn = (params: {
  leadgenId: string;
  pageId: string;
  pageAccessToken: string;
  appSecret: string;
}) => Promise<{
  ok: boolean;
  transient: boolean;
  lead?: MetaGraphLeadDetails;
  errorCode: string;
  errorMessage: string;
}>;

export interface WebhookIngestionOutcome {
  httpStatus: number;
  accepted: boolean;
  isSynthetic: boolean;
  processedCount: number;
  duplicateCount: number;
  failedCount: number;
  ignoredCount: number;
  capturedLeads: CapturedMetaLeadPayload[];
  events: ServerMetaEventLog[];
  detail: string;
}

export class MetaLeadAdsEngine {
  private oauthStates = new Map<string, MetaOAuthStateRecord>();
  private connectionsByCompany = new Map<string, ServerTenantMetaConnection>();
  // Authorized server-side Page ID -> companyId routing map (NEVER trusts webhook companyId)
  private pageToCompany = new Map<string, string>();
  // Per-company idempotency ledger: companyId -> Set<providerLeadId>
  private processedLeadIdsByCompany = new Map<string, Set<string>>();
  // Per-company event logs (failed, retrying, processed, duplicate_skipped, resolved)
  private eventLogsByCompany = new Map<string, ServerMetaEventLog[]>();
  // Pending server-captured leads awaiting Firestore write acknowledgement
  private pendingCapturedLeadsByCompany = new Map<string, CapturedMetaLeadPayload[]>();

  /** Saves each lead to the database as it arrives. Without it, leads wait in memory for a browser. */
  leadSink: LeadSink | null = null;
  private touched = new Set<string>();

  exportState(companyId: string): Record<string, unknown> {
    return {
      ...(this.connectionsByCompany.get(companyId) ?? this.getOrCreateConnection(companyId)),
      _events: this.eventLogsByCompany.get(companyId) || [],
      _oauthStates: [...this.oauthStates.values()].filter((s) => s.companyId === companyId && s.expiresAt > Date.now()),
    };
  }

  importState(companyId: string, state: Record<string, unknown>): void {
    const { _events, _oauthStates, ...connection } = state;
    const conn = this.getOrCreateConnection(companyId);
    if (this.pageToCompany.get(conn.connectedPageId) === companyId) this.pageToCompany.delete(conn.connectedPageId);
    // Updated in place: a request in progress may hold this object.
    Object.assign(conn, connection, { companyId });
    if (conn.connectedPageId) this.pageToCompany.set(conn.connectedPageId, companyId);
    this.eventLogsByCompany.set(companyId, (_events as ServerMetaEventLog[]) || []);
    for (const [key, rec] of this.oauthStates) if (rec.companyId === companyId) this.oauthStates.delete(key);
    for (const rec of (_oauthStates as MetaOAuthStateRecord[]) || []) this.oauthStates.set(rec.state, rec);
  }

  takeTouched(): string[] {
    const ids = [...this.touched];
    this.touched.clear();
    return ids;
  }

  createOAuthState(companyId: string, uid: string, redirectUri: string): string {
    const now = Date.now();
    // Prune expired OAuth states
    for (const [key, rec] of this.oauthStates.entries()) {
      if (rec.expiresAt < now) this.oauthStates.delete(key);
    }
    this.touched.add(companyId);
    const state = crypto.randomBytes(24).toString('hex');
    this.oauthStates.set(state, {
      state,
      companyId,
      uid,
      redirectUri,
      expiresAt: now + 10 * 60 * 1000,
    });
    return state;
  }

  consumeOAuthState(state: string): MetaOAuthStateRecord | null {
    const rec = this.oauthStates.get(state);
    if (!rec) return null;
    this.oauthStates.delete(state);
    this.touched.add(rec.companyId);
    if (rec.expiresAt < Date.now()) return null;
    return rec;
  }

  getOrCreateConnection(companyId: string): ServerTenantMetaConnection {
    this.touched.add(companyId);
    const existing = this.connectionsByCompany.get(companyId);
    if (existing) return existing;
    const env = getMetaServerEnvStatus();
    const fresh: ServerTenantMetaConnection = {
      companyId,
      status: env.configured ? 'disconnected' : 'setup_required',
      metaUserId: '',
      metaAccountName: '',
      encryptedUserAccessToken: '',
      tokenExpiresAt: '',
      availablePages: [],
      connectedPageId: '',
      connectedPageName: '',
      instagramAccountUsername: '',
      webhookSubscribed: false,
      selectedFormId: '',
      selectedFormName: '',
      fieldMapping: { ...DEFAULT_META_FIELD_MAPPING },
      assignmentMode: 'automatic',
      automaticStrategy: 'default_executive',
      defaultAssigneeUid: 'unassigned',
      defaultAssigneeName: 'Unassigned',
      roundRobinMembers: [],
      roundRobinCursor: 0,
      lastLeadReceivedAt: '',
      lastLeadName: '',
      lastLeadId: '',
      lastCrmLeadId: '',
      totalLeadsCaptured: 0,
      lastRealTestAt: '',
      lastRealTestStatus: '',
      lastSyntheticTestAt: '',
      lastSyntheticTestStatus: '',
      updatedAt: new Date().toISOString(),
    };
    this.connectionsByCompany.set(companyId, fresh);
    return fresh;
  }

  /**
   * Returns strictly sanitized metadata for the frontend — NEVER returns access tokens.
   */
  getSanitizedTenantStatus(companyId: string) {
    const env = getMetaServerEnvStatus();
    const conn = this.getOrCreateConnection(companyId);
    const derivedStatus: MetaConnectionStatus =
      conn.status === 'connected'
        ? 'connected'
        : conn.status === 'error'
          ? 'error'
          : env.configured
            ? 'disconnected'
            : 'setup_required';

    const pages: MetaPageSummary[] = conn.availablePages.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      instagramUsername: p.instagramUsername,
      webhookSubscribed: p.webhookSubscribed,
    }));

    return {
      companyId,
      serverEnv: env,
      urls: {
        oauthRedirectUri: `${getPublicAppBaseUrl()}/api/integrations/meta/oauth/callback`,
        webhookCallbackUrl: `${getPublicAppBaseUrl()}/api/webhooks/meta/leadgen`,
      },
      connection: {
        status: derivedStatus,
        isLiveConnected: conn.status === 'connected' && Boolean(conn.encryptedUserAccessToken),
        metaUserId: conn.metaUserId,
        metaAccountName: conn.metaAccountName,
        connectedPageId: conn.connectedPageId,
        connectedPageName: conn.connectedPageName,
        instagramAccountUsername: conn.instagramAccountUsername,
        webhookSubscribed: conn.webhookSubscribed,
        selectedFormId: conn.selectedFormId,
        selectedFormName: conn.selectedFormName,
        fieldMapping: { ...conn.fieldMapping },
        assignmentMode: conn.assignmentMode,
        automaticStrategy: conn.automaticStrategy,
        defaultAssigneeUid: conn.defaultAssigneeUid,
        defaultAssigneeName: conn.defaultAssigneeName,
        lastLeadReceivedAt: conn.lastLeadReceivedAt,
        lastLeadName: conn.lastLeadName,
        lastLeadId: conn.lastLeadId,
        lastCrmLeadId: conn.lastCrmLeadId,
        totalLeadsCaptured: conn.totalLeadsCaptured,
        lastRealTestAt: conn.lastRealTestAt,
        lastRealTestStatus: conn.lastRealTestStatus,
        lastSyntheticTestAt: conn.lastSyntheticTestAt,
        lastSyntheticTestStatus: conn.lastSyntheticTestStatus,
        updatedAt: conn.updatedAt,
      },
      availablePages: pages,
      events: (this.eventLogsByCompany.get(companyId) || []).slice(0, 40).map((e) => ({
        id: e.id,
        companyId: e.companyId,
        provider: e.provider,
        eventType: e.eventType,
        status: e.status,
        providerLeadId: e.providerLeadId,
        pageId: e.pageId,
        formId: e.formId,
        errorCode: e.errorCode,
        errorMessage: e.errorMessage,
        retryCount: e.retryCount,
        isSynthetic: e.isSynthetic,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        canRetry: e.status === 'failed' && Boolean(e.retryPayload),
      })),
      pendingCapturedLeads: [...(this.pendingCapturedLeadsByCompany.get(companyId) || [])],
    };
  }

  saveOAuthConnection(params: {
    companyId: string;
    userId: string;
    userName: string;
    userAccessToken: string;
    expiresInSeconds: number;
    pages: Array<{
      id: string;
      name: string;
      category?: string;
      accessToken: string;
      instagramAccountId?: string;
      instagramUsername?: string;
    }>;
  }): void {
    const conn = this.getOrCreateConnection(params.companyId);
    conn.status = 'connected';
    conn.metaUserId = params.userId;
    conn.metaAccountName = params.userName;
    conn.encryptedUserAccessToken = encryptSecret(params.userAccessToken);
    conn.tokenExpiresAt = new Date(Date.now() + params.expiresInSeconds * 1000).toISOString();
    conn.availablePages = params.pages.map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      instagramAccountId: p.instagramAccountId,
      instagramUsername: p.instagramUsername,
      webhookSubscribed: p.id === conn.connectedPageId ? conn.webhookSubscribed : false,
      encryptedPageAccessToken: encryptSecret(p.accessToken),
    }));
    conn.updatedAt = new Date().toISOString();
  }

  bindPageToCompany(params: {
    companyId: string;
    pageId: string;
    pageName: string;
    instagramUsername?: string;
    webhookSubscribed: boolean;
  }): { ok: boolean; error?: string } {
    const existingOwner = this.pageToCompany.get(params.pageId);
    if (existingOwner && existingOwner !== params.companyId) {
      return {
        ok: false,
        error: 'This Facebook Page is already bound to another workspace.',
      };
    }

    const conn = this.getOrCreateConnection(params.companyId);
    // Remove previous page binding for this company if switching pages
    if (conn.connectedPageId && conn.connectedPageId !== params.pageId) {
      if (this.pageToCompany.get(conn.connectedPageId) === params.companyId) {
        this.pageToCompany.delete(conn.connectedPageId);
      }
    }

    conn.connectedPageId = params.pageId;
    conn.connectedPageName = params.pageName;
    conn.instagramAccountUsername = params.instagramUsername || '';
    conn.webhookSubscribed = params.webhookSubscribed;
    conn.availablePages = conn.availablePages.map((p) =>
      p.id === params.pageId ? { ...p, webhookSubscribed: params.webhookSubscribed } : p
    );
    conn.updatedAt = new Date().toISOString();
    this.pageToCompany.set(params.pageId, params.companyId);
    return { ok: true };
  }

  updateRoutingConfig(
    companyId: string,
    patch: {
      selectedFormId?: string;
      selectedFormName?: string;
      fieldMapping?: Partial<MetaFieldMapping>;
      assignmentMode?: MetaAssignmentMode;
      automaticStrategy?: MetaAutomaticStrategy;
      defaultAssigneeUid?: string;
      defaultAssigneeName?: string;
      roundRobinMembers?: Array<{ uid: string; displayName: string }>;
      // Hydrate non-secret page binding from Firestore config when server restarts (never fakes live token!)
      hydratePageId?: string;
      hydratePageName?: string;
    }
  ): ServerTenantMetaConnection {
    const conn = this.getOrCreateConnection(companyId);
    if (patch.selectedFormId !== undefined) conn.selectedFormId = patch.selectedFormId.slice(0, 64);
    if (patch.selectedFormName !== undefined) {
      conn.selectedFormName = patch.selectedFormName.slice(0, 160);
    }
    if (patch.fieldMapping) {
      conn.fieldMapping = {
        ...conn.fieldMapping,
        ...patch.fieldMapping,
      };
    }
    if (patch.assignmentMode === 'automatic' || patch.assignmentMode === 'manual') {
      conn.assignmentMode = patch.assignmentMode;
    }
    if (
      patch.automaticStrategy === 'default_executive' ||
      patch.automaticStrategy === 'round_robin'
    ) {
      conn.automaticStrategy = patch.automaticStrategy;
    }
    if (patch.defaultAssigneeUid !== undefined) {
      conn.defaultAssigneeUid = patch.defaultAssigneeUid.slice(0, 128) || 'unassigned';
    }
    if (patch.defaultAssigneeName !== undefined) {
      conn.defaultAssigneeName = patch.defaultAssigneeName.slice(0, 100) || 'Unassigned';
    }
    if (Array.isArray(patch.roundRobinMembers)) {
      conn.roundRobinMembers = patch.roundRobinMembers
        .filter((m) => Boolean(m.uid && m.displayName))
        .slice(0, 100);
    }
    if (patch.hydratePageId && !conn.connectedPageId) {
      const owner = this.pageToCompany.get(patch.hydratePageId);
      if (!owner || owner === companyId) {
        conn.connectedPageId = patch.hydratePageId;
        conn.connectedPageName = patch.hydratePageName || conn.connectedPageName;
        this.pageToCompany.set(patch.hydratePageId, companyId);
      }
    }
    conn.updatedAt = new Date().toISOString();
    return conn;
  }

  disconnectCompany(companyId: string): {
    previousPageId: string;
    previousPageToken: string;
  } {
    const conn = this.getOrCreateConnection(companyId);
    const previousPageId = conn.connectedPageId;
    let previousPageToken = '';
    const pageRec = conn.availablePages.find((p) => p.id === previousPageId);
    if (pageRec?.encryptedPageAccessToken) {
      try {
        previousPageToken = decryptSecret(pageRec.encryptedPageAccessToken);
      } catch {
        previousPageToken = '';
      }
    }

    if (previousPageId && this.pageToCompany.get(previousPageId) === companyId) {
      this.pageToCompany.delete(previousPageId);
    }

    const env = getMetaServerEnvStatus();
    conn.status = env.configured ? 'disconnected' : 'setup_required';
    conn.metaUserId = '';
    conn.metaAccountName = '';
    conn.encryptedUserAccessToken = '';
    conn.tokenExpiresAt = '';
    conn.availablePages = [];
    conn.connectedPageId = '';
    conn.connectedPageName = '';
    conn.instagramAccountUsername = '';
    conn.webhookSubscribed = false;
    conn.selectedFormId = '';
    conn.selectedFormName = '';
    conn.updatedAt = new Date().toISOString();

    return { previousPageId, previousPageToken };
  }

  getDecryptedTokensForCompany(companyId: string, pageId?: string): {
    userAccessToken: string;
    pageAccessToken: string;
  } {
    const conn = this.getOrCreateConnection(companyId);
    const userAccessToken = conn.encryptedUserAccessToken
      ? decryptSecret(conn.encryptedUserAccessToken)
      : '';
    const targetPageId = pageId || conn.connectedPageId;
    const page = conn.availablePages.find((p) => p.id === targetPageId);
    const pageAccessToken = page?.encryptedPageAccessToken
      ? decryptSecret(page.encryptedPageAccessToken)
      : '';
    return { userAccessToken, pageAccessToken };
  }

  recordEventLog(log: ServerMetaEventLog): void {
    this.touched.add(log.companyId);
    const list = this.eventLogsByCompany.get(log.companyId) || [];
    const idx = list.findIndex((e) => e.id === log.id);
    if (idx >= 0) {
      list[idx] = log;
    } else {
      list.unshift(log);
    }
    this.eventLogsByCompany.set(log.companyId, list.slice(0, 100));
  }

  acknowledgeCapturedLeads(companyId: string, captureIds: string[]): number {
    const current = this.pendingCapturedLeadsByCompany.get(companyId) || [];
    const ackSet = new Set(captureIds);
    const remaining = current.filter((item) => !ackSet.has(item.captureId));
    this.pendingCapturedLeadsByCompany.set(companyId, remaining);
    return current.length - remaining.length;
  }

  getSyntheticHmacSecret(): string {
    return SYNTHETIC_HMAC_SECRET;
  }

  /**
   * Core 12-Step Lead Ads Webhook Ingestion Pipeline.
   * Used identically by live Meta webhooks and clearly-labelled synthetic tests.
   */
  async processWebhookDelivery(params: {
    rawBody: Buffer | string;
    signatureHeader: string | undefined;
    appSecret: string;
    isSynthetic: boolean;
    syntheticPageBindingOverride?: { companyId: string; pageId: string };
    syntheticLeadMap?: Map<string, MetaGraphLeadDetails>;
    simulateTransientError?: boolean;
    leadFetcher?: LeadFetcherFn;
  }): Promise<WebhookIngestionOutcome> {
    const { rawBody, signatureHeader, appSecret, isSynthetic } = params;

    // Step 1: Cryptographically verify webhook authenticity via X-Hub-Signature-256
    const sigValid = verifyMetaWebhookSignature(rawBody, signatureHeader, appSecret);
    if (!sigValid) {
      return {
        httpStatus: 401,
        accepted: false,
        isSynthetic,
        processedCount: 0,
        duplicateCount: 0,
        failedCount: 1,
        ignoredCount: 0,
        capturedLeads: [],
        events: [],
        detail: 'Webhook rejected: missing or invalid X-Hub-Signature-256 HMAC signature.',
      };
    }

    let payload: MetaWebhookPayload;
    try {
      const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
      payload = JSON.parse(text) as MetaWebhookPayload;
    } catch {
      return {
        httpStatus: 400,
        accepted: false,
        isSynthetic,
        processedCount: 0,
        duplicateCount: 0,
        failedCount: 1,
        ignoredCount: 0,
        capturedLeads: [],
        events: [],
        detail: 'Webhook rejected: malformed JSON body.',
      };
    }

    if (payload.object !== 'page' || !Array.isArray(payload.entry)) {
      return {
        httpStatus: 200,
        accepted: true,
        isSynthetic,
        processedCount: 0,
        duplicateCount: 0,
        failedCount: 0,
        ignoredCount: 1,
        capturedLeads: [],
        events: [],
        detail: 'Ignored non-page webhook object.',
      };
    }

    const capturedLeads: CapturedMetaLeadPayload[] = [];
    const events: ServerMetaEventLog[] = [];
    let processedCount = 0;
    let duplicateCount = 0;
    let failedCount = 0;
    let ignoredCount = 0;
    let saveFailed = false;

    for (const entry of payload.entry) {
      const entryPageId = String(entry.id || '').trim();
      for (const change of entry.changes || []) {
        if (change.field !== 'leadgen') {
          ignoredCount++;
          continue;
        }
        const leadgenId = String(change.value?.leadgen_id || '').trim();
        const pageId = String(change.value?.page_id || entryPageId).trim();
        const formId = String(change.value?.form_id || '').trim();
        const adId = String(change.value?.ad_id || '').trim();

        if (!leadgenId || !pageId) {
          ignoredCount++;
          continue;
        }

        // Step 2: Resolve authorized client company strictly from server-side Page binding.
        // NEVER trust payload.companyId or payload.tenantId supplied by external webhook requests!
        let companyId = this.pageToCompany.get(pageId) || '';
        if (
          !companyId &&
          isSynthetic &&
          params.syntheticPageBindingOverride &&
          params.syntheticPageBindingOverride.pageId === pageId
        ) {
          companyId = params.syntheticPageBindingOverride.companyId;
        }

        if (!companyId) {
          ignoredCount++;
          events.push({
            id: `meta_evt_${crypto.randomBytes(8).toString('hex')}`,
            companyId: 'unmapped',
            provider: 'meta_ads',
            eventType: isSynthetic ? 'synthetic_test' : 'live_webhook',
            status: 'failed',
            providerLeadId: leadgenId,
            pageId,
            formId,
            errorCode: 'UNMAPPED_PAGE',
            errorMessage: `No authorized tenant workspace is bound to Facebook Page ID ${pageId}. External tenant IDs in webhook payloads are ignored.`,
            retryCount: 0,
            isSynthetic,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          });
          failedCount++;
          continue;
        }

        const conn = this.getOrCreateConnection(companyId);

        // Enforce selected Form filter if tenant explicitly restricted to a single Instant Form
        if (conn.selectedFormId && formId && conn.selectedFormId !== formId && !isSynthetic) {
          ignoredCount++;
          continue;
        }

        // Step 6 (Idempotency Gate): Check provider leadgen_id before outbound Graph API call
        const seenSet = this.processedLeadIdsByCompany.get(companyId) || new Set<string>();
        const skipDuplicate = () => {
          duplicateCount++;
          const dupEvent: ServerMetaEventLog = {
            id: `meta_evt_${crypto.randomBytes(8).toString('hex')}`,
            companyId,
            provider: 'meta_ads',
            eventType: isSynthetic ? 'synthetic_test' : 'live_webhook',
            status: 'duplicate_skipped',
            providerLeadId: leadgenId,
            pageId,
            formId,
            errorCode: 'DUPLICATE_PROVIDER_LEAD_ID',
            errorMessage: `Idempotency check skipped already-processed Meta leadgen_id ${leadgenId}.`,
            retryCount: 0,
            isSynthetic,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          this.recordEventLog(dupEvent);
          events.push(dupEvent);
        };
        if (seenSet.has(leadgenId)) {
          skipDuplicate();
          continue;
        }

        // Step 3: Retrieve full lead details via authorized server-side API call (with transient retry)
        const syntheticGraphLead = isSynthetic ? params.syntheticLeadMap?.get(leadgenId) : undefined;
        let graphLead: MetaGraphLeadDetails | undefined;
        let fetchErrorCode = '';
        let fetchErrorMessage = '';
        let attempts = 0;

        if (params.simulateTransientError && isSynthetic) {
          attempts = 3;
          fetchErrorCode = 'META_429_RATE_LIMIT';
          fetchErrorMessage =
            '[SYNTHETIC TEST] Simulated transient Meta Graph API rate-limit error (HTTP 429) after 3 attempts. Click Retry to verify recovery.';
        } else if (isSynthetic && syntheticGraphLead) {
          graphLead = syntheticGraphLead;
        } else {
          const { pageAccessToken } = this.getDecryptedTokensForCompany(companyId, pageId);
          if (!pageAccessToken) {
            fetchErrorCode = 'MISSING_PAGE_TOKEN';
            fetchErrorMessage = `Encrypted Page Access Token is unavailable on server for Page ${pageId}. Reconnect Meta account.`;
          } else {
            const fetcher: LeadFetcherFn =
              params.leadFetcher ||
              ((p) =>
                fetchMetaLeadDetailsById({
                  leadgenId: p.leadgenId,
                  pageAccessToken: p.pageAccessToken,
                  appSecret: p.appSecret,
                }));

            for (let attempt = 1; attempt <= 3; attempt++) {
              attempts = attempt;
              const fetched = await fetcher({
                leadgenId,
                pageId,
                pageAccessToken,
                appSecret,
              });
              if (fetched.ok && fetched.lead) {
                graphLead = fetched.lead;
                fetchErrorCode = '';
                fetchErrorMessage = '';
                break;
              }
              fetchErrorCode = fetched.errorCode || 'META_FETCH_ERROR';
              fetchErrorMessage = fetched.errorMessage || 'Failed to retrieve lead details.';
              if (!fetched.transient) {
                break;
              }
            }
          }
        }

        if (!graphLead) {
          failedCount++;
          const failEvent: ServerMetaEventLog = {
            id: `meta_evt_${crypto.randomBytes(8).toString('hex')}`,
            companyId,
            provider: 'meta_ads',
            eventType: isSynthetic ? 'synthetic_test' : 'api_error',
            status: 'failed',
            providerLeadId: leadgenId,
            pageId,
            formId,
            errorCode: fetchErrorCode || 'META_LEAD_FETCH_FAILED',
            errorMessage: fetchErrorMessage || 'Could not retrieve lead payload from Meta.',
            retryCount: attempts,
            isSynthetic,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            retryPayload: {
              leadgenId,
              pageId,
              formId,
              adId,
              syntheticGraphLead,
            },
          };
          this.recordEventLog(failEvent);
          events.push(failEvent);
          continue;
        }

        // Steps 4–11: Map fields, normalize phone/email, set Meta Ads source + Unclassified temp + assignment
        if (this.leadSink) {
          conn.roundRobinMembers = await this.leadSink.activeMembers(companyId, false).catch(() => conn.roundRobinMembers);
        }
        const captured = this.materializeCapturedLead({
          companyId,
          conn,
          pageId,
          formId: graphLead.form_id || formId,
          graphLead,
          fallbackAdId: adId,
          isSynthetic,
        });

        if (this.leadSink) {
          let saved: SavedLead;
          try {
            saved = await this.leadSink.save(metaLeadToCapturedLead(captured));
          } catch (err) {
            console.error('[meta-ads] lead could not be saved:', err instanceof Error ? err.message : err);
            failedCount++;
            saveFailed = true;
            const failEvent: ServerMetaEventLog = {
              id: `meta_evt_${crypto.randomBytes(8).toString('hex')}`,
              companyId,
              provider: 'meta_ads',
              eventType: isSynthetic ? 'synthetic_test' : 'api_error',
              status: 'failed',
              providerLeadId: leadgenId,
              pageId,
              formId,
              errorCode: 'LEAD_SAVE_FAILED',
              errorMessage: 'The lead could not be saved. Meta was asked to send it again.',
              retryCount: attempts,
              isSynthetic,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              retryPayload: { leadgenId, pageId, formId, adId, syntheticGraphLead },
            };
            this.recordEventLog(failEvent);
            events.push(failEvent);
            continue;
          }
          seenSet.add(leadgenId);
          this.processedLeadIdsByCompany.set(companyId, seenSet);
          // Already in the database, e.g. received before a restart or by another server process.
          if (saved.outcome === 'duplicate') {
            skipDuplicate();
            continue;
          }
          conn.lastCrmLeadId = saved.leadId;
        } else {
          seenSet.add(leadgenId);
          this.processedLeadIdsByCompany.set(companyId, seenSet);
          const queue = this.pendingCapturedLeadsByCompany.get(companyId) || [];
          queue.push(captured);
          this.pendingCapturedLeadsByCompany.set(companyId, queue.slice(-200));
        }

        conn.lastLeadReceivedAt = captured.capturedAt;
        conn.lastLeadName = captured.fullName;
        conn.lastLeadId = captured.providerLeadId;
        conn.totalLeadsCaptured += 1;
        if (isSynthetic) {
          conn.lastSyntheticTestAt = captured.capturedAt;
          conn.lastSyntheticTestStatus = `Synthetic ${captured.platform} lead captured (${captured.providerLeadId})`;
        }
        conn.updatedAt = captured.capturedAt;

        const okEvent: ServerMetaEventLog = {
          id: `meta_evt_${crypto.randomBytes(8).toString('hex')}`,
          companyId,
          provider: 'meta_ads',
          eventType: isSynthetic ? 'synthetic_test' : 'live_webhook',
          status: 'processed',
          providerLeadId: leadgenId,
          pageId,
          formId: captured.formId,
          errorCode: '',
          errorMessage: isSynthetic
            ? `[SYNTHETIC TEST] Captured "${captured.fullName}" (${captured.platform}) assigned to ${captured.assignedToName}.`
            : `Captured "${captured.fullName}" (${captured.platform}) assigned to ${captured.assignedToName}.`,
          retryCount: Math.max(0, attempts - 1),
          isSynthetic,
          createdAt: captured.capturedAt,
          updatedAt: captured.capturedAt,
        };
        this.recordEventLog(okEvent);
        events.push(okEvent);
        capturedLeads.push(captured);
        processedCount++;
      }
    }

    return {
      // An error makes Meta send the delivery again; leads already saved are then skipped.
      httpStatus: saveFailed ? 500 : 200,
      accepted: !saveFailed,
      isSynthetic,
      processedCount,
      duplicateCount,
      failedCount,
      ignoredCount,
      capturedLeads,
      events,
      detail: isSynthetic
        ? `[SYNTHETIC TEST] Processed ${processedCount}, duplicates skipped ${duplicateCount}, failed ${failedCount}.`
        : `Processed ${processedCount}, duplicates skipped ${duplicateCount}, failed ${failedCount}.`,
    };
  }

  /**
   * Retries a previously failed event for an authorized tenant workspace.
   */
  async retryFailedEvent(params: {
    companyId: string;
    eventId: string;
    appSecret: string;
    leadFetcher?: LeadFetcherFn;
  }): Promise<{
    ok: boolean;
    capturedLead?: CapturedMetaLeadPayload;
    savedLead?: SavedLead;
    event?: ServerMetaEventLog;
    error?: string;
  }> {
    const logs = this.eventLogsByCompany.get(params.companyId) || [];
    const target = logs.find((e) => e.id === params.eventId);
    if (!target) {
      return { ok: false, error: 'Failed event record not found for this company.' };
    }
    if (!target.retryPayload) {
      return { ok: false, error: 'This event does not contain a retryable Meta leadgen payload.' };
    }

    const conn = this.getOrCreateConnection(params.companyId);
    const { leadgenId, pageId, formId, adId, syntheticGraphLead } = target.retryPayload;

    // Idempotency guard
    const seenSet = this.processedLeadIdsByCompany.get(params.companyId) || new Set<string>();
    if (seenSet.has(leadgenId)) {
      target.status = 'resolved';
      target.errorCode = 'DUPLICATE_PROVIDER_LEAD_ID';
      target.errorMessage = `Resolved via idempotency: leadgen_id ${leadgenId} was already captured.`;
      target.updatedAt = new Date().toISOString();
      this.recordEventLog(target);
      return { ok: true, event: target };
    }

    let graphLead: MetaGraphLeadDetails | undefined;
    if (target.isSynthetic && syntheticGraphLead) {
      graphLead = syntheticGraphLead;
    } else {
      const { pageAccessToken } = this.getDecryptedTokensForCompany(params.companyId, pageId);
      if (!pageAccessToken) {
        target.retryCount += 1;
        target.errorCode = 'MISSING_PAGE_TOKEN';
        target.errorMessage = 'Reconnect Meta account before retrying live event.';
        target.updatedAt = new Date().toISOString();
        this.recordEventLog(target);
        return { ok: false, error: target.errorMessage, event: target };
      }

      const fetcher: LeadFetcherFn =
        params.leadFetcher ||
        ((p) =>
          fetchMetaLeadDetailsById({
            leadgenId: p.leadgenId,
            pageAccessToken: p.pageAccessToken,
            appSecret: p.appSecret,
          }));

      const fetched = await fetcher({
        leadgenId,
        pageId,
        pageAccessToken,
        appSecret: params.appSecret,
      });
      if (!fetched.ok || !fetched.lead) {
        target.retryCount += 1;
        target.errorCode = fetched.errorCode;
        target.errorMessage = fetched.errorMessage;
        target.updatedAt = new Date().toISOString();
        this.recordEventLog(target);
        return { ok: false, error: fetched.errorMessage, event: target };
      }
      graphLead = fetched.lead;
    }

    if (this.leadSink) {
      conn.roundRobinMembers = await this.leadSink.activeMembers(params.companyId, false).catch(() => conn.roundRobinMembers);
    }
    const captured = this.materializeCapturedLead({
      companyId: params.companyId,
      conn,
      pageId,
      formId: graphLead.form_id || formId,
      graphLead,
      fallbackAdId: adId,
      isSynthetic: target.isSynthetic,
    });

    let savedLead: SavedLead | undefined;
    if (this.leadSink) {
      try {
        savedLead = await this.leadSink.save(metaLeadToCapturedLead(captured));
      } catch (err) {
        console.error('[meta-ads] lead could not be saved:', err instanceof Error ? err.message : err);
        target.retryCount += 1;
        target.errorCode = 'LEAD_SAVE_FAILED';
        target.errorMessage = 'The lead could not be saved. Please retry.';
        target.updatedAt = new Date().toISOString();
        this.recordEventLog(target);
        return { ok: false, error: target.errorMessage, event: target };
      }
      conn.lastCrmLeadId = savedLead.leadId;
    } else {
      const queue = this.pendingCapturedLeadsByCompany.get(params.companyId) || [];
      queue.push(captured);
      this.pendingCapturedLeadsByCompany.set(params.companyId, queue.slice(-200));
    }
    seenSet.add(leadgenId);
    this.processedLeadIdsByCompany.set(params.companyId, seenSet);

    conn.lastLeadReceivedAt = captured.capturedAt;
    conn.lastLeadName = captured.fullName;
    conn.lastLeadId = captured.providerLeadId;
    conn.totalLeadsCaptured += 1;
    conn.updatedAt = captured.capturedAt;

    target.status = 'resolved';
    target.retryCount += 1;
    target.errorCode = '';
    target.errorMessage = target.isSynthetic
      ? `[SYNTHETIC TEST] Retry succeeded — captured "${captured.fullName}" assigned to ${captured.assignedToName}.`
      : `Retry succeeded — captured "${captured.fullName}" assigned to ${captured.assignedToName}.`;
    target.updatedAt = captured.capturedAt;
    this.recordEventLog(target);

    return { ok: true, capturedLead: captured, savedLead, event: target };
  }

  private materializeCapturedLead(params: {
    companyId: string;
    conn: ServerTenantMetaConnection;
    pageId: string;
    formId: string;
    graphLead: MetaGraphLeadDetails;
    fallbackAdId?: string;
    isSynthetic: boolean;
  }): CapturedMetaLeadPayload {
    const { companyId, conn, pageId, formId, graphLead, fallbackAdId, isSynthetic } = params;
    const mapped = applyMetaFieldMapping(graphLead.field_data || [], conn.fieldMapping);
    const assignee = resolveMetaLeadAssignee(conn);
    conn.roundRobinCursor = assignee.nextCursor;

    const platform = normalizeMetaPlatform(graphLead.platform);
    const nowIso = new Date().toISOString();
    const formName = graphLead.form_name || conn.selectedFormName || (formId ? `Instant Form ${formId}` : 'Meta Instant Form');
    const campaignName = String(graphLead.campaign_name || '').trim().slice(0, 120) || (isSynthetic ? 'Synthetic Meta Lead Ads Campaign' : 'Meta Lead Ads');

    return {
      captureId: `mcap_${crypto.randomBytes(8).toString('hex')}`,
      companyId,
      providerLeadId: String(graphLead.id).slice(0, 128),
      pageId: pageId.slice(0, 64),
      formId: formId.slice(0, 64),
      formName: formName.slice(0, 160),
      adId: String(graphLead.ad_id || fallbackAdId || '').slice(0, 64),
      adName: String(graphLead.ad_name || '').slice(0, 160),
      campaignId: String(graphLead.campaign_id || '').slice(0, 64),
      campaignName,
      platform,
      fullName: mapped.fullName,
      phone: mapped.phone,
      alternatePhone: mapped.alternatePhone,
      email: mapped.email,
      city: mapped.city,
      productInterest: mapped.productInterest,
      notesSummary: mapped.notesSummary,
      phoneNormalized: normalizePhoneKey(mapped.phone),
      emailNormalized: normalizeEmailKey(mapped.email),
      assignedToUid: assignee.uid,
      assignedToName: assignee.name,
      isSynthetic,
      capturedAt: nowIso,
    };
  }
}

export const metaLeadAdsEngine = new MetaLeadAdsEngine();
