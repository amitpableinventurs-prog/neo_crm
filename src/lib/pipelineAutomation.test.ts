import { describe, expect, it } from 'vitest';
import {
  buildWorkspaceNotifications,
  checkFollowUpChannelPermission,
  classifyFollowUpTab,
  computeSuggestedFollowUpForTemperature,
  findDuplicateOpenFollowUp,
  getCompanyAutomationIntervals,
  getEarliestPendingFollowUpDueAt,
  getLeadOptOutNotices,
  getPendingFollowUpsToCloseOnTerminalLead,
  isOverdueHotFollowUp,
  isOverdueHotLead,
  normalizeDueAtToIsoUtc,
  planAssignmentFollowUp,
  planTemperatureChangeAutomation,
  PRIMARY_FOLLOW_UP_TYPES,
  resolveAllowedFollowUpType,
  toDateTimeLocalInputValue,
} from './pipelineAutomation';
import { UNASSIGNED_UID } from './leadImportExport';
import { deriveLeadStatusFromStage } from './validation';
import type { FollowUp, InAppNotification, Lead } from '../types/crm';

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead_1',
    companyId: 'comp_apex_motors',
    fullName: 'Rajeshwar Chitale',
    companyOrOrg: 'Chitale Precision',
    email: 'rajeshwar@chitale.in',
    phone: '+91 98220 61409',
    city: 'Pune',
    productInterest: 'Hybrid SUV ZX',
    source: 'Walk-in',
    stage: 'Interested',
    lead_temperature: 'warm',
    temperature: 'warm',
    expectedDealValue: 2450000,
    dealValueInr: 2450000,
    assignedToUid: 'uid_exec_1',
    assignedToName: 'Ananya Patil',
    nextFollowUpAt: '',
    notesSummary: 'Requested test drive quote',
    status: 'open',
    isArchived: false,
    createdByUid: 'uid_admin',
    ...overrides,
  };
}

function makeFollowUp(overrides: Partial<FollowUp> = {}): FollowUp {
  return {
    id: 'fu_1',
    companyId: 'comp_apex_motors',
    leadId: 'lead_1',
    leadName: 'Rajeshwar Chitale',
    assignedToUid: 'uid_exec_1',
    assignedToName: 'Ananya Patil',
    dueAt: '2026-07-15T10:30:00.000Z',
    type: 'call',
    priority: 'medium',
    note: 'Confirm financing options',
    status: 'pending',
    leadTemperature: 'warm',
    createdByUid: 'uid_admin',
    ...overrides,
  };
}

describe('Neonage CRM — Stage 6 Visual Pipeline & Lightweight Follow-Up Automation', () => {
  it('supports all 7 required follow-up types and derives terminal lead statuses cleanly', () => {
    expect(PRIMARY_FOLLOW_UP_TYPES).toEqual([
      'call',
      'whatsapp',
      'email',
      'meeting',
      'demo',
      'test_drive',
      'general_followup',
    ]);

    expect(deriveLeadStatusFromStage('Converted')).toBe('won');
    expect(deriveLeadStatusFromStage('Closed Won')).toBe('won');
    expect(deriveLeadStatusFromStage('Lost')).toBe('lost');
    expect(deriveLeadStatusFromStage('Closed Lost')).toBe('lost');
    expect(deriveLeadStatusFromStage('Negotiation')).toBe('open');
    expect(deriveLeadStatusFromStage('Demo or Test Drive Scheduled')).toBe('open');
  });

  it('normalizes Asia/Kolkata local datetimes to canonical ISO UTC and buckets Today/Upcoming/Overdue/Completed accurately', () => {
    // 2026-07-15 14:00 IST == 2026-07-15T08:30:00.000Z
    const isoUtc = normalizeDueAtToIsoUtc('2026-07-15T14:00', 'Asia/Kolkata');
    expect(isoUtc).toBe('2026-07-15T08:30:00.000Z');
    expect(toDateTimeLocalInputValue(isoUtc, 'Asia/Kolkata')).toBe('2026-07-15T14:00');

    // Current time: 2026-07-15 22:00 IST (16:30 UTC)
    const now = new Date('2026-07-15T16:30:00.000Z');

    // 23:30 IST same day -> Today (18:00 UTC)
    expect(
      classifyFollowUpTab(
        { status: 'pending', dueAt: '2026-07-15T18:00:00.000Z' },
        now,
        'Asia/Kolkata'
      )
    ).toBe('today');

    // 00:30 IST next day (19:00 UTC on 2026-07-15) -> Upcoming in IST even though UTC date is still July 15
    expect(
      classifyFollowUpTab(
        { status: 'pending', dueAt: '2026-07-15T19:00:00.000Z' },
        now,
        'Asia/Kolkata'
      )
    ).toBe('upcoming');

    // 21:00 IST same day (15:30 UTC) -> Overdue
    expect(
      classifyFollowUpTab(
        { status: 'pending', dueAt: '2026-07-15T15:30:00.000Z' },
        now,
        'Asia/Kolkata'
      )
    ).toBe('overdue');

    // Completed or cancelled -> Completed
    expect(
      classifyFollowUpTab(
        { status: 'completed', dueAt: '2026-07-15T15:30:00.000Z' },
        now,
        'Asia/Kolkata'
      )
    ).toBe('completed');
    expect(
      classifyFollowUpTab(
        { status: 'cancelled', dueAt: '2026-07-15T15:30:00.000Z' },
        now,
        'Asia/Kolkata'
      )
    ).toBe('completed');
  });

  it('auto-creates a follow-up on lead assignment when none exists, skips duplicates, and respects customer-agreed dates', () => {
    const now = new Date('2026-07-15T06:00:00.000Z');
    const lead = makeLead({ lead_temperature: 'hot', temperature: 'hot' });

    // No open tasks -> creates high-priority Hot task within 24h
    const created = planAssignmentFollowUp({
      lead,
      existingFollowUps: [],
      company: { timezone: 'Asia/Kolkata' },
      now,
    });
    expect(created.shouldCreate).toBe(true);
    expect(created.task?.priority).toBe('high');
    expect(created.task?.dueAt).toBe('2026-07-16T06:00:00.000Z');
    expect(created.task?.autoGenerated).toBe(true);

    // Existing open task -> skips to prevent duplicates
    const skippedDuplicate = planAssignmentFollowUp({
      lead,
      existingFollowUps: [makeFollowUp({ leadId: lead.id, status: 'pending' })],
      company: { timezone: 'Asia/Kolkata' },
      now,
    });
    expect(skippedDuplicate.shouldCreate).toBe(false);
    expect(skippedDuplicate.skipReason).toContain('already exists');

    // Customer-agreed follow-up date is preserved on assignment
    const agreedLead = makeLead({
      lead_temperature: 'hot',
      temperature: 'hot',
      nextFollowUpAt: '2026-07-22T09:00:00.000Z',
      followUpDateAgreed: true,
    });
    const preserved = planAssignmentFollowUp({
      lead: agreedLead,
      existingFollowUps: [],
      company: { timezone: 'Asia/Kolkata' },
      now,
    });
    expect(preserved.shouldCreate).toBe(true);
    expect(preserved.task?.dueAt).toBe('2026-07-22T09:00:00.000Z');
    expect(preserved.task?.isCustomerAgreed).toBe(true);

    // Unassigned or closed leads never get auto follow-ups
    expect(
      planAssignmentFollowUp({
        lead: makeLead({ assignedToUid: UNASSIGNED_UID, assignedToName: 'Unassigned' }),
        existingFollowUps: [],
        now,
      }).shouldCreate
    ).toBe(false);
    expect(
      planAssignmentFollowUp({
        lead: makeLead({ status: 'won' }),
        existingFollowUps: [],
        now,
      }).shouldCreate
    ).toBe(false);
  });

  it('computes temperature-based follow-up schedules (Hot 24h, Warm 3d, Cold 7d) and honors Client Admin custom intervals', () => {
    const now = new Date('2026-07-15T06:00:00.000Z');

    const hotDefault = computeSuggestedFollowUpForTemperature('hot', null, now);
    expect(hotDefault.dueAtIso).toBe('2026-07-16T06:00:00.000Z');
    expect(hotDefault.priority).toBe('high');

    const warmDefault = computeSuggestedFollowUpForTemperature('warm', null, now);
    expect(warmDefault.dueAtIso).toBe('2026-07-18T06:00:00.000Z');
    expect(warmDefault.priority).toBe('medium');

    const coldDefault = computeSuggestedFollowUpForTemperature('cold', null, now);
    expect(coldDefault.dueAtIso).toBe('2026-07-22T06:00:00.000Z');
    expect(coldDefault.priority).toBe('low');

    // Custom company settings
    const customCompany = {
      hotFollowUpHours: 12,
      warmFollowUpDays: 2,
      coldFollowUpDays: 10,
    };
    expect(getCompanyAutomationIntervals(customCompany)).toEqual(customCompany);
    expect(computeSuggestedFollowUpForTemperature('hot', customCompany, now).dueAtIso).toBe(
      '2026-07-15T18:00:00.000Z'
    );
    expect(computeSuggestedFollowUpForTemperature('warm', customCompany, now).dueAtIso).toBe(
      '2026-07-17T06:00:00.000Z'
    );
    expect(computeSuggestedFollowUpForTemperature('cold', customCompany, now).dueAtIso).toBe(
      '2026-07-25T06:00:00.000Z'
    );
  });

  it('escalates existing open follow-up to high priority on Hot marking without overwriting customer-agreed dates', () => {
    const now = new Date('2026-07-15T06:00:00.000Z');
    const lead = makeLead({
      lead_temperature: 'warm',
      temperature: 'warm',
      nextFollowUpAt: '2026-07-20T10:00:00.000Z',
      followUpDateAgreed: true,
    });
    const agreedTask = makeFollowUp({
      id: 'fu_agreed',
      leadId: lead.id,
      dueAt: '2026-07-20T10:00:00.000Z',
      priority: 'medium',
      isCustomerAgreed: true,
      leadTemperature: 'warm',
    });

    const plan = planTemperatureChangeAutomation({
      lead,
      nextTemperature: 'hot',
      existingFollowUps: [agreedTask],
      company: { timezone: 'Asia/Kolkata' },
      now,
    });

    expect(plan.shouldCreateTask).toBe(false);
    expect(plan.preservedCustomerAgreedDate).toBe(true);
    expect(plan.notifyHotLead).toBe(true);
    expect(plan.taskToEscalate).toEqual({
      followUpId: 'fu_agreed',
      nextPriority: 'high',
      leadTemperature: 'hot',
    });

    // When no open task exists but lead has customer-agreed nextFollowUpAt, task respects the agreed date
    const planNoTask = planTemperatureChangeAutomation({
      lead,
      nextTemperature: 'hot',
      existingFollowUps: [],
      company: { timezone: 'Asia/Kolkata' },
      now,
    });
    expect(planNoTask.shouldCreateTask).toBe(true);
    expect(planNoTask.preservedCustomerAgreedDate).toBe(true);
    expect(planNoTask.taskToCreate?.dueAt).toBe('2026-07-20T10:00:00.000Z');
    expect(planNoTask.taskToCreate?.priority).toBe('high');
  });

  it('enforces customer communication preferences and opt-outs across manual and automated follow-ups', () => {
    const dncLead = makeLead({ doNotContact: true });
    expect(checkFollowUpChannelPermission(dncLead, 'call').allowed).toBe(false);
    expect(resolveAllowedFollowUpType(dncLead).allowed).toBe(false);
    expect(getLeadOptOutNotices(dncLead)).toEqual(['Do Not Contact (Full Opt-Out)']);
    expect(
      planAssignmentFollowUp({ lead: dncLead, existingFollowUps: [] }).shouldCreate
    ).toBe(false);

    const noCallPreferWhatsApp = makeLead({
      optOutCall: true,
      preferredChannel: 'whatsapp',
    });
    expect(checkFollowUpChannelPermission(noCallPreferWhatsApp, 'call').allowed).toBe(false);
    expect(checkFollowUpChannelPermission(noCallPreferWhatsApp, 'whatsapp').allowed).toBe(true);
    expect(resolveAllowedFollowUpType(noCallPreferWhatsApp, 'call')).toEqual({
      allowed: true,
      type: 'whatsapp',
    });

    const autoPlan = planAssignmentFollowUp({
      lead: noCallPreferWhatsApp,
      existingFollowUps: [],
    });
    expect(autoPlan.shouldCreate).toBe(true);
    expect(autoPlan.task?.type).toBe('whatsapp');
  });

  it('detects duplicate open follow-ups, closes pending tasks on Converted/Lost, and syncs earliest pending date', () => {
    const existing: FollowUp[] = [
      makeFollowUp({
        id: 'fu_pending_1',
        leadId: 'lead_1',
        type: 'call',
        dueAt: '2026-07-16T06:00:00.000Z',
        status: 'pending',
        dedupeKey: 'auto_assign_lead_1_uid_exec_1',
      }),
      makeFollowUp({
        id: 'fu_pending_2',
        leadId: 'lead_1',
        type: 'demo',
        dueAt: '2026-07-18T09:00:00.000Z',
        status: 'pending',
      }),
      makeFollowUp({
        id: 'fu_done',
        leadId: 'lead_1',
        type: 'email',
        dueAt: '2026-07-14T09:00:00.000Z',
        status: 'completed',
      }),
    ];

    // Same type on same IST calendar day -> flagged duplicate
    expect(
      findDuplicateOpenFollowUp(
        { leadId: 'lead_1', type: 'call', dueAt: '2026-07-16T08:00:00.000Z' },
        existing,
        'Asia/Kolkata'
      )?.id
    ).toBe('fu_pending_1');

    // Different type -> allowed
    expect(
      findDuplicateOpenFollowUp(
        { leadId: 'lead_1', type: 'whatsapp', dueAt: '2026-07-16T08:00:00.000Z' },
        existing,
        'Asia/Kolkata'
      )
    ).toBeNull();

    // Closing terminal lead returns only pending tasks for that lead
    const toClose = getPendingFollowUpsToCloseOnTerminalLead('lead_1', existing);
    expect(toClose.map((f) => f.id)).toEqual(['fu_pending_1', 'fu_pending_2']);

    // Earliest pending due date recalculates cleanly after completing fu_pending_1
    const afterComplete = existing.map((f) =>
      f.id === 'fu_pending_1' ? { ...f, status: 'completed' as const } : f
    );
    expect(getEarliestPendingFollowUpDueAt('lead_1', afterComplete)).toBe(
      '2026-07-18T09:00:00.000Z'
    );
  });

  it('builds RBAC-scoped on-open notifications highlighting Overdue Hot Leads first for executives and managers', () => {
    const now = new Date('2026-07-15T12:00:00.000Z'); // 17:30 IST

    const hotLeadExec1 = makeLead({
      id: 'lead_hot_1',
      fullName: 'Vikramaditya Rao',
      lead_temperature: 'hot',
      temperature: 'hot',
      assignedToUid: 'uid_exec_1',
      assignedToName: 'Ananya Patil',
      nextFollowUpAt: '2026-07-15T08:00:00.000Z', // overdue
    });

    const hotLeadExec2 = makeLead({
      id: 'lead_hot_2',
      fullName: 'Meera Kulkarni',
      lead_temperature: 'hot',
      temperature: 'hot',
      assignedToUid: 'uid_exec_2',
      assignedToName: 'Rohan Joshi',
      nextFollowUpAt: '2026-07-15T07:00:00.000Z', // overdue
    });

    const followUps: FollowUp[] = [
      makeFollowUp({
        id: 'fu_hot_1',
        leadId: 'lead_hot_1',
        leadName: 'Vikramaditya Rao',
        assignedToUid: 'uid_exec_1',
        assignedToName: 'Ananya Patil',
        dueAt: '2026-07-15T08:00:00.000Z',
        priority: 'high',
        leadTemperature: 'hot',
      }),
      makeFollowUp({
        id: 'fu_hot_2',
        leadId: 'lead_hot_2',
        leadName: 'Meera Kulkarni',
        assignedToUid: 'uid_exec_2',
        assignedToName: 'Rohan Joshi',
        dueAt: '2026-07-15T07:00:00.000Z',
        priority: 'high',
        leadTemperature: 'hot',
      }),
      makeFollowUp({
        id: 'fu_today_1',
        leadId: 'lead_warm_1',
        leadName: 'Sandeep Nair',
        assignedToUid: 'uid_exec_1',
        assignedToName: 'Ananya Patil',
        dueAt: '2026-07-15T14:00:00.000Z', // 19:30 IST today
        priority: 'medium',
        leadTemperature: 'warm',
      }),
    ];

    const persisted: InAppNotification[] = [
      {
        id: 'notif_1',
        companyId: 'comp_apex_motors',
        recipientUid: 'uid_exec_1',
        type: 'lead_assigned',
        priority: 'medium',
        title: 'New Lead Assigned: Vikramaditya Rao',
        message: 'Assigned to you by Admin.',
        leadId: 'lead_hot_1',
        leadName: 'Vikramaditya Rao',
        isRead: false,
        createdByUid: 'uid_admin',
        createdAt: '2026-07-15T11:00:00.000Z',
      },
      {
        id: 'notif_other',
        companyId: 'comp_apex_motors',
        recipientUid: 'uid_exec_2',
        type: 'lead_assigned',
        priority: 'medium',
        title: 'Should not leak to exec 1',
        message: 'Private notification',
        leadId: 'lead_hot_2',
        leadName: 'Meera Kulkarni',
        isRead: false,
        createdByUid: 'uid_admin',
        createdAt: '2026-07-15T11:30:00.000Z',
      },
    ];

    expect(isOverdueHotLead(hotLeadExec1, now, 'Asia/Kolkata')).toBe(true);
    expect(isOverdueHotFollowUp(followUps[0], hotLeadExec1, now, 'Asia/Kolkata')).toBe(true);

    // Sales Executive sees ONLY own overdue hot lead, own today follow-up, and own persisted alert
    const execAlerts = buildWorkspaceNotifications({
      persisted,
      leads: [hotLeadExec1, hotLeadExec2],
      followUps,
      role: 'sales_executive',
      currentUid: 'uid_exec_1',
      timezone: 'Asia/Kolkata',
      now,
    });
    expect(execAlerts.map((a) => a.type)).toEqual([
      'hot_lead_overdue',
      'lead_assigned',
      'followup_due_today',
    ]);
    expect(execAlerts[0].isUrgentHotOverdue).toBe(true);
    expect(execAlerts.some((a) => a.leadId === 'lead_hot_2')).toBe(false);

    // Sales Manager sees BOTH executives' overdue Hot Leads escalated to the top
    const managerAlerts = buildWorkspaceNotifications({
      persisted,
      leads: [hotLeadExec1, hotLeadExec2],
      followUps,
      role: 'sales_manager',
      currentUid: 'uid_mgr_1',
      timezone: 'Asia/Kolkata',
      now,
    });
    const hotOverdueIds = managerAlerts
      .filter((a) => a.type === 'hot_lead_overdue')
      .map((a) => a.leadId);
    expect(hotOverdueIds).toEqual(['lead_hot_2', 'lead_hot_1']); // Most overdue first
  });
});
