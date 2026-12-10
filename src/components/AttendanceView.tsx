import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  Calendar,
  CheckCircle2,
  Clock,
  Coffee,
  ExternalLink,
  LogIn,
  LogOut,
  MapPin,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { formatCurrency } from '../lib/validation';
import {
  ATTENDANCE_STATUS_META,
  buildGoogleMapsCoordinateUrl,
  calculateAttendanceDurations,
  captureBrowserLocation,
  computeAttendanceStatus,
  computeOfficeSalesMetrics,
  DEFAULT_WORKFORCE_TIMEZONE,
  EMPLOYEE_WORK_TYPE_LABELS,
  formatDateTimeInTimezone,
  formatMinutesAsHoursMinutes,
  formatTimeInTimezone,
  getDateYmdInTimezone,
  LOCATION_DISCLOSURE_NOTICE,
  WEEKDAY_LABELS,
} from '../lib/workforceEngine';
import { addLeadInteraction } from '../services/crmService';
import {
  checkInEmployee,
  checkOutEmployee,
  deleteApprovedLeave,
  deleteCompanyHoliday,
  endEmployeeBreak,
  reviewAttendanceCorrectionRequest,
  saveApprovedLeave,
  saveAttendanceSettings,
  saveCompanyHoliday,
  startEmployeeBreak,
  submitAttendanceCorrectionRequest,
  type WorkforceDataBundle,
} from '../services/workforceService';
import type {
  AttendanceCorrectionRequest,
  AttendanceSettings,
  BreakType,
  Company,
  CompanyMember,
  CorrectionRequestType,
  EmployeeWorkType,
  FollowUp,
  InteractionChannel,
  Lead,
  LeaveType,
  LocationCapture,
  LocationCaptureMode,
  TenantRole,
} from '../types/crm';

interface AttendanceViewProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  currentMember: CompanyMember;
  members: CompanyMember[];
  leads: Lead[];
  followUps: FollowUp[];
  bundle: WorkforceDataBundle;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onDataMutated: () => void;
}

type AttendanceSubTab = 'my_attendance' | 'corrections' | 'calendar' | 'settings';

export function AttendanceView({
  company,
  role,
  currentUid,
  currentMember,
  members,
  leads,
  followUps,
  bundle,
  loading,
  onRefresh,
  onDataMutated,
}: AttendanceViewProps) {
  const isAdmin = role === 'client_admin';
  const isManager = role === 'sales_manager';
  const canReviewCorrections =
    isAdmin || (isManager && bundle.settings.allowManagerApproveCorrections);
  const tz = bundle.settings.timezone || company.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const currency = company.currency || 'INR';

  const [subTab, setSubTab] = useState<AttendanceSubTab>('my_attendance');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Break modal
  const [showBreakModal, setShowBreakModal] = useState(false);
  const [breakType, setBreakType] = useState<BreakType>('lunch');
  const [breakNote, setBreakNote] = useState('');

  // Quick manual CRM interaction logger for Office / Hybrid sales
  const [quickLeadId, setQuickLeadId] = useState('');
  const [quickChannel, setQuickChannel] = useState<InteractionChannel>('call');
  const [quickOutcome, setQuickOutcome] = useState('Connected — Interested');
  const [quickSummary, setQuickSummary] = useState('');

  // Correction request form
  const [corrRequestType, setCorrRequestType] = useState<CorrectionRequestType>('missed_check_out');
  const [corrTargetDate, setCorrTargetDate] = useState(() => getDateYmdInTimezone(Date.now(), tz));
  const [corrTargetSessionId, setCorrTargetSessionId] = useState('');
  const [corrRequestedIn, setCorrRequestedIn] = useState('');
  const [corrRequestedOut, setCorrRequestedOut] = useState('');
  const [corrRequestedValue, setCorrRequestedValue] = useState('');
  const [corrReason, setCorrReason] = useState('');

  // Review correction inline state
  const [reviewingReq, setReviewingReq] = useState<AttendanceCorrectionRequest | null>(null);
  const [reviewApprovedValue, setReviewApprovedValue] = useState('');
  const [reviewComment, setReviewComment] = useState('');

  // Holidays & Leave state
  const [holidayDate, setHolidayDate] = useState(() => getDateYmdInTimezone(Date.now(), tz));
  const [holidayName, setHolidayName] = useState('');
  const [holidayBranch, setHolidayBranch] = useState('');
  const [leaveEmpUid, setLeaveEmpUid] = useState('');
  const [leaveStart, setLeaveStart] = useState(() => getDateYmdInTimezone(Date.now(), tz));
  const [leaveEnd, setLeaveEnd] = useState(() => getDateYmdInTimezone(Date.now(), tz));
  const [leaveType, setLeaveType] = useState<LeaveType>('casual');
  const [leaveReason, setLeaveReason] = useState('');

  // Settings form state (Client Admin)
  const [settingsDraft, setSettingsDraft] = useState<AttendanceSettings>(bundle.settings);
  const [branchesText, setBranchesText] = useState(() =>
    (bundle.settings.branches || ['Head Office']).join(', ')
  );

  useEffect(() => {
    setSettingsDraft(bundle.settings);
    setBranchesText((bundle.settings.branches || ['Head Office']).join(', '));
  }, [bundle.settings]);

  useEffect(() => {
    const interval = window.setInterval(() => setNowTick(Date.now()), 30000);
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const todayYmd = getDateYmdInTimezone(nowTick, tz);

  const mySessions = useMemo(
    () =>
      bundle.sessions
        .filter((s) => s.employeeUid === currentUid)
        .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate)),
    [bundle.sessions, currentUid]
  );

  const activeSession = useMemo(
    () =>
      mySessions.find((s) => s.id === bundle.myState.activeAttendanceSessionId && s.isActive) ||
      mySessions.find((s) => s.isActive) ||
      null,
    [mySessions, bundle.myState.activeAttendanceSessionId]
  );

  const todaySession = useMemo(
    () => activeSession || mySessions.find((s) => s.attendanceDate === todayYmd) || null,
    [activeSession, mySessions, todayYmd]
  );

  const todaySessionBreaks = useMemo(
    () =>
      todaySession
        ? bundle.breaks.filter((b) => b.attendanceSessionId === todaySession.id)
        : [],
    [bundle.breaks, todaySession]
  );

  const activeBreak = useMemo(
    () =>
      todaySessionBreaks.find((b) => b.id === bundle.myState.activeBreakId && b.isActive) ||
      todaySessionBreaks.find((b) => b.isActive) ||
      null,
    [todaySessionBreaks, bundle.myState.activeBreakId]
  );

  const activeMeeting = useMemo(
    () =>
      bundle.meetings.find(
        (m) => m.assignedEmployeeUid === currentUid && m.status === 'in_progress'
      ) || null,
    [bundle.meetings, currentUid]
  );

  const todayDurations = useMemo(
    () =>
      todaySession
        ? calculateAttendanceDurations(todaySession, todaySessionBreaks, nowTick)
        : {
            grossMinutes: 0,
            completedBreakMinutes: 0,
            activeBreakMinutes: 0,
            totalBreakMinutes: 0,
            netWorkingMinutes: 0,
          },
    [todaySession, todaySessionBreaks, nowTick]
  );

  const todayStatus = useMemo(
    () =>
      computeAttendanceStatus({
        session: todaySession,
        breaks: todaySessionBreaks,
        settings: bundle.settings,
        dateYmd: todaySession?.attendanceDate || todayYmd,
        holidays: bundle.holidays,
        leaves: bundle.leaves,
        employeeUid: currentUid,
        employeeBranch: currentMember.branchName,
        nowMs: nowTick,
      }),
    [todaySession, todaySessionBreaks, bundle.settings, bundle.holidays, bundle.leaves, currentUid, currentMember.branchName, todayYmd, nowTick]
  );

  const workType: EmployeeWorkType =
    currentMember.employeeWorkType || bundle.settings.defaultEmployeeWorkType || 'office_sales';

  const officeMetrics = useMemo(
    () =>
      computeOfficeSalesMetrics({
        employeeUid: currentUid,
        leads,
        followUps,
        nowMs: nowTick,
      }),
    [currentUid, leads, followUps, nowTick]
  );

  const myAssignedOpenLeads = useMemo(
    () => leads.filter((l) => !l.isArchived && l.assignedToUid === currentUid),
    [leads, currentUid]
  );

  const pendingCorrections = useMemo(
    () => bundle.corrections.filter((c) => c.status === 'pending'),
    [bundle.corrections]
  );

  const formatActionError = (err: unknown, fallback: string): string => {
    if (!(err instanceof Error) || !err.message) return fallback;
    const raw = err.message.trim();
    if (raw.startsWith('{') && raw.endsWith('}')) {
      try {
        const parsed = JSON.parse(raw) as { error?: string };
        if (parsed.error) return parsed.error;
      } catch {
        // Fall through to raw message
      }
    }
    return raw;
  };

  // Check-In / Check-Out Execution with Explicit Location Capture & Offline Guard
  const executeAttendanceAction = async (
    action: 'check_in' | 'check_out',
    locationOverride?: LocationCapture
  ) => {
    if (!isOnline) {
      setFeedback({
        type: 'error',
        text: 'No internet connection detected. Attendance is never confirmed until the server saves your timestamp.',
      });
      return;
    }

    setBusyAction(action);
    setFeedback(null);
    try {
      let location: LocationCapture | null = locationOverride || null;
      if (!location) {
        location = await captureBrowserLocation({
          mode: bundle.settings.locationCaptureMode,
          maxAccuracyMeters: bundle.settings.locationMaxAccuracyMeters,
        });
      }

      if (action === 'check_in') {
        await checkInEmployee({
          companyId: company.id,
          employee: currentMember,
          settings: bundle.settings,
          location,
        });
        setFeedback({
          type: 'success',
          text:
            location.status === 'captured'
              ? `Checked in with server timestamp and GPS (±${location.accuracyMeters ?? '?'}m).`
              : 'Checked in successfully with server timestamp.',
        });
      } else {
        const res = await checkOutEmployee({
          companyId: company.id,
          employee: currentMember,
          settings: bundle.settings,
          holidays: bundle.holidays,
          leaves: bundle.leaves,
          location,
          activeSessionId: activeSession?.id,
          activeBreakId: activeBreak?.id,
        });
        setFeedback({
          type: 'success',
          text: `Checked out successfully. Net working time: ${formatMinutesAsHoursMinutes(
            res.netWorkingMinutes
          )} (Break deducted: ${formatMinutesAsHoursMinutes(res.totalBreakMinutes)}).`,
        });
      }
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatActionError(err, 'Unable to complete attendance action.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartBreak = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setFeedback({ type: 'error', text: 'You appear to be offline. Reconnect to start a break.' });
      return;
    }
    setBusyAction('start_break');
    setFeedback(null);
    try {
      await startEmployeeBreak({
        companyId: company.id,
        employee: currentMember,
        breakType,
        note: breakNote,
        timezone: tz,
        activeSessionId: activeSession?.id,
      });
      setShowBreakModal(false);
      setBreakNote('');
      setFeedback({ type: 'success', text: 'Break started with server timestamp.' });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatActionError(err, 'Could not start break.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleEndBreak = async () => {
    if (!isOnline) {
      setFeedback({ type: 'error', text: 'You appear to be offline. Reconnect to end your break.' });
      return;
    }
    setBusyAction('end_break');
    setFeedback(null);
    try {
      const res = await endEmployeeBreak({
        companyId: company.id,
        employee: currentMember,
        timezone: tz,
        activeSessionId: activeSession?.id,
        activeBreakId: activeBreak?.id,
      });
      setFeedback({
        type: 'success',
        text: `Break ended (${res.durationMinutes} min deducted from working duration).`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: formatActionError(err, 'Could not end break.'),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleLogManualInteraction = async (e: React.FormEvent) => {
    e.preventDefault();
    const lead = myAssignedOpenLeads.find((l) => l.id === quickLeadId);
    if (!lead) {
      setFeedback({ type: 'error', text: 'Select a lead before recording an interaction outcome.' });
      return;
    }
    if (quickSummary.trim().length < 5) {
      setFeedback({ type: 'error', text: 'Enter at least 5 characters summarizing the interaction.' });
      return;
    }
    setBusyAction('log_interaction');
    setFeedback(null);
    try {
      await addLeadInteraction({
        companyId: company.id,
        leadId: lead.id,
        leadAssigneeUid: lead.assignedToUid,
        channel: quickChannel,
        summary: quickSummary.trim(),
        outcome: quickOutcome.trim() || 'Completed',
        authorName: currentMember.displayName,
      });
      setQuickSummary('');
      setFeedback({
        type: 'success',
        text: `Recorded verified ${quickChannel.toUpperCase()} interaction for ${lead.fullName}.`,
      });
      onDataMutated();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save interaction.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('submit_correction');
    setFeedback(null);
    try {
      const targetSess = mySessions.find((s) => s.id === corrTargetSessionId);
      const originalValue = targetSess
        ? `Check-In: ${formatTimeInTimezone(targetSess.checkInAt, targetSess.checkInIso, tz)} | Check-Out: ${
            targetSess.isActive
              ? 'Active/Unclosed'
              : formatTimeInTimezone(targetSess.checkOutAt, targetSess.checkOutIso, tz)
          }`
        : `No session on ${corrTargetDate}`;

      await submitAttendanceCorrectionRequest({
        companyId: company.id,
        employee: currentMember,
        targetType:
          corrRequestType === 'incorrect_meeting_timing'
            ? 'field_meeting'
            : corrRequestType === 'incorrect_break_timing'
              ? 'break_session'
              : 'attendance_session',
        targetRecordId: corrTargetSessionId,
        targetDate: corrTargetDate,
        requestType: corrRequestType,
        originalValue,
        requestedValue:
          corrRequestedValue.trim() ||
          `${corrRequestedIn ? `In: ${corrRequestedIn} ` : ''}${corrRequestedOut ? `Out: ${corrRequestedOut}` : ''}`.trim() ||
          'Time correction requested',
        requestedCheckInIso: corrRequestedIn ? new Date(corrRequestedIn).toISOString() : '',
        requestedCheckOutIso: corrRequestedOut ? new Date(corrRequestedOut).toISOString() : '',
        reason: corrReason.trim(),
        timezone: tz,
      });
      setCorrReason('');
      setCorrRequestedValue('');
      setCorrRequestedIn('');
      setCorrRequestedOut('');
      setFeedback({
        type: 'success',
        text: 'Correction request submitted for manager approval. Original attendance records remain preserved.',
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to submit correction request.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleReviewCorrection = async (decision: 'approved' | 'rejected') => {
    if (!reviewingReq) return;
    setBusyAction(`review_${decision}`);
    setFeedback(null);
    try {
      await reviewAttendanceCorrectionRequest({
        companyId: company.id,
        request: reviewingReq,
        decision,
        approvedValue: reviewApprovedValue.trim() || reviewingReq.requestedValue,
        reviewComment: reviewComment.trim(),
        reviewerName: currentMember.displayName,
        reviewerRole: role,
        settings: bundle.settings,
      });
      setReviewingReq(null);
      setReviewComment('');
      setFeedback({
        type: 'success',
        text: `Correction request ${decision}. Audit trail preserved.`,
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to review correction.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddHoliday = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!holidayName.trim() || !holidayDate) return;
    setBusyAction('add_holiday');
    try {
      await saveCompanyHoliday(company.id, {
        date: holidayDate,
        name: holidayName.trim(),
        branchName: holidayBranch.trim(),
      });
      setHolidayName('');
      setFeedback({ type: 'success', text: 'Company holiday added.' });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not add holiday.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    const emp = members.find((m) => (m.uid || m.id) === leaveEmpUid);
    if (!emp) {
      setFeedback({ type: 'error', text: 'Select an employee for the leave record.' });
      return;
    }
    setBusyAction('add_leave');
    try {
      await saveApprovedLeave(company.id, {
        employee: emp,
        startDate: leaveStart,
        endDate: leaveEnd,
        leaveType,
        reason: leaveReason,
        approverName: currentMember.displayName,
      });
      setLeaveReason('');
      setFeedback({ type: 'success', text: `Approved leave saved for ${emp.displayName}.` });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not save approved leave.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setBusyAction('save_settings');
    setFeedback(null);
    try {
      const branches = branchesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await saveAttendanceSettings(company.id, {
        ...settingsDraft,
        branches: branches.length > 0 ? branches : ['Head Office'],
      });
      setFeedback({ type: 'success', text: 'Attendance & location policy updated.' });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not save settings.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const toggleWorkingDay = (day: number) => {
    setSettingsDraft((prev) => {
      const exists = prev.workingDays.includes(day);
      const next = exists
        ? prev.workingDays.filter((d) => d !== day)
        : [...prev.workingDays, day];
      return { ...prev, workingDays: next.length > 0 ? next : [day] };
    });
  };

  return (
    <div className="space-y-6 pb-20 md:pb-4">
      {!isOnline && (
        <div className="p-3.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs flex items-center gap-2.5">
          <WifiOff className="w-4 h-4 shrink-0 text-amber-700" />
          <span>
            You are currently offline. Your existing attendance session stays active — reconnect
            before pressing Check In, Check Out, or Break actions.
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

      {/* Sub-Navigation Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl p-1 overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => setSubTab('my_attendance')}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
              subTab === 'my_attendance'
                ? 'text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
            style={subTab === 'my_attendance' ? { backgroundColor: 'var(--brand-primary)' } : undefined}
          >
            My Attendance
          </button>
          <button
            type="button"
            onClick={() => setSubTab('corrections')}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
              subTab === 'corrections'
                ? 'text-white'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
            style={subTab === 'corrections' ? { backgroundColor: 'var(--brand-primary)' } : undefined}
          >
            Corrections {pendingCorrections.length > 0 ? `(${pendingCorrections.length})` : ''}
          </button>
          {(isAdmin || isManager) && (
            <button
              type="button"
              onClick={() => setSubTab('calendar')}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                subTab === 'calendar'
                  ? 'text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
              style={subTab === 'calendar' ? { backgroundColor: 'var(--brand-primary)' } : undefined}
            >
              Holidays & Leave
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setSubTab('settings')}
              className={`px-3.5 py-2 text-xs font-medium rounded-lg whitespace-nowrap transition-colors inline-flex items-center gap-1.5 ${
                subTab === 'settings'
                  ? 'text-white'
                  : 'text-slate-600 hover:bg-slate-100'
              }`}
              style={subTab === 'settings' ? { backgroundColor: 'var(--brand-primary)' } : undefined}
            >
              <Settings className="w-3.5 h-3.5" />
              Policy Settings
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void onRefresh()}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* TAB 1: MY ATTENDANCE + OFFICE SALES PERFORMANCE */}
      {subTab === 'my_attendance' && (
        <div className="space-y-6">
          {/* Primary Mobile-First Check-In / Out / Break Card */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="text-xs font-medium text-slate-500">
                    {todayYmd} · {tz}
                  </span>
                  <span
                    className={`inline-flex items-center px-2.5 py-0.5 text-[11px] font-medium rounded-md border ${ATTENDANCE_STATUS_META[todayStatus].toneClass}`}
                  >
                    {ATTENDANCE_STATUS_META[todayStatus].label}
                  </span>
                  <span className="inline-flex items-center px-2.5 py-0.5 text-[11px] font-medium rounded-md border border-slate-200 bg-slate-50 text-slate-700">
                    {EMPLOYEE_WORK_TYPE_LABELS[workType]}
                  </span>
                </div>
                <h2 className="font-display text-lg sm:text-xl font-semibold text-[#142A48]">
                  {activeSession
                    ? activeBreak
                      ? `On ${activeBreak.breakType} break`
                      : activeMeeting
                        ? `Checked In · In Field Meeting (${activeMeeting.customerName})`
                        : 'Checked In for Work'
                    : todaySession
                      ? 'Checked Out for Today'
                      : 'Not Checked In Yet'}
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Shift policy: {bundle.settings.officeStartTime} – {bundle.settings.officeEndTime}{' '}
                  (grace {bundle.settings.lateGraceMinutes}m · expected{' '}
                  {bundle.settings.expectedDailyWorkingHours}h). Closing your browser or signing out
                  of CRM will not end attendance.
                </p>
              </div>

              <div className="text-left sm:text-right shrink-0">
                <p className="text-[11px] text-slate-500">Net Working Time</p>
                <p className="font-mono-num text-2xl font-bold text-[#142A48]">
                  {formatMinutesAsHoursMinutes(todayDurations.netWorkingMinutes)}
                </p>
                <p className="text-[11px] text-slate-500">
                  Gross {formatMinutesAsHoursMinutes(todayDurations.grossMinutes)} · Break{' '}
                  {formatMinutesAsHoursMinutes(todayDurations.totalBreakMinutes)}
                </p>
              </div>
            </div>

            {/* Overnight Incomplete Session Warning */}
            {activeSession && activeSession.attendanceDate < todayYmd && (
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 text-rose-700 mt-0.5" />
                <div>
                  <p className="font-semibold">
                    Unclosed attendance session from {activeSession.attendanceDate}
                  </p>
                  <p className="mt-0.5">
                    Please check out now or submit an attendance correction request so your manager
                    can record your actual previous-day check-out time.
                  </p>
                </div>
              </div>
            )}

            {/* Large Mobile-Friendly Action Buttons */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {!activeSession ? (
                <button
                  type="button"
                  disabled={busyAction !== null || !isOnline}
                  onClick={() => void executeAttendanceAction('check_in')}
                  className="sm:col-span-2 flex items-center justify-center gap-2.5 py-4 px-5 rounded-xl text-sm font-semibold text-white shadow-sm disabled:opacity-50 active:scale-[0.99] transition-transform"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <LogIn className="w-5 h-5" />
                  <span>{busyAction === 'check_in' ? 'Recording Check-In...' : 'Check In'}</span>
                </button>
              ) : (
                <>
                  {!activeBreak ? (
                    <button
                      type="button"
                      disabled={busyAction !== null || Boolean(activeMeeting) || !isOnline}
                      onClick={() => setShowBreakModal(true)}
                      className="flex items-center justify-center gap-2 py-4 px-4 rounded-xl text-sm font-semibold text-amber-900 bg-amber-50 border border-amber-300 hover:bg-amber-100 disabled:opacity-50"
                    >
                      <Coffee className="w-5 h-5" />
                      <span>Start Break</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyAction !== null || !isOnline}
                      onClick={() => void handleEndBreak()}
                      className="flex items-center justify-center gap-2 py-4 px-4 rounded-xl text-sm font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-50"
                    >
                      <Coffee className="w-5 h-5" />
                      <span>{busyAction === 'end_break' ? 'Ending Break...' : 'End Break'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={busyAction !== null || Boolean(activeMeeting) || !isOnline}
                    onClick={() => void executeAttendanceAction('check_out')}
                    className="sm:col-span-2 flex items-center justify-center gap-2 py-4 px-5 rounded-xl text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-50"
                  >
                    <LogOut className="w-5 h-5" />
                    <span>
                      {busyAction === 'check_out'
                        ? 'Recording Check-Out...'
                        : activeMeeting
                          ? 'End Active Meeting Before Check-Out'
                          : 'Check Out'}
                    </span>
                  </button>
                </>
              )}
            </div>

            {/* Location Capture Disclosure */}
            {bundle.settings.locationCaptureMode !== 'off' && (
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex items-start gap-2">
                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                <span>
                  <strong className="text-slate-700">
                    Location Capture ({bundle.settings.locationCaptureMode.replace(/_/g, ' ')}):
                  </strong>{' '}
                  {LOCATION_DISCLOSURE_NOTICE}
                </span>
              </div>
            )}

            {/* Today's Session Detail Cards */}
            {todaySession && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
                <div className="p-3 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  <p className="text-[11px] text-slate-500">Check-In Time</p>
                  <p className="font-mono-num text-sm font-semibold text-[#142A48] mt-0.5">
                    {formatTimeInTimezone(todaySession.checkInAt, todaySession.checkInIso, tz)}
                  </p>
                  {todaySession.isLate && (
                    <p className="text-[11px] text-amber-700 mt-0.5">
                      Late by {todaySession.lateMinutes}m
                    </p>
                  )}
                </div>
                <div className="p-3 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  <p className="text-[11px] text-slate-500">Check-Out Time</p>
                  <p className="font-mono-num text-sm font-semibold text-[#142A48] mt-0.5">
                    {todaySession.isActive
                      ? 'Active'
                      : formatTimeInTimezone(todaySession.checkOutAt, todaySession.checkOutIso, tz)}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  <p className="text-[11px] text-slate-500">Breaks Taken</p>
                  <p className="font-mono-num text-sm font-semibold text-[#142A48] mt-0.5">
                    {todaySessionBreaks.length} ({formatMinutesAsHoursMinutes(todayDurations.totalBreakMinutes)})
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  <p className="text-[11px] text-slate-500">Branch & GPS</p>
                  <p className="text-xs font-semibold text-[#142A48] mt-0.5 truncate">
                    {todaySession.branchName || 'Head Office'}
                  </p>
                  <p className="text-[11px] text-slate-500 capitalize">
                    GPS: {(todaySession.checkInLocation?.status || 'not_required').replace(/_/g, ' ')}
                  </p>
                </div>
              </div>
            )}

            {/* Today's Breaks List */}
            {todaySessionBreaks.length > 0 && (
              <div className="pt-2">
                <h3 className="text-xs font-semibold text-[#142A48] mb-2">Today's Break Sessions</h3>
                <div className="flex flex-wrap gap-2">
                  {todaySessionBreaks.map((brk) => (
                    <div
                      key={brk.id}
                      className="px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs flex items-center gap-2"
                    >
                      <Coffee className="w-3.5 h-3.5 text-amber-600" />
                      <span className="font-medium capitalize text-[#142A48]">{brk.breakType}</span>
                      <span className="font-mono-num text-slate-500">
                        {formatTimeInTimezone(brk.startedAt, brk.startedAtIso, tz)} –{' '}
                        {brk.isActive ? 'Now' : formatTimeInTimezone(brk.endedAt, brk.endedAtIso, tz)}
                      </span>
                      <span className="font-mono-num text-slate-700 font-medium">
                        {brk.isActive ? '(Active)' : `${brk.durationMinutes}m`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* SECTION 5: OFFICE SALES PERSONAL DASHBOARD & MANUAL INTERACTION OUTCOME */}
          {(workType === 'office_sales' || workType === 'hybrid_sales') && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Briefcase className="w-4 h-4 text-slate-500" />
                    <h3 className="font-display text-base font-semibold text-[#142A48]">
                      Office Sales Activity & Pipeline Summary
                    </h3>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Tracks verified CRM outcomes. Clicking Call or WhatsApp alone is never counted as
                    a completed customer interaction — log actual interaction outcomes below.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  <p className="text-[11px] text-slate-500">Assigned Leads</p>
                  <p className="font-mono-num text-lg font-semibold text-[#142A48] mt-0.5">
                    {officeMetrics.assignedLeads}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {officeMetrics.leadsContacted} contacted
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  <p className="text-[11px] text-slate-500">Follow-Ups</p>
                  <p className="font-mono-num text-lg font-semibold text-[#142A48] mt-0.5">
                    {officeMetrics.followUpsCompleted} done
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {officeMetrics.followUpsPending} pending ·{' '}
                    <span className={officeMetrics.overdueFollowUps > 0 ? 'text-red-700 font-medium' : ''}>
                      {officeMetrics.overdueFollowUps} overdue
                    </span>
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  <p className="text-[11px] text-slate-500">Lead Temperatures</p>
                  <div className="flex items-center gap-2 mt-1 text-xs font-mono-num">
                    <span className="text-sky-700 font-semibold">{officeMetrics.coldLeads}C</span>
                    <span className="text-amber-700 font-semibold">{officeMetrics.warmLeads}W</span>
                    <span className="text-rose-700 font-semibold">{officeMetrics.hotLeads}H</span>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-0.5">Cold / Warm / Hot</p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200">
                  <p className="text-[11px] text-slate-500">Converted Leads</p>
                  <p className="font-mono-num text-lg font-semibold text-emerald-700 mt-0.5">
                    {officeMetrics.convertedLeads}
                  </p>
                </div>
                <div className="p-3.5 rounded-xl bg-[#F5F7FA] border border-slate-200 col-span-2 sm:col-span-1">
                  <p className="text-[11px] text-slate-500">Converted Value</p>
                  <p className="font-mono-num text-sm font-semibold text-emerald-700 mt-1">
                    {formatCurrency(officeMetrics.convertedDealValue, currency)}
                  </p>
                </div>
              </div>

              {/* Manual Interaction Outcome Recorder */}
              <form
                onSubmit={handleLogManualInteraction}
                className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
              >
                <p className="text-xs font-semibold text-[#142A48]">
                  Record Verified Customer Interaction Outcome
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <select
                    value={quickLeadId}
                    onChange={(e) => setQuickLeadId(e.target.value)}
                    className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                    required
                  >
                    <option value="">Select assigned lead...</option>
                    {myAssignedOpenLeads.slice(0, 100).map((lead) => (
                      <option key={lead.id} value={lead.id}>
                        {lead.fullName} {lead.companyOrOrg ? `(${lead.companyOrOrg})` : ''}
                      </option>
                    ))}
                  </select>
                  <select
                    value={quickChannel}
                    onChange={(e) => setQuickChannel(e.target.value as InteractionChannel)}
                    className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="call">Phone Call</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="email">Email</option>
                    <option value="meeting">Office Meeting</option>
                    <option value="note">Internal Note</option>
                  </select>
                  <input
                    type="text"
                    value={quickOutcome}
                    onChange={(e) => setQuickOutcome(e.target.value)}
                    placeholder="Outcome (e.g., Quoted, Follow-up Agreed)"
                    maxLength={120}
                    className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={quickSummary}
                    onChange={(e) => setQuickSummary(e.target.value)}
                    placeholder="Summarize what was discussed with the customer..."
                    maxLength={500}
                    required
                    className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  />
                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    className="px-4 py-2 text-xs font-medium text-white rounded-lg shrink-0 disabled:opacity-50"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    {busyAction === 'log_interaction' ? 'Saving...' : 'Log Outcome'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Recent Attendance History */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                My Attendance History ({mySessions.length})
              </h3>
              <span className="text-[11px] text-slate-500">Server-timestamped records</span>
            </div>
            {mySessions.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No attendance sessions recorded yet. Use Check In above to begin your workday.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4">Check-In</th>
                      <th className="py-3 px-4">Check-Out</th>
                      <th className="py-3 px-4">Break</th>
                      <th className="py-3 px-4">Net Hours</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4">Location</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {mySessions.slice(0, 30).map((s) => {
                      const sBreaks = bundle.breaks.filter((b) => b.attendanceSessionId === s.id);
                      const d = calculateAttendanceDurations(s, sBreaks, nowTick);
                      const mapUrl = buildGoogleMapsCoordinateUrl(
                        s.checkInLocation?.latitude,
                        s.checkInLocation?.longitude
                      );
                      return (
                        <tr key={s.id} className="hover:bg-slate-50">
                          <td className="py-3 px-4 font-mono-num font-medium text-[#142A48]">
                            {s.attendanceDate}
                          </td>
                          <td className="py-3 px-4 font-mono-num text-slate-700">
                            {formatTimeInTimezone(s.checkInAt, s.checkInIso, tz)}
                            {s.correctionCount > 0 && (
                              <span className="ml-1.5 text-[10px] text-indigo-700 font-medium">
                                (Corrected)
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono-num text-slate-700">
                            {s.isActive
                              ? 'Active'
                              : formatTimeInTimezone(s.checkOutAt, s.checkOutIso, tz)}
                          </td>
                          <td className="py-3 px-4 font-mono-num text-slate-600">
                            {formatMinutesAsHoursMinutes(d.totalBreakMinutes)}
                          </td>
                          <td className="py-3 px-4 font-mono-num font-semibold text-[#142A48]">
                            {formatMinutesAsHoursMinutes(d.netWorkingMinutes)}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex px-2 py-0.5 text-[11px] font-medium rounded border ${ATTENDANCE_STATUS_META[s.status].toneClass}`}
                            >
                              {ATTENDANCE_STATUS_META[s.status].label}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            {mapUrl ? (
                              <a
                                href={mapUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                              >
                                <MapPin className="w-3 h-3" />
                                <span>View</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : (
                              <span className="text-slate-500 capitalize">
                                {(s.checkInLocation?.status || 'not_required').replace(/_/g, ' ')}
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
        </div>
      )}

      {/* TAB 2: ATTENDANCE CORRECTIONS & MANAGER APPROVALS */}
      {subTab === 'corrections' && (
        <div className="space-y-6">
          {/* Request Correction Form */}
          <form
            onSubmit={handleSubmitCorrection}
            className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 space-y-4"
          >
            <div>
              <h3 className="font-display text-base font-semibold text-[#142A48]">
                Submit Attendance / Meeting Correction Request
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Original attendance timestamps are never silently overwritten. Corrections require
                manager review and preserve a complete audit trail.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Request Type
                </label>
                <select
                  value={corrRequestType}
                  onChange={(e) => setCorrRequestType(e.target.value as CorrectionRequestType)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="missed_check_in">Missed Check-In</option>
                  <option value="missed_check_out">Missed Check-Out</option>
                  <option value="incorrect_break_timing">Incorrect Break Timing</option>
                  <option value="incorrect_meeting_timing">Incorrect Meeting Start/End</option>
                  <option value="location_capture_failure">Location Capture Failure</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Attendance Date
                </label>
                <input
                  type="date"
                  required
                  value={corrTargetDate}
                  onChange={(e) => setCorrTargetDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Linked Attendance Session (Optional)
                </label>
                <select
                  value={corrTargetSessionId}
                  onChange={(e) => setCorrTargetSessionId(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="">None / Missing Session</option>
                  {mySessions.slice(0, 20).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.attendanceDate} (In {formatTimeInTimezone(s.checkInAt, s.checkInIso, tz)}
                      {s.isActive ? ' · Unclosed' : ''})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Requested Check-In (Optional)
                </label>
                <input
                  type="datetime-local"
                  value={corrRequestedIn}
                  onChange={(e) => setCorrRequestedIn(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Requested Check-Out (Optional)
                </label>
                <input
                  type="datetime-local"
                  value={corrRequestedOut}
                  onChange={(e) => setCorrRequestedOut(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Requested Value Summary
                </label>
                <input
                  type="text"
                  maxLength={400}
                  value={corrRequestedValue}
                  onChange={(e) => setCorrRequestedValue(e.target.value)}
                  placeholder="e.g., Check-Out at 6:30 PM"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Mandatory Reason *
              </label>
              <textarea
                required
                minLength={5}
                maxLength={600}
                rows={2}
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                placeholder="Explain clearly why this attendance or meeting timing requires correction..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busyAction !== null}
                className="px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-50"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                {busyAction === 'submit_correction' ? 'Submitting...' : 'Submit Correction Request'}
              </button>
            </div>
          </form>

          {/* Corrections History & Manager Review Queue */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                Correction Requests ({bundle.corrections.length})
              </h3>
              <span className="text-[11px] text-slate-500">
                Preserves original, requested & approved values
              </span>
            </div>
            {bundle.corrections.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No correction requests recorded.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                      <th className="py-3 px-4">Date & Employee</th>
                      <th className="py-3 px-4">Type</th>
                      <th className="py-3 px-4">Original Value</th>
                      <th className="py-3 px-4">Requested / Approved</th>
                      <th className="py-3 px-4">Reason</th>
                      <th className="py-3 px-4">Status</th>
                      {canReviewCorrections && <th className="py-3 px-4 text-right">Review</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {bundle.corrections.map((req) => (
                      <tr key={req.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          <p className="font-medium text-[#142A48]">{req.employeeName}</p>
                          <p className="font-mono-num text-[11px] text-slate-500">{req.targetDate}</p>
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-700">
                          {req.requestType.replace(/_/g, ' ')}
                        </td>
                        <td className="py-3 px-4 text-slate-600">{req.originalValue}</td>
                        <td className="py-3 px-4">
                          <p className="text-[#142A48] font-medium">{req.requestedValue}</p>
                          {req.approvedValue && (
                            <p className="text-[11px] text-emerald-700">
                              Approved: {req.approvedValue}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-600 max-w-xs">{req.reason}</td>
                        <td className="py-3 px-4">
                          <span
                            className={`inline-flex px-2 py-0.5 text-[11px] font-medium rounded border capitalize ${
                              req.status === 'approved'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : req.status === 'rejected'
                                  ? 'bg-red-50 text-red-800 border-red-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                          >
                            {req.status}
                          </span>
                          {req.reviewedByName && (
                            <p className="text-[10px] text-slate-500 mt-0.5">
                              by {req.reviewedByName}
                            </p>
                          )}
                        </td>
                        {canReviewCorrections && (
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            {req.status === 'pending' && req.employeeUid !== currentUid ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewingReq(req);
                                  setReviewApprovedValue(req.requestedValue);
                                  setReviewComment('');
                                }}
                                className="text-xs font-medium hover:underline"
                                style={{ color: 'var(--brand-primary)' }}
                              >
                                Review
                              </button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: HOLIDAYS & APPROVED LEAVES (Admin / Manager) */}
      {subTab === 'calendar' && (isAdmin || isManager) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Company Holidays */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Calendar className="w-4 h-4 text-slate-500" />
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                Company Holidays ({bundle.holidays.length})
              </h3>
            </div>
            {isAdmin && (
              <form onSubmit={handleAddHoliday} className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="date"
                  required
                  value={holidayDate}
                  onChange={(e) => setHolidayDate(e.target.value)}
                  className="px-2.5 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
                <input
                  type="text"
                  required
                  placeholder="Holiday name (e.g., Diwali)"
                  value={holidayName}
                  onChange={(e) => setHolidayName(e.target.value)}
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Branch (blank = all)"
                    value={holidayBranch}
                    onChange={(e) => setHolidayBranch(e.target.value)}
                    className="flex-1 min-w-0 px-2.5 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    className="px-3 py-2 text-xs font-medium text-white rounded-lg shrink-0"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </form>
            )}
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl">
              {bundle.holidays.length === 0 ? (
                <p className="p-4 text-xs text-slate-500 text-center">No holidays configured.</p>
              ) : (
                bundle.holidays.map((h) => (
                  <div key={h.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium text-[#142A48]">{h.name}</p>
                      <p className="font-mono-num text-[11px] text-slate-500">
                        {h.date} {h.branchName ? `· ${h.branchName}` : '· All Branches'}
                      </p>
                    </div>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteCompanyHoliday(company.id, h.id);
                          await onRefresh();
                        }}
                        className="p-1 text-slate-400 hover:text-red-600"
                        aria-label={`Delete holiday ${h.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Approved Leave Records */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-slate-500" />
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                Approved Leave Records ({bundle.leaves.length})
              </h3>
            </div>
            <form onSubmit={handleAddLeave} className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <select
                  required
                  value={leaveEmpUid}
                  onChange={(e) => setLeaveEmpUid(e.target.value)}
                  className="px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="">Select employee...</option>
                  {members
                    .filter((m) => m.status === 'active')
                    .map((m) => (
                      <option key={m.id} value={m.uid || m.id}>
                        {m.displayName}
                      </option>
                    ))}
                </select>
                <select
                  value={leaveType}
                  onChange={(e) => setLeaveType(e.target.value as LeaveType)}
                  className="px-2.5 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="casual">Casual Leave</option>
                  <option value="sick">Sick Leave</option>
                  <option value="earned">Earned Leave</option>
                  <option value="unpaid">Unpaid Leave</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  required
                  value={leaveStart}
                  onChange={(e) => setLeaveStart(e.target.value)}
                  className="px-2.5 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
                <input
                  type="date"
                  required
                  value={leaveEnd}
                  onChange={(e) => setLeaveEnd(e.target.value)}
                  className="px-2.5 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Optional note / approval reference"
                  value={leaveReason}
                  onChange={(e) => setLeaveReason(e.target.value)}
                  className="flex-1 px-2.5 py-2 text-xs border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="px-3.5 py-2 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  Add Leave
                </button>
              </div>
            </form>
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl">
              {bundle.leaves.length === 0 ? (
                <p className="p-4 text-xs text-slate-500 text-center">No approved leaves recorded.</p>
              ) : (
                bundle.leaves.slice(0, 20).map((l) => (
                  <div key={l.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium text-[#142A48]">
                        {l.employeeName} · <span className="capitalize">{l.leaveType}</span>
                      </p>
                      <p className="font-mono-num text-[11px] text-slate-500">
                        {l.startDate} to {l.endDate}
                        {l.reason ? ` · ${l.reason}` : ''}
                      </p>
                    </div>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={async () => {
                          await deleteApprovedLeave(company.id, l.id);
                          await onRefresh();
                        }}
                        className="p-1 text-slate-400 hover:text-red-600"
                        aria-label={`Delete leave for ${l.employeeName}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: ATTENDANCE POLICY SETTINGS (Client Admin Only) */}
      {subTab === 'settings' && isAdmin && (
        <form
          onSubmit={handleSaveSettings}
          className="bg-white border border-slate-200 rounded-2xl p-6 space-y-6"
        >
          <div>
            <h3 className="font-display text-base font-semibold text-[#142A48]">
              Company Attendance & Field Location Settings
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Configure shift schedules, late grace rules, branches, location capture policy,
              correction approvals, and privacy retention for {company.name}.
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-2">Working Days</label>
            <div className="flex flex-wrap gap-2">
              {WEEKDAY_LABELS.map((w) => {
                const active = settingsDraft.workingDays.includes(w.day);
                return (
                  <button
                    key={w.day}
                    type="button"
                    onClick={() => toggleWorkingDay(w.day)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                      active
                        ? 'text-white border-transparent'
                        : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                    }`}
                    style={active ? { backgroundColor: 'var(--brand-primary)' } : undefined}
                  >
                    {w.short}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Office Start Time
              </label>
              <input
                type="time"
                value={settingsDraft.officeStartTime}
                onChange={(e) =>
                  setSettingsDraft((p) => ({ ...p, officeStartTime: e.target.value }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Office End Time
              </label>
              <input
                type="time"
                value={settingsDraft.officeEndTime}
                onChange={(e) => setSettingsDraft((p) => ({ ...p, officeEndTime: e.target.value }))}
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Attendance Absent Deadline
              </label>
              <input
                type="time"
                value={settingsDraft.absentCutoffTime}
                onChange={(e) =>
                  setSettingsDraft((p) => ({ ...p, absentCutoffTime: e.target.value }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
              <p className="text-[10px] text-slate-500 mt-1">
                Employees are never marked Absent before this deadline.
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Timezone (IANA)
              </label>
              <select
                value={settingsDraft.timezone}
                onChange={(e) => setSettingsDraft((p) => ({ ...p, timezone: e.target.value }))}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="Asia/Kolkata">Asia/Kolkata (IST, UTC+5:30)</option>
                <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                <option value="Asia/Singapore">Asia/Singapore (SGT)</option>
                <option value="Europe/London">Europe/London (GMT/BST)</option>
                <option value="America/New_York">America/New_York (EST/EDT)</option>
                <option value="UTC">UTC</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Expected Daily Working Hours
              </label>
              <input
                type="number"
                min={1}
                max={24}
                step={0.5}
                value={settingsDraft.expectedDailyWorkingHours}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    expectedDailyWorkingHours: Number(e.target.value) || 8,
                  }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Half-Day Threshold (Hours)
              </label>
              <input
                type="number"
                min={1}
                max={12}
                step={0.5}
                value={settingsDraft.halfDayThresholdHours}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    halfDayThresholdHours: Number(e.target.value) || 4,
                  }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Late Grace Period (Minutes)
              </label>
              <input
                type="number"
                min={0}
                max={180}
                value={settingsDraft.lateGraceMinutes}
                onChange={(e) =>
                  setSettingsDraft((p) => ({ ...p, lateGraceMinutes: Number(e.target.value) || 0 }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Expected Daily Break (Minutes)
              </label>
              <input
                type="number"
                min={0}
                max={240}
                value={settingsDraft.expectedBreakMinutes}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    expectedBreakMinutes: Number(e.target.value) || 60,
                  }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Office Branches (comma-separated)
              </label>
              <input
                type="text"
                value={branchesText}
                onChange={(e) => setBranchesText(e.target.value)}
                placeholder="Head Office, Pune Branch, Mumbai West"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Default Employee Working Type
              </label>
              <select
                value={settingsDraft.defaultEmployeeWorkType}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    defaultEmployeeWorkType: e.target.value as EmployeeWorkType,
                  }))
                }
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="office_sales">Office Sales</option>
                <option value="field_sales">Field Sales</option>
                <option value="hybrid_sales">Hybrid Sales</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Location Capture Policy (Explicit Actions Only)
              </label>
              <select
                value={settingsDraft.locationCaptureMode}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    locationCaptureMode: e.target.value as LocationCaptureMode,
                  }))
                }
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
              >
                <option value="off">Off (Do Not Capture GPS)</option>
                <option value="optional">Optional (Capture When Available)</option>
                <option value="required_with_exception">
                  Required With Exception Reason & Review Flag
                </option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Max Acceptable GPS Accuracy (Meters)
              </label>
              <input
                type="number"
                min={20}
                max={10000}
                value={settingsDraft.locationMaxAccuracyMeters}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    locationMaxAccuracyMeters: Number(e.target.value) || 500,
                  }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Location Record Retention (Days)
              </label>
              <input
                type="number"
                min={7}
                max={3650}
                value={settingsDraft.locationRetentionDays}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    locationRetentionDays: Number(e.target.value) || 180,
                  }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Activity Log Retention (Days)
              </label>
              <input
                type="number"
                min={7}
                max={3650}
                value={settingsDraft.activityRetentionDays}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    activityRetentionDays: Number(e.target.value) || 180,
                  }))
                }
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settingsDraft.allowFieldExecSelfSchedule}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    allowFieldExecSelfSchedule: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-slate-300"
              />
              <span>
                Allow Field & Hybrid Sales Executives to schedule their own customer meetings and
                log unscheduled visits
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={settingsDraft.allowManagerApproveCorrections}
                onChange={(e) =>
                  setSettingsDraft((p) => ({
                    ...p,
                    allowManagerApproveCorrections: e.target.checked,
                  }))
                }
                className="mt-0.5 rounded border-slate-300"
              />
              <span>
                Allow Sales Managers to approve/reject attendance corrections for their assigned
                team
              </span>
            </label>
          </div>

          <div className="flex justify-end pt-3 border-t border-slate-200">
            <button
              type="submit"
              disabled={busyAction !== null}
              className="px-5 py-2.5 text-xs font-medium text-white rounded-lg disabled:opacity-50"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {busyAction === 'save_settings' ? 'Saving...' : 'Save Attendance Settings'}
            </button>
          </div>
        </form>
      )}

      {/* START BREAK MODAL */}
      {showBreakModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-sm w-full p-5 space-y-4">
            <h3 className="font-display text-base font-semibold text-[#142A48]">Start Break</h3>
            <form onSubmit={handleStartBreak} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Break Type</label>
                <select
                  value={breakType}
                  onChange={(e) => setBreakType(e.target.value as BreakType)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="lunch">Lunch Break</option>
                  <option value="tea">Tea / Coffee Break</option>
                  <option value="personal">Personal Break</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Optional Note
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={breakNote}
                  onChange={(e) => setBreakNote(e.target.value)}
                  placeholder="Optional short note..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowBreakModal(false)}
                  className="px-3.5 py-2 text-xs text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="px-4 py-2 text-xs font-medium text-white rounded-lg bg-amber-600 hover:bg-amber-700"
                >
                  {busyAction === 'start_break' ? 'Starting...' : 'Confirm Start Break'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* REVIEW CORRECTION MODAL */}
      {reviewingReq && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-display text-base font-semibold text-[#142A48]">
              Review Correction Request
            </h3>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
              <p>
                <strong>Employee:</strong> {reviewingReq.employeeName} ({reviewingReq.targetDate})
              </p>
              <p>
                <strong>Original Value (Preserved):</strong> {reviewingReq.originalValue}
              </p>
              <p>
                <strong>Requested Value:</strong> {reviewingReq.requestedValue}
              </p>
              <p>
                <strong>Employee Reason:</strong> {reviewingReq.reason}
              </p>
              <p className="text-[11px] text-slate-500">
                Submitted: {formatDateTimeInTimezone(reviewingReq.createdAt, undefined, tz)}
              </p>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Approved Value Summary
              </label>
              <input
                type="text"
                value={reviewApprovedValue}
                onChange={(e) => setReviewApprovedValue(e.target.value)}
                maxLength={400}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Reviewer Comment
              </label>
              <textarea
                rows={2}
                maxLength={400}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder="Optional note explaining approval or rejection..."
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setReviewingReq(null)}
                className="px-3 py-2 text-xs text-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleReviewCorrection('rejected')}
                className="px-3.5 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
              >
                Reject
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleReviewCorrection('approved')}
                className="px-4 py-2 text-xs font-medium text-white rounded-lg bg-emerald-600 hover:bg-emerald-700"
              >
                Approve & Preserve Original
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
