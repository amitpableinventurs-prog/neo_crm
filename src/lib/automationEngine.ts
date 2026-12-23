/**
 * CRM automation rules: definitions, validation and the pure planner that decides what a rule does
 * to a lead. Shared by the browser (rule editor) and the server (server/automation.ts), so it must
 * not touch the DOM or the database, and its imports need explicit .ts extensions for Node.
 */
import {
  DEFAULT_CRM_TIMEZONE,
  getEarliestPendingFollowUpDueAt,
  getFollowUpTypeLabel,
  parseFollowUpDueMs,
  PRESERVED_DATE_NOTE,
  resolveAllowedFollowUpType,
} from './pipelineAutomation.ts';
import {
  deriveLeadStatusFromStage,
  getExpectedDealValue,
  getLeadTemperature,
  LEAD_TEMPERATURE_META,
  UNASSIGNED_UID,
} from './validation.ts';
import type {
  AutomationAction,
  AutomationActionType,
  AutomationConditions,
  AutomationRecipientMode,
  AutomationRule,
  AutomationTriggerType,
  Company,
  CompanyMember,
  FollowUp,
  FollowUpPriority,
  FollowUpType,
  Lead,
  LeadSource,
  LeadTemperature,
  NotificationType,
} from '../types/crm';

export const MAX_AUTOMATION_ACTIONS_PER_RULE = 5;

export const AUTOMATION_TRIGGERS: ReadonlyArray<{
  id: AutomationTriggerType;
  label: string;
  shortLabel: string;
  description: string;
  mode: 'event' | 'scan';
}> = [
  {
    id: 'lead_created',
    label: 'Lead Created',
    shortLabel: 'Lead Created',
    description: 'Runs automatically whenever a new lead is typed in, imported or captured from an ad or website.',
    mode: 'event',
  },
  {
    id: 'lead_assigned',
    label: 'Lead Assigned',
    shortLabel: 'Lead Assigned',
    description: 'Runs when a person gives a lead an owner, including new leads added with an owner.',
    mode: 'event',
  },
  {
    id: 'stage_changed',
    label: 'Pipeline Stage Changed',
    shortLabel: 'Stage Changed',
    description: 'Runs when an open lead moves into a pipeline stage.',
    mode: 'event',
  },
  {
    id: 'temperature_changed',
    label: 'Lead Temperature Changed',
    shortLabel: 'Temp Changed',
    description: 'Runs when a person marks a lead Hot, Warm, or Cold, including new leads.',
    mode: 'event',
  },
  {
    id: 'lead_stale',
    label: 'Stale Open Lead',
    shortLabel: 'Stale Lead',
    description: 'Checked every 15 minutes: open leads with no update for X days and no follow-up planned.',
    mode: 'scan',
  },
  {
    id: 'followup_overdue',
    label: 'Overdue Follow-up',
    shortLabel: 'Overdue Task',
    description: 'Checked every 15 minutes: pending follow-ups overdue by X hours.',
    mode: 'scan',
  },
];

export const AUTOMATION_ACTION_META: Record<
  AutomationActionType,
  { label: string; description: string }
> = {
  assign_round_robin: {
    label: 'Assign Round-Robin',
    description: 'Give leads without an owner to active sales teammates in turn. Never changes an existing owner.',
  },
  assign_specific: {
    label: 'Assign to Teammate',
    description: 'Give leads without an owner to one active teammate. Never changes an existing owner.',
  },
  set_temperature: {
    label: 'Set Lead Temperature',
    description: 'Update temperature to Hot, Warm, Cold, or Unclassified.',
  },
  move_stage: {
    label: 'Move Pipeline Stage',
    description: 'Move the lead to a specific pipeline stage.',
  },
  create_followup: {
    label: 'Create Follow-up Task',
    description: 'Schedule a task for the owner. Respects opt-outs, dates chosen by people and open tasks.',
  },
  send_notification: {
    label: 'Send In-App Alert',
    description: 'Notify the owner, managers, admins, or a chosen teammate.',
  },
  add_note: {
    label: 'Add Activity Note',
    description: 'Append an automated note to the lead timeline.',
  },
};

export const AUTOMATION_RECIPIENT_LABELS: Record<AutomationRecipientMode, string> = {
  assignee: 'Assigned Owner',
  managers: 'Sales Managers',
  admins: 'Client Admins',
  specific_member: 'Specific Teammate',
};

export const AUTOMATION_TEMPLATE_VARIABLES: ReadonlyArray<{ token: string; label: string }> = [
  { token: '{{leadName}}', label: 'Lead Name' },
  { token: '{{stage}}', label: 'Stage' },
  { token: '{{temperature}}', label: 'Temperature' },
  { token: '{{source}}', label: 'Source' },
  { token: '{{city}}', label: 'City' },
  { token: '{{assigneeName}}', label: 'Assigned Owner' },
];

export const VALID_AUTOMATION_TRIGGERS: ReadonlyArray<AutomationTriggerType> = [
  'lead_created',
  'lead_assigned',
  'stage_changed',
  'temperature_changed',
  'lead_stale',
  'followup_overdue',
];

export const VALID_AUTOMATION_ACTIONS: ReadonlyArray<AutomationActionType> = [
  'assign_specific',
  'assign_round_robin',
  'set_temperature',
  'move_stage',
  'create_followup',
  'send_notification',
  'add_note',
];

export const VALID_AUTOMATION_SOURCES: ReadonlyArray<LeadSource> = [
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

export function createDefaultAutomationConditions(): AutomationConditions {
  return {
    source: 'any',
    city: '',
    stage: '',
    temperature: 'any',
    minDealValue: 0,
    onlyUnassigned: false,
    staleDays: 7,
    overdueHours: 24,
  };
}

export function createDefaultAutomationAction(
  type: AutomationActionType = 'create_followup'
): AutomationAction {
  return {
    type,
    targetUid: '',
    targetName: '',
    teamId: '',
    temperature: 'hot',
    stage: '',
    delayHours: 24,
    followUpType: 'call' as FollowUpType,
    priority: 'medium' as FollowUpPriority,
    recipientMode: 'managers',
    titleTemplate: 'Automation Alert: {{leadName}}',
    noteTemplate: 'Follow up with {{leadName}} ({{source}}).',
  };
}

export function getAutomationTriggerMeta(trigger: AutomationTriggerType) {
  return (
    AUTOMATION_TRIGGERS.find((t) => t.id === trigger) || {
      id: trigger,
      label: trigger,
      shortLabel: trigger,
      description: '',
      mode: 'event' as const,
    }
  );
}

export function sanitizeAutomationConditions(
  raw?: Partial<AutomationConditions> | null
): AutomationConditions {
  const base = createDefaultAutomationConditions();
  if (!raw) return base;

  const source: 'any' | LeadSource =
    raw.source && VALID_AUTOMATION_SOURCES.includes(raw.source as LeadSource)
      ? (raw.source as LeadSource)
      : 'any';
  const validTemps = new Set(['any', 'unclassified', 'cold', 'warm', 'hot']);
  const temperature =
    raw.temperature && validTemps.has(raw.temperature) ? raw.temperature : 'any';

  const minDealRaw = Number(raw.minDealValue);
  const staleRaw = Number(raw.staleDays);
  const overdueRaw = Number(raw.overdueHours);

  return {
    source,
    city: String(raw.city || '').trim().slice(0, 80),
    stage: String(raw.stage || '').trim().slice(0, 60),
    temperature: temperature as 'any' | LeadTemperature,
    minDealValue:
      Number.isFinite(minDealRaw) && minDealRaw >= 0
        ? Math.min(1000000000, Math.round(minDealRaw))
        : 0,
    onlyUnassigned: Boolean(raw.onlyUnassigned),
    staleDays:
      Number.isFinite(staleRaw) && staleRaw >= 1 ? Math.min(180, Math.round(staleRaw)) : 7,
    overdueHours:
      Number.isFinite(overdueRaw) && overdueRaw >= 1 ? Math.min(720, Math.round(overdueRaw)) : 24,
  };
}

export function sanitizeAutomationAction(raw: Partial<AutomationAction>): AutomationAction {
  const base = createDefaultAutomationAction(
    raw.type && VALID_AUTOMATION_ACTIONS.includes(raw.type) ? raw.type : 'add_note'
  );
  const validTemps = new Set(['unclassified', 'cold', 'warm', 'hot']);
  const validFollowUpTypes = new Set([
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
  const validPriorities = new Set(['low', 'medium', 'high']);
  const validRecipients = new Set(['assignee', 'managers', 'admins', 'specific_member']);

  const delayRaw = Number(raw.delayHours);
  return {
    type: base.type,
    targetUid: String(raw.targetUid || '').trim().slice(0, 128),
    targetName: String(raw.targetName || '').trim().slice(0, 100),
    teamId: String(raw.teamId || '').trim().slice(0, 128),
    temperature: (
      raw.temperature && validTemps.has(raw.temperature) ? raw.temperature : 'hot'
    ) as LeadTemperature,
    stage: String(raw.stage || '').trim().slice(0, 60),
    delayHours:
      Number.isFinite(delayRaw) && delayRaw >= 0 ? Math.min(720, Math.round(delayRaw)) : 24,
    followUpType: (
      raw.followUpType && validFollowUpTypes.has(raw.followUpType) ? raw.followUpType : 'call'
    ) as FollowUpType,
    priority: (
      raw.priority && validPriorities.has(raw.priority) ? raw.priority : 'medium'
    ) as FollowUpPriority,
    recipientMode: (
      raw.recipientMode && validRecipients.has(raw.recipientMode)
        ? raw.recipientMode
        : 'managers'
    ) as AutomationRecipientMode,
    titleTemplate: String(raw.titleTemplate || '').trim().slice(0, 140),
    noteTemplate: String(raw.noteTemplate || '').trim().slice(0, 400),
  };
}

export function validateAutomationRuleInput(input: {
  name: string;
  trigger: AutomationTriggerType;
  conditions: AutomationConditions;
  actions: AutomationAction[];
}): string | null {
  const name = input.name.trim();
  if (name.length < 2) {
    return 'Rule name must be at least 2 characters.';
  }
  if (!VALID_AUTOMATION_TRIGGERS.includes(input.trigger)) {
    return 'Please select a valid trigger.';
  }
  if (!Array.isArray(input.actions) || input.actions.length === 0) {
    return 'Add at least one action for this automation rule.';
  }
  if (input.actions.length > MAX_AUTOMATION_ACTIONS_PER_RULE) {
    return `Each rule can have at most ${MAX_AUTOMATION_ACTIONS_PER_RULE} actions.`;
  }

  for (let i = 0; i < input.actions.length; i++) {
    const a = input.actions[i];
    const label = `Action #${i + 1}`;
    if (a.type === 'assign_specific' && !a.targetUid) {
      return `${label}: Please choose a teammate to assign leads to.`;
    }
    if (a.type === 'move_stage' && !a.stage.trim()) {
      return `${label}: Please select a target pipeline stage.`;
    }
    if (a.type === 'send_notification' && a.recipientMode === 'specific_member' && !a.targetUid) {
      return `${label}: Please choose a notification recipient.`;
    }
    if (a.type === 'send_notification' && !a.titleTemplate.trim()) {
      return `${label}: Notification title is required.`;
    }
    if (a.type === 'add_note' && !a.noteTemplate.trim()) {
      return `${label}: Activity note text is required.`;
    }
  }

  return null;
}

export function renderAutomationTemplate(
  template: string,
  lead: Pick<Lead, 'fullName' | 'stage' | 'source' | 'city' | 'assignedToName' | 'lead_temperature' | 'temperature'>,
  maxLength = 400
): string {
  const temp = getLeadTemperature(lead);
  const replacements: Record<string, string> = {
    '{{leadName}}': lead.fullName || 'Lead',
    '{{stage}}': lead.stage || 'New',
    '{{temperature}}': LEAD_TEMPERATURE_META[temp].label,
    '{{source}}': lead.source || 'Direct',
    '{{city}}': lead.city || '—',
    '{{assigneeName}}': lead.assignedToName || 'Unassigned',
  };

  let out = String(template || '');
  for (const [token, val] of Object.entries(replacements)) {
    out = out.split(token).join(val);
  }
  return out.trim().slice(0, maxLength);
}

export function summarizeAutomationConditions(cond: AutomationConditions, trigger: AutomationTriggerType): string {
  const parts: string[] = [];
  if (trigger === 'lead_stale') {
    parts.push(`Inactive ≥ ${cond.staleDays}d`);
  } else if (trigger === 'followup_overdue') {
    parts.push(`Overdue ≥ ${cond.overdueHours}h`);
  }
  if (cond.source && cond.source !== 'any') parts.push(`Source: ${cond.source}`);
  if (cond.temperature && cond.temperature !== 'any') {
    parts.push(`Temp: ${LEAD_TEMPERATURE_META[cond.temperature].label}`);
  }
  if (cond.stage) parts.push(`Stage: ${cond.stage}`);
  if (cond.city) parts.push(`City contains "${cond.city}"`);
  if (cond.minDealValue > 0) parts.push(`Value ≥ ${cond.minDealValue.toLocaleString('en-IN')}`);
  if (cond.onlyUnassigned) parts.push('Unassigned only');

  return parts.length > 0 ? parts.join(' · ') : 'All matching records';
}

export function summarizeAutomationAction(action: AutomationAction): string {
  switch (action.type) {
    case 'assign_round_robin':
      return action.teamId ? 'Round-robin assign (team)' : 'Round-robin assign';
    case 'assign_specific':
      return `Assign to ${action.targetName || 'teammate'}`;
    case 'set_temperature':
      return `Set ${LEAD_TEMPERATURE_META[action.temperature].label}`;
    case 'move_stage':
      return `Move to "${action.stage || 'stage'}"`;
    case 'create_followup':
      return `Create ${action.followUpType.replace(/_/g, ' ')} (+${action.delayHours}h, ${action.priority})`;
    case 'send_notification':
      return `Notify ${
        action.recipientMode === 'specific_member'
          ? action.targetName || 'teammate'
          : AUTOMATION_RECIPIENT_LABELS[action.recipientMode]
      }`;
    case 'add_note':
      return 'Add timeline note';
    default:
      return action.type;
  }
}

export function matchesAutomationConditions(
  rule: Pick<AutomationRule, 'enabled' | 'trigger' | 'conditions'>,
  lead: Lead
): boolean {
  if (!rule.enabled) return false;
  if (lead.isArchived || lead.status !== 'open') return false;

  const cond = rule.conditions;
  if (cond.source !== 'any' && lead.source !== cond.source) {
    return false;
  }

  if (cond.temperature !== 'any' && getLeadTemperature(lead) !== cond.temperature) {
    return false;
  }

  if (cond.stage && lead.stage.trim().toLowerCase() !== cond.stage.trim().toLowerCase()) {
    return false;
  }

  if (cond.city) {
    const leadCity = (lead.city || '').toLowerCase();
    if (!leadCity.includes(cond.city.trim().toLowerCase())) {
      return false;
    }
  }

  if (cond.minDealValue > 0 && getExpectedDealValue(lead) < cond.minDealValue) {
    return false;
  }

  if (cond.onlyUnassigned) {
    const isUnassigned = !lead.assignedToUid || lead.assignedToUid === UNASSIGNED_UID;
    if (!isUnassigned) return false;
  }

  return true;
}

export function getEligibleRoundRobinMembers(
  members: CompanyMember[],
  teamId?: string
): CompanyMember[] {
  const active = members.filter((m) => m.status === 'active' && Boolean(m.uid));
  const filteredByTeam = teamId
    ? active.filter((m) => m.teamId === teamId)
    : active;
  const salesReps = filteredByTeam.filter(
    (m) => m.role === 'sales_executive' || m.role === 'sales_manager'
  );
  const pool = salesReps.length > 0 ? salesReps : filteredByTeam;
  return [...pool].sort((a, b) => a.uid.localeCompare(b.uid));
}

/** Next teammate after the last one served; still fair when that teammate has since left. */
export function selectRoundRobinMember(
  members: CompanyMember[],
  lastAssignedUid: string,
  teamId?: string
): CompanyMember | null {
  const pool = getEligibleRoundRobinMembers(members, teamId);
  if (pool.length === 0) return null;
  return pool.find((m) => m.uid.localeCompare(lastAssignedUid) > 0) || pool[0];
}

export function getLeadLastActivityMs(lead: Lead, timezone: string): number {
  const candidates: number[] = [];
  if (lead.lastContactedAt) {
    const ms = parseFollowUpDueMs(lead.lastContactedAt, timezone);
    if (ms !== null) candidates.push(ms);
  }
  const tsToMs = (val: Lead['updatedAt']): number | null => {
    if (!val) return null;
    if ((val as unknown) instanceof Date) return (val as unknown as Date).getTime();
    if (typeof val === 'object' && 'toMillis' in val && typeof val.toMillis === 'function') {
      return val.toMillis();
    }
    if (typeof val === 'string') {
      const ms = Date.parse(val);
      return Number.isNaN(ms) ? null : ms;
    }
    return null;
  };
  const updatedMs = tsToMs(lead.updatedAt);
  const createdMs = tsToMs(lead.createdAt);
  if (updatedMs !== null) candidates.push(updatedMs);
  if (createdMs !== null) candidates.push(createdMs);
  return candidates.length > 0 ? Math.max(...candidates) : 0;
}

export function findStaleLeadCandidates(params: {
  rule: AutomationRule;
  leads: Lead[];
  nowMs?: number;
  timezone?: string;
}): Lead[] {
  const { rule, leads, nowMs = Date.now(), timezone = DEFAULT_CRM_TIMEZONE } = params;
  if (!rule.enabled || rule.trigger !== 'lead_stale') return [];
  const staleMs = Math.max(1, rule.conditions.staleDays) * 24 * 60 * 60 * 1000;

  return leads.filter((lead) => {
    if (lead.status !== 'open' || lead.isArchived) return false;
    if (!matchesAutomationConditions(rule, lead)) return false;
    const nextMs = parseFollowUpDueMs(lead.nextFollowUpAt, timezone);
    if (nextMs !== null && nextMs > nowMs) return false; // Someone already plans to contact them.
    const lastMs = getLeadLastActivityMs(lead, timezone);
    if (lastMs <= 0) return false;
    return nowMs - lastMs >= staleMs;
  });
}

export function findOverdueFollowUpCandidates(params: {
  rule: AutomationRule;
  leads: Lead[];
  followUps: FollowUp[];
  nowMs?: number;
  timezone?: string;
}): Array<{ lead: Lead; followUp: FollowUp; overdueHours: number }> {
  const { rule, leads, followUps, nowMs = Date.now(), timezone = DEFAULT_CRM_TIMEZONE } = params;
  if (!rule.enabled || rule.trigger !== 'followup_overdue') return [];

  const minOverdueMs = Math.max(1, rule.conditions.overdueHours) * 60 * 60 * 1000;
  const leadById = new Map(leads.map((l) => [l.id, l]));
  const seenLeadIds = new Set<string>();
  const matches: Array<{ lead: Lead; followUp: FollowUp; overdueHours: number }> = [];

  for (const fu of followUps) {
    if (fu.status !== 'pending') continue;
    const lead = leadById.get(fu.leadId);
    if (!lead || lead.status !== 'open' || lead.isArchived) continue;
    if (seenLeadIds.has(lead.id)) continue;
    if (!matchesAutomationConditions(rule, lead)) continue;

    const dueMs = parseFollowUpDueMs(fu.dueAt, timezone);
    if (dueMs === null) continue;
    const diffMs = nowMs - dueMs;
    if (diffMs >= minOverdueMs) {
      seenLeadIds.add(lead.id);
      matches.push({
        lead,
        followUp: fu,
        overdueHours: Math.max(1, Math.round(diffMs / 3600000)),
      });
    }
  }

  return matches;
}

export interface AutomationRuleTemplate {
  id: string;
  name: string;
  description: string;
  category: 'Routing' | 'Follow-ups' | 'Alerts' | 'Pipeline';
  trigger: AutomationTriggerType;
  conditions: AutomationConditions;
  actions: AutomationAction[];
}

export function getAutomationTemplates(pipelineStages: string[]): AutomationRuleTemplate[] {
  const firstStage = pipelineStages[0] || 'New Lead';
  const qualifiedStage =
    pipelineStages.find((s) => /qualif|contact|follow/i.test(s)) || pipelineStages[1] || firstStage;

  return [
    {
      id: 'tpl_round_robin_unassigned',
      name: 'Auto-assign new unassigned leads',
      description:
        'Fairly rotates every newly created unassigned lead across active sales teammates and schedules a call within 24 hours. The new owner is alerted.',
      category: 'Routing',
      trigger: 'lead_created',
      conditions: {
        ...createDefaultAutomationConditions(),
        onlyUnassigned: true,
      },
      actions: [
        {
          ...createDefaultAutomationAction('assign_round_robin'),
        },
        {
          ...createDefaultAutomationAction('create_followup'),
          noteTemplate: 'First call for new {{source}} lead {{leadName}}.',
        },
      ],
    },
    {
      id: 'tpl_hot_lead_escalation',
      name: 'Escalate Hot leads immediately',
      description:
        'Creates a high-priority call follow-up within 2 hours and notifies sales managers whenever a lead turns Hot.',
      category: 'Alerts',
      trigger: 'temperature_changed',
      conditions: {
        ...createDefaultAutomationConditions(),
        temperature: 'hot',
      },
      actions: [
        {
          ...createDefaultAutomationAction('create_followup'),
          delayHours: 2,
          followUpType: 'call',
          priority: 'high',
          noteTemplate: 'Urgent Hot lead call for {{leadName}} ({{source}}).',
        },
        {
          ...createDefaultAutomationAction('send_notification'),
          recipientMode: 'managers',
          priority: 'high',
          titleTemplate: 'Hot Lead Alert: {{leadName}}',
          noteTemplate: '{{leadName}} was marked Hot (assigned to {{assigneeName}}).',
        },
      ],
    },
    {
      id: 'tpl_website_welcome_followup',
      name: 'Quick WhatsApp follow-up for Website leads',
      description:
        'Schedules a WhatsApp outreach task 1 hour after a Website inquiry arrives (respects opt-outs).',
      category: 'Follow-ups',
      trigger: 'lead_created',
      conditions: {
        ...createDefaultAutomationConditions(),
        source: 'Website',
      },
      actions: [
        {
          ...createDefaultAutomationAction('create_followup'),
          delayHours: 1,
          followUpType: 'whatsapp',
          priority: 'high',
          noteTemplate: 'Send welcome message on WhatsApp to {{leadName}} regarding their inquiry.',
        },
      ],
    },
    {
      id: 'tpl_high_value_priority',
      name: 'Fast-track high-value leads (≥ ₹50,000)',
      description:
        'Marks high-value new inquiries as Hot, moves them to the next stage, and notifies admins.',
      category: 'Pipeline',
      trigger: 'lead_created',
      conditions: {
        ...createDefaultAutomationConditions(),
        minDealValue: 50000,
      },
      actions: [
        {
          ...createDefaultAutomationAction('set_temperature'),
          temperature: 'hot',
        },
        {
          ...createDefaultAutomationAction('move_stage'),
          stage: qualifiedStage,
        },
        {
          ...createDefaultAutomationAction('send_notification'),
          recipientMode: 'admins',
          priority: 'high',
          titleTemplate: 'High-Value Lead: {{leadName}}',
          noteTemplate: 'Deal meets ≥ ₹50,000 threshold. Source: {{source}}.',
        },
      ],
    },
    {
      id: 'tpl_stale_lead_reengage',
      name: 'Re-engage stale open leads (7 days)',
      description:
        'Finds open leads with no update for 7+ days, schedules a check-in call, and logs a note.',
      category: 'Follow-ups',
      trigger: 'lead_stale',
      conditions: {
        ...createDefaultAutomationConditions(),
        staleDays: 7,
      },
      actions: [
        {
          ...createDefaultAutomationAction('create_followup'),
          delayHours: 4,
          followUpType: 'call',
          priority: 'medium',
          noteTemplate: 'Re-engagement call for stale lead {{leadName}} (no recent activity).',
        },
        {
          ...createDefaultAutomationAction('add_note'),
          noteTemplate: 'Flagged by stale lead automation after 7 days without contact.',
        },
      ],
    },
    {
      id: 'tpl_overdue_hot_alert',
      name: 'Escalate overdue Hot follow-ups (24h+)',
      description:
        'Alerts sales managers when a Hot lead has an overdue follow-up pending for more than 24 hours.',
      category: 'Alerts',
      trigger: 'followup_overdue',
      conditions: {
        ...createDefaultAutomationConditions(),
        temperature: 'hot',
        overdueHours: 24,
      },
      actions: [
        {
          ...createDefaultAutomationAction('send_notification'),
          recipientMode: 'managers',
          priority: 'high',
          titleTemplate: 'Overdue Hot Follow-up: {{leadName}}',
          noteTemplate: 'Pending follow-up with {{assigneeName}} is overdue by 24+ hours.',
        },
      ],
    },
  ];
}

// ============================================================================
// Stored rule validation (server, on every write)
// ============================================================================

const RULE_KEYS = [
  'id', 'companyId', 'name', 'description', 'enabled', 'trigger', 'conditions', 'actions', 'runCount',
  'lastRunAtIso', 'lastRunSummary', 'createdByUid', 'createdByName', 'createdAt', 'updatedAt',
];

function sameFlatObject(a: unknown, b: object): boolean {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(y);
  return Object.keys(x).length === keys.length && keys.every((k) => x[k] === y[k]);
}

/** Returns null when `data` is a well-formed rule document, otherwise a short reason. */
export function automationRuleProblem(data: Record<string, unknown>): string | null {
  const keys = Object.keys(data);
  if (keys.length !== RULE_KEYS.length || !RULE_KEYS.every((k) => k in data)) return 'automation rule has missing or unknown fields';
  const text = (k: string, max: number) => typeof data[k] === 'string' && (data[k] as string).length <= max;
  if (!text('name', 100) || !text('description', 300) || !text('lastRunAtIso', 40) || !text('lastRunSummary', 240)) return 'automation rule text is invalid';
  if (!text('createdByUid', 128) || !text('createdByName', 100)) return 'automation rule author is invalid';
  if (typeof data.enabled !== 'boolean' || !Number.isInteger(data.runCount) || (data.runCount as number) < 0) return 'automation rule state is invalid';
  if (!(data.createdAt instanceof Date) || !(data.updatedAt instanceof Date)) return 'automation rule timestamps are invalid';
  if (!sameFlatObject(data.conditions, sanitizeAutomationConditions(data.conditions as AutomationConditions))) return 'automation rule conditions are invalid';
  if (!Array.isArray(data.actions) || !data.actions.every((a) => a && sameFlatObject(a, sanitizeAutomationAction(a)))) return 'automation rule actions are invalid';
  return validateAutomationRuleInput(data as unknown as AutomationRule);
}

// ============================================================================
// Planner: what one rule does to one lead
// ============================================================================

export interface PlannedAlert {
  recipientUid: string;
  type: NotificationType;
  priority: FollowUpPriority;
  title: string;
  message: string;
}

export interface AutomationPlan {
  lead: Lead;
  leadPatch: Record<string, unknown>;
  newFollowUp: { dueAt: string; type: FollowUpType; priority: FollowUpPriority; note: string; isCustomerAgreed: boolean } | null;
  /** An untouched auto-created task that is brought forward instead of adding a second one. */
  movedFollowUp: { id: string; dueAt: string; type: FollowUpType; priority: FollowUpPriority; note: string } | null;
  cancelledFollowUpIds: string[];
  alerts: PlannedAlert[];
  notes: string[];
  /** Round-robin cursors to store: team id ('' = whole company) -> teammate just served. */
  cursors: Map<string, string>;
  applied: string[];
  skipped: string[];
}

const toMs = (v: unknown): number =>
  v instanceof Date ? v.getTime() : v && typeof v === 'object' && 'toMillis' in v ? (v as { toMillis(): number }).toMillis() : NaN;

/** True for a default task the CRM scheduled by itself and nobody has edited since. */
function isUntouchedAutoTask(f: FollowUp): boolean {
  return Boolean(f.autoGenerated) && !f.isCustomerAgreed && f.note !== PRESERVED_DATE_NOTE && toMs(f.createdAt) === toMs(f.updatedAt);
}

export function planAutomationRun(params: {
  rule: AutomationRule;
  lead: Lead;
  company: Company;
  members: CompanyMember[];
  /** Pending follow-ups of this lead. */
  followUps: FollowUp[];
  /** Round-robin cursors by team id ('' = whole company). */
  cursors: Map<string, string>;
  /** Teammates the app itself has just alerted about this same event. */
  alreadyAlertedUids?: Set<string>;
  now: Date;
}): AutomationPlan {
  const { rule, company, members, now } = params;
  const timezone = company.timezone || DEFAULT_CRM_TIMEZONE;
  const lead: Lead = { ...params.lead };
  const pending = params.followUps.filter((f) => f.leadId === lead.id && f.status === 'pending');
  const active = members.filter((m) => m.status === 'active' && Boolean(m.uid));
  const plan: AutomationPlan = {
    lead, leadPatch: {}, newFollowUp: null, movedFollowUp: null, cancelledFollowUpIds: [],
    alerts: [], notes: [], cursors: new Map(), applied: [], skipped: [],
  };
  const patch = (fields: Partial<Lead>) => {
    Object.assign(lead, fields);
    Object.assign(plan.leadPatch, fields);
  };
  const hasOwner = () => Boolean(lead.assignedToUid) && lead.assignedToUid !== UNASSIGNED_UID;
  let assignedByRule = false;

  // Lead changes first, so tasks, alerts and notes below describe the final lead.
  for (const action of rule.actions) {
    if (action.type === 'assign_round_robin' || action.type === 'assign_specific') {
      if (hasOwner()) {
        plan.skipped.push('Lead already has an owner.');
        continue;
      }
      const member =
        action.type === 'assign_specific'
          ? active.find((m) => m.uid === action.targetUid)
          : selectRoundRobinMember(active, params.cursors.get(action.teamId) || '', action.teamId);
      if (!member) {
        plan.skipped.push(action.type === 'assign_specific' ? 'Chosen teammate is not active.' : 'No active teammate for round-robin.');
        continue;
      }
      if (action.type === 'assign_round_robin') plan.cursors.set(action.teamId, member.uid);
      patch({ assignedToUid: member.uid, assignedToName: (member.displayName || member.email || 'Sales Rep').slice(0, 100) });
      assignedByRule = true;
      plan.applied.push(`Assigned to ${lead.assignedToName}`);
    } else if (action.type === 'set_temperature') {
      if (getLeadTemperature(lead) === action.temperature) {
        plan.skipped.push(`Already ${LEAD_TEMPERATURE_META[action.temperature].label}.`);
        continue;
      }
      patch({ lead_temperature: action.temperature, temperature: action.temperature });
      plan.applied.push(`Marked ${LEAD_TEMPERATURE_META[action.temperature].label}`);
    } else if (action.type === 'move_stage') {
      const stage = (company.pipelineStages || []).find((s) => s.toLowerCase() === action.stage.toLowerCase());
      if (!stage) {
        plan.skipped.push(`Stage "${action.stage}" is not in the pipeline.`);
        continue;
      }
      if (lead.stage === stage) {
        plan.skipped.push(`Already in "${stage}".`);
        continue;
      }
      patch({ stage, status: deriveLeadStatusFromStage(stage, lead.status) });
      plan.applied.push(`Moved to "${stage}"`);
    }
  }

  // Same closing steps as a manual move to Converted or Lost.
  if (lead.status !== 'open') {
    if (lead.status === 'won' && !(Number(lead.convertedDealValue) > 0) && getExpectedDealValue(lead) > 0) {
      patch({ convertedDealValue: getExpectedDealValue(lead) });
    }
    patch({ nextFollowUpAt: '' });
    plan.cancelledFollowUpIds = pending.map((f) => f.id);
  }

  const planFollowUp = (action: AutomationAction) => {
    if (lead.status !== 'open') return void plan.skipped.push('No follow-up: lead is closed.');
    if (!hasOwner()) return void plan.skipped.push('No follow-up: lead has no owner.');
    const channel = resolveAllowedFollowUpType(lead, action.followUpType);
    if (!channel.allowed) return void plan.skipped.push(channel.reason || 'Customer opted out.');
    if (plan.newFollowUp || plan.movedFollowUp) return void plan.skipped.push('This rule already scheduled a follow-up.');

    const note = renderAutomationTemplate(action.noteTemplate || 'Follow up with {{leadName}}.', lead, 500);
    const dueMs = now.getTime() + action.delayHours * 3600000;
    const task = { dueAt: new Date(dueMs).toISOString(), type: channel.type, priority: action.priority, note };
    const label = getFollowUpTypeLabel(channel.type);

    if (pending.length > 0) {
      const only = pending.length === 1 ? pending[0] : null;
      const currentMs = only ? parseFollowUpDueMs(only.dueAt, timezone) : null;
      if (!only || !isUntouchedAutoTask(only) || currentMs === null || currentMs <= dueMs) {
        return void plan.skipped.push('An open follow-up already exists.');
      }
      plan.movedFollowUp = { id: only.id, ...task };
      patch({ nextFollowUpAt: task.dueAt });
      return void plan.applied.push(`Brought follow-up forward (${label})`);
    }

    // A future date typed on the lead by a person wins over the rule's delay.
    const chosenMs = parseFollowUpDueMs(lead.nextFollowUpAt, timezone);
    if (chosenMs !== null && chosenMs > now.getTime()) task.dueAt = new Date(chosenMs).toISOString();
    plan.newFollowUp = { ...task, isCustomerAgreed: Boolean(lead.followUpDateAgreed) && chosenMs !== null && chosenMs > now.getTime() };
    patch({ nextFollowUpAt: getEarliestPendingFollowUpDueAt(lead.id, [{ ...task, leadId: lead.id, status: 'pending' } as FollowUp], timezone) });
    plan.applied.push(`Scheduled ${label}`);
  };

  const alertsBySpecificRule = new Set<string>();
  const planAlert = (action: AutomationAction) => {
    const byRole = (role: CompanyMember['role']) => active.filter((m) => m.role === role).map((m) => m.uid);
    let uids: string[];
    if (action.recipientMode === 'assignee') uids = active.filter((m) => m.uid === lead.assignedToUid).map((m) => m.uid);
    else if (action.recipientMode === 'admins') uids = byRole('client_admin');
    else if (action.recipientMode === 'managers') {
      uids = byRole('sales_manager');
      if (uids.length === 0) uids = byRole('client_admin');
    } else uids = active.filter((m) => m.uid === action.targetUid).map((m) => m.uid);
    if (uids.length === 0) return void plan.skipped.push('No active person to alert.');

    const fresh = uids.filter((uid) => !params.alreadyAlertedUids?.has(uid));
    if (fresh.length === 0) return void plan.skipped.push('Already alerted about this lead.');
    const title = renderAutomationTemplate(action.titleTemplate, lead, 140);
    const message = renderAutomationTemplate(action.noteTemplate || `Rule "${rule.name}" matched {{leadName}}.`, lead, 500);
    for (const recipientUid of fresh) {
      alertsBySpecificRule.add(recipientUid);
      plan.alerts.push({
        recipientUid,
        type: 'automation_alert',
        priority: action.priority,
        title: title.length >= 2 ? title : 'Automation Alert',
        message: message.length >= 2 ? message : `Rule "${rule.name}" matched.`,
      });
    }
    plan.applied.push(`Alerted ${fresh.length} teammate${fresh.length === 1 ? '' : 's'}`);
  };

  for (const action of rule.actions) {
    if (action.type === 'create_followup') planFollowUp(action);
    else if (action.type === 'send_notification') planAlert(action);
    else if (action.type === 'add_note') {
      const note = renderAutomationTemplate(action.noteTemplate, lead, 400);
      if (note.length < 2) plan.skipped.push('Note was empty.');
      else {
        plan.notes.push(note);
        plan.applied.push('Added note');
      }
    }
  }

  // Like a manual assignment, a new owner is always told.
  if (assignedByRule && !alertsBySpecificRule.has(lead.assignedToUid)) {
    const hot = getLeadTemperature(lead) === 'hot';
    plan.alerts.push({
      recipientUid: lead.assignedToUid,
      type: hot ? 'hot_lead_priority' : 'lead_assigned',
      priority: hot ? 'high' : 'medium',
      title: `Lead Assigned: ${lead.fullName}`.slice(0, 140),
      message: `"${lead.fullName}" (${lead.stage}) was assigned to you by automation.`,
    });
  }
  return plan;
}
