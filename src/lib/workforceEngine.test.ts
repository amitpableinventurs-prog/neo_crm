import { describe, expect, it } from 'vitest';
import {
  buildEmployeeDailyTimeline,
  buildGoogleMapsCoordinateUrl,
  calculateAttendanceDurations,
  calculateLateMinutes,
  calculateMeetingDurationMinutes,
  canManagerViewEmployee,
  computeAttendanceStatus,
  computeOfficeSalesMetrics,
  computeWorkforceDashboardSummary,
  createDefaultAttendanceSettings,
  deriveCurrentWorkforceActivityStatus,
  filterEmployeesForRole,
  hasCapturedCoordinates,
  validateMeetingReportSubmission,
  validateMeetingStart,
} from './workforceEngine';
import {
  buildWorkforceReportCsv,
  generateWorkforceReport,
  WORKFORCE_REPORT_DEFINITIONS,
} from './workforceReporting';
import type {
  ApprovedLeaveRecord,
  AttendanceSession,
  BreakSession,
  CompanyHoliday,
  CompanyMember,
  EmployeeActivityEvent,
  FieldMeeting,
  FollowUp,
  Lead,
  MeetingReport,
} from '../types/crm';

const COMPANY_ID = 'comp_test_workforce';

function makeMember(overrides: Partial<CompanyMember> = {}): CompanyMember {
  return {
    id: 'emp_1',
    uid: 'emp_1',
    companyId: COMPANY_ID,
    email: 'emp1@company.in',
    displayName: 'Aarav Sharma',
    phone: '+919820000001',
    role: 'sales_executive',
    status: 'active',
    designation: 'Field Sales Executive',
    createdByUid: 'admin_1',
    employeeWorkType: 'field_sales',
    employeeCode: 'EMP-001',
    reportingManagerUid: 'mgr_1',
    reportingManagerName: 'Meera Nair',
    teamId: 'team_west',
    teamName: 'West Territory',
    branchName: 'Mumbai HQ',
    ...overrides,
  };
}

function makeSession(overrides: Partial<AttendanceSession> = {}): AttendanceSession {
  return {
    id: 'att_1',
    companyId: COMPANY_ID,
    employeeUid: 'emp_1',
    employeeName: 'Aarav Sharma',
    employeeCode: 'EMP-001',
    employeeWorkType: 'field_sales',
    reportingManagerUid: 'mgr_1',
    teamId: 'team_west',
    branchName: 'Mumbai HQ',
    attendanceDate: '2026-11-26',
    checkInIso: '2026-11-26T04:00:00.000Z', // 09:30 IST
    checkOutIso: '',
    isActive: true,
    activeBreakId: '',
    totalBreakMinutes: 0,
    grossWorkingMinutes: 0,
    netWorkingMinutes: 0,
    status: 'present',
    isLate: false,
    lateMinutes: 0,
    checkInLocation: null,
    checkOutLocation: null,
    requiresReview: false,
    reviewNote: '',
    correctionCount: 0,
    lastCorrectionId: '',
    originalCheckInIso: '2026-11-26T04:00:00.000Z',
    originalCheckOutIso: '',
    ...overrides,
  };
}

function makeMeeting(overrides: Partial<FieldMeeting> = {}): FieldMeeting {
  return {
    id: 'mtg_1',
    companyId: COMPANY_ID,
    leadId: 'lead_1',
    leadName: 'Rohan Mehta',
    customerName: 'Rohan Mehta',
    customerOrganization: 'Apex Industries',
    customerPhone: '+919820012345',
    meetingTitle: 'Product Demo',
    purpose: 'Walkthrough of B2B pricing',
    locationAddress: 'Andheri East, Mumbai',
    assignedEmployeeUid: 'emp_1',
    assignedEmployeeName: 'Aarav Sharma',
    assignedByUid: 'mgr_1',
    assignedByName: 'Meera Nair',
    reportingManagerUid: 'mgr_1',
    teamId: 'team_west',
    branchName: 'Mumbai HQ',
    scheduledDate: '2026-11-26',
    scheduledTime: '11:00',
    scheduledAtIso: '2026-11-26T11:00:00',
    priority: 'high',
    status: 'scheduled',
    isUnscheduled: false,
    startedAtIso: '',
    endedAtIso: '',
    durationMinutes: 0,
    startLocation: null,
    endLocation: null,
    requiresReview: false,
    reportId: '',
    reportProcessed: false,
    meetingOutcome: '',
    cancellationReason: '',
    rescheduledFromIso: '',
    originalStartedAtIso: '',
    originalEndedAtIso: '',
    lastCorrectionId: '',
    createdByUid: 'mgr_1',
    ...overrides,
  };
}

describe('Workforce Attendance Duration, Breaks & Status Engine', () => {
  const settings = createDefaultAttendanceSettings(COMPANY_ID, 'Asia/Kolkata');

  it('subtracts multiple completed breaks accurately from gross checked-in duration', () => {
    const session = makeSession({
      checkInIso: '2026-11-26T04:00:00.000Z', // 09:30 IST
      checkOutIso: '2026-11-26T13:00:00.000Z', // 18:30 IST (540 min gross)
      isActive: false,
    });
    const breaks: BreakSession[] = [
      {
        id: 'brk_1',
        companyId: COMPANY_ID,
        attendanceSessionId: 'att_1',
        employeeUid: 'emp_1',
        employeeName: 'Aarav Sharma',
        reportingManagerUid: 'mgr_1',
        teamId: 'team_west',
        attendanceDate: '2026-11-26',
        breakType: 'tea',
        startedAtIso: '2026-11-26T06:00:00.000Z',
        endedAtIso: '2026-11-26T06:15:00.000Z',
        durationMinutes: 15,
        isActive: false,
        note: '',
        originalStartedAtIso: '2026-11-26T06:00:00.000Z',
        originalEndedAtIso: '2026-11-26T06:15:00.000Z',
        lastCorrectionId: '',
      },
      {
        id: 'brk_2',
        companyId: COMPANY_ID,
        attendanceSessionId: 'att_1',
        employeeUid: 'emp_1',
        employeeName: 'Aarav Sharma',
        reportingManagerUid: 'mgr_1',
        teamId: 'team_west',
        attendanceDate: '2026-11-26',
        breakType: 'lunch',
        startedAtIso: '2026-11-26T08:00:00.000Z',
        endedAtIso: '2026-11-26T08:45:00.000Z',
        durationMinutes: 45,
        isActive: false,
        note: '',
        originalStartedAtIso: '2026-11-26T08:00:00.000Z',
        originalEndedAtIso: '2026-11-26T08:45:00.000Z',
        lastCorrectionId: '',
      },
    ];

    const durations = calculateAttendanceDurations(session, breaks);
    expect(durations.grossMinutes).toBe(540);
    expect(durations.completedBreakMinutes).toBe(60);
    expect(durations.netWorkingMinutes).toBe(480);
  });

  it('detects late arrivals strictly beyond configured grace period in Asia/Kolkata', () => {
    // 09:44 IST (within 15-min grace of 09:30)
    const onTime = calculateLateMinutes(Date.parse('2026-11-26T04:14:00.000Z'), settings);
    expect(onTime.isLate).toBe(false);
    expect(onTime.lateMinutes).toBe(0);

    // 09:50 IST (20 min after 09:30 > 15-min grace)
    const late = calculateLateMinutes(Date.parse('2026-11-26T04:20:00.000Z'), settings);
    expect(late.isLate).toBe(true);
    expect(late.lateMinutes).toBe(20);
  });

  it('never marks an employee Absent before the configured absent cutoff time', () => {
    // 11:00 IST on 2026-11-26 (before 14:00 cutoff)
    const beforeCutoffMs = Date.parse('2026-11-26T05:30:00.000Z');
    const statusBefore = computeAttendanceStatus({
      session: null,
      breaks: [],
      settings,
      dateYmd: '2026-11-26',
      holidays: [],
      leaves: [],
      employeeUid: 'emp_1',
      nowMs: beforeCutoffMs,
    });
    expect(statusBefore).toBe('pending_review');

    // 15:00 IST on 2026-11-26 (after 14:00 cutoff)
    const afterCutoffMs = Date.parse('2026-11-26T09:30:00.000Z');
    const statusAfter = computeAttendanceStatus({
      session: null,
      breaks: [],
      settings,
      dateYmd: '2026-11-26',
      holidays: [],
      leaves: [],
      employeeUid: 'emp_1',
      nowMs: afterCutoffMs,
    });
    expect(statusAfter).toBe('absent');
  });

  it('respects Approved Leave, Company Holidays, Weekly Off, Half Day, and Overnight Incomplete sessions', () => {
    const leave: ApprovedLeaveRecord = {
      id: 'lve_1',
      companyId: COMPANY_ID,
      employeeUid: 'emp_1',
      employeeName: 'Aarav Sharma',
      reportingManagerUid: 'mgr_1',
      teamId: 'team_west',
      startDate: '2026-11-25',
      endDate: '2026-11-26',
      leaveType: 'casual',
      reason: 'Personal',
      approvedByUid: 'mgr_1',
      approvedByName: 'Meera Nair',
    };
    const holiday: CompanyHoliday = {
      id: 'hol_1',
      companyId: COMPANY_ID,
      date: '2026-11-27',
      name: 'Founder Day',
      branchName: '',
      isOptional: false,
      createdByUid: 'admin_1',
    };

    expect(
      computeAttendanceStatus({
        session: null,
        breaks: [],
        settings,
        dateYmd: '2026-11-26',
        holidays: [holiday],
        leaves: [leave],
        employeeUid: 'emp_1',
        nowMs: Date.parse('2026-11-26T12:00:00.000Z'),
      })
    ).toBe('on_leave');

    expect(
      computeAttendanceStatus({
        session: null,
        breaks: [],
        settings,
        dateYmd: '2026-11-27',
        holidays: [holiday],
        leaves: [],
        employeeUid: 'emp_1',
        nowMs: Date.parse('2026-11-27T12:00:00.000Z'),
      })
    ).toBe('holiday');

    // 2026-11-29 is a Sunday (not in default workingDays [1..6])
    expect(
      computeAttendanceStatus({
        session: null,
        breaks: [],
        settings,
        dateYmd: '2026-11-29',
        holidays: [],
        leaves: [],
        employeeUid: 'emp_1',
        nowMs: Date.parse('2026-11-29T12:00:00.000Z'),
      })
    ).toBe('weekly_off');

    // Unclosed overnight session from yesterday -> incomplete_attendance
    const overnight = makeSession({ attendanceDate: '2026-11-25', isActive: true });
    expect(
      computeAttendanceStatus({
        session: overnight,
        breaks: [],
        settings,
        dateYmd: '2026-11-25',
        holidays: [],
        leaves: [],
        employeeUid: 'emp_1',
        nowMs: Date.parse('2026-11-26T05:00:00.000Z'),
      })
    ).toBe('incomplete_attendance');

    // Completed 4.5h session -> half_day
    const halfDaySession = makeSession({
      checkInIso: '2026-11-26T04:00:00.000Z',
      checkOutIso: '2026-11-26T08:30:00.000Z',
      isActive: false,
    });
    expect(
      computeAttendanceStatus({
        session: halfDaySession,
        breaks: [],
        settings,
        dateYmd: '2026-11-26',
        holidays: [],
        leaves: [],
        employeeUid: 'emp_1',
        nowMs: Date.parse('2026-11-26T10:00:00.000Z'),
      })
    ).toBe('half_day');
  });
});

describe('Field Sales Visit Validation, Server Duration & Google Maps Coordinate Links', () => {
  it('blocks starting a meeting without active check-in, during active break, across tenants, or with an overlapping meeting', () => {
    const meeting = makeMeeting();
    const activeSession = makeSession();

    // Not checked in
    expect(
      validateMeetingStart({
        isAuthenticated: true,
        isTenantMember: true,
        employeeUid: 'emp_1',
        meeting,
        companyId: COMPANY_ID,
        activeAttendanceSession: null,
        activeMeetingsForEmployee: [],
      }).allowed
    ).toBe(false);

    // Cross-tenant attempt
    expect(
      validateMeetingStart({
        isAuthenticated: true,
        isTenantMember: true,
        employeeUid: 'emp_1',
        meeting: makeMeeting({ companyId: 'comp_other' }),
        companyId: COMPANY_ID,
        activeAttendanceSession: activeSession,
        activeMeetingsForEmployee: [],
      }).allowed
    ).toBe(false);

    // Wrong executive
    expect(
      validateMeetingStart({
        isAuthenticated: true,
        isTenantMember: true,
        employeeUid: 'emp_2',
        meeting,
        companyId: COMPANY_ID,
        activeAttendanceSession: activeSession,
        activeMeetingsForEmployee: [],
      }).allowed
    ).toBe(false);

    // Active break
    expect(
      validateMeetingStart({
        isAuthenticated: true,
        isTenantMember: true,
        employeeUid: 'emp_1',
        meeting,
        companyId: COMPANY_ID,
        activeAttendanceSession: makeSession({ activeBreakId: 'brk_active' }),
        activeMeetingsForEmployee: [],
      }).allowed
    ).toBe(false);

    // Overlapping active meeting
    expect(
      validateMeetingStart({
        isAuthenticated: true,
        isTenantMember: true,
        employeeUid: 'emp_1',
        meeting,
        companyId: COMPANY_ID,
        activeAttendanceSession: activeSession,
        activeMeetingsForEmployee: [makeMeeting({ id: 'mtg_other', status: 'in_progress' })],
      }).allowed
    ).toBe(false);

    // Valid start
    expect(
      validateMeetingStart({
        isAuthenticated: true,
        isTenantMember: true,
        employeeUid: 'emp_1',
        meeting,
        companyId: COMPANY_ID,
        activeAttendanceSession: activeSession,
        activeMeetingsForEmployee: [],
      }).allowed
    ).toBe(true);
  });

  it('enforces mandatory post-meeting remarks and conditional next follow-up date', () => {
    const missingRemarks = validateMeetingReportSubmission({
      customerMet: true,
      outcome: 'Quotation Requested',
      detailedRemarks: 'ok',
      nextFollowUpDate: '',
    });
    expect(missingRemarks.valid).toBe(false);
    expect(missingRemarks.requiresNextFollowUp).toBe(true);
    expect(missingRemarks.errors.length).toBeGreaterThanOrEqual(2);

    const closedWithoutFollowUp = validateMeetingReportSubmission({
      customerMet: true,
      outcome: 'Deal Closed / Converted',
      detailedRemarks: 'Signed annual contract and received purchase order.',
      nextFollowUpDate: '',
    });
    expect(closedWithoutFollowUp.valid).toBe(true);
    expect(closedWithoutFollowUp.requiresNextFollowUp).toBe(false);

    const interestedWithFollowUp = validateMeetingReportSubmission({
      customerMet: true,
      outcome: 'Customer Interested',
      detailedRemarks: 'Reviewed proposal with procurement head; sending revised quote.',
      nextFollowUpDate: '2026-11-28T11:00',
    });
    expect(interestedWithFollowUp.valid).toBe(true);
  });

  it('computes meeting duration from persisted start/end timestamps and validates coordinate URLs', () => {
    const mins = calculateMeetingDurationMinutes(
      null,
      '2026-11-26T05:30:00.000Z',
      null,
      '2026-11-26T06:15:00.000Z'
    );
    expect(mins).toBe(45);

    expect(buildGoogleMapsCoordinateUrl(19.07609, 72.877426)).toBe(
      'https://www.google.com/maps?q=19.07609,72.877426'
    );
    expect(buildGoogleMapsCoordinateUrl(95, 72)).toBeNull();
    expect(buildGoogleMapsCoordinateUrl(null, 72)).toBeNull();

    expect(
      hasCapturedCoordinates({
        latitude: 19.076,
        longitude: 72.877,
        accuracyMeters: 42,
        capturedAtIso: '2026-11-26T05:30:00.000Z',
        status: 'captured',
        exceptionReason: '',
        requiresReview: false,
      })
    ).toBe(true);
    expect(
      hasCapturedCoordinates({
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        capturedAtIso: '2026-11-26T05:30:00.000Z',
        status: 'denied',
        exceptionReason: 'GPS permission denied',
        requiresReview: true,
      })
    ).toBe(false);
  });
});

describe('RBAC Scoping, Dashboard 16 KPIs, Timeline & All 11 Workforce Reports', () => {
  const settings = createDefaultAttendanceSettings(COMPANY_ID, 'Asia/Kolkata');
  const admin = makeMember({
    id: 'admin_1',
    uid: 'admin_1',
    displayName: 'Vikram Patel',
    role: 'client_admin',
    employeeWorkType: 'office_sales',
    reportingManagerUid: '',
    teamId: '',
  });
  const mgr = makeMember({
    id: 'mgr_1',
    uid: 'mgr_1',
    displayName: 'Meera Nair',
    role: 'sales_manager',
    employeeWorkType: 'hybrid_sales',
    reportingManagerUid: 'admin_1',
    teamId: 'team_west',
  });
  const exec1 = makeMember({
    id: 'emp_1',
    uid: 'emp_1',
    displayName: 'Aarav Sharma',
    role: 'sales_executive',
    employeeWorkType: 'field_sales',
    reportingManagerUid: 'mgr_1',
    teamId: 'team_west',
  });
  const execOtherTeam = makeMember({
    id: 'emp_2',
    uid: 'emp_2',
    displayName: 'Neha Verma',
    role: 'sales_executive',
    employeeWorkType: 'office_sales',
    reportingManagerUid: 'mgr_2',
    teamId: 'team_north',
  });
  const allMembers = [admin, mgr, exec1, execOtherTeam];

  it('scopes employee visibility strictly by role (Admin=all, Manager=self+direct reports/team, Exec=self only)', () => {
    expect(filterEmployeesForRole('client_admin', 'admin_1', allMembers).length).toBe(4);

    const mgrVisible = filterEmployeesForRole(
      'sales_manager',
      'mgr_1',
      allMembers,
      new Set(['team_west'])
    );
    expect(mgrVisible.map((m) => m.uid).sort()).toEqual(['emp_1', 'mgr_1']);
    expect(canManagerViewEmployee('sales_manager', 'mgr_1', execOtherTeam)).toBe(false);

    const execVisible = filterEmployeesForRole('sales_executive', 'emp_1', allMembers);
    expect(execVisible.map((m) => m.uid)).toEqual(['emp_1']);
  });

  it('computes Office Sales metrics, 16 Manager KPIs, derived activity statuses, and Daily Timeline', () => {
    const leads: Lead[] = [
      {
        id: 'lead_1',
        companyId: COMPANY_ID,
        fullName: 'Rohan Mehta',
        email: 'rohan@apex.in',
        phone: '+919820012345',
        companyOrOrg: 'Apex Industries',
        source: 'Walk-in',
        stage: 'Won',
        status: 'won',
        lead_temperature: 'hot',
        temperature: 'hot',
        dealValueInr: 250000,
        convertedDealValue: 250000,
        assignedToUid: 'emp_1',
        assignedToName: 'Aarav Sharma',
        nextFollowUpAt: '',
        notesSummary: '',
        createdByUid: 'emp_1',
        lastContactedAt: '2026-11-26T05:00:00.000Z',
        isArchived: false,
      },
      {
        id: 'lead_2',
        companyId: COMPANY_ID,
        fullName: 'Priya Iyer',
        email: 'priya@zen.in',
        phone: '+919820054321',
        companyOrOrg: 'Zen Systems',
        source: 'Website',
        stage: 'Qualified',
        status: 'open',
        lead_temperature: 'warm',
        temperature: 'warm',
        dealValueInr: 120000,
        assignedToUid: 'emp_1',
        assignedToName: 'Aarav Sharma',
        nextFollowUpAt: '',
        notesSummary: '',
        createdByUid: 'emp_1',
        isArchived: false,
      },
    ];

    const followUps: FollowUp[] = [
      {
        id: 'fu_1',
        companyId: COMPANY_ID,
        leadId: 'lead_2',
        leadName: 'Priya Iyer',
        assignedToUid: 'emp_1',
        assignedToName: 'Aarav Sharma',
        dueAt: '2026-11-25T10:00:00.000Z',
        type: 'call',
        status: 'pending',
        note: 'Send revised quote',
        createdByUid: 'emp_1',
      },
      {
        id: 'fu_2',
        companyId: COMPANY_ID,
        leadId: 'lead_1',
        leadName: 'Rohan Mehta',
        assignedToUid: 'emp_1',
        assignedToName: 'Aarav Sharma',
        dueAt: '2026-11-26T05:00:00.000Z',
        type: 'meeting',
        status: 'completed',
        completedAt: '2026-11-26T05:10:00.000Z',
        note: 'Closed',
        createdByUid: 'emp_1',
      },
    ];

    const nowMs = Date.parse('2026-11-26T07:00:00.000Z');
    const officeMetrics = computeOfficeSalesMetrics({
      employeeUid: 'emp_1',
      leads,
      followUps,
      nowMs,
    });
    expect(officeMetrics.assignedLeads).toBe(2);
    expect(officeMetrics.leadsContacted).toBe(1);
    expect(officeMetrics.hotLeads).toBe(1);
    expect(officeMetrics.warmLeads).toBe(1);
    expect(officeMetrics.convertedLeads).toBe(1);
    expect(officeMetrics.convertedDealValue).toBe(250000);
    expect(officeMetrics.followUpsCompleted).toBe(1);
    expect(officeMetrics.overdueFollowUps).toBe(1);

    const activeSess = makeSession();
    const activeMeeting = makeMeeting({
      status: 'in_progress',
      startedAtIso: '2026-11-26T06:30:00.000Z',
    });

    expect(
      deriveCurrentWorkforceActivityStatus({
        todaySession: activeSess,
        todayBreaks: [],
        todayMeetings: [activeMeeting],
      })
    ).toBe('In Meeting');

    const events: EmployeeActivityEvent[] = [
      {
        id: 'evt_1',
        companyId: COMPANY_ID,
        employeeUid: 'emp_1',
        employeeName: 'Aarav Sharma',
        reportingManagerUid: 'mgr_1',
        teamId: 'team_west',
        activityDate: '2026-11-26',
        eventType: 'crm_login',
        summary: 'Signed in to Neonage CRM.',
        leadId: '',
        leadName: '',
        meetingId: '',
        sessionId: '',
        sessionStatus: 'active',
        sessionExpiresAtIso: '',
        locationLat: null,
        locationLng: null,
        locationAccuracyMeters: null,
        locationStatus: 'not_required',
        createdAt: '2026-11-26T03:55:00.000Z',
      },
      {
        id: 'evt_2',
        companyId: COMPANY_ID,
        employeeUid: 'emp_1',
        employeeName: 'Aarav Sharma',
        reportingManagerUid: 'mgr_1',
        teamId: 'team_west',
        activityDate: '2026-11-26',
        eventType: 'attendance_check_in',
        summary: 'Checked in at Mumbai HQ.',
        leadId: '',
        leadName: '',
        meetingId: '',
        sessionId: 'att_1',
        sessionStatus: '',
        sessionExpiresAtIso: '',
        locationLat: 19.076,
        locationLng: 72.877,
        locationAccuracyMeters: 25,
        locationStatus: 'captured',
        createdAt: '2026-11-26T04:00:00.000Z',
      },
    ];

    const summary = computeWorkforceDashboardSummary({
      employees: allMembers,
      sessions: [activeSess],
      breaks: [],
      meetings: [activeMeeting],
      leads,
      followUps,
      activityEvents: events,
      settings,
      holidays: [],
      leaves: [],
      dateYmd: '2026-11-26',
      nowMs,
    });

    expect(summary.kpis.totalEmployees).toBe(4);
    expect(summary.kpis.officeEmployees).toBe(2);
    expect(summary.kpis.fieldEmployees).toBe(1);
    expect(summary.kpis.hybridEmployees).toBe(1);
    expect(summary.kpis.checkedInToday).toBe(1);
    expect(summary.kpis.currentlyInMeetings).toBe(1);
    expect(summary.kpis.overdueFollowUps).toBe(1);

    const timeline = buildEmployeeDailyTimeline({
      employeeUid: 'emp_1',
      dateYmd: '2026-11-26',
      timezone: 'Asia/Kolkata',
      activityEvents: events,
      sessions: [activeSess],
      breaks: [],
      meetings: [activeMeeting],
      reports: [],
      followUps,
      interactions: [],
    });
    expect(timeline.length).toBeGreaterThanOrEqual(3);
    expect(timeline[0].title).toBe('CRM Login');
  });

  it('generates all 11 workforce reports and escapes CSV formula injection cleanly', () => {
    const meetingReports: MeetingReport[] = [
      {
        id: 'mr_1',
        companyId: COMPANY_ID,
        meetingId: 'mtg_1',
        leadId: 'lead_1',
        leadName: 'Rohan Mehta',
        employeeUid: 'emp_1',
        employeeName: 'Aarav Sharma',
        reportingManagerUid: 'mgr_1',
        teamId: 'team_west',
        meetingDate: '2026-11-26',
        isDraft: false,
        submittedAtIso: '2026-11-26T07:00:00.000Z',
        customerMet: true,
        outcome: 'Deal Closed / Converted',
        detailedRemarks: 'Closed annual B2B contract.',
        customerRequirements: 'Enterprise rollout',
        customerObjections: '',
        productServiceDiscussed: 'CRM Suite',
        expectedDealValue: 250000,
        updatedLeadTemperature: 'hot',
        updatedSalesStage: 'Won',
        nextFollowUpDate: '',
        attachmentLabel: '',
        generatedFollowUpId: '',
        generatedInteractionId: 'ix_mtg_mtg_1',
      },
    ];

    expect(WORKFORCE_REPORT_DEFINITIONS.length).toBe(11);

    for (const def of WORKFORCE_REPORT_DEFINITIONS) {
      const report = generateWorkforceReport({
        reportId: def.id,
        filters: {
          dateFrom: '2026-11-01',
          dateTo: '2026-11-30',
          employeeUid: 'all',
          workType: 'all',
          teamId: 'all',
          managerUid: 'all',
          branchName: 'all',
          attendanceStatus: 'all',
          meetingStatus: 'all',
          meetingOutcome: 'all',
        },
        members: allMembers,
        sessions: [makeSession({ employeeName: '=HYPERLINK("http://evil")' })],
        breaks: [],
        meetings: [makeMeeting({ status: 'completed', durationMinutes: 40 })],
        reports: meetingReports,
        leads: [],
        followUps: [],
        interactions: [],
        activityEvents: [],
        settings,
        holidays: [],
        leaves: [],
      });
      expect(report.columns.length).toBeGreaterThan(2);
      expect(report.disclaimer).toContain('do not prove physical presence');
      const csv = buildWorkforceReportCsv(report);
      expect(csv).not.toMatch(/(^|,|\n)=HYPERLINK/);
    }
  });
});
