import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Building2,
  Download,
  FileSpreadsheet,
  Filter,
  Printer,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { DASHBOARD_DATE_PRESETS } from '../lib/dashboardAnalytics';
import { UNASSIGNED_NAME, UNASSIGNED_UID } from '../lib/leadImportExport';
import {
  buildReportCsv,
  DEFAULT_REPORT_FILTERS,
  describeAppliedFilters,
  extractUniqueReportCampaigns,
  generateReport,
  REPORT_DEFINITIONS,
} from '../lib/reportingEngine';
import {
  formatCurrency,
  LEAD_SOURCES,
  LEAD_TEMPERATURE_META,
} from '../lib/validation';
import type {
  Company,
  CompanyMember,
  CurrencyCode,
  FollowUp,
  Lead,
  LeadSource,
  LeadTemperature,
  ReportFilters,
  ReportTypeId,
  TenantRole,
} from '../types/crm';

import {
  buildReportTableForGoogleSheets,
  canRoleExportToGoogleSheets,
} from '../lib/googleSheets';
import { GoogleSheetsExportModal } from './GoogleSheetsExportModal';
import { LeadExportModal } from './LeadExportModal';

function formatCompactAxisCurrency(val: number, currency: CurrencyCode): string {
  if (val >= 10000000 && currency === 'INR') return `₹${(val / 10000000).toFixed(1)}Cr`;
  if (val >= 100000 && currency === 'INR') return `₹${(val / 100000).toFixed(1)}L`;
  if (val >= 1000) return `${currency === 'INR' ? '₹' : ''}${(val / 1000).toFixed(0)}k`;
  return formatCurrency(val, currency);
}

interface ReportsViewProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  leads: Lead[];
  followUps: FollowUp[];
  members: CompanyMember[];
}

const TEMPERATURE_OPTIONS: LeadTemperature[] = ['unclassified', 'cold', 'warm', 'hot'];

export function ReportsView({
  company,
  role,
  currentUid,
  leads,
  followUps,
  members,
}: ReportsViewProps) {
  const { resolvedLogoUrl } = useAuth();
  const [activeReportId, setActiveReportId] = useState<ReportTypeId>('daily_leads');
  const [filters, setFilters] = useState<ReportFilters>(DEFAULT_REPORT_FILTERS);
  const [showRawExportModal, setShowRawExportModal] = useState(false);
  const [showSheetsExportModal, setShowSheetsExportModal] = useState(false);
  const canExportGoogleSheets = canRoleExportToGoogleSheets(role, company);

  const currency = company.currency || 'INR';
  const primaryColor = company.brandPrimaryColor || '#142A48';
  const accentColor = company.brandAccentColor || '#D4AF37';

  const activeMembers = useMemo(
    () => members.filter((m) => m.status !== 'inactive'),
    [members]
  );

  const uniqueCampaigns = useMemo(() => extractUniqueReportCampaigns(leads), [leads]);

  const stages = useMemo(() => {
    const base = Array.isArray(company.pipelineStages) ? [...company.pipelineStages] : [];
    for (const l of leads) {
      if (l.stage && !base.includes(l.stage)) base.push(l.stage);
    }
    return base;
  }, [company.pipelineStages, leads]);

  const report = useMemo(
    () =>
      generateReport({
        reportId: activeReportId,
        company,
        leads,
        followUps,
        members,
        filters,
        role,
        currentUid,
      }),
    [activeReportId, company, leads, followUps, members, filters, role, currentUid]
  );

  const appliedFiltersSummary = useMemo(
    () => describeAppliedFilters(filters, members, role),
    [filters, members, role]
  );

  const reportSheetsDatasetOptions = useMemo(() => {
    if (!showSheetsExportModal) return [];
    return [
      {
        id: report.reportId,
        label: report.title,
        description: `${report.periodLabel} · ${appliedFiltersSummary}`,
        payload: buildReportTableForGoogleSheets({
          report,
          companyName: company.name,
          appliedFiltersSummary,
          role,
        }),
      },
    ];
  }, [showSheetsExportModal, report, company.name, appliedFiltersSummary, role]);

  const hasNonDefaultFilters =
    filters.datePreset !== DEFAULT_REPORT_FILTERS.datePreset ||
    filters.customFrom !== '' ||
    filters.customTo !== '' ||
    filters.executiveUid !== 'all' ||
    filters.source !== 'all' ||
    filters.campaign !== 'all' ||
    filters.temperature !== 'all' ||
    filters.stage !== 'all';

  const handleResetFilters = () => {
    setFilters(DEFAULT_REPORT_FILTERS);
  };

  const handleDownloadReportCsv = () => {
    const csv = buildReportCsv({
      report,
      companyName: company.name,
      appliedFiltersSummary,
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeSlug = company.id.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `${safeSlug}_${report.reportId}_${dateStamp}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="space-y-5 print:space-y-4">
      {/* Top Action Header (hidden when printing) */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 no-print">
        <div>
          <h2 className="font-display text-lg font-semibold text-[#142A48]">
            Essential Sales Reports
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Live analytics for <span className="font-medium text-[#142A48]">{company.name}</span>
            {role === 'sales_executive'
              ? ' · Scoped strictly to your assigned leads and follow-ups'
              : ' · Full company tenant scope'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadReportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white rounded-lg hover:opacity-95 whitespace-nowrap"
            style={{ backgroundColor: primaryColor }}
          >
            <Download className="w-3.5 h-3.5" />
            Download Report CSV
          </button>
          {canExportGoogleSheets && (
            <button
              type="button"
              disabled={report.rows.length === 0}
              onClick={() => setShowSheetsExportModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-45 whitespace-nowrap transition-colors"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Export to Google Sheets
            </button>
          )}
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            Print / Save PDF
          </button>
          <button
            type="button"
            onClick={() => setShowRawExportModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            Export Raw Leads
          </button>
        </div>
      </div>

      {/* Report Selector Tabs (8 Essential Reports — hidden when printing) */}
      <div className="bg-white border border-slate-200 rounded-xl p-1.5 no-print">
        <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-1">
          {REPORT_DEFINITIONS.map((def) => {
            const isSelected = activeReportId === def.id;
            return (
              <button
                key={def.id}
                type="button"
                onClick={() => setActiveReportId(def.id)}
                className={`px-2.5 py-2 rounded-lg text-left transition-colors ${
                  isSelected
                    ? 'text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-[#142A48]'
                }`}
                style={isSelected ? { backgroundColor: primaryColor } : undefined}
              >
                <p
                  className={`text-[10px] font-mono-num font-semibold ${
                    isSelected ? 'text-white/75' : 'text-slate-400'
                  }`}
                >
                  0{def.number}
                </p>
                <p className="text-xs font-medium truncate mt-0.5">{def.shortTitle}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 6-Dimensional Filter Bar (hidden when printing) */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 no-print">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#142A48]">
            <Filter className="w-3.5 h-3.5 text-slate-500" />
            <span>Report Filters</span>
          </div>
          {hasNonDefaultFilters && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-[#142A48]"
            >
              <RotateCcw className="w-3 h-3" />
              Reset Filters
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-2.5">
          {/* 1. Date Range Preset */}
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Date Range
            </label>
            <select
              aria-label="Date Range"
              value={filters.datePreset}
              onChange={(e) =>
                setFilters((f) => ({
                  ...f,
                  datePreset: e.target.value as ReportFilters['datePreset'],
                }))
              }
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
            >
              {DASHBOARD_DATE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          {/* 2. Sales Executive */}
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Sales Executive
            </label>
            {role === 'sales_executive' ? (
              <div className="w-full px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-600 truncate">
                My Assigned Records
              </div>
            ) : (
              <select
                aria-label="Sales Executive"
                value={filters.executiveUid}
                onChange={(e) => setFilters((f) => ({ ...f, executiveUid: e.target.value }))}
                className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
              >
                <option value="all">All Executives</option>
                {activeMembers.map((m) => (
                  <option key={m.uid || m.id} value={m.uid || m.id}>
                    {m.displayName}
                  </option>
                ))}
                <option value={UNASSIGNED_UID}>{UNASSIGNED_NAME}</option>
              </select>
            )}
          </div>

          {/* 3. Lead Source */}
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Lead Source
            </label>
            <select
              aria-label="Lead Source"
              value={filters.source}
              onChange={(e) =>
                setFilters((f) => ({ ...f, source: e.target.value as 'all' | LeadSource }))
              }
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
            >
              <option value="all">All Sources</option>
              {LEAD_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          {/* 4. Campaign */}
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Campaign</label>
            <select
              aria-label="Campaign"
              value={filters.campaign}
              onChange={(e) => setFilters((f) => ({ ...f, campaign: e.target.value }))}
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
            >
              <option value="all">All Campaigns</option>
              {uniqueCampaigns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {/* 5. Lead Temperature */}
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Temperature
            </label>
            <select
              aria-label="Lead Temperature"
              value={filters.temperature}
              onChange={(e) =>
                setFilters((f) => ({
                  ...f,
                  temperature: e.target.value as 'all' | LeadTemperature,
                }))
              }
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
            >
              <option value="all">All Temperatures</option>
              {TEMPERATURE_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {LEAD_TEMPERATURE_META[t].label}
                </option>
              ))}
            </select>
          </div>

          {/* 6. Sales Stage */}
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">
              Sales Stage
            </label>
            <select
              aria-label="Sales Stage"
              value={filters.stage}
              onChange={(e) => setFilters((f) => ({ ...f, stage: e.target.value }))}
              className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
            >
              <option value="all">All Stages</option>
              {stages.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Custom Date Range Pickers */}
        {filters.datePreset === 'custom' && (
          <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-600">From</label>
              <input
                type="date"
                value={filters.customFrom}
                onChange={(e) => setFilters((f) => ({ ...f, customFrom: e.target.value }))}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg text-[#142A48]"
              />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-600">To</label>
              <input
                type="date"
                value={filters.customTo}
                onChange={(e) => setFilters((f) => ({ ...f, customTo: e.target.value }))}
                className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg text-[#142A48]"
              />
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          PRINTABLE / SCREEN REPORT DOCUMENT SURFACE
      ===================================================================== */}
      <section className="bg-white border border-slate-200 rounded-xl print:border-0 print:rounded-none overflow-hidden">
        {/* Branded Report Masthead (always visible on screen & print) */}
        <div
          className="px-6 py-5 border-b border-slate-200 print:px-0 print:pt-0"
          style={{ borderTopWidth: '3px', borderTopColor: primaryColor }}
        >
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
            <div className="flex items-start gap-3.5">
              {resolvedLogoUrl ? (
                <img
                  src={resolvedLogoUrl}
                  alt={`${company.name} logo`}
                  referrerPolicy="no-referrer"
                  className="w-11 h-11 rounded-lg object-cover border border-slate-200 bg-white shrink-0"
                />
              ) : (
                <div
                  className="w-11 h-11 rounded-lg flex items-center justify-center shrink-0"
                  style={{ backgroundColor: primaryColor }}
                >
                  <Building2 className="w-5 h-5" style={{ color: accentColor }} />
                </div>
              )}
              <div>
                <p className="text-xs font-semibold tracking-wide uppercase text-slate-500">
                  {company.name}
                </p>
                <h3 className="font-display text-xl font-semibold text-[#142A48] mt-0.5">
                  {report.title}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">{report.subtitle}</p>
              </div>
            </div>

            <div className="text-xs text-slate-600 sm:text-right space-y-1 shrink-0">
              <p>
                <span className="text-slate-400">Reporting Period:</span>{' '}
                <span className="font-medium text-[#142A48]">{report.periodLabel}</span>
              </p>
              <p>
                <span className="text-slate-400">Generated On:</span>{' '}
                <span className="font-mono-num text-[#142A48]">{report.generatedAtDisplay}</span>
              </p>
              <p className="text-[11px] text-slate-500">
                <span className="text-slate-400">Filters:</span> {appliedFiltersSummary}
              </p>
            </div>
          </div>
        </div>

        {/* Relevant Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200 print-break-avoid">
          {report.kpis.map((kpi) => (
            <div key={kpi.label} className="px-5 py-4 print:px-3 print:py-3">
              <p className="text-[11px] font-medium text-slate-500">{kpi.label}</p>
              <p
                className={`font-display text-2xl font-semibold font-mono-num mt-1 ${
                  kpi.tone === 'positive'
                    ? 'text-emerald-700'
                    : kpi.tone === 'danger'
                    ? 'text-rose-700'
                    : kpi.tone === 'warning'
                    ? 'text-amber-700'
                    : 'text-[#142A48]'
                }`}
              >
                {kpi.value}
              </p>
              {kpi.subtext && <p className="text-[11px] text-slate-500 mt-0.5">{kpi.subtext}</p>}
            </div>
          ))}
        </div>

        {/* Visual Summary Bar Chart */}
        {report.chartData.length > 0 && (
          <div className="px-6 py-5 border-b border-slate-200 print:px-0 print-break-avoid">
            <h4 className="font-display text-xs font-semibold uppercase tracking-wide text-slate-500 mb-3">
              {report.chartTitle || 'Summary Breakdown'}
            </h4>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={report.chartData}
                  margin={{ top: 8, right: 16, left: 0, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={{ stroke: '#CBD5E1' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#475569' }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(val) =>
                      report.chartValueFormat === 'currency'
                        ? formatCompactAxisCurrency(Number(val), currency)
                        : String(val)
                    }
                  />
                  <Tooltip
                    formatter={(value: unknown) => {
                      const num = Number(value || 0);
                      return report.chartValueFormat === 'currency'
                        ? formatCurrency(num, currency)
                        : num.toLocaleString('en-IN');
                    }}
                    contentStyle={{
                      borderRadius: '8px',
                      border: '1px solid #E2E8F0',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="primary" radius={[4, 4, 0, 0]} maxBarSize={44}>
                    {report.chartData.map((entry, idx) => (
                      <Cell key={idx} fill={entry.color || primaryColor} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* Primary Report Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {report.columns.map((col) => (
                  <th
                    key={col.key}
                    className={`py-3 px-4 whitespace-nowrap ${
                      col.align === 'right' ? 'text-right' : 'text-left'
                    }`}
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {report.rows.length === 0 ? (
                <tr>
                  <td
                    colSpan={report.columns.length}
                    className="py-12 px-6 text-center text-slate-500"
                  >
                    No matching records found for the selected reporting period and filters.
                  </td>
                </tr>
              ) : (
                report.rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-50/80">
                    {report.columns.map((col, colIdx) => (
                      <td
                        key={col.key}
                        className={`py-2.5 px-4 ${
                          col.align === 'right'
                            ? 'text-right font-mono-num text-slate-700 whitespace-nowrap'
                            : colIdx === 0
                            ? 'font-medium text-[#142A48]'
                            : 'text-slate-600'
                        }`}
                      >
                        {String(row[col.key] ?? '—')}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
            {report.totalsRow && report.rows.length > 0 && (
              <tfoot>
                <tr className="bg-[#F8FAFC] border-t-2 border-slate-200 text-xs font-semibold text-[#142A48]">
                  {report.columns.map((col) => (
                    <td
                      key={col.key}
                      className={`py-3 px-4 ${
                        col.align === 'right' ? 'text-right font-mono-num whitespace-nowrap' : ''
                      }`}
                    >
                      {String(report.totalsRow![col.key] ?? '')}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {/* Report Footnote / Methodology & Print Footer */}
        <div className="px-6 py-3.5 bg-[#F8FAFC] border-t border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-[11px] text-slate-500 print:bg-white print:px-0">
          <span>
            {report.disclaimer ||
              `Generated directly from verified database records for ${company.name} (${report.recordCount} matching record${report.recordCount === 1 ? '' : 's'}).`}
          </span>
          <span className="shrink-0 font-mono-num">
            {company.name} · {report.generatedAtDisplay}
          </span>
        </div>
      </section>

      {showRawExportModal && (
        <LeadExportModal
          company={company}
          role={role}
          currentUid={currentUid}
          allLeads={leads}
          filteredLeads={leads}
          members={members}
          activeFilters={{
            search: '',
            temperature: filters.temperature,
            stage: filters.stage,
            source: filters.source,
            campaign: filters.campaign,
            executiveUid: filters.executiveUid,
            status: 'all',
            followUpStatus: 'all',
            dateFrom: report.dateRange.fromYmd,
            dateTo: report.dateRange.toYmd,
            showArchived: false,
          }}
          onClose={() => setShowRawExportModal(false)}
        />
      )}
      {showSheetsExportModal && canExportGoogleSheets && (
        <GoogleSheetsExportModal
          company={company}
          role={role}
          modalTitle="Export Report to Google Sheets"
          modalSubtitle={`${company.name} · ${report.title} (${report.periodLabel})`}
          defaultSpreadsheetTitle={`${company.name} — ${report.title} (${new Date().toISOString().slice(0, 10)})`}
          defaultSheetTabTitle={report.title}
          defaultIncludePreamble={true}
          datasetOptions={reportSheetsDatasetOptions}
          defaultDatasetId={report.reportId}
          auditTargetId={`report_${report.reportId}_google_sheets`}
          auditContextLabel={`${report.title} report table`}
          onClose={() => setShowSheetsExportModal(false)}
        />
      )}
    </div>
  );
}
