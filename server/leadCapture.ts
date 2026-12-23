/**
 * Saves a Meta, Google Ads or website lead in PostgreSQL while its webhook request is still open,
 * so the sender is only told "received" once the lead is stored. No browser needs to be open.
 *
 * One atomic commit holds the lead, its first follow-up, the alert, the timeline note and the
 * company's lead count. The timeline note's id is derived from the provider's lead id, so a
 * redelivered webhook is recognised by any server process, also after a restart.
 */
import crypto from 'node:crypto';
import { getFollowUpTypeLabel, planAssignmentFollowUp } from '../src/lib/pipelineAutomation.ts';
import { DEFAULT_PIPELINE_STAGES, deriveLeadStatusFromStage, isValidEmail, normalizePhoneForDuplicate, UNASSIGNED_UID } from '../src/lib/validation.ts';
import type { CapturedExternalLeadPayload, CapturedMetaLeadPayload, Company, CompanyMember, Lead } from '../src/types/crm.ts';
import { enqueueLeadEvents, wakeAutomationWorker } from './automation.ts';
import { dataRules } from './db/dataRules.ts';
import { db } from './db/pg.ts';
import { commitWrites, getDocument, runQuery, StoreError, type Precondition, type WriteOp } from './db/store.ts';

export interface SavedLead {
  leadId: string;
  /** matched = an existing customer's record was completed; duplicate = this delivery was already saved. */
  outcome: 'created' | 'matched' | 'duplicate';
}

/** What the ingestion engines need from the database. Without a sink they keep leads in memory. */
export interface LeadSink {
  activeMembers(companyId: string, salesOnly: boolean): Promise<Array<{ uid: string; displayName: string }>>;
  save(item: CapturedExternalLeadPayload): Promise<SavedLead>;
}

const AUTHOR = 'lead_capture';
const MAX_ATTEMPTS = 8;
const LABELS: Record<string, string> = {
  google_ads: 'Google Ads Lead Form',
  website_capture: 'Website Lead Capture',
  meta_ads: 'Meta Lead Ads',
};

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;

/** Trims, removes control characters (PostgreSQL rejects NUL) and keeps line breaks. */
function text(value: unknown, max: number): string {
  return String(value ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max).trim();
}

export function metaLeadToCapturedLead(item: CapturedMetaLeadPayload): CapturedExternalLeadPayload {
  const { platform, ...rest } = item;
  return { ...rest, provider: 'meta_ads', source: 'Meta Ads', metaPlatform: platform };
}

function attribution(item: CapturedExternalLeadPayload): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    utmSource: text(item.utmSource, 100),
    utmMedium: text(item.utmMedium, 100),
    utmCampaign: text(item.utmCampaign, 120),
    utmContent: text(item.utmContent, 120),
    utmTerm: text(item.utmTerm, 120),
    gclid: text(item.gclid, 150),
    consentText: text(item.consentText, 300),
  };
  if (item.provider === 'google_ads') {
    Object.assign(fields, {
      googleLeadId: text(item.providerLeadId, 128),
      googleFormId: text(item.formId, 64),
      googleCampaignId: text(item.campaignId, 64),
      googleAdGroupId: text(item.adGroupId, 64),
      googleCreativeId: text(item.creativeId, 64),
    });
  } else if (item.provider === 'meta_ads') {
    Object.assign(fields, {
      metaLeadId: text(item.providerLeadId, 128),
      metaPageId: text(item.pageId, 64),
      metaFormId: text(item.formId, 64),
      metaFormName: text(item.formName, 160),
      metaAdId: text(item.adId, 64),
      metaAdName: text(item.adName, 160),
      metaCampaignId: text(item.campaignId, 64),
      metaPlatform: item.metaPlatform || 'unknown',
    });
  }
  for (const key of Object.keys(fields)) if (!fields[key]) delete fields[key];
  if (item.consentGiven !== undefined) fields.consentGiven = Boolean(item.consentGiven);
  return fields;
}

async function requireValid(path: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null): Promise<boolean> {
  const problem = dataRules().check(path, before, after);
  // An older record that already breaks a rule must not stop a new enquiry from being saved.
  if (problem && !(before && dataRules().check(path, null, before))) {
    throw new StoreError('invalid-argument', `Lead capture produced invalid data for ${path}: ${problem}`);
  }
  return true;
}

/** Same provider lead id first, then the same phone, then the same email. Archived leads do not match. */
async function findExisting(base: string, item: CapturedExternalLeadPayload, phone: string, email: string): Promise<{ path: string; same: boolean } | null> {
  const idField = item.provider === 'google_ads' ? 'googleLeadId' : item.provider === 'meta_ads' ? 'metaLeadId' : '';
  const { rows } = await db().query<{ path: string; same: boolean }>(
    `SELECT path, same FROM (
       SELECT path, updated_at, data->>'status' AS status,
         COALESCE($2::text <> '' AND data->>$2::text = $3::text, false) AS same,
         COALESCE(data->'isArchived' = 'true'::jsonb, false) AS archived,
         COALESCE($4::text <> '' AND right(regexp_replace(data->>'phone', '[^0-9]', '', 'g'), 10) = $4::text, false) AS phone_match,
         COALESCE($5::text <> '' AND lower(btrim(data->>'email')) = $5::text, false) AS email_match
       FROM documents WHERE parent = $1
     ) l
     WHERE same OR (NOT archived AND (phone_match OR email_match))
     ORDER BY same DESC, phone_match DESC, (status = 'open') DESC, updated_at DESC
     LIMIT 1`,
    [`${base}/leads`, idField, item.providerLeadId, phone, email]
  );
  return rows[0] ?? null;
}

async function saveOnce(item: CapturedExternalLeadPayload): Promise<SavedLead> {
  const base = `companies/${item.companyId}`;
  const label = LABELS[item.provider] || 'Lead Capture';
  const testMark = item.isSynthetic ? '[TEST] ' : '';
  const markerId = `cap_${crypto.createHash('sha256').update(`${item.provider}|${item.providerLeadId}`).digest('hex').slice(0, 40)}`;
  const [companyDoc, marker] = await Promise.all([getDocument(base), getDocument(`${base}/interactions/${markerId}`)]);
  if (!companyDoc.data) throw new StoreError('not-found', `Company ${item.companyId} does not exist.`);
  if (marker.data) return { leadId: String(marker.data.leadId), outcome: 'duplicate' };
  const company = companyDoc.data as unknown as Company;

  const phone = text(item.phone, 32);
  const phoneKey = normalizePhoneForDuplicate(phone);
  const rawEmail = text(item.email, 160).toLowerCase();
  const email = isValidEmail(rawEmail) ? rawEmail : '';
  const notes = [text(item.notesSummary, 900), rawEmail && !email ? `Email as entered: ${rawEmail.slice(0, 80)}` : ''].filter(Boolean).join(' | ');

  const existing = await findExisting(base, item, phoneKey, email);
  if (existing?.same) return { leadId: existing.path.split('/')[3], outcome: 'duplicate' };

  const now = new Date();
  const stamp = { createdByUid: AUTHOR, createdAt: now, updatedAt: now };
  const contact: Record<string, string> = {
    email,
    phone,
    alternatePhone: text(item.alternatePhone, 32),
    city: text(item.city, 80),
    productInterest: text(item.productInterest, 160),
    campaignName: text(item.campaignName, 120),
  };
  const writes: WriteOp[] = [];
  const preconditions: Precondition[] = [{ path: marker.path, version: 0 }];
  const note = (id: string, leadId: string, owner: string, summary: string, outcome: string) =>
    writes.push({
      type: 'set',
      path: `${base}/interactions/${id}`,
      data: {
        id, companyId: item.companyId, leadId, leadAssigneeUid: owner, channel: 'activity', summary: summary.slice(0, 1000),
        outcome: outcome.slice(0, 120), authorUid: AUTHOR, authorName: label, createdAt: now,
      },
    });
  const alert = (recipientUid: string, type: string, title: string, message: string, leadId: string, leadName: string, followUpId = '') => {
    const id = newId('ntf');
    writes.push({
      type: 'set',
      path: `${base}/notifications/${id}`,
      data: {
        id, companyId: item.companyId, recipientUid, type, title: title.slice(0, 140), message: message.slice(0, 500), priority: 'medium',
        leadId, leadName, followUpId, isRead: false, readAt: '', dedupeKey: `${type}_${markerId}_${recipientUid}`.slice(0, 160), ...stamp,
      },
    });
  };
  const members = (await runQuery({ parent: `${base}/members` })).map((d) => ({ ...(d.data as unknown as CompanyMember), id: d.path.split('/')[3] }));
  const active = new Map(members.filter((m) => m.status === 'active').map((m) => [m.uid || m.id, m]));

  if (existing) {
    const leadDoc = await getDocument(existing.path);
    if (!leadDoc.data) throw new StoreError('aborted', 'The matching lead was just deleted.');
    const lead = leadDoc.data as unknown as Lead;
    const current = leadDoc.data as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries({ ...contact, ...attribution(item) })) {
      const empty = current[key] === undefined || current[key] === null || current[key] === '';
      if (empty && value !== '') patch[key] = value;
    }
    if (patch.phone) patch.phoneNormalized = phoneKey;
    if (patch.email) patch.emailNormalized = email;
    preconditions.push({ path: leadDoc.path, version: leadDoc.version });
    writes.push({ type: 'update', path: leadDoc.path, data: { ...patch, updatedAt: now } });
    const message = notes ? ` Message: ${notes.slice(0, 400)}` : '';
    note(
      markerId, lead.id, lead.assignedToUid || UNASSIGNED_UID,
      `${testMark}Matched existing customer from ${label} (Ref: ${item.providerLeadId}). Missing details were filled in; stage and temperature were not changed.${message}`,
      `${label} Duplicate Matched`
    );
    // The enquiry adds no new lead to the list, so tell someone about it.
    const recipients = active.has(lead.assignedToUid) ? [lead.assignedToUid] : [...active].filter(([, m]) => m.role === 'client_admin').map(([uid]) => uid);
    for (const uid of recipients) {
      alert(uid, 'automation_alert', `Repeat enquiry: ${lead.fullName}`, `${testMark}${lead.fullName} (${lead.stage}) enquired again through ${label}.`, lead.id, lead.fullName);
    }
    await commitWrites(writes, preconditions, requireValid, enqueueLeadEvents);
    return { leadId: lead.id, outcome: 'matched' };
  }

  const owner = active.get(item.assignedToUid);
  const assignedToUid = owner ? item.assignedToUid : UNASSIGNED_UID;
  const assignedToName = owner ? text(owner.displayName, 100) || text(item.assignedToName, 100) || 'Assigned Executive' : 'Unassigned';
  const leadId = newId('lead');
  const name = text(item.fullName, 120);
  const fullName = name.length >= 2 ? name : `${label} enquiry`;
  const stage = company.pipelineStages?.[0] || DEFAULT_PIPELINE_STAGES[0];
  const lead: Record<string, unknown> = {
    id: leadId, companyId: item.companyId, fullName, companyOrOrg: '', ...contact, source: item.source, stage,
    lead_temperature: 'unclassified', temperature: 'unclassified', expectedDealValue: 0, convertedDealValue: 0, dealValueInr: 0,
    assignedToUid, assignedToName, nextFollowUpAt: '', lastContactedAt: '', notesSummary: notes, lostReason: '',
    status: deriveLeadStatusFromStage(stage, 'open'), isArchived: false, archivedAt: '', phoneNormalized: phoneKey, emailNormalized: email,
    optOutCall: false, optOutWhatsApp: false, optOutEmail: false, doNotContact: false, preferredChannel: 'any', followUpDateAgreed: false,
    ...attribution(item), ...stamp,
  };
  writes.push({ type: 'set', path: `${base}/leads/${leadId}`, data: lead });
  // Requiring the company's version makes lead creation one at a time per company, so two
  // simultaneous enquiries from one person cannot create two leads.
  preconditions.push({ path: companyDoc.path, version: companyDoc.version });
  writes.push({ type: 'update', path: companyDoc.path, data: { leadCount: Math.min(100_000, Math.max(0, Math.round(Number(company.leadCount) || 0)) + 1), updatedAt: now } });
  note(markerId, leadId, assignedToUid, `${testMark}Lead created from ${label} in stage "${stage}" and assigned to ${assignedToName}.`, 'Lead Created');

  let followUpId = '';
  const { task } = planAssignmentFollowUp({ lead: lead as unknown as Lead, existingFollowUps: [], company, now });
  if (task) {
    followUpId = newId('fu');
    writes.push({
      type: 'set',
      path: `${base}/followups/${followUpId}`,
      data: { id: followUpId, companyId: item.companyId, ...task, status: 'pending', completedAt: '', cancelledReason: '', ...stamp },
    });
    lead.nextFollowUpAt = task.dueAt;
    note(newId('act'), leadId, assignedToUid, `Auto-scheduled ${getFollowUpTypeLabel(task.type)} (${task.priority} priority) — ${task.note}`, 'Follow-up Scheduled');
  }
  if (owner) {
    alert(assignedToUid, 'lead_assigned', `New Lead Assigned: ${fullName}`, `${testMark}${label} assigned "${fullName}" (${stage}) to you.`, leadId, fullName, followUpId);
  }
  await commitWrites(writes, preconditions, requireValid, enqueueLeadEvents);
  return { leadId, outcome: 'created' };
}

export async function saveCapturedLead(item: CapturedExternalLeadPayload): Promise<SavedLead> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const saved = await saveOnce(item);
      if (saved.outcome === 'created') wakeAutomationWorker();
      return saved;
    } catch (err) {
      // Something it depends on changed meanwhile: decide again from the current data.
      if (!(err instanceof StoreError) || err.code !== 'aborted' || attempt >= MAX_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 25 * attempt));
    }
  }
}

export const databaseLeadSink: LeadSink = {
  save: saveCapturedLead,
  async activeMembers(companyId, salesOnly) {
    return (await runQuery({ parent: `companies/${companyId}/members` }))
      .map((d) => ({ uid: String(d.data?.uid || d.path.split('/')[3]), displayName: String(d.data?.displayName || ''), role: d.data?.role, status: d.data?.status }))
      .filter((m) => m.status === 'active' && m.displayName && (!salesOnly || m.role === 'sales_executive' || m.role === 'sales_manager'))
      .sort((a, b) => (a.uid < b.uid ? -1 : 1))
      .map(({ uid, displayName }) => ({ uid, displayName }));
  },
};
