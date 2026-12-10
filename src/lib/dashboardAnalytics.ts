import {
  getConvertedDealValue,
  getExpectedDealValue,
  getFollowUpBucket,
  getLeadTemperature,
  getLeadTimestampMs,
  LEAD_SOURCES,
} from './validation';
import { UNASSIGNED_NAME, UNASSIGNED_UID } from './leadImportExport';
import type {
  CompanyMember,
  DashboardDatePreset,
  DashboardFilters,
  Lead,
  LeadDrillDownPreset,
  LeadSource,
  LeadTemperature,
  TenantRole,
} from '../types/crm';

export const DASHBOARD_DATE_PRESETS: ReadonlyArray<{
  id: DashboardDatePreset;
  label: string;
  shortLabel: string;
}> = [
  { id: 'today', label: 'Today', shortLabel: 'Today' },
  { id: 'yesterday', label: 'Yesterday', shortLabel: 'Yesterday' },
  { id: 'last_7_days', label: 'Last 7 Days', shortLabel: '7D' },
  { id: 'last_30_days', label: 'Last 30 Days', shortLabel: '30D' },
  { id: 'this_month', label: 'This Month', shortLabel: 'This Month' },
  { id: 'last_month', label: 'Last Month', shortLabel: 'Last Month' },
  { id: 'custom', label: 'Custom Date Range', shortLabel: 'Custom' },
  { id: 'all_time', label: 'All Time', shortLabel: 'All' },
];

export const DEFAULT_DASHBOARD_FILTERS: DashboardFilters = {
  datePreset: 'last_30_days',
  customFrom: '',
  customTo: '',
  executiveUid: 'all',
  source: 'all',
  campaign: 'all',
};

export interface ResolvedDateRange {
  preset: DashboardDatePreset;
  fromYmd: string;
  toYmd: string;
  startMs: number | null;
  endMs: number | null;
  label: string;
}

export interface ServerAggregateSnapshot {
  usedServerAggregates: boolean;
  usedIndexedDateWindow: boolean;
  allTimeActiveLeads: number | null;
  allTimeConvertedLeads: number | null;
  allTimeLostLeads: number | null;
  allTimeConvertedDealValue: number | null;
  newLeadsTodayCount: number | null;
  pendingFollowUpDocsCount: number | null;
  scannedLeadDocs: number;
  truncatedByCap: boolean;
}

export interface DashboardKpis {
  totalLeads: number;
  newLeadsToday: number;
  activeOpenLeads: number;
  unclassifiedLeads: number;
  coldLeads: number;
  warmLeads: number;
  hotLeads: number;
  convertedLeads: number;
  lostLeads: number;
  todaysFollowUps: number;
  overdueFollowUps: number;
  overdueHotLeads: number;
  convertedDealValue: number;
  conversionRate: number;
  closedWinRate: number;
  openPipelineValue: number;
}

export interface TemperatureDistributionPoint {
  key: LeadTemperature;
  label: string;
  count: number;
  percentage: number;
  color: string;
}

export interface SourceBreakdownPoint {
  source: LeadSource;
  leads: number;
  converted: number;
  conversionRate: number;
  convertedDealValue: number;
}

export interface PipelineFunnelPoint {
  stage: string;
  shortStage: string;
  count: number;
  expectedValue: number;
  sharePercent: number;
}

export interface DailyTrendPoint {
  dateKey: string;
  label: string;
  leads: number;
  converted: number;
}

export interface MonthlyTrendPoint {
  monthKey: string;
  label: string;
  leads: number;
  converted: number;
  convertedDealValue: number;
}

export interface ExecutivePerformanceRow {
  executiveUid: string;
  executiveName: string;
  designation: string;
  assignedLeads: number;
  unclassifiedLeads: number;
  coldLeads: number;
  warmLeads: number;
  hotLeads: number;
  convertedLeads: number;
  lostLeads: number;
  pendingFollowUps: number;
  overdueHotLeads: number;
  conversionRate: number;
  convertedDealValue: number;
}

export interface DashboardAnalyticsResult {
  range: ResolvedDateRange;
  effectiveExecutiveUid: string;
  kpis: DashboardKpis;
  temperatureDistribution: TemperatureDistributionPoint[];
  sourceBreakdown: SourceBreakdownPoint[];
  pipelineFunnel: PipelineFunnelPoint[];
  dailyTrends: DailyTrendPoint[];
  monthlyTrends: MonthlyTrendPoint[];
  executiveConversion: ExecutivePerformanceRow[];
  teamPerformance: ExecutivePerformanceRow[];
  teamTotals: Omit<ExecutivePerformanceRow, 'executiveUid' | 'executiveName' | 'designation'>;
  availableCampaigns: string[];
}

export type DashboardKpiKey =
  | 'total_leads'
  | 'new_leads_today'
  | 'unclassified_leads'
  | 'cold_leads'
  | 'warm_leads'
  | 'hot_leads'
  | 'converted_leads'
  | 'lost_leads'
  | 'todays_followups'
  | 'overdue_followups'
  | 'overdue_hot_leads'
  | 'converted_deal_value'
  | 'conversion_rate';

const TEMPERATURE_COLORS: Record<LeadTemperature, { label: string; color: string }> = {
  unclassified: { label: 'Unclassified', color: '#64748B' },
  cold: { label: 'Cold', color: '#2563EB' },
  warm: { label: 'Warm', color: '#D97706' },
  hot: { label: 'Hot', color: '#DC2626' },
};

const MONTH_SHORT_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatYmdLocal(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatMonthKeyLocal(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

function startOfDayLocal(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

function endOfDayLocal(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

function parseYmdLocal(ymd: string): Date | null {
  const m = ymd.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function resolveDateRange(
  preset: DashboardDatePreset,
  customFrom = '',
  customTo = '',
  now = new Date()
): ResolvedDateRange {
  const todayStart = startOfDayLocal(now);
  const todayEnd = endOfDayLocal(now);

  switch (preset) {
    case 'today':
      return {
        preset,
        fromYmd: formatYmdLocal(todayStart),
        toYmd: formatYmdLocal(todayStart),
        startMs: todayStart.getTime(),
        endMs: todayEnd.getTime(),
        label: 'Today',
      };

    case 'yesterday': {
      const y = new Date(todayStart);
      y.setDate(y.getDate() - 1);
      return {
        preset,
        fromYmd: formatYmdLocal(y),
        toYmd: formatYmdLocal(y),
        startMs: startOfDayLocal(y).getTime(),
        endMs: endOfDayLocal(y).getTime(),
        label: 'Yesterday',
      };
    }

    case 'last_7_days': {
      const start = new Date(todayStart);
      start.setDate(start.getDate() - 6);
      return {
        preset,
        fromYmd: formatYmdLocal(start),
        toYmd: formatYmdLocal(todayStart),
        startMs: start.getTime(),
        endMs: todayEnd.getTime(),
        label: 'Last 7 Days',
      };
    }

    case 'last_30_days': {
      const start = new Date(todayStart);
      start.setDate(start.getDate() - 29);
      return {
        preset,
        fromYmd: formatYmdLocal(start),
        toYmd: formatYmdLocal(todayStart),
        startMs: start.getTime(),
        endMs: todayEnd.getTime(),
        label: 'Last 30 Days',
      };
    }

    case 'this_month': {
      const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
      return {
        preset,
        fromYmd: formatYmdLocal(start),
        toYmd: formatYmdLocal(todayStart),
        startMs: start.getTime(),
        endMs: todayEnd.getTime(),
        label: 'This Month',
      };
    }

    case 'last_month': {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0);
      const end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999);
      return {
        preset,
        fromYmd: formatYmdLocal(start),
        toYmd: formatYmdLocal(end),
        startMs: start.getTime(),
        endMs: end.getTime(),
        label: 'Last Month',
      };
    }

    case 'custom': {
      let fromDate = parseYmdLocal(customFrom);
      let toDate = parseYmdLocal(customTo);
      if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
        const tmp = fromDate;
        fromDate = toDate;
        toDate = tmp;
      }
      const fromYmd = fromDate ? formatYmdLocal(fromDate) : '';
      const toYmd = toDate ? formatYmdLocal(toDate) : '';
      const startMs = fromDate ? startOfDayLocal(fromDate).getTime() : null;
      const endMs = toDate ? endOfDayLocal(toDate).getTime() : null;
      const label =
        fromYmd && toYmd
          ? `${fromYmd} to ${toYmd}`
          : fromYmd
            ? `From ${fromYmd}`
            : toYmd
              ? `Up to ${toYmd}`
              : 'Custom Range';
      return { preset, fromYmd, toYmd, startMs, endMs, label };
    }

    case 'all_time':
    default:
      return {
        preset: 'all_time',
        fromYmd: '',
        toYmd: '',
        startMs: null,
        endMs: null,
        label: 'All Time',
      };
  }
}

export function roundRate(numerator: number, denominator: number): number {
  if (denominator <= 0 || numerator <= 0) return 0;
  return Number(((numerator / denominator) * 100).toFixed(1));
}

function getLeadCreatedMs(lead: Lead): number {
  return getLeadTimestampMs(lead.createdAt) || getLeadTimestampMs(lead.updatedAt);
}

function matchesAttributeFilters(
  lead: Lead,
  effectiveExecUid: string,
  source: 'all' | LeadSource,
  campaign: string
): boolean {
  if (lead.isArchived) return false;
  if (effectiveExecUid !== 'all' && lead.assignedToUid !== effectiveExecUid) return false;
  if (source !== 'all' && lead.source !== source) return false;
  if (campaign !== 'all' && (lead.campaignName || '').trim() !== campaign) return false;
  return true;
}

function isInDateRange(createdMs: number, range: ResolvedDateRange): boolean {
  if (range.startMs !== null && createdMs < range.startMs) return false;
  if (range.endMs !== null && createdMs > range.endMs) return false;
  return true;
}

function formatDayShortLabel(date: Date): string {
  return `${pad2(date.getDate())} ${MONTH_SHORT_NAMES[date.getMonth()]}`;
}

function formatMonthShortLabel(year: number, monthIndex: number): string {
  return `${MONTH_SHORT_NAMES[monthIndex]} '${String(year).slice(-2)}`;
}

export function computeDashboardAnalytics(params: {
  leads: Lead[];
  backlogLeads?: Lead[];
  members: CompanyMember[];
  pipelineStages: string[];
  filters: DashboardFilters;
  role: TenantRole;
  currentUid: string;
  serverAggregates?: ServerAggregateSnapshot | null;
  now?: Date;
}): DashboardAnalyticsResult {
  const now = params.now || new Date();
  const range = resolveDateRange(
    params.filters.datePreset,
    params.filters.customFrom,
    params.filters.customTo,
    now
  );

  // Hard RBAC: Sales Executives can strictly inspect ONLY their own assigned leads & performance
  const effectiveExecutiveUid =
    params.role === 'sales_executive' ? params.currentUid : params.filters.executiveUid || 'all';

  // Unique campaigns from all visible non-archived leads in this role scope
  const campaignSet = new Set<string>();
  const dedupMap = new Map<string, Lead>();
  for (const lead of params.leads) {
    if (lead.isArchived) continue;
    if (params.role === 'sales_executive' && lead.assignedToUid !== params.currentUid) continue;
    dedupMap.set(lead.id, lead);
    const camp = (lead.campaignName || '').trim();
    if (camp) campaignSet.add(camp);
  }
  if (params.backlogLeads) {
    for (const lead of params.backlogLeads) {
      if (lead.isArchived) continue;
      if (params.role === 'sales_executive' && lead.assignedToUid !== params.currentUid) continue;
      if (!dedupMap.has(lead.id)) {
        dedupMap.set(lead.id, lead);
      }
      const camp = (lead.campaignName || '').trim();
      if (camp) campaignSet.add(camp);
    }
  }
  const availableCampaigns = Array.from(campaignSet).sort((a, b) => a.localeCompare(b));

  // Leads matching executive / source / campaign (used for New Leads Today, Monthly Trends, and Backlog)
  const attrScopedLeads: Lead[] = [];
  for (const lead of dedupMap.values()) {
    if (
      matchesAttributeFilters(
        lead,
        effectiveExecutiveUid,
        params.filters.source,
        params.filters.campaign
      )
    ) {
      attrScopedLeads.push(lead);
    }
  }

  // Cohort leads matching selected date range + attributes
  const periodLeads = attrScopedLeads.filter((lead) =>
    isInDateRange(getLeadCreatedMs(lead), range)
  );

  // Today window (local calendar day)
  const todayStartMs = startOfDayLocal(now).getTime();
  const todayEndMs = endOfDayLocal(now).getTime();

  // Compute Headline 13 KPIs
  let activeOpenLeads = 0;
  let unclassifiedLeads = 0;
  let coldLeads = 0;
  let warmLeads = 0;
  let hotLeads = 0;
  let convertedLeads = 0;
  let lostLeads = 0;
  let convertedDealValue = 0;
  let openPipelineValue = 0;

  for (const lead of periodLeads) {
    if (lead.status === 'won') {
      convertedLeads++;
      convertedDealValue += getConvertedDealValue(lead);
    } else if (lead.status === 'lost') {
      lostLeads++;
    } else {
      // STRICT RULE: Exclude converted and lost leads from active lead temperature counts
      activeOpenLeads++;
      openPipelineValue += getExpectedDealValue(lead);
      const temp = getLeadTemperature(lead);
      if (temp === 'unclassified') unclassifiedLeads++;
      else if (temp === 'cold') coldLeads++;
      else if (temp === 'warm') warmLeads++;
      else if (temp === 'hot') hotLeads++;
    }
  }

  // New Leads Today (anchored to today's calendar day within attribute filters)
  let newLeadsToday = 0;
  for (const lead of attrScopedLeads) {
    const ms = getLeadCreatedMs(lead);
    if (ms >= todayStartMs && ms <= todayEndMs) {
      newLeadsToday++;
    }
  }

  // Operational Follow-up Backlog KPIs (active open leads matching attribute filters)
  let todaysFollowUps = 0;
  let overdueFollowUps = 0;
  let overdueHotLeads = 0;

  for (const lead of attrScopedLeads) {
    if (lead.status !== 'open') continue;
    const bucket = getFollowUpBucket(lead.nextFollowUpAt, now);
    if (bucket === 'due_today') {
      todaysFollowUps++;
    } else if (bucket === 'overdue') {
      overdueFollowUps++;
      if (getLeadTemperature(lead) === 'hot') {
        overdueHotLeads++;
      }
    }
  }

  // If server-side aggregates ran on All Time and the window scan hit the safety cap, prefer exact server counts
  let totalLeads = periodLeads.length;
  const agg = params.serverAggregates;
  if (agg && agg.usedServerAggregates && agg.truncatedByCap && range.preset === 'all_time') {
    if (agg.allTimeActiveLeads !== null) totalLeads = agg.allTimeActiveLeads;
    if (agg.allTimeConvertedLeads !== null) convertedLeads = agg.allTimeConvertedLeads;
    if (agg.allTimeLostLeads !== null) lostLeads = agg.allTimeLostLeads;
    if (agg.allTimeConvertedDealValue !== null) convertedDealValue = agg.allTimeConvertedDealValue;
  }
  if (agg && agg.usedServerAggregates && agg.truncatedByCap && agg.newLeadsTodayCount !== null) {
    newLeadsToday = Math.max(newLeadsToday, agg.newLeadsTodayCount);
  }

  const conversionRate = roundRate(convertedLeads, totalLeads);
  const closedWinRate = roundRate(convertedLeads, convertedLeads + lostLeads);

  const kpis: DashboardKpis = {
    totalLeads,
    newLeadsToday,
    activeOpenLeads,
    unclassifiedLeads,
    coldLeads,
    warmLeads,
    hotLeads,
    convertedLeads,
    lostLeads,
    todaysFollowUps,
    overdueFollowUps,
    overdueHotLeads,
    convertedDealValue,
    conversionRate,
    closedWinRate,
    openPipelineValue,
  };

  // 1. Lead Temperature Distribution (Active Open Leads ONLY — Converted & Lost excluded)
  const tempCounts: Record<LeadTemperature, number> = {
    unclassified: unclassifiedLeads,
    cold: coldLeads,
    warm: warmLeads,
    hot: hotLeads,
  };
  const temperatureDistribution: TemperatureDistributionPoint[] = (
    ['hot', 'warm', 'cold', 'unclassified'] as LeadTemperature[]
  ).map((key) => ({
    key,
    label: TEMPERATURE_COLORS[key].label,
    count: tempCounts[key],
    percentage: roundRate(tempCounts[key], activeOpenLeads),
    color: TEMPERATURE_COLORS[key].color,
  }));

  // 2. Lead Source Breakdown
  const sourceMap = new Map<LeadSource, SourceBreakdownPoint>();
  for (const src of LEAD_SOURCES) {
    sourceMap.set(src, {
      source: src,
      leads: 0,
      converted: 0,
      conversionRate: 0,
      convertedDealValue: 0,
    });
  }
  for (const lead of periodLeads) {
    const src: LeadSource = LEAD_SOURCES.includes(lead.source) ? lead.source : 'Other';
    const entry = sourceMap.get(src)!;
    entry.leads++;
    if (lead.status === 'won') {
      entry.converted++;
      entry.convertedDealValue += getConvertedDealValue(lead);
    }
  }
  const sourceBreakdown = Array.from(sourceMap.values())
    .filter((row) => row.leads > 0)
    .map((row) => ({
      ...row,
      conversionRate: roundRate(row.converted, row.leads),
    }))
    .sort((a, b) => b.leads - a.leads);

  // 3. Sales Pipeline Funnel (Ordered configured stages; excludes terminal Lost stage from forward funnel)
  const orderedStages: string[] = [];
  for (const st of params.pipelineStages) {
    const low = st.trim().toLowerCase();
    if (low === 'lost' || low === 'closed lost') continue;
    if (!orderedStages.includes(st)) orderedStages.push(st);
  }
  for (const lead of periodLeads) {
    if (lead.status === 'lost') continue;
    const low = (lead.stage || '').trim().toLowerCase();
    if (low === 'lost' || low === 'closed lost') continue;
    if (lead.stage && !orderedStages.includes(lead.stage)) {
      orderedStages.push(lead.stage);
    }
  }
  const funnelTotalBase = periodLeads.filter((l) => l.status !== 'lost').length;
  const pipelineFunnel: PipelineFunnelPoint[] = orderedStages.map((stage) => {
    const stageLeads = periodLeads.filter((l) => l.status !== 'lost' && l.stage === stage);
    const expectedValue = stageLeads.reduce(
      (sum, l) => sum + (l.status === 'won' ? getConvertedDealValue(l) : getExpectedDealValue(l)),
      0
    );
    return {
      stage,
      shortStage: stage.length > 18 ? `${stage.slice(0, 17)}…` : stage,
      count: stageLeads.length,
      expectedValue,
      sharePercent: roundRate(stageLeads.length, funnelTotalBase),
    };
  });

  // 4. Daily Lead Trends (Chronological daily buckets across selected range, max 31 days)
  const dailyEndDate = range.endMs !== null ? startOfDayLocal(new Date(range.endMs)) : startOfDayLocal(now);
  let dailyStartDate: Date;
  if (range.startMs !== null) {
    const rawStart = startOfDayLocal(new Date(range.startMs));
    const diffDays = Math.round((dailyEndDate.getTime() - rawStart.getTime()) / 86400000);
    if (diffDays > 30) {
      dailyStartDate = new Date(dailyEndDate);
      dailyStartDate.setDate(dailyStartDate.getDate() - 29);
    } else {
      dailyStartDate = rawStart;
    }
  } else {
    dailyStartDate = new Date(dailyEndDate);
    dailyStartDate.setDate(dailyStartDate.getDate() - 29);
  }

  const dailyBuckets = new Map<string, DailyTrendPoint>();
  const cursorDay = new Date(dailyStartDate);
  while (cursorDay.getTime() <= dailyEndDate.getTime()) {
    const key = formatYmdLocal(cursorDay);
    dailyBuckets.set(key, {
      dateKey: key,
      label: formatDayShortLabel(cursorDay),
      leads: 0,
      converted: 0,
    });
    cursorDay.setDate(cursorDay.getDate() + 1);
  }
  for (const lead of periodLeads) {
    const ms = getLeadCreatedMs(lead);
    if (!ms) continue;
    const key = formatYmdLocal(new Date(ms));
    const bucket = dailyBuckets.get(key);
    if (bucket) {
      bucket.leads++;
      if (lead.status === 'won') bucket.converted++;
    }
  }
  const dailyTrends = Array.from(dailyBuckets.values());

  // 5. Monthly Lead Trends & Monthly Converted Deal Value (Trailing 6 months ending at range end)
  const monthAnchor = range.endMs !== null ? new Date(range.endMs) : now;
  const monthlyEndYear = monthAnchor.getFullYear();
  const monthlyEndMonth = monthAnchor.getMonth();
  let monthSpan = 6;
  if (range.startMs !== null) {
    const sDate = new Date(range.startMs);
    const diffMonths =
      (monthlyEndYear - sDate.getFullYear()) * 12 + (monthlyEndMonth - sDate.getMonth()) + 1;
    monthSpan = Math.min(12, Math.max(6, diffMonths));
  }

  const monthlyBuckets = new Map<string, MonthlyTrendPoint>();
  for (let offset = monthSpan - 1; offset >= 0; offset--) {
    const d = new Date(monthlyEndYear, monthlyEndMonth - offset, 1);
    const key = formatMonthKeyLocal(d);
    monthlyBuckets.set(key, {
      monthKey: key,
      label: formatMonthShortLabel(d.getFullYear(), d.getMonth()),
      leads: 0,
      converted: 0,
      convertedDealValue: 0,
    });
  }
  for (const lead of attrScopedLeads) {
    const ms = getLeadCreatedMs(lead);
    if (!ms) continue;
    const key = formatMonthKeyLocal(new Date(ms));
    const bucket = monthlyBuckets.get(key);
    if (bucket) {
      bucket.leads++;
      if (lead.status === 'won') {
        bucket.converted++;
        bucket.convertedDealValue += getConvertedDealValue(lead);
      }
    }
  }
  const monthlyTrends = Array.from(monthlyBuckets.values());

  // 6. Sales Team Performance Table & Executive-wise Conversion Chart
  const execMap = new Map<string, ExecutivePerformanceRow>();

  const ensureExecRow = (uid: string, name: string, designation: string): ExecutivePerformanceRow => {
    let row = execMap.get(uid);
    if (!row) {
      row = {
        executiveUid: uid,
        executiveName: name || uid,
        designation: designation || 'Sales Team',
        assignedLeads: 0,
        unclassifiedLeads: 0,
        coldLeads: 0,
        warmLeads: 0,
        hotLeads: 0,
        convertedLeads: 0,
        lostLeads: 0,
        pendingFollowUps: 0,
        overdueHotLeads: 0,
        conversionRate: 0,
        convertedDealValue: 0,
      };
      execMap.set(uid, row);
    }
    return row;
  };

  // Seed rows from company members (strictly scoped by RBAC & Executive filter)
  for (const m of params.members) {
    if (m.status !== 'active') continue;
    const key = m.uid || m.id;
    if (params.role === 'sales_executive' && key !== params.currentUid) continue;
    if (effectiveExecutiveUid !== 'all' && key !== effectiveExecutiveUid) continue;
    ensureExecRow(key, m.displayName, m.designation || m.role);
  }

  // Accumulate period metrics per executive
  for (const lead of periodLeads) {
    const uid = lead.assignedToUid || UNASSIGNED_UID;
    const name =
      uid === UNASSIGNED_UID ? UNASSIGNED_NAME : lead.assignedToName || 'Sales Executive';
    const row = ensureExecRow(uid, name, uid === UNASSIGNED_UID ? 'Unassigned Pool' : 'Sales Team');
    row.assignedLeads++;
    if (lead.status === 'won') {
      row.convertedLeads++;
      row.convertedDealValue += getConvertedDealValue(lead);
    } else if (lead.status === 'lost') {
      row.lostLeads++;
    } else {
      const temp = getLeadTemperature(lead);
      if (temp === 'unclassified') row.unclassifiedLeads++;
      else if (temp === 'cold') row.coldLeads++;
      else if (temp === 'warm') row.warmLeads++;
      else if (temp === 'hot') row.hotLeads++;
    }
  }

  // Accumulate operational pending follow-ups & overdue hot leads per executive (active open leads)
  for (const lead of attrScopedLeads) {
    if (lead.status !== 'open') continue;
    const bucket = getFollowUpBucket(lead.nextFollowUpAt, now);
    if (bucket === 'none') continue;
    const uid = lead.assignedToUid || UNASSIGNED_UID;
    const name =
      uid === UNASSIGNED_UID ? UNASSIGNED_NAME : lead.assignedToName || 'Sales Executive';
    const row = ensureExecRow(uid, name, uid === UNASSIGNED_UID ? 'Unassigned Pool' : 'Sales Team');
    row.pendingFollowUps++;
    if (bucket === 'overdue' && getLeadTemperature(lead) === 'hot') {
      row.overdueHotLeads++;
    }
  }

  const teamPerformance = Array.from(execMap.values())
    .map((row) => ({
      ...row,
      conversionRate: roundRate(row.convertedLeads, row.assignedLeads),
    }))
    .sort((a, b) => {
      if (b.convertedDealValue !== a.convertedDealValue) {
        return b.convertedDealValue - a.convertedDealValue;
      }
      if (b.convertedLeads !== a.convertedLeads) {
        return b.convertedLeads - a.convertedLeads;
      }
      return b.assignedLeads - a.assignedLeads;
    });

  const executiveConversion = teamPerformance.filter(
    (row) => row.assignedLeads > 0 || row.convertedLeads > 0 || params.role === 'sales_executive'
  );

  const teamTotals = teamPerformance.reduce(
    (acc, row) => ({
      assignedLeads: acc.assignedLeads + row.assignedLeads,
      unclassifiedLeads: acc.unclassifiedLeads + row.unclassifiedLeads,
      coldLeads: acc.coldLeads + row.coldLeads,
      warmLeads: acc.warmLeads + row.warmLeads,
      hotLeads: acc.hotLeads + row.hotLeads,
      convertedLeads: acc.convertedLeads + row.convertedLeads,
      lostLeads: acc.lostLeads + row.lostLeads,
      pendingFollowUps: acc.pendingFollowUps + row.pendingFollowUps,
      overdueHotLeads: acc.overdueHotLeads + row.overdueHotLeads,
      conversionRate: 0,
      convertedDealValue: acc.convertedDealValue + row.convertedDealValue,
    }),
    {
      assignedLeads: 0,
      unclassifiedLeads: 0,
      coldLeads: 0,
      warmLeads: 0,
      hotLeads: 0,
      convertedLeads: 0,
      lostLeads: 0,
      pendingFollowUps: 0,
      overdueHotLeads: 0,
      conversionRate: 0,
      convertedDealValue: 0,
    }
  );
  teamTotals.conversionRate = roundRate(teamTotals.convertedLeads, teamTotals.assignedLeads);

  return {
    range,
    effectiveExecutiveUid,
    kpis,
    temperatureDistribution,
    sourceBreakdown,
    pipelineFunnel,
    dailyTrends,
    monthlyTrends,
    executiveConversion,
    teamPerformance,
    teamTotals,
    availableCampaigns,
  };
}

/**
 * Builds the exact LeadDrillDownPreset for any of the 13 KPI cards so clicking a card
 * opens LeadsView pre-filtered to the exact matching set of records.
 */
export function buildKpiDrillDownPreset(
  kpiKey: DashboardKpiKey,
  filters: DashboardFilters,
  role: TenantRole,
  currentUid: string,
  now = new Date()
): LeadDrillDownPreset {
  const range = resolveDateRange(filters.datePreset, filters.customFrom, filters.customTo, now);
  const todayYmd = formatYmdLocal(now);
  const effectiveExec = role === 'sales_executive' ? currentUid : filters.executiveUid || 'all';

  const baseAttr = {
    appliedAt: Date.now(),
    executiveUid: effectiveExec,
    source: filters.source,
    campaign: filters.campaign,
    stage: 'all',
    temperature: 'all' as 'all' | LeadTemperature,
    status: 'all' as 'all' | 'open' | 'won' | 'lost',
    followUpStatus: 'all' as const,
  };

  switch (kpiKey) {
    case 'total_leads':
      return {
        ...baseAttr,
        label: `Total Leads · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
      };
    case 'new_leads_today':
      return {
        ...baseAttr,
        label: 'New Leads Today',
        dateFrom: todayYmd,
        dateTo: todayYmd,
      };
    case 'unclassified_leads':
      return {
        ...baseAttr,
        label: `Active Unclassified Leads · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
        status: 'open',
        temperature: 'unclassified',
      };
    case 'cold_leads':
      return {
        ...baseAttr,
        label: `Active Cold Leads · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
        status: 'open',
        temperature: 'cold',
      };
    case 'warm_leads':
      return {
        ...baseAttr,
        label: `Active Warm Leads · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
        status: 'open',
        temperature: 'warm',
      };
    case 'hot_leads':
      return {
        ...baseAttr,
        label: `Active Hot Leads · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
        status: 'open',
        temperature: 'hot',
      };
    case 'converted_leads':
      return {
        ...baseAttr,
        label: `Converted Leads · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
        status: 'won',
      };
    case 'lost_leads':
      return {
        ...baseAttr,
        label: `Lost Leads · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
        status: 'lost',
      };
    case 'todays_followups':
      return {
        ...baseAttr,
        label: "Today's Follow-ups (Active)",
        dateFrom: '',
        dateTo: '',
        status: 'open',
        followUpStatus: 'due_today',
      };
    case 'overdue_followups':
      return {
        ...baseAttr,
        label: 'Overdue Follow-ups (Active)',
        dateFrom: '',
        dateTo: '',
        status: 'open',
        followUpStatus: 'overdue',
      };
    case 'overdue_hot_leads':
      return {
        ...baseAttr,
        label: 'Overdue Hot Leads (Active)',
        dateFrom: '',
        dateTo: '',
        status: 'open',
        temperature: 'hot',
        followUpStatus: 'overdue',
      };
    case 'converted_deal_value':
      return {
        ...baseAttr,
        label: `Converted Deals (Booked Value) · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
        status: 'won',
      };
    case 'conversion_rate':
      return {
        ...baseAttr,
        label: `Converted Leads (Conversion Rate) · ${range.label}`,
        dateFrom: range.fromYmd,
        dateTo: range.toYmd,
        status: 'won',
      };
  }
}
