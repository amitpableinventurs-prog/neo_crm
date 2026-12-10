import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Filter,
  MapPin,
  Printer,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  ATTENDANCE_STATUS_META,
  buildEmployeeDailyTimeline,
  buildGoogleMapsCoordinateUrl,
  computeWorkforceDashboardSummary,
  DEFAULT_WORKFORCE_TIMEZONE,
  EMPLOYEE_WORK_TYPE_LABELS,
  FIELD_MEETING_STATUS_META,
  filterEmployeesForRole,
  formatDateTimeInTimezone,
  formatMinutesAsHoursMinutes,
  formatTimeInTimezone,
  getDateYmdInTimezone,
  MEETING_OUTCOMES,
  type WorkforceEmployeeRow,
} from '../lib/workforceEngine';
import {
  buildWorkforceReportCsv,
  generateWorkforceReport,
  WORKFORCE_REPORT_DEFINITIONS,
  WORKFORCE_REPORT_DISCLAIMER,
} from '../lib/workforceReporting';
import type { WorkforceDataBundle } from '../services/workforceService';
import type {
  AttendanceStatus,
  Company,
  CompanyMember,
  EmployeeWorkType,
  FieldMeetingStatus,
  FollowUp,
  Lead,
  MeetingOutcome,
  TenantRole,
  WorkforceActivityStatus,
  WorkforceReportFilters,
  WorkforceReportTypeId,
} from '../types/crm';

interface WorkforceDashboardViewProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  members: CompanyMember[];
  leads: Lead[];
  followUps: FollowUp[];
  bundle: WorkforceDataBundle;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onNavigateToVisits: () => void;
}

type WorkforceTab = 'overview' | 'auth_activity' | 'reports';

const ACTIVITY_STATUS_BADGE: Record<WorkforceActivityStatus, string> = {
  'Not Checked In': 'bg-slate-100 text-slate-600 border-slate-200',
  'Checked In': 'bg-emerald-50 text-emerald-800 border-emerald-200',
  'On Break': 'bg-amber-50 text-amber-800 border-amber-200',
  'In Meeting': 'bg-blue-50 text-blue-800 border-blue-200',
  'Between Meetings': 'bg-indigo-50 text-indigo-800 border-indigo-200',
  'Checked Out': 'bg-slate-100 text-slate-700 border-slate-300',
};

const TIMELINE_CATEGORY_BADGE: Record<string, string> = {
  auth: 'bg-slate-100 text-slate-700 border-slate-200',
  attendance: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  break: 'bg-amber-50 text-amber-800 border-amber-200',
  meeting: 'bg-blue-50 text-blue-800 border-blue-200',
  lead: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  followup: 'bg-teal-50 text-teal-800 border-teal-200',
  correction: 'bg-rose-50 text-rose-800 border-rose-200',
};

function getMonthStartYmd(ymd: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(ymd)) {
    return `${ymd.slice(0, 8)}01`;
  }
  return ymd;
}

export function WorkforceDashboardView({
  company,
  role,
  currentUid,
  members,
  leads,
  followUps,
  bundle,
  loading,
  onRefresh,
  onNavigateToVisits,
}: WorkforceDashboardViewProps) {
  const tz = bundle.settings.timezone || company.timezone || DEFAULT_WORKFORCE_TIMEZONE;
  const todayYmd = useMemo(() => getDateYmdInTimezone(Date.now(), tz), [tz]);

  const [tab, setTab] = useState<WorkforceTab>('overview');
  const [selectedDate, setSelectedDate] = useState<string>(() => todayYmd);
  const [workTypeFilter, setWorkTypeFilter] = useState<'all' | EmployeeWorkType>('all');
  const [teamFilter, setTeamFilter] = useState<string>('all');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [activityFilter, setActivityFilter] = useState<'all' | WorkforceActivityStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Employee Daily Activity Timeline Drawer
  const [selectedTimelineEmployeeUid, setSelectedTimelineEmployeeUid] = useState<string | null>(null);

  // Reports State (11 Reports + 9 Filters)
  const [selectedReportId, setSelectedReportId] = useState<WorkforceReportTypeId>('daily_attendance');
  const [reportFilters, setReportFilters] = useState<WorkforceReportFilters>(() => ({
    dateFrom: getMonthStartYmd(todayYmd),
    dateTo: todayYmd,
    employeeUid: 'all',
    workType: 'all',
    teamId: 'all',
    managerUid: 'all',
    branchName: 'all',
    attendanceStatus: 'all',
    meetingStatus: 'all',
    meetingOutcome: 'all',
  }));

  const managedTeamIds = useMemo(() => {
    return new Set(
      bundle.teams.filter((t) => t.managerUid === currentUid).map((t) => t.id)
    );
  }, [bundle.teams, currentUid]);

  const visibleEmployees = useMemo(
    () => filterEmployeesForRole(role, currentUid, members, managedTeamIds),
    [role, currentUid, members, managedTeamIds]
  );

  const visibleBranches = useMemo(() => {
    const set = new Set<string>(bundle.settings.branches || ['Head Office']);
    for (const m of visibleEmployees) {
      if (m.branchName) set.add(m.branchName);
    }
    return Array.from(set).sort();
  }, [bundle.settings.branches, visibleEmployees]);

  const visibleManagers = useMemo(() => {
    return members.filter(
      (m) => m.status === 'active' && (m.role === 'client_admin' || m.role === 'sales_manager')
    );
  }, [members]);

  const summary = useMemo(
    () =>
      computeWorkforceDashboardSummary({
        employees: visibleEmployees,
        sessions: bundle.sessions,
        breaks: bundle.breaks,
        meetings: bundle.meetings,
        leads,
        followUps,
        activityEvents: bundle.activityEvents,
        settings: bundle.settings,
        holidays: bundle.holidays,
        leaves: bundle.leaves,
        dateYmd: selectedDate,
      }),
    [
      visibleEmployees,
      bundle.sessions,
      bundle.breaks,
      bundle.meetings,
      bundle.activityEvents,
      bundle.settings,
      bundle.holidays,
      bundle.leaves,
      leads,
      followUps,
      selectedDate,
    ]
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return summary.rows.filter((row) => {
      if (workTypeFilter !== 'all' && row.workType !== workTypeFilter) return false;
      if (teamFilter !== 'all' && (row.member.teamId || '') !== teamFilter) return false;
      if (branchFilter !== 'all' && row.branchName !== branchFilter) return false;
      if (activityFilter !== 'all' && row.currentActivityStatus !== activityFilter) return false;
      if (q) {
        const hay = `${row.employeeName} ${row.member.email} ${row.member.employeeCode || ''} ${row.teamName} ${row.branchName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [summary.rows, workTypeFilter, teamFilter, branchFilter, activityFilter, searchQuery]);

  const selectedTimelineRow: WorkforceEmployeeRow | null = useMemo(
    () =>
      selectedTimelineEmployeeUid
        ? summary.rows.find((r) => r.employeeUid === selectedTimelineEmployeeUid) || null
        : null,
    [summary.rows, selectedTimelineEmployeeUid]
  );

  const timelineEntries = useMemo(() => {
    if (!selectedTimelineEmployeeUid) return [];
    return buildEmployeeDailyTimeline({
      employeeUid: selectedTimelineEmployeeUid,
      dateYmd: selectedDate,
      timezone: tz,
      activityEvents: bundle.activityEvents,
      sessions: bundle.sessions,
      breaks: bundle.breaks,
      meetings: bundle.meetings,
      reports: bundle.reports,
      followUps,
      interactions: [],
    });
  }, [
    selectedTimelineEmployeeUid,
    selectedDate,
    tz,
    bundle.activityEvents,
    bundle.sessions,
    bundle.breaks,
    bundle.meetings,
    bundle.reports,
    followUps,
  ]);

  const authActivityLogs = useMemo(() => {
    const visibleUidSet = new Set(visibleEmployees.map((e) => e.uid || e.id));
    return bundle.activityEvents.filter(
      (ev) =>
        visibleUidSet.has(ev.employeeUid) &&
        (ev.eventType === 'crm_login' ||
          ev.eventType === 'crm_logout' ||
          ev.eventType === 'crm_session_activity')
    );
  }, [bundle.activityEvents, visibleEmployees]);

  const generatedReport = useMemo(
    () =>
      generateWorkforceReport({
        reportId: selectedReportId,
        filters: reportFilters,
        members: visibleEmployees,
        sessions: bundle.sessions,
        breaks: bundle.breaks,
        meetings: bundle.meetings,
        reports: bundle.reports,
        leads,
        followUps,
        interactions: [],
        activityEvents: bundle.activityEvents,
        settings: bundle.settings,
        holidays: bundle.holidays,
        leaves: bundle.leaves,
      }),
    [
      selectedReportId,
      reportFilters,
      visibleEmployees,
      bundle.sessions,
      bundle.breaks,
      bundle.meetings,
      bundle.reports,
      bundle.activityEvents,
      bundle.settings,
      bundle.holidays,
      bundle.leaves,
      leads,
      followUps,
    ]
  );

  const handleExportReportCsv = () => {
    const csv = buildWorkforceReportCsv(generatedReport);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${company.id}_${generatedReport.id}_${reportFilters.dateFrom}_to_${reportFilters.dateTo}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const kpiCards: Array<{ label: string; value: string | number; accent?: string }> = [
    { label: 'Total Employees', value: summary.kpis.totalEmployees },
    { label: 'Office Sales', value: summary.kpis.officeEmployees },
    { label: 'Field Sales', value: summary.kpis.fieldEmployees },
    { label: 'Hybrid Sales', value: summary.kpis.hybridEmployees },
    {
      label: 'Checked In',
      value: summary.kpis.checkedInToday,
      accent: 'text-emerald-700',
    },
    { label: 'Checked Out', value: summary.kpis.checkedOutToday },
    {
      label: 'Not Checked In',
      value: summary.kpis.notCheckedIn,
      accent: summary.kpis.notCheckedIn > 0 ? 'text-slate-600' : undefined,
    },
    {
      label: 'Late Arrivals',
      value: summary.kpis.lateArrivals,
      accent: summary.kpis.lateArrivals > 0 ? 'text-amber-700' : undefined,
    },
    { label: 'On Break', value: summary.kpis.onBreak, accent: 'text-amber-700' },
    {
      label: 'In Field Meetings',
      value: summary.kpis.currentlyInMeetings,
      accent: 'text-blue-700',
    },
    { label: 'Meetings Scheduled', value: summary.kpis.meetingsScheduledToday },
    {
      label: 'Meetings Completed',
      value: summary.kpis.meetingsCompletedToday,
      accent: 'text-emerald-700',
    },
    {
      label: 'Awaiting Remarks',
      value: summary.kpis.meetingsAwaitingRemarks,
      accent: summary.kpis.meetingsAwaitingRemarks > 0 ? 'text-amber-800' : undefined,
    },
    {
      label: 'Missed Meetings',
      value: summary.kpis.missedMeetings,
      accent: summary.kpis.missedMeetings > 0 ? 'text-red-700' : undefined,
    },
    {
      label: 'Field Meeting Time',
      value: formatMinutesAsHoursMinutes(summary.kpis.totalFieldMeetingMinutes),
    },
    {
      label: 'Overdue Follow-ups',
      value: summary.kpis.overdueFollowUps,
      accent: summary.kpis.overdueFollowUps > 0 ? 'text-red-700' : undefined,
    },
  ];

  return (
    <div className="space-y-6 pb-20 md:pb-6">
      {/* Header & Sub-Tab Controls */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 print:hidden">
        <div>
          <h2 className="font-display text-lg font-semibold text-[#142A48]">
            Workforce Monitoring &amp; Field Sales Intelligence
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {role === 'client_admin'
              ? `Company-wide view for ${company.name} · Timezone: ${tz}`
              : `Scoped to your direct reports & managed teams · Timezone: ${tz}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-[#F5F7FA]">
            <button
              type="button"
              onClick={() => setTab('overview')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                tab === 'overview'
                  ? 'bg-white text-[#142A48] shadow-xs'
                  : 'text-slate-600 hover:text-[#142A48]'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>Monitoring</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('auth_activity')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                tab === 'auth_activity'
                  ? 'bg-white text-[#142A48] shadow-xs'
                  : 'text-slate-600 hover:text-[#142A48]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Login Activity</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('reports')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                tab === 'reports'
                  ? 'bg-white text-[#142A48] shadow-xs'
                  : 'text-slate-600 hover:text-[#142A48]'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Workforce Reports (11)</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-200 bg-white text-slate-700 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* ====================================================================
          TAB 1: CENTRALIZED MANAGER MONITORING DASHBOARD (16 KPIs + 16-Col Table)
         ==================================================================== */}
      {tab === 'overview' && (
        <>
          {/* Filter Bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-end gap-3 print:hidden">
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Monitoring Date
              </label>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="px-2.5 py-1.5 text-xs font-mono-num border border-slate-300 rounded-lg bg-white"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Work Type</label>
              <select
                value={workTypeFilter}
                onChange={(e) => setWorkTypeFilter(e.target.value as 'all' | EmployeeWorkType)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All Types</option>
                <option value="office_sales">Office Sales</option>
                <option value="field_sales">Field Sales</option>
                <option value="hybrid_sales">Hybrid Sales</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Team</label>
              <select
                value={teamFilter}
                onChange={(e) => setTeamFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All Teams</option>
                {bundle.teams.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Branch</label>
              <select
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All Branches</option>
                {visibleBranches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Activity Status
              </label>
              <select
                value={activityFilter}
                onChange={(e) =>
                  setActivityFilter(e.target.value as 'all' | WorkforceActivityStatus)
                }
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">All Statuses</option>
                <option value="Not Checked In">Not Checked In</option>
                <option value="Checked In">Checked In</option>
                <option value="On Break">On Break</option>
                <option value="In Meeting">In Meeting</option>
                <option value="Between Meetings">Between Meetings</option>
                <option value="Checked Out">Checked Out</option>
              </select>
            </div>
            <div className="flex-1 min-w-[180px]">
              <label className="block text-[11px] font-medium text-slate-600 mb-1">Search</label>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Name, email, or employee ID..."
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <button
              type="button"
              onClick={onNavigateToVisits}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white rounded-lg"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>Manage Field Visits</span>
            </button>
          </div>

          {/* 16 KPI Summary Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            {kpiCards.map((kpi) => (
              <div
                key={kpi.label}
                className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col justify-between"
              >
                <p className="text-[11px] text-slate-500 leading-snug">{kpi.label}</p>
                <p
                  className={`font-mono-num text-lg font-semibold mt-1.5 ${
                    kpi.accent || 'text-[#142A48]'
                  }`}
                >
                  {kpi.value}
                </p>
              </div>
            ))}
          </div>

          {/* Transparency & Non-Surveillance Notice */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-xs text-slate-600 flex items-start gap-2.5">
            <Activity className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
            <p>
              Activity statuses are derived strictly from recorded attendance check-ins, breaks,
              field meetings, and saved CRM updates. Neonage CRM does not claim active work from an
              open browser tab and does not perform keyboard, mouse, or screen monitoring. Click any
              employee row to inspect their chronological daily activity timeline.
            </p>
          </div>

          {/* 16-Column Employee Activity Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#142A48]">
                  Employee Activity Monitor ({filteredRows.length})
                </h3>
                <p className="text-[11px] text-slate-500">
                  Date: <span className="font-mono-num">{selectedDate}</span> · Select any employee
                  to inspect their Daily Activity Timeline
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F5F7FA] border-b border-slate-200 text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                    <th className="py-3 px-4">Employee</th>
                    <th className="py-3 px-3">Work Type</th>
                    <th className="py-3 px-3">Team / Branch</th>
                    <th className="py-3 px-3">Attendance</th>
                    <th className="py-3 px-3">Check-In</th>
                    <th className="py-3 px-3">Check-Out</th>
                    <th className="py-3 px-3 text-right">Break</th>
                    <th className="py-3 px-3 text-right">Net Hours</th>
                    <th className="py-3 px-3">Last Activity</th>
                    <th className="py-3 px-3">Derived Status</th>
                    <th className="py-3 px-3">Active Meeting</th>
                    <th className="py-3 px-3 text-right">Visits Done</th>
                    <th className="py-3 px-3 text-right">Visits Pending</th>
                    <th className="py-3 px-3 text-right">Meeting Time</th>
                    <th className="py-3 px-3 text-right">Leads Updated</th>
                    <th className="py-3 px-4 text-right">F/U Done · Overdue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={16} className="py-8 text-center text-slate-500">
                        No active employees match your selected filters.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row) => {
                      const attMeta = ATTENDANCE_STATUS_META[row.attendanceStatus];
                      const checkInMapUrl = buildGoogleMapsCoordinateUrl(
                        row.todaySession?.checkInLocation?.latitude,
                        row.todaySession?.checkInLocation?.longitude
                      );
                      return (
                        <tr
                          key={row.employeeUid}
                          onClick={() => setSelectedTimelineEmployeeUid(row.employeeUid)}
                          className="hover:bg-slate-50 cursor-pointer transition-colors"
                        >
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium text-[#142A48]">{row.employeeName}</span>
                              {row.requiresReview && (
                                <span
                                  title="Requires Manager Review (GPS exception or attendance flag)"
                                  className="text-amber-600"
                                >
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500">
                              {row.member.employeeCode ? `${row.member.employeeCode} · ` : ''}
                              {row.member.designation || 'Sales'}
                            </p>
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap text-slate-700">
                            {EMPLOYEE_WORK_TYPE_LABELS[row.workType]}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <p className="text-slate-700">{row.teamName}</p>
                            <p className="text-[11px] text-slate-500">{row.branchName}</p>
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded border text-[11px] font-medium ${attMeta.toneClass}`}
                            >
                              {attMeta.label}
                            </span>
                          </td>
                          <td className="py-3 px-3 font-mono-num whitespace-nowrap text-slate-700">
                            <div className="flex items-center gap-1">
                              <span>
                                {row.checkInIso
                                  ? formatTimeInTimezone(
                                      row.todaySession?.checkInAt,
                                      row.checkInIso,
                                      tz
                                    )
                                  : '—'}
                              </span>
                              {checkInMapUrl && (
                                <a
                                  href={checkInMapUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  title="Open check-in coordinates on Google Maps (approximate browser GPS)"
                                  className="text-blue-600 hover:text-blue-800"
                                >
                                  <MapPin className="w-3 h-3" />
                                </a>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-3 font-mono-num whitespace-nowrap text-slate-700">
                            {row.checkOutIso
                              ? formatTimeInTimezone(
                                  row.todaySession?.checkOutAt,
                                  row.checkOutIso,
                                  tz
                                )
                              : row.todaySession?.isActive
                                ? 'Active'
                                : '—'}
                          </td>
                          <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap text-slate-600">
                            {formatMinutesAsHoursMinutes(row.breakMinutes)}
                          </td>
                          <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap font-medium text-[#142A48]">
                            {formatMinutesAsHoursMinutes(row.workingMinutes)}
                          </td>
                          <td className="py-3 px-3 font-mono-num whitespace-nowrap text-slate-600">
                            {row.lastRecordedActivityIso
                              ? formatTimeInTimezone(null, row.lastRecordedActivityIso, tz)
                              : '—'}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded border text-[11px] font-medium ${ACTIVITY_STATUS_BADGE[row.currentActivityStatus]}`}
                            >
                              {row.currentActivityStatus}
                            </span>
                          </td>
                          <td className="py-3 px-3 max-w-[180px] truncate text-slate-700">
                            {row.activeMeetingLabel}
                          </td>
                          <td className="py-3 px-3 text-right font-mono-num text-emerald-700 font-medium">
                            {row.meetingsCompletedCount}
                          </td>
                          <td className="py-3 px-3 text-right font-mono-num text-slate-700">
                            {row.meetingsPendingCount}
                          </td>
                          <td className="py-3 px-3 text-right font-mono-num whitespace-nowrap text-slate-700">
                            {formatMinutesAsHoursMinutes(row.totalMeetingMinutes)}
                          </td>
                          <td className="py-3 px-3 text-right font-mono-num text-slate-700">
                            {row.leadsUpdatedCount}
                          </td>
                          <td className="py-3 px-4 text-right font-mono-num whitespace-nowrap">
                            <span className="text-emerald-700 font-medium">
                              {row.followUpsCompletedCount}
                            </span>
                            <span className="text-slate-300 mx-1">/</span>
                            <span
                              className={
                                row.overdueFollowUpsCount > 0
                                  ? 'text-red-700 font-semibold'
                                  : 'text-slate-500'
                              }
                            >
                              {row.overdueFollowUpsCount}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* ====================================================================
          TAB 2: SEPARATE AUTHENTICATION & LOGIN ACTIVITY HISTORY (SECTION 3)
         ==================================================================== */}
      {tab === 'auth_activity' && (
        <div className="space-y-4">
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 text-xs text-blue-950 space-y-1">
            <p className="font-semibold">
              Security &amp; Login Activity Log (Separate from Attendance)
            </p>
            <p className="text-blue-900">
              Logging in or out of Neonage CRM does not start or end work attendance. Passwords,
              session tokens, and OAuth secrets are never stored in activity logs. An open CRM
              session is never treated as proof that an employee is actively working.
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                Recorded Authentication Events ({authActivityLogs.length})
              </h3>
              <span className="text-[11px] text-slate-500">
                Append-only · Scoped to authorized team
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F5F7FA] border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                    <th className="py-3 px-4">Timestamp ({tz})</th>
                    <th className="py-3 px-4">Employee</th>
                    <th className="py-3 px-4">Event</th>
                    <th className="py-3 px-4">Session Status</th>
                    <th className="py-3 px-4">Token Expiry (Where Available)</th>
                    <th className="py-3 px-4">Recorded Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {authActivityLogs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        No authentication login or logout events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    authActivityLogs.slice(0, 150).map((ev) => (
                      <tr key={ev.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono-num text-slate-600 whitespace-nowrap">
                          {formatDateTimeInTimezone(ev.createdAt, undefined, tz)}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-[#142A48] whitespace-nowrap">
                          {ev.employeeName}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-medium text-slate-700">
                            {ev.eventType === 'crm_login'
                              ? 'CRM Login'
                              : ev.eventType === 'crm_logout'
                                ? 'Explicit Logout'
                                : 'Recorded Activity'}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap capitalize text-slate-700">
                          {ev.sessionStatus ? ev.sessionStatus.replace(/_/g, ' ') : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-mono-num text-slate-600 whitespace-nowrap">
                          {ev.sessionExpiresAtIso
                            ? formatDateTimeInTimezone(null, ev.sessionExpiresAtIso, tz)
                            : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">{ev.summary}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          TAB 3: 11 WORKFORCE REPORTS + 9 FILTERS + FORMULA-SAFE CSV / PRINT
         ==================================================================== */}
      {tab === 'reports' && (
        <div className="space-y-5">
          {/* Report Selector Grid */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 print:hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-slate-500" />
                <h3 className="font-display text-sm font-semibold text-[#142A48]">
                  Select Workforce Report ({WORKFORCE_REPORT_DEFINITIONS.length} Reports)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportReportCsv}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 bg-white text-[#142A48] rounded-lg hover:bg-slate-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Branded Report</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {WORKFORCE_REPORT_DEFINITIONS.map((def) => {
                const active = def.id === selectedReportId;
                return (
                  <button
                    key={def.id}
                    type="button"
                    onClick={() => setSelectedReportId(def.id)}
                    className={`text-left p-3 rounded-lg border transition-colors ${
                      active
                        ? 'border-[#142A48] bg-[#142A48]/5'
                        : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <p className="text-xs font-semibold text-[#142A48]">{def.title}</p>
                    <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{def.subtitle}</p>
                  </button>
                );
              })}
            </div>

            {/* 9 Filter Controls */}
            <div className="pt-4 border-t border-slate-200 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
                <Filter className="w-3.5 h-3.5" />
                <span>Report Filters</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">From Date</label>
                  <input
                    type="date"
                    value={reportFilters.dateFrom}
                    onChange={(e) =>
                      setReportFilters((f) => ({ ...f, dateFrom: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">To Date</label>
                  <input
                    type="date"
                    value={reportFilters.dateTo}
                    onChange={(e) =>
                      setReportFilters((f) => ({ ...f, dateTo: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Employee</label>
                  <select
                    value={reportFilters.employeeUid}
                    onChange={(e) =>
                      setReportFilters((f) => ({ ...f, employeeUid: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All Visible Employees</option>
                    {visibleEmployees.map((m) => (
                      <option key={m.uid || m.id} value={m.uid || m.id}>
                        {m.displayName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Work Type</label>
                  <select
                    value={reportFilters.workType}
                    onChange={(e) =>
                      setReportFilters((f) => ({
                        ...f,
                        workType: e.target.value as 'all' | EmployeeWorkType,
                      }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All Types</option>
                    <option value="office_sales">Office Sales</option>
                    <option value="field_sales">Field Sales</option>
                    <option value="hybrid_sales">Hybrid Sales</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Team</label>
                  <select
                    value={reportFilters.teamId}
                    onChange={(e) =>
                      setReportFilters((f) => ({ ...f, teamId: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All Teams</option>
                    {bundle.teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Manager</label>
                  <select
                    value={reportFilters.managerUid}
                    onChange={(e) =>
                      setReportFilters((f) => ({ ...f, managerUid: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All Managers</option>
                    {visibleManagers.map((m) => (
                      <option key={m.uid || m.id} value={m.uid || m.id}>
                        {m.displayName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Branch</label>
                  <select
                    value={reportFilters.branchName}
                    onChange={(e) =>
                      setReportFilters((f) => ({ ...f, branchName: e.target.value }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All Branches</option>
                    {visibleBranches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">
                    Attendance Status
                  </label>
                  <select
                    value={reportFilters.attendanceStatus}
                    onChange={(e) =>
                      setReportFilters((f) => ({
                        ...f,
                        attendanceStatus: e.target.value as 'all' | AttendanceStatus,
                      }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All Attendance Statuses</option>
                    {(Object.keys(ATTENDANCE_STATUS_META) as AttendanceStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {ATTENDANCE_STATUS_META[st].label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Meeting Status</label>
                  <select
                    value={reportFilters.meetingStatus}
                    onChange={(e) =>
                      setReportFilters((f) => ({
                        ...f,
                        meetingStatus: e.target.value as 'all' | FieldMeetingStatus,
                      }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All Meeting Statuses</option>
                    {(Object.keys(FIELD_MEETING_STATUS_META) as FieldMeetingStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {FIELD_MEETING_STATUS_META[st].label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-1">Meeting Outcome</label>
                  <select
                    value={reportFilters.meetingOutcome}
                    onChange={(e) =>
                      setReportFilters((f) => ({
                        ...f,
                        meetingOutcome: e.target.value as 'all' | MeetingOutcome,
                      }))
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="all">All Outcomes</option>
                    {MEETING_OUTCOMES.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>

          {/* Printable Branded Report Output */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-6 border-b border-slate-200 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                    {company.name} · Workforce Report
                  </p>
                  <h3 className="font-display text-lg font-semibold text-[#142A48] mt-0.5">
                    {generatedReport.title}
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">{generatedReport.subtitle}</p>
                </div>
                <div className="text-right text-xs text-slate-500 font-mono-num">
                  <p>
                    Range: {reportFilters.dateFrom} to {reportFilters.dateTo}
                  </p>
                  <p>Timezone: {tz}</p>
                </div>
              </div>

              <div className="flex flex-wrap gap-3 pt-1">
                {generatedReport.summaryMetrics.map((m) => (
                  <div
                    key={m.label}
                    className="px-3.5 py-2 rounded-lg bg-[#F5F7FA] border border-slate-200"
                  >
                    <p className="text-[11px] text-slate-500">{m.label}</p>
                    <p className="font-mono-num text-sm font-semibold text-[#142A48]">{m.value}</p>
                  </div>
                ))}
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 space-y-1">
                <p>
                  <strong>Calculation Basis:</strong> {generatedReport.calculationDefinition}
                </p>
                <p className="text-slate-500">{WORKFORCE_REPORT_DISCLAIMER}</p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-[#F5F7FA] border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                    {generatedReport.columns.map((col) => (
                      <th key={col} className="py-3 px-4 whitespace-nowrap">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {generatedReport.rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={generatedReport.columns.length}
                        className="py-8 text-center text-slate-500"
                      >
                        No recorded records found for the selected filters.
                      </td>
                    </tr>
                  ) : (
                    generatedReport.rows.map((r, idx) => (
                      <tr key={idx} className="hover:bg-slate-50">
                        {r.map((cell, cIdx) => (
                          <td
                            key={cIdx}
                            className={`py-2.5 px-4 ${
                              typeof cell === 'number' ? 'font-mono-num text-right' : 'text-slate-700'
                            }`}
                          >
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          EMPLOYEE DAILY ACTIVITY TIMELINE DRAWER (SECTION 11)
         ==================================================================== */}
      {selectedTimelineRow && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 print:hidden">
          <div className="w-full max-w-2xl bg-white h-full overflow-y-auto shadow-2xl flex flex-col">
            <div className="p-6 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-slate-500">
                  Employee Daily Activity Timeline ·{' '}
                  <span className="font-mono-num">{selectedDate}</span>
                </p>
                <h3 className="font-display text-xl font-semibold text-[#142A48] mt-0.5">
                  {selectedTimelineRow.employeeName}
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  {EMPLOYEE_WORK_TYPE_LABELS[selectedTimelineRow.workType]} ·{' '}
                  {selectedTimelineRow.teamName} · {selectedTimelineRow.branchName}
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2 text-[11px]">
                  <span
                    className={`px-2 py-0.5 rounded border font-medium ${ATTENDANCE_STATUS_META[selectedTimelineRow.attendanceStatus].toneClass}`}
                  >
                    {ATTENDANCE_STATUS_META[selectedTimelineRow.attendanceStatus].label}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded border font-medium ${ACTIVITY_STATUS_BADGE[selectedTimelineRow.currentActivityStatus]}`}
                  >
                    {selectedTimelineRow.currentActivityStatus}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono-num text-slate-700">
                    Net: {formatMinutesAsHoursMinutes(selectedTimelineRow.workingMinutes)}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-mono-num text-slate-700">
                    Break: {formatMinutesAsHoursMinutes(selectedTimelineRow.breakMinutes)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTimelineEmployeeUid(null)}
                aria-label="Close daily activity timeline"
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 flex-1">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                Chronological log of recorded attendance, break, field visit, CRM interaction,
                follow-up, and authentication events for {selectedDate} ({tz}). Location links open
                captured coordinates directly in Google Maps without paid Maps APIs.
              </div>

              {timelineEntries.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  No recorded activity events found for {selectedTimelineRow.employeeName} on{' '}
                  {selectedDate}.
                </div>
              ) : (
                <ol className="relative border-l border-slate-200 ml-3 space-y-4">
                  {timelineEntries.map((entry) => {
                    const mapUrl = buildGoogleMapsCoordinateUrl(
                      entry.locationLat,
                      entry.locationLng
                    );
                    return (
                      <li key={entry.id} className="ml-5">
                        <span className="absolute -left-2 flex h-4 w-4 items-center justify-center rounded-full bg-white border-2 border-[#142A48]" />
                        <div className="bg-white border border-slate-200 rounded-lg p-3.5 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-semibold uppercase ${
                                  TIMELINE_CATEGORY_BADGE[entry.category] ||
                                  'bg-slate-100 text-slate-700 border-slate-200'
                                }`}
                              >
                                {entry.category}
                              </span>
                              <span className="text-xs font-semibold text-[#142A48]">
                                {entry.title}
                              </span>
                            </div>
                            <span className="inline-flex items-center gap-1 font-mono-num text-[11px] text-slate-500">
                              <Clock className="w-3 h-3" />
                              {formatTimeInTimezone(entry.timestampMs, entry.timestampIso, tz)}
                            </span>
                          </div>
                          {entry.detail && (
                            <p className="text-xs text-slate-600 leading-relaxed">{entry.detail}</p>
                          )}
                          <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px]">
                            {entry.leadName && (
                              <span className="text-slate-500">
                                Lead: <strong className="text-slate-700">{entry.leadName}</strong>
                              </span>
                            )}
                            {mapUrl ? (
                              <a
                                href={mapUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-blue-700 font-medium hover:underline"
                              >
                                <MapPin className="w-3 h-3" />
                                <span>
                                  View Location
                                  {entry.locationAccuracyMeters
                                    ? ` (±${entry.locationAccuracyMeters}m)`
                                    : ''}
                                </span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : entry.locationStatus &&
                              entry.locationStatus !== 'not_required' ? (
                              <span className="text-amber-700">
                                GPS: {entry.locationStatus.replace(/_/g, ' ')}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
