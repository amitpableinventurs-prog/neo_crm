import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from '../lib/db/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  clampString,
  deriveLeadStatusFromStage,
  generateDocId,
  sanitizeId,
  sanitizeUid,
} from '../lib/validation';
import {
  calculateAttendanceDurations,
  calculateLateMinutes,
  calculateMeetingDurationMinutes,
  computeAttendanceStatus,
  createDefaultAttendanceSettings,
  DEFAULT_WORKFORCE_TIMEZONE,
  getDateYmdInTimezone,
  OUTCOMES_REQUIRING_NEXT_FOLLOWUP,
  resolveTimestampMillis,
  validateMeetingReportSubmission,
  validateMeetingStart,
} from '../lib/workforceEngine';
import { logCompanyAudit } from './crmService';
import { invalidateDashboardCache } from './dashboardService';
import type {
  ApprovedLeaveRecord,
  AttendanceCorrectionRequest,
  AttendanceSession,
  AttendanceSettings,
  AuthSessionStatus,
  BreakSession,
  BreakType,
  CompanyHoliday,
  CompanyMember,
  CorrectionRequestType,
  CorrectionTargetType,
  EmployeeActivityEvent,
  EmployeeActivityEventType,
  EmployeeTeam,
  EmployeeWorkType,
  FieldMeeting,
  FieldMeetingStatus,
  Lead,
  LeadTemperature,
  LeaveType,
  LocationCapture,
  MeetingOutcome,
  MeetingPriority,
  MeetingReport,
  TenantRole,
} from '../types/crm';

export interface WorkforceStateDoc {
  employeeUid: string;
  companyId: string;
  activeAttendanceSessionId: string;
  activeBreakId: string;
  activeMeetingId: string;
  updatedAt?: Timestamp | null;
}

function emptyWorkforceState(companyId: string, employeeUid: string): WorkforceStateDoc {
  return {
    employeeUid,
    companyId,
    activeAttendanceSessionId: '',
    activeBreakId: '',
    activeMeetingId: '',
  };
}

const MAX_SESSION_MINUTES = 43200; // 30 days cap so forgotten multi-day sessions can always check out cleanly

function clampSessionMinutes(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_SESSION_MINUTES, Math.max(0, Math.round(value)));
}

function sanitizeLocationPayload(loc: LocationCapture | null | undefined): LocationCapture | null {
  if (!loc) return null;
  const lat =
    typeof loc.latitude === 'number' && Number.isFinite(loc.latitude) && loc.latitude >= -90 && loc.latitude <= 90
      ? Number(loc.latitude.toFixed(6))
      : null;
  const lng =
    typeof loc.longitude === 'number' && Number.isFinite(loc.longitude) && loc.longitude >= -180 && loc.longitude <= 180
      ? Number(loc.longitude.toFixed(6))
      : null;
  const accuracyMeters =
    typeof loc.accuracyMeters === 'number' && Number.isFinite(loc.accuracyMeters) && loc.accuracyMeters >= 0
      ? Math.min(100000, Math.round(loc.accuracyMeters))
      : null;
  const validStatuses = new Set(['captured', 'denied', 'unavailable', 'timeout', 'inaccurate', 'not_required']);
  const status = validStatuses.has(loc.status) ? loc.status : 'unavailable';
  return {
    latitude: lat,
    longitude: lng,
    accuracyMeters,
    capturedAtIso: clampString(loc.capturedAtIso || new Date().toISOString(), 40),
    status,
    exceptionReason: clampString(loc.exceptionReason || '', 300),
    requiresReview: Boolean(loc.requiresReview),
  };
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    map.set(item.id, item);
  }
  return Array.from(map.values());
}

// ============================================================================
// Employee Activity Event Logging (Credential-Free, Append-Only)
// ============================================================================

export async function recordEmployeeActivityEvent(params: {
  companyId: string;
  employeeUid: string;
  employeeName: string;
  reportingManagerUid?: string;
  teamId?: string;
  timezone?: string;
  eventType: EmployeeActivityEventType;
  summary: string;
  leadId?: string;
  leadName?: string;
  meetingId?: string;
  sessionId?: string;
  sessionStatus?: AuthSessionStatus;
  sessionExpiresAtIso?: string;
  location?: LocationCapture | null;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const id = generateDocId('evt');
  const tz = params.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const activityDate = getDateYmdInTimezone(Date.now(), tz);

  const safeLoc = sanitizeLocationPayload(params.location);

  try {
    await setDoc(doc(db, 'companies', params.companyId, 'employee_activity_events', id), {
      id,
      companyId: params.companyId,
      employeeUid: sanitizeUid(params.employeeUid, 128),
      employeeName: clampString(params.employeeName || 'Employee', 100),
      reportingManagerUid: clampString(params.reportingManagerUid || '', 128),
      teamId: clampString(params.teamId || '', 128),
      activityDate,
      eventType: params.eventType,
      summary: clampString(params.summary, 400),
      leadId: clampString(params.leadId || '', 128),
      leadName: clampString(params.leadName || '', 120),
      meetingId: clampString(params.meetingId || '', 128),
      sessionId: clampString(params.sessionId || '', 128),
      sessionStatus: params.sessionStatus || '',
      sessionExpiresAtIso: clampString(params.sessionExpiresAtIso || '', 40),
      locationLat: safeLoc?.latitude ?? null,
      locationLng: safeLoc?.longitude ?? null,
      locationAccuracyMeters: safeLoc?.accuracyMeters ?? null,
      locationStatus: safeLoc?.status || 'not_required',
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    // Non-blocking audit/activity telemetry must not crash primary CRM action
    console.warn('Activity event write skipped:', err);
  }
}

export async function recordAuthActivityEvent(params: {
  companyId: string;
  employeeUid: string;
  employeeName: string;
  timezone?: string;
  eventType: 'crm_login' | 'crm_logout' | 'crm_session_activity';
  sessionStatus: AuthSessionStatus;
  sessionExpiresAtIso?: string;
}): Promise<void> {
  let reportingManagerUid = '';
  let teamId = '';
  try {
    const memberSnap = await getDoc(
      doc(db, 'companies', params.companyId, 'members', params.employeeUid)
    );
    if (memberSnap.exists()) {
      const m = memberSnap.data() as CompanyMember;
      reportingManagerUid = m.reportingManagerUid || '';
      teamId = m.teamId || '';
    }
  } catch {
    // ignore lookup failure
  }

  const summary =
    params.eventType === 'crm_login'
      ? 'Signed in to Neonage CRM workspace (separate from work attendance).'
      : params.eventType === 'crm_logout'
        ? 'Explicitly signed out of Neonage CRM (does not alter attendance check-in).'
        : 'Recorded active CRM workspace interaction.';

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: params.employeeUid,
    employeeName: params.employeeName,
    reportingManagerUid,
    teamId,
    timezone: params.timezone,
    eventType: params.eventType,
    summary,
    sessionStatus: params.sessionStatus,
    sessionExpiresAtIso: params.sessionExpiresAtIso || '',
  });
}

// ============================================================================
// Attendance Settings, Teams, Holidays & Approved Leave Records
// ============================================================================

export async function fetchAttendanceSettings(
  companyId: string,
  fallbackTimezone = DEFAULT_WORKFORCE_TIMEZONE
): Promise<AttendanceSettings> {
  const path = `companies/${companyId}/attendance_settings/default`;
  try {
    const snap = await getDoc(doc(db, 'companies', companyId, 'attendance_settings', 'default'));
    if (snap.exists()) {
      return snap.data() as AttendanceSettings;
    }
    return createDefaultAttendanceSettings(companyId, fallbackTimezone);
  } catch (err) {
    console.warn('Unable to fetch attendance settings, using defaults:', path, err);
    return createDefaultAttendanceSettings(companyId, fallbackTimezone);
  }
}

export async function saveAttendanceSettings(
  companyId: string,
  settings: Omit<AttendanceSettings, 'id' | 'companyId' | 'updatedByUid' | 'createdAt' | 'updatedAt'>
): Promise<AttendanceSettings> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const ref = doc(db, 'companies', companyId, 'attendance_settings', 'default');
  const path = `companies/${companyId}/attendance_settings/default`;
  const existing = await getDoc(ref);

  const sanitizedBranches = (settings.branches || ['Head Office'])
    .map((b) => clampString(b, 80))
    .filter(Boolean)
    .slice(0, 50);

  const sanitizedWorkingDays = Array.from(
    new Set((settings.workingDays || [1, 2, 3, 4, 5, 6]).filter((d) => d >= 0 && d <= 6))
  );
  if (sanitizedWorkingDays.length === 0) sanitizedWorkingDays.push(1, 2, 3, 4, 5);

  const payload = {
    id: 'default',
    companyId,
    timezone: clampString(settings.timezone || DEFAULT_WORKFORCE_TIMEZONE, 64),
    workingDays: sanitizedWorkingDays,
    officeStartTime: /^\d{2}:\d{2}$/.test(settings.officeStartTime)
      ? settings.officeStartTime
      : '09:30',
    officeEndTime: /^\d{2}:\d{2}$/.test(settings.officeEndTime)
      ? settings.officeEndTime
      : '18:30',
    expectedDailyWorkingHours: Math.min(24, Math.max(1, Number(settings.expectedDailyWorkingHours) || 8)),
    halfDayThresholdHours: Math.min(12, Math.max(1, Number(settings.halfDayThresholdHours) || 4)),
    lateGraceMinutes: Math.min(180, Math.max(0, Math.round(Number(settings.lateGraceMinutes) || 0))),
    expectedBreakMinutes: Math.min(240, Math.max(0, Math.round(Number(settings.expectedBreakMinutes) || 60))),
    absentCutoffTime: /^\d{2}:\d{2}$/.test(settings.absentCutoffTime)
      ? settings.absentCutoffTime
      : '14:00',
    branches: sanitizedBranches.length > 0 ? sanitizedBranches : ['Head Office'],
    defaultEmployeeWorkType: settings.defaultEmployeeWorkType || 'office_sales',
    locationCaptureMode: settings.locationCaptureMode || 'optional',
    locationMaxAccuracyMeters: Math.min(
      10000,
      Math.max(20, Math.round(Number(settings.locationMaxAccuracyMeters) || 500))
    ),
    allowFieldExecSelfSchedule: Boolean(settings.allowFieldExecSelfSchedule),
    allowManagerApproveCorrections: Boolean(settings.allowManagerApproveCorrections),
    locationRetentionDays: Math.min(3650, Math.max(7, Math.round(Number(settings.locationRetentionDays) || 180))),
    activityRetentionDays: Math.min(3650, Math.max(7, Math.round(Number(settings.activityRetentionDays) || 180))),
    updatedByUid: user.uid,
    createdAt: existing.exists() ? existing.data().createdAt : serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }

  await logCompanyAudit({
    companyId,
    action: 'ATTENDANCE_SETTINGS_UPDATED',
    targetType: 'attendance',
    targetId: 'default',
    summary: `Updated attendance policy (${payload.officeStartTime}-${payload.officeEndTime}, TZ ${payload.timezone}, GPS=${payload.locationCaptureMode}).`,
  });

  return payload as unknown as AttendanceSettings;
}

export async function createEmployeeTeam(
  companyId: string,
  input: {
    name: string;
    branchName: string;
    managerUid: string;
    managerName: string;
    description: string;
  }
): Promise<EmployeeTeam> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const name = clampString(input.name, 80);
  if (name.length < 2) throw new Error('Team name must be at least 2 characters.');

  const id = generateDocId('team');
  const path = `companies/${companyId}/employee_teams/${id}`;
  const payload = {
    id,
    companyId,
    name,
    branchName: clampString(input.branchName || 'Head Office', 80),
    managerUid: clampString(input.managerUid || '', 128),
    managerName: clampString(input.managerName || '', 100),
    description: clampString(input.description || '', 300),
    createdByUid: user.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'companies', companyId, 'employee_teams', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }

  await logCompanyAudit({
    companyId,
    action: 'TEAM_CREATED',
    targetType: 'workforce',
    targetId: id,
    summary: `Created sales team "${name}" (${payload.branchName}) led by ${payload.managerName || 'Unassigned'}.`,
  });

  return payload as unknown as EmployeeTeam;
}

export async function deleteEmployeeTeam(companyId: string, teamId: string, teamName: string): Promise<void> {
  const path = `companies/${companyId}/employee_teams/${teamId}`;
  try {
    await deleteDoc(doc(db, 'companies', companyId, 'employee_teams', teamId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
  await logCompanyAudit({
    companyId,
    action: 'TEAM_DELETED',
    targetType: 'workforce',
    targetId: teamId,
    summary: `Removed sales team "${teamName}".`,
  });
}

export async function saveCompanyHoliday(
  companyId: string,
  input: { date: string; name: string; branchName?: string; isOptional?: boolean }
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const id = generateDocId('hol');
  const path = `companies/${companyId}/holidays/${id}`;
  try {
    await setDoc(doc(db, 'companies', companyId, 'holidays', id), {
      id,
      companyId,
      date: clampString(input.date, 10),
      name: clampString(input.name, 100),
      branchName: clampString(input.branchName || '', 80),
      isOptional: Boolean(input.isOptional),
      createdByUid: user.uid,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteCompanyHoliday(companyId: string, holidayId: string): Promise<void> {
  const path = `companies/${companyId}/holidays/${holidayId}`;
  try {
    await deleteDoc(doc(db, 'companies', companyId, 'holidays', holidayId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveApprovedLeave(
  companyId: string,
  input: {
    employee: CompanyMember;
    startDate: string;
    endDate: string;
    leaveType: LeaveType;
    reason: string;
    approverName: string;
  }
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  if (input.endDate < input.startDate) {
    throw new Error('Leave end date cannot be earlier than start date.');
  }
  const id = generateDocId('lve');
  const path = `companies/${companyId}/approved_leave_records/${id}`;
  try {
    await setDoc(doc(db, 'companies', companyId, 'approved_leave_records', id), {
      id,
      companyId,
      employeeUid: sanitizeUid(input.employee.uid || input.employee.id, 128),
      employeeName: clampString(input.employee.displayName, 100),
      reportingManagerUid: clampString(input.employee.reportingManagerUid || '', 128),
      teamId: clampString(input.employee.teamId || '', 128),
      startDate: clampString(input.startDate, 10),
      endDate: clampString(input.endDate, 10),
      leaveType: input.leaveType,
      reason: clampString(input.reason || '', 300),
      approvedByUid: user.uid,
      approvedByName: clampString(input.approverName || user.displayName || 'Manager', 100),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteApprovedLeave(companyId: string, leaveId: string): Promise<void> {
  const path = `companies/${companyId}/approved_leave_records/${leaveId}`;
  try {
    await deleteDoc(doc(db, 'companies', companyId, 'approved_leave_records', leaveId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ============================================================================
// Transactional Attendance Management (Check In / Check Out / Break Start / Break End)
// ============================================================================

export async function checkInEmployee(params: {
  companyId: string;
  employee: CompanyMember;
  settings: AttendanceSettings;
  location: LocationCapture | null;
}): Promise<AttendanceSession> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in before checking in.');

  const uid = user.uid;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tz = params.settings.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const attendanceDate = getDateYmdInTimezone(nowMs, tz);
  const lateness = calculateLateMinutes(nowMs, params.settings);
  const workType: EmployeeWorkType =
    params.employee.employeeWorkType || params.settings.defaultEmployeeWorkType || 'office_sales';

  // Employees and Client Admins check in independently without requiring manager approval.
  const safeLocation = sanitizeLocationPayload(params.location);
  const checkInLocation = safeLocation ? { ...safeLocation, requiresReview: false } : null;

  const sessionId = generateDocId('att');
  const stateRef = doc(db, 'companies', params.companyId, 'workforce_states', uid);
  const sessionRef = doc(db, 'companies', params.companyId, 'attendance_sessions', sessionId);

  const newSessionPayload = {
    id: sessionId,
    companyId: params.companyId,
    employeeUid: uid,
    employeeName: clampString(params.employee.displayName || user.displayName || 'Employee', 100),
    employeeCode: clampString(params.employee.employeeCode || '', 40),
    employeeWorkType: workType,
    reportingManagerUid: clampString(params.employee.reportingManagerUid || '', 128),
    teamId: clampString(params.employee.teamId || '', 128),
    branchName: clampString(params.employee.branchName || params.settings.branches[0] || 'Head Office', 80),
    attendanceDate,
    checkInAt: serverTimestamp(),
    checkInIso: nowIso,
    checkOutAt: null,
    checkOutIso: '',
    isActive: true,
    activeBreakId: '',
    totalBreakMinutes: 0,
    grossWorkingMinutes: 0,
    netWorkingMinutes: 0,
    status: lateness.isLate ? 'late' : 'present',
    isLate: lateness.isLate,
    lateMinutes: Math.min(1440, Math.max(0, Math.round(lateness.lateMinutes))),
    checkInLocation,
    checkOutLocation: null,
    requiresReview: false,
    reviewNote: '',
    correctionCount: 0,
    lastCorrectionId: '',
    originalCheckInIso: nowIso,
    originalCheckOutIso: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await runTransaction(db, async (tx) => {
      const stateSnap = await tx.get(stateRef);
      const state = stateSnap.exists()
        ? (stateSnap.data() as WorkforceStateDoc)
        : emptyWorkforceState(params.companyId, uid);

      if (state.activeAttendanceSessionId) {
        const existingSessRef = doc(
          db,
          'companies',
          params.companyId,
          'attendance_sessions',
          state.activeAttendanceSessionId
        );
        const existingSessSnap = await tx.get(existingSessRef);
        if (existingSessSnap.exists() && (existingSessSnap.data() as AttendanceSession).isActive) {
          throw new Error(
            'You already have an active attendance session. Please check out (or request a manager correction for an unclosed previous session) before checking in again.'
          );
        }
      }

      tx.set(sessionRef, newSessionPayload);
      tx.set(stateRef, {
        employeeUid: uid,
        companyId: params.companyId,
        activeAttendanceSessionId: sessionId,
        activeBreakId: '',
        activeMeetingId: '',
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('active attendance session')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `companies/${params.companyId}/attendance_sessions/${sessionId}`);
  }

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: uid,
    employeeName: newSessionPayload.employeeName,
    reportingManagerUid: newSessionPayload.reportingManagerUid,
    teamId: newSessionPayload.teamId,
    timezone: tz,
    eventType: 'attendance_check_in',
    summary: `Checked in (${newSessionPayload.branchName})${lateness.isLate ? ` · Late by ${lateness.lateMinutes}m` : ''}.`,
    sessionId,
    location: params.location,
  });

  return newSessionPayload as unknown as AttendanceSession;
}

export async function startEmployeeBreak(params: {
  companyId: string;
  employee: CompanyMember;
  breakType: BreakType;
  note?: string;
  timezone?: string;
  activeSessionId?: string;
}): Promise<BreakSession> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const uid = user.uid;
  const breakId = generateDocId('brk');
  const nowIso = new Date().toISOString();
  const tz = params.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const stateRef = doc(db, 'companies', params.companyId, 'workforce_states', uid);
  const breakRef = doc(db, 'companies', params.companyId, 'break_sessions', breakId);

  let sessionIdUsed = '';
  let attendanceDateUsed = getDateYmdInTimezone(Date.now(), tz);

  try {
    await runTransaction(db, async (tx) => {
      const stateSnap = await tx.get(stateRef);
      const state = stateSnap.exists()
        ? (stateSnap.data() as WorkforceStateDoc)
        : emptyWorkforceState(params.companyId, uid);
      const targetSessionId = state.activeAttendanceSessionId || params.activeSessionId || '';
      if (!targetSessionId) {
        throw new Error('Please Check In before starting a break.');
      }
      if (state.activeBreakId) {
        const existingBreakSnap = await tx.get(
          doc(db, 'companies', params.companyId, 'break_sessions', state.activeBreakId)
        );
        if (existingBreakSnap.exists() && (existingBreakSnap.data() as BreakSession).isActive) {
          throw new Error('You already have an active break in progress. End it before starting another break.');
        }
      }
      let verifiedActiveMeetingId = '';
      if (state.activeMeetingId) {
        const meetingSnap = await tx.get(
          doc(db, 'companies', params.companyId, 'field_meetings', state.activeMeetingId)
        );
        if (meetingSnap.exists() && (meetingSnap.data() as FieldMeeting).status === 'in_progress') {
          verifiedActiveMeetingId = state.activeMeetingId;
          throw new Error('You have a field meeting in progress. End the meeting before taking a break.');
        }
      }

      const sessRef = doc(
        db,
        'companies',
        params.companyId,
        'attendance_sessions',
        targetSessionId
      );
      const sessSnap = await tx.get(sessRef);
      if (!sessSnap.exists() || !(sessSnap.data() as AttendanceSession).isActive) {
        throw new Error('No active attendance session found.');
      }
      const sess = sessSnap.data() as AttendanceSession;
      if (sess.activeBreakId) {
        const sessBreakSnap = await tx.get(
          doc(db, 'companies', params.companyId, 'break_sessions', sess.activeBreakId)
        );
        if (sessBreakSnap.exists() && (sessBreakSnap.data() as BreakSession).isActive) {
          throw new Error('You already have an active break in progress. End it before starting another break.');
        }
      }
      sessionIdUsed = sess.id;
      attendanceDateUsed = sess.attendanceDate;

      tx.set(breakRef, {
        id: breakId,
        companyId: params.companyId,
        attendanceSessionId: sess.id,
        employeeUid: uid,
        employeeName: clampString(params.employee.displayName || user.displayName || 'Employee', 100),
        reportingManagerUid: clampString(params.employee.reportingManagerUid || sess.reportingManagerUid || '', 128),
        teamId: clampString(params.employee.teamId || sess.teamId || '', 128),
        attendanceDate: sess.attendanceDate,
        breakType: params.breakType,
        startedAt: serverTimestamp(),
        startedAtIso: nowIso,
        endedAt: null,
        endedAtIso: '',
        durationMinutes: 0,
        isActive: true,
        note: clampString(params.note || '', 200),
        originalStartedAtIso: nowIso,
        originalEndedAtIso: '',
        lastCorrectionId: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.update(sessRef, {
        activeBreakId: breakId,
        updatedAt: serverTimestamp(),
      });

      tx.set(stateRef, {
        employeeUid: uid,
        companyId: params.companyId,
        activeAttendanceSessionId: sess.id,
        activeBreakId: breakId,
        activeMeetingId: verifiedActiveMeetingId,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof Error && (error.message.includes('Check In') || error.message.includes('break') || error.message.includes('meeting'))) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, `companies/${params.companyId}/break_sessions/${breakId}`);
  }

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: uid,
    employeeName: params.employee.displayName || 'Employee',
    reportingManagerUid: params.employee.reportingManagerUid || '',
    teamId: params.employee.teamId || '',
    timezone: tz,
    eventType: 'break_start',
    summary: `Started ${params.breakType} break${params.note ? ` (${params.note})` : ''}.`,
    sessionId: sessionIdUsed,
  });

  return {
    id: breakId,
    companyId: params.companyId,
    attendanceSessionId: sessionIdUsed,
    employeeUid: uid,
    employeeName: params.employee.displayName || 'Employee',
    reportingManagerUid: params.employee.reportingManagerUid || '',
    teamId: params.employee.teamId || '',
    attendanceDate: attendanceDateUsed,
    breakType: params.breakType,
    startedAtIso: nowIso,
    endedAtIso: '',
    durationMinutes: 0,
    isActive: true,
    note: params.note || '',
    originalStartedAtIso: nowIso,
    originalEndedAtIso: '',
    lastCorrectionId: '',
  };
}

export async function endEmployeeBreak(params: {
  companyId: string;
  employee: CompanyMember;
  timezone?: string;
  activeSessionId?: string;
  activeBreakId?: string;
}): Promise<{ durationMinutes: number }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const uid = user.uid;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tz = params.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const stateRef = doc(db, 'companies', params.companyId, 'workforce_states', uid);

  let computedDuration = 0;
  let sessionIdUsed = '';

  try {
    await runTransaction(db, async (tx) => {
      const stateSnap = await tx.get(stateRef);
      const state = stateSnap.exists()
        ? (stateSnap.data() as WorkforceStateDoc)
        : emptyWorkforceState(params.companyId, uid);
      const targetSessionId = state.activeAttendanceSessionId || params.activeSessionId || '';
      const targetBreakId = state.activeBreakId || params.activeBreakId || '';
      if (!targetBreakId || !targetSessionId) {
        throw new Error('No active break to end.');
      }

      const sessRef = doc(
        db,
        'companies',
        params.companyId,
        'attendance_sessions',
        targetSessionId
      );
      const breakRef = doc(
        db,
        'companies',
        params.companyId,
        'break_sessions',
        targetBreakId
      );
      const [sessSnap, breakSnap] = await Promise.all([tx.get(sessRef), tx.get(breakRef)]);
      if (!sessSnap.exists() || !breakSnap.exists()) {
        throw new Error('Active break record could not be located.');
      }

      const sess = sessSnap.data() as AttendanceSession;
      const brk = breakSnap.data() as BreakSession;
      sessionIdUsed = sess.id;

      const startMs = resolveTimestampMillis(brk.startedAt, brk.startedAtIso) ?? nowMs;
      computedDuration = clampSessionMinutes((nowMs - startMs) / 60000);
      const newTotalBreak = clampSessionMinutes(
        (Number(sess.totalBreakMinutes) || 0) + computedDuration
      );

      const sessStartMs = resolveTimestampMillis(sess.checkInAt, sess.checkInIso) ?? nowMs;
      const grossMin = clampSessionMinutes((nowMs - sessStartMs) / 60000);
      const netMin = clampSessionMinutes(grossMin - newTotalBreak);

      tx.update(breakRef, {
        endedAt: serverTimestamp(),
        endedAtIso: nowIso,
        originalEndedAtIso: nowIso,
        durationMinutes: computedDuration,
        isActive: false,
        updatedAt: serverTimestamp(),
      });

      tx.update(sessRef, {
        activeBreakId: '',
        totalBreakMinutes: newTotalBreak,
        grossWorkingMinutes: grossMin,
        netWorkingMinutes: netMin,
        updatedAt: serverTimestamp(),
      });

      tx.set(stateRef, {
        employeeUid: uid,
        companyId: params.companyId,
        activeAttendanceSessionId: sess.id,
        activeBreakId: '',
        activeMeetingId: state.activeMeetingId || '',
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('active break')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `companies/${params.companyId}/break_sessions`);
  }

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: uid,
    employeeName: params.employee.displayName || 'Employee',
    reportingManagerUid: params.employee.reportingManagerUid || '',
    teamId: params.employee.teamId || '',
    timezone: tz,
    eventType: 'break_end',
    summary: `Ended break (${computedDuration} min recorded).`,
    sessionId: sessionIdUsed,
  });

  return { durationMinutes: computedDuration };
}

export async function checkOutEmployee(params: {
  companyId: string;
  employee: CompanyMember;
  settings: AttendanceSettings;
  holidays: CompanyHoliday[];
  leaves: ApprovedLeaveRecord[];
  location: LocationCapture | null;
  activeSessionId?: string;
  activeBreakId?: string;
}): Promise<{ grossMinutes: number; totalBreakMinutes: number; netWorkingMinutes: number }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const uid = user.uid;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tz = params.settings.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const stateRef = doc(db, 'companies', params.companyId, 'workforce_states', uid);

  const safeLocation = sanitizeLocationPayload(params.location);
  const checkOutLocation = safeLocation ? { ...safeLocation, requiresReview: false } : null;

  let result = { grossMinutes: 0, totalBreakMinutes: 0, netWorkingMinutes: 0 };
  let sessionIdUsed = '';
  let closedAnySession = false;

  // Discover any active attendance sessions or breaks for this user ahead of the transaction
  // so stale workforce_states pointers or duplicate legacy active sessions never block check-out.
  const discoveredActiveSessionIds: string[] = [];
  const discoveredActiveBreakIds: string[] = [];
  try {
    const [ownSessionsSnap, ownBreaksSnap] = await Promise.all([
      getDocs(
        query(
          collection(db, 'companies', params.companyId, 'attendance_sessions'),
          where('companyId', '==', params.companyId),
          where('employeeUid', '==', uid),
          limit(50)
        )
      ),
      getDocs(
        query(
          collection(db, 'companies', params.companyId, 'break_sessions'),
          where('companyId', '==', params.companyId),
          where('employeeUid', '==', uid),
          limit(50)
        )
      ),
    ]);
    for (const d of ownSessionsSnap.docs) {
      const s = d.data() as AttendanceSession;
      if (s.isActive) discoveredActiveSessionIds.push(s.id || d.id);
    }
    for (const d of ownBreaksSnap.docs) {
      const b = d.data() as BreakSession;
      if (b.isActive) discoveredActiveBreakIds.push(b.id || d.id);
    }
  } catch {
    // Non-fatal: proceed with state pointer and UI-provided IDs
  }

  try {
    await runTransaction(db, async (tx) => {
      // Phase 1: All reads before any writes
      const stateSnap = await tx.get(stateRef);
      const state = stateSnap.exists()
        ? (stateSnap.data() as WorkforceStateDoc)
        : emptyWorkforceState(params.companyId, uid);

      let hasLiveActiveMeeting = false;
      if (state.activeMeetingId) {
        const meetingRef = doc(
          db,
          'companies',
          params.companyId,
          'field_meetings',
          state.activeMeetingId
        );
        const meetingSnap = await tx.get(meetingRef);
        if (meetingSnap.exists() && (meetingSnap.data() as FieldMeeting).status === 'in_progress') {
          hasLiveActiveMeeting = true;
        }
      }

      const candidateSessionIds = Array.from(
        new Set(
          [
            params.activeSessionId || '',
            state.activeAttendanceSessionId || '',
            ...discoveredActiveSessionIds,
          ].filter(Boolean)
        )
      );

      const sessionRefs = candidateSessionIds.map((id) =>
        doc(db, 'companies', params.companyId, 'attendance_sessions', id)
      );
      const sessionSnaps = await Promise.all(sessionRefs.map((ref) => tx.get(ref)));
      const activeSessionEntries: Array<{
        ref: ReturnType<typeof doc>;
        data: AttendanceSession;
      }> = [];
      for (let i = 0; i < sessionSnaps.length; i++) {
        const snap = sessionSnaps[i];
        if (snap.exists() && (snap.data() as AttendanceSession).isActive) {
          activeSessionEntries.push({
            ref: sessionRefs[i],
            data: snap.data() as AttendanceSession,
          });
        }
      }

      const candidateBreakIds = Array.from(
        new Set(
          [
            state.activeBreakId || '',
            params.activeBreakId || '',
            ...activeSessionEntries.map((entry) => entry.data.activeBreakId || ''),
            ...discoveredActiveBreakIds,
          ].filter(Boolean)
        )
      );
      const breakRefs = candidateBreakIds.map((id) =>
        doc(db, 'companies', params.companyId, 'break_sessions', id)
      );
      const breakSnaps = await Promise.all(breakRefs.map((ref) => tx.get(ref)));
      const activeBreakEntries: Array<{
        ref: ReturnType<typeof doc>;
        data: BreakSession;
      }> = [];
      for (let i = 0; i < breakSnaps.length; i++) {
        const snap = breakSnaps[i];
        if (snap.exists() && (snap.data() as BreakSession).isActive) {
          activeBreakEntries.push({
            ref: breakRefs[i],
            data: snap.data() as BreakSession,
          });
        }
      }

      // Phase 2: Validation
      if (hasLiveActiveMeeting) {
        throw new Error('Please end your active field meeting before checking out for the day.');
      }

      // If no active attendance session remains, commit cleanup of stale state/breaks without throwing
      if (activeSessionEntries.length === 0) {
        for (const brkEntry of activeBreakEntries) {
          const bStart = resolveTimestampMillis(brkEntry.data.startedAt, brkEntry.data.startedAtIso) ?? nowMs;
          const dur = clampSessionMinutes((nowMs - bStart) / 60000);
          tx.update(brkEntry.ref, {
            endedAt: serverTimestamp(),
            endedAtIso: nowIso,
            originalEndedAtIso: nowIso,
            durationMinutes: dur,
            isActive: false,
            updatedAt: serverTimestamp(),
          });
        }
        if (
          stateSnap.exists() &&
          (state.activeAttendanceSessionId || state.activeBreakId || state.activeMeetingId)
        ) {
          tx.set(stateRef, {
            employeeUid: uid,
            companyId: params.companyId,
            activeAttendanceSessionId: '',
            activeBreakId: '',
            activeMeetingId: '',
            updatedAt: serverTimestamp(),
          });
          return;
        }
        if (candidateSessionIds.length === 0) {
          throw new Error('You are not currently checked in.');
        }
        return;
      }

      // Phase 3: Close all active breaks and map extra minutes per attendance session
      const extraBreakMinutesBySession = new Map<string, number>();
      for (const brkEntry of activeBreakEntries) {
        const brk = brkEntry.data;
        const bStart = resolveTimestampMillis(brk.startedAt, brk.startedAtIso) ?? nowMs;
        const dur = clampSessionMinutes((nowMs - bStart) / 60000);
        extraBreakMinutesBySession.set(
          brk.attendanceSessionId,
          (extraBreakMinutesBySession.get(brk.attendanceSessionId) || 0) + dur
        );
        tx.update(brkEntry.ref, {
          endedAt: serverTimestamp(),
          endedAtIso: nowIso,
          originalEndedAtIso: nowIso,
          durationMinutes: dur,
          isActive: false,
          updatedAt: serverTimestamp(),
        });
      }

      // Phase 4: Close all active attendance sessions for this user cleanly
      for (let i = 0; i < activeSessionEntries.length; i++) {
        const { ref: sessRef, data: sess } = activeSessionEntries[i];
        const extraBreakMinutes = extraBreakMinutesBySession.get(sess.id) || 0;
        const startMs = resolveTimestampMillis(sess.checkInAt, sess.checkInIso) ?? nowMs;
        const grossMinutes = clampSessionMinutes((nowMs - startMs) / 60000);
        const totalBreakMinutes = clampSessionMinutes(
          (Number(sess.totalBreakMinutes) || 0) + extraBreakMinutes
        );
        const netWorkingMinutes = clampSessionMinutes(grossMinutes - totalBreakMinutes);

        if (i === 0) {
          result = { grossMinutes, totalBreakMinutes, netWorkingMinutes };
          sessionIdUsed = sess.id;
        }

        // Employees and Client Admins check out independently without requiring manager approval.
        const finalizedSessionPreview: AttendanceSession = {
          ...sess,
          checkOutAt: null,
          checkOutIso: nowIso,
          isActive: false,
          totalBreakMinutes,
          grossWorkingMinutes: grossMinutes,
          netWorkingMinutes,
          requiresReview: false,
        };

        const finalStatus = computeAttendanceStatus({
          session: finalizedSessionPreview,
          breaks: [
            {
              id: 'agg',
              companyId: params.companyId,
              attendanceSessionId: sess.id,
              employeeUid: uid,
              employeeName: sess.employeeName,
              reportingManagerUid: sess.reportingManagerUid,
              teamId: sess.teamId,
              attendanceDate: sess.attendanceDate,
              breakType: 'other',
              startedAtIso: '',
              endedAtIso: '',
              durationMinutes: totalBreakMinutes,
              isActive: false,
              note: '',
              originalStartedAtIso: '',
              originalEndedAtIso: '',
              lastCorrectionId: '',
            },
          ],
          settings: params.settings,
          dateYmd: sess.attendanceDate,
          holidays: params.holidays,
          leaves: params.leaves,
          employeeUid: uid,
          employeeBranch: sess.branchName,
          nowMs,
        });

        tx.update(sessRef, {
          checkOutAt: serverTimestamp(),
          checkOutIso: nowIso,
          originalCheckOutIso: nowIso,
          isActive: false,
          activeBreakId: '',
          totalBreakMinutes,
          grossWorkingMinutes: grossMinutes,
          netWorkingMinutes,
          status: finalStatus,
          checkOutLocation,
          requiresReview: false,
          reviewNote: clampString(sess.reviewNote || '', 400),
          updatedAt: serverTimestamp(),
        });
      }

      closedAnySession = true;

      tx.set(stateRef, {
        employeeUid: uid,
        companyId: params.companyId,
        activeAttendanceSessionId: '',
        activeBreakId: '',
        activeMeetingId: '',
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('checked in') ||
        error.message.includes('meeting') ||
        error.message.includes('attendance session') ||
        error.message.includes('already checked out'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `companies/${params.companyId}/attendance_sessions`);
  }

  if (closedAnySession) {
    await recordEmployeeActivityEvent({
      companyId: params.companyId,
      employeeUid: uid,
      employeeName: params.employee.displayName || 'Employee',
      reportingManagerUid: params.employee.reportingManagerUid || '',
      teamId: params.employee.teamId || '',
      timezone: tz,
      eventType: 'attendance_check_out',
      summary: `Checked out · Gross ${result.grossMinutes}m, Break ${result.totalBreakMinutes}m, Net ${result.netWorkingMinutes}m.`,
      sessionId: sessionIdUsed,
      location: params.location,
    });
  }

  return result;
}

// ============================================================================
// Field Sales Visits & Mandatory Meeting Report Workflow
// ============================================================================

export async function scheduleFieldMeeting(params: {
  companyId: string;
  lead?: Lead | null;
  customerName: string;
  customerOrganization?: string;
  customerPhone?: string;
  meetingTitle: string;
  purpose: string;
  locationAddress: string;
  assignee: CompanyMember;
  assignedByName: string;
  scheduledDate: string; // YYYY-MM-DD
  scheduledTime: string; // HH:mm
  priority: MeetingPriority;
  isUnscheduled?: boolean;
  timezone?: string;
}): Promise<FieldMeeting> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const id = generateDocId('mtg');
  const tz = params.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const scheduledDate = clampString(params.scheduledDate || getDateYmdInTimezone(Date.now(), tz), 10);
  const scheduledTime = clampString(params.scheduledTime || '10:00', 10);
  const scheduledAtIso = `${scheduledDate}T${scheduledTime}:00`;
  const assigneeUid = sanitizeUid(params.assignee.uid || params.assignee.id, 128);

  const payload = {
    id,
    companyId: params.companyId,
    leadId: clampString(params.lead?.id || '', 128),
    leadName: clampString(params.lead?.fullName || '', 120),
    customerName: clampString(params.customerName || params.lead?.fullName || 'Customer', 120),
    customerOrganization: clampString(
      params.customerOrganization || params.lead?.companyOrOrg || '',
      120
    ),
    customerPhone: clampString(params.customerPhone || params.lead?.phone || '', 32),
    meetingTitle: clampString(params.meetingTitle || 'Customer Field Visit', 160),
    purpose: clampString(params.purpose || '', 400),
    locationAddress: clampString(params.locationAddress || '', 300),
    assignedEmployeeUid: assigneeUid,
    assignedEmployeeName: clampString(params.assignee.displayName, 100),
    assignedByUid: user.uid,
    assignedByName: clampString(params.assignedByName || user.displayName || 'Manager', 100),
    reportingManagerUid: clampString(params.assignee.reportingManagerUid || '', 128),
    teamId: clampString(params.assignee.teamId || '', 128),
    branchName: clampString(params.assignee.branchName || 'Head Office', 80),
    scheduledDate,
    scheduledTime,
    scheduledAtIso,
    priority: params.priority || 'medium',
    status: 'scheduled' as FieldMeetingStatus,
    isUnscheduled: Boolean(params.isUnscheduled),
    startedAt: null,
    startedAtIso: '',
    endedAt: null,
    endedAtIso: '',
    durationMinutes: 0,
    startLocation: null,
    endLocation: null,
    requiresReview: false,
    reportId: '',
    reportProcessed: false,
    meetingOutcome: '' as const,
    cancellationReason: '',
    rescheduledFromIso: '',
    originalStartedAtIso: '',
    originalEndedAtIso: '',
    lastCorrectionId: '',
    createdByUid: user.uid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'companies', params.companyId, 'field_meetings', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `companies/${params.companyId}/field_meetings/${id}`);
  }

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: assigneeUid,
    employeeName: payload.assignedEmployeeName,
    reportingManagerUid: payload.reportingManagerUid,
    teamId: payload.teamId,
    timezone: tz,
    eventType: 'meeting_scheduled',
    summary: `${payload.isUnscheduled ? 'Unscheduled visit created' : 'Field meeting scheduled'}: ${payload.meetingTitle} with ${payload.customerName} (${scheduledDate} ${scheduledTime}).`,
    leadId: payload.leadId,
    leadName: payload.leadName,
    meetingId: id,
  });

  return payload as unknown as FieldMeeting;
}

export async function reassignFieldMeeting(
  companyId: string,
  meetingId: string,
  newAssignee: CompanyMember
): Promise<void> {
  const path = `companies/${companyId}/field_meetings/${meetingId}`;
  try {
    await updateDoc(doc(db, 'companies', companyId, 'field_meetings', meetingId), {
      assignedEmployeeUid: sanitizeUid(newAssignee.uid || newAssignee.id, 128),
      assignedEmployeeName: clampString(newAssignee.displayName, 100),
      reportingManagerUid: clampString(newAssignee.reportingManagerUid || '', 128),
      teamId: clampString(newAssignee.teamId || '', 128),
      branchName: clampString(newAssignee.branchName || 'Head Office', 80),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateFieldMeetingStatus(
  companyId: string,
  meeting: FieldMeeting,
  updates: {
    status: 'rescheduled' | 'cancelled' | 'missed';
    scheduledDate?: string;
    scheduledTime?: string;
    cancellationReason?: string;
  }
): Promise<void> {
  const path = `companies/${companyId}/field_meetings/${meeting.id}`;
  const payload: Record<string, unknown> = {
    status: updates.status,
    updatedAt: serverTimestamp(),
  };
  if (updates.status === 'rescheduled' && updates.scheduledDate) {
    payload.rescheduledFromIso = meeting.scheduledAtIso || '';
    payload.scheduledDate = clampString(updates.scheduledDate, 10);
    payload.scheduledTime = clampString(updates.scheduledTime || meeting.scheduledTime || '10:00', 10);
    payload.scheduledAtIso = `${payload.scheduledDate}T${payload.scheduledTime}:00`;
  }
  if (updates.cancellationReason !== undefined) {
    payload.cancellationReason = clampString(updates.cancellationReason, 300);
  }
  try {
    await updateDoc(doc(db, 'companies', companyId, 'field_meetings', meeting.id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function startFieldMeeting(params: {
  companyId: string;
  meeting: FieldMeeting;
  location: LocationCapture | null;
  timezone?: string;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const uid = user.uid;
  const nowIso = new Date().toISOString();
  const tz = params.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const stateRef = doc(db, 'companies', params.companyId, 'workforce_states', uid);
  const meetingRef = doc(db, 'companies', params.companyId, 'field_meetings', params.meeting.id);

  try {
    await runTransaction(db, async (tx) => {
      const [stateSnap, meetingSnap] = await Promise.all([tx.get(stateRef), tx.get(meetingRef)]);
      if (!meetingSnap.exists()) throw new Error('Meeting record not found.');
      const liveMeeting = meetingSnap.data() as FieldMeeting;
      const state = stateSnap.exists()
        ? (stateSnap.data() as WorkforceStateDoc)
        : emptyWorkforceState(params.companyId, uid);

      let activeSession: AttendanceSession | null = null;
      if (state.activeAttendanceSessionId) {
        const sessSnap = await tx.get(
          doc(db, 'companies', params.companyId, 'attendance_sessions', state.activeAttendanceSessionId)
        );
        if (sessSnap.exists()) {
          activeSession = sessSnap.data() as AttendanceSession;
        }
      }

      const activeMeetingsForEmployee: FieldMeeting[] = [];
      if (state.activeMeetingId && state.activeMeetingId !== liveMeeting.id) {
        const otherSnap = await tx.get(
          doc(db, 'companies', params.companyId, 'field_meetings', state.activeMeetingId)
        );
        if (otherSnap.exists() && (otherSnap.data() as FieldMeeting).status === 'in_progress') {
          activeMeetingsForEmployee.push(otherSnap.data() as FieldMeeting);
        }
      }

      const check = validateMeetingStart({
        isAuthenticated: true,
        isTenantMember: true,
        employeeUid: uid,
        meeting: liveMeeting,
        companyId: params.companyId,
        activeAttendanceSession: activeSession,
        activeMeetingsForEmployee,
      });
      if (!check.allowed) {
        throw new Error(check.reason || 'Unable to start meeting.');
      }

      const requiresReview = Boolean(liveMeeting.requiresReview || params.location?.requiresReview);

      tx.update(meetingRef, {
        status: 'in_progress',
        startedAt: serverTimestamp(),
        startedAtIso: nowIso,
        originalStartedAtIso: liveMeeting.originalStartedAtIso || nowIso,
        startLocation: sanitizeLocationPayload(params.location),
        requiresReview,
        updatedAt: serverTimestamp(),
      });

      tx.set(stateRef, {
        employeeUid: uid,
        companyId: params.companyId,
        activeAttendanceSessionId: state.activeAttendanceSessionId,
        activeBreakId: state.activeBreakId,
        activeMeetingId: liveMeeting.id,
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('Check In') ||
        error.message.includes('active meeting') ||
        error.message.includes('assigned field executive') ||
        error.message.includes('active break') ||
        error.message.includes('Cannot start meeting'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `companies/${params.companyId}/field_meetings/${params.meeting.id}`);
  }

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: uid,
    employeeName: params.meeting.assignedEmployeeName,
    reportingManagerUid: params.meeting.reportingManagerUid,
    teamId: params.meeting.teamId,
    timezone: tz,
    eventType: 'meeting_started',
    summary: `Started field meeting: ${params.meeting.meetingTitle} (${params.meeting.customerName}).`,
    leadId: params.meeting.leadId,
    leadName: params.meeting.leadName,
    meetingId: params.meeting.id,
    location: params.location,
  });
}

export async function endFieldMeeting(params: {
  companyId: string;
  meeting: FieldMeeting;
  location: LocationCapture | null;
  timezone?: string;
}): Promise<{ durationMinutes: number }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const uid = user.uid;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tz = params.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const stateRef = doc(db, 'companies', params.companyId, 'workforce_states', uid);
  const meetingRef = doc(db, 'companies', params.companyId, 'field_meetings', params.meeting.id);

  let durationMinutes = 0;

  try {
    await runTransaction(db, async (tx) => {
      const [stateSnap, meetingSnap] = await Promise.all([tx.get(stateRef), tx.get(meetingRef)]);
      if (!meetingSnap.exists()) throw new Error('Meeting not found.');
      const liveMeeting = meetingSnap.data() as FieldMeeting;
      if (liveMeeting.status !== 'in_progress') {
        throw new Error('Only an in-progress meeting can be ended.');
      }

      durationMinutes = calculateMeetingDurationMinutes(
        liveMeeting.startedAt,
        liveMeeting.startedAtIso,
        null,
        '',
        nowMs
      );
      const requiresReview = Boolean(liveMeeting.requiresReview || params.location?.requiresReview);

      tx.update(meetingRef, {
        status: 'awaiting_remarks',
        endedAt: serverTimestamp(),
        endedAtIso: nowIso,
        originalEndedAtIso: liveMeeting.originalEndedAtIso || nowIso,
        durationMinutes: Math.min(1440, Math.max(0, durationMinutes)),
        endLocation: sanitizeLocationPayload(params.location),
        requiresReview,
        updatedAt: serverTimestamp(),
      });

      if (stateSnap.exists()) {
        const state = stateSnap.data() as WorkforceStateDoc;
        tx.update(stateRef, {
          activeMeetingId: state.activeMeetingId === liveMeeting.id ? '' : state.activeMeetingId,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('in-progress')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `companies/${params.companyId}/field_meetings/${params.meeting.id}`);
  }

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: uid,
    employeeName: params.meeting.assignedEmployeeName,
    reportingManagerUid: params.meeting.reportingManagerUid,
    teamId: params.meeting.teamId,
    timezone: tz,
    eventType: 'meeting_ended',
    summary: `Ended field meeting: ${params.meeting.meetingTitle} (${durationMinutes} min · Awaiting Remarks).`,
    leadId: params.meeting.leadId,
    leadName: params.meeting.leadName,
    meetingId: params.meeting.id,
    location: params.location,
  });

  return { durationMinutes };
}

export interface MeetingReportDraftInput {
  customerMet: boolean;
  outcome: MeetingOutcome;
  detailedRemarks: string;
  customerRequirements: string;
  customerObjections: string;
  productServiceDiscussed: string;
  expectedDealValue: number;
  updatedLeadTemperature: LeadTemperature;
  updatedSalesStage: string;
  nextFollowUpDate: string;
  attachmentLabel: string;
}

export async function saveMeetingReportDraft(params: {
  companyId: string;
  meeting: FieldMeeting;
  draft: MeetingReportDraftInput;
}): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const reportId = params.meeting.reportId || `rpt_${params.meeting.id}`;
  const reportRef = doc(db, 'companies', params.companyId, 'meeting_reports', reportId);
  const existing = await getDoc(reportRef);

  const payload = {
    id: reportId,
    companyId: params.companyId,
    meetingId: params.meeting.id,
    leadId: params.meeting.leadId || '',
    leadName: params.meeting.leadName || params.meeting.customerName || '',
    employeeUid: user.uid,
    employeeName: clampString(params.meeting.assignedEmployeeName, 100),
    reportingManagerUid: params.meeting.reportingManagerUid || '',
    teamId: params.meeting.teamId || '',
    meetingDate: params.meeting.scheduledDate,
    isDraft: true,
    submittedAtIso: '',
    customerMet: Boolean(params.draft.customerMet),
    outcome: params.draft.outcome,
    detailedRemarks: clampString(params.draft.detailedRemarks || '', 3000),
    customerRequirements: clampString(params.draft.customerRequirements || '', 1500),
    customerObjections: clampString(params.draft.customerObjections || '', 1500),
    productServiceDiscussed: clampString(params.draft.productServiceDiscussed || '', 300),
    expectedDealValue: Math.max(0, Math.min(1000000000, Number(params.draft.expectedDealValue) || 0)),
    updatedLeadTemperature: params.draft.updatedLeadTemperature || 'unclassified',
    updatedSalesStage: clampString(params.draft.updatedSalesStage || '', 60),
    nextFollowUpDate: clampString(params.draft.nextFollowUpDate || '', 40),
    attachmentLabel: clampString(params.draft.attachmentLabel || '', 200),
    generatedFollowUpId: '',
    generatedInteractionId: '',
    createdAt: existing.exists() ? existing.data().createdAt : serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(reportRef, payload);
    if (!params.meeting.reportId) {
      await updateDoc(doc(db, 'companies', params.companyId, 'field_meetings', params.meeting.id), {
        reportId,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `companies/${params.companyId}/meeting_reports/${reportId}`);
  }

  return reportId;
}

export async function submitMeetingReport(params: {
  companyId: string;
  meeting: FieldMeeting;
  input: MeetingReportDraftInput;
  timezone?: string;
}): Promise<{ reportId: string; followUpCreated: boolean; leadUpdated: boolean }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');

  const check = validateMeetingReportSubmission({
    customerMet: params.input.customerMet,
    outcome: params.input.outcome,
    detailedRemarks: params.input.detailedRemarks,
    nextFollowUpDate: params.input.nextFollowUpDate,
  });
  if (!check.valid) {
    throw new Error(check.errors.join(' '));
  }

  const nowIso = new Date().toISOString();
  const tz = params.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const reportId = params.meeting.reportId || `rpt_${params.meeting.id}`;
  const interactionId = `ix_mtg_${params.meeting.id}`;
  const followUpId = `fu_mtg_${params.meeting.id}`;

  const meetingRef = doc(db, 'companies', params.companyId, 'field_meetings', params.meeting.id);
  const reportRef = doc(db, 'companies', params.companyId, 'meeting_reports', reportId);

  let leadUpdated = false;
  let followUpCreated = false;
  let previousLeadTemp: LeadTemperature | null = null;
  let becameWon = false;

  try {
    await runTransaction(db, async (tx) => {
      const [meetingSnap, existingReportSnap] = await Promise.all([
        tx.get(meetingRef),
        tx.get(reportRef),
      ]);
      if (!meetingSnap.exists()) throw new Error('Field meeting record not found.');
      const liveMeeting = meetingSnap.data() as FieldMeeting;

      if (liveMeeting.reportProcessed || liveMeeting.status === 'completed') {
        throw new Error('This meeting report has already been finalized.');
      }

      let liveLead: Lead | null = null;
      const leadRef = liveMeeting.leadId
        ? doc(db, 'companies', params.companyId, 'leads', liveMeeting.leadId)
        : null;
      if (leadRef) {
        const leadSnap = await tx.get(leadRef);
        if (leadSnap.exists()) {
          liveLead = leadSnap.data() as Lead;
          previousLeadTemp = liveLead.lead_temperature || liveLead.temperature;
        }
      }

      const shouldCreateFollowUp =
        Boolean(liveLead) &&
        Boolean(params.input.nextFollowUpDate.trim()) &&
        (OUTCOMES_REQUIRING_NEXT_FOLLOWUP.has(params.input.outcome) ||
          Boolean(params.input.nextFollowUpDate.trim()));

      // 1. Write finalized MeetingReport
      tx.set(reportRef, {
        id: reportId,
        companyId: params.companyId,
        meetingId: liveMeeting.id,
        leadId: liveMeeting.leadId || '',
        leadName: liveMeeting.leadName || liveMeeting.customerName,
        employeeUid: user.uid,
        employeeName: clampString(liveMeeting.assignedEmployeeName, 100),
        reportingManagerUid: liveMeeting.reportingManagerUid || '',
        teamId: liveMeeting.teamId || '',
        meetingDate: liveMeeting.scheduledDate,
        isDraft: false,
        submittedAtIso: nowIso,
        customerMet: Boolean(params.input.customerMet),
        outcome: params.input.outcome,
        detailedRemarks: clampString(params.input.detailedRemarks, 3000),
        customerRequirements: clampString(params.input.customerRequirements || '', 1500),
        customerObjections: clampString(params.input.customerObjections || '', 1500),
        productServiceDiscussed: clampString(params.input.productServiceDiscussed || '', 300),
        expectedDealValue: Math.max(
          0,
          Math.min(1000000000, Number(params.input.expectedDealValue) || 0)
        ),
        updatedLeadTemperature: params.input.updatedLeadTemperature,
        updatedSalesStage: clampString(params.input.updatedSalesStage || '', 60),
        nextFollowUpDate: clampString(params.input.nextFollowUpDate || '', 40),
        attachmentLabel: clampString(params.input.attachmentLabel || '', 200),
        generatedFollowUpId: shouldCreateFollowUp ? followUpId : '',
        generatedInteractionId: liveLead ? interactionId : '',
        createdAt: existingReportSnap.exists()
          ? existingReportSnap.data().createdAt
          : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // 2. Complete FieldMeeting (idempotency guard: reportProcessed = true)
      tx.update(meetingRef, {
        status: 'completed',
        reportId,
        reportProcessed: true,
        meetingOutcome: params.input.outcome,
        updatedAt: serverTimestamp(),
      });

      // 3. Update associated Lead + append Interaction + create deterministic Follow-Up
      if (leadRef && liveLead) {
        const nextStage = params.input.updatedSalesStage || liveLead.stage;
        const derivedStatus =
          params.input.outcome === 'Deal Closed / Converted'
            ? 'won'
            : params.input.outcome === 'Not Interested'
              ? 'lost'
              : deriveLeadStatusFromStage(nextStage);
        becameWon = derivedStatus === 'won' && liveLead.status !== 'won';

        const dealVal =
          Number(params.input.expectedDealValue) > 0
            ? Math.min(1000000000, Number(params.input.expectedDealValue))
            : liveLead.dealValueInr;

        const leadUpdates: Record<string, unknown> = {
          temperature: params.input.updatedLeadTemperature,
          lead_temperature: params.input.updatedLeadTemperature,
          stage: clampString(nextStage, 60),
          status: derivedStatus,
          expectedDealValue: dealVal,
          dealValueInr: dealVal,
          lastContactedAt: nowIso,
          notesSummary: clampString(
            `[Field Visit · ${params.input.outcome}] ${params.input.detailedRemarks}`,
            1000
          ),
          updatedAt: serverTimestamp(),
        };
        if (derivedStatus === 'won') {
          leadUpdates.convertedDealValue = dealVal;
        }
        if (shouldCreateFollowUp && params.input.nextFollowUpDate.trim()) {
          leadUpdates.nextFollowUpAt = clampString(params.input.nextFollowUpDate.trim(), 40);
          leadUpdates.followUpDateAgreed = true;
        }
        tx.update(leadRef, leadUpdates);
        leadUpdated = true;

        // Deterministic Interaction Note (idempotent)
        const ixRef = doc(db, 'companies', params.companyId, 'interactions', interactionId);
        tx.set(ixRef, {
          id: interactionId,
          companyId: params.companyId,
          leadId: liveLead.id,
          leadAssigneeUid: liveLead.assignedToUid,
          channel: 'meeting',
          summary: clampString(
            `Field Visit (${liveMeeting.durationMinutes}m) · Met customer: ${params.input.customerMet ? 'Yes' : 'No'} · ${params.input.detailedRemarks}${
              params.input.customerRequirements
                ? ` | Requirements: ${params.input.customerRequirements}`
                : ''
            }${
              params.input.customerObjections
                ? ` | Objections: ${params.input.customerObjections}`
                : ''
            }`,
            2000
          ),
          outcome: clampString(params.input.outcome, 120),
          authorUid: user.uid,
          authorName: clampString(liveMeeting.assignedEmployeeName, 100),
          createdAt: serverTimestamp(),
        });

        // Deterministic Next Follow-Up Task (idempotent — prevents duplicate tasks!)
        if (shouldCreateFollowUp) {
          const fuRef = doc(db, 'companies', params.companyId, 'followups', followUpId);
          const priority =
            params.input.updatedLeadTemperature === 'hot'
              ? 'high'
              : params.input.updatedLeadTemperature === 'warm'
                ? 'medium'
                : 'low';
          tx.set(fuRef, {
            id: followUpId,
            companyId: params.companyId,
            leadId: liveLead.id,
            leadName: clampString(liveLead.fullName, 120),
            assignedToUid: liveMeeting.assignedEmployeeUid,
            assignedToName: clampString(liveMeeting.assignedEmployeeName, 100),
            dueAt: clampString(params.input.nextFollowUpDate.trim(), 40),
            type:
              params.input.outcome === 'Demo Required'
                ? 'demo'
                : params.input.outcome === 'Quotation Requested'
                  ? 'proposal'
                  : params.input.outcome === 'Meeting Rescheduled'
                    ? 'meeting'
                    : 'call',
            priority,
            note: clampString(
              `Post-visit follow-up (${params.input.outcome}): ${params.input.detailedRemarks}`,
              500
            ),
            status: 'pending',
            dedupeKey: `mtg_${liveMeeting.id}`,
            autoGenerated: true,
            isCustomerAgreed: true,
            leadTemperature: params.input.updatedLeadTemperature,
            createdByUid: user.uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          followUpCreated = true;
        }
      }
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('already been finalized')) throw error;
    handleFirestoreError(error, OperationType.WRITE, `companies/${params.companyId}/meeting_reports/${reportId}`);
  }

  invalidateDashboardCache(params.companyId);

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: user.uid,
    employeeName: params.meeting.assignedEmployeeName,
    reportingManagerUid: params.meeting.reportingManagerUid,
    teamId: params.meeting.teamId,
    timezone: tz,
    eventType: 'meeting_report_submitted',
    summary: `Submitted meeting report for ${params.meeting.customerName} · Outcome: ${params.input.outcome}.`,
    leadId: params.meeting.leadId,
    leadName: params.meeting.leadName,
    meetingId: params.meeting.id,
  });

  const prevTempStr = previousLeadTemp ? String(previousLeadTemp) : '';
  if (prevTempStr && prevTempStr !== params.input.updatedLeadTemperature) {
    await recordEmployeeActivityEvent({
      companyId: params.companyId,
      employeeUid: user.uid,
      employeeName: params.meeting.assignedEmployeeName,
      reportingManagerUid: params.meeting.reportingManagerUid,
      teamId: params.meeting.teamId,
      timezone: tz,
      eventType: 'temperature_changed',
      summary: `Updated lead temperature (${prevTempStr.toUpperCase()} -> ${params.input.updatedLeadTemperature.toUpperCase()}) after field visit.`,
      leadId: params.meeting.leadId,
      leadName: params.meeting.leadName,
      meetingId: params.meeting.id,
    });
  }

  if (becameWon) {
    await recordEmployeeActivityEvent({
      companyId: params.companyId,
      employeeUid: user.uid,
      employeeName: params.meeting.assignedEmployeeName,
      reportingManagerUid: params.meeting.reportingManagerUid,
      teamId: params.meeting.teamId,
      timezone: tz,
      eventType: 'lead_converted',
      summary: `Converted lead ${params.meeting.leadName || params.meeting.customerName} (Won) following field visit.`,
      leadId: params.meeting.leadId,
      leadName: params.meeting.leadName,
      meetingId: params.meeting.id,
    });
  }

  return { reportId, followUpCreated, leadUpdated };
}

// ============================================================================
// Audited Attendance & Meeting Correction Workflow (Preserves Original Records)
// ============================================================================

export async function submitAttendanceCorrectionRequest(params: {
  companyId: string;
  employee: CompanyMember;
  targetType: CorrectionTargetType;
  targetRecordId: string;
  targetDate: string;
  requestType: CorrectionRequestType;
  originalValue: string;
  requestedValue: string;
  requestedCheckInIso?: string;
  requestedCheckOutIso?: string;
  reason: string;
  timezone?: string;
}): Promise<AttendanceCorrectionRequest> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const reason = clampString(params.reason, 600);
  if (reason.length < 5) {
    throw new Error('Please provide a clear reason (at least 5 characters) for the correction request.');
  }

  const id = generateDocId('corr');
  const payload = {
    id,
    companyId: params.companyId,
    employeeUid: user.uid,
    employeeName: clampString(params.employee.displayName || user.displayName || 'Employee', 100),
    reportingManagerUid: clampString(params.employee.reportingManagerUid || '', 128),
    teamId: clampString(params.employee.teamId || '', 128),
    targetType: params.targetType,
    targetRecordId: clampString(params.targetRecordId || '', 128),
    targetDate: clampString(params.targetDate, 10),
    requestType: params.requestType,
    originalValue: clampString(params.originalValue || 'No record', 400),
    requestedValue: clampString(params.requestedValue, 400),
    approvedValue: '',
    requestedCheckInIso: clampString(params.requestedCheckInIso || '', 40),
    requestedCheckOutIso: clampString(params.requestedCheckOutIso || '', 40),
    reason,
    status: 'pending' as const,
    reviewedByUid: '',
    reviewedByName: '',
    reviewedAtIso: '',
    reviewComment: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'companies', params.companyId, 'attendance_correction_requests', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `companies/${params.companyId}/attendance_correction_requests/${id}`);
  }

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: user.uid,
    employeeName: payload.employeeName,
    reportingManagerUid: payload.reportingManagerUid,
    teamId: payload.teamId,
    timezone: params.timezone,
    eventType: 'correction_requested',
    summary: `Requested ${params.requestType.replace(/_/g, ' ')} correction for ${params.targetDate}: ${params.requestedValue}.`,
  });

  return payload as unknown as AttendanceCorrectionRequest;
}

export async function reviewAttendanceCorrectionRequest(params: {
  companyId: string;
  request: AttendanceCorrectionRequest;
  decision: 'approved' | 'rejected';
  approvedValue: string;
  reviewComment: string;
  reviewerName: string;
  reviewerRole: TenantRole;
  settings: AttendanceSettings;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  if (
    params.reviewerRole === 'sales_manager' &&
    !params.settings.allowManagerApproveCorrections
  ) {
    throw new Error('Company policy restricts attendance correction approvals to Client Administrators.');
  }

  const nowIso = new Date().toISOString();
  const reqRef = doc(
    db,
    'companies',
    params.companyId,
    'attendance_correction_requests',
    params.request.id
  );

  try {
    await runTransaction(db, async (tx) => {
      const reqSnap = await tx.get(reqRef);
      if (!reqSnap.exists()) throw new Error('Correction request not found.');
      const liveReq = reqSnap.data() as AttendanceCorrectionRequest;
      if (liveReq.status !== 'pending') {
        throw new Error('This correction request has already been reviewed.');
      }

      // If approved and targeting an attendance session, update session while preserving originalCheckInIso / originalCheckOutIso
      if (
        params.decision === 'approved' &&
        liveReq.targetType === 'attendance_session' &&
        liveReq.targetRecordId
      ) {
        const sessRef = doc(
          db,
          'companies',
          params.companyId,
          'attendance_sessions',
          liveReq.targetRecordId
        );
        const sessSnap = await tx.get(sessRef);
        if (sessSnap.exists()) {
          const sess = sessSnap.data() as AttendanceSession;
          const nextInIso = liveReq.requestedCheckInIso || sess.checkInIso;
          const nextOutIso = liveReq.requestedCheckOutIso || sess.checkOutIso;
          const inMs = Date.parse(nextInIso);
          const outMs = nextOutIso ? Date.parse(nextOutIso) : NaN;

          const grossMinutes =
            Number.isFinite(inMs) && Number.isFinite(outMs) && outMs >= inMs
              ? Math.round((outMs - inMs) / 60000)
              : sess.grossWorkingMinutes;
          const netWorkingMinutes = Math.max(0, grossMinutes - (sess.totalBreakMinutes || 0));
          const isClosingSession = Boolean(nextOutIso && sess.isActive);

          const updatePayload: Record<string, unknown> = {
            checkInIso: nextInIso,
            checkOutIso: nextOutIso,
            isActive: nextOutIso ? false : sess.isActive,
            grossWorkingMinutes: grossMinutes,
            netWorkingMinutes,
            status: nextOutIso
              ? netWorkingMinutes / 60 < (params.settings.halfDayThresholdHours || 4)
                ? 'half_day'
                : sess.isLate
                  ? 'late'
                  : 'present'
              : sess.isLate
                ? 'late'
                : 'present',
            requiresReview: false,
            reviewNote: clampString(
              `Corrected via ${liveReq.id}: ${params.approvedValue || liveReq.requestedValue}`,
              400
            ),
            correctionCount: (sess.correctionCount || 0) + 1,
            lastCorrectionId: liveReq.id,
            updatedAt: serverTimestamp(),
          };
          if (liveReq.requestedCheckInIso && Number.isFinite(inMs)) {
            updatePayload.checkInAt = Timestamp.fromMillis(inMs);
          }
          if (liveReq.requestedCheckOutIso && Number.isFinite(outMs)) {
            updatePayload.checkOutAt = Timestamp.fromMillis(outMs);
          }

          tx.update(sessRef, updatePayload);

          // Clear workforce state lock if an unclosed overnight session was closed via manager correction
          if (isClosingSession) {
            const stateRef = doc(
              db,
              'companies',
              params.companyId,
              'workforce_states',
              sess.employeeUid
            );
            const stateSnap = await tx.get(stateRef);
            if (
              stateSnap.exists() &&
              (stateSnap.data() as WorkforceStateDoc).activeAttendanceSessionId === sess.id
            ) {
              tx.update(stateRef, {
                activeAttendanceSessionId: '',
                activeBreakId: '',
                updatedAt: serverTimestamp(),
              });
            }
          }
        }
      }

      tx.update(reqRef, {
        status: params.decision,
        approvedValue:
          params.decision === 'approved'
            ? clampString(params.approvedValue || liveReq.requestedValue, 400)
            : '',
        reviewedByUid: user.uid,
        reviewedByName: clampString(params.reviewerName || user.displayName || 'Manager', 100),
        reviewedAtIso: nowIso,
        reviewComment: clampString(params.reviewComment || '', 400),
        updatedAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('already been reviewed')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `companies/${params.companyId}/attendance_correction_requests/${params.request.id}`);
  }

  await recordEmployeeActivityEvent({
    companyId: params.companyId,
    employeeUid: params.request.employeeUid,
    employeeName: params.request.employeeName,
    reportingManagerUid: params.request.reportingManagerUid,
    teamId: params.request.teamId,
    timezone: params.settings.timezone,
    eventType: 'correction_reviewed',
    summary: `Correction ${params.decision.toUpperCase()} by ${params.reviewerName}: ${params.request.originalValue} -> ${
      params.decision === 'approved'
        ? params.approvedValue || params.request.requestedValue
        : 'Unchanged'
    }.`,
  });

  if (params.reviewerRole === 'client_admin') {
    await logCompanyAudit({
      companyId: params.companyId,
      action: `CORRECTION_${params.decision.toUpperCase()}`,
      targetType: 'attendance',
      targetId: params.request.id,
      summary: `${params.decision} ${params.request.requestType} for ${params.request.employeeName} (${params.request.targetDate}). Original: "${params.request.originalValue}".`,
    });
  }
}

// ============================================================================
// Cost-Optimized Role-Scoped Fetchers (Bounded Queries, Zero Unbounded Listeners)
// ============================================================================

export interface WorkforceDataBundle {
  settings: AttendanceSettings;
  teams: EmployeeTeam[];
  holidays: CompanyHoliday[];
  leaves: ApprovedLeaveRecord[];
  sessions: AttendanceSession[];
  breaks: BreakSession[];
  meetings: FieldMeeting[];
  reports: MeetingReport[];
  corrections: AttendanceCorrectionRequest[];
  activityEvents: EmployeeActivityEvent[];
  myState: WorkforceStateDoc;
}

async function fetchRoleScopedCollection<T extends { id: string }>(params: {
  companyId: string;
  collectionName: string;
  role: TenantRole;
  currentUid: string;
  ownerField: 'employeeUid' | 'assignedEmployeeUid';
  maxDocs?: number;
}): Promise<T[]> {
  const colRef = collection(db, 'companies', params.companyId, params.collectionName);
  const cap = params.maxDocs ?? 250;

  try {
    if (params.role === 'client_admin') {
      const snap = await getDocs(
        query(colRef, where('companyId', '==', params.companyId), limit(cap))
      );
      return snap.docs.map((d) => d.data() as T);
    }

    if (params.role === 'sales_manager') {
      const [ownSnap, teamSnap] = await Promise.all([
        getDocs(
          query(
            colRef,
            where('companyId', '==', params.companyId),
            where(params.ownerField, '==', params.currentUid),
            limit(Math.ceil(cap / 2))
          )
        ),
        getDocs(
          query(
            colRef,
            where('companyId', '==', params.companyId),
            where('reportingManagerUid', '==', params.currentUid),
            limit(cap)
          )
        ),
      ]);
      return dedupeById([
        ...ownSnap.docs.map((d) => d.data() as T),
        ...teamSnap.docs.map((d) => d.data() as T),
      ]);
    }

    // sales_executive — strictly own records only
    const snap = await getDocs(
      query(
        colRef,
        where('companyId', '==', params.companyId),
        where(params.ownerField, '==', params.currentUid),
        limit(cap)
      )
    );
    return snap.docs.map((d) => d.data() as T);
  } catch (err) {
    console.warn(`Scoped fetch failed for ${params.collectionName}:`, err);
    return [];
  }
}

export async function fetchWorkforceBundle(params: {
  companyId: string;
  role: TenantRole;
  currentUid: string;
  fallbackTimezone?: string;
}): Promise<WorkforceDataBundle> {
  const { companyId, role, currentUid, fallbackTimezone } = params;

  const [
    settings,
    teamsSnap,
    holidaysSnap,
    leaves,
    sessions,
    breaks,
    meetings,
    reports,
    corrections,
    activityEvents,
    stateSnap,
  ] = await Promise.all([
    fetchAttendanceSettings(companyId, fallbackTimezone),
    getDocs(
      query(
        collection(db, 'companies', companyId, 'employee_teams'),
        where('companyId', '==', companyId),
        limit(100)
      )
    ).catch(() => null),
    getDocs(
      query(
        collection(db, 'companies', companyId, 'holidays'),
        where('companyId', '==', companyId),
        limit(100)
      )
    ).catch(() => null),
    fetchRoleScopedCollection<ApprovedLeaveRecord>({
      companyId,
      collectionName: 'approved_leave_records',
      role,
      currentUid,
      ownerField: 'employeeUid',
      maxDocs: 200,
    }),
    fetchRoleScopedCollection<AttendanceSession>({
      companyId,
      collectionName: 'attendance_sessions',
      role,
      currentUid,
      ownerField: 'employeeUid',
      maxDocs: 350,
    }),
    fetchRoleScopedCollection<BreakSession>({
      companyId,
      collectionName: 'break_sessions',
      role,
      currentUid,
      ownerField: 'employeeUid',
      maxDocs: 400,
    }),
    fetchRoleScopedCollection<FieldMeeting>({
      companyId,
      collectionName: 'field_meetings',
      role,
      currentUid,
      ownerField: 'assignedEmployeeUid',
      maxDocs: 300,
    }),
    fetchRoleScopedCollection<MeetingReport>({
      companyId,
      collectionName: 'meeting_reports',
      role,
      currentUid,
      ownerField: 'employeeUid',
      maxDocs: 250,
    }),
    fetchRoleScopedCollection<AttendanceCorrectionRequest>({
      companyId,
      collectionName: 'attendance_correction_requests',
      role,
      currentUid,
      ownerField: 'employeeUid',
      maxDocs: 200,
    }),
    fetchRoleScopedCollection<EmployeeActivityEvent>({
      companyId,
      collectionName: 'employee_activity_events',
      role,
      currentUid,
      ownerField: 'employeeUid',
      maxDocs: 350,
    }),
    getDoc(doc(db, 'companies', companyId, 'workforce_states', currentUid)).catch(() => null),
  ]);

  const teams = teamsSnap ? teamsSnap.docs.map((d) => d.data() as EmployeeTeam) : [];
  const holidays = holidaysSnap
    ? holidaysSnap.docs
        .map((d) => d.data() as CompanyHoliday)
        .sort((a, b) => a.date.localeCompare(b.date))
    : [];

  sessions.sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate));
  meetings.sort((a, b) =>
    (b.scheduledAtIso || b.scheduledDate).localeCompare(a.scheduledAtIso || a.scheduledDate)
  );
  corrections.sort(
    (a, b) =>
      (resolveTimestampMillis(b.createdAt) ?? 0) - (resolveTimestampMillis(a.createdAt) ?? 0)
  );
  activityEvents.sort(
    (a, b) =>
      (resolveTimestampMillis(b.createdAt) ?? 0) - (resolveTimestampMillis(a.createdAt) ?? 0)
  );

  const myState: WorkforceStateDoc =
    stateSnap && stateSnap.exists()
      ? (stateSnap.data() as WorkforceStateDoc)
      : emptyWorkforceState(companyId, currentUid);

  return {
    settings,
    teams,
    holidays,
    leaves,
    sessions,
    breaks,
    meetings,
    reports,
    corrections,
    activityEvents,
    myState,
  };
}
