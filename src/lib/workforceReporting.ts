import type {
  ApprovedLeaveRecord,
  AttendanceSession,
  AttendanceSettings,
  BreakSession,
  CompanyHoliday,
  CompanyMember,
  EmployeeActivityEvent,
  EmployeeWorkType,
  FieldMeeting,
  FollowUp,
  Lead,
  LeadInteraction,
  MeetingReport,
  WorkforceReportFilters,
  WorkforceReportTypeId,
} from '../types/crm';
import {
  ATTENDANCE_STATUS_META,
  buildEmployeeDailyTimeline,
  calculateAttendanceDurations,
  computeAttendanceStatus,
  DEFAULT_WORKFORCE_TIMEZONE,
  EMPLOYEE_WORK_TYPE_LABELS,
  FIELD_MEETING_STATUS_META,
  formatMinutesAsHoursMinutes,
  formatTimeInTimezone,
  getDateYmdInTimezone,
  resolveTimestampMillis,
} from './workforceEngine';

export interface WorkforceReportDefinition {
  id: WorkforceReportTypeId;
  title: string;
  subtitle: string;
  calculationDefinition: string;
}

export const WORKFORCE_REPORT_DEFINITIONS: WorkforceReportDefinition[] = [
  {
    id: 'daily_attendance',
    title: 'Daily Attendance Report',
    subtitle: 'Per-employee attendance records, check-in/out times, break deductions, and status.',
    calculationDefinition:
      'Net working hours = Gross checked-in duration minus completed break durations from persisted server timestamps. Attendance status reflects configured shift hours, late grace period, approved leave, holidays, and weekly offs.',
  },
  {
    id: 'monthly_attendance',
    title: 'Monthly Attendance Summary',
    subtitle: 'Aggregated presence, late arrivals, half-days, leave, and net hours per employee.',
    calculationDefinition:
      'Aggregates daily attendance records across the selected date range per active employee.',
  },
  {
    id: 'working_hours',
    title: 'Employee Working Hours Report',
    subtitle: 'Gross duration, completed break deductions, net working hours, and variance vs target.',
    calculationDefinition:
      'Compares persisted net working hours against expected daily working hours configured by your Client Administrator.',
  },
  {
    id: 'late_arrival',
    title: 'Late Arrival Report',
    subtitle: 'Check-ins recorded after the configured office start time plus grace period.',
    calculationDefinition:
      'Late minutes = Check-in local time minus configured office start time when exceeding late grace period.',
  },
  {
    id: 'break_duration',
    title: 'Break Duration Report',
    subtitle: 'Recorded break sessions, total break minutes, and comparison to expected break policy.',
    calculationDefinition:
      'Sums completed break sessions per employee and compares daily averages against expected break minutes.',
  },
  {
    id: 'field_visits',
    title: 'Field Visit Report',
    subtitle: 'Scheduled, in-progress, awaiting-remarks, completed, cancelled, and missed visits.',
    calculationDefinition:
      'Lists field sales visits filtered by schedule date, executive, status, and outcome with location capture status.',
  },
  {
    id: 'meeting_duration',
    title: 'Meeting Duration Report',
    subtitle: 'Completed field meeting count, total duration, average duration, and longest visit.',
    calculationDefinition:
      'Duration is computed strictly from persisted server-side meeting start and end timestamps.',
  },
  {
    id: 'meeting_outcome',
    title: 'Meeting Outcome Report',
    subtitle: 'Distribution of submitted post-meeting outcomes and associated expected deal value.',
    calculationDefinition:
      'Aggregates finalized (non-draft) meeting reports grouped by standardized outcome.',
  },
  {
    id: 'employee_productivity',
    title: 'Employee Productivity Report',
    subtitle: 'Side-by-side CRM outcomes (leads contacted, follow-ups, visits, conversions) and recorded time.',
    calculationDefinition:
      'Separates recorded attendance/meeting time from verified CRM outcomes (contacted leads, completed follow-ups, submitted visits, and won deals).',
  },
  {
    id: 'employee_daily_activity',
    title: 'Employee Daily Activity Report',
    subtitle: 'Chronological audit of recorded attendance, break, field visit, CRM, and auth events.',
    calculationDefinition:
      'Compiled strictly from persisted CRM, attendance, break, meeting, and authentication events.',
  },
  {
    id: 'field_meeting_conversion',
    title: 'Field Meeting Conversion Report',
    subtitle: 'Tracks field visits linked to leads through Warm/Hot progression and closed-won deals.',
    calculationDefinition:
      'Measures finalized field visits whose associated lead progressed to Hot or Won status within the workspace.',
  },
];

export const WORKFORCE_REPORT_DISCLAIMER =
  'Notice: Attendance hours and meeting duration measure recorded time from check-in/out and start/end actions. Recorded hours do not prove physical presence or equal sales productivity.';

export interface GeneratedWorkforceReport {
  id: WorkforceReportTypeId;
  title: string;
  subtitle: string;
  calculationDefinition: string;
  disclaimer: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  summaryMetrics: Array<{ label: string; value: string }>;
}

function escapeCsvFormulaSafe(value: string | number): string {
  const raw = String(value ?? '');
  const sanitized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(sanitized)) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

export function buildWorkforceReportCsv(report: GeneratedWorkforceReport): string {
  const lines: string[] = [
    report.columns.map(escapeCsvFormulaSafe).join(','),
    ...report.rows.map((row) => row.map(escapeCsvFormulaSafe).join(',')),
  ];
  return lines.join('\r\n');
}

function filterMembers(
  members: CompanyMember[],
  filters: WorkforceReportFilters,
  defaultWorkType: EmployeeWorkType
): CompanyMember[] {
  return members.filter((m) => {
    const uid = m.uid || m.id;
    if (filters.employeeUid && filters.employeeUid !== 'all' && uid !== filters.employeeUid) {
      return false;
    }
    const wt = m.employeeWorkType || defaultWorkType;
    if (filters.workType !== 'all' && wt !== filters.workType) return false;
    if (filters.teamId && filters.teamId !== 'all' && (m.teamId || '') !== filters.teamId) {
      return false;
    }
    if (
      filters.managerUid &&
      filters.managerUid !== 'all' &&
      (m.reportingManagerUid || '') !== filters.managerUid
    ) {
      return false;
    }
    if (
      filters.branchName &&
      filters.branchName !== 'all' &&
      (m.branchName || 'Head Office') !== filters.branchName
    ) {
      return false;
    }
    return true;
  });
}

function inDateRange(ymd: string, from: string, to: string): boolean {
  if (!ymd) return false;
  if (from && ymd < from) return false;
  if (to && ymd > to) return false;
  return true;
}

export function generateWorkforceReport(params: {
  reportId: WorkforceReportTypeId;
  filters: WorkforceReportFilters;
  members: CompanyMember[];
  sessions: AttendanceSession[];
  breaks: BreakSession[];
  meetings: FieldMeeting[];
  reports: MeetingReport[];
  leads: Lead[];
  followUps: FollowUp[];
  interactions: LeadInteraction[];
  activityEvents: EmployeeActivityEvent[];
  settings: AttendanceSettings;
  holidays: CompanyHoliday[];
  leaves: ApprovedLeaveRecord[];
  nowMs?: number;
}): GeneratedWorkforceReport {
  const nowMs = params.nowMs ?? Date.now();
  const tz = params.settings.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const def =
    WORKFORCE_REPORT_DEFINITIONS.find((d) => d.id === params.reportId) ||
    WORKFORCE_REPORT_DEFINITIONS[0];

  const scopedMembers = filterMembers(
    params.members.filter((m) => m.status === 'active'),
    params.filters,
    params.settings.defaultEmployeeWorkType || 'office_sales'
  );
  const memberMap = new Map<string, CompanyMember>();
  for (const m of scopedMembers) memberMap.set(m.uid || m.id, m);

  const scopedSessions = params.sessions.filter((s) => {
    if (!memberMap.has(s.employeeUid)) return false;
    if (!inDateRange(s.attendanceDate, params.filters.dateFrom, params.filters.dateTo)) {
      return false;
    }
    if (params.filters.attendanceStatus !== 'all' && s.status !== params.filters.attendanceStatus) {
      return false;
    }
    return true;
  });

  const scopedBreaks = params.breaks.filter(
    (b) =>
      memberMap.has(b.employeeUid) &&
      inDateRange(b.attendanceDate, params.filters.dateFrom, params.filters.dateTo)
  );

  const scopedMeetings = params.meetings.filter((m) => {
    if (!memberMap.has(m.assignedEmployeeUid)) return false;
    if (!inDateRange(m.scheduledDate, params.filters.dateFrom, params.filters.dateTo)) {
      return false;
    }
    if (params.filters.meetingStatus !== 'all' && m.status !== params.filters.meetingStatus) {
      return false;
    }
    if (
      params.filters.meetingOutcome !== 'all' &&
      m.meetingOutcome !== params.filters.meetingOutcome
    ) {
      return false;
    }
    return true;
  });

  const scopedMeetingReports = params.reports.filter((r) => {
    if (r.isDraft || !memberMap.has(r.employeeUid)) return false;
    if (!inDateRange(r.meetingDate, params.filters.dateFrom, params.filters.dateTo)) {
      return false;
    }
    if (params.filters.meetingOutcome !== 'all' && r.outcome !== params.filters.meetingOutcome) {
      return false;
    }
    return true;
  });

  switch (params.reportId) {
    case 'daily_attendance': {
      const columns = [
        'Date',
        'Employee',
        'Employee ID',
        'Work Type',
        'Branch',
        'Check-In',
        'Check-Out',
        'Break Time',
        'Net Working Time',
        'Status',
        'Location Capture',
      ];
      const rows = scopedSessions
        .slice()
        .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate))
        .map((s) => {
          const sBreaks = scopedBreaks.filter((b) => b.attendanceSessionId === s.id);
          const durs = calculateAttendanceDurations(s, sBreaks, nowMs);
          const emp = memberMap.get(s.employeeUid);
          const computed = computeAttendanceStatus({
            session: s,
            breaks: sBreaks,
            settings: params.settings,
            dateYmd: s.attendanceDate,
            holidays: params.holidays,
            leaves: params.leaves,
            employeeUid: s.employeeUid,
            employeeBranch: emp?.branchName,
            nowMs,
          });
          return [
            s.attendanceDate,
            s.employeeName,
            s.employeeCode || emp?.employeeCode || '—',
            EMPLOYEE_WORK_TYPE_LABELS[s.employeeWorkType],
            s.branchName || emp?.branchName || 'Head Office',
            formatTimeInTimezone(s.checkInAt, s.checkInIso, tz),
            s.isActive ? 'Active' : formatTimeInTimezone(s.checkOutAt, s.checkOutIso, tz),
            formatMinutesAsHoursMinutes(durs.totalBreakMinutes),
            formatMinutesAsHoursMinutes(durs.netWorkingMinutes),
            ATTENDANCE_STATUS_META[computed].label,
            s.checkInLocation?.status || 'not_required',
          ];
        });
      const totalNetMin = scopedSessions.reduce((sum, s) => {
        const sb = scopedBreaks.filter((b) => b.attendanceSessionId === s.id);
        return sum + calculateAttendanceDurations(s, sb, nowMs).netWorkingMinutes;
      }, 0);
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Records', value: String(rows.length) },
          {
            label: 'Late Check-Ins',
            value: String(scopedSessions.filter((s) => s.isLate).length),
          },
          {
            label: 'Total Net Hours',
            value: formatMinutesAsHoursMinutes(totalNetMin),
          },
        ],
      };
    }

    case 'monthly_attendance': {
      const columns = [
        'Employee',
        'Work Type',
        'Team',
        'Branch',
        'Days Present',
        'Late Days',
        'Half Days',
        'Approved Leave Days',
        'Incomplete / Review',
        'Total Net Hours',
      ];
      const rows = scopedMembers.map((m) => {
        const uid = m.uid || m.id;
        const empSess = scopedSessions.filter((s) => s.employeeUid === uid);
        let present = 0;
        let late = 0;
        let half = 0;
        let review = 0;
        let netMin = 0;
        for (const s of empSess) {
          const sb = scopedBreaks.filter((b) => b.attendanceSessionId === s.id);
          const durs = calculateAttendanceDurations(s, sb, nowMs);
          netMin += durs.netWorkingMinutes;
          const st = computeAttendanceStatus({
            session: s,
            breaks: sb,
            settings: params.settings,
            dateYmd: s.attendanceDate,
            holidays: params.holidays,
            leaves: params.leaves,
            employeeUid: uid,
            employeeBranch: m.branchName,
            nowMs,
          });
          if (st === 'present') present += 1;
          else if (st === 'late') {
            present += 1;
            late += 1;
          } else if (st === 'half_day') half += 1;
          else if (st === 'incomplete_attendance' || st === 'pending_review') review += 1;
        }
        const leaveCount = params.leaves.filter(
          (l) =>
            l.employeeUid === uid &&
            l.endDate >= params.filters.dateFrom &&
            l.startDate <= params.filters.dateTo
        ).length;
        return [
          m.displayName,
          EMPLOYEE_WORK_TYPE_LABELS[m.employeeWorkType || 'office_sales'],
          m.teamName || 'Unassigned',
          m.branchName || 'Head Office',
          present,
          late,
          half,
          leaveCount,
          review,
          formatMinutesAsHoursMinutes(netMin),
        ];
      });
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Employees Included', value: String(scopedMembers.length) },
          { label: 'Sessions Analyzed', value: String(scopedSessions.length) },
        ],
      };
    }

    case 'working_hours': {
      const expectedMin = (Number(params.settings.expectedDailyWorkingHours) || 8) * 60;
      const columns = [
        'Employee',
        'Work Type',
        'Days Logged',
        'Gross Time',
        'Break Deducted',
        'Net Working Time',
        'Avg Daily Net',
        'Target Daily',
      ];
      let grandNet = 0;
      const rows = scopedMembers.map((m) => {
        const uid = m.uid || m.id;
        const empSess = scopedSessions.filter((s) => s.employeeUid === uid);
        let gross = 0;
        let brk = 0;
        let net = 0;
        for (const s of empSess) {
          const sb = scopedBreaks.filter((b) => b.attendanceSessionId === s.id);
          const d = calculateAttendanceDurations(s, sb, nowMs);
          gross += d.grossMinutes;
          brk += d.totalBreakMinutes;
          net += d.netWorkingMinutes;
        }
        grandNet += net;
        const avg = empSess.length > 0 ? Math.round(net / empSess.length) : 0;
        return [
          m.displayName,
          EMPLOYEE_WORK_TYPE_LABELS[m.employeeWorkType || 'office_sales'],
          empSess.length,
          formatMinutesAsHoursMinutes(gross),
          formatMinutesAsHoursMinutes(brk),
          formatMinutesAsHoursMinutes(net),
          formatMinutesAsHoursMinutes(avg),
          formatMinutesAsHoursMinutes(expectedMin),
        ];
      });
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Total Net Working Time', value: formatMinutesAsHoursMinutes(grandNet) },
          { label: 'Expected Daily Target', value: formatMinutesAsHoursMinutes(expectedMin) },
        ],
      };
    }

    case 'late_arrival': {
      const lateSessions = scopedSessions
        .filter((s) => s.isLate || s.status === 'late')
        .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate));
      const columns = [
        'Date',
        'Employee',
        'Work Type',
        'Branch',
        'Shift Start',
        'Actual Check-In',
        'Late By (min)',
      ];
      const rows = lateSessions.map((s) => [
        s.attendanceDate,
        s.employeeName,
        EMPLOYEE_WORK_TYPE_LABELS[s.employeeWorkType],
        s.branchName || 'Head Office',
        params.settings.officeStartTime,
        formatTimeInTimezone(s.checkInAt, s.checkInIso, tz),
        s.lateMinutes,
      ]);
      const avgLate =
        lateSessions.length > 0
          ? Math.round(
              lateSessions.reduce((a, s) => a + (s.lateMinutes || 0), 0) / lateSessions.length
            )
          : 0;
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Late Occurrences', value: String(lateSessions.length) },
          { label: 'Average Late Minutes', value: `${avgLate} min` },
        ],
      };
    }

    case 'break_duration': {
      const columns = [
        'Date',
        'Employee',
        'Break Type',
        'Start Time',
        'End Time',
        'Duration',
        'Expected Policy',
      ];
      const rows = scopedBreaks
        .slice()
        .sort((a, b) => b.attendanceDate.localeCompare(a.attendanceDate))
        .map((b) => [
          b.attendanceDate,
          b.employeeName,
          b.breakType,
          formatTimeInTimezone(b.startedAt, b.startedAtIso, tz),
          b.isActive ? 'In Progress' : formatTimeInTimezone(b.endedAt, b.endedAtIso, tz),
          formatMinutesAsHoursMinutes(b.durationMinutes),
          `${params.settings.expectedBreakMinutes}m / day`,
        ]);
      const totalMin = scopedBreaks.reduce((a, b) => a + (b.durationMinutes || 0), 0);
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Break Sessions', value: String(scopedBreaks.length) },
          { label: 'Total Break Time', value: formatMinutesAsHoursMinutes(totalMin) },
        ],
      };
    }

    case 'field_visits': {
      const columns = [
        'Date',
        'Executive',
        'Customer / Lead',
        'Meeting Title',
        'Status',
        'Start Time',
        'End Time',
        'Duration',
        'Outcome',
        'Start GPS',
      ];
      const rows = scopedMeetings
        .slice()
        .sort((a, b) => b.scheduledDate.localeCompare(a.scheduledDate))
        .map((m) => [
          m.scheduledDate,
          m.assignedEmployeeName,
          m.customerName || m.leadName,
          m.meetingTitle,
          FIELD_MEETING_STATUS_META[m.status].label,
          m.startedAtIso ? formatTimeInTimezone(m.startedAt, m.startedAtIso, tz) : '—',
          m.endedAtIso ? formatTimeInTimezone(m.endedAt, m.endedAtIso, tz) : '—',
          formatMinutesAsHoursMinutes(m.durationMinutes),
          m.meetingOutcome || '—',
          m.startLocation?.status || 'not_required',
        ]);
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Total Visits', value: String(scopedMeetings.length) },
          {
            label: 'Completed',
            value: String(scopedMeetings.filter((m) => m.status === 'completed').length),
          },
          {
            label: 'Missed',
            value: String(scopedMeetings.filter((m) => m.status === 'missed').length),
          },
        ],
      };
    }

    case 'meeting_duration': {
      const columns = [
        'Employee',
        'Completed Visits',
        'Awaiting Remarks',
        'Total Field Meeting Time',
        'Avg Duration',
        'Longest Visit',
      ];
      let grandMinutes = 0;
      const rows = scopedMembers.map((m) => {
        const uid = m.uid || m.id;
        const empMtgs = scopedMeetings.filter(
          (mt) =>
            mt.assignedEmployeeUid === uid &&
            (mt.status === 'completed' || mt.status === 'awaiting_remarks')
        );
        const total = empMtgs.reduce((a, mt) => a + (mt.durationMinutes || 0), 0);
        grandMinutes += total;
        const avg = empMtgs.length > 0 ? Math.round(total / empMtgs.length) : 0;
        const max = empMtgs.reduce((mx, mt) => Math.max(mx, mt.durationMinutes || 0), 0);
        return [
          m.displayName,
          empMtgs.filter((mt) => mt.status === 'completed').length,
          empMtgs.filter((mt) => mt.status === 'awaiting_remarks').length,
          formatMinutesAsHoursMinutes(total),
          formatMinutesAsHoursMinutes(avg),
          formatMinutesAsHoursMinutes(max),
        ];
      });
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Total Meeting Time', value: formatMinutesAsHoursMinutes(grandMinutes) },
        ],
      };
    }

    case 'meeting_outcome': {
      const byOutcome = new Map<string, { count: number; met: number; value: number }>();
      for (const r of scopedMeetingReports) {
        const cur = byOutcome.get(r.outcome) || { count: 0, met: 0, value: 0 };
        cur.count += 1;
        if (r.customerMet) cur.met += 1;
        cur.value += Number(r.expectedDealValue) || 0;
        byOutcome.set(r.outcome, cur);
      }
      const columns = ['Meeting Outcome', 'Reports', 'Customer Met', 'Expected Deal Value (INR)'];
      const rows = Array.from(byOutcome.entries())
        .sort((a, b) => b[1].count - a[1].count)
        .map(([outcome, stat]) => [outcome, stat.count, stat.met, Math.round(stat.value)]);
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Finalized Reports', value: String(scopedMeetingReports.length) },
        ],
      };
    }

    case 'employee_productivity': {
      const columns = [
        'Employee',
        'Work Type',
        'Net Attendance Time',
        'Field Visits Completed',
        'Assigned Leads',
        'Leads Contacted',
        'Follow-Ups Completed',
        'Converted Leads',
        'Converted Value (INR)',
      ];
      const rows = scopedMembers.map((m) => {
        const uid = m.uid || m.id;
        const empSess = scopedSessions.filter((s) => s.employeeUid === uid);
        const netMin = empSess.reduce((sum, s) => {
          const sb = scopedBreaks.filter((b) => b.attendanceSessionId === s.id);
          return sum + calculateAttendanceDurations(s, sb, nowMs).netWorkingMinutes;
        }, 0);
        const visitsDone = scopedMeetings.filter(
          (mt) => mt.assignedEmployeeUid === uid && mt.status === 'completed'
        ).length;
        const empLeads = params.leads.filter((l) => !l.isArchived && l.assignedToUid === uid);
        const contacted = empLeads.filter((l) => Boolean(l.lastContactedAt)).length;
        const won = empLeads.filter((l) => l.status === 'won');
        const wonValue = won.reduce(
          (s, l) => s + Number(l.convertedDealValue ?? l.dealValueInr ?? 0),
          0
        );
        const fusDone = params.followUps.filter((f) => {
          if (f.assignedToUid !== uid || f.status !== 'completed') return false;
          const ms = resolveTimestampMillis(f.completedAt, f.completedAt);
          return ms ? inDateRange(getDateYmdInTimezone(ms, tz), params.filters.dateFrom, params.filters.dateTo) : true;
        }).length;
        return [
          m.displayName,
          EMPLOYEE_WORK_TYPE_LABELS[m.employeeWorkType || 'office_sales'],
          formatMinutesAsHoursMinutes(netMin),
          visitsDone,
          empLeads.length,
          contacted,
          fusDone,
          won.length,
          Math.round(wonValue),
        ];
      });
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Employees Evaluated', value: String(scopedMembers.length) },
        ],
      };
    }

    case 'employee_daily_activity': {
      const targetDate = params.filters.dateTo || params.filters.dateFrom || getDateYmdInTimezone(nowMs, tz);
      const columns = ['Time', 'Employee', 'Category', 'Event', 'Details', 'GPS Status'];
      const rows: Array<Array<string | number>> = [];
      for (const m of scopedMembers) {
        const uid = m.uid || m.id;
        const timeline = buildEmployeeDailyTimeline({
          employeeUid: uid,
          dateYmd: targetDate,
          timezone: tz,
          activityEvents: params.activityEvents,
          sessions: params.sessions,
          breaks: params.breaks,
          meetings: params.meetings,
          reports: params.reports,
          followUps: params.followUps,
          interactions: params.interactions,
        });
        for (const item of timeline) {
          rows.push([
            formatTimeInTimezone(item.timestampMs, item.timestampIso, tz),
            m.displayName,
            item.category.toUpperCase(),
            item.title,
            item.detail,
            item.locationStatus || '—',
          ]);
        }
      }
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Activity Date', value: targetDate },
          { label: 'Recorded Events', value: String(rows.length) },
        ],
      };
    }

    case 'field_meeting_conversion': {
      const leadById = new Map(params.leads.map((l) => [l.id, l]));
      const columns = [
        'Employee',
        'Completed Field Visits',
        'Unique Leads Visited',
        'Moved to Hot',
        'Converted (Won)',
        'Conversion Rate (%)',
        'Converted Value (INR)',
      ];
      let totalCompleted = 0;
      let totalWon = 0;
      const rows = scopedMembers.map((m) => {
        const uid = m.uid || m.id;
        const completed = scopedMeetings.filter(
          (mt) => mt.assignedEmployeeUid === uid && mt.status === 'completed'
        );
        totalCompleted += completed.length;
        const visitedLeadIds = Array.from(
          new Set(completed.map((mt) => mt.leadId).filter(Boolean))
        );
        let movedHot = 0;
        let converted = 0;
        let convertedVal = 0;
        for (const lid of visitedLeadIds) {
          const lead = leadById.get(lid);
          if (!lead) continue;
          const temp = lead.lead_temperature || lead.temperature;
          if (temp === 'hot') movedHot += 1;
          if (lead.status === 'won') {
            converted += 1;
            convertedVal += Number(lead.convertedDealValue ?? lead.dealValueInr ?? 0);
          }
        }
        totalWon += converted;
        const rate =
          visitedLeadIds.length > 0
            ? Math.round((converted / visitedLeadIds.length) * 100)
            : 0;
        return [
          m.displayName,
          completed.length,
          visitedLeadIds.length,
          movedHot,
          converted,
          `${rate}%`,
          Math.round(convertedVal),
        ];
      });
      return {
        ...def,
        disclaimer: WORKFORCE_REPORT_DISCLAIMER,
        columns,
        rows,
        summaryMetrics: [
          { label: 'Completed Visits', value: String(totalCompleted) },
          { label: 'Converted Visited Leads', value: String(totalWon) },
        ],
      };
    }
  }
}
