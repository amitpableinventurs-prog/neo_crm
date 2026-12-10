import type {
  Company,
  CompanyMember,
  FollowUp,
  FollowUpPriority,
  FollowUpStatus,
  FollowUpType,
  Lead,
  LeadSource,
  LeadStatus,
  LeadTemperature,
} from '../types/crm';
import {
  clampString,
  DEFAULT_PIPELINE_STAGES,
  isValidEmail,
  LEAD_SOURCES,
  LEAD_TEMPERATURES,
} from './validation';

export const BACKUP_FORMAT_VERSION = 'neonage_crm_backup_v1' as const;
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024; // 10 MB safety ceiling

export interface BackupCompanyProfile {
  id: string;
  name: string;
  industry: string;
  city: string;
  companyEmail: string;
  companyPhone: string;
  timezone: string;
  currency: string;
  pipelineStages: string[];
  dataRetentionDays: number;
  archivedLeadRetentionDays: number;
}

export interface BackupMemberRecord {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  designation: string;
  role: string;
  status: string;
}

export interface BackupLeadRecord {
  id: string;
  companyId: string;
  fullName: string;
  companyOrOrg: string;
  email: string;
  phone: string;
  alternatePhone: string;
  city: string;
  productInterest: string;
  source: LeadSource;
  campaignName: string;
  stage: string;
  temperature: LeadTemperature;
  expectedDealValue: number;
  convertedDealValue: number;
  assignedToUid: string;
  assignedToName: string;
  nextFollowUpAt: string;
  lastContactedAt: string;
  notesSummary: string;
  lostReason: string;
  status: LeadStatus;
  isArchived: boolean;
  archivedAt: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface BackupFollowUpRecord {
  id: string;
  companyId: string;
  leadId: string;
  leadName: string;
  assignedToUid: string;
  assignedToName: string;
  dueAt: string;
  type: FollowUpType;
  priority: FollowUpPriority;
  note: string;
  status: FollowUpStatus;
  completedAt: string;
  createdAtIso: string;
}

export interface CompanyBackupPayload {
  formatVersion: typeof BACKUP_FORMAT_VERSION;
  exportedAt: string;
  exportedByEmail: string;
  companyId: string;
  company: BackupCompanyProfile;
  counts: {
    members: number;
    leads: number;
    followUps: number;
  };
  members: BackupMemberRecord[];
  leads: BackupLeadRecord[];
  followUps: BackupFollowUpRecord[];
}

export interface CompanyBackupSnapshot extends CompanyBackupPayload {
  checksum: string;
}

export interface BackupRestorePlan {
  valid: boolean;
  errors: string[];
  warnings: string[];
  sourceCompanyId: string;
  exportedAt: string;
  checksumVerified: boolean;
  leadsToRestore: BackupLeadRecord[];
  skippedDuplicateLeadIds: string[];
  followUpsToRestore: BackupFollowUpRecord[];
  skippedFollowUpIds: string[];
}

export interface DataRetentionPolicy {
  dataRetentionDays: number;
  archivedLeadRetentionDays: number;
}

export const DEFAULT_DATA_RETENTION_POLICY: DataRetentionPolicy = {
  dataRetentionDays: 0, // 0 = retain indefinitely until admin configures a window
  archivedLeadRetentionDays: 365,
};

const VALID_LEAD_SOURCES = new Set<string>(LEAD_SOURCES);
const VALID_TEMPS = new Set<string>(LEAD_TEMPERATURES);
const VALID_LEAD_STATUSES = new Set<string>(['open', 'won', 'lost']);
const VALID_FOLLOWUP_TYPES = new Set<string>([
  'call',
  'whatsapp',
  'email',
  'meeting',
  'demo',
  'test_drive',
  'general_followup',
  'proposal',
  'check_in',
]);
const VALID_FOLLOWUP_STATUSES = new Set<string>(['pending', 'completed', 'cancelled']);
const VALID_PRIORITIES = new Set<string>(['low', 'medium', 'high']);

/**
 * Deterministic 64-bit integrity checksum (dual FNV-1a) for browser & Node backup verification.
 * Detects accidental truncation or file corruption before any restore runs.
 */
export function computeDeterministicChecksum(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i & 0xff) + 1);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `fnv64_${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function toDateSafe(val: unknown): Date | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val;
  if (typeof val === 'string' || typeof val === 'number') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === 'object' && val !== null) {
    if ('toDate' in val && typeof (val as { toDate: unknown }).toDate === 'function') {
      const d = (val as { toDate: () => Date }).toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
    }
    if ('seconds' in val && typeof (val as { seconds: unknown }).seconds === 'number') {
      return new Date((val as { seconds: number }).seconds * 1000);
    }
  }
  return null;
}

function toIsoSafe(val: unknown): string {
  const dt = toDateSafe(val);
  return dt ? dt.toISOString() : '';
}

function normalizePhoneForMatch(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function normalizeEmailForMatch(raw: string): string {
  return String(raw || '').trim().toLowerCase().slice(0, 160);
}

export function normalizeRetentionPolicy(company: {
  dataRetentionDays?: number;
  archivedLeadRetentionDays?: number;
}): DataRetentionPolicy {
  const rawActive = Number(company.dataRetentionDays ?? DEFAULT_DATA_RETENTION_POLICY.dataRetentionDays);
  const rawArchived = Number(
    company.archivedLeadRetentionDays ?? DEFAULT_DATA_RETENTION_POLICY.archivedLeadRetentionDays
  );

  const dataRetentionDays =
    Number.isFinite(rawActive) && rawActive > 0
      ? Math.min(3650, Math.max(30, Math.round(rawActive)))
      : 0;
  const archivedLeadRetentionDays =
    Number.isFinite(rawArchived) && rawArchived > 0
      ? Math.min(3650, Math.max(30, Math.round(rawArchived)))
      : 0;

  return { dataRetentionDays, archivedLeadRetentionDays };
}

/**
 * Builds a tenant-scoped JSON backup snapshot containing ONLY authorized CRM business data.
 * Strictly excludes OAuth tokens, webhook secrets, integration keys, and platform admin metadata.
 */
export function buildCompanyBackupSnapshot(params: {
  company: Company;
  members: CompanyMember[];
  leads: Lead[];
  followUps: FollowUp[];
  exportedByEmail: string;
  exportedAt?: Date;
}): CompanyBackupSnapshot {
  const { company, members, leads, followUps } = params;
  const exportedAt = (params.exportedAt || new Date()).toISOString();
  const retention = normalizeRetentionPolicy(company);

  // Enforce strict tenant scope — drop any record whose companyId doesn't match
  const scopedMembers: BackupMemberRecord[] = members
    .filter((m) => m.companyId === company.id)
    .map((m) => ({
      id: clampString(m.id, 128),
      uid: clampString(m.uid, 128),
      email: clampString(m.email, 160),
      displayName: clampString(m.displayName, 100),
      designation: clampString(m.designation, 80),
      role: clampString(m.role, 32),
      status: clampString(m.status, 24),
    }));

  const scopedLeads: BackupLeadRecord[] = leads
    .filter((l) => l.companyId === company.id)
    .map((l) => ({
      id: clampString(l.id, 128),
      companyId: company.id,
      fullName: clampString(l.fullName, 120),
      companyOrOrg: clampString(l.companyOrOrg || '', 120),
      email: clampString(l.email || '', 160),
      phone: clampString(l.phone || '', 32),
      alternatePhone: clampString(l.alternatePhone || '', 32),
      city: clampString(l.city || '', 80),
      productInterest: clampString(l.productInterest || '', 160),
      source: VALID_LEAD_SOURCES.has(l.source) ? l.source : 'Other',
      campaignName: clampString(l.campaignName || '', 120),
      stage: clampString(l.stage || DEFAULT_PIPELINE_STAGES[0], 60),
      temperature: VALID_TEMPS.has(l.lead_temperature || l.temperature)
        ? ((l.lead_temperature || l.temperature) as LeadTemperature)
        : 'unclassified',
      expectedDealValue: Math.max(0, Number(l.expectedDealValue ?? l.dealValueInr ?? 0) || 0),
      convertedDealValue: Math.max(0, Number(l.convertedDealValue ?? 0) || 0),
      assignedToUid: clampString(l.assignedToUid || 'unassigned', 128),
      assignedToName: clampString(l.assignedToName || 'Unassigned', 100),
      nextFollowUpAt: clampString(l.nextFollowUpAt || '', 40),
      lastContactedAt: clampString(l.lastContactedAt || '', 40),
      notesSummary: clampString(l.notesSummary || '', 1000),
      lostReason: clampString(l.lostReason || '', 300),
      status: VALID_LEAD_STATUSES.has(l.status) ? l.status : 'open',
      isArchived: Boolean(l.isArchived),
      archivedAt: clampString(l.archivedAt || '', 40),
      createdAtIso: toIsoSafe(l.createdAt),
      updatedAtIso: toIsoSafe(l.updatedAt),
    }));

  const scopedFollowUps: BackupFollowUpRecord[] = followUps
    .filter((f) => f.companyId === company.id)
    .map((f) => ({
      id: clampString(f.id, 128),
      companyId: company.id,
      leadId: clampString(f.leadId, 128),
      leadName: clampString(f.leadName, 120),
      assignedToUid: clampString(f.assignedToUid || 'unassigned', 128),
      assignedToName: clampString(f.assignedToName || 'Unassigned', 100),
      dueAt: clampString(f.dueAt || '', 40),
      type: VALID_FOLLOWUP_TYPES.has(f.type) ? f.type : 'general_followup',
      priority: VALID_PRIORITIES.has(f.priority || '') ? (f.priority as FollowUpPriority) : 'medium',
      note: clampString(f.note || '', 500),
      status: VALID_FOLLOWUP_STATUSES.has(f.status) ? f.status : 'pending',
      completedAt: clampString(f.completedAt || '', 40),
      createdAtIso: toIsoSafe(f.createdAt),
    }));

  const payload: CompanyBackupPayload = {
    formatVersion: BACKUP_FORMAT_VERSION,
    exportedAt,
    exportedByEmail: clampString(params.exportedByEmail, 160),
    companyId: company.id,
    company: {
      id: company.id,
      name: clampString(company.name, 120),
      industry: clampString(company.industry, 80),
      city: clampString(company.city, 80),
      companyEmail: clampString(company.companyEmail || '', 160),
      companyPhone: clampString(company.companyPhone || '', 32),
      timezone: clampString(company.timezone || 'Asia/Kolkata', 64),
      currency: clampString(company.currency || 'INR', 8),
      pipelineStages: (company.pipelineStages || DEFAULT_PIPELINE_STAGES).slice(0, 12),
      dataRetentionDays: retention.dataRetentionDays,
      archivedLeadRetentionDays: retention.archivedLeadRetentionDays,
    },
    counts: {
      members: scopedMembers.length,
      leads: scopedLeads.length,
      followUps: scopedFollowUps.length,
    },
    members: scopedMembers,
    leads: scopedLeads,
    followUps: scopedFollowUps,
  };

  const checksum = computeDeterministicChecksum(JSON.stringify(payload));
  return {
    ...payload,
    checksum,
  };
}

/**
 * Validates a backup JSON string against the strict tenant schema and integrity checksum,
 * blocks cross-tenant restoration, and builds a non-destructive restoration plan.
 */
export function validateAndPlanBackupRestore(params: {
  rawJson: string;
  targetCompanyId: string;
  existingLeads: Lead[];
  existingFollowUps: FollowUp[];
}): BackupRestorePlan {
  const { rawJson, targetCompanyId, existingLeads, existingFollowUps } = params;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!rawJson || typeof rawJson !== 'string') {
    return {
      valid: false,
      errors: ['Backup file is empty or unreadable.'],
      warnings,
      sourceCompanyId: '',
      exportedAt: '',
      checksumVerified: false,
      leadsToRestore: [],
      skippedDuplicateLeadIds: [],
      followUpsToRestore: [],
      skippedFollowUpIds: [],
    };
  }

  if (rawJson.length > MAX_BACKUP_BYTES) {
    return {
      valid: false,
      errors: ['Backup file exceeds the 10 MB safety limit.'],
      warnings,
      sourceCompanyId: '',
      exportedAt: '',
      checksumVerified: false,
      leadsToRestore: [],
      skippedDuplicateLeadIds: [],
      followUpsToRestore: [],
      skippedFollowUpIds: [],
    };
  }

  let parsed: Record<string, unknown>;
  try {
    const obj = JSON.parse(rawJson);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error('Root must be a JSON object.');
    }
    parsed = obj as Record<string, unknown>;
  } catch {
    return {
      valid: false,
      errors: ['Backup file is not valid JSON.'],
      warnings,
      sourceCompanyId: '',
      exportedAt: '',
      checksumVerified: false,
      leadsToRestore: [],
      skippedDuplicateLeadIds: [],
      followUpsToRestore: [],
      skippedFollowUpIds: [],
    };
  }

  if (parsed.formatVersion !== BACKUP_FORMAT_VERSION) {
    errors.push(
      `Unsupported backup formatVersion "${String(parsed.formatVersion || '')}". Expected "${BACKUP_FORMAT_VERSION}".`
    );
  }

  const sourceCompanyId = typeof parsed.companyId === 'string' ? parsed.companyId.trim() : '';
  const exportedAt = typeof parsed.exportedAt === 'string' ? parsed.exportedAt.trim() : '';

  if (!sourceCompanyId || sourceCompanyId !== targetCompanyId) {
    errors.push(
      `Cross-tenant restore blocked: backup belongs to "${sourceCompanyId || 'unknown'}", not "${targetCompanyId}".`
    );
  }

  // Verify integrity checksum
  const providedChecksum = typeof parsed.checksum === 'string' ? parsed.checksum.trim() : '';
  const payloadWithoutChecksum: Record<string, unknown> = { ...parsed };
  delete payloadWithoutChecksum.checksum;
  const expectedChecksum = computeDeterministicChecksum(JSON.stringify(payloadWithoutChecksum));
  const checksumVerified = Boolean(providedChecksum) && providedChecksum === expectedChecksum;
  if (!checksumVerified) {
    errors.push('Backup integrity checksum mismatch: file may be corrupted or tampered with.');
  }

  if (!Array.isArray(parsed.leads) || !Array.isArray(parsed.followUps)) {
    errors.push('Backup payload is missing required leads or followUps arrays.');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
      warnings,
      sourceCompanyId,
      exportedAt,
      checksumVerified,
      leadsToRestore: [],
      skippedDuplicateLeadIds: [],
      followUpsToRestore: [],
      skippedFollowUpIds: [],
    };
  }

  const existingLeadIds = new Set(existingLeads.map((l) => l.id));
  const existingPhones = new Set(
    existingLeads.map((l) => normalizePhoneForMatch(l.phone)).filter(Boolean)
  );
  const existingEmails = new Set(
    existingLeads.map((l) => normalizeEmailForMatch(l.email)).filter(Boolean)
  );
  const existingFollowUpIds = new Set(existingFollowUps.map((f) => f.id));

  const leadsToRestore: BackupLeadRecord[] = [];
  const skippedDuplicateLeadIds: string[] = [];
  const validLeadIdSet = new Set<string>(existingLeadIds);

  for (const rawLead of parsed.leads as unknown[]) {
    if (!rawLead || typeof rawLead !== 'object' || Array.isArray(rawLead)) {
      warnings.push('Skipped malformed lead entry in backup.');
      continue;
    }
    const item = rawLead as Record<string, unknown>;
    const id = clampString(String(item.id || ''), 128);
    const leadCompanyId = clampString(String(item.companyId || ''), 64);
    const fullName = clampString(String(item.fullName || ''), 120);

    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id) || fullName.length < 2) {
      warnings.push(`Skipped invalid lead record (${id || 'missing-id'}).`);
      continue;
    }
    if (leadCompanyId !== targetCompanyId) {
      errors.push(`Cross-tenant lead "${id}" (${leadCompanyId}) rejected inside backup.`);
      continue;
    }

    const email = clampString(String(item.email || ''), 160);
    if (email && !isValidEmail(email)) {
      warnings.push(`Cleared invalid email on backup lead "${id}".`);
    }
    const safeEmail = email && isValidEmail(email) ? email : '';
    const phone = clampString(String(item.phone || ''), 32);
    const phoneNorm = normalizePhoneForMatch(phone);
    const emailNorm = normalizeEmailForMatch(safeEmail);

    if (
      existingLeadIds.has(id) ||
      (phoneNorm && existingPhones.has(phoneNorm)) ||
      (emailNorm && existingEmails.has(emailNorm))
    ) {
      skippedDuplicateLeadIds.push(id);
      continue;
    }

    const rawSource = String(item.source || 'Other');
    const rawTemp = String(item.temperature || 'unclassified');
    const rawStatus = String(item.status || 'open');

    const sanitized: BackupLeadRecord = {
      id,
      companyId: targetCompanyId,
      fullName,
      companyOrOrg: clampString(String(item.companyOrOrg || ''), 120),
      email: safeEmail,
      phone,
      alternatePhone: clampString(String(item.alternatePhone || ''), 32),
      city: clampString(String(item.city || ''), 80),
      productInterest: clampString(String(item.productInterest || ''), 160),
      source: VALID_LEAD_SOURCES.has(rawSource) ? (rawSource as LeadSource) : 'Other',
      campaignName: clampString(String(item.campaignName || ''), 120),
      stage: clampString(String(item.stage || DEFAULT_PIPELINE_STAGES[0]), 60),
      temperature: VALID_TEMPS.has(rawTemp) ? (rawTemp as LeadTemperature) : 'unclassified',
      expectedDealValue: Math.min(1000000000, Math.max(0, Number(item.expectedDealValue || 0) || 0)),
      convertedDealValue: Math.min(1000000000, Math.max(0, Number(item.convertedDealValue || 0) || 0)),
      assignedToUid: clampString(String(item.assignedToUid || 'unassigned'), 128),
      assignedToName: clampString(String(item.assignedToName || 'Unassigned'), 100),
      nextFollowUpAt: clampString(String(item.nextFollowUpAt || ''), 40),
      lastContactedAt: clampString(String(item.lastContactedAt || ''), 40),
      notesSummary: clampString(String(item.notesSummary || ''), 1000),
      lostReason: clampString(String(item.lostReason || ''), 300),
      status: VALID_LEAD_STATUSES.has(rawStatus) ? (rawStatus as LeadStatus) : 'open',
      isArchived: Boolean(item.isArchived),
      archivedAt: clampString(String(item.archivedAt || ''), 40),
      createdAtIso: clampString(String(item.createdAtIso || ''), 40),
      updatedAtIso: clampString(String(item.updatedAtIso || ''), 40),
    };

    leadsToRestore.push(sanitized);
    validLeadIdSet.add(id);
    if (phoneNorm) existingPhones.add(phoneNorm);
    if (emailNorm) existingEmails.add(emailNorm);
  }

  const followUpsToRestore: BackupFollowUpRecord[] = [];
  const skippedFollowUpIds: string[] = [];

  for (const rawFu of parsed.followUps as unknown[]) {
    if (!rawFu || typeof rawFu !== 'object' || Array.isArray(rawFu)) continue;
    const item = rawFu as Record<string, unknown>;
    const id = clampString(String(item.id || ''), 128);
    const leadId = clampString(String(item.leadId || ''), 128);
    const fuCompanyId = clampString(String(item.companyId || ''), 64);

    if (!id || !/^[a-zA-Z0-9_-]+$/.test(id) || !leadId) continue;
    if (fuCompanyId !== targetCompanyId) {
      errors.push(`Cross-tenant follow-up "${id}" (${fuCompanyId}) rejected inside backup.`);
      continue;
    }
    if (existingFollowUpIds.has(id) || !validLeadIdSet.has(leadId)) {
      skippedFollowUpIds.push(id);
      continue;
    }

    const rawType = String(item.type || 'general_followup');
    const rawPriority = String(item.priority || 'medium');
    const rawStatus = String(item.status || 'pending');
    const dueAt = clampString(String(item.dueAt || ''), 40);
    if (dueAt.length < 4) {
      skippedFollowUpIds.push(id);
      continue;
    }

    followUpsToRestore.push({
      id,
      companyId: targetCompanyId,
      leadId,
      leadName: clampString(String(item.leadName || 'Lead'), 120),
      assignedToUid: clampString(String(item.assignedToUid || 'unassigned'), 128),
      assignedToName: clampString(String(item.assignedToName || 'Unassigned'), 100),
      dueAt,
      type: VALID_FOLLOWUP_TYPES.has(rawType) ? (rawType as FollowUpType) : 'general_followup',
      priority: VALID_PRIORITIES.has(rawPriority) ? (rawPriority as FollowUpPriority) : 'medium',
      note: clampString(String(item.note || ''), 500),
      status: VALID_FOLLOWUP_STATUSES.has(rawStatus) ? (rawStatus as FollowUpStatus) : 'pending',
      completedAt: clampString(String(item.completedAt || ''), 40),
      createdAtIso: clampString(String(item.createdAtIso || ''), 40),
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    sourceCompanyId,
    exportedAt,
    checksumVerified,
    leadsToRestore,
    skippedDuplicateLeadIds,
    followUpsToRestore,
    skippedFollowUpIds,
  };
}

/**
 * Identifies leads eligible for scheduled/manual privacy retention review based on company policy.
 * Retention window of 0 means "retain indefinitely".
 */
export function findRetentionExpiredLeads(
  leads: Lead[],
  policy: DataRetentionPolicy,
  now = new Date()
): {
  expiredActiveLeads: Lead[];
  expiredArchivedLeads: Lead[];
} {
  const nowMs = now.getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const expiredActiveLeads: Lead[] = [];
  const expiredArchivedLeads: Lead[] = [];

  for (const lead of leads) {
    const refDate = toDateSafe(lead.updatedAt) || toDateSafe(lead.createdAt);
    if (!refDate) continue;
    const ageDays = (nowMs - refDate.getTime()) / dayMs;

    if (lead.isArchived) {
      const archivedRef = toDateSafe(lead.archivedAt) || refDate;
      const archivedAgeDays = (nowMs - archivedRef.getTime()) / dayMs;
      if (
        policy.archivedLeadRetentionDays > 0 &&
        archivedAgeDays >= policy.archivedLeadRetentionDays
      ) {
        expiredArchivedLeads.push(lead);
      }
    } else if (policy.dataRetentionDays > 0 && ageDays >= policy.dataRetentionDays) {
      expiredActiveLeads.push(lead);
    }
  }

  return { expiredActiveLeads, expiredArchivedLeads };
}
