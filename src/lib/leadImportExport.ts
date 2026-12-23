import type {
  Company,
  CompanyMember,
  ExportPreset,
  ImportAssignmentMode,
  Lead,
  LeadImportField,
  LeadSource,
  LeadTemperature,
  TenantRole,
} from '../types/crm';
import {
  clampString,
  DEFAULT_PIPELINE_STAGES,
  deriveLeadStatusFromStage,
  getConvertedDealValue,
  getExpectedDealValue,
  getLeadTemperature,
  isValidEmail,
  LEAD_SOURCES,
  normalizeLeadTemperature,
  normalizePhoneForDuplicate,
  UNASSIGNED_UID,
} from './validation';
import { buildSafeCsv, buildXlsxBytes, excelSerialToIsoDate } from './spreadsheet';

export { UNASSIGNED_UID };
export const UNASSIGNED_NAME = 'Unassigned';

export interface LeadImportFieldSpec {
  key: LeadImportField;
  label: string;
  required: boolean;
  updateable: boolean;
  templateHeader: string;
  aliases: string[];
}

export const LEAD_IMPORT_FIELDS: ReadonlyArray<LeadImportFieldSpec> = [
  {
    key: 'fullName',
    label: 'Customer Name',
    required: true,
    updateable: true,
    templateHeader: 'Customer Name',
    aliases: [
      'customer name',
      'full name',
      'fullname',
      'name',
      'client name',
      'lead name',
      'contact name',
      'prospect name',
      'patient name',
    ],
  },
  {
    key: 'phone',
    label: 'Phone Number',
    required: true,
    updateable: false,
    templateHeader: 'Phone Number',
    aliases: [
      'phone number',
      'phone',
      'phone no',
      'phone no.',
      'mobile',
      'mobile number',
      'mobile no',
      'mobile no.',
      'mob',
      'mob no',
      'contact',
      'contact number',
      'contact no',
      'contact no.',
      'whatsapp',
      'whatsapp number',
      'primary phone',
      'tel',
    ],
  },
  {
    key: 'alternatePhone',
    label: 'Alternative Number',
    required: false,
    updateable: true,
    templateHeader: 'Alternative Number',
    aliases: [
      'alternative number',
      'alternate number',
      'alternate mobile',
      'alt phone',
      'alt mobile',
      'alt no',
      'secondary phone',
      'secondary mobile',
      'other phone',
      'alternate phone',
    ],
  },
  {
    key: 'email',
    label: 'Email',
    required: false,
    updateable: true,
    templateHeader: 'Email',
    aliases: [
      'email',
      'email id',
      'email address',
      'e-mail',
      'e-mail id',
      'mail',
      'mail id',
      'customer email',
      'contact email',
    ],
  },
  {
    key: 'city',
    label: 'City',
    required: false,
    updateable: true,
    templateHeader: 'City',
    aliases: ['city', 'location', 'town', 'branch city', 'area'],
  },
  {
    key: 'productInterest',
    label: 'Product or Service',
    required: false,
    updateable: true,
    templateHeader: 'Product or Service',
    aliases: [
      'product or service',
      'product',
      'service',
      'product interest',
      'service interest',
      'product/service',
      'product/service interest',
      'requirement',
      'interest',
      'model',
      'vehicle model',
      'treatment',
      'course',
    ],
  },
  {
    key: 'source',
    label: 'Lead Source',
    required: false,
    updateable: true,
    templateHeader: 'Lead Source',
    aliases: ['lead source', 'source', 'channel', 'enquiry source', 'inquiry source', 'origin'],
  },
  {
    key: 'campaignName',
    label: 'Campaign',
    required: false,
    updateable: true,
    templateHeader: 'Campaign',
    aliases: ['campaign', 'campaign name', 'ad campaign', 'utm campaign', 'promo', 'offer'],
  },
  {
    key: 'assignedExecutive',
    label: 'Assigned Executive',
    required: false,
    updateable: true,
    templateHeader: 'Assigned Executive',
    aliases: [
      'assigned executive',
      'assigned to',
      'sales executive',
      'executive',
      'owner',
      'lead owner',
      'rep',
      'assignee',
      'sales rep',
    ],
  },
  {
    key: 'lead_temperature',
    label: 'Lead Temperature',
    required: false,
    updateable: true,
    templateHeader: 'Lead Temperature',
    aliases: ['lead temperature', 'temperature', 'lead_temperature', 'temp', 'lead heat', 'intent'],
  },
  {
    key: 'stage',
    label: 'Sales Stage',
    required: false,
    updateable: true,
    templateHeader: 'Sales Stage',
    aliases: ['sales stage', 'stage', 'pipeline stage', 'status', 'funnel stage', 'lead stage'],
  },
  {
    key: 'nextFollowUpAt',
    label: 'Follow-up Date',
    required: false,
    updateable: true,
    templateHeader: 'Follow-up Date',
    aliases: [
      'follow-up date',
      'followup date',
      'follow up date',
      'follow up',
      'followup',
      'next follow-up',
      'next followup',
      'next follow up',
      'next follow-up date',
      'next follow up date',
      'callback date',
    ],
  },
  {
    key: 'notesSummary',
    label: 'Notes',
    required: false,
    updateable: true,
    templateHeader: 'Notes',
    aliases: [
      'notes',
      'note',
      'remarks',
      'remark',
      'comments',
      'comment',
      'summary',
      'description',
      'requirement notes',
    ],
  },
  {
    key: 'expectedDealValue',
    label: 'Expected Deal Value',
    required: false,
    updateable: true,
    templateHeader: 'Expected Deal Value',
    aliases: [
      'expected deal value',
      'deal value',
      'deal amount',
      'expected value',
      'budget',
      'amount',
      'price',
      'estimated value',
      'deal size',
      'value',
      'value inr',
    ],
  },
];

export type ColumnMapping = Record<number, LeadImportField | ''>;

function normalizeHeaderKey(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ');
}

/**
 * Step 3: Automatically suggests unique column mappings from spreadsheet headers.
 */
export function suggestColumnMappings(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const usedTargets = new Set<LeadImportField>();

  headers.forEach((rawHeader, colIndex) => {
    const norm = normalizeHeaderKey(rawHeader);
    if (!norm) {
      mapping[colIndex] = '';
      return;
    }

    // Pass 1: exact alias match
    for (const spec of LEAD_IMPORT_FIELDS) {
      if (usedTargets.has(spec.key)) continue;
      if (spec.aliases.some((alias) => normalizeHeaderKey(alias) === norm)) {
        mapping[colIndex] = spec.key;
        usedTargets.add(spec.key);
        return;
      }
    }

    // Pass 2: partial contains match for common variations (e.g. "Customer Mobile (Primary)")
    for (const spec of LEAD_IMPORT_FIELDS) {
      if (usedTargets.has(spec.key)) continue;
      if (
        spec.aliases.some((alias) => {
          const a = normalizeHeaderKey(alias);
          return a.length >= 4 && norm.includes(a);
        })
      ) {
        mapping[colIndex] = spec.key;
        usedTargets.add(spec.key);
        return;
      }
    }

    mapping[colIndex] = '';
  });

  return mapping;
}

export function normalizeImportedSource(raw: string): LeadSource {
  const clean = raw.trim().toLowerCase();
  if (!clean) return 'Other';
  const exact = LEAD_SOURCES.find((s) => s.toLowerCase() === clean);
  if (exact) return exact;
  if (clean.includes('web') || clean.includes('site') || clean.includes('online')) return 'Website';
  if (clean.includes('walk')) return 'Walk-in';
  if (clean.includes('refer')) return 'Referral';
  if (clean.includes('phone') || clean.includes('call') || clean.includes('inbound'))
    return 'Phone Inquiry';
  if (clean.includes('partner') || clean.includes('dealer') || clean.includes('channel'))
    return 'Partner';
  if (
    clean.includes('camp') ||
    clean.includes('meta') ||
    clean.includes('facebook') ||
    clean.includes('google') ||
    clean.includes('ads') ||
    clean.includes('insta')
  ) {
    return 'Campaign';
  }
  return 'Other';
}

export function normalizeImportedTemperature(raw: string): LeadTemperature {
  const clean = raw.trim().toLowerCase();
  if (clean === 'cold' || clean === 'warm' || clean === 'hot' || clean === 'unclassified') {
    return clean;
  }
  return 'unclassified';
}

export function normalizeImportedStage(raw: string, companyStages: string[]): string {
  const stages = companyStages.length > 0 ? companyStages : DEFAULT_PIPELINE_STAGES;
  const clean = raw.trim();
  if (!clean) return stages[0];
  const matched = stages.find((s) => s.toLowerCase() === clean.toLowerCase());
  return matched || stages[0];
}

export function parseImportedDealValue(raw: string): { value: number; valid: boolean } {
  const clean = raw.trim();
  if (!clean) return { value: 0, valid: true };
  // Strip currency symbols (₹, $, €, £, AED, Rs, INR), commas, and spaces
  const numericStr = clean.replace(/^(rs\.?|inr|usd|aed|eur|gbp|sgd)\s*/i, '').replace(/[₹$€£,\s]/g, '');
  const parsed = Number(numericStr);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000000000) {
    return { value: 0, valid: false };
  }
  return { value: Math.round(parsed), valid: true };
}

export function parseImportedFollowUpDate(raw: string): { value: string; valid: boolean } {
  const clean = raw.trim();
  if (!clean) return { value: '', valid: true };

  // Raw Excel serial date (when a date column had General format in Excel, e.g. 46361 or 46361.4167)
  if (/^\d{5}(?:\.\d+)?$/.test(clean)) {
    const serial = Number(clean);
    if (serial >= 25000 && serial <= 80000) {
      const iso = excelSerialToIsoDate(serial);
      if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
        return { value: `${iso}T10:00`, valid: true };
      }
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso)) {
        return { value: iso.slice(0, 16), valid: true };
      }
    }
  }

  // Already YYYY-MM-DD or YYYY-MM-DDTHH:mm
  const isoDateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
  if (isoDateOnly) {
    const dt = new Date(`${clean}T10:00:00`);
    return Number.isNaN(dt.getTime()) ? { value: '', valid: false } : { value: `${clean}T10:00`, valid: true };
  }

  const isoDateTime = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})/.exec(clean);
  if (isoDateTime) {
    const normalized = `${isoDateTime[1]}-${isoDateTime[2]}-${isoDateTime[3]}T${isoDateTime[4]}:${isoDateTime[5]}`;
    const dt = new Date(`${normalized}:00`);
    return Number.isNaN(dt.getTime()) ? { value: '', valid: false } : { value: normalized, valid: true };
  }

  // DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY (or 2-digit year DD/MM/YY); also supports US MM/DD/YYYY when second token > 12
  const dmy = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/.exec(clean);
  if (dmy) {
    let first = Number(dmy[1]);
    let second = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (year < 100) year += 2000;
    const hh = dmy[4] ? String(Math.min(23, Number(dmy[4]))).padStart(2, '0') : '10';
    const mi = dmy[5] ? String(Math.min(59, Number(dmy[5]))).padStart(2, '0') : '00';

    // Default to DD/MM/YYYY (India/international); swap if written in US MM/DD/YYYY (e.g. 12/25/2026)
    let day = first;
    let month = second;
    if (second > 12 && first >= 1 && first <= 12) {
      month = first;
      day = second;
    }

    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 2000 && year <= 2100) {
      const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${hh}:${mi}`;
      const dt = new Date(`${candidate}:00`);
      if (!Number.isNaN(dt.getTime()) && dt.getMonth() + 1 === month && dt.getDate() === day) {
        return { value: candidate, valid: true };
      }
    }
    return { value: '', valid: false };
  }

  const fallback = new Date(clean);
  if (!Number.isNaN(fallback.getTime())) {
    const yyyy = fallback.getFullYear();
    const mm = String(fallback.getMonth() + 1).padStart(2, '0');
    const dd = String(fallback.getDate()).padStart(2, '0');
    const hh = String(fallback.getHours()).padStart(2, '0');
    const mi = String(fallback.getMinutes()).padStart(2, '0');
    return { value: `${yyyy}-${mm}-${dd}T${hh}:${mi}`, valid: true };
  }

  return { value: '', valid: false };
}

export interface ParsedLeadImportRow {
  rowNumber: number; // 1-based Excel/CSV row number (header = row 1, first data row = row 2)
  rawRow: string[];
  fullName: string;
  phone: string;
  alternatePhone: string;
  email: string;
  city: string;
  productInterest: string;
  source: LeadSource;
  campaignName: string;
  assignedToUid: string;
  assignedToName: string;
  lead_temperature: LeadTemperature;
  stage: string;
  nextFollowUpAt: string;
  notesSummary: string;
  expectedDealValue: number;
  phoneNormalized: string;
  emailNormalized: string;
  explicitFieldsPresent: Partial<Record<LeadImportField, boolean>>;
}

export interface DuplicateImportRow {
  parsed: ParsedLeadImportRow;
  existingLead: Lead | null; // null if duplicate of an earlier row in the same uploaded file
  inFileDuplicateOfRow?: number;
  matchReasons: string[];
}

export interface FailedImportRow {
  rowNumber: number;
  rawRow: string[];
  reasons: string[];
}

export interface ImportAnalysisResult {
  totalRows: number;
  newRows: ParsedLeadImportRow[];
  duplicateRows: DuplicateImportRow[];
  failedRows: FailedImportRow[];
}

function resolveMemberByLabel(
  raw: string,
  activeMembers: CompanyMember[]
): { uid: string; name: string } | null {
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (clean === 'unassigned') {
    return { uid: UNASSIGNED_UID, name: UNASSIGNED_NAME };
  }
  const found = activeMembers.find(
    (m) =>
      m.email.trim().toLowerCase() === clean ||
      m.displayName.trim().toLowerCase() === clean ||
      (m.uid || m.id).toLowerCase() === clean
  );
  if (!found) return null;
  return { uid: found.uid || found.id, name: found.displayName };
}

/**
 * Steps 5 & 6: Validates mandatory fields & formats and performs normalized duplicate detection
 * strictly within the same company (and detects duplicates inside the uploaded file itself).
 */
export function analyzeImportRows(params: {
  rows: string[][];
  mapping: ColumnMapping;
  existingCompanyLeads: Lead[];
  companyStages: string[];
  activeMembers: CompanyMember[];
  assignmentMode: ImportAssignmentMode;
  selectedExecutiveUid: string;
  firstDataRowNumber?: number;
}): ImportAnalysisResult {
  const {
    rows,
    mapping,
    existingCompanyLeads,
    companyStages,
    activeMembers,
    assignmentMode,
    selectedExecutiveUid,
    firstDataRowNumber = 2,
  } = params;

  // Invert mapping: field -> column index
  const fieldToCol = new Map<LeadImportField, number>();
  for (const [colStr, target] of Object.entries(mapping)) {
    if (target) {
      fieldToCol.set(target, Number(colStr));
    }
  }

  // Resolve default fallback assignee
  const selectedMember = activeMembers.find((m) => (m.uid || m.id) === selectedExecutiveUid);
  const defaultAssignee =
    assignmentMode === 'selected_executive' && selectedMember
      ? { uid: selectedMember.uid || selectedMember.id, name: selectedMember.displayName }
      : { uid: UNASSIGNED_UID, name: UNASSIGNED_NAME };

  // Build fast O(1) lookup maps for existing company leads (same company only)
  const existingByPhone = new Map<string, Lead>();
  const existingByEmail = new Map<string, Lead>();
  for (const lead of existingCompanyLeads) {
    const p1 = lead.phoneNormalized || normalizePhoneForDuplicate(lead.phone || '');
    const p2 = normalizePhoneForDuplicate(lead.alternatePhone || '');
    const em = lead.emailNormalized || (lead.email || '').trim().toLowerCase();
    if (p1 && !existingByPhone.has(p1)) existingByPhone.set(p1, lead);
    if (p2 && !existingByPhone.has(p2)) existingByPhone.set(p2, lead);
    if (em && !existingByEmail.has(em)) existingByEmail.set(em, lead);
  }

  // Track seen keys inside the current upload batch for in-file duplicate detection
  const seenFilePhones = new Map<string, number>();
  const seenFileEmails = new Map<string, number>();

  const newRows: ParsedLeadImportRow[] = [];
  const duplicateRows: DuplicateImportRow[] = [];
  const failedRows: FailedImportRow[] = [];

  const getCell = (row: string[], field: LeadImportField): string => {
    const col = fieldToCol.get(field);
    if (col === undefined) return '';
    return (row[col] ?? '').trim();
  };

  for (let i = 0; i < rows.length; i++) {
    const rawRow = rows[i];
    const rowNumber = i + firstDataRowNumber; // Matches Excel/CSV row number
    const reasons: string[] = [];

    const rawName = getCell(rawRow, 'fullName');
    // Strip leading spreadsheet formula-escape apostrophe before +/digits (e.g. re-imported '+91 98220 45120)
    const rawPhone = getCell(rawRow, 'phone').replace(/^'(?=[+\d])/, '');
    const rawAltPhone = getCell(rawRow, 'alternatePhone').replace(/^'(?=[+\d])/, '');
    const rawEmail = getCell(rawRow, 'email');
    const rawCity = getCell(rawRow, 'city');
    const rawProduct = getCell(rawRow, 'productInterest');
    const rawSource = getCell(rawRow, 'source');
    const rawCampaign = getCell(rawRow, 'campaignName');
    const rawExecutive = getCell(rawRow, 'assignedExecutive');
    const rawTemp = getCell(rawRow, 'lead_temperature');
    const rawStage = getCell(rawRow, 'stage');
    const rawFollowUp = getCell(rawRow, 'nextFollowUpAt');
    const rawNotes = getCell(rawRow, 'notesSummary');
    const rawDealVal = getCell(rawRow, 'expectedDealValue');

    const fullName = clampString(rawName, 120);
    if (fullName.length < 2) {
      reasons.push('Missing or invalid Customer Name (min 2 characters).');
    }

    const phone = clampString(rawPhone, 32);
    const phoneDigits = phone.replace(/\D/g, '');
    const phoneNormalized = normalizePhoneForDuplicate(phone);
    if (!phone) {
      reasons.push('Missing mandatory Phone Number.');
    } else if (phoneDigits.length < 7 || phoneDigits.length > 15 || !phoneNormalized) {
      reasons.push('Invalid Phone Number (must contain 7–15 digits).');
    }

    const alternatePhone = clampString(rawAltPhone, 32);
    if (alternatePhone) {
      const altDigits = alternatePhone.replace(/\D/g, '');
      if (altDigits.length < 7 || altDigits.length > 15) {
        reasons.push('Invalid Alternative Number (must contain 7–15 digits).');
      }
    }

    const email = clampString(rawEmail, 160);
    const emailNormalized = email.toLowerCase();
    if (email && !isValidEmail(email)) {
      reasons.push('Invalid Email address format.');
    }

    const parsedValue = parseImportedDealValue(rawDealVal);
    if (!parsedValue.valid) {
      reasons.push('Invalid Expected Deal Value (must be a non-negative number).');
    }

    const parsedFollowUp = parseImportedFollowUpDate(rawFollowUp);
    if (!parsedFollowUp.valid) {
      reasons.push('Invalid Follow-up Date format (use YYYY-MM-DD or DD/MM/YYYY).');
    }

    if (reasons.length > 0) {
      failedRows.push({ rowNumber, rawRow, reasons });
      continue;
    }

    // Resolve assignment
    let resolvedAssignee = defaultAssignee;
    if (assignmentMode === 'mapped_column' && rawExecutive) {
      const matchedMember = resolveMemberByLabel(rawExecutive, activeMembers);
      resolvedAssignee = matchedMember || defaultAssignee;
    } else if (assignmentMode === 'unassigned') {
      resolvedAssignee = { uid: UNASSIGNED_UID, name: UNASSIGNED_NAME };
    }

    const explicitFieldsPresent: Partial<Record<LeadImportField, boolean>> = {
      fullName: Boolean(rawName),
      phone: Boolean(rawPhone),
      alternatePhone: Boolean(rawAltPhone),
      email: Boolean(rawEmail),
      city: Boolean(rawCity),
      productInterest: Boolean(rawProduct),
      source: Boolean(rawSource),
      campaignName: Boolean(rawCampaign),
      assignedExecutive: Boolean(rawExecutive) || assignmentMode === 'selected_executive',
      lead_temperature: Boolean(rawTemp),
      stage: Boolean(rawStage),
      nextFollowUpAt: Boolean(rawFollowUp),
      notesSummary: Boolean(rawNotes),
      expectedDealValue: Boolean(rawDealVal),
    };

    const parsed: ParsedLeadImportRow = {
      rowNumber,
      rawRow,
      fullName,
      phone,
      alternatePhone,
      email,
      city: clampString(rawCity, 80),
      productInterest: clampString(rawProduct, 160),
      source: normalizeImportedSource(rawSource),
      campaignName: clampString(rawCampaign, 120),
      assignedToUid: resolvedAssignee.uid,
      assignedToName: resolvedAssignee.name,
      lead_temperature: normalizeImportedTemperature(rawTemp),
      stage: normalizeImportedStage(rawStage, companyStages),
      nextFollowUpAt: parsedFollowUp.value,
      notesSummary: clampString(rawNotes, 1000),
      expectedDealValue: parsedValue.value,
      phoneNormalized,
      emailNormalized,
      explicitFieldsPresent,
    };

    // Duplicate Check 1: Match against existing company leads
    const matchReasons: string[] = [];
    let matchedLead: Lead | null = null;
    if (phoneNormalized && existingByPhone.has(phoneNormalized)) {
      matchedLead = existingByPhone.get(phoneNormalized)!;
      matchReasons.push('Phone number matches existing company lead');
    }
    if (emailNormalized && existingByEmail.has(emailNormalized)) {
      const byEmail = existingByEmail.get(emailNormalized)!;
      if (!matchedLead) matchedLead = byEmail;
      matchReasons.push('Email matches existing company lead');
    }

    if (matchedLead) {
      duplicateRows.push({
        parsed,
        existingLead: matchedLead,
        matchReasons,
      });
      continue;
    }

    // Duplicate Check 2: Match against an earlier valid row inside the same uploaded file
    const fileReasons: string[] = [];
    let dupOfRow: number | undefined;
    if (phoneNormalized && seenFilePhones.has(phoneNormalized)) {
      dupOfRow = seenFilePhones.get(phoneNormalized);
      fileReasons.push(`Duplicate phone number in upload file (Row ${dupOfRow})`);
    }
    if (emailNormalized && seenFileEmails.has(emailNormalized)) {
      const emailDupRow = seenFileEmails.get(emailNormalized);
      if (!dupOfRow) dupOfRow = emailDupRow;
      fileReasons.push(`Duplicate email in upload file (Row ${emailDupRow})`);
    }

    if (fileReasons.length > 0) {
      duplicateRows.push({
        parsed,
        existingLead: null,
        inFileDuplicateOfRow: dupOfRow,
        matchReasons: fileReasons,
      });
      continue;
    }

    if (phoneNormalized) seenFilePhones.set(phoneNormalized, rowNumber);
    if (emailNormalized) seenFileEmails.set(emailNormalized, rowNumber);
    newRows.push(parsed);
  }

  return {
    totalRows: rows.length,
    newRows,
    duplicateRows,
    failedRows,
  };
}

/**
 * Builds an explicit selective-update payload for an existing duplicate lead.
 * ONLY updates fields explicitly selected by the user AND non-empty in the imported row.
 * Never silently overwrites existing data.
 */
export function buildSelectiveDuplicatePatch(
  existingLead: Lead,
  parsed: ParsedLeadImportRow,
  selectedUpdateFields: ReadonlyArray<LeadImportField>
): Record<string, unknown> | null {
  if (selectedUpdateFields.length === 0) return null;
  const patch: Record<string, unknown> = {};

  for (const field of selectedUpdateFields) {
    if (!parsed.explicitFieldsPresent[field]) continue;

    switch (field) {
      case 'fullName':
        if (parsed.fullName.length >= 2) patch.fullName = parsed.fullName;
        break;
      case 'alternatePhone':
        if (parsed.alternatePhone) patch.alternatePhone = parsed.alternatePhone;
        break;
      case 'email':
        if (parsed.email) {
          patch.email = parsed.email;
          patch.emailNormalized = parsed.emailNormalized;
        }
        break;
      case 'city':
        if (parsed.city) patch.city = parsed.city;
        break;
      case 'productInterest':
        if (parsed.productInterest) patch.productInterest = parsed.productInterest;
        break;
      case 'source':
        patch.source = parsed.source;
        break;
      case 'campaignName':
        if (parsed.campaignName) patch.campaignName = parsed.campaignName;
        break;
      case 'assignedExecutive':
        patch.assignedToUid = parsed.assignedToUid;
        patch.assignedToName = parsed.assignedToName;
        break;
      case 'lead_temperature': {
        const temp = normalizeLeadTemperature(parsed.lead_temperature);
        patch.lead_temperature = temp;
        patch.temperature = temp;
        break;
      }
      case 'stage':
        patch.stage = parsed.stage;
        patch.status = deriveLeadStatusFromStage(parsed.stage, existingLead.status);
        break;
      case 'nextFollowUpAt':
        if (parsed.nextFollowUpAt) patch.nextFollowUpAt = parsed.nextFollowUpAt;
        break;
      case 'notesSummary':
        if (parsed.notesSummary) patch.notesSummary = parsed.notesSummary;
        break;
      case 'expectedDealValue':
        patch.expectedDealValue = parsed.expectedDealValue;
        patch.dealValueInr = parsed.expectedDealValue;
        break;
      default:
        break;
    }
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Generates a realistic sample Excel (.xlsx) template containing all 14 supported columns.
 */
export function generateSampleTemplateXlsx(company: Pick<Company, 'name' | 'pipelineStages'>): Uint8Array {
  const headers = LEAD_IMPORT_FIELDS.map((f) => f.templateHeader);
  const firstStage = company.pipelineStages[0] || DEFAULT_PIPELINE_STAGES[0];
  const secondStage = company.pipelineStages[2] || company.pipelineStages[1] || DEFAULT_PIPELINE_STAGES[2];
  const thirdStage = company.pipelineStages[3] || company.pipelineStages[1] || DEFAULT_PIPELINE_STAGES[3];

  const sampleRows: Array<Array<string | number>> = [
    [
      'Rajeshwari Deshpande',
      '+91 98220 45120',
      '+91 98220 45121',
      'rajeshwari.d@example.in',
      'Pune',
      'SUV Automatic Top Variant',
      'Website',
      'Monsoon Exchange 2026',
      '',
      'warm',
      firstStage,
      '2026-12-05',
      'Requested test drive and finance brochure.',
      1650000,
    ],
    [
      'Arvind Subramanian',
      '9840123490',
      '',
      'arvind.sub@example.in',
      'Chennai',
      'Annual Maintenance Package',
      'Campaign',
      'Google Search Q4',
      '',
      'hot',
      secondStage,
      '2026-12-03',
      'Decision maker confirmed budget; send final quote.',
      425000,
    ],
    [
      'Neha Kulkarni',
      '+91 97654 88102',
      '',
      'neha.k@example.in',
      'Bengaluru',
      'Diagnostic Consultation',
      'Referral',
      'Partner Referral',
      '',
      'unclassified',
      thirdStage,
      '',
      'First enquiry via WhatsApp referral.',
      75000,
    ],
  ];

  return buildXlsxBytes('Lead Import Template', headers, sampleRows, { neutralizeFormulas: false });
}

/**
 * Generates a formula-injection-safe CSV containing failed rows with exact row numbers and errors.
 */
export function buildFailedRowsCsv(headers: string[], failedRows: FailedImportRow[]): string {
  const outHeaders = ['Row Number', 'Error Reason', ...headers];
  const outRows = failedRows.map((f) => [
    f.rowNumber,
    f.reasons.join(' | '),
    ...headers.map((_h, idx) => f.rawRow[idx] ?? ''),
  ]);
  return buildSafeCsv(outHeaders, outRows);
}

/**
 * Role-aware Export Preset Selector:
 * Strictly enforces RBAC so Sales Executives can ONLY ever export their own assigned leads.
 */
export function selectLeadsForExport(params: {
  allPermittedLeads: Lead[];
  filteredLeads: Lead[];
  role: TenantRole;
  currentUid: string;
  preset: ExportPreset;
  executiveUid?: string;
  includeArchived?: boolean;
}): Lead[] {
  const {
    allPermittedLeads,
    filteredLeads,
    role,
    currentUid,
    preset,
    executiveUid,
    includeArchived = false,
  } = params;

  // Hard RBAC safety guard: Sales Executives can NEVER export another executive's leads
  const enforceRoleScope = (list: Lead[]) =>
    role === 'sales_executive' ? list.filter((l) => l.assignedToUid === currentUid) : list;

  const baseAll = enforceRoleScope(
    includeArchived ? allPermittedLeads : allPermittedLeads.filter((l) => !l.isArchived)
  );

  switch (preset) {
    case 'filtered':
      return enforceRoleScope(filteredLeads);
    case 'executive': {
      const targetUid = role === 'sales_executive' ? currentUid : executiveUid || '';
      if (!targetUid) return baseAll;
      return baseAll.filter((l) => l.assignedToUid === targetUid);
    }
    case 'cold':
      return baseAll.filter((l) => getLeadTemperature(l) === 'cold');
    case 'warm':
      return baseAll.filter((l) => getLeadTemperature(l) === 'warm');
    case 'hot':
      return baseAll.filter((l) => getLeadTemperature(l) === 'hot');
    case 'converted':
      return baseAll.filter(
        (l) => l.status === 'won' || l.stage.trim().toLowerCase() === 'converted'
      );
    case 'all_permitted':
    default:
      return baseAll;
  }
}

export const LEAD_EXPORT_HEADERS = [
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

export function buildLeadsExportRows(leads: Lead[]): Array<Array<string | number>> {
  return leads.map((lead) => [
    lead.id,
    lead.fullName,
    lead.companyOrOrg || '',
    lead.phone || '',
    lead.alternatePhone || '',
    lead.email || '',
    lead.city || '',
    lead.productInterest || '',
    lead.source,
    lead.campaignName || '',
    lead.stage,
    getLeadTemperature(lead),
    getExpectedDealValue(lead),
    getConvertedDealValue(lead),
    lead.status,
    lead.assignedToName || UNASSIGNED_NAME,
    lead.nextFollowUpAt || '',
    lead.lastContactedAt || '',
    lead.notesSummary || '',
    lead.lostReason || '',
    lead.isArchived ? 'Yes' : 'No',
  ]);
}
