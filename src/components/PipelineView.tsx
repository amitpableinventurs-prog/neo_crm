import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  GripVertical,
  Search,
  User,
  X,
} from 'lucide-react';
import {
  DEFAULT_CRM_TIMEZONE,
  getLeadOptOutNotices,
  isOverdueHotLead,
  parseFollowUpDueMs,
  toZonedYmd,
} from '../lib/pipelineAutomation';
import {
  deriveLeadStatusFromStage,
  formatCurrency,
  formatDateTime,
  getExpectedDealValue,
  getLeadTemperature,
  LEAD_TEMPERATURE_META,
  LEAD_TEMPERATURES,
} from '../lib/validation';
import { updateLeadFields } from '../services/crmService';
import type {
  Company,
  CompanyMember,
  FollowUp,
  Lead,
  LeadTemperature,
  TenantRole,
} from '../types/crm';
import { LeadTemperatureBadge } from './LeadTemperatureBadge';

interface PipelineViewProps {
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

export function PipelineView({
  company,
  role,
  currentUid,
  currentUserName,
  leads,
  followUps,
  members,
  onInspectLead,
  onDataMutated,
}: PipelineViewProps) {
  const canFilterByRep = role === 'client_admin' || role === 'sales_manager';
  const timezone = company.timezone || DEFAULT_CRM_TIMEZONE;
  const currency = company.currency || 'INR';
  const stages = company.pipelineStages;

  const [search, setSearch] = useState('');
  const [repFilter, setRepFilter] = useState('all');
  const [tempFilter, setTempFilter] = useState<'all' | LeadTemperature>('all');
  const [overdueHotOnly, setOverdueHotOnly] = useState(false);

  const [draggingLeadId, setDraggingLeadId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);
  const [optimisticStages, setOptimisticStages] = useState<Record<string, string>>({});
  const [movingId, setMovingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const now = useMemo(() => new Date(), [leads, followUps]);
  const todayYmd = useMemo(() => toZonedYmd(now.getTime(), timezone), [now, timezone]);

  // Active (non-archived) leads across the full pipeline including terminal Converted / Lost columns
  const activeLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads
      .filter((l) => !l.isArchived)
      .filter((l) => {
        if (repFilter !== 'all' && l.assignedToUid !== repFilter) return false;
        if (tempFilter !== 'all' && getLeadTemperature(l) !== tempFilter) return false;
        if (overdueHotOnly && !isOverdueHotLead(l, now, timezone)) return false;
        if (q) {
          const hit =
            l.fullName.toLowerCase().includes(q) ||
            (l.productInterest || '').toLowerCase().includes(q) ||
            (l.companyOrOrg || '').toLowerCase().includes(q) ||
            (l.assignedToName || '').toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .map((l) => (optimisticStages[l.id] ? { ...l, stage: optimisticStages[l.id] } : l));
  }, [leads, repFilter, tempFilter, overdueHotOnly, search, optimisticStages, now, timezone]);

  const overdueHotCount = useMemo(
    () => leads.filter((l) => isOverdueHotLead(l, now, timezone)).length,
    [leads, now, timezone]
  );

  // Include any legacy stage not currently in company.pipelineStages as an overflow column only if occupied
  const boardStages = useMemo(() => {
    const known = new Set(stages);
    const extras: string[] = [];
    for (const l of activeLeads) {
      if (l.stage && !known.has(l.stage) && !extras.includes(l.stage)) {
        extras.push(l.stage);
      }
    }
    return [...stages, ...extras];
  }, [stages, activeLeads]);

  const canMoveLead = (lead: Lead): boolean => {
    if (lead.isArchived) return false;
    if (role === 'client_admin' || role === 'sales_manager') return true;
    return lead.assignedToUid === currentUid;
  };

  const handleMoveStage = async (lead: Lead, nextStage: string) => {
    if (!canMoveLead(lead)) {
      setFeedback({
        type: 'error',
        text: 'You do not have permission to move this lead.',
      });
      return;
    }
    const currentStage = optimisticStages[lead.id] ?? lead.stage;
    if (!nextStage || nextStage === currentStage) return;

    setMovingId(lead.id);
    setFeedback(null);
    setOptimisticStages((prev) => ({ ...prev, [lead.id]: nextStage }));

    try {
      const autoResult = await updateLeadFields(
        company.id,
        lead.id,
        { stage: nextStage },
        {
          previousLead: lead,
          actorName: currentUserName,
          company,
          role,
          existingFollowUps: followUps,
          members,
        }
      );

      const closedNote =
        autoResult.cancelledFollowUps > 0
          ? ` Automatically closed ${autoResult.cancelledFollowUps} pending follow-up${autoResult.cancelledFollowUps === 1 ? '' : 's'}.`
          : '';

      setFeedback({
        type: 'success',
        text: `Moved "${lead.fullName}" to "${nextStage}".${closedNote}`,
      });
      onDataMutated?.();
    } catch (err) {
      // Roll back optimistic move on failure
      setOptimisticStages((prev) => {
        const next = { ...prev };
        delete next[lead.id];
        return next;
      });
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update pipeline stage.',
      });
    } finally {
      setMovingId(null);
      setOptimisticStages((prev) => {
        const next = { ...prev };
        delete next[lead.id];
        return next;
      });
    }
  };

  const handleDragStart = (e: React.DragEvent, lead: Lead) => {
    if (!canMoveLead(lead)) {
      e.preventDefault();
      return;
    }
    setDraggingLeadId(lead.id);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', lead.id);
  };

  const handleDragOver = (e: React.DragEvent, stage: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverStage !== stage) {
      setDragOverStage(stage);
    }
  };

  const handleDrop = (e: React.DragEvent, targetStage: string) => {
    e.preventDefault();
    const droppedLeadId = e.dataTransfer.getData('text/plain') || draggingLeadId;
    setDraggingLeadId(null);
    setDragOverStage(null);
    if (!droppedLeadId) return;
    const lead = leads.find((l) => l.id === droppedLeadId);
    if (lead) {
      void handleMoveStage(lead, targetStage);
    }
  };

  const handleDragEnd = () => {
    setDraggingLeadId(null);
    setDragOverStage(null);
  };

  const getFollowUpTimingState = (lead: Lead): 'overdue_hot' | 'overdue' | 'today' | 'upcoming' | 'none' => {
    if (lead.status !== 'open' || !lead.nextFollowUpAt) return 'none';
    const dueMs = parseFollowUpDueMs(lead.nextFollowUpAt, timezone);
    if (dueMs === null) return 'none';
    if (dueMs < now.getTime()) {
      return getLeadTemperature(lead) === 'hot' ? 'overdue_hot' : 'overdue';
    }
    if (toZonedYmd(dueMs, timezone) === todayYmd) return 'today';
    return 'upcoming';
  };

  const activeMembers = useMemo(() => members.filter((m) => m.status === 'active'), [members]);

  return (
    <div className="space-y-4">
      {/* Overdue Hot Lead Escalation Strip (visible to Executives and Managers/Admins) */}
      {overdueHotCount > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-2.5 text-xs text-red-900">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5 sm:mt-0" />
            <div>
              <span className="font-semibold">
                <span className="font-mono-num">{overdueHotCount}</span> Overdue Hot Lead
                {overdueHotCount === 1 ? '' : 's'}
              </span>
              <span className="text-red-700">
                {' '}
                — High-intent deals with missed follow-ups require immediate action.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOverdueHotOnly((v) => !v)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
              overdueHotOnly
                ? 'bg-red-700 text-white border-red-700'
                : 'bg-white text-red-800 border-red-300 hover:bg-red-100/60'
            }`}
          >
            {overdueHotOnly ? 'Showing Overdue Hot Leads' : 'Filter Overdue Hot'}
          </button>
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
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="p-0.5 text-slate-400 hover:text-slate-700"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Pipeline Filter & Summary Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search lead, product, executive..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-800 focus:outline-none focus:border-slate-400"
            />
          </div>

          <select
            aria-label="Filter pipeline by temperature"
            value={tempFilter}
            onChange={(e) => setTempFilter(e.target.value as 'all' | LeadTemperature)}
            className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
          >
            <option value="all">All Temperatures</option>
            {LEAD_TEMPERATURES.map((t) => (
              <option key={t} value={t}>
                {LEAD_TEMPERATURE_META[t].label}
              </option>
            ))}
          </select>

          {canFilterByRep && (
            <select
              aria-label="Filter pipeline by sales executive"
              value={repFilter}
              onChange={(e) => setRepFilter(e.target.value)}
              className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
            >
              <option value="all">All Executives</option>
              {activeMembers.map((m) => (
                <option key={m.id} value={m.uid || m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-500 whitespace-nowrap">
          <span>
            <span className="font-mono-num font-semibold text-[#142A48]">{activeLeads.length}</span>{' '}
            leads
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <span className="font-mono-num font-semibold text-[#142A48]">{boardStages.length}</span>{' '}
            stages
          </span>
          <span className="hidden sm:inline" aria-hidden="true">
            ·
          </span>
          <span className="hidden sm:inline">Drag cards or use stage selector</span>
        </div>
      </div>

      {/* Kanban Board */}
      <div className="relative overflow-x-auto pb-4">
        <div className="flex gap-3.5 min-w-max items-start">
          {boardStages.map((stage) => {
            const stageLeads = activeLeads.filter((l) => l.stage === stage);
            const stageTotal = stageLeads.reduce((sum, l) => sum + getExpectedDealValue(l), 0);
            const stageDerivedStatus = deriveLeadStatusFromStage(stage, 'open');
            const isDropTarget = dragOverStage === stage;

            return (
              <section
                key={stage}
                aria-label={`${stage} stage column`}
                onDragOver={(e) => handleDragOver(e, stage)}
                onDragLeave={() => {
                  if (dragOverStage === stage) setDragOverStage(null);
                }}
                onDrop={(e) => handleDrop(e, stage)}
                className={`w-[min(300px,82vw)] bg-white border rounded-xl flex flex-col shrink-0 transition-colors ${
                  isDropTarget
                    ? 'border-[#142A48] ring-1 ring-[#142A48]/25'
                    : 'border-slate-200'
                }`}
              >
                {/* Column Header */}
                <div className="px-4 py-3.5 border-b border-slate-200">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <h2 className="font-display text-sm font-semibold text-[#142A48] truncate">
                        {stage}
                      </h2>
                      {stageDerivedStatus === 'won' && (
                        <span className="text-[11px] font-medium text-emerald-700 shrink-0">
                          Won
                        </span>
                      )}
                      {stageDerivedStatus === 'lost' && (
                        <span className="text-[11px] font-medium text-slate-500 shrink-0">
                          Lost
                        </span>
                      )}
                    </div>
                    <span className="font-mono-num text-xs font-medium text-slate-600 shrink-0">
                      {stageLeads.length}
                    </span>
                  </div>
                  <p className="font-mono-num text-xs text-slate-500 mt-1">
                    {formatCurrency(stageTotal, currency)}
                  </p>
                </div>

                {/* Column Body */}
                <div
                  className={`p-2.5 space-y-2.5 min-h-[260px] max-h-[calc(100vh-300px)] overflow-y-auto rounded-b-xl transition-colors ${
                    isDropTarget ? 'bg-slate-100/90' : 'bg-[#F5F7FA]/60'
                  }`}
                >
                  {stageLeads.length === 0 ? (
                    <div className="py-10 px-3 text-center text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg bg-white/60">
                      {isDropTarget ? `Drop lead into ${stage}` : 'No leads in this stage'}
                    </div>
                  ) : (
                    stageLeads.map((lead) => {
                      const movable = canMoveLead(lead);
                      const temp = getLeadTemperature(lead);
                      const timing = getFollowUpTimingState(lead);
                      const optOuts = getLeadOptOutNotices(lead);
                      const isDragging = draggingLeadId === lead.id;
                      const isSaving = movingId === lead.id;

                      return (
                        <article
                          key={lead.id}
                          draggable={movable && !isSaving}
                          onDragStart={(e) => handleDragStart(e, lead)}
                          onDragEnd={handleDragEnd}
                          className={`bg-white border rounded-lg p-3.5 transition-all ${
                            timing === 'overdue_hot'
                              ? 'border-red-300 bg-red-50/25'
                              : 'border-slate-200 hover:border-slate-300'
                          } ${isDragging ? 'opacity-50' : ''} ${
                            movable ? 'cursor-grab active:cursor-grabbing' : ''
                          }`}
                        >
                          {/* Urgent Overdue Hot Lead Callout */}
                          {timing === 'overdue_hot' && (
                            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-red-700 mb-2 pb-1.5 border-b border-red-200/80">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              <span>Overdue Hot Lead</span>
                            </div>
                          )}

                          {/* 1. Customer Name + Drag Handle */}
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => onInspectLead(lead.id)}
                              className="text-left min-w-0 flex-1 group"
                            >
                              <p className="text-sm font-semibold text-[#142A48] group-hover:underline truncate">
                                {lead.fullName}
                              </p>
                              {/* 2. Product or Service Interest */}
                              <p className="text-xs text-slate-500 truncate mt-0.5">
                                {lead.productInterest || lead.companyOrOrg || 'General enquiry'}
                              </p>
                            </button>
                            {movable && (
                              <GripVertical
                                className="w-4 h-4 text-slate-300 shrink-0 mt-0.5"
                                aria-hidden="true"
                              />
                            )}
                          </div>

                          {/* 3. Lead Temperature & 4. Expected Deal Value */}
                          <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between gap-2">
                            <span className="font-mono-num text-xs font-semibold text-[#142A48]">
                              {formatCurrency(getExpectedDealValue(lead), currency)}
                            </span>
                            <LeadTemperatureBadge temperature={temp} compact />
                          </div>

                          {/* 5. Assigned Executive & 6. Next Follow-up Date */}
                          <div className="mt-2.5 space-y-1.5 text-[11px] text-slate-600">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <User className="w-3 h-3 text-slate-400 shrink-0" />
                              <span className="truncate">{lead.assignedToName}</span>
                            </div>
                            <div
                              className={`flex items-center gap-1.5 min-w-0 ${
                                timing === 'overdue_hot' || timing === 'overdue'
                                  ? 'text-red-700 font-medium'
                                  : timing === 'today'
                                    ? 'text-amber-700 font-medium'
                                    : 'text-slate-500'
                              }`}
                            >
                              <CalendarClock className="w-3 h-3 shrink-0" />
                              <span className="font-mono-num truncate">
                                {lead.nextFollowUpAt
                                  ? formatDateTime(lead.nextFollowUpAt, timezone)
                                  : lead.status === 'open'
                                    ? 'No follow-up set'
                                    : lead.status === 'won'
                                      ? 'Converted'
                                      : 'Closed Lost'}
                              </span>
                              {timing === 'today' && (
                                <span className="shrink-0 font-sans">· Today</span>
                              )}
                              {timing === 'overdue' && (
                                <span className="shrink-0 font-sans">· Overdue</span>
                              )}
                            </div>
                            {optOuts.length > 0 && (
                              <p className="text-[11px] text-amber-800 truncate">
                                Pref: {optOuts.join(', ')}
                              </p>
                            )}
                          </div>

                          {/* Accessible Mobile / Keyboard Dropdown Alternative to Drag-and-Drop */}
                          {movable && (
                            <div className="mt-3 pt-2 border-t border-slate-100">
                              <label className="sr-only" htmlFor={`stage-select-${lead.id}`}>
                                Move {lead.fullName} to pipeline stage
                              </label>
                              <select
                                id={`stage-select-${lead.id}`}
                                disabled={isSaving}
                                value={lead.stage}
                                onChange={(e) => void handleMoveStage(lead, e.target.value)}
                                className="w-full px-2.5 py-1.5 text-[11px] font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-200 rounded-md hover:border-slate-300 focus:outline-none focus:border-[#142A48] disabled:opacity-50"
                              >
                                {boardStages.map((stageOpt) => (
                                  <option key={stageOpt} value={stageOpt}>
                                    {stageOpt === lead.stage ? `Stage: ${stageOpt}` : `Move to ${stageOpt}`}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </article>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
