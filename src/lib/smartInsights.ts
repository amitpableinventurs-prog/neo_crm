/**
 * Smart CRM insights computed from data the CRM already has (no AI service needed):
 *  - a 0-100 lead score with the reasons behind it,
 *  - the next best action for each lead, respecting contact opt-outs,
 *  - a ranked "needs attention" list,
 *  - ready-to-send WhatsApp / email message drafts.
 */
import type { FollowUp, Lead, PreferredContactChannel } from '../types/crm';
import { DEFAULT_PIPELINE_STAGES, getLeadTemperature, getLeadTimestampMs, parseFollowUpDateMs } from './validation';
import { parseFollowUpDueMs } from './pipelineAutomation';

const HOUR = 3600000;
const DAY = 24 * HOUR;

export type ContactChannel = Exclude<PreferredContactChannel, 'any'>;
export type ActionUrgency = 'now' | 'today' | 'soon' | 'none';
export type ActionKind =
  | 'closed'
  | 'do_not_contact'
  | 'first_contact'
  | 'overdue_follow_up'
  | 'follow_up_today'
  | 'schedule_hot'
  | 'close_deal'
  | 'confirm_demo'
  | 'reengage'
  | 'plan_next_step'
  | 'on_track';

export interface SmartContext {
  now?: Date;
  timezone?: string;
  pipelineStages?: string[];
  /** All follow-ups the caller has; only this lead's pending ones are used. */
  followUps?: FollowUp[];
  /**
   * Number of logged conversations for the lead, when known. Only used to tell whether the
   * customer was ever contacted; the score ignores it so list and detail views agree.
   */
  interactionCount?: number;
  /** Median deal value of the company's open leads, used to judge deal size. */
  medianDealValue?: number;
}

export interface ScoreFactor {
  label: string;
  points: number;
}

export interface LeadScore {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
  label: string;
  factors: ScoreFactor[];
}

export interface NextBestAction {
  kind: ActionKind;
  title: string;
  reason: string;
  urgency: ActionUrgency;
  /** Best allowed channel, or null when the lead must not be contacted. */
  channel: ContactChannel | null;
  /** Due time of the follow-up the action refers to, if any. */
  dueMs?: number;
}

export interface AttentionItem {
  lead: Lead;
  score: LeadScore;
  action: NextBestAction;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isClosed(lead: Lead): boolean {
  return lead.status === 'won' || lead.status === 'lost' || Boolean(lead.isArchived);
}

function stageIndex(lead: Lead, stages: string[]): { index: number; openCount: number } {
  const open = stages.filter((s) => !/^(converted|lost|won)$/i.test(s.trim()));
  return { index: open.findIndex((s) => s.toLowerCase() === (lead.stage || '').toLowerCase()), openCount: open.length };
}

function pendingFollowUps(lead: Lead, ctx: SmartContext): number[] {
  const tz = ctx.timezone;
  const dues = (ctx.followUps || [])
    .filter((f) => f.leadId === lead.id && f.status === 'pending')
    .map((f) => parseFollowUpDueMs(f.dueAt, tz))
    .filter((ms): ms is number => ms !== null);
  const leadDue = parseFollowUpDateMs(lead.nextFollowUpAt);
  if (leadDue !== null) dues.push(leadDue);
  return dues.sort((a, b) => a - b);
}

function lastContactMs(lead: Lead, timezone?: string): number | null {
  // Older records hold a bare "YYYY-MM-DDTHH:mm" in company time; newer ones a UTC ISO string.
  return parseFollowUpDueMs(lead.lastContactedAt, timezone);
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

function daysBetween(a: number, b: number): number {
  return Math.floor(Math.abs(a - b) / DAY);
}

export function median(values: number[]): number {
  const v = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return 0;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** The channel to use, honouring opt-outs and the lead's preference. Null = do not contact. */
export function pickContactChannel(lead: Lead): ContactChannel | null {
  if (lead.doNotContact) return null;
  const allowed: Record<ContactChannel, boolean> = {
    call: !lead.optOutCall && Boolean(lead.phone),
    whatsapp: !lead.optOutWhatsApp && Boolean(lead.phone),
    email: !lead.optOutEmail && Boolean(lead.email),
  };
  const preferred = lead.preferredChannel;
  if (preferred && preferred !== 'any' && allowed[preferred]) return preferred;
  return (['call', 'whatsapp', 'email'] as ContactChannel[]).find((c) => allowed[c]) || null;
}

// ---------------------------------------------------------------------------
// Lead score
// ---------------------------------------------------------------------------

export function scoreLead(lead: Lead, ctx: SmartContext = {}): LeadScore {
  const now = (ctx.now || new Date()).getTime();
  if (lead.status === 'won') return { score: 100, grade: 'A', label: 'Converted', factors: [{ label: 'Deal won', points: 100 }] };
  if (lead.status === 'lost') return { score: 0, grade: 'D', label: 'Lost', factors: [{ label: 'Marked as lost', points: 0 }] };

  const factors: ScoreFactor[] = [];
  const add = (label: string, points: number) => { if (points) factors.push({ label, points }); };

  const temp = getLeadTemperature(lead);
  add(
    temp === 'hot' ? 'Hot lead' : temp === 'warm' ? 'Warm lead' : temp === 'cold' ? 'Cold lead' : 'Temperature not set',
    temp === 'hot' ? 20 : temp === 'warm' ? 10 : temp === 'cold' ? -10 : 0
  );

  const { index, openCount } = stageIndex(lead, ctx.pipelineStages?.length ? ctx.pipelineStages : DEFAULT_PIPELINE_STAGES);
  if (/not reachable/i.test(lead.stage || '')) add('Could not reach the customer', -8);
  else if (index > 0 && openCount > 1) add(`Pipeline progress: ${lead.stage}`, Math.round((index / (openCount - 1)) * 20));

  const deal = Number(lead.expectedDealValue ?? lead.dealValueInr) || 0;
  if (deal > 0 && ctx.medianDealValue && deal >= ctx.medianDealValue * 1.5) add('Large deal for this company', 8);
  else if (deal > 0) add('Deal value known', 3);

  const created = getLeadTimestampMs(lead.createdAt);
  const contacted = lastContactMs(lead, ctx.timezone);
  if (contacted !== null) {
    const d = daysBetween(now, contacted);
    if (d <= 3) add('Contacted in the last 3 days', 10);
    else if (d <= 7) add('Contacted this week', 5);
    else if (d > 21) add(`No contact for ${d} days`, -12);
    else if (d > 14) add(`No contact for ${d} days`, -6);
  } else if (created && now - created > DAY) {
    add('Never contacted', -10);
  }

  const dues = pendingFollowUps(lead, ctx);
  if (dues.some((d) => d < now)) add('Follow-up is overdue', -8);
  else if (dues.length) add('Next follow-up planned', 5);
  if (lead.followUpDateAgreed) add('Customer agreed a follow-up date', 6);

  if (lead.source === 'Referral' || lead.source === 'Walk-in') add(`High-intent source: ${lead.source}`, 6);
  else if (lead.source === 'Phone Inquiry') add('Customer phoned in', 4);

  if (lead.doNotContact) add('Do not contact', -25);
  else if (!lead.phone && !lead.email) add('No phone or email', -10);

  if (created && now - created > 60 * DAY && index <= 1) add('Old lead with little progress', -8);

  const raw = 25 + factors.reduce((sum, f) => sum + f.points, 0);
  const score = Math.max(0, Math.min(99, Math.round(raw)));
  const grade = score >= 75 ? 'A' : score >= 55 ? 'B' : score >= 35 ? 'C' : 'D';
  const label = grade === 'A' ? 'Hot prospect' : grade === 'B' ? 'Promising' : grade === 'C' ? 'Needs nurturing' : 'Low priority';
  factors.sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
  return { score, grade, label, factors };
}

// ---------------------------------------------------------------------------
// Next best action
// ---------------------------------------------------------------------------

function fmtDue(ms: number, timezone?: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: timezone || 'Asia/Kolkata',
  }).format(new Date(ms));
}

function sameZonedDay(a: number, b: number, timezone?: string): boolean {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: timezone || 'Asia/Kolkata' });
  return f.format(new Date(a)) === f.format(new Date(b));
}

export function nextBestAction(lead: Lead, ctx: SmartContext = {}): NextBestAction {
  const now = (ctx.now || new Date()).getTime();
  const channel = pickContactChannel(lead);
  const via = channel === 'whatsapp' ? 'WhatsApp' : channel === 'email' ? 'email' : 'call';

  if (isClosed(lead)) {
    return { kind: 'closed', title: 'No action needed', reason: lead.status === 'won' ? 'This deal is won.' : 'This lead is closed.', urgency: 'none', channel: null };
  }
  if (!channel) {
    return {
      kind: 'do_not_contact',
      title: 'Do not contact',
      reason: lead.doNotContact ? 'The customer asked not to be contacted.' : 'No allowed contact channel (opted out or no phone/email).',
      urgency: 'none',
      channel: null,
    };
  }

  const created = getLeadTimestampMs(lead.createdAt);
  const contacted = lastContactMs(lead, ctx.timezone);
  const neverContacted = contacted === null && !(ctx.interactionCount && ctx.interactionCount > 0);
  const dues = pendingFollowUps(lead, ctx);
  const overdue = dues.find((d) => d < now);
  const upcoming = dues.find((d) => d >= now);
  const temp = getLeadTemperature(lead);
  const stage = (lead.stage || '').toLowerCase();

  if (overdue !== undefined) {
    const days = daysBetween(now, overdue);
    return {
      kind: 'overdue_follow_up',
      title: `Follow up by ${via} now`,
      reason: days >= 1 ? `The follow-up was due ${plural(days, 'day')} ago.` : `The follow-up was due at ${fmtDue(overdue, ctx.timezone)}.`,
      urgency: 'now',
      channel,
      dueMs: overdue,
    };
  }
  if (neverContacted) {
    const ageH = created ? Math.max(0, Math.floor((now - created) / HOUR)) : 0;
    return {
      kind: 'first_contact',
      title: `Make first contact by ${via}`,
      reason: ageH < 1 ? 'New enquiry: leads contacted within the first hour convert far more often.' : `Enquiry received ${ageH < 48 ? plural(ageH, 'hour') : plural(Math.floor(ageH / 24), 'day')} ago and nobody has contacted the customer yet.`,
      urgency: ageH < 48 ? 'now' : 'today',
      channel,
    };
  }
  if (upcoming !== undefined && sameZonedDay(upcoming, now, ctx.timezone)) {
    return { kind: 'follow_up_today', title: `Follow up by ${via} today`, reason: `Follow-up due at ${fmtDue(upcoming, ctx.timezone)}.`, urgency: 'today', channel, dueMs: upcoming };
  }
  if (temp === 'hot' && upcoming === undefined) {
    return { kind: 'schedule_hot', title: 'Schedule the next follow-up', reason: 'Hot lead with no follow-up planned.', urgency: 'today', channel };
  }
  if (/negotiation|ready to purchase|quotation|proposal/.test(stage)) {
    return { kind: 'close_deal', title: 'Push to close', reason: `In "${lead.stage}": share the final offer and agree a decision date.`, urgency: 'today', channel };
  }
  if (/demo|test drive|site visit|appointment/.test(stage) && upcoming === undefined) {
    return { kind: 'confirm_demo', title: 'Confirm the appointment', reason: `In "${lead.stage}" but no date is planned.`, urgency: 'today', channel };
  }
  if (contacted !== null) {
    const d = daysBetween(now, contacted);
    const limit = temp === 'hot' ? 2 : temp === 'warm' ? 5 : 14;
    if (d > limit && upcoming === undefined) {
      return { kind: 'reengage', title: `Re-engage by ${via}`, reason: `No contact for ${plural(d, 'day')}.`, urgency: 'soon', channel };
    }
  }
  if (upcoming === undefined) {
    return { kind: 'plan_next_step', title: 'Plan the next step', reason: 'No follow-up is scheduled.', urgency: 'soon', channel };
  }
  return { kind: 'on_track', title: 'On track', reason: `Next follow-up ${fmtDue(upcoming, ctx.timezone)}.`, urgency: 'none', channel, dueMs: upcoming };
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

const URGENCY_RANK: Record<ActionUrgency, number> = { now: 0, today: 1, soon: 2, none: 3 };

/** Open leads that need action, most urgent first, then by score. */
export function rankLeadsForAttention(
  leads: Lead[],
  ctx: Omit<SmartContext, 'interactionCount' | 'medianDealValue'> = {},
  limit = 5
): AttentionItem[] {
  const open = leads.filter((l) => !isClosed(l));
  const medianDealValue = median(open.map((l) => Number(l.expectedDealValue ?? l.dealValueInr) || 0));
  return open
    .map((lead) => ({
      lead,
      score: scoreLead(lead, { ...ctx, medianDealValue }),
      action: nextBestAction(lead, ctx),
    }))
    .filter((item) => item.action.urgency !== 'none')
    .sort(
      (a, b) =>
        URGENCY_RANK[a.action.urgency] - URGENCY_RANK[b.action.urgency] ||
        b.score.score - a.score.score ||
        (a.action.dueMs ?? Infinity) - (b.action.dueMs ?? Infinity)
    )
    .slice(0, limit);
}

/** Scores for a whole list, sharing one median deal value. */
export function scoreLeads(leads: Lead[], ctx: Omit<SmartContext, 'interactionCount' | 'medianDealValue'> = {}): Map<string, LeadScore> {
  const medianDealValue = median(leads.filter((l) => !isClosed(l)).map((l) => Number(l.expectedDealValue ?? l.dealValueInr) || 0));
  return new Map(leads.map((l) => [l.id, scoreLead(l, { ...ctx, medianDealValue })]));
}

// ---------------------------------------------------------------------------
// Message drafts
// ---------------------------------------------------------------------------

export interface MessageDraft {
  subject: string;
  body: string;
}

function firstName(full: string): string {
  return (full || '').trim().split(/\s+/)[0] || 'there';
}

export function draftMessage(
  lead: Lead,
  action: NextBestAction,
  opts: { companyName: string; senderName?: string }
): MessageDraft {
  const name = firstName(lead.fullName);
  const product = lead.productInterest?.trim();
  const about = product ? `your interest in ${product}` : 'your enquiry';
  const sign = opts.senderName ? `\n\n${opts.senderName}\n${opts.companyName}` : `\n\n${opts.companyName}`;
  const subjectBase = product ? `${product} – ${opts.companyName}` : `Your enquiry – ${opts.companyName}`;

  switch (action.kind) {
    case 'first_contact':
      return {
        subject: `Thank you for contacting ${opts.companyName}`,
        body: `Hello ${name}, thank you for ${about}. I'm here to help with details, pricing and availability. When is a good time to talk today?${sign}`,
      };
    case 'overdue_follow_up':
    case 'follow_up_today':
      return {
        subject: `Following up: ${subjectBase}`,
        body: `Hello ${name}, following up on ${about} as promised. Do you have a few minutes today, or would another time suit you better?${sign}`,
      };
    case 'close_deal':
      return {
        subject: `Your offer: ${subjectBase}`,
        body: `Hello ${name}, I've put together the best offer we can make for ${about}. Shall I share the final details so you can decide? Happy to answer any last questions.${sign}`,
      };
    case 'confirm_demo':
      return {
        subject: `Let's fix a time: ${subjectBase}`,
        body: `Hello ${name}, I'd like to confirm a convenient date and time for your ${/test drive/i.test(lead.stage) ? 'test drive' : 'appointment'}. Which day works best for you this week?${sign}`,
      };
    case 'reengage':
      return {
        subject: `Still interested? ${subjectBase}`,
        body: `Hello ${name}, it's been a little while since we spoke about ${about}. Are you still looking? We have some new options and offers I'd be glad to share.${sign}`,
      };
    default:
      return {
        subject: subjectBase,
        body: `Hello ${name}, reaching out from ${opts.companyName} regarding ${about}. Is there anything I can help you with?${sign}`,
      };
  }
}
