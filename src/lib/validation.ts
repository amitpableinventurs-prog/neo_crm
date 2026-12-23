import type {
  AllowedImageMime,
  CurrencyCode,
  Lead,
  LeadFollowUpFilter,
  LeadSortField,
  LeadSource,
  LeadStatus,
  LeadStatusFilter,
  LeadTemperature,
  SortDirection,
  TenantRole,
} from '../types/crm';

export const ID_REGEX = /^[a-zA-Z0-9_-]+$/;
export const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
export const EMAIL_REGEX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Allowed: empty, any https URL, bundled assets, or images uploaded to this server (/api/files/<id>).
export const SAFE_LOGO_URL_REGEX =
  /^(|https:\/\/.*|\/src\/assets\/images\/[a-zA-Z0-9_\-.]+|\/api\/files\/[A-Za-z0-9_-]{10,64})$/;

export const MAX_IMAGE_UPLOAD_BYTES = 1024 * 1024; // 1 MB strict upload limit
export const ALLOWED_IMAGE_MIMES: ReadonlyArray<Exclude<AllowedImageMime, ''>> = [
  'image/png',
  'image/jpeg',
  'image/webp',
];

export const DEFAULT_BRAND_PRIMARY = '#142A48';
export const DEFAULT_BRAND_ACCENT = '#D4AF37';
export const DEFAULT_TIMEZONE = 'Asia/Kolkata';
/** assignedToUid of a lead that has no owner. */
export const UNASSIGNED_UID = 'unassigned';
export const DEFAULT_CURRENCY: CurrencyCode = 'INR';

export const APEX_LOGO_URL = '/src/assets/images/logo_apex_motors_1795594823077.jpg';
export const VERDANT_LOGO_URL = '/src/assets/images/logo_verdant_clinics_1795594823330.jpg';
export const LOGIN_BACKDROP_URL = '/src/assets/images/login_architecture_backdrop_1795594823120.jpg';

export const SUPPORTED_CURRENCIES: Array<{ code: CurrencyCode; label: string; locale: string }> = [
  { code: 'INR', label: 'INR (₹ Indian Rupee)', locale: 'en-IN' },
  { code: 'USD', label: 'USD ($ US Dollar)', locale: 'en-US' },
  { code: 'AED', label: 'AED (UAE Dirham)', locale: 'en-AE' },
  { code: 'GBP', label: 'GBP (£ British Pound)', locale: 'en-GB' },
  { code: 'EUR', label: 'EUR (€ Euro)', locale: 'en-IE' },
  { code: 'SGD', label: 'SGD (S$ Singapore Dollar)', locale: 'en-SG' },
];

export const SUPPORTED_TIMEZONES: Array<{ value: string; label: string }> = [
  { value: 'Asia/Kolkata', label: 'India Standard Time (Asia/Kolkata, UTC+05:30)' },
  { value: 'Asia/Dubai', label: 'Gulf Standard Time (Asia/Dubai, UTC+04:00)' },
  { value: 'Asia/Singapore', label: 'Singapore Time (Asia/Singapore, UTC+08:00)' },
  { value: 'Europe/London', label: 'United Kingdom (Europe/London)' },
  { value: 'America/New_York', label: 'US Eastern (America/New_York)' },
  { value: 'UTC', label: 'Coordinated Universal Time (UTC)' },
];

export const DEFAULT_PIPELINE_STAGES = [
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
];

export const LEAD_TEMPERATURES: ReadonlyArray<LeadTemperature> = [
  'unclassified',
  'cold',
  'warm',
  'hot',
];

export const LEAD_TEMPERATURE_META: Record<
  LeadTemperature,
  {
    label: string;
    colorName: string;
    description: string;
    badgeClass: string;
    dotClass: string;
    textClass: string;
  }
> = {
  unclassified: {
    label: 'Unclassified',
    colorName: 'Grey',
    description: 'Newly captured lead awaiting manual temperature qualification.',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-300',
    dotClass: 'bg-slate-500',
    textClass: 'text-slate-600',
  },
  cold: {
    label: 'Cold',
    colorName: 'Blue',
    description: 'Low purchase intent or no immediate requirement.',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
    dotClass: 'bg-blue-600',
    textClass: 'text-blue-700',
  },
  warm: {
    label: 'Warm',
    colorName: 'Amber',
    description: 'Interested customer considering a purchase.',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    dotClass: 'bg-amber-500',
    textClass: 'text-amber-700',
  },
  hot: {
    label: 'Hot',
    colorName: 'Red',
    description: 'High purchase intent or close to conversion.',
    badgeClass: 'bg-red-50 text-red-800 border-red-200',
    dotClass: 'bg-red-600',
    textClass: 'text-red-700',
  },
};

export const LEAD_SOURCES: LeadSource[] = [
  'Meta Ads',
  'Google Ads',
  'Website',
  'Walk-in',
  'Referral',
  'Phone Inquiry',
  'Partner',
  'Campaign',
  'Other',
];

export const ROLE_LABELS: Record<TenantRole | 'super_admin', string> = {
  super_admin: 'Neonage Super Admin',
  client_admin: 'Client Administrator',
  sales_manager: 'Sales Manager',
  sales_executive: 'Sales Executive',
};

export function sanitizeId(raw: string, maxLength = 64): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength);
  return cleaned || `id_${Date.now()}`;
}

export function sanitizeUid(raw: string, maxLength = 128): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .slice(0, maxLength);
  return cleaned || `uid_${Date.now()}`;
}

export function createInviteId(companyId: string, email: string): string {
  const normalizedEmail = email.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const combined = `inv_${companyId}_${normalizedEmail}`.slice(0, 120);
  return combined.replace(/_+$/, '');
}

export function generateDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
}

export function clampString(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}

export function isValidHexColor(color: string): boolean {
  return HEX_COLOR_REGEX.test(color);
}

export function isValidEmail(email: string): boolean {
  const trimmed = email.trim().toLowerCase();
  return trimmed.length >= 3 && trimmed.length <= 160 && EMAIL_REGEX.test(trimmed);
}

export function isSafeLogoUrl(url: string): boolean {
  const trimmed = url.trim();
  return trimmed.length <= 1000 && SAFE_LOGO_URL_REGEX.test(trimmed);
}

export function formatCurrency(amount: number, currency: CurrencyCode = 'INR'): string {
  const safe = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
  const meta = SUPPORTED_CURRENCIES.find((c) => c.code === currency) || SUPPORTED_CURRENCIES[0];
  return new Intl.NumberFormat(meta.locale, {
    style: 'currency',
    currency: meta.code,
    maximumFractionDigits: 0,
  }).format(safe);
}

export function formatInr(amount: number): string {
  return formatCurrency(amount, 'INR');
}

function toDateObj(input: unknown): Date | null {
  if (!input) return null;
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? null : input;
  }
  if (typeof input === 'number' && Number.isFinite(input)) {
    const parsed = new Date(input);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof input === 'string') {
    const parsed = new Date(input);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof input === 'object' && input !== null) {
    const obj = input as { toDate?: () => Date; toMillis?: () => number; seconds?: number };
    if (typeof obj.toDate === 'function') {
      try {
        const d = obj.toDate();
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
      } catch {
        // Fallback below
      }
    }
    if (typeof obj.toMillis === 'function') {
      try {
        const ms = obj.toMillis();
        if (Number.isFinite(ms)) return new Date(ms);
      } catch {
        // Fallback below
      }
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      return new Date(obj.seconds * 1000);
    }
  }
  return null;
}

export function formatShortDate(input: unknown, timezone = DEFAULT_TIMEZONE): string {
  const date = toDateObj(input);
  if (!date) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: timezone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(date);
  }
}

export function formatDateTime(input: unknown, timezone = DEFAULT_TIMEZONE): string {
  const date = toDateObj(input);
  if (!date) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }
}

export function escapeCsvCell(raw: string | number | null | undefined): string {
  const str = String(raw ?? '').replace(/\u0000/g, '');
  const formulaSafe = /^[\s\t\r]*[=+\-@]|^[\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

/**
 * Inspects binary magic bytes to verify genuine PNG, JPG, or WebP content
 * (guards against renamed non-image or script files).
 */
export function detectImageMimeFromBytes(bytes: Uint8Array): Exclude<AllowedImageMime, ''> | null {
  if (bytes.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // WebP: RIFF .... WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

export function base64ToSafeBlobUrl(base64: string, mime: AllowedImageMime): string | null {
  if (!base64 || !mime || !ALLOWED_IMAGE_MIMES.includes(mime)) return null;
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const detected = detectImageMimeFromBytes(bytes);
    if (!detected) return null;
    const blob = new Blob([bytes], { type: detected });
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

export interface ProcessedBrandImage {
  blob: Blob;
  base64: string;
  mime: Exclude<AllowedImageMime, ''>;
  width: number;
  height: number;
  byteSize: number;
}

/**
 * Validates size (<= 1 MB), MIME type, magic bytes, decodes image, and resizes via HTML5 Canvas.
 * Logo: max 256px on longest edge. Favicon: exact 64x64 square PNG.
 */
export async function validateAndResizeBrandImage(
  file: File,
  kind: 'logo' | 'favicon'
): Promise<ProcessedBrandImage> {
  if (file.size === 0) {
    throw new Error('Selected file is empty.');
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error('File exceeds the 1 MB maximum upload limit.');
  }
  if (!ALLOWED_IMAGE_MIMES.includes(file.type as Exclude<AllowedImageMime, ''>)) {
    throw new Error('Only PNG, JPG, and WebP images are accepted.');
  }

  const buffer = await file.arrayBuffer();
  const headerBytes = new Uint8Array(buffer.slice(0, 16));
  const verifiedMime = detectImageMimeFromBytes(headerBytes);
  if (!verifiedMime) {
    throw new Error('Invalid image file content. Upload a genuine PNG, JPG, or WebP image.');
  }

  const objectUrl = URL.createObjectURL(new Blob([buffer], { type: verifiedMime }));
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image content.'));
      el.src = objectUrl;
    });

    const maxDim = kind === 'favicon' ? 64 : 256;
    let targetW = img.naturalWidth;
    let targetH = img.naturalHeight;

    if (kind === 'favicon') {
      targetW = 64;
      targetH = 64;
    } else if (targetW > maxDim || targetH > maxDim) {
      const ratio = Math.min(maxDim / targetW, maxDim / targetH);
      targetW = Math.max(1, Math.round(targetW * ratio));
      targetH = Math.max(1, Math.round(targetH * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser canvas unavailable for image resizing.');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outputMime: Exclude<AllowedImageMime, ''> =
      kind === 'favicon' ? 'image/png' : 'image/webp';
    const quality = kind === 'favicon' ? 0.92 : 0.84;

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error('Failed to encode resized image.'));
        },
        outputMime,
        quality
      );
    });

    // Fallback to PNG if browser doesn't support WebP canvas encoding
    const finalMime = ALLOWED_IMAGE_MIMES.includes(blob.type as Exclude<AllowedImageMime, ''>)
      ? (blob.type as Exclude<AllowedImageMime, ''>)
      : 'image/png';

    const outBytes = new Uint8Array(await blob.arrayBuffer());
    const maxBase64Len = kind === 'favicon' ? 35000 : 85000;
    let binary = '';
    for (let i = 0; i < outBytes.length; i++) {
      binary += String.fromCharCode(outBytes[i]);
    }
    const base64 = btoa(binary);

    if (base64.length > maxBase64Len) {
      throw new Error(
        `Resized ${kind} is too complex (${Math.round(outBytes.length / 1024)} KB). Use a simpler logo image.`
      );
    }

    return {
      blob,
      base64,
      mime: finalMime,
      width: targetW,
      height: targetH,
      byteSize: outBytes.length,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// ============================================================================
// Lead Temperature, Value, Phone Normalization, Duplicate & Filter Helpers
// ============================================================================

export function normalizeLeadTemperature(value: unknown): LeadTemperature {
  if (value === 'cold' || value === 'warm' || value === 'hot' || value === 'unclassified') {
    return value;
  }
  return 'unclassified';
}

export function getLeadTemperature(
  lead: Pick<Lead, 'lead_temperature' | 'temperature'>
): LeadTemperature {
  return normalizeLeadTemperature(lead.lead_temperature ?? lead.temperature);
}

export function getExpectedDealValue(
  lead: Pick<Lead, 'expectedDealValue' | 'dealValueInr'>
): number {
  const val = Number(lead.expectedDealValue ?? lead.dealValueInr ?? 0);
  return Number.isFinite(val) && val > 0 ? val : 0;
}

export function getConvertedDealValue(
  lead: Pick<Lead, 'convertedDealValue' | 'expectedDealValue' | 'dealValueInr' | 'status'>
): number {
  if (lead.status !== 'won') {
    return 0;
  }
  if (lead.convertedDealValue !== undefined && lead.convertedDealValue !== null) {
    const val = Number(lead.convertedDealValue);
    if (Number.isFinite(val) && val > 0) return val;
  }
  return getExpectedDealValue(lead);
}

export function deriveLeadStatusFromStage(stage: string, fallback: LeadStatus = 'open'): LeadStatus {
  const s = stage.trim().toLowerCase();
  if (s === 'converted' || s === 'closed won' || s === 'vehicle delivered' || s === 'enrolled') {
    return 'won';
  }
  if (s === 'lost' || s === 'closed lost') {
    return 'lost';
  }
  if (fallback === 'won' || fallback === 'lost') {
    return 'open';
  }
  return fallback;
}

/**
 * Normalizes a phone number into a 10-digit canonical Indian/local key for duplicate detection
 * (e.g. "+91 98220-61409", "09822061409", and "98220 61409" all map to "9822061409").
 */
export function normalizePhoneForDuplicate(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 7) return '';
  if (digits.length >= 10) {
    return digits.slice(-10);
  }
  return digits;
}

/**
 * Normalizes a phone number into international E.164 digits (without leading '+') for wa.me links.
 * Defaults 10-digit Indian mobile numbers to country code 91.
 */
export function normalizePhoneForWhatsApp(
  raw: string,
  defaultCountryCode = '91'
): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.length === 10) {
    digits = `${defaultCountryCode}${digits}`;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = `${defaultCountryCode}${digits.slice(1)}`;
  }
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

export function buildWhatsAppUrl(
  raw: string,
  prefillMessage?: string,
  defaultCountryCode = '91'
): string | null {
  const intl = normalizePhoneForWhatsApp(raw, defaultCountryCode);
  if (!intl) return null;
  const base = `https://wa.me/${intl}`;
  if (prefillMessage && prefillMessage.trim()) {
    return `${base}?text=${encodeURIComponent(prefillMessage.trim())}`;
  }
  return base;
}

export function normalizePhoneForTel(raw: string, defaultCountryCode = '91'): string | null {
  if (!raw) return null;
  const intl = normalizePhoneForWhatsApp(raw, defaultCountryCode);
  if (intl) return `tel:+${intl}`;
  const trimmed = raw.replace(/[^\d+]/g, '');
  return trimmed.replace(/\D/g, '').length >= 7 ? `tel:${trimmed}` : null;
}

export interface DuplicateMatch {
  lead: Lead;
  reasons: string[];
}

export function findDuplicateLeads(
  candidate: { phone?: string; alternatePhone?: string; email?: string },
  existingLeads: Lead[],
  excludeLeadId?: string
): DuplicateMatch[] {
  const candPhone = normalizePhoneForDuplicate(candidate.phone || '');
  const candAlt = normalizePhoneForDuplicate(candidate.alternatePhone || '');
  const candEmail = (candidate.email || '').trim().toLowerCase();

  if (!candPhone && !candAlt && !candEmail) return [];

  const matches: DuplicateMatch[] = [];
  for (const lead of existingLeads) {
    if (excludeLeadId && lead.id === excludeLeadId) continue;
    const reasons: string[] = [];

    const existingPhone = lead.phoneNormalized || normalizePhoneForDuplicate(lead.phone || '');
    const existingAlt = normalizePhoneForDuplicate(lead.alternatePhone || '');
    const existingEmail = lead.emailNormalized || (lead.email || '').trim().toLowerCase();

    if (candPhone && (candPhone === existingPhone || candPhone === existingAlt)) {
      reasons.push('Mobile number match');
    }
    if (candAlt && (candAlt === existingPhone || candAlt === existingAlt)) {
      if (!reasons.includes('Mobile number match')) {
        reasons.push('Alternate mobile match');
      }
    }
    if (candEmail && existingEmail && candEmail === existingEmail) {
      reasons.push('Email match');
    }

    if (reasons.length > 0) {
      matches.push({ lead, reasons });
    }
  }
  return matches;
}

export function getLeadTimestampMs(input: unknown): number {
  const d = toDateObj(input);
  return d ? d.getTime() : 0;
}

export function parseFollowUpDateMs(nextFollowUpAt: string | undefined): number | null {
  if (!nextFollowUpAt || !nextFollowUpAt.trim()) return null;
  const trimmed = nextFollowUpAt.trim();
  // Treat date-only strings (YYYY-MM-DD) as local end-of-day so "due today" stays due all day
  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]) - 1;
    const day = Number(dateOnlyMatch[3]);
    const d = new Date(year, month, day, 23, 59, 59, 999);
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }
  const due = new Date(trimmed);
  return Number.isNaN(due.getTime()) ? null : due.getTime();
}

export function getFollowUpBucket(
  nextFollowUpAt: string | undefined,
  now = new Date()
): Exclude<LeadFollowUpFilter, 'all'> {
  const dueMs = parseFollowUpDateMs(nextFollowUpAt);
  if (dueMs === null) return 'none';

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endOfToday = startOfToday + 86400000 - 1;

  if (dueMs < now.getTime()) return 'overdue';
  if (dueMs >= startOfToday && dueMs <= endOfToday) return 'due_today';
  return 'upcoming';
}

export interface LeadFilterCriteria {
  search?: string;
  showArchived?: boolean;
  dateFrom?: string; // YYYY-MM-DD
  dateTo?: string; // YYYY-MM-DD
  executiveUid?: string; // 'all' or uid
  temperature?: 'all' | LeadTemperature;
  status?: LeadStatusFilter;
  stage?: string; // 'all' or stage
  source?: 'all' | LeadSource;
  campaign?: string; // 'all' or campaignName
  followUpStatus?: LeadFollowUpFilter;
}

export function filterAndSortLeads(
  leads: Lead[],
  filters: LeadFilterCriteria,
  sortBy: LeadSortField = 'updatedAt',
  sortDir: SortDirection = 'desc',
  now = new Date()
): Lead[] {
  const q = (filters.search || '').trim().toLowerCase();
  const qDigits = q.replace(/\D/g, '');
  const wantArchived = Boolean(filters.showArchived);

  const fromMs = filters.dateFrom ? new Date(`${filters.dateFrom}T00:00:00`).getTime() : null;
  const toMs = filters.dateTo ? new Date(`${filters.dateTo}T23:59:59.999`).getTime() : null;

  const filtered = leads.filter((lead) => {
    const isArchived = Boolean(lead.isArchived);
    if (isArchived !== wantArchived) return false;

    if (filters.status && filters.status !== 'all') {
      if (lead.status !== filters.status) return false;
    }
    if (filters.executiveUid && filters.executiveUid !== 'all') {
      if (lead.assignedToUid !== filters.executiveUid) return false;
    }
    if (filters.temperature && filters.temperature !== 'all') {
      if (getLeadTemperature(lead) !== filters.temperature) return false;
    }
    if (filters.stage && filters.stage !== 'all') {
      if (lead.stage !== filters.stage) return false;
    }
    if (filters.source && filters.source !== 'all') {
      if (lead.source !== filters.source) return false;
    }
    if (filters.campaign && filters.campaign !== 'all') {
      if ((lead.campaignName || '').trim() !== filters.campaign) return false;
    }
    if (filters.followUpStatus && filters.followUpStatus !== 'all') {
      const bucket = getFollowUpBucket(lead.nextFollowUpAt, now);
      if (bucket !== filters.followUpStatus) return false;
    }
    if (fromMs !== null || toMs !== null) {
      const createdMs = getLeadTimestampMs(lead.createdAt) || getLeadTimestampMs(lead.updatedAt);
      if (fromMs !== null && createdMs < fromMs) return false;
      if (toMs !== null && createdMs > toMs) return false;
    }

    if (q) {
      const nameHit = lead.fullName.toLowerCase().includes(q);
      const emailHit = (lead.email || '').toLowerCase().includes(q);
      const phoneHit =
        (lead.phone || '').toLowerCase().includes(q) ||
        (lead.alternatePhone || '').toLowerCase().includes(q) ||
        (qDigits.length >= 4 &&
          ((lead.phone || '').replace(/\D/g, '').includes(qDigits) ||
            (lead.alternatePhone || '').replace(/\D/g, '').includes(qDigits)));
      const orgHit = (lead.companyOrOrg || '').toLowerCase().includes(q);
      const cityHit = (lead.city || '').toLowerCase().includes(q);
      const prodHit = (lead.productInterest || '').toLowerCase().includes(q);
      if (!nameHit && !emailHit && !phoneHit && !orgHit && !cityHit && !prodHit) return false;
    }

    return true;
  });

  const dir = sortDir === 'asc' ? 1 : -1;
  return [...filtered].sort((a, b) => {
    switch (sortBy) {
      case 'fullName':
        return a.fullName.localeCompare(b.fullName) * dir;
      case 'expectedDealValue':
        return (getExpectedDealValue(a) - getExpectedDealValue(b)) * dir;
      case 'createdAt':
        return (getLeadTimestampMs(a.createdAt) - getLeadTimestampMs(b.createdAt)) * dir;
      case 'nextFollowUpAt': {
        const aVal = a.nextFollowUpAt ? new Date(a.nextFollowUpAt).getTime() : 0;
        const bVal = b.nextFollowUpAt ? new Date(b.nextFollowUpAt).getTime() : 0;
        if (!aVal && !bVal) return 0;
        if (!aVal) return 1;
        if (!bVal) return -1;
        return (aVal - bVal) * dir;
      }
      case 'updatedAt':
      default:
        return (getLeadTimestampMs(a.updatedAt) - getLeadTimestampMs(b.updatedAt)) * dir;
    }
  });
}

/**
 * Strips email addresses, phone-like digit runs (7+ digits), and bearer/secret tokens
 * so diagnostic integration logs never expose lead PII or webhook credentials.
 */
export function sanitizeIntegrationLogMessage(raw: string, maxLength = 460): string {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(
      /(?:google_key|webhook_key|api_key|access_token|app_secret|secret|token|bearer)\s*[:=]\s*[^\s,;]+/gi,
      '[redacted-secret]'
    )
    .replace(/\b(?:ngads_|EAAG)[A-Za-z0-9_-]{6,}\b/g, '[redacted-secret]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]')
    .replace(/(?:\+?\d[\d\s\-().]{6,}\d)/g, '[redacted-phone]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, maxLength);
}

