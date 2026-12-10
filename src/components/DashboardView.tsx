import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowDownUp,
  ArrowUpRight,
  Building2,
  ChevronLeft,
  ChevronRight,
  Database,
  Plus,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  buildKpiDrillDownPreset,
  DASHBOARD_DATE_PRESETS,
  DEFAULT_DASHBOARD_FILTERS,
  type DashboardKpiKey,
  type ExecutivePerformanceRow,
} from '../lib/dashboardAnalytics';
import { UNASSIGNED_NAME, UNASSIGNED_UID } from '../lib/leadImportExport';
import { isSandboxToolsEnabled } from '../lib/runtimeEnv';
import { formatCurrency, LEAD_SOURCES } from '../lib/validation';
import { seedSampleLeadsForCompany } from '../services/crmService';
import {
  fetchOptimizedDashboardData,
  type DashboardQueryResponse,
} from '../services/dashboardService';
import type {
  Company,
  CompanyMember,
  DashboardDatePreset,
  DashboardFilters,
  LeadDrillDownPreset,
  LeadSource,
  NavSection,
  TenantRole,
} from '../types/crm';

interface DashboardViewProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  members: CompanyMember[];
  dataVersion: number;
  onNavigate: (section: NavSection) => void;
  onOpenNewLead: () => void;
  onDrillDownLeads: (preset: LeadDrillDownPreset) => void;
  onDataMutated: () => void;
}

type TeamSortKey =
  | 'executiveName'
  | 'assignedLeads'
  | 'hotLeads'
  | 'convertedLeads'
  | 'overdueHotLeads'
  | 'conversionRate'
  | 'convertedDealValue';

const TEAM_PAGE_SIZE = 10;

export function DashboardView({
  company,
  role,
  currentUid,
  members,
  dataVersion,
  onNavigate,
  onOpenNewLead,
  onDrillDownLeads,
  onDataMutated,
}: DashboardViewProps) {
  const { resolvedLogoUrl } = useAuth();
  const isManagerOrAdmin = role === 'client_admin' || role === 'sales_manager';
  const currency = company.currency || 'INR';
  const timezone = company.timezone || 'Asia/Kolkata';
  const brandPrimary = company.brandPrimaryColor || '#142A48';
  const brandAccent = company.brandAccentColor || '#D4AF37';
  const valueDivisor = currency === 'INR' ? 100000 : 1000;
  const valueUnitLabel = currency === 'INR' ? '₹ Lakhs' : `${currency} Thousands`;

  const [filters, setFilters] = useState<DashboardFilters>(() => ({
    ...DEFAULT_DASHBOARD_FILTERS,
    executiveUid: role === 'sales_executive' ? currentUid : 'all',
  }));
  const [trendMode, setTrendMode] = useState<'daily' | 'monthly'>('daily');
  const [teamSortBy, setTeamSortBy] = useState<TeamSortKey>('convertedDealValue');
  const [teamSortDir, setTeamSortDir] = useState<'asc' | 'desc'>('desc');
  const [teamPage, setTeamPage] = useState(0);

  const [response, setResponse] = useState<DashboardQueryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === 'active'),
    [members]
  );

  // Enforce executive scope whenever role or uid changes
  useEffect(() => {
    if (role === 'sales_executive') {
      setFilters((prev) =>
        prev.executiveUid === currentUid ? prev : { ...prev, executiveUid: currentUid }
      );
    }
  }, [role, currentUid]);

  const loadDashboard = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true);
      else if (!response) setLoading(true);
      setErrorMsg(null);

      try {
        const res = await fetchOptimizedDashboardData({
          companyId: company.id,
          role,
          uid: currentUid,
          filters,
          members,
          pipelineStages: company.pipelineStages,
          forceRefresh,
        });
        setResponse(res);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load dashboard analytics.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [company.id, company.pipelineStages, role, currentUid, filters, members, dataVersion]
  );

  useEffect(() => {
    void loadDashboard(false);
  }, [loadDashboard]);

  useEffect(() => {
    setTeamPage(0);
  }, [filters, teamSortBy, teamSortDir]);

  const handleDatePresetChange = (preset: DashboardDatePreset) => {
    setFilters((prev) => {
      if (preset === 'custom' && !prev.customFrom && !prev.customTo) {
        const today = new Date();
        const start = new Date(today);
        start.setDate(start.getDate() - 14);
        const fmt = (d: Date) =>
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
            d.getDate()
          ).padStart(2, '0')}`;
        return { ...prev, datePreset: preset, customFrom: fmt(start), customTo: fmt(today) };
      }
      return { ...prev, datePreset: preset };
    });
  };

  const hasNonDefaultFilters =
    filters.datePreset !== DEFAULT_DASHBOARD_FILTERS.datePreset ||
    (isManagerOrAdmin && filters.executiveUid !== 'all') ||
    filters.source !== 'all' ||
    filters.campaign !== 'all';

  const handleResetFilters = () => {
    setFilters({
      ...DEFAULT_DASHBOARD_FILTERS,
      executiveUid: role === 'sales_executive' ? currentUid : 'all',
    });
  };

  const handleKpiClick = (kpiKey: DashboardKpiKey) => {
    const preset = buildKpiDrillDownPreset(kpiKey, filters, role, currentUid);
    onDrillDownLeads(preset);
  };

  const handleDrillBySource = (source: LeadSource) => {
    const range = response?.analytics.range;
    onDrillDownLeads({
      label: `Source: ${source}${range ? ` · ${range.label}` : ''}`,
      appliedAt: Date.now(),
      dateFrom: range?.fromYmd || '',
      dateTo: range?.toYmd || '',
      executiveUid: role === 'sales_executive' ? currentUid : filters.executiveUid,
      source,
      campaign: filters.campaign,
      status: 'all',
      temperature: 'all',
      stage: 'all',
      followUpStatus: 'all',
    });
  };

  const handleDrillByStage = (stage: string) => {
    const range = response?.analytics.range;
    onDrillDownLeads({
      label: `Stage: ${stage}${range ? ` · ${range.label}` : ''}`,
      appliedAt: Date.now(),
      dateFrom: range?.fromYmd || '',
      dateTo: range?.toYmd || '',
      executiveUid: role === 'sales_executive' ? currentUid : filters.executiveUid,
      source: filters.source,
      campaign: filters.campaign,
      stage,
      status: 'all',
      temperature: 'all',
      followUpStatus: 'all',
    });
  };

  const handleDrillByExecutive = (row: ExecutivePerformanceRow) => {
    const range = response?.analytics.range;
    onDrillDownLeads({
      label: `${row.executiveName}${range ? ` · ${range.label}` : ''}`,
      appliedAt: Date.now(),
      dateFrom: range?.fromYmd || '',
      dateTo: range?.toYmd || '',
      executiveUid: role === 'sales_executive' ? currentUid : row.executiveUid,
      source: filters.source,
      campaign: filters.campaign,
      status: 'all',
      temperature: 'all',
      stage: 'all',
      followUpStatus: 'all',
    });
  };

  const handleLoadSampleData = async () => {
    setSeeding(true);
    setErrorMsg(null);
    try {
      await seedSampleLeadsForCompany(company, members);
      onDataMutated();
      await loadDashboard(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load sample leads.');
    } finally {
      setSeeding(false);
    }
  };

  const toggleTeamSort = (key: TeamSortKey) => {
    if (teamSortBy === key) {
      setTeamSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setTeamSortBy(key);
      setTeamSortDir(key === 'executiveName' ? 'asc' : 'desc');
    }
  };

  const analytics = response?.analytics;
  const meta = response?.meta;

  const sortedTeamRows = useMemo(() => {
    if (!analytics) return [];
    const dir = teamSortDir === 'asc' ? 1 : -1;
    return [...analytics.teamPerformance].sort((a, b) => {
      if (teamSortBy === 'executiveName') {
        return a.executiveName.localeCompare(b.executiveName) * dir;
      }
      return (a[teamSortBy] - b[teamSortBy]) * dir;
    });
  }, [analytics, teamSortBy, teamSortDir]);

  const totalTeamPages = Math.max(1, Math.ceil(sortedTeamRows.length / TEAM_PAGE_SIZE));
  const pagedTeamRows = useMemo(() => {
    const start = teamPage * TEAM_PAGE_SIZE;
    return sortedTeamRows.slice(start, start + TEAM_PAGE_SIZE);
  }, [sortedTeamRows, teamPage]);

  const monthlyDealChartData = useMemo(() => {
    if (!analytics) return [];
    return analytics.monthlyTrends.map((pt) => ({
      ...pt,
      scaledValue: Number((pt.convertedDealValue / valueDivisor).toFixed(2)),
    }));
  }, [analytics, valueDivisor]);

  const executiveChartData = useMemo(() => {
    if (!analytics) return [];
    if (role === 'sales_executive') {
      return [
        {
          shortName: 'Total',
          fullName: 'Assigned Leads',
          assignedLeads: analytics.kpis.totalLeads,
          convertedLeads: analytics.kpis.convertedLeads,
          conversionRate: analytics.kpis.conversionRate,
          convertedDealValue: analytics.kpis.convertedDealValue,
        },
      ];
    }
    return analytics.executiveConversion.slice(0, 8).map((row) => ({
      ...row,
      shortName:
        row.executiveName.length > 13
          ? `${row.executiveName.split(' ')[0].slice(0, 12)}`
          : row.executiveName,
      fullName: row.executiveName,
    }));
  }, [analytics, role]);

  const hasZeroCompanyLeads =
    !loading &&
    analytics &&
    analytics.kpis.totalLeads === 0 &&
    (meta?.allTimeActiveLeads === 0 || meta?.scannedLeadDocs === 0);

  return (
    <div className="space-y-4">
      {/* Compact White-Label Header Strip */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {resolvedLogoUrl ? (
            <img
              src={resolvedLogoUrl}
              alt={`${company.name} logo`}
              referrerPolicy="no-referrer"
              className="w-9 h-9 rounded-lg object-cover border border-slate-200 shrink-0 bg-white"
            />
          ) : (
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <Building2 className="w-4 h-4" style={{ color: 'var(--brand-accent)' }} />
            </div>
          )}
          <div className="min-w-0">
            <h2
              className="font-display text-sm sm:text-base font-semibold truncate"
              style={{ color: 'var(--brand-primary)' }}
            >
              {company.name}
            </h2>
            <p className="text-xs text-slate-500 truncate">
              {role === 'sales_executive' ? 'My Sales Performance' : 'Sales Performance Dashboard'}
              {' · '}
              {company.industry}
              {' · '}
              {currency} ({timezone})
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadDashboard(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{refreshing ? 'Refreshing' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <span>Reports</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Compact Multi-Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          {/* Date Range Segmented Controls */}
          <div className="flex items-center gap-1 p-1 bg-[#F5F7FA] border border-slate-200 rounded-lg overflow-x-auto max-w-full">
            {DASHBOARD_DATE_PRESETS.map((preset) => {
              const active = filters.datePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleDatePresetChange(preset.id)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'text-white shadow-xs'
                      : 'text-slate-600 hover:text-[#142A48]'
                  }`}
                  style={active ? { backgroundColor: 'var(--brand-primary)' } : undefined}
                >
                  <span className="hidden sm:inline">{preset.label}</span>
                  <span className="sm:hidden">{preset.shortLabel}</span>
                </button>
              );
            })}
          </div>

          {/* Attribute Filter Selects */}
          <div className="flex items-center gap-2 flex-wrap">
            {isManagerOrAdmin ? (
              <select
                aria-label="Filter dashboard by sales executive"
                value={filters.executiveUid}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, executiveUid: e.target.value }))
                }
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 min-w-[140px]"
              >
                <option value="all">All Executives</option>
                <option value={UNASSIGNED_UID}>{UNASSIGNED_NAME}</option>
                {activeMembers.map((m) => (
                  <option key={m.id} value={m.uid || m.id}>
                    {m.displayName}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-slate-500 px-1 whitespace-nowrap">
                Scope: My Assigned Leads
              </span>
            )}

            <select
              aria-label="Filter dashboard by lead source"
              value={filters.source}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, source: e.target.value as 'all' | LeadSource }))
              }
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700"
            >
              <option value="all">All Sources</option>
              {LEAD_SOURCES.map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter dashboard by campaign"
              value={filters.campaign}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, campaign: e.target.value }))
              }
              className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white text-slate-700 max-w-[180px]"
            >
              <option value="all">All Campaigns</option>
              {(analytics?.availableCampaigns || []).map((camp) => (
                <option key={camp} value={camp}>
                  {camp}
                </option>
              ))}
            </select>

            {hasNonDefaultFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-[#142A48] whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        {/* Custom Date Range Inputs */}
        {filters.datePreset === 'custom' && (
          <div className="pt-2.5 border-t border-slate-200 flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-2 text-slate-600">
              <span>From</span>
              <input
                type="date"
                value={filters.customFrom}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, customFrom: e.target.value }))
                }
                className="px-2.5 py-1.5 font-mono-num text-xs border border-slate-200 rounded-lg bg-white"
              />
            </label>
            <label className="inline-flex items-center gap-2 text-slate-600">
              <span>To</span>
              <input
                type="date"
                value={filters.customTo}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, customTo: e.target.value }))
                }
                className="px-2.5 py-1.5 font-mono-num text-xs border border-slate-200 rounded-lg bg-white"
              />
            </label>
          </div>
        )}
      </div>

      {/* Error State */}
      {errorMsg && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-center justify-between gap-4 text-xs text-red-800">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadDashboard(true)}
            className="font-medium underline shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Contextual Empty Onboarding Banner for Newly Provisioned Companies */}
      {hasZeroCompanyLeads && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#142A48]">
              No lead records in {company.name} yet
            </h3>
            <p className="text-xs text-slate-600 mt-1">
              {isSandboxToolsEnabled()
                ? `Add your first customer enquiry or load ${company.industry.toLowerCase()} sandbox sample records to populate live KPIs and conversion charts.`
                : 'Add your first customer enquiry or import your leads spreadsheet from the Leads workspace to populate live KPIs and conversion charts.'}
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {isSandboxToolsEnabled() && role === 'client_admin' && (
              <button
                type="button"
                disabled={seeding}
                onClick={handleLoadSampleData}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 whitespace-nowrap"
              >
                <Database className="w-3.5 h-3.5" style={{ color: 'var(--brand-accent)' }} />
                <span>{seeding ? 'Loading Sample Data...' : 'Load Sample Leads'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenNewLead}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white rounded-lg hover:opacity-95 whitespace-nowrap"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Lead</span>
            </button>
          </div>
        </div>
      )}

      {/* Loading Skeletons */}
      {loading && !analytics ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="bg-white border border-slate-200 rounded-xl p-4 h-[88px] animate-pulse"
              >
                <div className="h-3 w-20 bg-slate-200 rounded mb-3" />
                <div className="h-6 w-14 bg-slate-200 rounded" />
              </div>
            ))}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="bg-white border border-slate-200 rounded-xl p-4 h-[84px] animate-pulse"
              >
                <div className="h-3 w-24 bg-slate-200 rounded mb-3" />
                <div className="h-6 w-16 bg-slate-200 rounded" />
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="bg-white border border-slate-200 rounded-xl p-5 h-[280px] animate-pulse"
              />
            ))}
          </div>
        </div>
      ) : analytics ? (
        <>
          {/* KPI ROW 1: Core Lead Volume & Conversion (5 clickable cards) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <KpiCard
              label="Total Leads"
              value={String(analytics.kpis.totalLeads)}
              subtext={analytics.range.label}
              onClick={() => handleKpiClick('total_leads')}
            />
            <KpiCard
              label="New Leads Today"
              value={String(analytics.kpis.newLeadsToday)}
              subtext="Created today"
              onClick={() => handleKpiClick('new_leads_today')}
            />
            <KpiCard
              label="Converted Leads"
              value={String(analytics.kpis.convertedLeads)}
              subtext="Closed won"
              valueClassName="text-emerald-700"
              onClick={() => handleKpiClick('converted_leads')}
            />
            <KpiCard
              label="Lost Leads"
              value={String(analytics.kpis.lostLeads)}
              subtext="Closed lost"
              valueClassName="text-slate-600"
              onClick={() => handleKpiClick('lost_leads')}
            />
            <KpiCard
              label="Conversion Rate"
              value={`${analytics.kpis.conversionRate.toFixed(1)}%`}
              subtext={`${analytics.kpis.convertedLeads} ÷ ${analytics.kpis.totalLeads} leads`}
              valueClassName="text-[#142A48]"
              className="col-span-2 sm:col-span-1"
              onClick={() => handleKpiClick('conversion_rate')}
            />
          </div>

          {/* KPI ROW 2: Active Lead Temperatures — Excludes Converted & Lost (4 clickable cards) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiCard
              label="Unclassified Leads"
              value={String(analytics.kpis.unclassifiedLeads)}
              subtext="Active open · Grey"
              valueClassName="text-slate-600"
              onClick={() => handleKpiClick('unclassified_leads')}
            />
            <KpiCard
              label="Cold Leads"
              value={String(analytics.kpis.coldLeads)}
              subtext="Active open · Blue"
              valueClassName="text-blue-700"
              onClick={() => handleKpiClick('cold_leads')}
            />
            <KpiCard
              label="Warm Leads"
              value={String(analytics.kpis.warmLeads)}
              subtext="Active open · Amber"
              valueClassName="text-amber-700"
              onClick={() => handleKpiClick('warm_leads')}
            />
            <KpiCard
              label="Hot Leads"
              value={String(analytics.kpis.hotLeads)}
              subtext="Active open · Red"
              valueClassName="text-red-700"
              onClick={() => handleKpiClick('hot_leads')}
            />
          </div>

          {/* KPI ROW 3: Follow-up Execution & Booked Converted Deal Value (4 clickable cards) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiCard
              label="Today's Follow-ups"
              value={String(analytics.kpis.todaysFollowUps)}
              subtext="Active open · due today"
              onClick={() => handleKpiClick('todays_followups')}
            />
            <KpiCard
              label="Overdue Follow-ups"
              value={String(analytics.kpis.overdueFollowUps)}
              subtext="Active open · past due"
              valueClassName={
                analytics.kpis.overdueFollowUps > 0 ? 'text-amber-700' : 'text-[#142A48]'
              }
              onClick={() => handleKpiClick('overdue_followups')}
            />
            <KpiCard
              label="Overdue Hot Leads"
              value={String(analytics.kpis.overdueHotLeads)}
              subtext="Priority attention needed"
              valueClassName={
                analytics.kpis.overdueHotLeads > 0 ? 'text-red-700' : 'text-[#142A48]'
              }
              onClick={() => handleKpiClick('overdue_hot_leads')}
            />
            <KpiCard
              label="Converted Deal Value"
              value={formatCurrency(analytics.kpis.convertedDealValue, currency)}
              subtext="Booked value · not collected revenue"
              valueClassName="text-emerald-700"
              onClick={() => handleKpiClick('converted_deal_value')}
            />
          </div>

          {/* CHARTS ROW 1: Daily & Monthly Lead Trends + Monthly Converted Deal Value */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Chart 1: Daily & Monthly Lead Trends */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-start justify-between gap-3 mb-4">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[#142A48]">
                    {trendMode === 'daily' ? 'Daily Lead Trends' : 'Monthly Lead Trends'}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {trendMode === 'daily'
                      ? `New vs. converted leads (${analytics.range.label})`
                      : 'Trailing monthly intake and conversions'}
                  </p>
                </div>
                <div className="flex items-center gap-0.5 p-0.5 bg-[#F5F7FA] border border-slate-200 rounded-lg shrink-0">
                  <button
                    type="button"
                    onClick={() => setTrendMode('daily')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      trendMode === 'daily'
                        ? 'bg-white text-[#142A48] shadow-xs'
                        : 'text-slate-500 hover:text-[#142A48]'
                    }`}
                  >
                    Daily
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrendMode('monthly')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      trendMode === 'monthly'
                        ? 'bg-white text-[#142A48] shadow-xs'
                        : 'text-slate-500 hover:text-[#142A48]'
                    }`}
                  >
                    Monthly
                  </button>
                </div>
              </div>

              <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={(trendMode === 'daily'
                      ? analytics.dailyTrends
                      : analytics.monthlyTrends
                    ).map((pt) => ({
                      label: pt.label,
                      leads: pt.leads,
                      converted: pt.converted,
                    }))}
                    margin={{ top: 6, right: 8, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: '#64748B', fontSize: 11 }}
                      axisLine={{ stroke: '#CBD5E1' }}
                      tickLine={false}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fill: '#64748B', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      width={36}
                    />
                    <Tooltip
                      contentStyle={{
                        borderRadius: '8px',
                        border: '1px solid #E2E8F0',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="leads"
                      name="Total Leads"
                      stroke={brandPrimary}
                      fill={brandPrimary}
                      fillOpacity={0.08}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                    />
                    <Area
                      type="monotone"
                      dataKey="converted"
                      name="Converted"
                      stroke="#16A34A"
                      fill="#16A34A"
                      fillOpacity={0.08}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2.5 flex items-center gap-4 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-0.5 inline-block"
                    style={{ backgroundColor: brandPrimary }}
                  />
                  Total Leads
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 inline-block bg-emerald-600" />
                  Converted Leads
                </span>
              </div>
            </div>

            {/* Chart 2: Monthly Converted Deal Value */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="mb-4">
                <h3 className="font-display text-sm font-semibold text-[#142A48]">
                  Monthly Converted Deal Value ({valueUnitLabel})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Booked contract value of converted leads · distinct from collected revenue
                </p>
              </div>

              <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={monthlyDealChartData}
                    margin={{ top: 6, right: 8, left: -8, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: '#64748B', fontSize: 11 }}
                      axisLine={{ stroke: '#CBD5E1' }}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fill: '#64748B', fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      width={44}
                    />
                    <Tooltip
                      cursor={{ fill: '#F5F7FA' }}
                      contentStyle={{
                        borderRadius: '8px',
                        border: '1px solid #E2E8F0',
                        fontSize: '12px',
                      }}
                      formatter={(_value, _name, item) => {
                        const payload = item?.payload as {
                          convertedDealValue?: number;
                          converted?: number;
                        };
                        return [
                          `${formatCurrency(payload?.convertedDealValue || 0, currency)} (${
                            payload?.converted || 0
                          } won)`,
                          'Converted Deal Value',
                        ];
                      }}
                    />
                    <Bar
                      dataKey="scaledValue"
                      name="Converted Deal Value"
                      fill="#16A34A"
                      radius={[4, 4, 0, 0]}
                      maxBarSize={36}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="mt-2.5 text-[11px] text-slate-500">
                Includes only leads with status Won. Actual cash receipts are tracked separately.
              </p>
            </div>
          </div>

          {/* CHARTS ROW 2: Lead Temperature Distribution + Sales Pipeline Funnel */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Chart 3: Lead Temperature Distribution (Active Open Only) */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-start justify-between gap-2 mb-4">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[#142A48]">
                    Lead Temperature Distribution
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Active open leads only ({analytics.kpis.activeOpenLeads}) · Converted &amp; Lost
                    excluded
                  </p>
                </div>
              </div>

              {analytics.kpis.activeOpenLeads === 0 ? (
                <div className="h-[220px] flex items-center justify-center text-xs text-slate-500">
                  No active open leads in this selection.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
                  <div className="sm:col-span-5 h-[200px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={analytics.temperatureDistribution.filter((d) => d.count > 0)}
                          dataKey="count"
                          nameKey="label"
                          innerRadius={52}
                          outerRadius={78}
                          paddingAngle={2}
                          stroke="none"
                        >
                          {analytics.temperatureDistribution
                            .filter((d) => d.count > 0)
                            .map((entry) => (
                              <Cell key={entry.key} fill={entry.color} />
                            ))}
                        </Pie>
                        <Tooltip
                          contentStyle={{
                            borderRadius: '8px',
                            border: '1px solid #E2E8F0',
                            fontSize: '12px',
                          }}
                          formatter={(value, name) => [`${value} active leads`, String(name)]}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>

                  <div className="sm:col-span-7 divide-y divide-slate-100">
                    {analytics.temperatureDistribution.map((item) => {
                      const kpiMap: Record<typeof item.key, DashboardKpiKey> = {
                        hot: 'hot_leads',
                        warm: 'warm_leads',
                        cold: 'cold_leads',
                        unclassified: 'unclassified_leads',
                      };
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => handleKpiClick(kpiMap[item.key])}
                          className="w-full py-2.5 px-2 flex items-center justify-between gap-3 text-left hover:bg-[#F5F7FA] rounded-md transition-colors"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0"
                              style={{ backgroundColor: item.color }}
                            />
                            <span className="text-xs font-medium text-[#142A48] truncate">
                              {item.label}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 font-mono-num text-xs shrink-0">
                            <span className="font-semibold text-[#142A48]">{item.count}</span>
                            <span className="text-slate-500 w-12 text-right">
                              {item.percentage.toFixed(1)}%
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Chart 4: Sales Pipeline Funnel */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-start justify-between gap-3 mb-4">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[#142A48]">
                    Sales Pipeline Funnel
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Stage progression across {company.name}&apos;s pipeline ({analytics.kpis.lostLeads}{' '}
                    lost tracked separately)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('pipeline')}
                  className="text-xs font-medium hover:underline whitespace-nowrap shrink-0"
                  style={{ color: 'var(--brand-primary)' }}
                >
                  Open Board
                </button>
              </div>

              {analytics.pipelineFunnel.every((s) => s.count === 0) ? (
                <div className="h-[220px] flex items-center justify-center text-xs text-slate-500">
                  No pipeline leads recorded for the selected filters.
                </div>
              ) : (
                <div className="space-y-2 max-h-[235px] overflow-y-auto pr-1">
                  {(() => {
                    const maxCount = Math.max(
                      1,
                      ...analytics.pipelineFunnel.map((s) => s.count)
                    );
                    return analytics.pipelineFunnel.map((stage, idx) => {
                      const widthPct = stage.count > 0 ? Math.max(6, Math.round((stage.count / maxCount) * 100)) : 0;
                      const isFinalStage =
                        stage.stage.toLowerCase() === 'converted' ||
                        stage.stage.toLowerCase() === 'closed won' ||
                        stage.stage.toLowerCase() === 'vehicle delivered' ||
                        stage.stage.toLowerCase() === 'enrolled';
                      return (
                        <button
                          key={stage.stage}
                          type="button"
                          onClick={() => handleDrillByStage(stage.stage)}
                          className="w-full text-left group py-1 hover:bg-[#F5F7FA] px-1.5 rounded-md transition-colors"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs mb-1">
                            <span className="text-slate-700 font-medium truncate">
                              {idx + 1}. {stage.stage}
                            </span>
                            <span className="font-mono-num text-slate-600 shrink-0">
                              <strong className="text-[#142A48]">{stage.count}</strong> ·{' '}
                              {stage.sharePercent.toFixed(0)}% ·{' '}
                              {formatCurrency(stage.expectedValue, currency)}
                            </span>
                          </div>
                          <div className="h-2 w-full bg-slate-100 rounded-xs overflow-hidden">
                            <div
                              className="h-full rounded-xs transition-opacity group-hover:opacity-90"
                              style={{
                                width: `${widthPct}%`,
                                backgroundColor: isFinalStage ? '#16A34A' : brandPrimary,
                              }}
                            />
                          </div>
                        </button>
                      );
                    });
                  })()}
                </div>
              )}
            </div>
          </div>

          {/* CHARTS ROW 3: Lead Source Breakdown + Executive-Wise Lead Conversion */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Chart 5: Lead Source Breakdown */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="mb-4">
                <h3 className="font-display text-sm font-semibold text-[#142A48]">
                  Lead Source Breakdown
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Lead volume by acquisition channel · click a bar to inspect records
                </p>
              </div>

              {analytics.sourceBreakdown.length === 0 ? (
                <div className="h-[220px] flex items-center justify-center text-xs text-slate-500">
                  No lead source data for the selected period.
                </div>
              ) : (
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={analytics.sourceBreakdown}
                      layout="vertical"
                      margin={{ top: 4, right: 16, left: 8, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#E2E8F0" />
                      <XAxis
                        type="number"
                        allowDecimals={false}
                        tick={{ fill: '#64748B', fontSize: 11 }}
                        axisLine={{ stroke: '#CBD5E1' }}
                        tickLine={false}
                      />
                      <YAxis
                        type="category"
                        dataKey="source"
                        tick={{ fill: '#334155', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                        width={92}
                      />
                      <Tooltip
                        cursor={{ fill: '#F5F7FA' }}
                        contentStyle={{
                          borderRadius: '8px',
                          border: '1px solid #E2E8F0',
                          fontSize: '12px',
                        }}
                        formatter={(value, _name, item) => {
                          const p = item?.payload as {
                            converted?: number;
                            conversionRate?: number;
                          };
                          return [
                            `${value} leads · ${p?.converted || 0} won (${(
                              p?.conversionRate || 0
                            ).toFixed(1)}%)`,
                            'Channel',
                          ];
                        }}
                      />
                      <Bar
                        dataKey="leads"
                        name="Leads"
                        fill={brandAccent}
                        radius={[0, 4, 4, 0]}
                        maxBarSize={22}
                        className="cursor-pointer"
                        onClick={(barData) => {
                          const src = (barData as { source?: LeadSource })?.source;
                          if (src) handleDrillBySource(src);
                        }}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Chart 6: Executive-Wise Lead Conversion */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="mb-4">
                <h3 className="font-display text-sm font-semibold text-[#142A48]">
                  {role === 'sales_executive'
                    ? 'My Lead Conversion'
                    : 'Executive-Wise Lead Conversion'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {role === 'sales_executive'
                    ? 'Your assigned leads vs. closed conversions'
                    : 'Assigned vs. converted leads by sales executive'}
                </p>
              </div>

              {executiveChartData.length === 0 ? (
                <div className="h-[220px] flex items-center justify-center text-xs text-slate-500">
                  No executive conversion records in this period.
                </div>
              ) : (
                <div className="h-[220px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={executiveChartData}
                      margin={{ top: 6, right: 8, left: -12, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" />
                      <XAxis
                        dataKey="shortName"
                        tick={{ fill: '#475569', fontSize: 11 }}
                        axisLine={{ stroke: '#CBD5E1' }}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fill: '#64748B', fontSize: 11 }}
                        axisLine={false}
                        tickLine={false}
                        width={36}
                      />
                      <Tooltip
                        cursor={{ fill: '#F5F7FA' }}
                        contentStyle={{
                          borderRadius: '8px',
                          border: '1px solid #E2E8F0',
                          fontSize: '12px',
                        }}
                        labelFormatter={(_label, payload) => {
                          const row = payload?.[0]?.payload as {
                            fullName?: string;
                            conversionRate?: number;
                          };
                          return row?.fullName
                            ? `${row.fullName} · ${(row.conversionRate || 0).toFixed(1)}% conv.`
                            : '';
                        }}
                      />
                      <Bar
                        dataKey="assignedLeads"
                        name="Assigned"
                        fill={brandPrimary}
                        radius={[4, 4, 0, 0]}
                        maxBarSize={24}
                      />
                      <Bar
                        dataKey="convertedLeads"
                        name="Converted"
                        fill="#16A34A"
                        radius={[4, 4, 0, 0]}
                        maxBarSize={24}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
              <div className="mt-2.5 flex items-center gap-4 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-xs inline-block"
                    style={{ backgroundColor: brandPrimary }}
                  />
                  Assigned Leads
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs inline-block bg-emerald-600" />
                  Converted Leads
                </span>
              </div>
            </div>
          </div>

          {/* SALES TEAM PERFORMANCE TABLE (12 Columns, Sortable, Paginated, Mobile-Ready) */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#142A48]">
                  {role === 'sales_executive'
                    ? 'My Performance Summary'
                    : `Sales Team Performance (${sortedTeamRows.length})`}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Active temperatures exclude Converted &amp; Lost · Click any executive to filter
                  leads
                </p>
              </div>
              {totalTeamPages > 1 && (
                <div className="flex items-center gap-2 text-xs text-slate-600 shrink-0">
                  <span className="font-mono-num">
                    Page {teamPage + 1} / {totalTeamPages}
                  </span>
                  <button
                    type="button"
                    disabled={teamPage === 0}
                    onClick={() => setTeamPage((p) => Math.max(0, p - 1))}
                    aria-label="Previous team page"
                    className="p-1 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={teamPage + 1 >= totalTeamPages}
                    onClick={() => setTeamPage((p) => Math.min(totalTeamPages - 1, p + 1))}
                    aria-label="Next team page"
                    className="p-1 border border-slate-200 rounded hover:bg-slate-50 disabled:opacity-40"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>

            {pagedTeamRows.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No sales performance records for the selected filters.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[960px]">
                  <thead>
                    <tr className="bg-[#F5F7FA] border-b border-slate-200 text-[11px] font-medium text-slate-500">
                      <th className="py-2.5 px-4 sticky left-0 bg-[#F5F7FA] z-10 min-w-[165px]">
                        <button
                          type="button"
                          onClick={() => toggleTeamSort('executiveName')}
                          className="inline-flex items-center gap-1 hover:text-[#142A48]"
                        >
                          <span>Executive</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleTeamSort('assignedLeads')}
                          className="inline-flex items-center gap-1 hover:text-[#142A48]"
                        >
                          <span>Assigned</span>
                        </button>
                      </th>
                      <th className="py-2.5 px-2.5 text-right text-slate-600">Uncl.</th>
                      <th className="py-2.5 px-2.5 text-right text-blue-700">Cold</th>
                      <th className="py-2.5 px-2.5 text-right text-amber-700">Warm</th>
                      <th className="py-2.5 px-2.5 text-right text-red-700">
                        <button
                          type="button"
                          onClick={() => toggleTeamSort('hotLeads')}
                          className="hover:underline"
                        >
                          Hot
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right text-emerald-700">
                        <button
                          type="button"
                          onClick={() => toggleTeamSort('convertedLeads')}
                          className="hover:underline"
                        >
                          Converted
                        </button>
                      </th>
                      <th className="py-2.5 px-2.5 text-right">Lost</th>
                      <th className="py-2.5 px-3 text-right">Pending F/U</th>
                      <th className="py-2.5 px-3 text-right text-red-700">
                        <button
                          type="button"
                          onClick={() => toggleTeamSort('overdueHotLeads')}
                          className="hover:underline"
                        >
                          Overdue Hot
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => toggleTeamSort('conversionRate')}
                          className="inline-flex items-center gap-1 hover:text-[#142A48]"
                        >
                          <span>Conv. Rate</span>
                        </button>
                      </th>
                      <th className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => toggleTeamSort('convertedDealValue')}
                          className="inline-flex items-center gap-1 hover:text-[#142A48]"
                        >
                          <span>Converted Value</span>
                          <ArrowDownUp className="w-3 h-3" />
                        </button>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {pagedTeamRows.map((row) => (
                      <tr
                        key={row.executiveUid}
                        onClick={() => handleDrillByExecutive(row)}
                        className="hover:bg-[#F5F7FA]/85 cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-4 sticky left-0 bg-white group-hover:bg-[#F5F7FA]">
                          <p className="font-medium text-[#142A48] truncate max-w-[175px]">
                            {row.executiveName}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate max-w-[175px]">
                            {row.designation}
                          </p>
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num font-medium text-[#142A48]">
                          {row.assignedLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-slate-600">
                          {row.unclassifiedLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-blue-700">
                          {row.coldLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-amber-700">
                          {row.warmLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num font-medium text-red-700">
                          {row.hotLeads}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-emerald-700">
                          {row.convertedLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-slate-500">
                          {row.lostLeads}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num text-slate-700">
                          {row.pendingFollowUps}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono-num ${
                            row.overdueHotLeads > 0
                              ? 'text-red-700 font-semibold'
                              : 'text-slate-400'
                          }`}
                        >
                          {row.overdueHotLeads}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num font-medium text-[#142A48]">
                          {row.conversionRate.toFixed(1)}%
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono-num font-semibold text-emerald-700 whitespace-nowrap">
                          {formatCurrency(row.convertedDealValue, currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {isManagerOrAdmin && sortedTeamRows.length > 1 && (
                    <tfoot>
                      <tr className="bg-[#F5F7FA] border-t border-slate-200 text-xs font-semibold text-[#142A48]">
                        <td className="py-2.5 px-4 sticky left-0 bg-[#F5F7FA]">Total</td>
                        <td className="py-2.5 px-3 text-right font-mono-num">
                          {analytics.teamTotals.assignedLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-slate-600">
                          {analytics.teamTotals.unclassifiedLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-blue-700">
                          {analytics.teamTotals.coldLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-amber-700">
                          {analytics.teamTotals.warmLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-red-700">
                          {analytics.teamTotals.hotLeads}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num text-emerald-700">
                          {analytics.teamTotals.convertedLeads}
                        </td>
                        <td className="py-2.5 px-2.5 text-right font-mono-num text-slate-600">
                          {analytics.teamTotals.lostLeads}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num">
                          {analytics.teamTotals.pendingFollowUps}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num text-red-700">
                          {analytics.teamTotals.overdueHotLeads}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono-num">
                          {analytics.teamTotals.conversionRate.toFixed(1)}%
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono-num text-emerald-700 whitespace-nowrap">
                          {formatCurrency(analytics.teamTotals.convertedDealValue, currency)}
                        </td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
          </div>

          {/* Metric Definitions & Calculation Transparency */}
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 text-xs text-slate-600 grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <p className="font-medium text-[#142A48] mb-0.5">Conversion Rate Formula</p>
              <p className="leading-relaxed">
                Converted Leads ÷ Total Leads in selected period × 100 (
                <span className="font-mono-num font-medium text-[#142A48]">
                  {analytics.kpis.conversionRate.toFixed(1)}%
                </span>
                ). Closed Win Rate (Converted ÷ Closed):{' '}
                <span className="font-mono-num font-medium text-[#142A48]">
                  {analytics.kpis.closedWinRate.toFixed(1)}%
                </span>
                .
              </p>
            </div>
            <div>
              <p className="font-medium text-[#142A48] mb-0.5">
                Converted Deal Value vs. Collected Revenue
              </p>
              <p className="leading-relaxed">
                Converted Deal Value reflects booked deal value recorded on converted leads. It
                does not represent invoiced or actual cash revenue collected.
              </p>
            </div>
            <div>
              <p className="font-medium text-[#142A48] mb-0.5">Active Temperature Scope</p>
              <p className="leading-relaxed">
                Unclassified, Cold, Warm, and Hot KPI counts and charts strictly include active open
                leads only; Converted and Lost leads are excluded.
              </p>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

function KpiCard({
  label,
  value,
  subtext,
  valueClassName = 'text-[#142A48]',
  className = '',
  onClick,
}: {
  label: string;
  value: string;
  subtext: string;
  valueClassName?: string;
  className?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group bg-white border border-slate-200 hover:border-slate-400 rounded-xl p-3.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 ${className}`}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="text-xs text-slate-500 truncate">{label}</span>
        <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-slate-600 transition-colors shrink-0" />
      </div>
      <p className={`font-mono-num text-xl sm:text-2xl font-semibold truncate ${valueClassName}`}>
        {value}
      </p>
      <p className="text-[11px] text-slate-500 mt-1 truncate">{subtext}</p>
    </button>
  );
}
