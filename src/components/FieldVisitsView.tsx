import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  MapPin,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
  UserCheck,
  WifiOff,
  X,
} from 'lucide-react';
import {
  buildGoogleMapsCoordinateUrl,
  calculateMeetingDurationMinutes,
  captureBrowserLocation,
  DEFAULT_WORKFORCE_TIMEZONE,
  FIELD_MEETING_STATUS_META,
  formatMinutesAsHoursMinutes,
  formatTimeInTimezone,
  getDateYmdInTimezone,
  LOCATION_DISCLOSURE_NOTICE,
  MEETING_OUTCOMES,
  OUTCOMES_REQUIRING_NEXT_FOLLOWUP,
  validateMeetingReportSubmission,
} from '../lib/workforceEngine';
import {
  endFieldMeeting,
  reassignFieldMeeting,
  saveMeetingReportDraft,
  scheduleFieldMeeting,
  startFieldMeeting,
  submitMeetingReport,
  updateFieldMeetingStatus,
  type MeetingReportDraftInput,
  type WorkforceDataBundle,
} from '../services/workforceService';
import type {
  Company,
  CompanyMember,
  FieldMeeting,
  FieldMeetingStatus,
  Lead,
  LeadTemperature,
  LocationCapture,
  MeetingOutcome,
  MeetingPriority,
  TenantRole,
} from '../types/crm';

interface FieldVisitsViewProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  currentMember: CompanyMember;
  members: CompanyMember[];
  leads: Lead[];
  bundle: WorkforceDataBundle;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onDataMutated: () => void;
}

export function FieldVisitsView({
  company,
  role,
  currentUid,
  currentMember,
  members,
  leads,
  bundle,
  loading,
  onRefresh,
  onDataMutated,
}: FieldVisitsViewProps) {
  const isAdmin = role === 'client_admin';
  const isManager = role === 'sales_manager';
  const canManageTeam = isAdmin || isManager;
  const canScheduleVisit = canManageTeam || bundle.settings.allowFieldExecSelfSchedule;
  const tz = bundle.settings.timezone || company.timezone || DEFAULT_WORKFORCE_TIMEZONE;

  const [nowTick, setNowTick] = useState(() => Date.now());
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Filters
  const [dateFilter, setDateFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | FieldMeetingStatus>('all');
  const [employeeFilter, setEmployeeFilter] = useState<string>('all');

  // Schedule / Unscheduled Meeting Modal
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [isUnscheduledMode, setIsUnscheduledMode] = useState(false);
  const [schedLeadId, setSchedLeadId] = useState('');
  const [schedCustomerName, setSchedCustomerName] = useState('');
  const [schedCustomerOrg, setSchedCustomerOrg] = useState('');
  const [schedCustomerPhone, setSchedCustomerPhone] = useState('');
  const [schedTitle, setSchedTitle] = useState('');
  const [schedPurpose, setSchedPurpose] = useState('');
  const [schedAddress, setSchedAddress] = useState('');
  const [schedAssigneeUid, setSchedAssigneeUid] = useState(currentUid);
  const [schedDate, setSchedDate] = useState(() => getDateYmdInTimezone(Date.now(), tz));
  const [schedTime, setSchedTime] = useState('11:00');
  const [schedPriority, setSchedPriority] = useState<MeetingPriority>('medium');

  // Reassign / Reschedule / Cancel Modal
  const [actionMeeting, setActionMeeting] = useState<{
    meeting: FieldMeeting;
    mode: 'reassign' | 'reschedule' | 'cancel';
  } | null>(null);
  const [reassignUid, setReassignUid] = useState('');
  const [reschedDate, setReschedDate] = useState('');
  const [reschedTime, setReschedTime] = useState('11:00');
  const [cancelReason, setCancelReason] = useState('');

  // Location exception modal for Start / End Meeting
  const [pendingLocMeeting, setPendingLocMeeting] = useState<{
    meeting: FieldMeeting;
    action: 'start' | 'end';
    captured: LocationCapture;
  } | null>(null);
  const [locExceptionReason, setLocExceptionReason] = useState('');

  // Mandatory Meeting Report Modal
  const [reportMeeting, setReportMeeting] = useState<FieldMeeting | null>(null);
  const [reportDraft, setReportDraft] = useState<MeetingReportDraftInput>({
    customerMet: true,
    outcome: 'Customer Interested',
    detailedRemarks: '',
    customerRequirements: '',
    customerObjections: '',
    productServiceDiscussed: '',
    expectedDealValue: 0,
    updatedLeadTemperature: 'warm',
    updatedSalesStage: company.pipelineStages[0] || 'Contacted',
    nextFollowUpDate: '',
    attachmentLabel: '',
  });
  const [reportValidationErrors, setReportValidationErrors] = useState<string[]>([]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 20000);
    const onOn = () => setIsOnline(true);
    const onOff = () => setIsOnline(false);
    window.addEventListener('online', onOn);
    window.addEventListener('offline', onOff);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('online', onOn);
      window.removeEventListener('offline', onOff);
    };
  }, []);

  const assignableMembers = useMemo(() => {
    const active = members.filter((m) => m.status === 'active');
    if (isAdmin) return active;
    if (isManager) {
      return active.filter(
        (m) => (m.uid || m.id) === currentUid || m.reportingManagerUid === currentUid
      );
    }
    return active.filter((m) => (m.uid || m.id) === currentUid);
  }, [members, isAdmin, isManager, currentUid]);

  const myActiveMeeting = useMemo(
    () =>
      bundle.meetings.find(
        (m) => m.assignedEmployeeUid === currentUid && m.status === 'in_progress'
      ) || null,
    [bundle.meetings, currentUid]
  );

  const myAwaitingRemarksMeetings = useMemo(
    () =>
      bundle.meetings.filter(
        (m) => m.assignedEmployeeUid === currentUid && m.status === 'awaiting_remarks'
      ),
    [bundle.meetings, currentUid]
  );

  const myActiveAttendance = useMemo(
    () =>
      bundle.sessions.find((s) => s.employeeUid === currentUid && s.isActive) || null,
    [bundle.sessions, currentUid]
  );

  const reportByMeetingId = useMemo(() => {
    const map = new Map(bundle.reports.map((r) => [r.meetingId, r]));
    return map;
  }, [bundle.reports]);

  const filteredMeetings = useMemo(() => {
    return bundle.meetings.filter((m) => {
      if (dateFilter && m.scheduledDate !== dateFilter) return false;
      if (statusFilter !== 'all' && m.status !== statusFilter) return false;
      if (employeeFilter !== 'all' && m.assignedEmployeeUid !== employeeFilter) return false;
      return true;
    });
  }, [bundle.meetings, dateFilter, statusFilter, employeeFilter]);

  const openReportModalForMeeting = (meeting: FieldMeeting) => {
    const existingReport = reportByMeetingId.get(meeting.id);
    const linkedLead = leads.find((l) => l.id === meeting.leadId);
    setReportMeeting(meeting);
    setReportValidationErrors([]);
    if (existingReport) {
      setReportDraft({
        customerMet: existingReport.customerMet,
        outcome: existingReport.outcome,
        detailedRemarks: existingReport.detailedRemarks,
        customerRequirements: existingReport.customerRequirements,
        customerObjections: existingReport.customerObjections,
        productServiceDiscussed: existingReport.productServiceDiscussed,
        expectedDealValue: existingReport.expectedDealValue,
        updatedLeadTemperature: existingReport.updatedLeadTemperature,
        updatedSalesStage:
          existingReport.updatedSalesStage || linkedLead?.stage || company.pipelineStages[0] || '',
        nextFollowUpDate: existingReport.nextFollowUpDate,
        attachmentLabel: existingReport.attachmentLabel,
      });
    } else {
      setReportDraft({
        customerMet: true,
        outcome: 'Customer Interested',
        detailedRemarks: '',
        customerRequirements: '',
        customerObjections: '',
        productServiceDiscussed: linkedLead?.productInterest || '',
        expectedDealValue: linkedLead?.expectedDealValue ?? linkedLead?.dealValueInr ?? 0,
        updatedLeadTemperature:
          (linkedLead?.lead_temperature || linkedLead?.temperature || 'warm') as LeadTemperature,
        updatedSalesStage: linkedLead?.stage || company.pipelineStages[0] || 'Contacted',
        nextFollowUpDate: '',
        attachmentLabel: '',
      });
    }
  };

  const openScheduleModal = (unscheduled: boolean) => {
    setIsUnscheduledMode(unscheduled);
    setSchedLeadId('');
    setSchedCustomerName('');
    setSchedCustomerOrg('');
    setSchedCustomerPhone('');
    setSchedTitle(unscheduled ? 'Unscheduled Field Visit' : '');
    setSchedPurpose('');
    setSchedAddress('');
    setSchedAssigneeUid(currentUid);
    setSchedDate(getDateYmdInTimezone(Date.now(), tz));
    setSchedTime(new Date().toTimeString().slice(0, 5));
    setSchedPriority('medium');
    setShowScheduleModal(true);
  };

  const handleSelectLeadForSchedule = (leadId: string) => {
    setSchedLeadId(leadId);
    const lead = leads.find((l) => l.id === leadId);
    if (lead) {
      setSchedCustomerName(lead.fullName);
      setSchedCustomerOrg(lead.companyOrOrg || '');
      setSchedCustomerPhone(lead.phone || '');
      if (!schedTitle || schedTitle === 'Unscheduled Field Visit') {
        setSchedTitle(`Customer Visit — ${lead.fullName}`);
      }
      if (!schedAddress && lead.city) {
        setSchedAddress(lead.city);
      }
    }
  };

  const handleCreateMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setFeedback({ type: 'error', text: 'Reconnect to schedule or log a field visit.' });
      return;
    }
    const assignee =
      assignableMembers.find((m) => (m.uid || m.id) === schedAssigneeUid) || currentMember;
    const lead = leads.find((l) => l.id === schedLeadId) || null;
    setBusyAction('schedule');
    setFeedback(null);
    try {
      await scheduleFieldMeeting({
        companyId: company.id,
        lead,
        customerName: schedCustomerName.trim() || lead?.fullName || 'Customer',
        customerOrganization: schedCustomerOrg.trim(),
        customerPhone: schedCustomerPhone.trim(),
        meetingTitle: schedTitle.trim() || 'Customer Field Visit',
        purpose: schedPurpose.trim(),
        locationAddress: schedAddress.trim(),
        assignee,
        assignedByName: currentMember.displayName,
        scheduledDate: schedDate,
        scheduledTime: schedTime,
        priority: schedPriority,
        isUnscheduled: isUnscheduledMode,
        timezone: tz,
      });
      setShowScheduleModal(false);
      setFeedback({
        type: 'success',
        text: isUnscheduledMode
          ? 'Unscheduled field visit created. Press Start Meeting when you begin.'
          : `Meeting scheduled and assigned to ${assignee.displayName}.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to schedule field meeting.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const executeStartOrEndMeeting = async (
    meeting: FieldMeeting,
    action: 'start' | 'end',
    locationOverride?: LocationCapture
  ) => {
    if (!isOnline) {
      setFeedback({
        type: 'error',
        text: 'Offline detected. Meeting start/end is never confirmed until the server saves your timestamp.',
      });
      return;
    }
    setBusyAction(`${action}_${meeting.id}`);
    setFeedback(null);
    try {
      let location: LocationCapture | null = locationOverride || null;
      if (!location) {
        location = await captureBrowserLocation({
          mode: bundle.settings.locationCaptureMode,
          maxAccuracyMeters: bundle.settings.locationMaxAccuracyMeters,
        });
        if (
          bundle.settings.locationCaptureMode === 'required_with_exception' &&
          location.status !== 'captured'
        ) {
          setPendingLocMeeting({ meeting, action, captured: location });
          setLocExceptionReason('');
          setBusyAction(null);
          return;
        }
      }

      if (action === 'start') {
        await startFieldMeeting({
          companyId: company.id,
          meeting,
          location,
          timezone: tz,
        });
        setFeedback({
          type: 'success',
          text: `Meeting "${meeting.meetingTitle}" started with server timestamp.`,
        });
        await onRefresh();
      } else {
        const res = await endFieldMeeting({
          companyId: company.id,
          meeting,
          location,
          timezone: tz,
        });
        const updatedMeeting: FieldMeeting = {
          ...meeting,
          status: 'awaiting_remarks',
          durationMinutes: res.durationMinutes,
          endedAtIso: new Date().toISOString(),
          endLocation: location,
        };
        setFeedback({
          type: 'success',
          text: `Meeting ended (${res.durationMinutes} min). Please complete the mandatory meeting report below.`,
        });
        await onRefresh();
        openReportModalForMeeting(updatedMeeting);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : `Unable to ${action} meeting.`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmLocationException = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingLocMeeting) return;
    if (locExceptionReason.trim().length < 5) {
      setFeedback({ type: 'error', text: 'Provide a reason (at least 5 characters) to continue.' });
      return;
    }
    const loc: LocationCapture = {
      ...pendingLocMeeting.captured,
      exceptionReason: locExceptionReason.trim(),
      requiresReview: true,
    };
    const { meeting, action } = pendingLocMeeting;
    setPendingLocMeeting(null);
    await executeStartOrEndMeeting(meeting, action, loc);
  };

  const handleSaveReportDraft = async () => {
    if (!reportMeeting) return;
    setBusyAction('save_draft');
    setReportValidationErrors([]);
    try {
      await saveMeetingReportDraft({
        companyId: company.id,
        meeting: reportMeeting,
        draft: reportDraft,
      });
      setFeedback({
        type: 'success',
        text: 'Meeting report draft saved. Status remains Awaiting Remarks until final submission.',
      });
      setReportMeeting(null);
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save draft.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitFinalReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportMeeting) return;
    const validation = validateMeetingReportSubmission({
      customerMet: reportDraft.customerMet,
      outcome: reportDraft.outcome,
      detailedRemarks: reportDraft.detailedRemarks,
      nextFollowUpDate: reportDraft.nextFollowUpDate,
    });
    if (!validation.valid) {
      setReportValidationErrors(validation.errors);
      return;
    }

    setBusyAction('submit_report');
    setReportValidationErrors([]);
    try {
      const res = await submitMeetingReport({
        companyId: company.id,
        meeting: reportMeeting,
        input: reportDraft,
        timezone: tz,
      });
      setReportMeeting(null);
      setFeedback({
        type: 'success',
        text: `Meeting marked Completed.${res.leadUpdated ? ' Associated lead updated.' : ''}${
          res.followUpCreated ? ' Next follow-up task scheduled.' : ''
        }`,
      });
      await onRefresh();
      onDataMutated();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit meeting report.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleMeetingAdminAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionMeeting) return;
    setBusyAction('admin_meeting_action');
    setFeedback(null);
    try {
      if (actionMeeting.mode === 'reassign') {
        const target = assignableMembers.find((m) => (m.uid || m.id) === reassignUid);
        if (!target) throw new Error('Select a valid team member.');
        await reassignFieldMeeting(company.id, actionMeeting.meeting.id, target);
        setFeedback({ type: 'success', text: `Meeting reassigned to ${target.displayName}.` });
      } else if (actionMeeting.mode === 'reschedule') {
        await updateFieldMeetingStatus(company.id, actionMeeting.meeting, {
          status: 'rescheduled',
          scheduledDate: reschedDate,
          scheduledTime: reschedTime,
        });
        setFeedback({
          type: 'success',
          text: `Meeting rescheduled to ${reschedDate} ${reschedTime}.`,
        });
      } else {
        await updateFieldMeetingStatus(company.id, actionMeeting.meeting, {
          status: 'cancelled',
          cancellationReason: cancelReason.trim() || 'Cancelled',
        });
        setFeedback({ type: 'success', text: 'Meeting cancelled.' });
      }
      setActionMeeting(null);
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Action failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const requiresFollowUp = OUTCOMES_REQUIRING_NEXT_FOLLOWUP.has(reportDraft.outcome);

  return (
    <div className="space-y-6 pb-20 md:pb-4">
      {!isOnline && (
        <div className="p-3.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs flex items-center gap-2.5">
          <WifiOff className="w-4 h-4 shrink-0 text-amber-700" />
          <span>
            Offline mode detected. Active meetings remain saved on the server — reconnect
            before pressing Start Meeting, End Meeting, or Submit Remarks.
          </span>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-4 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* PROMINENT ACTIVE MEETING BANNER (Persists across refresh & logout!) */}
      {myActiveMeeting && (
        <div className="rounded-2xl border-2 border-blue-600 bg-blue-50 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-2.5 w-2.5 rounded-full bg-blue-600 animate-pulse" />
              <span className="text-xs font-bold uppercase tracking-wider text-blue-900">
                Active Field Meeting In Progress
              </span>
            </div>
            <h2 className="font-display text-lg font-semibold text-[#142A48]">
              {myActiveMeeting.meetingTitle} — {myActiveMeeting.customerName}
            </h2>
            <p className="text-xs text-slate-700">
              Started at{' '}
              <strong className="font-mono-num">
                {formatTimeInTimezone(myActiveMeeting.startedAt, myActiveMeeting.startedAtIso, tz)}
              </strong>{' '}
              · Elapsed:{' '}
              <strong className="font-mono-num">
                {formatMinutesAsHoursMinutes(
                  calculateMeetingDurationMinutes(
                    myActiveMeeting.startedAt,
                    myActiveMeeting.startedAtIso,
                    null,
                    '',
                    nowTick
                  )
                )}
              </strong>{' '}
              (final duration calculated from persisted server timestamps)
            </p>
          </div>
          <button
            type="button"
            disabled={busyAction !== null || !isOnline}
            onClick={() => void executeStartOrEndMeeting(myActiveMeeting, 'end')}
            className="inline-flex items-center justify-center gap-2 px-5 py-3.5 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-sm shrink-0 disabled:opacity-50"
          >
            <Square className="w-4 h-4 fill-current" />
            <span>
              {busyAction === `end_${myActiveMeeting.id}` ? 'Ending Meeting...' : 'End Meeting'}
            </span>
          </button>
        </div>
      )}

      {/* AWAITING REMARKS REMINDER BANNER */}
      {myAwaitingRemarksMeetings.length > 0 && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-950">
              <p className="font-semibold">
                {myAwaitingRemarksMeetings.length} ended meeting
                {myAwaitingRemarksMeetings.length > 1 ? 's' : ''} awaiting mandatory report
              </p>
              <p className="mt-0.5">
                Meetings cannot be marked Completed until mandatory post-meeting remarks and
                outcomes are submitted.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => openReportModalForMeeting(myAwaitingRemarksMeetings[0])}
            className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 rounded-lg shrink-0"
          >
            Submit Remarks Now
          </button>
        </div>
      )}

      {/* Header Actions & Filters */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-[#142A48]">
              Field Sales Visits & Customer Meetings ({filteredMeetings.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {!myActiveAttendance
                ? 'Reminder: Check In for work attendance before starting a customer field meeting.'
                : 'Checked in for work. Start a meeting to capture server start time and optional GPS.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canScheduleVisit && (
              <>
                <button
                  type="button"
                  onClick={() => openScheduleModal(false)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium text-white rounded-xl"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Plus className="w-4 h-4" />
                  <span>{canManageTeam ? 'Schedule & Assign' : 'Schedule Meeting'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => openScheduleModal(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium text-[#142A48] bg-slate-100 hover:bg-slate-200 rounded-xl"
                >
                  <MapPin className="w-4 h-4" />
                  <span>Unscheduled Visit</span>
                </button>
              </>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void onRefresh()}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-xl hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-100">
          <input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            aria-label="Filter visits by date"
            className="px-3 py-2 text-xs font-mono-num border border-slate-200 rounded-lg"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | FieldMeetingStatus)}
            className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
          >
            <option value="all">All Statuses</option>
            <option value="scheduled">Scheduled</option>
            <option value="in_progress">In Progress</option>
            <option value="awaiting_remarks">Awaiting Remarks</option>
            <option value="completed">Completed</option>
            <option value="rescheduled">Rescheduled</option>
            <option value="cancelled">Cancelled</option>
            <option value="missed">Missed</option>
          </select>
          {canManageTeam ? (
            <select
              value={employeeFilter}
              onChange={(e) => setEmployeeFilter(e.target.value)}
              className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg"
            >
              <option value="all">All Visible Employees</option>
              {assignableMembers.map((m) => (
                <option key={m.id} value={m.uid || m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          ) : (
            <div className="flex items-center text-[11px] text-slate-500 px-2">
              Showing meetings assigned to {currentMember.displayName}
            </div>
          )}
        </div>

        {bundle.settings.locationCaptureMode !== 'off' && (
          <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>{LOCATION_DISCLOSURE_NOTICE}</span>
          </p>
        )}
      </div>

      {/* Meetings Card List (Mobile-First Cards) */}
      {filteredMeetings.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-2">
          <CalendarClock className="w-8 h-8 text-slate-300 mx-auto" />
          <p className="text-sm font-medium text-[#142A48]">No field visits match your filters</p>
          <p className="text-xs text-slate-500">
            Schedule a customer visit or log an unscheduled field meeting to begin tracking.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredMeetings.map((mtg) => {
            const isAssignedToMe = mtg.assignedEmployeeUid === currentUid;
            const startMapUrl = buildGoogleMapsCoordinateUrl(
              mtg.startLocation?.latitude,
              mtg.startLocation?.longitude
            );
            const endMapUrl = buildGoogleMapsCoordinateUrl(
              mtg.endLocation?.latitude,
              mtg.endLocation?.longitude
            );
            const report = reportByMeetingId.get(mtg.id);

            return (
              <div
                key={mtg.id}
                className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span
                          className={`inline-flex px-2 py-0.5 text-[11px] font-medium rounded border ${FIELD_MEETING_STATUS_META[mtg.status].toneClass}`}
                        >
                          {FIELD_MEETING_STATUS_META[mtg.status].label}
                        </span>
                        <span
                          className={`inline-flex px-2 py-0.5 text-[10px] font-semibold uppercase rounded border ${
                            mtg.priority === 'urgent' || mtg.priority === 'high'
                              ? 'bg-rose-50 text-rose-800 border-rose-200'
                              : 'bg-slate-50 text-slate-600 border-slate-200'
                          }`}
                        >
                          {mtg.priority}
                        </span>
                        {mtg.isUnscheduled && (
                          <span className="inline-flex px-2 py-0.5 text-[10px] font-medium rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                            Unscheduled
                          </span>
                        )}
                        {mtg.requiresReview && (
                          <span className="inline-flex px-2 py-0.5 text-[10px] font-medium rounded bg-amber-50 text-amber-800 border border-amber-300">
                            GPS Review
                          </span>
                        )}
                      </div>
                      <h3 className="font-display text-sm font-semibold text-[#142A48] truncate">
                        {mtg.meetingTitle}
                      </h3>
                      <p className="text-xs text-slate-600">
                        {mtg.customerName}
                        {mtg.customerOrganization ? ` · ${mtg.customerOrganization}` : ''}
                        {mtg.customerPhone ? ` · ${mtg.customerPhone}` : ''}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono-num text-xs font-semibold text-[#142A48]">
                        {mtg.scheduledDate}
                      </p>
                      <p className="font-mono-num text-[11px] text-slate-500">
                        {mtg.scheduledTime}
                      </p>
                    </div>
                  </div>

                  {mtg.locationAddress && (
                    <p className="text-xs text-slate-600 flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="truncate">{mtg.locationAddress}</span>
                    </p>
                  )}

                  {mtg.purpose && <p className="text-xs text-slate-500">{mtg.purpose}</p>}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 pt-1">
                    <span className="inline-flex items-center gap-1">
                      <UserCheck className="w-3.5 h-3.5 text-slate-400" />
                      {mtg.assignedEmployeeName}
                    </span>
                    {mtg.startedAtIso && (
                      <span className="inline-flex items-center gap-1 font-mono-num">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        Start {formatTimeInTimezone(mtg.startedAt, mtg.startedAtIso, tz)}
                        {mtg.endedAtIso
                          ? ` – End ${formatTimeInTimezone(mtg.endedAt, mtg.endedAtIso, tz)} (${formatMinutesAsHoursMinutes(mtg.durationMinutes)})`
                          : ''}
                      </span>
                    )}
                  </div>

                  {/* Authorized Location Links (Plain Google Maps coordinate URL — zero paid API) */}
                  {(canManageTeam || isAssignedToMe) && (startMapUrl || endMapUrl) && (
                    <div className="flex flex-wrap items-center gap-3 text-[11px] pt-1">
                      {startMapUrl && (
                        <a
                          href={startMapUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
                        >
                          <MapPin className="w-3 h-3" />
                          <span>
                            View Start Location
                            {mtg.startLocation?.accuracyMeters
                              ? ` (±${mtg.startLocation.accuracyMeters}m)`
                              : ''}
                          </span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {endMapUrl && (
                        <a
                          href={endMapUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
                        >
                          <MapPin className="w-3 h-3" />
                          <span>
                            View End Location
                            {mtg.endLocation?.accuracyMeters
                              ? ` (±${mtg.endLocation.accuracyMeters}m)`
                              : ''}
                          </span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  )}

                  {/* Completed Report Summary */}
                  {report && !report.isDraft && (
                    <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-emerald-900">
                          Outcome: {report.outcome}
                        </span>
                        <span className="text-[11px] font-medium uppercase text-emerald-800">
                          Temp: {report.updatedLeadTemperature}
                        </span>
                      </div>
                      <p className="text-slate-700 line-clamp-2">{report.detailedRemarks}</p>
                    </div>
                  )}
                </div>

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                  <div className="flex flex-wrap items-center gap-2">
                    {isAssignedToMe &&
                      (mtg.status === 'scheduled' || mtg.status === 'rescheduled') && (
                        <button
                          type="button"
                          disabled={busyAction !== null || !isOnline}
                          onClick={() => void executeStartOrEndMeeting(mtg, 'start')}
                          className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white rounded-xl disabled:opacity-50"
                          style={{ backgroundColor: 'var(--brand-primary)' }}
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>
                            {busyAction === `start_${mtg.id}` ? 'Starting...' : 'Start Meeting'}
                          </span>
                        </button>
                      )}

                    {isAssignedToMe && mtg.status === 'in_progress' && (
                      <button
                        type="button"
                        disabled={busyAction !== null || !isOnline}
                        onClick={() => void executeStartOrEndMeeting(mtg, 'end')}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 rounded-xl disabled:opacity-50"
                      >
                        <Square className="w-3.5 h-3.5 fill-current" />
                        <span>{busyAction === `end_${mtg.id}` ? 'Ending...' : 'End Meeting'}</span>
                      </button>
                    )}

                    {isAssignedToMe && mtg.status === 'awaiting_remarks' && (
                      <button
                        type="button"
                        onClick={() => openReportModalForMeeting(mtg)}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-xl"
                      >
                        <ClipboardCheck className="w-4 h-4" />
                        <span>{report?.isDraft ? 'Resume Draft Report' : 'Submit Remarks'}</span>
                      </button>
                    )}
                  </div>

                  {/* Manager / Self Secondary Actions */}
                  {(mtg.status === 'scheduled' || mtg.status === 'rescheduled') && (
                    <div className="flex items-center gap-3 text-xs">
                      {canManageTeam && (
                        <button
                          type="button"
                          onClick={() => {
                            setActionMeeting({ meeting: mtg, mode: 'reassign' });
                            setReassignUid(mtg.assignedEmployeeUid);
                          }}
                          className="text-slate-600 hover:text-[#142A48] font-medium"
                        >
                          Reassign
                        </button>
                      )}
                      {(canManageTeam || isAssignedToMe) && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setActionMeeting({ meeting: mtg, mode: 'reschedule' });
                              setReschedDate(mtg.scheduledDate);
                              setReschedTime(mtg.scheduledTime || '11:00');
                            }}
                            className="text-slate-600 hover:text-[#142A48] font-medium"
                          >
                            Reschedule
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActionMeeting({ meeting: mtg, mode: 'cancel' });
                              setCancelReason('');
                            }}
                            className="text-rose-700 hover:underline font-medium"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                      {canManageTeam && (
                        <button
                          type="button"
                          onClick={async () => {
                            await updateFieldMeetingStatus(company.id, mtg, { status: 'missed' });
                            await onRefresh();
                          }}
                          className="text-amber-700 hover:underline font-medium"
                        >
                          Mark Missed
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* SCHEDULE / UNSCHEDULED VISIT MODAL */}
      {showScheduleModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200 mb-4">
              <h3 className="font-display text-base font-semibold text-[#142A48]">
                {isUnscheduledMode ? 'Create Unscheduled Customer Visit' : 'Schedule Field Meeting'}
              </h3>
              <button
                type="button"
                onClick={() => setShowScheduleModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateMeeting} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Link Existing CRM Lead (Recommended)
                </label>
                <select
                  value={schedLeadId}
                  onChange={(e) => handleSelectLeadForSchedule(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="">Standalone / New Customer Visit</option>
                  {leads
                    .filter((l) => !l.isArchived)
                    .slice(0, 150)
                    .map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.fullName} {l.companyOrOrg ? `(${l.companyOrOrg})` : ''} · {l.stage}
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Customer Name *
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={schedCustomerName}
                    onChange={(e) => setSchedCustomerName(e.target.value)}
                    placeholder="e.g., Rajesh Sharma"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Customer Phone
                  </label>
                  <input
                    type="tel"
                    maxLength={32}
                    value={schedCustomerPhone}
                    onChange={(e) => setSchedCustomerPhone(e.target.value)}
                    placeholder="+91 98XXX XXXXX"
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Meeting Title *
                </label>
                <input
                  type="text"
                  required
                  maxLength={160}
                  value={schedTitle}
                  onChange={(e) => setSchedTitle(e.target.value)}
                  placeholder="e.g., Product Demo & Proposal Discussion"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Visit Location / Address
                </label>
                <input
                  type="text"
                  maxLength={300}
                  value={schedAddress}
                  onChange={(e) => setSchedAddress(e.target.value)}
                  placeholder="Customer office address, area, city"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Date *</label>
                  <input
                    type="date"
                    required
                    value={schedDate}
                    onChange={(e) => setSchedDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Time *</label>
                  <input
                    type="time"
                    required
                    value={schedTime}
                    onChange={(e) => setSchedTime(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                  <select
                    value={schedPriority}
                    onChange={(e) => setSchedPriority(e.target.value as MeetingPriority)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
              </div>
              {canManageTeam && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Assign To Field Executive
                  </label>
                  <select
                    value={schedAssigneeUid}
                    onChange={(e) => setSchedAssigneeUid(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  >
                    {assignableMembers.map((m) => (
                      <option key={m.id} value={m.uid || m.id}>
                        {m.displayName} ({m.branchName || 'Head Office'})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Agenda / Purpose
                </label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={schedPurpose}
                  onChange={(e) => setSchedPurpose(e.target.value)}
                  placeholder="Key objectives for this customer visit..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowScheduleModal(false)}
                  className="px-4 py-2 text-xs text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="px-4 py-2 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  {busyAction === 'schedule' ? 'Saving...' : 'Save Visit'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MANDATORY MEETING REPORT MODAL (Section 8) */}
      {reportMeeting && (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full p-6 max-h-[92vh] overflow-y-auto space-y-4">
            <div className="flex items-start justify-between pb-3 border-b border-slate-200">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-700">
                  Mandatory Post-Meeting Report · Awaiting Remarks
                </p>
                <h3 className="font-display text-lg font-semibold text-[#142A48]">
                  {reportMeeting.meetingTitle} ({reportMeeting.customerName})
                </h3>
                <p className="text-xs text-slate-500">
                  Recorded duration: {formatMinutesAsHoursMinutes(reportMeeting.durationMinutes)} ·
                  Final submission updates the linked lead and schedules next follow-up.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReportMeeting(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {reportValidationErrors.length > 0 && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 space-y-1">
                {reportValidationErrors.map((err, i) => (
                  <p key={i}>• {err}</p>
                ))}
              </div>
            )}

            <form onSubmit={handleSubmitFinalReport} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Customer Met? *
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setReportDraft((p) => ({ ...p, customerMet: true }))}
                      className={`flex-1 py-2 text-xs font-semibold rounded-lg border ${
                        reportDraft.customerMet
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      Yes — Met Customer
                    </button>
                    <button
                      type="button"
                      onClick={() => setReportDraft((p) => ({ ...p, customerMet: false }))}
                      className={`flex-1 py-2 text-xs font-semibold rounded-lg border ${
                        !reportDraft.customerMet
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      No — Unavailable
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Meeting Outcome *
                  </label>
                  <select
                    required
                    value={reportDraft.outcome}
                    onChange={(e) =>
                      setReportDraft((p) => ({ ...p, outcome: e.target.value as MeetingOutcome }))
                    }
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  >
                    {MEETING_OUTCOMES.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Detailed Meeting Remarks * (Mandatory)
                </label>
                <textarea
                  required
                  minLength={5}
                  maxLength={3000}
                  rows={3}
                  value={reportDraft.detailedRemarks}
                  onChange={(e) =>
                    setReportDraft((p) => ({ ...p, detailedRemarks: e.target.value }))
                  }
                  placeholder="Describe discussion points, customer feedback, decision makers met, and agreed next steps..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Customer Requirements
                  </label>
                  <textarea
                    rows={2}
                    maxLength={1500}
                    value={reportDraft.customerRequirements}
                    onChange={(e) =>
                      setReportDraft((p) => ({ ...p, customerRequirements: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Customer Objections
                  </label>
                  <textarea
                    rows={2}
                    maxLength={1500}
                    value={reportDraft.customerObjections}
                    onChange={(e) =>
                      setReportDraft((p) => ({ ...p, customerObjections: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Product / Service Discussed
                  </label>
                  <input
                    type="text"
                    maxLength={300}
                    value={reportDraft.productServiceDiscussed}
                    onChange={(e) =>
                      setReportDraft((p) => ({ ...p, productServiceDiscussed: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Expected Deal Value ({company.currency || 'INR'})
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={1000000000}
                    value={reportDraft.expectedDealValue}
                    onChange={(e) =>
                      setReportDraft((p) => ({
                        ...p,
                        expectedDealValue: Math.max(0, Number(e.target.value) || 0),
                      }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Updated Lead Temperature *
                  </label>
                  <select
                    value={reportDraft.updatedLeadTemperature}
                    onChange={(e) =>
                      setReportDraft((p) => ({
                        ...p,
                        updatedLeadTemperature: e.target.value as LeadTemperature,
                      }))
                    }
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="unclassified">Unclassified</option>
                    <option value="cold">Cold</option>
                    <option value="warm">Warm</option>
                    <option value="hot">Hot</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Updated Sales Stage
                  </label>
                  <select
                    value={reportDraft.updatedSalesStage}
                    onChange={(e) =>
                      setReportDraft((p) => ({ ...p, updatedSalesStage: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  >
                    {company.pipelineStages.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Next Follow-Up Date & Time {requiresFollowUp ? '*' : '(Optional)'}
                  </label>
                  <input
                    type="datetime-local"
                    required={requiresFollowUp}
                    value={reportDraft.nextFollowUpDate}
                    onChange={(e) =>
                      setReportDraft((p) => ({ ...p, nextFollowUpDate: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Optional Document / Photo Reference Note
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={reportDraft.attachmentLabel}
                  onChange={(e) =>
                    setReportDraft((p) => ({ ...p, attachmentLabel: e.target.value }))
                  }
                  placeholder="e.g., Proposal_v2.pdf shared on WhatsApp / Visiting card collected"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleSaveReportDraft()}
                  className="px-4 py-2.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl"
                >
                  {busyAction === 'save_draft' ? 'Saving Draft...' : 'Save Draft (Stay Awaiting)'}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReportMeeting(null)}
                    className="px-3.5 py-2.5 text-xs text-slate-600"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {busyAction === 'submit_report'
                        ? 'Finalizing...'
                        : 'Submit Final Report & Complete'}
                    </span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* REASSIGN / RESCHEDULE / CANCEL MODAL */}
      {actionMeeting && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-sm w-full p-5 space-y-4">
            <h3 className="font-display text-base font-semibold text-[#142A48] capitalize">
              {actionMeeting.mode} Field Meeting
            </h3>
            <form onSubmit={handleMeetingAdminAction} className="space-y-3">
              {actionMeeting.mode === 'reassign' && (
                <select
                  value={reassignUid}
                  onChange={(e) => setReassignUid(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  {assignableMembers.map((m) => (
                    <option key={m.id} value={m.uid || m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              )}
              {actionMeeting.mode === 'reschedule' && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="date"
                    required
                    value={reschedDate}
                    onChange={(e) => setReschedDate(e.target.value)}
                    className="px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                  <input
                    type="time"
                    required
                    value={reschedTime}
                    onChange={(e) => setReschedTime(e.target.value)}
                    className="px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              )}
              {actionMeeting.mode === 'cancel' && (
                <textarea
                  rows={2}
                  required
                  maxLength={300}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Reason for cancellation..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setActionMeeting(null)}
                  className="px-3 py-2 text-xs text-slate-600"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="px-4 py-2 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  Confirm
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* LOCATION EXCEPTION MODAL FOR MEETING START/END */}
      {pendingLocMeeting && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-5 space-y-4">
            <div className="flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-base font-semibold text-[#142A48]">
                  Meeting Location Capture ({pendingLocMeeting.captured.status})
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Browser GPS could not capture accurate coordinates for{' '}
                  {pendingLocMeeting.action === 'start' ? 'Start Meeting' : 'End Meeting'}. Provide
                  a short exception reason to proceed and flag this visit for manager review.
                </p>
              </div>
            </div>
            <form onSubmit={handleConfirmLocationException} className="space-y-3">
              <textarea
                required
                minLength={5}
                maxLength={300}
                rows={3}
                value={locExceptionReason}
                onChange={(e) => setLocExceptionReason(e.target.value)}
                placeholder="e.g., Customer factory floor has no GPS signal / Permission denied on device"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingLocMeeting(null)}
                  className="px-3 py-2 text-xs text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  Proceed & Flag Review
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
