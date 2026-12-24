import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  X,
  XCircle,
} from 'lucide-react';
import {
  checkFollowUpChannelPermission,
  classifyFollowUpTab,
  computeSuggestedFollowUpForTemperature,
  DEFAULT_CRM_TIMEZONE,
  findDuplicateOpenFollowUp,
  FOLLOW_UP_PRIORITY_META,
  FOLLOW_UP_TYPE_META,
  getCompanyAutomationIntervals,
  getFollowUpTypeLabel,
  getLeadOptOutNotices,
  isOverdueHotFollowUp,
  parseFollowUpDueMs,
  PRIMARY_FOLLOW_UP_TYPES,
  toDateTimeLocalInputValue,
  type FollowUpTabBucket,
} from '../lib/pipelineAutomation';
import { formatDateTime, getLeadTemperature } from '../lib/validation';
import { createFollowUp, updateFollowUpFields } from '../services/crmService';
import type {
  Company,
  CompanyMember,
  FollowUp,
  FollowUpPriority,
  FollowUpType,
  Lead,
  TenantRole,
} from '../types/crm';
import { LeadTemperatureBadge } from './LeadTemperatureBadge';

interface FollowUpsViewProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  currentUserName: string;
  leads: Lead[];
  followUps: FollowUp[];
  members: CompanyMember[];
  onInspectLead: (leadId: string) => void;
  onDataMutated?: () => void;
}

export function FollowUpsView({
  company,
  role,
  currentUid,
  currentUserName,
  leads,
  followUps,
  members,
  onInspectLead,
  onDataMutated,
}: FollowUpsViewProps) {
  const canFilterByRep = role === 'client_admin' || role === 'sales_manager';
  const timezone = company.timezone || DEFAULT_CRM_TIMEZONE;
  const automationIntervals = useMemo(() => getCompanyAutomationIntervals(company), [company]);

  const [activeTab, setActiveTab] = useState<FollowUpTabBucket>('today');
  const [repFilter, setRepFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<'all' | FollowUpType>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | FollowUpPriority>('all');

  // Create modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [leadId, setLeadId] = useState('');
  const [dueAtLocal, setDueAtLocal] = useState('');
  const [type, setType] = useState<FollowUpType>('call');
  const [priority, setPriority] = useState<FollowUpPriority>('medium');
  const [isCustomerAgreed, setIsCustomerAgreed] = useState(false);
  const [note, setNote] = useState('');

  // Reschedule modal state
  const [rescheduleTarget, setRescheduleTarget] = useState<FollowUp | null>(null);
  const [rescheduleDueLocal, setRescheduleDueLocal] = useState('');
  const [rescheduleAgreed, setRescheduleAgreed] = useState(false);
  const [reschedulePriority, setReschedulePriority] = useState<FollowUpPriority>('medium');

  const [busy, setBusy] = useState(false);
  const [actionId, setActionId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Calculated deterministically on view load/refresh — zero background timers
  const [clockAnchor, setClockAnchor] = useState(() => new Date());

  const leadById = useMemo(() => new Map(leads.map((l) => [l.id, l])), [leads]);
  const openLeads = useMemo(
    () => leads.filter((l) => !l.isArchived && l.status === 'open'),
    [leads]
  );

  const repScopedItems = useMemo(() => {
    return followUps.filter((item) => {
      if (repFilter !== 'all' && item.assignedToUid !== repFilter) return false;
      if (typeFilter !== 'all' && item.type !== typeFilter) return false;
      const itemPriority: FollowUpPriority = item.priority || 'medium';
      if (priorityFilter !== 'all' && itemPriority !== priorityFilter) return false;
      return true;
    });
  }, [followUps, repFilter, typeFilter, priorityFilter]);

  const tabCounts = useMemo(() => {
    const counts: Record<FollowUpTabBucket, number> = {
      today: 0,
      upcoming: 0,
      overdue: 0,
      completed: 0,
    };
    for (const item of repScopedItems) {
      counts[classifyFollowUpTab(item, clockAnchor, timezone)] += 1;
    }
    return counts;
  }, [repScopedItems, clockAnchor, timezone]);

  const overdueHotTasks = useMemo(() => {
    return repScopedItems
      .filter((item) => isOverdueHotFollowUp(item, leadById.get(item.leadId), clockAnchor, timezone))
      .sort((a, b) => {
        const aMs = parseFollowUpDueMs(a.dueAt, timezone) ?? 0;
        const bMs = parseFollowUpDueMs(b.dueAt, timezone) ?? 0;
        return aMs - bMs;
      });
  }, [repScopedItems, leadById, clockAnchor, timezone]);

  const visibleItems = useMemo(() => {
    const list = repScopedItems.filter(
      (item) => classifyFollowUpTab(item, clockAnchor, timezone) === activeTab
    );
    return [...list].sort((a, b) => {
      if (activeTab === 'overdue') {
        const aHot = isOverdueHotFollowUp(a, leadById.get(a.leadId), clockAnchor, timezone) ? 0 : 1;
        const bHot = isOverdueHotFollowUp(b, leadById.get(b.leadId), clockAnchor, timezone) ? 0 : 1;
        if (aHot !== bHot) return aHot - bHot;
      }
      const aMs = parseFollowUpDueMs(a.dueAt, timezone) ?? 0;
      const bMs = parseFollowUpDueMs(b.dueAt, timezone) ?? 0;
      return activeTab === 'completed' ? bMs - aMs : aMs - bMs;
    });
  }, [repScopedItems, activeTab, clockAnchor, timezone, leadById]);

  const selectedLeadForCreate = useMemo(
    () => openLeads.find((l) => l.id === leadId) || openLeads[0] || null,
    [openLeads, leadId]
  );

  const createChannelPermission = useMemo(() => {
    if (!selectedLeadForCreate) return { allowed: true };
    return checkFollowUpChannelPermission(selectedLeadForCreate, type);
  }, [selectedLeadForCreate, type]);

  const createDuplicateWarning = useMemo(() => {
    if (!selectedLeadForCreate || !dueAtLocal) return null;
    return findDuplicateOpenFollowUp(
      { leadId: selectedLeadForCreate.id, type, dueAt: dueAtLocal },
      followUps,
      timezone
    );
  }, [selectedLeadForCreate, type, dueAtLocal, followUps, timezone]);

  const openCreateModal = () => {
    const firstLead = openLeads[0];
    const targetId = firstLead?.id || '';
    setLeadId(targetId);
    const temp = firstLead ? getLeadTemperature(firstLead) : 'unclassified';
    const suggested = computeSuggestedFollowUpForTemperature(temp, company, new Date());
    setDueAtLocal(toDateTimeLocalInputValue(suggested.dueAtIso, timezone));
    setPriority(suggested.priority);
    setType('call');
    setIsCustomerAgreed(false);
    setNote('');
    setFeedback(null);
    setShowCreateModal(true);
  };

  const handleLeadSelectInModal = (nextId: string) => {
    setLeadId(nextId);
    const nextLead = openLeads.find((l) => l.id === nextId);
    if (!nextLead) return;
    const temp = getLeadTemperature(nextLead);
    const suggested = computeSuggestedFollowUpForTemperature(temp, company, new Date());
    setPriority(suggested.priority);
    if (nextLead.followUpDateAgreed && nextLead.nextFollowUpAt) {
      setDueAtLocal(toDateTimeLocalInputValue(nextLead.nextFollowUpAt, timezone));
      setIsCustomerAgreed(true);
    } else {
      setDueAtLocal(toDateTimeLocalInputValue(suggested.dueAtIso, timezone));
      setIsCustomerAgreed(false);
    }
  };

  const applyQuickInterval = (temp: 'hot' | 'warm' | 'cold') => {
    const suggested = computeSuggestedFollowUpForTemperature(temp, company, new Date());
    setDueAtLocal(toDateTimeLocalInputValue(suggested.dueAtIso, timezone));
    setPriority(suggested.priority);
  };

  const canModifyTask = (item: FollowUp): boolean => {
    if (role === 'client_admin' || role === 'sales_manager') return true;
    return item.assignedToUid === currentUid && item.status === 'pending';
  };

  const handleComplete = async (item: FollowUp) => {
    if (!canModifyTask(item)) return;
    setActionId(item.id);
    setFeedback(null);
    try {
      await updateFollowUpFields(
        company.id,
        item.id,
        { status: 'completed' },
        {
          followUp: item,
          timezone,
          role,
          existingFollowUps: followUps,
          actorName: currentUserName,
        }
      );
      setClockAnchor(new Date());
      setFeedback({
        type: 'success',
        text: `Marked ${getFollowUpTypeLabel(item.type)} for "${item.leadName}" as completed.`,
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to complete follow-up task.',
      });
    } finally {
      setActionId(null);
    }
  };

  const handleCancel = async (item: FollowUp) => {
    if (!canModifyTask(item)) return;
    setActionId(item.id);
    setFeedback(null);
    try {
      await updateFollowUpFields(
        company.id,
        item.id,
        { status: 'cancelled', cancelledReason: 'Cancelled manually from Follow-ups' },
        {
          followUp: item,
          timezone,
          role,
          existingFollowUps: followUps,
          actorName: currentUserName,
        }
      );
      setClockAnchor(new Date());
      setFeedback({
        type: 'success',
        text: `Cancelled follow-up task for "${item.leadName}".`,
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to cancel follow-up task.',
      });
    } finally {
      setActionId(null);
    }
  };

  const openReschedule = (item: FollowUp) => {
    setRescheduleTarget(item);
    setRescheduleDueLocal(toDateTimeLocalInputValue(item.dueAt, timezone));
    setRescheduleAgreed(Boolean(item.isCustomerAgreed));
    setReschedulePriority(item.priority || 'medium');
    setFeedback(null);
  };

  const handleRescheduleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleTarget || !rescheduleDueLocal) return;
    setBusy(true);
    setFeedback(null);
    try {
      await updateFollowUpFields(
        company.id,
        rescheduleTarget.id,
        {
          dueAt: rescheduleDueLocal,
          isCustomerAgreed: rescheduleAgreed,
          priority: reschedulePriority,
        },
        {
          followUp: rescheduleTarget,
          timezone,
          role,
          existingFollowUps: followUps,
          actorName: currentUserName,
        }
      );
      setRescheduleTarget(null);
      setClockAnchor(new Date());
      setFeedback({
        type: 'success',
        text: `Rescheduled follow-up for "${rescheduleTarget.leadName}".`,
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to reschedule follow-up.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLeadForCreate) {
      setFeedback({
        type: 'error',
        text: 'Create at least one open lead before scheduling a follow-up.',
      });
      return;
    }
    if (!createChannelPermission.allowed) {
      setFeedback({
        type: 'error',
        text:
          createChannelPermission.reason ||
          'Selected channel is blocked by customer communication preferences.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await createFollowUp({
        companyId: company.id,
        leadId: selectedLeadForCreate.id,
        leadName: selectedLeadForCreate.fullName,
        assignedToUid: selectedLeadForCreate.assignedToUid,
        assignedToName: selectedLeadForCreate.assignedToName,
        dueAt: dueAtLocal,
        type,
        priority,
        note,
        isCustomerAgreed,
        leadTemperature: getLeadTemperature(selectedLeadForCreate),
        timezone,
        lead: selectedLeadForCreate,
        role,
        existingFollowUps: followUps,
        dedupeMode: 'error',
      });
      setShowCreateModal(false);
      setNote('');
      setClockAnchor(new Date());
      setFeedback({
        type: 'success',
        text: `Scheduled ${getFollowUpTypeLabel(type)} for "${selectedLeadForCreate.fullName}".`,
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to schedule follow-up.',
      });
    } finally {
      setBusy(false);
    }
  };

  const activeMembers = useMemo(() => members.filter((m) => m.status === 'active'), [members]);

  return (
    <div className="space-y-4">
      {/* Prominent Overdue Hot Leads Alert Strip */}
      {overdueHotTasks.length > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-red-900">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              <span>
                Overdue Hot Lead Follow-ups (
                <span className="font-mono-num">{overdueHotTasks.length}</span>) — Immediate Action
                Required
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('overdue')}
              className="text-xs font-medium text-red-800 hover:underline whitespace-nowrap self-start sm:self-auto"
            >
              View All Overdue ({tabCounts.overdue})
            </button>
          </div>
          <div className="divide-y divide-red-200/70 bg-white border border-red-200 rounded-lg">
            {overdueHotTasks.slice(0, 3).map((task) => (
              <div
                key={task.id}
                className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onInspectLead(task.leadId)}
                    className="font-semibold text-[#142A48] hover:underline"
                  >
                    {task.leadName}
                  </button>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="text-slate-700">{getFollowUpTypeLabel(task.type)}</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="text-slate-600">{task.assignedToName}</span>
                  <span className="text-slate-400 mx-1.5">·</span>
                  <span className="font-mono-num font-semibold text-red-700">
                    Due {formatDateTime(task.dueAt, timezone)}
                  </span>
                </div>
                {canModifyTask(task) && (
                  <button
                    type="button"
                    disabled={actionId === task.id}
                    onClick={() => void handleComplete(task)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 border border-emerald-200 rounded-md hover:bg-emerald-50 whitespace-nowrap shrink-0 self-start sm:self-auto"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Complete</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-xs flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss message"
            className="p-0.5 text-slate-400 hover:text-slate-700"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Segmented Tabs + Filters + Schedule CTA */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* 4 Dedicated Tabs: Today, Upcoming, Overdue, Completed */}
          <div
            className="flex flex-wrap items-center gap-1 p-1 bg-[#F5F7FA] border border-slate-200 rounded-lg w-fit"
            role="tablist"
            aria-label="Follow-up schedule tabs"
          >
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'upcoming', label: 'Upcoming' },
                { id: 'overdue', label: 'Overdue' },
                { id: 'completed', label: 'Completed' },
              ] as const
            ).map((t) => {
              const count = tabCounts[t.id];
              const isOverdueAlert = t.id === 'overdue' && count > 0;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === t.id}
                  onClick={() => setActiveTab(t.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
                    activeTab === t.id
                      ? 'bg-white text-[#142A48] shadow-xs'
                      : 'text-slate-600 hover:text-[#142A48]'
                  }`}
                >
                  <span>{t.label}</span>
                  <span
                    className={`font-mono-num text-[11px] ${
                      isOverdueAlert ? 'text-red-700 font-semibold' : 'text-slate-400'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setClockAnchor(new Date());
                onDataMutated?.();
              }}
              title="Recalculate overdue status and refresh tasks"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              disabled={openLeads.length === 0}
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-50 whitespace-nowrap"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <CalendarPlus className="w-3.5 h-3.5" />
              <span>Schedule Follow-up</span>
            </button>
          </div>
        </div>

        {/* Secondary Filter Strip + Automation Intervals Reference */}
        <div className="pt-3 border-t border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {canFilterByRep && (
              <select
                aria-label="Filter follow-ups by sales executive"
                value={repFilter}
                onChange={(e) => setRepFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
              >
                <option value="all">All Executives</option>
                {activeMembers.map((m) => (
                  <option key={m.id} value={m.uid || m.id}>
                    {m.displayName}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label="Filter follow-ups by type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as 'all' | FollowUpType)}
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
            >
              <option value="all">All Follow-up Types</option>
              {PRIMARY_FOLLOW_UP_TYPES.map((ft) => (
                <option key={ft} value={ft}>
                  {FOLLOW_UP_TYPE_META[ft].label}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter follow-ups by priority"
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as 'all' | FollowUpPriority)}
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
            >
              <option value="all">All Priorities</option>
              <option value="high">High Priority</option>
              <option value="medium">Medium Priority</option>
              <option value="low">Low Priority</option>
            </select>
          </div>

          <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5">
            <span>Timezone: <span className="font-mono-num text-slate-700">{timezone}</span></span>
            <span aria-hidden="true">·</span>
            <span>
              Auto intervals: Hot <span className="font-mono-num">{automationIntervals.hotFollowUpHours}h</span> ·
              Warm <span className="font-mono-num">{automationIntervals.warmFollowUpDays}d</span> ·
              Cold <span className="font-mono-num">{automationIntervals.coldFollowUpDays}d</span>
            </span>
          </div>
        </div>
      </div>

      {/* Follow-up Tasks Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {visibleItems.length === 0 ? (
          <div className="p-12 text-center">
            <Clock className="w-7 h-7 text-slate-300 mx-auto mb-2" />
            <p className="text-sm font-medium text-[#142A48] capitalize">
              No {activeTab} follow-ups
            </p>
            <p className="text-xs text-slate-500 mt-1">
              {activeTab === 'overdue'
                ? 'All scheduled follow-ups are caught up.'
                : 'Schedule a phone call, WhatsApp, email, meeting, demo, or test drive to stay on track.'}
            </p>
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="mobile-cards w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date & Time</th>
                  <th className="py-3 px-4">Customer & Lead ID</th>
                  <th className="py-3 px-4">Follow-up Type</th>
                  <th className="py-3 px-4">Priority</th>
                  <th className="py-3 px-4">Assigned Executive</th>
                  <th className="py-3 px-4">Notes</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {visibleItems.map((item) => {
                  const lead = leadById.get(item.leadId);
                  const hotOverdue = isOverdueHotFollowUp(item, lead, clockAnchor, timezone);
                  const isOverdue = classifyFollowUpTab(item, clockAnchor, timezone) === 'overdue';
                  const itemPriority: FollowUpPriority = item.priority || 'medium';
                  const priorityMeta = FOLLOW_UP_PRIORITY_META[itemPriority];
                  const leadTemp = lead ? getLeadTemperature(lead) : item.leadTemperature;
                  const optOuts = lead ? getLeadOptOutNotices(lead) : [];
                  const editable = canModifyTask(item);

                  return (
                    <tr
                      key={item.id}
                      className={
                        hotOverdue
                          ? 'bg-red-50/55 hover:bg-red-50/80'
                          : 'hover:bg-[#F5F7FA]/75'
                      }
                    >
                      <td data-label="Due" className="py-3 px-4 whitespace-nowrap">
                        <div
                          className={`font-mono-num ${
                            hotOverdue || isOverdue
                              ? 'text-red-700 font-semibold'
                              : 'text-slate-800 font-medium'
                          }`}
                        >
                          {formatDateTime(item.dueAt, timezone)}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5">
                          {hotOverdue && (
                            <span className="text-red-700 font-semibold">Overdue Hot Lead</span>
                          )}
                          {!hotOverdue && isOverdue && (
                            <span className="text-red-600">Overdue</span>
                          )}
                          {item.isCustomerAgreed && (
                            <span className="text-emerald-700">Customer-agreed</span>
                          )}
                        </div>
                      </td>

                      <td data-cell="title" className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onInspectLead(item.leadId)}
                            className="font-semibold text-[#142A48] hover:underline text-left"
                          >
                            {item.leadName}
                          </button>
                          {leadTemp && <LeadTemperatureBadge temperature={leadTemp} compact />}
                        </div>
                        <p className="font-mono-num text-[11px] text-slate-400 mt-0.5">
                          {item.leadId}
                        </p>
                        {optOuts.length > 0 && (
                          <p className="text-[11px] text-amber-800 mt-0.5">
                            {optOuts.join(' · ')}
                          </p>
                        )}
                      </td>

                      <td data-label="Type" className="py-3 px-4 whitespace-nowrap text-slate-700 font-medium">
                        {getFollowUpTypeLabel(item.type)}
                        {item.autoGenerated && (
                          <span className="block text-[11px] font-normal text-slate-400">
                            Auto-scheduled
                          </span>
                        )}
                      </td>

                      <td data-label="Priority" className="py-3 px-4 whitespace-nowrap">
                        <span className={`font-semibold ${priorityMeta.textClass}`}>
                          {priorityMeta.label}
                        </span>
                      </td>

                      <td data-label="Executive" className="py-3 px-4 text-slate-700 whitespace-nowrap">
                        {item.assignedToName}
                      </td>

                      <td data-label="Notes" className="py-3 px-4 text-slate-600 max-w-[240px]">
                        <p className="truncate" title={item.note || ''}>
                          {item.note || '—'}
                        </p>
                        {item.cancelledReason && (
                          <p className="text-[11px] text-slate-400 truncate mt-0.5">
                            {item.cancelledReason}
                          </p>
                        )}
                      </td>

                      <td data-label="Status" className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`font-medium capitalize ${
                            item.status === 'completed'
                              ? 'text-emerald-700'
                              : item.status === 'cancelled'
                                ? 'text-slate-500'
                                : isOverdue
                                  ? 'text-red-700'
                                  : 'text-[#142A48]'
                          }`}
                        >
                          {item.status}
                        </span>
                      </td>

                      <td data-cell="actions" className="py-3 px-4 text-right whitespace-nowrap">
                        {item.status === 'pending' && editable ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={actionId === item.id}
                              onClick={() => void handleComplete(item)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 border border-emerald-200 rounded-md hover:bg-emerald-50 disabled:opacity-50"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Done</span>
                            </button>
                            <button
                              type="button"
                              disabled={actionId === item.id}
                              onClick={() => openReschedule(item)}
                              title="Reschedule follow-up"
                              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50"
                            >
                              <CalendarClock className="w-3.5 h-3.5" />
                              <span className="hidden xl:inline">Reschedule</span>
                            </button>
                            <button
                              type="button"
                              disabled={actionId === item.id}
                              onClick={() => void handleCancel(item)}
                              title="Cancel follow-up"
                              className="p-1 text-slate-400 hover:text-red-700 rounded-md"
                            >
                              <XCircle className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400 font-mono-num">
                            {item.completedAt
                              ? formatDateTime(item.completedAt, timezone)
                              : '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* SCHEDULE FOLLOW-UP MODAL */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 mb-5">
              <div>
                <h3 className="font-display text-base font-semibold text-[#142A48]">
                  Schedule Follow-up
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Times stored consistently in UTC and displayed in {timezone}.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                aria-label="Close modal"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Lead</label>
                <select
                  required
                  value={selectedLeadForCreate?.id || ''}
                  onChange={(e) => handleLeadSelectInModal(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  {openLeads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.fullName} — {l.productInterest || l.stage} ({l.assignedToName})
                    </option>
                  ))}
                </select>
              </div>

              {/* Customer Opt-Out Warning */}
              {selectedLeadForCreate && getLeadOptOutNotices(selectedLeadForCreate).length > 0 && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Customer Communication Preference: </span>
                    {getLeadOptOutNotices(selectedLeadForCreate).join(' · ')}.
                  </div>
                </div>
              )}

              {/* Quick Temperature Interval Suggestions */}
              <div>
                <span className="block text-[11px] font-medium text-slate-500 mb-1.5">
                  Quick Schedule Intervals
                </span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => applyQuickInterval('hot')}
                    className="px-2.5 py-1 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-md hover:bg-red-100/70"
                  >
                    Hot (+{automationIntervals.hotFollowUpHours}h · High)
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickInterval('warm')}
                    className="px-2.5 py-1 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md hover:bg-amber-100/70"
                  >
                    Warm (+{automationIntervals.warmFollowUpDays}d · Medium)
                  </button>
                  <button
                    type="button"
                    onClick={() => applyQuickInterval('cold')}
                    className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70"
                  >
                    Cold (+{automationIntervals.coldFollowUpDays}d · Low)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Date & Time ({timezone})
                  </label>
                  <input
                    type="datetime-local"
                    required
                    value={dueAtLocal}
                    onChange={(e) => setDueAtLocal(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Follow-up Type
                  </label>
                  <select
                    value={type}
                    onChange={(e) => setType(e.target.value as FollowUpType)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {PRIMARY_FOLLOW_UP_TYPES.map((ft) => (
                      <option key={ft} value={ft}>
                        {FOLLOW_UP_TYPE_META[ft].label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as FollowUpPriority)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="high">High Priority</option>
                    <option value="medium">Medium Priority</option>
                    <option value="low">Low Priority</option>
                  </select>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700 pt-4 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isCustomerAgreed}
                    onChange={(e) => setIsCustomerAgreed(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Customer-agreed date (preserve during automation)</span>
                </label>
              </div>

              {!createChannelPermission.allowed && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                  {createChannelPermission.reason} Choose another channel or update lead contact
                  preferences.
                </div>
              )}

              {createDuplicateWarning && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  Duplicate prevention: an open {getFollowUpTypeLabel(createDuplicateWarning.type)}{' '}
                  task already exists for this lead on{' '}
                  <span className="font-mono-num">
                    {formatDateTime(createDuplicateWarning.dueAt, timezone)}
                  </span>
                  .
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Call agenda, demo details, or test drive vehicle..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !createChannelPermission.allowed || Boolean(createDuplicateWarning)}
                  className="px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-50"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  {busy ? 'Scheduling...' : 'Save Follow-up'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RESCHEDULE MODAL */}
      {rescheduleTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 mb-4">
              <div>
                <h3 className="font-display text-base font-semibold text-[#142A48]">
                  Reschedule Follow-up
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">{rescheduleTarget.leadName}</p>
              </div>
              <button
                type="button"
                onClick={() => setRescheduleTarget(null)}
                aria-label="Close reschedule modal"
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRescheduleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  New Date & Time ({timezone})
                </label>
                <input
                  type="datetime-local"
                  required
                  value={rescheduleDueLocal}
                  onChange={(e) => setRescheduleDueLocal(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                <select
                  value={reschedulePriority}
                  onChange={(e) => setReschedulePriority(e.target.value as FollowUpPriority)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="high">High Priority</option>
                  <option value="medium">Medium Priority</option>
                  <option value="low">Low Priority</option>
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rescheduleAgreed}
                  onChange={(e) => setRescheduleAgreed(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Customer-agreed date (do not auto-override)</span>
              </label>
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setRescheduleTarget(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-50"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  {busy ? 'Saving...' : 'Update Schedule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
