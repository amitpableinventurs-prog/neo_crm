import {
  formatMonthKeyLocal,
  formatYmdLocal,
  resolveDateRange,
  type ResolvedDateRange,
} from './dashboardAnalytics';
import { UNASSIGNED_NAME, UNASSIGNED_UID } from './leadImportExport';
import {
  formatCurrency,
  getConvertedDealValue,
  getExpectedDealValue,
  getFollowUpBucket,
  getLeadTemperature,
  getLeadTimestampMs,
  LEAD_SOURCES,
  LEAD_TEMPERATURE_META,
} from './validation';
import type {
  Company,
  CompanyMember,
  CurrencyCode,
  FollowUp,
  FollowUpType,
  Lead,
  LeadTemperature,
  ReportFilters,
  ReportTypeId,
  TenantRole,
} from '../types/crm';

const TEMPERATURE_CHART_COLORS: Record<LeadTemperature, string> = {
  unclassified: '#64748B',
  cold: '#2563EB',
  warm: '#D97706',
  hot: '#DC2626',
};

const FOLLOWUP_TYPE_LABELS: Record<FollowUpType, string> = {
  call: 'Phone Call',
  whatsapp: 'WhatsApp',
  email: 'Email',
  meeting: 'Meeting',
  demo: 'Demo',
  test_drive: 'Test Drive',
  general_followup: 'General Follow-up',
  proposal: 'Proposal',
  check_in: 'Check-in',
};

function leadCreatedMs(lead: Lead): number {
  return getLeadTimestampMs(lead.createdAt) || getLeadTimestampMs(lead.updatedAt);
}

export const DEFAULT_REPORT_FILTERS: ReportFilters = {
  datePreset: 'last_30_days',
  customFrom: '',
  customTo: '',
  executiveUid: 'all',
  source: 'all',
  campaign: 'all',
  temperature: 'all',
  stage: 'all',
};

export interface ReportDefinition {
  id: ReportTypeId;
  number: number;
  title: string;
  shortTitle: string;
  description: string;
}

export const REPORT_DEFINITIONS: ReadonlyArray<ReportDefinition> = [
  {
    id: 'daily_leads',
    number: 1,
    title: 'Daily Lead Report',
    shortTitle: 'Daily Leads',
    description: 'Day-by-day lead inflows, temperature mix, conversions, lost records, and deal value.',
  },
  {
    id: 'monthly_sales',
    number: 2,
    title: 'Monthly Sales Report',
    shortTitle: 'Monthly Sales',
    description: 'Month-over-month lead generation, conversions, conversion rate, and converted sales value.',
  },
  {
    id: 'employee_performance',
    number: 3,
    title: 'Employee Performance Report',
    shortTitle: 'Employee Perf.',
    description: 'Sales executive accountability across leads, temperature buckets, follow-ups, and conversions.',
  },
  {
    id: 'lead_temperature',
    number: 4,
    title: 'Cold, Warm and Hot Lead Report',
    shortTitle: 'Temperature',
    description: 'Active lead temperature distribution (Unclassified, Cold, Warm, Hot) with expected pipeline value.',
  },
  {
    id: 'lead_source',
    number: 5,
    title: 'Lead Source Report',
    shortTitle: 'Lead Sources',
    description: 'Acquisition channel effectiveness comparing lead volume, win rate, and converted deal value.',
  },
  {
    id: 'followup_productivity',
    number: 6,
    title: 'Follow-up Productivity Report',
    shortTitle: 'Follow-ups',
    description: 'Task completion discipline, overdue counts, and activity channel mix per sales executive.',
  },
  {
    id: 'lost_reasons',
    number: 7,
    title: 'Lost Lead Reason Report',
    shortTitle: 'Lost Reasons',
    description: 'Root-cause breakdown of lost opportunities and lost expected pipeline value.',
  },
  {
    id: 'converted_sales_value',
    number: 8,
    title: 'Converted Sales Value Report',
    shortTitle: 'Converted Value',
    description: 'Itemized converted deals, deal size averages, and booked sales value by executive and source.',
  },
];

export interface ReportKpiCard {
  label: string;
  value: string;
  subtext?: string;
  tone?: 'default' | 'positive' | 'warning' | 'danger';
}

export interface ReportColumn {
  key: string;
  label: string;
  align?: 'left' | 'right';
}

export interface ReportChartPoint {
  label: string;
  primary: number;
  secondary?: number;
  color?: string;
}

export interface GeneratedReport {
  reportId: ReportTypeId;
  title: string;
  subtitle: string;
  periodLabel: string;
  dateRange: ResolvedDateRange;
  generatedAtIso: string;
  generatedAtDisplay: string;
  kpis: ReportKpiCard[];
  columns: ReportColumn[];
  rows: Array<Record<string, string | number>>;
  totalsRow?: Record<string, string | number>;
  chartTitle?: string;
  chartValueFormat?: 'number' | 'currency' | 'percent';
  chartData: ReportChartPoint[];
  disclaimer?: string;
  recordCount: number;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return monthKey;
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

function formatDayShort(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d || m < 1 || m > 12) return ymd;
  return `${String(d).padStart(2, '0')} ${MONTH_NAMES[m - 1]} ${y}`;
}

function toTimestampMs(value: Lead['createdAt'] | FollowUp['createdAt'] | string | null | undefined): number {
  if (!value) return 0;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof value === 'object' && 'toMillis' in value && typeof value.toMillis === 'function') {
    return value.toMillis();
  }
  return 0;
}

function formatPct(numerator: number, denominator: number): string {
  if (denominator <= 0) return '0.0%';
  return `${((numerator / denominator) * 100).toFixed(1)}%`;
}

function pctNum(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number(((numerator / denominator) * 100).toFixed(1));
}

export function sanitizeReportCsvCell(raw: string | number | null | undefined): string {
  const str = String(raw ?? '').replace(/\u0000/g, '');
  const formulaSafe = /^[\s\t\r]*[=+\-@]|^[\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function formatReportGeneratedTimestamp(now: Date, timezone = 'Asia/Kolkata'): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timezone,
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(now);
  } catch {
    return now.toLocaleString('en-IN');
  }
}

export function getReportingPeriodDisplay(range: ResolvedDateRange): string {
  if (range.preset === 'all_time') return 'All Time';
  if (range.fromYmd && range.toYmd) {
    return range.fromYmd === range.toYmd
      ? `${range.label} (${formatDayShort(range.fromYmd)})`
      : `${range.label} (${formatDayShort(range.fromYmd)} – ${formatDayShort(range.toYmd)})`;
  }
  return range.label;
}

export function extractUniqueReportCampaigns(leads: Lead[]): string[] {
  const set = new Set<string>();
  for (const lead of leads) {
    if (lead.isArchived) continue;
    const c = (lead.campaignName || '').trim();
    if (c) set.add(c);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export function filterLeadsForReport(
  leads: Lead[],
  filters: ReportFilters,
  role: TenantRole,
  currentUid: string,
  now = new Date()
): { filteredLeads: Lead[]; dateRange: ResolvedDateRange } {
  const dateRange = resolveDateRange(filters.datePreset, filters.customFrom, filters.customTo, now);

  const filteredLeads = leads.filter((lead) => {
    if (lead.isArchived === true) return false;

    // Enforce strict role scoping for Sales Executives
    if (role === 'sales_executive' && lead.assignedToUid !== currentUid) {
      return false;
    }

    // Executive filter (for admin/manager)
    if (role !== 'sales_executive' && filters.executiveUid !== 'all') {
      if (filters.executiveUid === UNASSIGNED_UID) {
        if (lead.assignedToUid && lead.assignedToUid !== UNASSIGNED_UID) return false;
      } else if (lead.assignedToUid !== filters.executiveUid) {
        return false;
      }
    }

    // Lead source filter
    if (filters.source !== 'all' && lead.source !== filters.source) {
      return false;
    }

    // Campaign filter
    if (filters.campaign !== 'all' && (lead.campaignName || '').trim() !== filters.campaign) {
      return false;
    }

    // Temperature filter
    if (filters.temperature !== 'all' && getLeadTemperature(lead) !== filters.temperature) {
      return false;
    }

    // Sales stage filter
    if (filters.stage !== 'all' && lead.stage !== filters.stage) {
      return false;
    }

    // Date range filter (by createdAt, falling back to updatedAt)
    if (dateRange.startMs !== null || dateRange.endMs !== null) {
      const ts = leadCreatedMs(lead);
      if (dateRange.startMs !== null && ts < dateRange.startMs) return false;
      if (dateRange.endMs !== null && ts > dateRange.endMs) return false;
    }

    return true;
  });

  return { filteredLeads, dateRange };
}

export function filterFollowUpsForReport(
  followUps: FollowUp[],
  allLeads: Lead[],
  filters: ReportFilters,
  role: TenantRole,
  currentUid: string,
  now = new Date()
): { filteredFollowUps: FollowUp[]; dateRange: ResolvedDateRange } {
  const dateRange = resolveDateRange(filters.datePreset, filters.customFrom, filters.customTo, now);
  const leadMap = new Map<string, Lead>();
  for (const lead of allLeads) {
    leadMap.set(lead.id, lead);
  }

  const filteredFollowUps = followUps.filter((task) => {
    if (role === 'sales_executive' && task.assignedToUid !== currentUid) {
      return false;
    }
    if (role !== 'sales_executive' && filters.executiveUid !== 'all') {
      if (task.assignedToUid !== filters.executiveUid) return false;
    }

    const parentLead = leadMap.get(task.leadId);
    if (parentLead?.isArchived === true) return false;

    if (filters.source !== 'all' && parentLead && parentLead.source !== filters.source) return false;
    if (filters.source !== 'all' && !parentLead) return false;

    if (filters.campaign !== 'all') {
      if (!parentLead || (parentLead.campaignName || '').trim() !== filters.campaign) return false;
    }
    if (filters.temperature !== 'all') {
      const temp = parentLead ? getLeadTemperature(parentLead) : task.leadTemperature;
      if (temp !== filters.temperature) return false;
    }
    if (filters.stage !== 'all') {
      if (!parentLead || parentLead.stage !== filters.stage) return false;
    }

    // Date range filter against task dueAt (falling back to createdAt)
    if (dateRange.startMs !== null || dateRange.endMs !== null) {
      const dueMs = task.dueAt ? Date.parse(task.dueAt) : Number.NaN;
      const ts = !Number.isNaN(dueMs) ? dueMs : toTimestampMs(task.createdAt);
      if (dateRange.startMs !== null && ts < dateRange.startMs) return false;
      if (dateRange.endMs !== null && ts > dateRange.endMs) return false;
    }

    return true;
  });

  return { filteredFollowUps, dateRange };
}

export function describeAppliedFilters(
  filters: ReportFilters,
  members: CompanyMember[],
  role: TenantRole
): string {
  const parts: string[] = [];
  if (role === 'sales_executive') {
    parts.push('Scope: My Assigned Records');
  } else if (filters.executiveUid !== 'all') {
    const execName =
      filters.executiveUid === UNASSIGNED_UID
        ? UNASSIGNED_NAME
        : members.find((m) => m.uid === filters.executiveUid)?.displayName || filters.executiveUid;
    parts.push(`Executive: ${execName}`);
  }
  if (filters.source !== 'all') parts.push(`Source: ${filters.source}`);
  if (filters.campaign !== 'all') parts.push(`Campaign: ${filters.campaign}`);
  if (filters.temperature !== 'all') {
    parts.push(`Temperature: ${LEAD_TEMPERATURE_META[filters.temperature].label}`);
  }
  if (filters.stage !== 'all') parts.push(`Stage: ${filters.stage}`);
  return parts.length > 0 ? parts.join(' | ') : 'All Company Records';
}

export function generateReport(params: {
  reportId: ReportTypeId;
  company: Pick<Company, 'name' | 'currency' | 'timezone'>;
  leads: Lead[];
  followUps: FollowUp[];
  members: CompanyMember[];
  filters: ReportFilters;
  role: TenantRole;
  currentUid: string;
  now?: Date;
}): GeneratedReport {
  const now = params.now || new Date();
  const currency: CurrencyCode = params.company.currency || 'INR';
  const timezone = params.company.timezone || 'Asia/Kolkata';
  const def = REPORT_DEFINITIONS.find((d) => d.id === params.reportId) || REPORT_DEFINITIONS[0];

  const { filteredLeads, dateRange } = filterLeadsForReport(
    params.leads,
    params.filters,
    params.role,
    params.currentUid,
    now
  );
  const { filteredFollowUps } = filterFollowUpsForReport(
    params.followUps,
    params.leads,
    params.filters,
    params.role,
    params.currentUid,
    now
  );

  const generatedAtIso = now.toISOString();
  const generatedAtDisplay = formatReportGeneratedTimestamp(now, timezone);
  const periodLabel = getReportingPeriodDisplay(dateRange);
  const fmtMoney = (v: number) => formatCurrency(v, currency);

  switch (params.reportId) {
    // -------------------------------------------------------------------------
    // 1. DAILY LEAD REPORT
    // -------------------------------------------------------------------------
    case 'daily_leads': {
      const byDay = new Map<
        string,
        {
          dateKey: string;
          total: number;
          unclassified: number;
          cold: number;
          warm: number;
          hot: number;
          converted: number;
          lost: number;
          expectedValue: number;
          convertedValue: number;
        }
      >();

      for (const lead of filteredLeads) {
        const ms = leadCreatedMs(lead);
        const key = ms > 0 ? formatYmdLocal(new Date(ms)) : 'Unknown';
        let entry = byDay.get(key);
        if (!entry) {
          entry = {
            dateKey: key,
            total: 0,
            unclassified: 0,
            cold: 0,
            warm: 0,
            hot: 0,
            converted: 0,
            lost: 0,
            expectedValue: 0,
            convertedValue: 0,
          };
          byDay.set(key, entry);
        }
        entry.total += 1;
        if (lead.status === 'won') {
          entry.converted += 1;
          entry.convertedValue += getConvertedDealValue(lead);
        } else if (lead.status === 'lost') {
          entry.lost += 1;
        } else {
          const temp = getLeadTemperature(lead);
          entry[temp] += 1;
          entry.expectedValue += getExpectedDealValue(lead);
        }
      }

      const sorted = Array.from(byDay.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));
      const totalLeads = filteredLeads.length;
      const converted = filteredLeads.filter((l) => l.status === 'won').length;
      const lost = filteredLeads.filter((l) => l.status === 'lost').length;
      const activeHot = filteredLeads.filter(
        (l) => l.status === 'open' && getLeadTemperature(l) === 'hot'
      ).length;
      const totalExpected = sorted.reduce((acc, r) => acc + r.expectedValue, 0);
      const totalConvertedVal = sorted.reduce((acc, r) => acc + r.convertedValue, 0);
      const avgPerDay = sorted.length > 0 ? (totalLeads / sorted.length).toFixed(1) : '0.0';

      return {
        reportId: def.id,
        title: def.title,
        subtitle: def.description,
        periodLabel,
        dateRange,
        generatedAtIso,
        generatedAtDisplay,
        recordCount: totalLeads,
        kpis: [
          { label: 'Total Leads', value: String(totalLeads), subtext: `${avgPerDay} avg / active day` },
          { label: 'Active Hot', value: String(activeHot), tone: activeHot > 0 ? 'danger' : 'default' },
          { label: 'Converted', value: String(converted), subtext: `${formatPct(converted, totalLeads)} rate`, tone: 'positive' },
          { label: 'Open Pipeline', value: fmtMoney(totalExpected), subtext: `Converted: ${fmtMoney(totalConvertedVal)}` },
        ],
        columns: [
          { key: 'date', label: 'Date', align: 'left' },
          { key: 'total', label: 'New Leads', align: 'right' },
          { key: 'unclassified', label: 'Unclassified', align: 'right' },
          { key: 'cold', label: 'Cold', align: 'right' },
          { key: 'warm', label: 'Warm', align: 'right' },
          { key: 'hot', label: 'Hot', align: 'right' },
          { key: 'converted', label: 'Converted', align: 'right' },
          { key: 'lost', label: 'Lost', align: 'right' },
          { key: 'expectedValue', label: 'Open Value', align: 'right' },
          { key: 'convertedValue', label: 'Converted Value', align: 'right' },
        ],
        rows: sorted.map((r) => ({
          date: r.dateKey === 'Unknown' ? 'Unknown' : formatDayShort(r.dateKey),
          total: r.total,
          unclassified: r.unclassified,
          cold: r.cold,
          warm: r.warm,
          hot: r.hot,
          converted: r.converted,
          lost: r.lost,
          expectedValue: fmtMoney(r.expectedValue),
          convertedValue: fmtMoney(r.convertedValue),
        })),
        totalsRow: {
          date: `Total (${sorted.length} day${sorted.length === 1 ? '' : 's'})`,
          total: totalLeads,
          unclassified: sorted.reduce((a, r) => a + r.unclassified, 0),
          cold: sorted.reduce((a, r) => a + r.cold, 0),
          warm: sorted.reduce((a, r) => a + r.warm, 0),
          hot: sorted.reduce((a, r) => a + r.hot, 0),
          converted,
          lost,
          expectedValue: fmtMoney(totalExpected),
          convertedValue: fmtMoney(totalConvertedVal),
        },
        chartTitle: 'Daily Lead Volume Trend (Chronological)',
        chartValueFormat: 'number',
        chartData: [...sorted]
          .reverse()
          .slice(-14)
          .map((r) => ({
            label: r.dateKey.slice(5),
            primary: r.total,
            secondary: r.converted,
          })),
      };
    }

    // -------------------------------------------------------------------------
    // 2. MONTHLY SALES REPORT
    // -------------------------------------------------------------------------
    case 'monthly_sales': {
      const byMonth = new Map<
        string,
        {
          monthKey: string;
          total: number;
          open: number;
          converted: number;
          lost: number;
          openPipeline: number;
          convertedValue: number;
        }
      >();

      for (const lead of filteredLeads) {
        const ms = leadCreatedMs(lead);
        const key = ms > 0 ? formatMonthKeyLocal(new Date(ms)) : 'Unknown';
        let entry = byMonth.get(key);
        if (!entry) {
          entry = {
            monthKey: key,
            total: 0,
            open: 0,
            converted: 0,
            lost: 0,
            openPipeline: 0,
            convertedValue: 0,
          };
          byMonth.set(key, entry);
        }
        entry.total += 1;
        if (lead.status === 'won') {
          entry.converted += 1;
          entry.convertedValue += getConvertedDealValue(lead);
        } else if (lead.status === 'lost') {
          entry.lost += 1;
        } else {
          entry.open += 1;
          entry.openPipeline += getExpectedDealValue(lead);
        }
      }

      const sorted = Array.from(byMonth.values()).sort((a, b) => b.monthKey.localeCompare(a.monthKey));
      const totalLeads = filteredLeads.length;
      const totalConverted = sorted.reduce((a, r) => a + r.converted, 0);
      const totalLost = sorted.reduce((a, r) => a + r.lost, 0);
      const totalOpen = sorted.reduce((a, r) => a + r.open, 0);
      const totalOpenVal = sorted.reduce((a, r) => a + r.openPipeline, 0);
      const totalConvVal = sorted.reduce((a, r) => a + r.convertedValue, 0);
      const avgDeal = totalConverted > 0 ? Math.round(totalConvVal / totalConverted) : 0;

      return {
        reportId: def.id,
        title: def.title,
        subtitle: def.description,
        periodLabel,
        dateRange,
        generatedAtIso,
        generatedAtDisplay,
        recordCount: totalLeads,
        kpis: [
          { label: 'Total Leads', value: String(totalLeads), subtext: `${sorted.length} active month(s)` },
          { label: 'Converted Deals', value: String(totalConverted), subtext: `Win Rate: ${formatPct(totalConverted, totalLeads)}`, tone: 'positive' },
          { label: 'Converted Value', value: fmtMoney(totalConvVal), subtext: `Avg Deal: ${fmtMoney(avgDeal)}`, tone: 'positive' },
          { label: 'Open Pipeline', value: fmtMoney(totalOpenVal), subtext: `${totalOpen} open · ${totalLost} lost` },
        ],
        columns: [
          { key: 'month', label: 'Month', align: 'left' },
          { key: 'total', label: 'Leads', align: 'right' },
          { key: 'open', label: 'Open', align: 'right' },
          { key: 'converted', label: 'Converted', align: 'right' },
          { key: 'lost', label: 'Lost', align: 'right' },
          { key: 'conversionRate', label: 'Conversion %', align: 'right' },
          { key: 'openPipeline', label: 'Open Pipeline', align: 'right' },
          { key: 'convertedValue', label: 'Converted Value', align: 'right' },
          { key: 'avgDeal', label: 'Avg Deal Size', align: 'right' },
        ],
        rows: sorted.map((r) => ({
          month: r.monthKey === 'Unknown' ? 'Unknown' : formatMonthLabel(r.monthKey),
          total: r.total,
          open: r.open,
          converted: r.converted,
          lost: r.lost,
          conversionRate: formatPct(r.converted, r.total),
          openPipeline: fmtMoney(r.openPipeline),
          convertedValue: fmtMoney(r.convertedValue),
          avgDeal: fmtMoney(r.converted > 0 ? Math.round(r.convertedValue / r.converted) : 0),
        })),
        totalsRow: {
          month: 'Total',
          total: totalLeads,
          open: totalOpen,
          converted: totalConverted,
          lost: totalLost,
          conversionRate: formatPct(totalConverted, totalLeads),
          openPipeline: fmtMoney(totalOpenVal),
          convertedValue: fmtMoney(totalConvVal),
          avgDeal: fmtMoney(avgDeal),
        },
        chartTitle: 'Monthly Converted Deal Value',
        chartValueFormat: 'currency',
        chartData: [...sorted]
          .reverse()
          .slice(-12)
          .map((r) => ({
            label: formatMonthLabel(r.monthKey),
            primary: r.convertedValue,
            secondary: r.converted,
          })),
      };
    }

    // -------------------------------------------------------------------------
    // 3. EMPLOYEE PERFORMANCE REPORT
    // -------------------------------------------------------------------------
    case 'employee_performance': {
      const execMap = new Map<
        string,
        {
          uid: string;
          name: string;
          designation: string;
          assigned: number;
          unclassified: number;
          cold: number;
          warm: number;
          hot: number;
          converted: number;
          lost: number;
          pendingFollowUps: number;
          completedFollowUps: number;
          overdueFollowUps: number;
          openPipeline: number;
          convertedValue: number;
        }
      >();

      const scopedMembers =
        params.role === 'sales_executive'
          ? params.members.filter((m) => m.uid === params.currentUid)
          : params.filters.executiveUid !== 'all'
          ? params.members.filter((m) => m.uid === params.filters.executiveUid)
          : params.members;

      for (const m of scopedMembers) {
        if (m.status === 'inactive') continue;
        const key = m.uid || m.id;
        execMap.set(key, {
          uid: key,
          name: m.displayName,
          designation: m.designation || 'Sales Team',
          assigned: 0,
          unclassified: 0,
          cold: 0,
          warm: 0,
          hot: 0,
          converted: 0,
          lost: 0,
          pendingFollowUps: 0,
          completedFollowUps: 0,
          overdueFollowUps: 0,
          openPipeline: 0,
          convertedValue: 0,
        });
      }

      const ensureExec = (uid: string, fallbackName: string) => {
        const key = uid || UNASSIGNED_UID;
        let row = execMap.get(key);
        if (!row) {
          row = {
            uid: key,
            name: key === UNASSIGNED_UID ? UNASSIGNED_NAME : fallbackName || 'Team Member',
            designation: key === UNASSIGNED_UID ? 'Unassigned Pool' : 'Sales Executive',
            assigned: 0,
            unclassified: 0,
            cold: 0,
            warm: 0,
            hot: 0,
            converted: 0,
            lost: 0,
            pendingFollowUps: 0,
            completedFollowUps: 0,
            overdueFollowUps: 0,
            openPipeline: 0,
            convertedValue: 0,
          };
          execMap.set(key, row);
        }
        return row;
      };

      for (const lead of filteredLeads) {
        const row = ensureExec(lead.assignedToUid, lead.assignedToName);
        row.assigned += 1;
        if (lead.status === 'won') {
          row.converted += 1;
          row.convertedValue += getConvertedDealValue(lead);
        } else if (lead.status === 'lost') {
          row.lost += 1;
        } else {
          const temp = getLeadTemperature(lead);
          row[temp] += 1;
          row.openPipeline += getExpectedDealValue(lead);
        }
      }

      for (const task of filteredFollowUps) {
        const row = ensureExec(task.assignedToUid, task.assignedToName);
        if (task.status === 'completed') {
          row.completedFollowUps += 1;
        } else if (task.status === 'pending') {
          row.pendingFollowUps += 1;
          if (getFollowUpBucket(task.dueAt, now) === 'overdue') {
            row.overdueFollowUps += 1;
          }
        }
      }

      const rowsData = Array.from(execMap.values()).sort(
        (a, b) => b.convertedValue - a.convertedValue || b.converted - a.converted || b.assigned - a.assigned
      );

      const totalAssigned = rowsData.reduce((a, r) => a + r.assigned, 0);
      const totalConverted = rowsData.reduce((a, r) => a + r.converted, 0);
      const totalConvertedVal = rowsData.reduce((a, r) => a + r.convertedValue, 0);
      const totalCompletedFu = rowsData.reduce((a, r) => a + r.completedFollowUps, 0);
      const totalOverdueFu = rowsData.reduce((a, r) => a + r.overdueFollowUps, 0);

      return {
        reportId: def.id,
        title: def.title,
        subtitle: def.description,
        periodLabel,
        dateRange,
        generatedAtIso,
        generatedAtDisplay,
        recordCount: totalAssigned,
        kpis: [
          { label: 'Active Executives', value: String(rowsData.length) },
          { label: 'Total Assigned Leads', value: String(totalAssigned) },
          { label: 'Converted Sales', value: fmtMoney(totalConvertedVal), subtext: `${totalConverted} deals (${formatPct(totalConverted, totalAssigned)})`, tone: 'positive' },
          { label: 'Follow-ups Completed', value: String(totalCompletedFu), subtext: `${totalOverdueFu} overdue pending`, tone: totalOverdueFu > 0 ? 'warning' : 'default' },
        ],
        columns: [
          { key: 'executive', label: 'Sales Executive', align: 'left' },
          { key: 'assigned', label: 'Assigned', align: 'right' },
          { key: 'unclassified', label: 'Unclass.', align: 'right' },
          { key: 'cold', label: 'Cold', align: 'right' },
          { key: 'warm', label: 'Warm', align: 'right' },
          { key: 'hot', label: 'Hot', align: 'right' },
          { key: 'converted', label: 'Won', align: 'right' },
          { key: 'lost', label: 'Lost', align: 'right' },
          { key: 'conversionRate', label: 'Conv. %', align: 'right' },
          { key: 'followUps', label: 'Done / Overdue', align: 'right' },
          { key: 'convertedValue', label: 'Converted Value', align: 'right' },
        ],
        rows: rowsData.map((r) => ({
          executive: r.name,
          assigned: r.assigned,
          unclassified: r.unclassified,
          cold: r.cold,
          warm: r.warm,
          hot: r.hot,
          converted: r.converted,
          lost: r.lost,
          conversionRate: formatPct(r.converted, r.assigned),
          followUps: `${r.completedFollowUps} / ${r.overdueFollowUps}`,
          convertedValue: fmtMoney(r.convertedValue),
        })),
        totalsRow: {
          executive: 'Team Total',
          assigned: totalAssigned,
          unclassified: rowsData.reduce((a, r) => a + r.unclassified, 0),
          cold: rowsData.reduce((a, r) => a + r.cold, 0),
          warm: rowsData.reduce((a, r) => a + r.warm, 0),
          hot: rowsData.reduce((a, r) => a + r.hot, 0),
          converted: totalConverted,
          lost: rowsData.reduce((a, r) => a + r.lost, 0),
          conversionRate: formatPct(totalConverted, totalAssigned),
          followUps: `${totalCompletedFu} / ${totalOverdueFu}`,
          convertedValue: fmtMoney(totalConvertedVal),
        },
        chartTitle: 'Executive-wise Converted Deal Value',
        chartValueFormat: 'currency',
        chartData: rowsData.slice(0, 8).map((r) => ({
          label: r.name.split(' ')[0],
          primary: r.convertedValue,
          secondary: r.converted,
        })),
      };
    }

    // -------------------------------------------------------------------------
    // 4. COLD, WARM AND HOT LEAD REPORT
    // -------------------------------------------------------------------------
    case 'lead_temperature': {
      const temps: LeadTemperature[] = ['hot', 'warm', 'cold', 'unclassified'];
      const openLeads = filteredLeads.filter((l) => l.status === 'open');
      const totalOpen = openLeads.length;
      const totalConverted = filteredLeads.filter((l) => l.status === 'won').length;
      const totalLost = filteredLeads.filter((l) => l.status === 'lost').length;

      const buckets = temps.map((temp) => {
        const subset = openLeads.filter((l) => getLeadTemperature(l) === temp);
        const expectedValue = subset.reduce((a, l) => a + getExpectedDealValue(l), 0);
        const overdue = subset.filter((l) => getFollowUpBucket(l.nextFollowUpAt, now) === 'overdue').length;
        const dueToday = subset.filter((l) => getFollowUpBucket(l.nextFollowUpAt, now) === 'due_today').length;
        return {
          temp,
          label: LEAD_TEMPERATURE_META[temp].label,
          description: LEAD_TEMPERATURE_META[temp].description,
          count: subset.length,
          share: formatPct(subset.length, totalOpen),
          shareNum: pctNum(subset.length, totalOpen),
          expectedValue,
          avgValue: subset.length > 0 ? Math.round(expectedValue / subset.length) : 0,
          dueToday,
          overdue,
          color: TEMPERATURE_CHART_COLORS[temp],
        };
      });

      const totalOpenValue = buckets.reduce((a, b) => a + b.expectedValue, 0);
      const hotBucket = buckets.find((b) => b.temp === 'hot')!;
      const warmBucket = buckets.find((b) => b.temp === 'warm')!;
      const coldBucket = buckets.find((b) => b.temp === 'cold')!;

      return {
        reportId: def.id,
        title: def.title,
        subtitle: def.description,
        periodLabel,
        dateRange,
        generatedAtIso,
        generatedAtDisplay,
        recordCount: totalOpen,
        disclaimer: `Active temperature counts exclude ${totalConverted} converted and ${totalLost} lost lead(s) in this period so intent metrics reflect live open pipeline only.`,
        kpis: [
          { label: 'Active Open Leads', value: String(totalOpen), subtext: `Pipeline: ${fmtMoney(totalOpenValue)}` },
          { label: 'Hot Leads', value: String(hotBucket.count), subtext: `${hotBucket.share} · ${hotBucket.overdue} overdue`, tone: 'danger' },
          { label: 'Warm Leads', value: String(warmBucket.count), subtext: `${warmBucket.share} · ${fmtMoney(warmBucket.expectedValue)}`, tone: 'warning' },
          { label: 'Cold Leads', value: String(coldBucket.count), subtext: `${coldBucket.share} · ${fmtMoney(coldBucket.expectedValue)}` },
        ],
        columns: [
          { key: 'temperature', label: 'Lead Temperature', align: 'left' },
          { key: 'definition', label: 'Intent Classification', align: 'left' },
          { key: 'count', label: 'Active Leads', align: 'right' },
          { key: 'share', label: 'Share %', align: 'right' },
          { key: 'dueToday', label: 'Due Today', align: 'right' },
          { key: 'overdue', label: 'Overdue', align: 'right' },
          { key: 'expectedValue', label: 'Expected Pipeline', align: 'right' },
          { key: 'avgValue', label: 'Avg Deal Value', align: 'right' },
        ],
        rows: buckets.map((b) => ({
          temperature: b.label,
          definition: b.description,
          count: b.count,
          share: b.share,
          dueToday: b.dueToday,
          overdue: b.overdue,
          expectedValue: fmtMoney(b.expectedValue),
          avgValue: fmtMoney(b.avgValue),
        })),
        totalsRow: {
          temperature: 'Total Active Pipeline',
          definition: 'Excludes converted & lost',
          count: totalOpen,
          share: totalOpen > 0 ? '100.0%' : '0.0%',
          dueToday: buckets.reduce((a, b) => a + b.dueToday, 0),
          overdue: buckets.reduce((a, b) => a + b.overdue, 0),
          expectedValue: fmtMoney(totalOpenValue),
          avgValue: fmtMoney(totalOpen > 0 ? Math.round(totalOpenValue / totalOpen) : 0),
        },
        chartTitle: 'Active Lead Distribution by Temperature',
        chartValueFormat: 'number',
        chartData: buckets.map((b) => ({
          label: b.label,
          primary: b.count,
          color: b.color,
        })),
      };
    }

    // -------------------------------------------------------------------------
    // 5. LEAD SOURCE REPORT
    // -------------------------------------------------------------------------
    case 'lead_source': {
      const sourceMap = new Map<
        string,
        {
          source: string;
          total: number;
          hot: number;
          warm: number;
          cold: number;
          converted: number;
          lost: number;
          openPipeline: number;
          convertedValue: number;
        }
      >();

      for (const s of LEAD_SOURCES) {
        sourceMap.set(s, {
          source: s,
          total: 0,
          hot: 0,
          warm: 0,
          cold: 0,
          converted: 0,
          lost: 0,
          openPipeline: 0,
          convertedValue: 0,
        });
      }

      for (const lead of filteredLeads) {
        const key = lead.source || 'Other';
        let row = sourceMap.get(key);
        if (!row) {
          row = {
            source: key,
            total: 0,
            hot: 0,
            warm: 0,
            cold: 0,
            converted: 0,
            lost: 0,
            openPipeline: 0,
            convertedValue: 0,
          };
          sourceMap.set(key, row);
        }
        row.total += 1;
        if (lead.status === 'won') {
          row.converted += 1;
          row.convertedValue += getConvertedDealValue(lead);
        } else if (lead.status === 'lost') {
          row.lost += 1;
        } else {
          const t = getLeadTemperature(lead);
          if (t === 'hot') row.hot += 1;
          if (t === 'warm') row.warm += 1;
          if (t === 'cold') row.cold += 1;
          row.openPipeline += getExpectedDealValue(lead);
        }
      }

      const activeSources = Array.from(sourceMap.values())
        .filter((r) => r.total > 0)
        .sort((a, b) => b.total - a.total || b.convertedValue - a.convertedValue);

      const totalLeads = filteredLeads.length;
      const totalConverted = activeSources.reduce((a, r) => a + r.converted, 0);
      const totalConvVal = activeSources.reduce((a, r) => a + r.convertedValue, 0);
      const topSource = activeSources[0];

      return {
        reportId: def.id,
        title: def.title,
        subtitle: def.description,
        periodLabel,
        dateRange,
        generatedAtIso,
        generatedAtDisplay,
        recordCount: totalLeads,
        kpis: [
          { label: 'Active Channels', value: String(activeSources.length) },
          { label: 'Top Volume Source', value: topSource ? topSource.source : '—', subtext: topSource ? `${topSource.total} leads (${formatPct(topSource.total, totalLeads)})` : 'No leads' },
          { label: 'Total Conversions', value: String(totalConverted), subtext: `Overall rate: ${formatPct(totalConverted, totalLeads)}`, tone: 'positive' },
          { label: 'Converted Value', value: fmtMoney(totalConvVal), tone: 'positive' },
        ],
        columns: [
          { key: 'source', label: 'Lead Source', align: 'left' },
          { key: 'total', label: 'Leads', align: 'right' },
          { key: 'share', label: 'Share %', align: 'right' },
          { key: 'hot', label: 'Active Hot', align: 'right' },
          { key: 'warm', label: 'Active Warm', align: 'right' },
          { key: 'converted', label: 'Converted', align: 'right' },
          { key: 'lost', label: 'Lost', align: 'right' },
          { key: 'conversionRate', label: 'Conv. %', align: 'right' },
          { key: 'openPipeline', label: 'Open Pipeline', align: 'right' },
          { key: 'convertedValue', label: 'Converted Value', align: 'right' },
        ],
        rows: activeSources.map((r) => ({
          source: r.source,
          total: r.total,
          share: formatPct(r.total, totalLeads),
          hot: r.hot,
          warm: r.warm,
          converted: r.converted,
          lost: r.lost,
          conversionRate: formatPct(r.converted, r.total),
          openPipeline: fmtMoney(r.openPipeline),
          convertedValue: fmtMoney(r.convertedValue),
        })),
        totalsRow: {
          source: 'All Sources Total',
          total: totalLeads,
          share: totalLeads > 0 ? '100.0%' : '0.0%',
          hot: activeSources.reduce((a, r) => a + r.hot, 0),
          warm: activeSources.reduce((a, r) => a + r.warm, 0),
          converted: totalConverted,
          lost: activeSources.reduce((a, r) => a + r.lost, 0),
          conversionRate: formatPct(totalConverted, totalLeads),
          openPipeline: fmtMoney(activeSources.reduce((a, r) => a + r.openPipeline, 0)),
          convertedValue: fmtMoney(totalConvVal),
        },
        chartTitle: 'Leads Acquired by Source',
        chartValueFormat: 'number',
        chartData: activeSources.map((r) => ({
          label: r.source,
          primary: r.total,
          secondary: r.converted,
        })),
      };
    }

    // -------------------------------------------------------------------------
    // 6. FOLLOW-UP PRODUCTIVITY REPORT
    // -------------------------------------------------------------------------
    case 'followup_productivity': {
      const execMap = new Map<
        string,
        {
          uid: string;
          name: string;
          total: number;
          completed: number;
          dueToday: number;
          upcoming: number;
          overdue: number;
          cancelled: number;
          highPriority: number;
          topChannelCounts: Partial<Record<FollowUpType, number>>;
        }
      >();

      const scopedMembers =
        params.role === 'sales_executive'
          ? params.members.filter((m) => m.uid === params.currentUid)
          : params.filters.executiveUid !== 'all'
          ? params.members.filter((m) => m.uid === params.filters.executiveUid)
          : params.members;

      for (const m of scopedMembers) {
        if (m.status === 'inactive') continue;
        execMap.set(m.uid || m.id, {
          uid: m.uid || m.id,
          name: m.displayName,
          total: 0,
          completed: 0,
          dueToday: 0,
          upcoming: 0,
          overdue: 0,
          cancelled: 0,
          highPriority: 0,
          topChannelCounts: {},
        });
      }

      const typeCounts = new Map<string, number>();

      for (const task of filteredFollowUps) {
        const key = task.assignedToUid || UNASSIGNED_UID;
        let row = execMap.get(key);
        if (!row) {
          row = {
            uid: key,
            name: task.assignedToName || UNASSIGNED_NAME,
            total: 0,
            completed: 0,
            dueToday: 0,
            upcoming: 0,
            overdue: 0,
            cancelled: 0,
            highPriority: 0,
            topChannelCounts: {},
          };
          execMap.set(key, row);
        }

        row.total += 1;
        if (task.priority === 'high') row.highPriority += 1;
        const typeLabel = FOLLOWUP_TYPE_LABELS[task.type] || task.type;
        typeCounts.set(typeLabel, (typeCounts.get(typeLabel) || 0) + 1);
        row.topChannelCounts[task.type] = (row.topChannelCounts[task.type] || 0) + 1;

        if (task.status === 'completed') {
          row.completed += 1;
        } else if (task.status === 'cancelled') {
          row.cancelled += 1;
        } else {
          const bucket = getFollowUpBucket(task.dueAt, now);
          if (bucket === 'overdue') row.overdue += 1;
          else if (bucket === 'due_today') row.dueToday += 1;
          else row.upcoming += 1;
        }
      }

      const rowsData = Array.from(execMap.values()).sort(
        (a, b) => b.completed - a.completed || b.total - a.total
      );

      const totalTasks = filteredFollowUps.length;
      const totalCompleted = rowsData.reduce((a, r) => a + r.completed, 0);
      const totalOverdue = rowsData.reduce((a, r) => a + r.overdue, 0);
      const totalDueToday = rowsData.reduce((a, r) => a + r.dueToday, 0);
      const totalUpcoming = rowsData.reduce((a, r) => a + r.upcoming, 0);
      const totalCancelled = rowsData.reduce((a, r) => a + r.cancelled, 0);

      const getTopChannel = (counts: Partial<Record<FollowUpType, number>>): string => {
        const entries = Object.entries(counts) as Array<[FollowUpType, number]>;
        if (entries.length === 0) return '—';
        entries.sort((a, b) => b[1] - a[1]);
        return FOLLOWUP_TYPE_LABELS[entries[0][0]] || entries[0][0];
      };

      return {
        reportId: def.id,
        title: def.title,
        subtitle: def.description,
        periodLabel,
        dateRange,
        generatedAtIso,
        generatedAtDisplay,
        recordCount: totalTasks,
        kpis: [
          { label: 'Total Follow-up Tasks', value: String(totalTasks), subtext: `${totalDueToday} due today` },
          { label: 'Completed', value: String(totalCompleted), subtext: `Completion Rate: ${formatPct(totalCompleted, totalTasks - totalCancelled)}`, tone: 'positive' },
          { label: 'Overdue Pending', value: String(totalOverdue), tone: totalOverdue > 0 ? 'danger' : 'default' },
          { label: 'Upcoming Scheduled', value: String(totalUpcoming), subtext: `${totalCancelled} cancelled` },
        ],
        columns: [
          { key: 'executive', label: 'Sales Executive', align: 'left' },
          { key: 'total', label: 'Total Tasks', align: 'right' },
          { key: 'completed', label: 'Completed', align: 'right' },
          { key: 'dueToday', label: 'Today', align: 'right' },
          { key: 'upcoming', label: 'Upcoming', align: 'right' },
          { key: 'overdue', label: 'Overdue', align: 'right' },
          { key: 'cancelled', label: 'Cancelled', align: 'right' },
          { key: 'completionRate', label: 'Completion %', align: 'right' },
          { key: 'primaryChannel', label: 'Top Channel', align: 'left' },
        ],
        rows: rowsData.map((r) => ({
          executive: r.name,
          total: r.total,
          completed: r.completed,
          dueToday: r.dueToday,
          upcoming: r.upcoming,
          overdue: r.overdue,
          cancelled: r.cancelled,
          completionRate: formatPct(r.completed, Math.max(0, r.total - r.cancelled)),
          primaryChannel: getTopChannel(r.topChannelCounts),
        })),
        totalsRow: {
          executive: 'Team Total',
          total: totalTasks,
          completed: totalCompleted,
          dueToday: totalDueToday,
          upcoming: totalUpcoming,
          overdue: totalOverdue,
          cancelled: totalCancelled,
          completionRate: formatPct(totalCompleted, Math.max(0, totalTasks - totalCancelled)),
          primaryChannel: 'All Types',
        },
        chartTitle: 'Follow-up Volume by Activity Type',
        chartValueFormat: 'number',
        chartData: Array.from(typeCounts.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([label, primary]) => ({ label, primary })),
      };
    }

    // -------------------------------------------------------------------------
    // 7. LOST LEAD REASON REPORT
    // -------------------------------------------------------------------------
    case 'lost_reasons': {
      const lostLeads = filteredLeads.filter((l) => l.status === 'lost');
      const reasonMap = new Map<
        string,
        {
          reason: string;
          count: number;
          lostValue: number;
          topSourceCounts: Map<string, number>;
        }
      >();

      for (const lead of lostLeads) {
        const normalized = (lead.lostReason || '').trim() || 'Unspecified Reason';
        let entry = reasonMap.get(normalized);
        if (!entry) {
          entry = {
            reason: normalized,
            count: 0,
            lostValue: 0,
            topSourceCounts: new Map(),
          };
          reasonMap.set(normalized, entry);
        }
        entry.count += 1;
        entry.lostValue += getExpectedDealValue(lead);
        entry.topSourceCounts.set(lead.source, (entry.topSourceCounts.get(lead.source) || 0) + 1);
      }

      const sorted = Array.from(reasonMap.values()).sort(
        (a, b) => b.count - a.count || b.lostValue - a.lostValue
      );

      const totalLost = lostLeads.length;
      const totalLostVal = sorted.reduce((a, r) => a + r.lostValue, 0);
      const topReason = sorted[0];

      const topSourceFor = (m: Map<string, number>): string => {
        const entries = Array.from(m.entries());
        if (entries.length === 0) return '—';
        entries.sort((a, b) => b[1] - a[1]);
        return entries[0][0];
      };

      return {
        reportId: def.id,
        title: def.title,
        subtitle: def.description,
        periodLabel,
        dateRange,
        generatedAtIso,
        generatedAtDisplay,
        recordCount: totalLost,
        kpis: [
          { label: 'Total Lost Leads', value: String(totalLost), subtext: `${formatPct(totalLost, filteredLeads.length)} of filtered leads`, tone: totalLost > 0 ? 'danger' : 'default' },
          { label: 'Lost Pipeline Value', value: fmtMoney(totalLostVal), tone: 'warning' },
          { label: 'Top Lost Reason', value: topReason ? topReason.reason : 'None', subtext: topReason ? `${topReason.count} leads (${formatPct(topReason.count, totalLost)})` : 'No lost leads' },
          { label: 'Avg Lost Deal Value', value: fmtMoney(totalLost > 0 ? Math.round(totalLostVal / totalLost) : 0) },
        ],
        columns: [
          { key: 'reason', label: 'Lost Reason', align: 'left' },
          { key: 'count', label: 'Lost Leads', align: 'right' },
          { key: 'share', label: 'Share of Lost %', align: 'right' },
          { key: 'lostValue', label: 'Lost Expected Value', align: 'right' },
          { key: 'avgLostValue', label: 'Avg Deal Value', align: 'right' },
          { key: 'topSource', label: 'Primary Source', align: 'left' },
        ],
        rows: sorted.map((r) => ({
          reason: r.reason,
          count: r.count,
          share: formatPct(r.count, totalLost),
          lostValue: fmtMoney(r.lostValue),
          avgLostValue: fmtMoney(r.count > 0 ? Math.round(r.lostValue / r.count) : 0),
          topSource: topSourceFor(r.topSourceCounts),
        })),
        totalsRow: {
          reason: 'All Lost Leads Total',
          count: totalLost,
          share: totalLost > 0 ? '100.0%' : '0.0%',
          lostValue: fmtMoney(totalLostVal),
          avgLostValue: fmtMoney(totalLost > 0 ? Math.round(totalLostVal / totalLost) : 0),
          topSource: '—',
        },
        chartTitle: 'Lost Leads by Root Cause',
        chartValueFormat: 'number',
        chartData: sorted.slice(0, 8).map((r) => ({
          label: r.reason.length > 22 ? `${r.reason.slice(0, 20)}…` : r.reason,
          primary: r.count,
        })),
      };
    }

    // -------------------------------------------------------------------------
    // 8. CONVERTED SALES VALUE REPORT
    // -------------------------------------------------------------------------
    case 'converted_sales_value': {
      const wonLeads = filteredLeads
        .filter((l) => l.status === 'won')
        .sort((a, b) => getConvertedDealValue(b) - getConvertedDealValue(a));

      const totalDeals = wonLeads.length;
      const totalConvertedValue = wonLeads.reduce((a, l) => a + getConvertedDealValue(l), 0);
      const totalExpectedValue = wonLeads.reduce((a, l) => a + getExpectedDealValue(l), 0);
      const avgDealValue = totalDeals > 0 ? Math.round(totalConvertedValue / totalDeals) : 0;
      const maxDealValue = totalDeals > 0 ? getConvertedDealValue(wonLeads[0]) : 0;

      // Group chart by executive
      const byExec = new Map<string, number>();
      for (const lead of wonLeads) {
        const name = lead.assignedToName || UNASSIGNED_NAME;
        byExec.set(name, (byExec.get(name) || 0) + getConvertedDealValue(lead));
      }

      return {
        reportId: def.id,
        title: def.title,
        subtitle: def.description,
        periodLabel,
        dateRange,
        generatedAtIso,
        generatedAtDisplay,
        recordCount: totalDeals,
        disclaimer:
          'Converted Sales Value reflects booked deal value recorded on converted CRM leads (separate from accounting/invoiced cash collections).',
        kpis: [
          { label: 'Converted Deals', value: String(totalDeals), subtext: `${formatPct(totalDeals, filteredLeads.length)} conversion rate`, tone: 'positive' },
          { label: 'Total Converted Value', value: fmtMoney(totalConvertedValue), tone: 'positive' },
          { label: 'Average Deal Value', value: fmtMoney(avgDealValue), subtext: `Expected baseline: ${fmtMoney(totalExpectedValue)}` },
          { label: 'Largest Single Deal', value: fmtMoney(maxDealValue) },
        ],
        columns: [
          { key: 'customer', label: 'Customer Name', align: 'left' },
          { key: 'product', label: 'Product / Service', align: 'left' },
          { key: 'source', label: 'Source', align: 'left' },
          { key: 'campaign', label: 'Campaign', align: 'left' },
          { key: 'executive', label: 'Sales Executive', align: 'left' },
          { key: 'expectedValue', label: 'Expected Value', align: 'right' },
          { key: 'convertedValue', label: 'Converted Value', align: 'right' },
          { key: 'createdDate', label: 'Lead Date', align: 'right' },
        ],
        rows: wonLeads.map((l) => {
          const ms = leadCreatedMs(l);
          return {
            customer: l.fullName,
            product: l.productInterest || l.companyOrOrg || '—',
            source: l.source,
            campaign: l.campaignName || '—',
            executive: l.assignedToName || UNASSIGNED_NAME,
            expectedValue: fmtMoney(getExpectedDealValue(l)),
            convertedValue: fmtMoney(getConvertedDealValue(l)),
            createdDate: ms > 0 ? formatDayShort(formatYmdLocal(new Date(ms))) : '—',
          };
        }),
        totalsRow: {
          customer: `Total (${totalDeals} converted deal${totalDeals === 1 ? '' : 's'})`,
          product: '',
          source: '',
          campaign: '',
          executive: '',
          expectedValue: fmtMoney(totalExpectedValue),
          convertedValue: fmtMoney(totalConvertedValue),
          createdDate: '',
        },
        chartTitle: 'Converted Sales Value by Sales Executive',
        chartValueFormat: 'currency',
        chartData: Array.from(byExec.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([label, primary]) => ({ label, primary })),
      };
    }
  }
}

export function buildReportCsv(params: {
  report: GeneratedReport;
  companyName: string;
  appliedFiltersSummary: string;
}): string {
  const { report, companyName, appliedFiltersSummary } = params;
  const lines: string[] = [];

  lines.push([sanitizeReportCsvCell('Company'), sanitizeReportCsvCell(companyName)].join(','));
  lines.push([sanitizeReportCsvCell('Report'), sanitizeReportCsvCell(report.title)].join(','));
  lines.push([sanitizeReportCsvCell('Reporting Period'), sanitizeReportCsvCell(report.periodLabel)].join(','));
  lines.push([sanitizeReportCsvCell('Generated On'), sanitizeReportCsvCell(report.generatedAtDisplay)].join(','));
  lines.push([sanitizeReportCsvCell('Applied Filters'), sanitizeReportCsvCell(appliedFiltersSummary)].join(','));
  lines.push('');

  // Column headers
  lines.push(report.columns.map((c) => sanitizeReportCsvCell(c.label)).join(','));

  // Data rows
  for (const row of report.rows) {
    lines.push(report.columns.map((c) => sanitizeReportCsvCell(row[c.key] ?? '')).join(','));
  }

  // Totals row if present
  if (report.totalsRow) {
    lines.push(report.columns.map((c) => sanitizeReportCsvCell(report.totalsRow![c.key] ?? '')).join(','));
  }

  return `\uFEFF${lines.join('\r\n')}`;
}
