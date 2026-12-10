import React, { useEffect, useMemo, useState } from 'react';
import { SmartInsightsCard } from './SmartInsightsCard';
import type { LeadScore } from '../lib/smartInsights';
import {
  Archive,
  ArrowLeft,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Edit3,
  Info,
  Mail,
  MapPin,
  MessageCircle,
  MessageSquarePlus,
  Phone,
  PhoneCall,
  RotateCcw,
  Tag,
  Trash2,
  User,
} from 'lucide-react';
import {
  buildWhatsAppUrl,
  formatCurrency,
  formatDateTime,
  getConvertedDealValue,
  getExpectedDealValue,
  getLeadTemperature,
  LEAD_TEMPERATURE_META,
  LEAD_TEMPERATURES,
  normalizePhoneForTel,
} from '../lib/validation';
import {
  classifyFollowUpTab,
  computeSuggestedFollowUpForTemperature,
  FOLLOW_UP_PRIORITY_META,
  FOLLOW_UP_TYPE_META,
  getFollowUpTypeLabel,
  getLeadOptOutNotices,
  PRIMARY_FOLLOW_UP_TYPES,
  toDateTimeLocalInputValue,
} from '../lib/pipelineAutomation';
import {
  addLeadInteraction,
  archiveLead,
  createFollowUp,
  deleteLeadByAdmin,
  restoreLead,
  subscribeLeadInteractions,
  updateFollowUpFields,
  updateLeadFields,
} from '../services/crmService';
import type {
  Company,
  CompanyMember,
  FollowUp,
  FollowUpPriority,
  FollowUpType,
  InteractionChannel,
  Lead,
  LeadInteraction,
  LeadStatus,
  LeadTemperature,
  TenantRole,
} from '../types/crm';
import { LeadTemperatureBadge } from './LeadTemperatureBadge';

interface LeadDetailPageProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  currentUserName: string;
  lead: Lead;
  members: CompanyMember[];
  followUps: FollowUp[];
  /** Score from the leads list, so both views show the same number. */
  smartScore?: LeadScore;
  onBack: () => void;
  onEditLead: (lead: Lead) => void;
  onDeleted: () => void;
  onMutated?: () => void;
}

type HistoryTab = 'activity' | 'calls' | 'notes' | 'followups';

export function LeadDetailPage({
  company,
  role,
  currentUid,
  currentUserName,
  lead,
  members,
  followUps,
  smartScore,
  onBack,
  onEditLead,
  onDeleted,
  onMutated,
}: LeadDetailPageProps) {
  const canManageAssignmentAndArchive = role === 'client_admin' || role === 'sales_manager';
  const canDelete = role === 'client_admin';
  const activeMembers = useMemo(() => members.filter((m) => m.status === 'active'), [members]);
  const currency = company.currency || 'INR';
  const timezone = company.timezone || 'Asia/Kolkata';

  const [interactions, setInteractions] = useState<LeadInteraction[]>([]);
  const [activeTab, setActiveTab] = useState<HistoryTab>('activity');

  // Manual Interaction Form
  const [noteChannel, setNoteChannel] = useState<Exclude<InteractionChannel, 'activity'>>('call');
  const [noteSummary, setNoteSummary] = useState('');
  const [noteOutcome, setNoteOutcome] = useState('');

  // Follow-up Form
  const [followUpDue, setFollowUpDue] = useState(() => {
    const suggested = computeSuggestedFollowUpForTemperature(
      getLeadTemperature(lead),
      company,
      new Date()
    );
    return toDateTimeLocalInputValue(suggested.dueAtIso, timezone);
  });
  const [followUpType, setFollowUpType] = useState<FollowUpType>('call');
  const [followUpPriority, setFollowUpPriority] = useState<FollowUpPriority>(
    getLeadTemperature(lead) === 'hot' ? 'high' : 'medium'
  );
  const [followUpAgreed, setFollowUpAgreed] = useState(false);
  const [followUpNote, setFollowUpNote] = useState('');

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [automationNotice, setAutomationNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const unsub = subscribeLeadInteractions(
      company.id,
      lead.id,
      role,
      currentUid,
      (list) => setInteractions(list)
    );
    return () => unsub();
  }, [company.id, lead.id, role, currentUid]);

  const leadFollowUps = useMemo(
    () =>
      followUps
        .filter((f) => f.leadId === lead.id)
        .sort((a, b) => (a.dueAt || '').localeCompare(b.dueAt || '')),
    [followUps, lead.id]
  );

  const callHistory = useMemo(
    () => interactions.filter((item) => item.channel === 'call'),
    [interactions]
  );

  const communicationNotes = useMemo(
    () => interactions.filter((item) => item.channel !== 'activity'),
    [interactions]
  );

  const isArchived = Boolean(lead.isArchived);
  const isReadOnlyForExec = role === 'sales_executive' && isArchived;
  const currentTemp = getLeadTemperature(lead);
  const expectedVal = getExpectedDealValue(lead);
  const convertedVal = getConvertedDealValue(lead);

  const primaryTel = normalizePhoneForTel(lead.phone);
  const altTel = normalizePhoneForTel(lead.alternatePhone || '');
  const primaryWa = buildWhatsAppUrl(
    lead.phone,
    `Hello ${lead.fullName}, reaching out from ${company.name} regarding your enquiry.`
  );
  const altWa = buildWhatsAppUrl(
    lead.alternatePhone || '',
    `Hello ${lead.fullName}, reaching out from ${company.name} regarding your enquiry.`
  );

  const handleQuickUpdate = async (
    updates: Partial<{
      stage: string;
      lead_temperature: LeadTemperature;
      temperature: LeadTemperature;
      status: LeadStatus;
      assignedToUid: string;
      assignedToName: string;
    }>
  ) => {
    setErrorMsg(null);
    setAutomationNotice(null);
    setBusy(true);
    try {
      const autoRes = await updateLeadFields(company.id, lead.id, updates, {
        previousLead: lead,
        actorName: currentUserName,
        company,
        role,
        existingFollowUps: followUps,
        members,
      });
      const notes: string[] = [];
      if (autoRes.cancelledFollowUps > 0) {
        notes.push(
          `Closed ${autoRes.cancelledFollowUps} pending follow-up${autoRes.cancelledFollowUps === 1 ? '' : 's'} automatically.`
        );
      }
      if (autoRes.autoFollowUpCreated) {
        notes.push('Scheduled an automated follow-up task based on your workspace intervals.');
      } else if (autoRes.escalatedFollowUpId) {
        notes.push('Escalated existing open follow-up to High priority.');
      }
      if (autoRes.preservedCustomerAgreedDate) {
        notes.push('Preserved customer-agreed follow-up date.');
      }
      if (notes.length > 0) {
        setAutomationNotice(notes.join(' '));
      }
      onMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update lead.');
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveToggle = async () => {
    if (!canManageAssignmentAndArchive) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (isArchived) {
        await restoreLead(company.id, lead, currentUserName);
      } else {
        await archiveLead(company.id, lead, currentUserName);
      }
      onMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to update archive status.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!canDelete) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await deleteLeadByAdmin(company.id, lead.id, company.leadCount);
      onDeleted();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete lead.');
      setBusy(false);
    }
  };

  const handleLogInteraction = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    try {
      await addLeadInteraction({
        companyId: company.id,
        leadId: lead.id,
        leadAssigneeUid: lead.assignedToUid,
        channel: noteChannel,
        summary: noteSummary,
        outcome: noteOutcome,
        authorName: currentUserName,
      });
      setNoteSummary('');
      setNoteOutcome('');
      onMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to log interaction.');
    } finally {
      setBusy(false);
    }
  };

  const handleScheduleFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setAutomationNotice(null);
    try {
      await createFollowUp({
        companyId: company.id,
        leadId: lead.id,
        leadName: lead.fullName,
        assignedToUid: lead.assignedToUid,
        assignedToName: lead.assignedToName,
        dueAt: followUpDue,
        type: followUpType,
        priority: followUpPriority,
        note: followUpNote,
        isCustomerAgreed: followUpAgreed,
        leadTemperature: getLeadTemperature(lead),
        timezone,
        lead,
        role,
        existingFollowUps: followUps,
        dedupeMode: 'error',
      });
      setFollowUpNote('');
      setFollowUpAgreed(false);
      setAutomationNotice(`Scheduled ${getFollowUpTypeLabel(followUpType)} follow-up.`);
      onMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not schedule follow-up.');
    } finally {
      setBusy(false);
    }
  };

  const handleFollowUpStatus = async (fu: FollowUp, nextStatus: 'completed' | 'cancelled') => {
    setBusy(true);
    setErrorMsg(null);
    try {
      await updateFollowUpFields(
        company.id,
        fu.id,
        {
          status: nextStatus,
          ...(nextStatus === 'cancelled'
            ? { cancelledReason: 'Cancelled from Lead Detail' }
            : {}),
        },
        {
          followUp: fu,
          timezone,
          role,
          existingFollowUps: followUps,
          actorName: currentUserName,
        }
      );
      onMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update follow-up status.');
    } finally {
      setBusy(false);
    }
  };

  const stageOptions = useMemo(() => {
    const set = new Set(company.pipelineStages);
    if (lead.stage) set.add(lead.stage);
    return Array.from(set);
  }, [company.pipelineStages, lead.stage]);

  return (
    <div className="space-y-5">
      {/* Top Navigation & Primary Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#142A48] w-fit"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Leads Directory</span>
        </button>

        <div className="flex items-center gap-2 flex-wrap">
          {!isReadOnlyForExec && (
            <button
              type="button"
              onClick={() => onEditLead(lead)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Edit Lead</span>
            </button>
          )}
          {canManageAssignmentAndArchive && (
            <button
              type="button"
              disabled={busy}
              onClick={handleArchiveToggle}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
            >
              {isArchived ? (
                <>
                  <RotateCcw className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Restore Lead</span>
                </>
              ) : (
                <>
                  <Archive className="w-3.5 h-3.5 text-amber-700" />
                  <span>Archive Lead</span>
                </>
              )}
            </button>
          )}
          {canDelete && !confirmDelete && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-60"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete</span>
            </button>
          )}
          {canDelete && confirmDelete && (
            <div className="inline-flex items-center gap-2 px-3 py-1 bg-red-50 border border-red-200 rounded-lg text-xs">
              <span className="text-red-800 font-medium">Permanently delete?</span>
              <button
                type="button"
                disabled={busy}
                onClick={handleDelete}
                className="px-2 py-0.5 bg-red-700 text-white rounded font-medium"
              >
                Confirm
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="text-slate-600 hover:underline"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-center justify-between">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {isArchived && (
        <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center justify-between gap-3">
          <span>
            This lead is currently archived
            {lead.archivedAt ? ` (archived on ${formatDateTime(lead.archivedAt, timezone)})` : ''}.
            Archived leads are excluded from active pipeline totals.
          </span>
          {canManageAssignmentAndArchive && (
            <button
              type="button"
              disabled={busy}
              onClick={handleArchiveToggle}
              className="font-semibold underline shrink-0"
            >
              Restore to Active
            </button>
          )}
        </div>
      )}

      {/* Header Identity & Quick Contact Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="font-display text-xl font-semibold text-[#142A48]">{lead.fullName}</h2>
              <LeadTemperatureBadge temperature={currentTemp} />
              <span className="px-2.5 py-0.5 rounded-md text-xs font-medium bg-[#F5F7FA] border border-slate-200 text-[#142A48]">
                {lead.stage}
              </span>
              <span
                className={`text-xs font-medium ${
                  lead.status === 'won'
                    ? 'text-emerald-700'
                    : lead.status === 'lost'
                      ? 'text-red-700'
                      : 'text-slate-500'
                }`}
              >
                · {lead.status === 'won' ? 'Converted' : lead.status === 'lost' ? 'Lost' : 'Open'}
              </span>
            </div>
            <p className="text-xs text-slate-500 flex items-center gap-2 flex-wrap">
              <span className="font-mono-num">ID: {lead.id}</span>
              {lead.companyOrOrg && <span>· {lead.companyOrOrg}</span>}
              {lead.city && (
                <span className="inline-flex items-center gap-1">
                  · <MapPin className="w-3 h-3" /> {lead.city}
                </span>
              )}
              {lead.productInterest && (
                <span className="inline-flex items-center gap-1">
                  · <Tag className="w-3 h-3" /> {lead.productInterest}
                </span>
              )}
            </p>
          </div>

          {/* Click-to-Call & WhatsApp Click-to-Chat */}
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {primaryTel ? (
              <a
                href={primaryTel}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white rounded-lg hover:opacity-95"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                <PhoneCall className="w-3.5 h-3.5" />
                <span>Call {lead.phone}</span>
              </a>
            ) : (
              <span className="text-xs text-slate-400">No mobile number</span>
            )}
            {primaryWa && (
              <a
                href={primaryWa}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
              >
                <MessageCircle className="w-3.5 h-3.5 text-emerald-700" />
                <span>WhatsApp Chat</span>
              </a>
            )}
            {lead.email && (
              <a
                href={`mailto:${lead.email}`}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-200 rounded-lg hover:bg-slate-100"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>Email</span>
              </a>
            )}
          </div>
        </div>

        {/* Interactive Pipeline, Temperature & Assignment Strip */}
        <div className="pt-4 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Lead Temperature (Manual)
            </label>
            <select
              aria-label="Update lead temperature"
              disabled={busy || isReadOnlyForExec}
              value={currentTemp}
              onChange={(e) => {
                const next = e.target.value as LeadTemperature;
                void handleQuickUpdate({ lead_temperature: next, temperature: next });
              }}
              className="w-full px-2.5 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              {LEAD_TEMPERATURES.map((t) => (
                <option key={t} value={t}>
                  {LEAD_TEMPERATURE_META[t].label} — {LEAD_TEMPERATURE_META[t].colorName}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              {LEAD_TEMPERATURE_META[currentTemp].description}
            </p>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Current Sales Stage
            </label>
            <select
              aria-label="Update sales stage"
              disabled={busy || isReadOnlyForExec}
              value={lead.stage}
              onChange={(e) => void handleQuickUpdate({ stage: e.target.value })}
              className="w-full px-2.5 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              {stageOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              Tracked independently from lead temperature
            </p>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Assigned Sales Executive
            </label>
            {canManageAssignmentAndArchive ? (
              <select
                aria-label="Reassign sales executive"
                disabled={busy}
                value={lead.assignedToUid}
                onChange={(e) => {
                  const chosen = activeMembers.find((m) => (m.uid || m.id) === e.target.value);
                  void handleQuickUpdate({
                    assignedToUid: e.target.value,
                    assignedToName: chosen?.displayName || lead.assignedToName,
                  });
                }}
                className="w-full px-2.5 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white"
              >
                {activeMembers.map((m) => (
                  <option key={m.id} value={m.uid || m.id}>
                    {m.displayName}
                  </option>
                ))}
                {!activeMembers.some((m) => (m.uid || m.id) === lead.assignedToUid) && (
                  <option value={lead.assignedToUid}>{lead.assignedToName}</option>
                )}
              </select>
            ) : (
              <div className="px-2.5 py-2 text-xs font-medium border border-slate-200 rounded-lg bg-[#F5F7FA] text-[#142A48] flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-slate-400" />
                <span>{lead.assignedToName}</span>
              </div>
            )}
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Expected / Converted Value
            </label>
            <div className="px-3 py-1.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
              <p className="font-mono-num text-sm font-semibold text-[#142A48]">
                {formatCurrency(expectedVal, currency)}
              </p>
              <p className="text-[11px] text-slate-500 font-mono-num">
                Converted: {formatCurrency(convertedVal, currency)}
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Smart score, next best action and message draft */}
      <SmartInsightsCard
        company={company}
        lead={lead}
        followUps={leadFollowUps}
        interactionCount={communicationNotes.length}
        senderName={currentUserName}
        score={smartScore}
      />

      {/* Main Two-Column Content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column: Customer Profile & Quick Loggers */}
        <div className="lg:col-span-5 space-y-5">
          {/* Complete Customer Information Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h3 className="font-display text-sm font-semibold text-[#142A48] pb-2.5 border-b border-slate-200">
              Customer & Lead Information
            </h3>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
              <div>
                <dt className="text-slate-500">Mobile Number</dt>
                <dd className="font-mono-num font-medium text-[#142A48] mt-0.5 flex items-center gap-2">
                  <span>{lead.phone || '—'}</span>
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Alternative Mobile</dt>
                <dd className="font-mono-num font-medium text-[#142A48] mt-0.5 flex items-center gap-2 flex-wrap">
                  <span>{lead.alternatePhone || '—'}</span>
                  {altTel && (
                    <a href={altTel} className="text-[11px] text-blue-700 hover:underline">
                      Call
                    </a>
                  )}
                  {altWa && (
                    <a
                      href={altWa}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] text-emerald-700 hover:underline"
                    >
                      WhatsApp
                    </a>
                  )}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-slate-500">Email Address</dt>
                <dd className="font-medium text-[#142A48] mt-0.5 break-all">
                  {lead.email || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">City</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">{lead.city || '—'}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Company / Account</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">
                  {lead.companyOrOrg || 'Individual'}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-slate-500">Product / Service Interest</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">
                  {lead.productInterest || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Lead Source</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">{lead.source}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Campaign Name</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">{lead.campaignName || '—'}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Next Follow-up</dt>
                <dd className="font-mono-num font-medium text-[#142A48] mt-0.5">
                  {lead.nextFollowUpAt ? formatDateTime(lead.nextFollowUpAt, timezone) : 'Not scheduled'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Last Contacted</dt>
                <dd className="font-mono-num font-medium text-[#142A48] mt-0.5">
                  {lead.lastContactedAt ? formatDateTime(lead.lastContactedAt, timezone) : 'Not logged'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Created Date</dt>
                <dd className="font-mono-num text-slate-700 mt-0.5">
                  {formatDateTime(lead.createdAt, timezone)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Last Updated</dt>
                <dd className="font-mono-num text-slate-700 mt-0.5">
                  {formatDateTime(lead.updatedAt, timezone)}
                </dd>
              </div>
            </dl>

            {(lead.lostReason || lead.status === 'lost') && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs">
                <p className="font-medium text-red-900">Lost Reason</p>
                <p className="text-red-800 mt-0.5">
                  {lead.lostReason || 'Not specified — click Edit Lead to record lost reason.'}
                </p>
              </div>
            )}

            {(lead.source === 'Meta Ads' || lead.metaLeadId) && (
              <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 space-y-2 text-xs">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#142A48]">
                  Meta Lead Ads Attribution
                </p>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                  <div>
                    <dt className="text-slate-500">Platform</dt>
                    <dd className="font-medium text-[#142A48] capitalize">
                      {lead.metaPlatform || 'Unknown'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Instant Form</dt>
                    <dd className="font-medium text-[#142A48] truncate">
                      {lead.metaFormName || lead.metaFormId || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Ad Name / ID</dt>
                    <dd className="font-medium text-[#142A48] truncate">
                      {lead.metaAdName || lead.metaAdId || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Campaign ID</dt>
                    <dd className="font-mono-num text-slate-700 truncate">
                      {lead.metaCampaignId || '—'}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-slate-500">Provider Leadgen ID</dt>
                    <dd className="font-mono-num text-slate-700 break-all">
                      {lead.metaLeadId || '—'}
                    </dd>
                  </div>
                </dl>
              </div>
            )}

            {(lead.source === 'Google Ads' || lead.googleLeadId) && (
              <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 space-y-2 text-xs">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#142A48]">
                  Google Ads Lead Form Attribution
                </p>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                  <div>
                    <dt className="text-slate-500">Form ID</dt>
                    <dd className="font-mono-num font-medium text-[#142A48] truncate">
                      {lead.googleFormId || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Campaign ID</dt>
                    <dd className="font-mono-num font-medium text-[#142A48] truncate">
                      {lead.googleCampaignId || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Ad Group ID</dt>
                    <dd className="font-mono-num text-slate-700 truncate">
                      {lead.googleAdGroupId || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Creative ID</dt>
                    <dd className="font-mono-num text-slate-700 truncate">
                      {lead.googleCreativeId || '—'}
                    </dd>
                  </div>
                  <div className="col-span-2">
                    <dt className="text-slate-500">Google Provider Lead ID</dt>
                    <dd className="font-mono-num text-slate-700 break-all">
                      {lead.googleLeadId || '—'}
                    </dd>
                  </div>
                </dl>
              </div>
            )}

            {(lead.utmSource ||
              lead.utmMedium ||
              lead.utmCampaign ||
              lead.utmContent ||
              lead.utmTerm ||
              lead.gclid ||
              lead.consentGiven !== undefined) && (
              <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 space-y-2 text-xs">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#142A48]">
                  Website UTM, GCLID &amp; Consent Attribution
                </p>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                  {lead.utmSource && (
                    <div>
                      <dt className="text-slate-500">UTM Source</dt>
                      <dd className="font-medium text-[#142A48] truncate">{lead.utmSource}</dd>
                    </div>
                  )}
                  {lead.utmMedium && (
                    <div>
                      <dt className="text-slate-500">UTM Medium</dt>
                      <dd className="font-medium text-[#142A48] truncate">{lead.utmMedium}</dd>
                    </div>
                  )}
                  {lead.utmCampaign && (
                    <div>
                      <dt className="text-slate-500">UTM Campaign</dt>
                      <dd className="font-medium text-[#142A48] truncate">{lead.utmCampaign}</dd>
                    </div>
                  )}
                  {lead.utmContent && (
                    <div>
                      <dt className="text-slate-500">UTM Content</dt>
                      <dd className="font-medium text-[#142A48] truncate">{lead.utmContent}</dd>
                    </div>
                  )}
                  {lead.utmTerm && (
                    <div className="col-span-2">
                      <dt className="text-slate-500">UTM Term</dt>
                      <dd className="font-medium text-[#142A48] break-words">{lead.utmTerm}</dd>
                    </div>
                  )}
                  {lead.gclid && (
                    <div className="col-span-2">
                      <dt className="text-slate-500">Google Click ID (GCLID)</dt>
                      <dd className="font-mono-num text-slate-700 break-all">{lead.gclid}</dd>
                    </div>
                  )}
                  {lead.consentGiven !== undefined && (
                    <div className="col-span-2">
                      <dt className="text-slate-500">Marketing / Contact Consent</dt>
                      <dd className="font-medium text-[#142A48]">
                        {lead.consentGiven ? 'Consent Recorded' : 'Not Checked'}
                        {lead.consentText ? ` — ${lead.consentText}` : ''}
                      </dd>
                    </div>
                  )}
                </dl>
              </div>
            )}

            <div className="pt-3 border-t border-slate-100">
              <p className="text-[11px] font-medium text-slate-500 mb-1">Lead Notes</p>
              <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                {lead.notesSummary || 'No summary notes added yet.'}
              </p>
            </div>
          </div>

          {/* Manual Interaction Logger */}
          <form
            onSubmit={handleLogInteraction}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-1.5">
                <MessageSquarePlus className="w-4 h-4" />
                <span>Log Customer Interaction</span>
              </h3>
              <select
                aria-label="Interaction channel"
                value={noteChannel}
                onChange={(e) =>
                  setNoteChannel(e.target.value as Exclude<InteractionChannel, 'activity'>)
                }
                className="text-xs px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
              >
                <option value="call">Phone Call</option>
                <option value="whatsapp">WhatsApp Chat</option>
                <option value="meeting">Meeting / Demo</option>
                <option value="email">Email</option>
                <option value="note">Internal Note</option>
              </select>
            </div>

            <div className="p-2.5 rounded-lg bg-[#F5F7FA] border border-slate-200 text-[11px] text-slate-600 flex items-start gap-2">
              <Info className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-0.5" />
              <span>
                Calls and WhatsApp chats open in your device app and are not automatically
                recorded. Log outcomes manually here to update the lead timeline and last contacted
                date.
              </span>
            </div>

            <textarea
              required
              minLength={2}
              maxLength={2000}
              rows={3}
              disabled={busy || isReadOnlyForExec}
              value={noteSummary}
              onChange={(e) => setNoteSummary(e.target.value)}
              placeholder="Summary of call, WhatsApp reply, pricing feedback, or buyer questions..."
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48] disabled:bg-slate-50"
            />
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={120}
                disabled={busy || isReadOnlyForExec}
                value={noteOutcome}
                onChange={(e) => setNoteOutcome(e.target.value)}
                placeholder="Outcome (e.g., Connected, Callback requested, Shared quote)"
                className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
              <button
                type="submit"
                disabled={busy || isReadOnlyForExec}
                className="px-4 py-2 text-xs font-medium text-white rounded-lg whitespace-nowrap disabled:opacity-60"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                Log Entry
              </button>
            </div>
          </form>

          {/* Schedule Follow-up Card */}
          <form
            onSubmit={handleScheduleFollowUp}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-1.5">
                <CalendarPlus className="w-4 h-4" />
                <span>Schedule Next Follow-up</span>
              </h3>
              <span className="text-[11px] font-mono-num text-slate-400">{timezone}</span>
            </div>

            {automationNotice && (
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900">
                {automationNotice}
              </div>
            )}

            {getLeadOptOutNotices(lead).length > 0 && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                Communication preferences: {getLeadOptOutNotices(lead).join(' · ')}.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="datetime-local"
                required
                disabled={busy || isReadOnlyForExec}
                value={followUpDue}
                onChange={(e) => setFollowUpDue(e.target.value)}
                className="px-2.5 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
              <select
                aria-label="Follow-up type"
                disabled={busy || isReadOnlyForExec}
                value={followUpType}
                onChange={(e) => setFollowUpType(e.target.value as FollowUpType)}
                className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
              >
                {PRIMARY_FOLLOW_UP_TYPES.map((ft) => (
                  <option key={ft} value={ft}>
                    {FOLLOW_UP_TYPE_META[ft].label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center">
              <select
                aria-label="Follow-up priority"
                disabled={busy || isReadOnlyForExec}
                value={followUpPriority}
                onChange={(e) => setFollowUpPriority(e.target.value as FollowUpPriority)}
                className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
              >
                <option value="high">High Priority</option>
                <option value="medium">Medium Priority</option>
                <option value="low">Low Priority</option>
              </select>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={busy || isReadOnlyForExec}
                  checked={followUpAgreed}
                  onChange={(e) => setFollowUpAgreed(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Customer-agreed date</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={500}
                disabled={busy || isReadOnlyForExec}
                value={followUpNote}
                onChange={(e) => setFollowUpNote(e.target.value)}
                placeholder="Agenda or talking points..."
                className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
              <button
                type="submit"
                disabled={busy || isReadOnlyForExec}
                className="px-4 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 whitespace-nowrap disabled:opacity-60"
              >
                Schedule
              </button>
            </div>
          </form>
        </div>

        {/* Right Column: Activity Timeline, Call History, Communication Notes & Follow-ups */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl flex flex-col overflow-hidden">
          <div className="px-5 pt-4 border-b border-slate-200 flex items-center gap-1 overflow-x-auto">
            {(
              [
                { id: 'activity', label: `Activity History (${interactions.length})` },
                { id: 'calls', label: `Call History (${callHistory.length})` },
                { id: 'notes', label: `Communication Notes (${communicationNotes.length})` },
                { id: 'followups', label: `Follow-up Schedule (${leadFollowUps.length})` },
              ] as Array<{ id: HistoryTab; label: string }>
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                    active
                      ? 'text-[#142A48] border-[#142A48]'
                      : 'text-slate-500 border-transparent hover:text-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="p-5 flex-1">
            {activeTab === 'followups' ? (
              leadFollowUps.length === 0 ? (
                <div className="py-12 text-center">
                  <CalendarClock className="w-7 h-7 text-slate-300 mx-auto mb-2" />
                  <p className="text-xs font-medium text-slate-700">No follow-ups scheduled</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Use the Schedule Next Follow-up card on the left to add a reminder.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {leadFollowUps.map((fu) => {
                    const isOverdue = classifyFollowUpTab(fu, new Date(), timezone) === 'overdue';
                    const pMeta = FOLLOW_UP_PRIORITY_META[fu.priority || 'medium'];
                    return (
                      <div
                        key={fu.id}
                        className={`p-3.5 rounded-lg border flex items-start justify-between gap-3 ${
                          isOverdue && currentTemp === 'hot'
                            ? 'bg-red-50/60 border-red-200'
                            : 'bg-[#F5F7FA] border-slate-200'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-semibold text-[#142A48]">
                              {getFollowUpTypeLabel(fu.type)}
                            </span>
                            <span className={`text-[11px] font-semibold ${pMeta.textClass}`}>
                              · {pMeta.label}
                            </span>
                            <span
                              className={`font-mono-num text-xs ${
                                isOverdue ? 'text-red-700 font-semibold' : 'text-slate-600'
                              }`}
                            >
                              {formatDateTime(fu.dueAt, timezone)}
                              {isOverdue ? ' (Overdue)' : ''}
                            </span>
                            <span
                              className={`text-[11px] font-medium capitalize ${
                                fu.status === 'completed'
                                  ? 'text-emerald-700'
                                  : fu.status === 'cancelled'
                                    ? 'text-slate-400'
                                    : 'text-amber-700'
                              }`}
                            >
                              · {fu.status}
                            </span>
                          </div>
                          {fu.note && <p className="text-xs text-slate-700 mt-1">{fu.note}</p>}
                          <p className="text-[11px] text-slate-500 mt-1">
                            Owner: {fu.assignedToName}
                            {fu.isCustomerAgreed ? ' · Customer-agreed date' : ''}
                          </p>
                        </div>

                        {fu.status === 'pending' && !isReadOnlyForExec && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleFollowUpStatus(fu, 'completed')}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>Done</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleFollowUpStatus(fu, 'cancelled')}
                              className="px-2 py-1 text-[11px] text-slate-500 hover:text-slate-800"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              (() => {
                const list =
                  activeTab === 'calls'
                    ? callHistory
                    : activeTab === 'notes'
                      ? communicationNotes
                      : interactions;

                if (list.length === 0) {
                  return (
                    <div className="py-12 text-center">
                      <Clock className="w-7 h-7 text-slate-300 mx-auto mb-2" />
                      <p className="text-xs font-medium text-slate-700">
                        {activeTab === 'calls'
                          ? 'No phone calls logged yet'
                          : activeTab === 'notes'
                            ? 'No communication notes logged yet'
                            : 'No activity recorded yet'}
                      </p>
                      <p className="text-xs text-slate-500 mt-1">
                        Log a manual call, WhatsApp chat, or note from the panel on the left.
                      </p>
                    </div>
                  );
                }

                return (
                  <div className="space-y-3">
                    {list.map((item) => {
                      const isSystemActivity = item.channel === 'activity';
                      return (
                        <div
                          key={item.id}
                          className={`p-3.5 rounded-lg border ${
                            isSystemActivity
                              ? 'bg-white border-slate-200'
                              : 'bg-[#F5F7FA] border-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 mb-1.5">
                            <div className="flex items-center gap-1.5 font-medium text-[#142A48]">
                              {item.channel === 'call' && (
                                <Phone className="w-3.5 h-3.5 text-blue-700" />
                              )}
                              {item.channel === 'whatsapp' && (
                                <MessageCircle className="w-3.5 h-3.5 text-emerald-700" />
                              )}
                              <span className="capitalize">
                                {item.channel === 'activity' ? 'Activity' : item.channel}
                              </span>
                              <span className="text-slate-400">·</span>
                              <span>{item.authorName}</span>
                            </div>
                            <span className="font-mono-num shrink-0">
                              {formatDateTime(item.createdAt, timezone)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                            {item.summary}
                          </p>
                          {item.outcome && (
                            <p className="text-[11px] text-slate-500 mt-1.5">
                              Outcome: <span className="font-medium text-slate-700">{item.outcome}</span>
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
