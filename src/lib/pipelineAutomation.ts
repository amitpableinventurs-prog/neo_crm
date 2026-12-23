import {
  DEFAULT_TIMEZONE,
  getLeadTemperature,
  LEAD_TEMPERATURE_META,
  UNASSIGNED_UID,
} from './validation.ts'; // explicit extension: the server runs this file directly in Node
import type {
  Company,
  FollowUp,
  FollowUpPriority,
  FollowUpType,
  InAppNotification,
  Lead,
  LeadTemperature,
  NotificationType,
  TenantRole,
} from '../types/crm';

export const DEFAULT_CRM_TIMEZONE = DEFAULT_TIMEZONE; // 'Asia/Kolkata'

/** Note on an auto-created task whose date a person had already chosen; automation must not move it. */
export const PRESERVED_DATE_NOTE =
  'Auto-created on lead assignment — preserving customer follow-up schedule.';

export interface FollowUpAutomationIntervals {
  hotFollowUpHours: number;
  warmFollowUpDays: number;
  coldFollowUpDays: number;
}

export const DEFAULT_FOLLOW_UP_AUTOMATION: FollowUpAutomationIntervals = {
  hotFollowUpHours: 24,
  warmFollowUpDays: 3,
  coldFollowUpDays: 7,
};

export const PRIMARY_FOLLOW_UP_TYPES: ReadonlyArray<FollowUpType> = [
  'call',
  'whatsapp',
  'email',
  'meeting',
  'demo',
  'test_drive',
  'general_followup',
];

export const FOLLOW_UP_TYPE_META: Record<
  FollowUpType,
  {
    label: string;
    shortLabel: string;
    channelKey: 'call' | 'whatsapp' | 'email' | 'other';
  }
> = {
  call: { label: 'Phone Call', shortLabel: 'Phone Call', channelKey: 'call' },
  whatsapp: { label: 'WhatsApp', shortLabel: 'WhatsApp', channelKey: 'whatsapp' },
  email: { label: 'Email', shortLabel: 'Email', channelKey: 'email' },
  meeting: { label: 'Meeting', shortLabel: 'Meeting', channelKey: 'other' },
  demo: { label: 'Demo', shortLabel: 'Demo', channelKey: 'other' },
  test_drive: { label: 'Test Drive', shortLabel: 'Test Drive', channelKey: 'other' },
  general_followup: {
    label: 'General Follow-up',
    shortLabel: 'General',
    channelKey: 'other',
  },
  // Backward-compatible legacy types from Stage 1–5 records
  proposal: { label: 'Proposal Review', shortLabel: 'Proposal', channelKey: 'other' },
  check_in: { label: 'General Follow-up', shortLabel: 'Check-in', channelKey: 'other' },
};

export const FOLLOW_UP_PRIORITY_META: Record<
  FollowUpPriority,
  { label: string; textClass: string; badgeClass: string }
> = {
  high: {
    label: 'High',
    textClass: 'text-red-700',
    badgeClass: 'bg-red-50 text-red-700 border-red-200',
  },
  medium: {
    label: 'Medium',
    textClass: 'text-amber-700',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  low: {
    label: 'Low',
    textClass: 'text-slate-600',
    badgeClass: 'bg-slate-100 text-slate-600 border-slate-200',
  },
};

export function getFollowUpTypeLabel(type: FollowUpType | string): string {
  const meta = FOLLOW_UP_TYPE_META[type as FollowUpType];
  return meta ? meta.label : String(type).replace(/_/g, ' ');
}

export function getCompanyAutomationIntervals(
  company?: Pick<Company, 'hotFollowUpHours' | 'warmFollowUpDays' | 'coldFollowUpDays'> | null
): FollowUpAutomationIntervals {
  const hotRaw = Number(company?.hotFollowUpHours);
  const warmRaw = Number(company?.warmFollowUpDays);
  const coldRaw = Number(company?.coldFollowUpDays);

  return {
    hotFollowUpHours:
      Number.isFinite(hotRaw) && hotRaw >= 1 && hotRaw <= 168
        ? Math.round(hotRaw)
        : DEFAULT_FOLLOW_UP_AUTOMATION.hotFollowUpHours,
    warmFollowUpDays:
      Number.isFinite(warmRaw) && warmRaw >= 1 && warmRaw <= 30
        ? Math.round(warmRaw)
        : DEFAULT_FOLLOW_UP_AUTOMATION.warmFollowUpDays,
    coldFollowUpDays:
      Number.isFinite(coldRaw) && coldRaw >= 1 && coldRaw <= 60
        ? Math.round(coldRaw)
        : DEFAULT_FOLLOW_UP_AUTOMATION.coldFollowUpDays,
  };
}

// ============================================================================
// Timezone-Consistent Date/Time Engine (Defaults to Asia/Kolkata)
// ============================================================================

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  ymd: string;
}

export function getZonedParts(date: Date, timezone = DEFAULT_CRM_TIMEZONE): ZonedParts {
  const tz = timezone || DEFAULT_CRM_TIMEZONE;
  const formatWith = (zone: string) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = formatWith(tz);
  } catch {
    parts = formatWith(DEFAULT_CRM_TIMEZONE);
  }

  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);

  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  const rawHour = pick('hour');
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = pick('minute');
  const second = pick('second');

  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    ymd: `${year}-${pad(month)}-${pad(day)}`,
  };
}

export function toZonedYmd(epochMs: number, timezone = DEFAULT_CRM_TIMEZONE): string {
  return getZonedParts(new Date(epochMs), timezone).ymd;
}

/**
 * Computes UTC offset in milliseconds for an IANA timezone at a given UTC epoch instant.
 * Example: Asia/Kolkata -> +19800000 (+05:30).
 */
export function getTimezoneOffsetMs(timezone: string, referenceUtcMs: number): number {
  const ref = new Date(referenceUtcMs);
  const p = getZonedParts(ref, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // Zero out sub-second drift from ref
  const refRounded = Math.floor(referenceUtcMs / 1000) * 1000;
  return asUtc - refRounded;
}

/**
 * Converts wall-clock date/time components in a specific IANA timezone to canonical UTC epoch ms.
 */
export function zonedWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timezone = DEFAULT_CRM_TIMEZONE
): number {
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset1 = getTimezoneOffsetMs(timezone, utcGuess);
  const candidate = utcGuess - offset1;
  // Second pass handles DST boundaries accurately in non-IST zones
  const offset2 = getTimezoneOffsetMs(timezone, candidate);
  return utcGuess - offset2;
}

/**
 * Parses saved follow-up timestamps consistently across legacy YYYY-MM-DD, YYYY-MM-DDTHH:mm,
 * and canonical ISO-8601 UTC strings (ending with Z or +/-HH:MM).
 */
export function parseFollowUpDueMs(
  raw: string | undefined | null,
  timezone = DEFAULT_CRM_TIMEZONE
): number | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();

  // Explicit UTC / offset ISO-8601 string
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isNaN(ms) ? null : ms;
  }

  // Date-only string YYYY-MM-DD -> end of day in company timezone (23:59:59)
  const dateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    return zonedWallClockToUtcMs(
      Number(dateOnly[1]),
      Number(dateOnly[2]),
      Number(dateOnly[3]),
      23,
      59,
      59,
      timezone
    );
  }

  // Local datetime string YYYY-MM-DDTHH:mm(:ss) -> interpret in company timezone
  const localDt = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/
  );
  if (localDt) {
    return zonedWallClockToUtcMs(
      Number(localDt[1]),
      Number(localDt[2]),
      Number(localDt[3]),
      Number(localDt[4]),
      Number(localDt[5]),
      Number(localDt[6] || 0),
      timezone
    );
  }

  const fallback = Date.parse(trimmed);
  return Number.isNaN(fallback) ? null : fallback;
}

/**
 * Converts a <input type="datetime-local"> value (interpreted in company timezone, default Asia/Kolkata)
 * into a canonical ISO-8601 UTC string for consistent Firestore storage.
 */
export function normalizeDueAtToIsoUtc(
  raw: string | undefined | null,
  timezone = DEFAULT_CRM_TIMEZONE
): string {
  const ms = parseFollowUpDueMs(raw, timezone);
  if (ms === null) return '';
  return new Date(ms).toISOString();
}

/**
 * Formats an ISO UTC (or legacy) timestamp as YYYY-MM-DDTHH:mm in the company timezone
 * for <input type="datetime-local">.
 */
export function toDateTimeLocalInputValue(
  raw: string | undefined | null,
  timezone = DEFAULT_CRM_TIMEZONE
): string {
  const ms = parseFollowUpDueMs(raw, timezone);
  if (ms === null) return '';
  const p = getZonedParts(new Date(ms), timezone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

export type FollowUpTabBucket = 'today' | 'upcoming' | 'overdue' | 'completed';

/**
 * Classifies a follow-up task into Today, Upcoming, Overdue, or Completed
 * strictly from its saved timestamp vs current time in the company timezone (default Asia/Kolkata).
 */
export function classifyFollowUpTab(
  followUp: Pick<FollowUp, 'status' | 'dueAt'>,
  now = new Date(),
  timezone = DEFAULT_CRM_TIMEZONE
): FollowUpTabBucket {
  if (followUp.status !== 'pending') {
    return 'completed';
  }
  const dueMs = parseFollowUpDueMs(followUp.dueAt, timezone);
  if (dueMs === null) {
    return 'upcoming';
  }
  if (dueMs < now.getTime()) {
    return 'overdue';
  }
  const todayYmd = toZonedYmd(now.getTime(), timezone);
  const dueYmd = toZonedYmd(dueMs, timezone);
  if (dueYmd === todayYmd) {
    return 'today';
  }
  return 'upcoming';
}

export function isOverdueHotLead(
  lead: Pick<Lead, 'status' | 'isArchived' | 'nextFollowUpAt' | 'lead_temperature' | 'temperature'>,
  now = new Date(),
  timezone = DEFAULT_CRM_TIMEZONE
): boolean {
  if (lead.isArchived || lead.status !== 'open') return false;
  if (getLeadTemperature(lead) !== 'hot') return false;
  const dueMs = parseFollowUpDueMs(lead.nextFollowUpAt, timezone);
  return dueMs !== null && dueMs < now.getTime();
}

export function isOverdueHotFollowUp(
  followUp: Pick<FollowUp, 'status' | 'dueAt' | 'leadTemperature'>,
  lead?: Pick<Lead, 'status' | 'isArchived' | 'lead_temperature' | 'temperature'> | null,
  now = new Date(),
  timezone = DEFAULT_CRM_TIMEZONE
): boolean {
  if (followUp.status !== 'pending') return false;
  if (lead && (lead.isArchived || lead.status !== 'open')) return false;
  const temp = lead ? getLeadTemperature(lead) : followUp.leadTemperature;
  if (temp !== 'hot') return false;
  return classifyFollowUpTab(followUp, now, timezone) === 'overdue';
}

// ============================================================================
// Customer Communication Preferences & Opt-Out Enforcement
// ============================================================================

export function getLeadOptOutNotices(
  lead: Pick<Lead, 'doNotContact' | 'optOutCall' | 'optOutWhatsApp' | 'optOutEmail'>
): string[] {
  const notices: string[] = [];
  if (lead.doNotContact) {
    notices.push('Do Not Contact (Full Opt-Out)');
    return notices;
  }
  if (lead.optOutCall) notices.push('No Phone Calls');
  if (lead.optOutWhatsApp) notices.push('No WhatsApp');
  if (lead.optOutEmail) notices.push('No Email');
  return notices;
}

export function checkFollowUpChannelPermission(
  lead: Pick<Lead, 'doNotContact' | 'optOutCall' | 'optOutWhatsApp' | 'optOutEmail'>,
  type: FollowUpType
): { allowed: boolean; reason?: string } {
  if (lead.doNotContact) {
    return {
      allowed: false,
      reason: 'Customer has enabled Do Not Contact (opted out of outreach).',
    };
  }
  const channel = FOLLOW_UP_TYPE_META[type]?.channelKey || 'other';
  if (channel === 'call' && lead.optOutCall) {
    return { allowed: false, reason: 'Customer has opted out of phone calls.' };
  }
  if (channel === 'whatsapp' && lead.optOutWhatsApp) {
    return { allowed: false, reason: 'Customer has opted out of WhatsApp messages.' };
  }
  if (channel === 'email' && lead.optOutEmail) {
    return { allowed: false, reason: 'Customer has opted out of emails.' };
  }
  return { allowed: true };
}

export function resolveAllowedFollowUpType(
  lead: Pick<
    Lead,
    'doNotContact' | 'optOutCall' | 'optOutWhatsApp' | 'optOutEmail' | 'preferredChannel'
  >,
  requestedType?: FollowUpType
): { allowed: boolean; type: FollowUpType; reason?: string } {
  if (lead.doNotContact) {
    return {
      allowed: false,
      type: 'general_followup',
      reason: 'Customer opted out of all contact (Do Not Contact).',
    };
  }

  const candidates: FollowUpType[] = [];
  if (requestedType) candidates.push(requestedType);
  if (lead.preferredChannel && lead.preferredChannel !== 'any') {
    candidates.push(lead.preferredChannel);
  }
  candidates.push('call', 'whatsapp', 'email', 'general_followup');

  for (const candidate of candidates) {
    if (checkFollowUpChannelPermission(lead, candidate).allowed) {
      return { allowed: true, type: candidate };
    }
  }

  return {
    allowed: true,
    type: 'general_followup',
  };
}

// ============================================================================
// Lightweight Follow-Up Automation & Duplicate Task Prevention
// ============================================================================

export interface SuggestedFollowUpSchedule {
  dueAtIso: string;
  priority: FollowUpPriority;
  intervalLabel: string;
  summary: string;
}

export function computeSuggestedFollowUpForTemperature(
  temperature: LeadTemperature,
  company?: Pick<Company, 'hotFollowUpHours' | 'warmFollowUpDays' | 'coldFollowUpDays'> | null,
  now = new Date()
): SuggestedFollowUpSchedule {
  const intervals = getCompanyAutomationIntervals(company);
  const nowMs = now.getTime();

  if (temperature === 'hot') {
    const dueMs = nowMs + intervals.hotFollowUpHours * 60 * 60 * 1000;
    const label =
      intervals.hotFollowUpHours === 24
        ? 'within 24 hours'
        : `within ${intervals.hotFollowUpHours} hour${intervals.hotFollowUpHours === 1 ? '' : 's'}`;
    return {
      dueAtIso: new Date(dueMs).toISOString(),
      priority: 'high',
      intervalLabel: label,
      summary: `Hot lead follow-up (${label}, high priority)`,
    };
  }

  if (temperature === 'warm') {
    const dueMs = nowMs + intervals.warmFollowUpDays * 24 * 60 * 60 * 1000;
    const label = `within ${intervals.warmFollowUpDays} day${intervals.warmFollowUpDays === 1 ? '' : 's'}`;
    return {
      dueAtIso: new Date(dueMs).toISOString(),
      priority: 'medium',
      intervalLabel: label,
      summary: `Warm lead follow-up (${label})`,
    };
  }

  if (temperature === 'cold') {
    const dueMs = nowMs + intervals.coldFollowUpDays * 24 * 60 * 60 * 1000;
    const label = `within ${intervals.coldFollowUpDays} day${intervals.coldFollowUpDays === 1 ? '' : 's'}`;
    return {
      dueAtIso: new Date(dueMs).toISOString(),
      priority: 'low',
      intervalLabel: label,
      summary: `Cold lead check-in (${label})`,
    };
  }

  // Unclassified default on initial assignment: 24 hours, medium priority
  const dueMs = nowMs + 24 * 60 * 60 * 1000;
  return {
    dueAtIso: new Date(dueMs).toISOString(),
    priority: 'medium',
    intervalLabel: 'within 24 hours',
    summary: 'Initial qualification follow-up (within 24 hours)',
  };
}

/**
 * Detects whether an equivalent pending follow-up task already exists to prevent duplicates.
 */
export function findDuplicateOpenFollowUp(
  candidate: {
    leadId: string;
    type: FollowUpType;
    dueAt: string;
    dedupeKey?: string;
  },
  existingFollowUps: FollowUp[],
  timezone = DEFAULT_CRM_TIMEZONE
): FollowUp | null {
  const candDueMs = parseFollowUpDueMs(candidate.dueAt, timezone);
  const candYmd = candDueMs !== null ? toZonedYmd(candDueMs, timezone) : '';

  for (const item of existingFollowUps) {
    if (item.status !== 'pending' || item.leadId !== candidate.leadId) continue;

    if (candidate.dedupeKey && item.dedupeKey && item.dedupeKey === candidate.dedupeKey) {
      return item;
    }

    const itemDueMs = parseFollowUpDueMs(item.dueAt, timezone);
    if (item.type === candidate.type && candDueMs !== null && itemDueMs !== null) {
      const sameZonedDay = toZonedYmd(itemDueMs, timezone) === candYmd;
      const withinTwoHours = Math.abs(itemDueMs - candDueMs) <= 2 * 60 * 60 * 1000;
      if (sameZonedDay || withinTwoHours) {
        return item;
      }
    }
  }

  return null;
}

export interface PlannedAutoFollowUp {
  shouldCreate: boolean;
  skipReason?: string;
  task?: {
    leadId: string;
    leadName: string;
    assignedToUid: string;
    assignedToName: string;
    dueAt: string;
    type: FollowUpType;
    priority: FollowUpPriority;
    note: string;
    dedupeKey: string;
    autoGenerated: boolean;
    isCustomerAgreed: boolean;
    leadTemperature: LeadTemperature;
  };
}

/**
 * Plans an automated follow-up task when a lead is newly assigned or reassigned.
 * - Creates a follow-up task ONLY if an equivalent open task does not already exist.
 * - Respects customer-agreed follow-up dates and communication opt-outs.
 */
export function planAssignmentFollowUp(params: {
  lead: Lead;
  existingFollowUps: FollowUp[];
  company?: Pick<Company, 'timezone' | 'hotFollowUpHours' | 'warmFollowUpDays' | 'coldFollowUpDays'> | null;
  now?: Date;
}): PlannedAutoFollowUp {
  const { lead, existingFollowUps, company, now = new Date() } = params;
  const timezone = company?.timezone || DEFAULT_CRM_TIMEZONE;

  if (lead.isArchived || lead.status !== 'open') {
    return { shouldCreate: false, skipReason: 'Lead is closed or archived.' };
  }

  if (!lead.assignedToUid || lead.assignedToUid === UNASSIGNED_UID) {
    return { shouldCreate: false, skipReason: 'Lead is unassigned.' };
  }

  const openForLead = existingFollowUps.filter(
    (f) => f.leadId === lead.id && f.status === 'pending'
  );
  if (openForLead.length > 0) {
    return {
      shouldCreate: false,
      skipReason: 'An equivalent open follow-up task already exists for this lead.',
    };
  }

  const channelDecision = resolveAllowedFollowUpType(lead);
  if (!channelDecision.allowed) {
    return {
      shouldCreate: false,
      skipReason: channelDecision.reason || 'Customer opted out of automated contact.',
    };
  }

  const temp = getLeadTemperature(lead);
  const suggestion = computeSuggestedFollowUpForTemperature(temp, company, now);

  // Respect existing customer-agreed or explicitly provided follow-up timestamp
  const existingDueMs = parseFollowUpDueMs(lead.nextFollowUpAt, timezone);
  const useExistingDate =
    existingDueMs !== null &&
    (Boolean(lead.followUpDateAgreed) || existingDueMs > now.getTime());

  const dueAt = useExistingDate ? new Date(existingDueMs).toISOString() : suggestion.dueAtIso;
  const note = useExistingDate
    ? PRESERVED_DATE_NOTE
    : `Auto-created on lead assignment — ${suggestion.summary}.`;

  return {
    shouldCreate: true,
    task: {
      leadId: lead.id,
      leadName: lead.fullName,
      assignedToUid: lead.assignedToUid,
      assignedToName: lead.assignedToName,
      dueAt,
      type: channelDecision.type,
      priority: temp === 'hot' ? 'high' : suggestion.priority,
      note,
      dedupeKey: `auto_assign_${lead.id}_${lead.assignedToUid}`,
      autoGenerated: true,
      isCustomerAgreed: Boolean(lead.followUpDateAgreed),
      leadTemperature: temp,
    },
  };
}

export interface TemperatureAutomationPlan {
  suggestion: SuggestedFollowUpSchedule;
  preservedCustomerAgreedDate: boolean;
  shouldCreateTask: boolean;
  taskToCreate?: PlannedAutoFollowUp['task'];
  taskToEscalate?: {
    followUpId: string;
    nextPriority: FollowUpPriority;
    leadTemperature: LeadTemperature;
  };
  skipReason?: string;
  notifyHotLead: boolean;
}

/**
 * Plans follow-up automation when a lead's temperature is changed manually.
 * - Hot: suggest within 24h (or company custom hours), mark high priority.
 * - Warm: suggest within 3 days (or company custom days).
 * - Cold: suggest within 7 days (or company custom days).
 * - NEVER silently overwrites a customer-agreed follow-up date.
 * - Prevents duplicate open tasks.
 */
export function planTemperatureChangeAutomation(params: {
  lead: Lead;
  nextTemperature: LeadTemperature;
  existingFollowUps: FollowUp[];
  company?: Pick<Company, 'timezone' | 'hotFollowUpHours' | 'warmFollowUpDays' | 'coldFollowUpDays'> | null;
  now?: Date;
}): TemperatureAutomationPlan {
  const { lead, nextTemperature, existingFollowUps, company, now = new Date() } = params;
  const timezone = company?.timezone || DEFAULT_CRM_TIMEZONE;
  const suggestion = computeSuggestedFollowUpForTemperature(nextTemperature, company, now);

  const openForLead = existingFollowUps.filter(
    (f) => f.leadId === lead.id && f.status === 'pending'
  );
  const agreedTask = openForLead.find((f) => f.isCustomerAgreed);
  const existingLeadDueMs = parseFollowUpDueMs(lead.nextFollowUpAt, timezone);
  const hasCustomerAgreedDate =
    Boolean(agreedTask) ||
    (Boolean(lead.followUpDateAgreed) && existingLeadDueMs !== null);

  if (lead.isArchived || lead.status !== 'open') {
    return {
      suggestion,
      preservedCustomerAgreedDate: hasCustomerAgreedDate,
      shouldCreateTask: false,
      skipReason: 'Lead is closed or archived.',
      notifyHotLead: false,
    };
  }

  // If an open follow-up task already exists, never create a duplicate;
  // for HOT leads, escalate the earliest pending task to high priority while preserving its date.
  if (openForLead.length > 0) {
    const earliest = [...openForLead].sort((a, b) => {
      const aMs = parseFollowUpDueMs(a.dueAt, timezone) ?? Number.MAX_SAFE_INTEGER;
      const bMs = parseFollowUpDueMs(b.dueAt, timezone) ?? Number.MAX_SAFE_INTEGER;
      return aMs - bMs;
    })[0];

    const needsEscalation =
      (nextTemperature === 'hot' && earliest.priority !== 'high') ||
      earliest.leadTemperature !== nextTemperature;

    return {
      suggestion,
      preservedCustomerAgreedDate: hasCustomerAgreedDate,
      shouldCreateTask: false,
      taskToEscalate: needsEscalation
        ? {
            followUpId: earliest.id,
            nextPriority:
              nextTemperature === 'hot' ? 'high' : earliest.priority || suggestion.priority,
            leadTemperature: nextTemperature,
          }
        : undefined,
      skipReason: hasCustomerAgreedDate
        ? 'Preserved customer-agreed follow-up date.'
        : 'Open follow-up task already exists; avoided creating a duplicate.',
      notifyHotLead: nextTemperature === 'hot',
    };
  }

  if (!lead.assignedToUid || lead.assignedToUid === UNASSIGNED_UID) {
    return {
      suggestion,
      preservedCustomerAgreedDate: hasCustomerAgreedDate,
      shouldCreateTask: false,
      skipReason: 'Lead is unassigned.',
      notifyHotLead: false,
    };
  }

  const channelDecision = resolveAllowedFollowUpType(lead);
  if (!channelDecision.allowed) {
    return {
      suggestion,
      preservedCustomerAgreedDate: hasCustomerAgreedDate,
      shouldCreateTask: false,
      skipReason: channelDecision.reason,
      notifyHotLead: nextTemperature === 'hot',
    };
  }

  const dueAt =
    hasCustomerAgreedDate && existingLeadDueMs !== null
      ? new Date(existingLeadDueMs).toISOString()
      : suggestion.dueAtIso;

  return {
    suggestion,
    preservedCustomerAgreedDate: hasCustomerAgreedDate,
    shouldCreateTask: true,
    taskToCreate: {
      leadId: lead.id,
      leadName: lead.fullName,
      assignedToUid: lead.assignedToUid,
      assignedToName: lead.assignedToName,
      dueAt,
      type: channelDecision.type,
      priority: suggestion.priority,
      note: hasCustomerAgreedDate
        ? `Marked ${LEAD_TEMPERATURE_META[nextTemperature].label} — respecting customer-agreed follow-up date.`
        : `Marked ${LEAD_TEMPERATURE_META[nextTemperature].label} — ${suggestion.summary}.`,
      dedupeKey: `auto_temp_${lead.id}_${nextTemperature}`,
      autoGenerated: true,
      isCustomerAgreed: hasCustomerAgreedDate,
      leadTemperature: nextTemperature,
    },
    notifyHotLead: nextTemperature === 'hot',
  };
}

/**
 * Returns all pending follow-up tasks that should be automatically cancelled
 * when a lead transitions to Converted ('won') or Lost ('lost').
 */
export function getPendingFollowUpsToCloseOnTerminalLead(
  leadId: string,
  existingFollowUps: FollowUp[]
): FollowUp[] {
  return existingFollowUps.filter((f) => f.leadId === leadId && f.status === 'pending');
}

/**
 * Computes the earliest remaining pending follow-up ISO timestamp for a lead
 * so lead.nextFollowUpAt stays synchronized after task creation, completion, or cancellation.
 */
export function getEarliestPendingFollowUpDueAt(
  leadId: string,
  followUps: FollowUp[],
  timezone = DEFAULT_CRM_TIMEZONE
): string {
  const pending = followUps
    .filter((f) => f.leadId === leadId && f.status === 'pending')
    .map((f) => ({ dueAt: f.dueAt, ms: parseFollowUpDueMs(f.dueAt, timezone) }))
    .filter((item): item is { dueAt: string; ms: number } => item.ms !== null)
    .sort((a, b) => a.ms - b.ms);

  return pending.length > 0 ? new Date(pending[0].ms).toISOString() : '';
}

// ============================================================================
// On-Open / On-Refresh In-App Notifications Engine (Zero Browser Timers)
// ============================================================================

export interface WorkspaceAlertItem {
  id: string;
  source: 'persisted' | 'computed';
  persistedId?: string;
  type: NotificationType;
  priority: FollowUpPriority;
  title: string;
  message: string;
  leadId: string;
  leadName: string;
  followUpId?: string;
  assignedToName?: string;
  dueAt?: string;
  isRead: boolean;
  isUrgentHotOverdue: boolean;
  sortRank: number;
  timestampMs: number;
}

/**
 * Builds the unified in-app notification list on workspace open/refresh by merging:
 * 1. Persisted Firestore notifications (new lead assignment, high-priority hot lead alerts)
 * 2. Deterministic timestamp-based alerts (overdue hot leads, overdue follow-ups, follow-ups due today)
 * Strictly scoped by tenant role and user UID, with zero timers or paid automation.
 */
export function buildWorkspaceNotifications(params: {
  persisted: InAppNotification[];
  leads: Lead[];
  followUps: FollowUp[];
  role: TenantRole;
  currentUid: string;
  timezone?: string;
  now?: Date;
}): WorkspaceAlertItem[] {
  const {
    persisted,
    leads,
    followUps,
    role,
    currentUid,
    timezone = DEFAULT_CRM_TIMEZONE,
    now = new Date(),
  } = params;

  const isManagerOrAdmin = role === 'client_admin' || role === 'sales_manager';
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const items: WorkspaceAlertItem[] = [];
  const seenComputedKeys = new Set<string>();

  // 1. Live timestamp-based follow-up & overdue hot lead alerts
  for (const fu of followUps) {
    if (fu.status !== 'pending') continue;
    if (!isManagerOrAdmin && fu.assignedToUid !== currentUid) continue;

    const lead = leadById.get(fu.leadId);
    if (lead && (lead.isArchived || lead.status !== 'open')) continue;

    const tab = classifyFollowUpTab(fu, now, timezone);
    const dueMs = parseFollowUpDueMs(fu.dueAt, timezone) ?? now.getTime();
    const hotOverdue = isOverdueHotFollowUp(fu, lead, now, timezone);

    if (hotOverdue) {
      const key = `hot_overdue_${fu.leadId}`;
      if (!seenComputedKeys.has(key)) {
        seenComputedKeys.add(key);
        items.push({
          id: `computed_${key}`,
          source: 'computed',
          type: 'hot_lead_overdue',
          priority: 'high',
          title: `Overdue Hot Lead: ${fu.leadName}`,
          message: `${getFollowUpTypeLabel(fu.type)} with ${fu.assignedToName} is overdue.`,
          leadId: fu.leadId,
          leadName: fu.leadName,
          followUpId: fu.id,
          assignedToName: fu.assignedToName,
          dueAt: fu.dueAt,
          isRead: false,
          isUrgentHotOverdue: true,
          sortRank: 0,
          timestampMs: dueMs,
        });
      }
      continue;
    }

    if (tab === 'overdue') {
      const key = `fu_overdue_${fu.id}`;
      if (!seenComputedKeys.has(key)) {
        seenComputedKeys.add(key);
        items.push({
          id: `computed_${key}`,
          source: 'computed',
          type: 'followup_overdue',
          priority: fu.priority || 'medium',
          title: `Overdue Follow-up: ${fu.leadName}`,
          message: `${getFollowUpTypeLabel(fu.type)} (${fu.assignedToName}) needs attention.`,
          leadId: fu.leadId,
          leadName: fu.leadName,
          followUpId: fu.id,
          assignedToName: fu.assignedToName,
          dueAt: fu.dueAt,
          isRead: false,
          isUrgentHotOverdue: false,
          sortRank: 2,
          timestampMs: dueMs,
        });
      }
      continue;
    }

    if (tab === 'today') {
      const key = `fu_today_${fu.id}`;
      if (!seenComputedKeys.has(key)) {
        seenComputedKeys.add(key);
        items.push({
          id: `computed_${key}`,
          source: 'computed',
          type: 'followup_due_today',
          priority: fu.priority || 'medium',
          title: `Follow-up Due Today: ${fu.leadName}`,
          message: `${getFollowUpTypeLabel(fu.type)} scheduled for today (${fu.assignedToName}).`,
          leadId: fu.leadId,
          leadName: fu.leadName,
          followUpId: fu.id,
          assignedToName: fu.assignedToName,
          dueAt: fu.dueAt,
          isRead: false,
          isUrgentHotOverdue: false,
          sortRank: 3,
          timestampMs: dueMs,
        });
      }
    }
  }

  // Also flag Hot Leads whose lead.nextFollowUpAt is overdue even if no separate FollowUp doc exists
  for (const lead of leads) {
    if (!isManagerOrAdmin && lead.assignedToUid !== currentUid) continue;
    if (!isOverdueHotLead(lead, now, timezone)) continue;
    const key = `hot_overdue_${lead.id}`;
    if (seenComputedKeys.has(key)) continue;
    seenComputedKeys.add(key);
    const dueMs = parseFollowUpDueMs(lead.nextFollowUpAt, timezone) ?? now.getTime();
    items.push({
      id: `computed_${key}`,
      source: 'computed',
      type: 'hot_lead_overdue',
      priority: 'high',
      title: `Overdue Hot Lead: ${lead.fullName}`,
      message: `Next follow-up date for ${lead.assignedToName} has passed.`,
      leadId: lead.id,
      leadName: lead.fullName,
      assignedToName: lead.assignedToName,
      dueAt: lead.nextFollowUpAt,
      isRead: false,
      isUrgentHotOverdue: true,
      sortRank: 0,
      timestampMs: dueMs,
    });
  }

  // 2. Persisted Firestore event alerts (lead_assigned, hot_lead_priority)
  for (const n of persisted) {
    if (n.recipientUid !== currentUid) continue;
    const createdMs =
      n.createdAt && typeof n.createdAt === 'object' && 'toMillis' in n.createdAt
        ? n.createdAt.toMillis()
        : typeof n.createdAt === 'string'
          ? Date.parse(n.createdAt) || 0
          : 0;

    items.push({
      id: n.id,
      source: 'persisted',
      persistedId: n.id,
      type: n.type,
      priority: n.priority,
      title: n.title,
      message: n.message,
      leadId: n.leadId,
      leadName: n.leadName,
      followUpId: n.followUpId,
      isRead: Boolean(n.isRead),
      isUrgentHotOverdue: n.type === 'hot_lead_overdue',
      sortRank: n.isRead ? 5 : n.priority === 'high' ? 1 : 2,
      timestampMs: createdMs,
    });
  }

  return items.sort((a, b) => {
    if (a.sortRank !== b.sortRank) return a.sortRank - b.sortRank;
    if (a.source === 'computed' && b.source === 'computed') {
      return a.timestampMs - b.timestampMs; // Most overdue first
    }
    return b.timestampMs - a.timestampMs; // Newest persisted first
  });
}
