import type {
  ApprovedLeaveRecord,
  AttendanceSession,
  AttendanceSettings,
  AttendanceStatus,
  BreakSession,
  CompanyHoliday,
  CompanyMember,
  EmployeeActivityEvent,
  EmployeeWorkType,
  FieldMeeting,
  FieldMeetingStatus,
  FollowUp,
  Lead,
  LeadInteraction,
  LocationAvailabilityStatus,
  LocationCapture,
  LocationCaptureMode,
  MeetingOutcome,
  MeetingReport,
  TenantRole,
  WorkforceActivityStatus,
} from '../types/crm';

export const DEFAULT_WORKFORCE_TIMEZONE = 'Asia/Kolkata';

export const EMPLOYEE_WORK_TYPE_LABELS: Record<EmployeeWorkType, string> = {
  office_sales: 'Office Sales',
  field_sales: 'Field Sales',
  hybrid_sales: 'Hybrid Sales',
};

export const ATTENDANCE_STATUS_META: Record<
  AttendanceStatus,
  { label: string; toneClass: string }
> = {
  present: { label: 'Present', toneClass: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  late: { label: 'Late', toneClass: 'bg-amber-50 text-amber-800 border-amber-200' },
  half_day: { label: 'Half Day', toneClass: 'bg-orange-50 text-orange-800 border-orange-200' },
  absent: { label: 'Absent', toneClass: 'bg-red-50 text-red-800 border-red-200' },
  on_leave: { label: 'On Leave', toneClass: 'bg-sky-50 text-sky-800 border-sky-200' },
  holiday: { label: 'Holiday', toneClass: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  weekly_off: { label: 'Weekly Off', toneClass: 'bg-slate-100 text-slate-700 border-slate-200' },
  incomplete_attendance: {
    label: 'Incomplete Attendance',
    toneClass: 'bg-rose-50 text-rose-800 border-rose-200',
  },
  pending_review: {
    label: 'Pending Review',
    toneClass: 'bg-amber-50 text-amber-900 border-amber-300',
  },
};

export const FIELD_MEETING_STATUS_META: Record<
  FieldMeetingStatus,
  { label: string; toneClass: string }
> = {
  scheduled: { label: 'Scheduled', toneClass: 'bg-slate-100 text-slate-800 border-slate-200' },
  in_progress: {
    label: 'In Progress',
    toneClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  awaiting_remarks: {
    label: 'Awaiting Remarks',
    toneClass: 'bg-amber-50 text-amber-900 border-amber-300',
  },
  completed: {
    label: 'Completed',
    toneClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  rescheduled: {
    label: 'Rescheduled',
    toneClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  },
  cancelled: {
    label: 'Cancelled',
    toneClass: 'bg-slate-100 text-slate-500 border-slate-200',
  },
  missed: {
    label: 'Missed',
    toneClass: 'bg-red-50 text-red-800 border-red-200',
  },
};

export const MEETING_OUTCOMES: MeetingOutcome[] = [
  'Customer Interested',
  'Follow-up Required',
  'Quotation Requested',
  'Demo Required',
  'Negotiation',
  'Deal Closed / Converted',
  'Not Interested',
  'Customer Unavailable',
  'Meeting Rescheduled',
  'Other',
];

export const OUTCOMES_REQUIRING_NEXT_FOLLOWUP: ReadonlySet<MeetingOutcome> = new Set([
  'Customer Interested',
  'Follow-up Required',
  'Quotation Requested',
  'Demo Required',
  'Negotiation',
  'Customer Unavailable',
  'Meeting Rescheduled',
]);

export const WEEKDAY_LABELS: Array<{ day: number; short: string; label: string }> = [
  { day: 1, short: 'Mon', label: 'Monday' },
  { day: 2, short: 'Tue', label: 'Tuesday' },
  { day: 3, short: 'Wed', label: 'Wednesday' },
  { day: 4, short: 'Thu', label: 'Thursday' },
  { day: 5, short: 'Fri', label: 'Friday' },
  { day: 6, short: 'Sat', label: 'Saturday' },
  { day: 0, short: 'Sun', label: 'Sunday' },
];

export function createDefaultAttendanceSettings(
  companyId: string,
  timezone = DEFAULT_WORKFORCE_TIMEZONE,
  updatedByUid = ''
): AttendanceSettings {
  return {
    id: 'default',
    companyId,
    timezone: timezone || DEFAULT_WORKFORCE_TIMEZONE,
    workingDays: [1, 2, 3, 4, 5, 6],
    officeStartTime: '09:30',
    officeEndTime: '18:30',
    expectedDailyWorkingHours: 8,
    halfDayThresholdHours: 4,
    lateGraceMinutes: 15,
    expectedBreakMinutes: 60,
    absentCutoffTime: '14:00',
    branches: ['Head Office'],
    defaultEmployeeWorkType: 'office_sales',
    locationCaptureMode: 'optional',
    locationMaxAccuracyMeters: 500,
    allowFieldExecSelfSchedule: true,
    allowManagerApproveCorrections: true,
    locationRetentionDays: 180,
    activityRetentionDays: 180,
    updatedByUid,
  };
}

// ============================================================================
// Timestamp & Timezone Utilities (Default: Asia/Kolkata)
// ============================================================================

export function resolveTimestampMillis(
  ts: unknown,
  fallbackIso?: string
): number | null {
  if (ts && typeof ts === 'object') {
    const obj = ts as { toMillis?: () => number; seconds?: number };
    if (typeof obj.toMillis === 'function') {
      const m = obj.toMillis();
      if (Number.isFinite(m) && m > 0) return m;
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      return obj.seconds * 1000;
    }
  }
  if (typeof ts === 'string' && ts.trim()) {
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (fallbackIso && fallbackIso.trim()) {
    const parsed = Date.parse(fallbackIso);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function getDateYmdInTimezone(
  dateInput: Date | number | string = Date.now(),
  timezone = DEFAULT_WORKFORCE_TIMEZONE
): string {
  const date =
    dateInput instanceof Date
      ? dateInput
      : new Date(typeof dateInput === 'number' ? dateInput : Date.parse(dateInput));
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || DEFAULT_WORKFORCE_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value || '2026';
    const m = parts.find((p) => p.type === 'month')?.value || '01';
    const d = parts.find((p) => p.type === 'day')?.value || '01';
    return `${y}-${m}-${d}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function getTimeMinutesInTimezone(
  dateInput: Date | number | string,
  timezone = DEFAULT_WORKFORCE_TIMEZONE
): number {
  const date =
    dateInput instanceof Date
      ? dateInput
      : new Date(typeof dateInput === 'number' ? dateInput : Date.parse(dateInput));
  if (Number.isNaN(date.getTime())) return 0;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || DEFAULT_WORKFORCE_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const h = Number(parts.find((p) => p.type === 'hour')?.value || '0') % 24;
    const m = Number(parts.find((p) => p.type === 'minute')?.value || '0');
    return h * 60 + m;
  } catch {
    return date.getUTCHours() * 60 + date.getUTCMinutes();
  }
}

export function parseHhMmToMinutes(hhmm: string, fallbackMinutes = 570): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec((hhmm || '').trim());
  if (!match) return fallbackMinutes;
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  return h * 60 + m;
}

export function getWeekdayForYmd(ymd: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return new Date().getDay();
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0));
  return dt.getUTCDay();
}

export function formatMinutesAsHoursMinutes(totalMinutes: number): string {
  const safe = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h 00m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export function formatTimeInTimezone(
  ts: unknown,
  fallbackIso?: string,
  timezone = DEFAULT_WORKFORCE_TIMEZONE
): string {
  const ms = resolveTimestampMillis(ts, fallbackIso);
  if (!ms) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timezone || DEFAULT_WORKFORCE_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

export function formatDateTimeInTimezone(
  ts: unknown,
  fallbackIso?: string,
  timezone = DEFAULT_WORKFORCE_TIMEZONE
): string {
  const ms = resolveTimestampMillis(ts, fallbackIso);
  if (!ms) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timezone || DEFAULT_WORKFORCE_TIMEZONE,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

// ============================================================================
// Safe Google Maps Coordinate URL Builder (NO paid Maps API)
// ============================================================================

export function buildGoogleMapsCoordinateUrl(
  latitude: number | null | undefined,
  longitude: number | null | undefined
): string | null {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  const lat = Number(latitude.toFixed(6));
  const lng = Number(longitude.toFixed(6));
  return `https://www.google.com/maps?q=${lat},${lng}`;
}

export function hasCapturedCoordinates(loc: LocationCapture | null | undefined): boolean {
  if (!loc) return false;
  return (
    (loc.status === 'captured' || loc.status === 'inaccurate') &&
    buildGoogleMapsCoordinateUrl(loc.latitude, loc.longitude) !== null
  );
}

export const LOCATION_DISCLOSURE_NOTICE =
  'Location is captured only when you press Check In, Check Out, Start Meeting, or End Meeting. Browser GPS coordinates are approximate and are never tracked continuously in the background.';

export async function captureBrowserLocation(options: {
  mode: LocationCaptureMode;
  maxAccuracyMeters?: number;
  timeoutMs?: number;
}): Promise<LocationCapture> {
  const nowIso = new Date().toISOString();
  if (options.mode === 'off') {
    return {
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      capturedAtIso: nowIso,
      status: 'not_required',
      exceptionReason: '',
      requiresReview: false,
    };
  }

  const maxAcc = options.maxAccuracyMeters ?? 500;
  const isStrict = options.mode === 'required_with_exception';

  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return {
      latitude: null,
      longitude: null,
      accuracyMeters: null,
      capturedAtIso: nowIso,
      status: 'unavailable',
      exceptionReason: '',
      requiresReview: false,
    };
  }

  const timeoutMs = Math.min(Math.max(1500, options.timeoutMs ?? 4000), 6000);

  return new Promise<LocationCapture>((resolve) => {
    let settled = false;
    const finish = (payload: LocationCapture) => {
      if (settled) return;
      settled = true;
      if (failsafeTimer !== null) {
        clearTimeout(failsafeTimer);
      }
      resolve(payload);
    };

    const failsafeTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      finish({
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        capturedAtIso: new Date().toISOString(),
        status: 'timeout',
        exceptionReason: '',
        requiresReview: false,
      });
    }, timeoutMs + 400);

    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          const rawAcc = Number.isFinite(pos.coords.accuracy)
            ? Math.max(0, Math.round(pos.coords.accuracy))
            : null;
          const acc = rawAcc !== null ? Math.min(100000, rawAcc) : null;
          const isValid =
            Number.isFinite(lat) &&
            Number.isFinite(lng) &&
            lat >= -90 &&
            lat <= 90 &&
            lng >= -180 &&
            lng <= 180;

          if (!isValid) {
            finish({
              latitude: null,
              longitude: null,
              accuracyMeters: null,
              capturedAtIso: new Date().toISOString(),
              status: 'unavailable',
              exceptionReason: '',
              requiresReview: false,
            });
            return;
          }

          const isInaccurate = rawAcc !== null && rawAcc > maxAcc;
          finish({
            latitude: Number(lat.toFixed(6)),
            longitude: Number(lng.toFixed(6)),
            accuracyMeters: acc,
            capturedAtIso: new Date().toISOString(),
            status: isInaccurate ? 'inaccurate' : 'captured',
            exceptionReason: '',
            requiresReview: isStrict && isInaccurate,
          });
        },
        (err) => {
          let status: LocationAvailabilityStatus = 'unavailable';
          if (err && err.code === 1) status = 'denied';
          else if (err && err.code === 3) status = 'timeout';
          finish({
            latitude: null,
            longitude: null,
            accuracyMeters: null,
            capturedAtIso: new Date().toISOString(),
            status,
            exceptionReason: '',
            requiresReview: false,
          });
        },
        {
          enableHighAccuracy: true,
          timeout: timeoutMs,
          maximumAge: 60000,
        }
      );
    } catch {
      finish({
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        capturedAtIso: new Date().toISOString(),
        status: 'unavailable',
        exceptionReason: '',
        requiresReview: false,
      });
    }
  });
}

// ============================================================================
// Attendance Duration & Status Engine (Server-Timestamp Driven)
// ============================================================================

export interface ComputedAttendanceDurations {
  grossMinutes: number;
  completedBreakMinutes: number;
  activeBreakMinutes: number;
  totalBreakMinutes: number;
  netWorkingMinutes: number;
}

export function calculateAttendanceDurations(
  session: Pick<AttendanceSession, 'checkInAt' | 'checkInIso' | 'checkOutAt' | 'checkOutIso' | 'isActive'>,
  breaks: Array<Pick<BreakSession, 'startedAt' | 'startedAtIso' | 'endedAt' | 'endedAtIso' | 'isActive' | 'durationMinutes'>>,
  nowMs = Date.now()
): ComputedAttendanceDurations {
  const startMs = resolveTimestampMillis(session.checkInAt, session.checkInIso);
  if (!startMs) {
    return {
      grossMinutes: 0,
      completedBreakMinutes: 0,
      activeBreakMinutes: 0,
      totalBreakMinutes: 0,
      netWorkingMinutes: 0,
    };
  }

  const endMs = session.isActive
    ? Math.max(startMs, nowMs)
    : resolveTimestampMillis(session.checkOutAt, session.checkOutIso) ?? Math.max(startMs, nowMs);

  const grossMinutes = Math.max(0, Math.round((endMs - startMs) / 60000));

  let completedBreakMinutes = 0;
  let activeBreakMinutes = 0;

  for (const brk of breaks) {
    const bStart = resolveTimestampMillis(brk.startedAt, brk.startedAtIso);
    const bEnd = resolveTimestampMillis(brk.endedAt, brk.endedAtIso);
    if (!brk.isActive) {
      if (bStart && bEnd && bEnd >= bStart) {
        completedBreakMinutes += Math.max(0, Math.round((bEnd - bStart) / 60000));
      } else if (typeof brk.durationMinutes === 'number' && brk.durationMinutes > 0) {
        completedBreakMinutes += Math.round(brk.durationMinutes);
      }
    } else if (bStart) {
      activeBreakMinutes += Math.max(0, Math.round((Math.max(bStart, nowMs) - bStart) / 60000));
    }
  }

  // Net working hours subtract completed break durations (and active break when viewing live)
  const netWorkingMinutes = Math.max(0, grossMinutes - completedBreakMinutes - activeBreakMinutes);
  return {
    grossMinutes,
    completedBreakMinutes,
    activeBreakMinutes,
    totalBreakMinutes: completedBreakMinutes + activeBreakMinutes,
    netWorkingMinutes,
  };
}

export function calculateLateMinutes(
  checkInMs: number,
  settings: Pick<AttendanceSettings, 'timezone' | 'officeStartTime' | 'lateGraceMinutes'>
): { isLate: boolean; lateMinutes: number } {
  const checkInLocalMin = getTimeMinutesInTimezone(checkInMs, settings.timezone);
  const shiftStartMin = parseHhMmToMinutes(settings.officeStartTime, 9 * 60 + 30);
  const grace = Math.max(0, Number(settings.lateGraceMinutes) || 0);
  const diff = checkInLocalMin - shiftStartMin;
  if (diff > grace) {
    return { isLate: true, lateMinutes: diff };
  }
  return { isLate: false, lateMinutes: 0 };
}

export function computeAttendanceStatus(params: {
  session: AttendanceSession | null;
  breaks: BreakSession[];
  settings: AttendanceSettings;
  dateYmd: string;
  holidays: CompanyHoliday[];
  leaves: ApprovedLeaveRecord[];
  employeeUid: string;
  employeeBranch?: string;
  nowMs?: number;
}): AttendanceStatus {
  const nowMs = params.nowMs ?? Date.now();
  const tz = params.settings.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const todayYmd = getDateYmdInTimezone(nowMs, tz);

  // 1. Check approved leave
  const onApprovedLeave = params.leaves.some(
    (l) =>
      l.employeeUid === params.employeeUid &&
      params.dateYmd >= l.startDate &&
      params.dateYmd <= l.endDate
  );

  // 2. Check holiday
  const isHoliday = params.holidays.some(
    (h) =>
      h.date === params.dateYmd &&
      (!h.branchName || !params.employeeBranch || h.branchName === params.employeeBranch)
  );

  // 3. Check weekly off
  const weekday = getWeekdayForYmd(params.dateYmd);
  const isWeeklyOff = !params.settings.workingDays.includes(weekday);

  if (!params.session) {
    if (onApprovedLeave) return 'on_leave';
    if (isHoliday) return 'holiday';
    if (isWeeklyOff) return 'weekly_off';

    // Do NOT automatically mark employees absent before the configured attendance deadline!
    if (params.dateYmd > todayYmd) {
      return 'pending_review';
    }
    if (params.dateYmd === todayYmd) {
      const nowLocalMin = getTimeMinutesInTimezone(nowMs, tz);
      const cutoffMin = parseHhMmToMinutes(params.settings.absentCutoffTime, 14 * 60);
      if (nowLocalMin < cutoffMin) {
        return 'pending_review';
      }
    }
    return 'absent';
  }

  // Session exists
  if (params.session.requiresReview) {
    return 'pending_review';
  }

  // Overnight / unclosed session from a previous calendar day
  if (params.session.isActive && params.session.attendanceDate < todayYmd) {
    return 'incomplete_attendance';
  }

  const durations = calculateAttendanceDurations(params.session, params.breaks, nowMs);
  const checkInMs = resolveTimestampMillis(params.session.checkInAt, params.session.checkInIso);
  const lateness = checkInMs
    ? calculateLateMinutes(checkInMs, params.settings)
    : { isLate: params.session.isLate, lateMinutes: params.session.lateMinutes };

  // Completed session duration checks
  if (!params.session.isActive) {
    const netHours = durations.netWorkingMinutes / 60;
    const halfDayCutoff = Math.max(1, Number(params.settings.halfDayThresholdHours) || 4);
    const fullDayMin = Math.max(
      halfDayCutoff,
      (Number(params.settings.expectedDailyWorkingHours) || 8) * 0.75
    );
    if (netHours < halfDayCutoff * 0.5) {
      return 'incomplete_attendance';
    }
    if (netHours < fullDayMin) {
      return 'half_day';
    }
  }

  if (lateness.isLate) return 'late';
  return 'present';
}

// ============================================================================
// Derived Workforce Activity Status (Strictly from recorded CRM/Attendance events)
// ============================================================================

export function deriveCurrentWorkforceActivityStatus(params: {
  todaySession: AttendanceSession | null;
  todayBreaks: BreakSession[];
  todayMeetings: FieldMeeting[];
}): WorkforceActivityStatus {
  const { todaySession, todayBreaks, todayMeetings } = params;
  if (!todaySession) return 'Not Checked In';
  if (!todaySession.isActive) return 'Checked Out';

  const hasActiveBreak =
    Boolean(todaySession.activeBreakId) ||
    todayBreaks.some((b) => b.attendanceSessionId === todaySession.id && b.isActive);
  if (hasActiveBreak) return 'On Break';

  const hasActiveMeeting = todayMeetings.some((m) => m.status === 'in_progress');
  if (hasActiveMeeting) return 'In Meeting';

  const hasOtherMeetingsToday = todayMeetings.some(
    (m) =>
      m.status === 'completed' ||
      m.status === 'awaiting_remarks' ||
      m.status === 'scheduled'
  );
  if (hasOtherMeetingsToday) return 'Between Meetings';

  return 'Checked In';
}

// ============================================================================
// Field Meeting Validation Rules (Start Meeting & Mandatory Report Submission)
// ============================================================================

export interface MeetingStartValidationResult {
  allowed: boolean;
  reason?: string;
}

export function validateMeetingStart(params: {
  isAuthenticated: boolean;
  isTenantMember: boolean;
  employeeUid: string;
  meeting: Pick<FieldMeeting, 'id' | 'companyId' | 'assignedEmployeeUid' | 'status'>;
  companyId: string;
  activeAttendanceSession: AttendanceSession | null;
  activeMeetingsForEmployee: FieldMeeting[];
}): MeetingStartValidationResult {
  if (!params.isAuthenticated || !params.isTenantMember) {
    return { allowed: false, reason: 'Authenticated company membership is required.' };
  }
  if (params.meeting.companyId !== params.companyId) {
    return { allowed: false, reason: 'Cross-company meeting access is prohibited.' };
  }
  if (params.meeting.assignedEmployeeUid !== params.employeeUid) {
    return {
      allowed: false,
      reason: 'Only the assigned field executive can start this meeting.',
    };
  }
  if (params.meeting.status !== 'scheduled' && params.meeting.status !== 'rescheduled') {
    return {
      allowed: false,
      reason: `Cannot start meeting while status is "${params.meeting.status}".`,
    };
  }
  if (!params.activeAttendanceSession || !params.activeAttendanceSession.isActive) {
    return {
      allowed: false,
      reason: 'Please Check In for work attendance before starting a field meeting.',
    };
  }
  if (params.activeAttendanceSession.activeBreakId) {
    return {
      allowed: false,
      reason: 'Please end your active break before starting a field meeting.',
    };
  }
  const overlapping = params.activeMeetingsForEmployee.find(
    (m) => m.id !== params.meeting.id && m.status === 'in_progress'
  );
  if (overlapping) {
    return {
      allowed: false,
      reason: `You already have an active meeting in progress ("${overlapping.meetingTitle || overlapping.customerName}"). End it before starting another.`,
    };
  }
  return { allowed: true };
}

export interface MeetingReportValidationResult {
  valid: boolean;
  errors: string[];
  requiresNextFollowUp: boolean;
}

export function validateMeetingReportSubmission(draft: {
  customerMet: boolean | null | undefined;
  outcome: MeetingOutcome | '';
  detailedRemarks: string;
  nextFollowUpDate: string;
}): MeetingReportValidationResult {
  const errors: string[] = [];

  if (typeof draft.customerMet !== 'boolean') {
    errors.push('Specify whether the customer was met (Yes / No).');
  }
  if (!draft.outcome || !MEETING_OUTCOMES.includes(draft.outcome)) {
    errors.push('Select a valid meeting outcome.');
  }
  const remarks = (draft.detailedRemarks || '').trim();
  if (remarks.length < 5) {
    errors.push('Detailed meeting remarks are mandatory (at least 5 characters).');
  }

  const requiresNextFollowUp =
    Boolean(draft.outcome) &&
    OUTCOMES_REQUIRING_NEXT_FOLLOWUP.has(draft.outcome as MeetingOutcome);

  if (requiresNextFollowUp && !(draft.nextFollowUpDate || '').trim()) {
    errors.push(
      `Next follow-up date & time is required when outcome is "${draft.outcome}".`
    );
  }

  return {
    valid: errors.length === 0,
    errors,
    requiresNextFollowUp,
  };
}

export function calculateMeetingDurationMinutes(
  startedAt: unknown,
  startedAtIso: string,
  endedAt: unknown,
  endedAtIso: string,
  fallbackNowMs?: number
): number {
  const s = resolveTimestampMillis(startedAt, startedAtIso);
  if (!s) return 0;
  const e = resolveTimestampMillis(endedAt, endedAtIso) ?? fallbackNowMs ?? s;
  return Math.max(0, Math.round((e - s) / 60000));
}

// ============================================================================
// Role & Team Visibility Scoping (RBAC)
// ============================================================================

export function canManagerViewEmployee(
  viewerRole: TenantRole,
  viewerUid: string,
  employee: Pick<CompanyMember, 'uid' | 'id' | 'reportingManagerUid' | 'teamId'>,
  managedTeamIds: ReadonlySet<string> = new Set()
): boolean {
  const empUid = employee.uid || employee.id;
  if (viewerRole === 'client_admin') return true;
  if (empUid === viewerUid) return true;
  if (viewerRole === 'sales_manager') {
    if (employee.reportingManagerUid === viewerUid) return true;
    if (employee.teamId && managedTeamIds.has(employee.teamId)) return true;
    return false;
  }
  return false;
}

export function filterEmployeesForRole(
  viewerRole: TenantRole,
  viewerUid: string,
  members: CompanyMember[],
  managedTeamIds: ReadonlySet<string> = new Set()
): CompanyMember[] {
  return members.filter((m) =>
    canManagerViewEmployee(viewerRole, viewerUid, m, managedTeamIds)
  );
}

// ============================================================================
// Office Sales Personal Metrics Engine
// ============================================================================

export interface OfficeSalesMetrics {
  assignedLeads: number;
  leadsContacted: number;
  followUpsCompleted: number;
  followUpsPending: number;
  overdueFollowUps: number;
  coldLeads: number;
  warmLeads: number;
  hotLeads: number;
  convertedLeads: number;
  convertedDealValue: number;
}

export function computeOfficeSalesMetrics(params: {
  employeeUid: string;
  leads: Lead[];
  followUps: FollowUp[];
  nowMs?: number;
}): OfficeSalesMetrics {
  const nowMs = params.nowMs ?? Date.now();
  const mine = params.leads.filter(
    (l) => !l.isArchived && l.assignedToUid === params.employeeUid
  );
  const myFollowUps = params.followUps.filter(
    (f) => f.assignedToUid === params.employeeUid
  );

  let leadsContacted = 0;
  let coldLeads = 0;
  let warmLeads = 0;
  let hotLeads = 0;
  let convertedLeads = 0;
  let convertedDealValue = 0;

  for (const lead of mine) {
    if (lead.lastContactedAt) leadsContacted += 1;
    const temp = lead.lead_temperature || lead.temperature || 'unclassified';
    if (temp === 'cold') coldLeads += 1;
    else if (temp === 'warm') warmLeads += 1;
    else if (temp === 'hot') hotLeads += 1;
    if (lead.status === 'won') {
      convertedLeads += 1;
      convertedDealValue += Number(lead.convertedDealValue ?? lead.dealValueInr ?? 0);
    }
  }

  let followUpsCompleted = 0;
  let followUpsPending = 0;
  let overdueFollowUps = 0;

  for (const fu of myFollowUps) {
    if (fu.status === 'completed') {
      followUpsCompleted += 1;
    } else if (fu.status === 'pending') {
      followUpsPending += 1;
      const dueMs = Date.parse(fu.dueAt);
      if (Number.isFinite(dueMs) && dueMs < nowMs) {
        overdueFollowUps += 1;
      }
    }
  }

  return {
    assignedLeads: mine.length,
    leadsContacted,
    followUpsCompleted,
    followUpsPending,
    overdueFollowUps,
    coldLeads,
    warmLeads,
    hotLeads,
    convertedLeads,
    convertedDealValue,
  };
}

// ============================================================================
// Centralized Manager Monitoring Dashboard (16 KPIs + 16-Column Activity Table)
// ============================================================================

export interface WorkforceDashboardKpis {
  totalEmployees: number;
  officeEmployees: number;
  fieldEmployees: number;
  hybridEmployees: number;
  checkedInToday: number;
  checkedOutToday: number;
  notCheckedIn: number;
  lateArrivals: number;
  onBreak: number;
  currentlyInMeetings: number;
  meetingsScheduledToday: number;
  meetingsCompletedToday: number;
  meetingsAwaitingRemarks: number;
  missedMeetings: number;
  totalFieldMeetingMinutes: number;
  overdueFollowUps: number;
}

export interface WorkforceEmployeeRow {
  member: CompanyMember;
  employeeUid: string;
  employeeName: string;
  workType: EmployeeWorkType;
  teamName: string;
  branchName: string;
  reportingManagerName: string;
  attendanceStatus: AttendanceStatus;
  checkInIso: string;
  checkOutIso: string;
  breakMinutes: number;
  workingMinutes: number;
  lastRecordedActivityIso: string;
  currentActivityStatus: WorkforceActivityStatus;
  activeMeeting: FieldMeeting | null;
  activeMeetingLabel: string;
  meetingsCompletedCount: number;
  meetingsPendingCount: number;
  totalMeetingMinutes: number;
  leadsUpdatedCount: number;
  followUpsCompletedCount: number;
  overdueFollowUpsCount: number;
  todaySession: AttendanceSession | null;
  requiresReview: boolean;
}

export function computeWorkforceDashboardSummary(params: {
  employees: CompanyMember[];
  sessions: AttendanceSession[];
  breaks: BreakSession[];
  meetings: FieldMeeting[];
  leads: Lead[];
  followUps: FollowUp[];
  activityEvents: EmployeeActivityEvent[];
  settings: AttendanceSettings;
  holidays: CompanyHoliday[];
  leaves: ApprovedLeaveRecord[];
  dateYmd: string;
  nowMs?: number;
}): {
  kpis: WorkforceDashboardKpis;
  rows: WorkforceEmployeeRow[];
} {
  const nowMs = params.nowMs ?? Date.now();
  const tz = params.settings.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const activeEmployees = params.employees.filter((m) => m.status === 'active');

  const kpis: WorkforceDashboardKpis = {
    totalEmployees: activeEmployees.length,
    officeEmployees: 0,
    fieldEmployees: 0,
    hybridEmployees: 0,
    checkedInToday: 0,
    checkedOutToday: 0,
    notCheckedIn: 0,
    lateArrivals: 0,
    onBreak: 0,
    currentlyInMeetings: 0,
    meetingsScheduledToday: 0,
    meetingsCompletedToday: 0,
    meetingsAwaitingRemarks: 0,
    missedMeetings: 0,
    totalFieldMeetingMinutes: 0,
    overdueFollowUps: 0,
  };

  const employeeUidSet = new Set(activeEmployees.map((e) => e.uid || e.id));

  // Count day meetings scoped to visible employees
  const dayMeetings = params.meetings.filter(
    (m) => m.scheduledDate === params.dateYmd && employeeUidSet.has(m.assignedEmployeeUid)
  );
  for (const mtg of dayMeetings) {
    if (mtg.status !== 'cancelled') kpis.meetingsScheduledToday += 1;
    if (mtg.status === 'completed') kpis.meetingsCompletedToday += 1;
    if (mtg.status === 'awaiting_remarks') kpis.meetingsAwaitingRemarks += 1;
    if (mtg.status === 'missed') kpis.missedMeetings += 1;
    if (mtg.status === 'completed' || mtg.status === 'awaiting_remarks') {
      kpis.totalFieldMeetingMinutes += Math.max(0, Number(mtg.durationMinutes) || 0);
    } else if (mtg.status === 'in_progress') {
      kpis.totalFieldMeetingMinutes += calculateMeetingDurationMinutes(
        mtg.startedAt,
        mtg.startedAtIso,
        null,
        '',
        nowMs
      );
    }
  }

  const rows: WorkforceEmployeeRow[] = activeEmployees.map((member) => {
    const uid = member.uid || member.id;
    const workType: EmployeeWorkType =
      member.employeeWorkType || params.settings.defaultEmployeeWorkType || 'office_sales';
    if (workType === 'office_sales') kpis.officeEmployees += 1;
    else if (workType === 'field_sales') kpis.fieldEmployees += 1;
    else kpis.hybridEmployees += 1;

    const empSessions = params.sessions
      .filter((s) => s.employeeUid === uid && s.attendanceDate === params.dateYmd)
      .sort(
        (a, b) =>
          (resolveTimestampMillis(b.checkInAt, b.checkInIso) ?? 0) -
          (resolveTimestampMillis(a.checkInAt, a.checkInIso) ?? 0)
      );
    const todaySession = empSessions[0] || null;

    const sessionBreaks = todaySession
      ? params.breaks.filter((b) => b.attendanceSessionId === todaySession.id)
      : [];

    const empMeetings = dayMeetings.filter((m) => m.assignedEmployeeUid === uid);
    const activeMeeting = empMeetings.find((m) => m.status === 'in_progress') || null;
    const meetingsCompletedCount = empMeetings.filter((m) => m.status === 'completed').length;
    const meetingsPendingCount = empMeetings.filter(
      (m) =>
        m.status === 'scheduled' ||
        m.status === 'rescheduled' ||
        m.status === 'awaiting_remarks'
    ).length;

    const totalMeetingMinutes = empMeetings.reduce((acc, m) => {
      if (m.status === 'completed' || m.status === 'awaiting_remarks') {
        return acc + Math.max(0, Number(m.durationMinutes) || 0);
      }
      if (m.status === 'in_progress') {
        return (
          acc +
          calculateMeetingDurationMinutes(m.startedAt, m.startedAtIso, null, '', nowMs)
        );
      }
      return acc;
    }, 0);

    const attendanceStatus = computeAttendanceStatus({
      session: todaySession,
      breaks: sessionBreaks,
      settings: params.settings,
      dateYmd: params.dateYmd,
      holidays: params.holidays,
      leaves: params.leaves,
      employeeUid: uid,
      employeeBranch: member.branchName,
      nowMs,
    });

    const durations = todaySession
      ? calculateAttendanceDurations(todaySession, sessionBreaks, nowMs)
      : {
          grossMinutes: 0,
          completedBreakMinutes: 0,
          activeBreakMinutes: 0,
          totalBreakMinutes: 0,
          netWorkingMinutes: 0,
        };

    const currentActivityStatus = deriveCurrentWorkforceActivityStatus({
      todaySession,
      todayBreaks: sessionBreaks,
      todayMeetings: empMeetings,
    });

    if (todaySession) {
      if (todaySession.isActive) kpis.checkedInToday += 1;
      else kpis.checkedOutToday += 1;
      if (todaySession.isLate || attendanceStatus === 'late') kpis.lateArrivals += 1;
    } else {
      kpis.notCheckedIn += 1;
    }
    if (currentActivityStatus === 'On Break') kpis.onBreak += 1;
    if (currentActivityStatus === 'In Meeting') kpis.currentlyInMeetings += 1;

    // Leads updated today by/for employee
    const leadsUpdatedCount = params.leads.filter((l) => {
      if (l.isArchived || l.assignedToUid !== uid) return false;
      const updMs = resolveTimestampMillis(l.updatedAt);
      return updMs ? getDateYmdInTimezone(updMs, tz) === params.dateYmd : false;
    }).length;

    // Follow-ups completed today & overdue follow-ups
    const empFollowUps = params.followUps.filter((f) => f.assignedToUid === uid);
    const followUpsCompletedCount = empFollowUps.filter((f) => {
      if (f.status !== 'completed') return false;
      const cMs = resolveTimestampMillis(f.completedAt, f.completedAt);
      return cMs ? getDateYmdInTimezone(cMs, tz) === params.dateYmd : false;
    }).length;
    const overdueFollowUpsCount = empFollowUps.filter((f) => {
      if (f.status !== 'pending') return false;
      const dMs = Date.parse(f.dueAt);
      return Number.isFinite(dMs) && dMs < nowMs;
    }).length;
    kpis.overdueFollowUps += overdueFollowUpsCount;

    // Last recorded application activity (strictly from recorded events)
    const empEvents = params.activityEvents
      .filter((ev) => ev.employeeUid === uid)
      .sort(
        (a, b) =>
          (resolveTimestampMillis(b.createdAt) ?? 0) -
          (resolveTimestampMillis(a.createdAt) ?? 0)
      );
    const lastEventMs = empEvents[0] ? resolveTimestampMillis(empEvents[0].createdAt) : null;
    const lastRecordedActivityIso = lastEventMs
      ? new Date(lastEventMs).toISOString()
      : todaySession?.checkOutIso || todaySession?.checkInIso || '';

    return {
      member,
      employeeUid: uid,
      employeeName: member.displayName,
      workType,
      teamName: member.teamName || 'Unassigned',
      branchName: member.branchName || 'Head Office',
      reportingManagerName: member.reportingManagerName || '—',
      attendanceStatus,
      checkInIso: todaySession?.checkInIso || '',
      checkOutIso: todaySession?.checkOutIso || '',
      breakMinutes: durations.totalBreakMinutes,
      workingMinutes: durations.netWorkingMinutes,
      lastRecordedActivityIso,
      currentActivityStatus,
      activeMeeting,
      activeMeetingLabel: activeMeeting
        ? `${activeMeeting.customerName || activeMeeting.leadName} (${activeMeeting.meetingTitle})`
        : '—',
      meetingsCompletedCount,
      meetingsPendingCount,
      totalMeetingMinutes,
      leadsUpdatedCount,
      followUpsCompletedCount,
      overdueFollowUpsCount,
      todaySession,
      requiresReview:
        Boolean(todaySession?.requiresReview) ||
        empMeetings.some((m) => m.requiresReview),
    };
  });

  return { kpis, rows };
}

// ============================================================================
// Employee Daily Activity Timeline Builder (Section 11)
// ============================================================================

export interface TimelineEntry {
  id: string;
  timestampMs: number;
  timestampIso: string;
  category:
    | 'auth'
    | 'attendance'
    | 'break'
    | 'meeting'
    | 'lead'
    | 'followup'
    | 'correction';
  title: string;
  detail: string;
  leadId?: string;
  leadName?: string;
  meetingId?: string;
  locationLat?: number | null;
  locationLng?: number | null;
  locationAccuracyMeters?: number | null;
  locationStatus?: LocationAvailabilityStatus;
}

export function buildEmployeeDailyTimeline(params: {
  employeeUid: string;
  dateYmd: string;
  timezone?: string;
  activityEvents: EmployeeActivityEvent[];
  sessions: AttendanceSession[];
  breaks: BreakSession[];
  meetings: FieldMeeting[];
  reports: MeetingReport[];
  followUps: FollowUp[];
  interactions: LeadInteraction[];
}): TimelineEntry[] {
  const tz = params.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const entries: TimelineEntry[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (key: string, entry: TimelineEntry) => {
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    entries.push(entry);
  };

  // 1. Explicit Activity Events (CRM login/logout, lead updates, temperature changes, conversions, etc.)
  for (const ev of params.activityEvents) {
    if (ev.employeeUid !== params.employeeUid) continue;
    const ms = resolveTimestampMillis(ev.createdAt);
    const evDate = ev.activityDate || (ms ? getDateYmdInTimezone(ms, tz) : '');
    if (evDate !== params.dateYmd || !ms) continue;

    let category: TimelineEntry['category'] = 'lead';
    let title = ev.eventType.replace(/_/g, ' ');
    switch (ev.eventType) {
      case 'crm_login':
        category = 'auth';
        title = 'CRM Login';
        break;
      case 'crm_logout':
        category = 'auth';
        title = 'CRM Logout';
        break;
      case 'crm_session_activity':
        category = 'auth';
        title = 'Last Recorded CRM Activity';
        break;
      case 'attendance_check_in':
        category = 'attendance';
        title = 'Attendance Check-In';
        break;
      case 'attendance_check_out':
        category = 'attendance';
        title = 'Attendance Check-Out';
        break;
      case 'break_start':
        category = 'break';
        title = 'Break Started';
        break;
      case 'break_end':
        category = 'break';
        title = 'Break Ended';
        break;
      case 'meeting_scheduled':
        category = 'meeting';
        title = 'Field Meeting Scheduled';
        break;
      case 'meeting_started':
        category = 'meeting';
        title = 'Field Meeting Started';
        break;
      case 'meeting_ended':
        category = 'meeting';
        title = 'Field Meeting Ended';
        break;
      case 'meeting_report_submitted':
        category = 'meeting';
        title = 'Meeting Remarks Submitted';
        break;
      case 'lead_assigned':
        category = 'lead';
        title = 'Lead Assigned';
        break;
      case 'interaction_recorded':
        category = 'lead';
        title = 'Customer Interaction Recorded';
        break;
      case 'temperature_changed':
        category = 'lead';
        title = 'Lead Temperature Changed';
        break;
      case 'followup_completed':
        category = 'followup';
        title = 'Follow-Up Completed';
        break;
      case 'lead_converted':
        category = 'lead';
        title = 'Lead Converted (Won)';
        break;
      case 'correction_requested':
        category = 'correction';
        title = 'Correction Requested';
        break;
      case 'correction_reviewed':
        category = 'correction';
        title = 'Correction Reviewed';
        break;
    }

    pushUnique(`ev_${ev.id}`, {
      id: ev.id,
      timestampMs: ms,
      timestampIso: new Date(ms).toISOString(),
      category,
      title,
      detail: ev.summary,
      leadId: ev.leadId || undefined,
      leadName: ev.leadName || undefined,
      meetingId: ev.meetingId || undefined,
      locationLat: ev.locationLat,
      locationLng: ev.locationLng,
      locationAccuracyMeters: ev.locationAccuracyMeters,
      locationStatus: ev.locationStatus,
    });
  }

  // 2. Supplement from Attendance Sessions (in case event log was trimmed)
  for (const s of params.sessions) {
    if (s.employeeUid !== params.employeeUid || s.attendanceDate !== params.dateYmd) continue;
    const inMs = resolveTimestampMillis(s.checkInAt, s.checkInIso);
    if (inMs && !entries.some((e) => e.category === 'attendance' && Math.abs(e.timestampMs - inMs) < 5000)) {
      pushUnique(`sess_in_${s.id}`, {
        id: `sess_in_${s.id}`,
        timestampMs: inMs,
        timestampIso: new Date(inMs).toISOString(),
        category: 'attendance',
        title: 'Attendance Check-In',
        detail: `${s.branchName || 'Office'} · ${EMPLOYEE_WORK_TYPE_LABELS[s.employeeWorkType]}`,
        locationLat: s.checkInLocation?.latitude ?? null,
        locationLng: s.checkInLocation?.longitude ?? null,
        locationAccuracyMeters: s.checkInLocation?.accuracyMeters ?? null,
        locationStatus: s.checkInLocation?.status,
      });
    }
    const outMs = resolveTimestampMillis(s.checkOutAt, s.checkOutIso);
    if (outMs && !entries.some((e) => e.category === 'attendance' && Math.abs(e.timestampMs - outMs) < 5000)) {
      pushUnique(`sess_out_${s.id}`, {
        id: `sess_out_${s.id}`,
        timestampMs: outMs,
        timestampIso: new Date(outMs).toISOString(),
        category: 'attendance',
        title: 'Attendance Check-Out',
        detail: `Net working time: ${formatMinutesAsHoursMinutes(s.netWorkingMinutes)}`,
        locationLat: s.checkOutLocation?.latitude ?? null,
        locationLng: s.checkOutLocation?.longitude ?? null,
        locationAccuracyMeters: s.checkOutLocation?.accuracyMeters ?? null,
        locationStatus: s.checkOutLocation?.status,
      });
    }
  }

  // 3. Supplement from Break Sessions
  for (const b of params.breaks) {
    if (b.employeeUid !== params.employeeUid || b.attendanceDate !== params.dateYmd) continue;
    const bStart = resolveTimestampMillis(b.startedAt, b.startedAtIso);
    if (bStart && !entries.some((e) => e.category === 'break' && Math.abs(e.timestampMs - bStart) < 5000)) {
      pushUnique(`brk_in_${b.id}`, {
        id: `brk_in_${b.id}`,
        timestampMs: bStart,
        timestampIso: new Date(bStart).toISOString(),
        category: 'break',
        title: 'Break Started',
        detail: `Type: ${b.breakType}${b.note ? ` · ${b.note}` : ''}`,
      });
    }
    const bEnd = resolveTimestampMillis(b.endedAt, b.endedAtIso);
    if (bEnd && !entries.some((e) => e.category === 'break' && Math.abs(e.timestampMs - bEnd) < 5000)) {
      pushUnique(`brk_out_${b.id}`, {
        id: `brk_out_${b.id}`,
        timestampMs: bEnd,
        timestampIso: new Date(bEnd).toISOString(),
        category: 'break',
        title: 'Break Ended',
        detail: `Duration: ${formatMinutesAsHoursMinutes(b.durationMinutes)}`,
      });
    }
  }

  // 4. Supplement from Field Meetings & Reports
  for (const m of params.meetings) {
    if (m.assignedEmployeeUid !== params.employeeUid || m.scheduledDate !== params.dateYmd) continue;
    const mStart = resolveTimestampMillis(m.startedAt, m.startedAtIso);
    if (mStart && !entries.some((e) => e.meetingId === m.id && e.title === 'Field Meeting Started')) {
      pushUnique(`mtg_start_${m.id}`, {
        id: `mtg_start_${m.id}`,
        timestampMs: mStart,
        timestampIso: new Date(mStart).toISOString(),
        category: 'meeting',
        title: 'Field Meeting Started',
        detail: `${m.customerName} — ${m.meetingTitle}`,
        leadId: m.leadId || undefined,
        leadName: m.leadName || undefined,
        meetingId: m.id,
        locationLat: m.startLocation?.latitude ?? null,
        locationLng: m.startLocation?.longitude ?? null,
        locationAccuracyMeters: m.startLocation?.accuracyMeters ?? null,
        locationStatus: m.startLocation?.status,
      });
    }
    const mEnd = resolveTimestampMillis(m.endedAt, m.endedAtIso);
    if (mEnd && !entries.some((e) => e.meetingId === m.id && e.title === 'Field Meeting Ended')) {
      pushUnique(`mtg_end_${m.id}`, {
        id: `mtg_end_${m.id}`,
        timestampMs: mEnd,
        timestampIso: new Date(mEnd).toISOString(),
        category: 'meeting',
        title: 'Field Meeting Ended',
        detail: `${m.customerName} · Duration ${formatMinutesAsHoursMinutes(m.durationMinutes)}`,
        leadId: m.leadId || undefined,
        leadName: m.leadName || undefined,
        meetingId: m.id,
        locationLat: m.endLocation?.latitude ?? null,
        locationLng: m.endLocation?.longitude ?? null,
        locationAccuracyMeters: m.endLocation?.accuracyMeters ?? null,
        locationStatus: m.endLocation?.status,
      });
    }
  }

  for (const r of params.reports) {
    if (r.employeeUid !== params.employeeUid || r.isDraft || r.meetingDate !== params.dateYmd) continue;
    const subMs = resolveTimestampMillis(r.updatedAt, r.submittedAtIso);
    if (subMs && !entries.some((e) => e.meetingId === r.meetingId && e.title === 'Meeting Remarks Submitted')) {
      pushUnique(`rpt_${r.id}`, {
        id: `rpt_${r.id}`,
        timestampMs: subMs,
        timestampIso: new Date(subMs).toISOString(),
        category: 'meeting',
        title: 'Meeting Remarks Submitted',
        detail: `Outcome: ${r.outcome} · Temp: ${r.updatedLeadTemperature.toUpperCase()}`,
        leadId: r.leadId || undefined,
        leadName: r.leadName || undefined,
        meetingId: r.meetingId,
      });
    }
  }

  // 5. Supplement from Lead Interactions & Completed Follow-ups
  for (const ix of params.interactions) {
    if (ix.authorUid !== params.employeeUid) continue;
    const ms = resolveTimestampMillis(ix.createdAt);
    if (!ms || getDateYmdInTimezone(ms, tz) !== params.dateYmd) continue;
    pushUnique(`ix_${ix.id}`, {
      id: `ix_${ix.id}`,
      timestampMs: ms,
      timestampIso: new Date(ms).toISOString(),
      category: 'lead',
      title: `Customer Interaction (${ix.channel.toUpperCase()})`,
      detail: `${ix.outcome ? `${ix.outcome}: ` : ''}${ix.summary}`,
      leadId: ix.leadId,
    });
  }

  for (const fu of params.followUps) {
    if (fu.assignedToUid !== params.employeeUid || fu.status !== 'completed' || !fu.completedAt) {
      continue;
    }
    const ms = resolveTimestampMillis(fu.completedAt, fu.completedAt);
    if (!ms || getDateYmdInTimezone(ms, tz) !== params.dateYmd) continue;
    pushUnique(`fu_${fu.id}`, {
      id: `fu_${fu.id}`,
      timestampMs: ms,
      timestampIso: new Date(ms).toISOString(),
      category: 'followup',
      title: 'Follow-Up Completed',
      detail: `${fu.leadName} (${fu.type}) — ${fu.note || 'Completed'}`,
      leadId: fu.leadId,
      leadName: fu.leadName,
    });
  }

  entries.sort((a, b) => a.timestampMs - b.timestampMs);
  return entries;
}
