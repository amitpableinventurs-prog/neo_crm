import React, { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  buildLeadsExportRows,
  LEAD_EXPORT_HEADERS,
  selectLeadsForExport,
  UNASSIGNED_NAME,
  UNASSIGNED_UID,
} from '../lib/leadImportExport';
import { buildSafeCsv, buildXlsxBytes, triggerBrowserDownload } from '../lib/spreadsheet';
import type {
  Company,
  CompanyMember,
  ExportFormat,
  ExportPreset,
  Lead,
  TenantRole,
} from '../types/crm';

export interface ActiveLeadFiltersForExport {
  search?: string;
  showArchived?: boolean;
  dateFrom?: string;
  dateTo?: string;
  executiveUid?: string;
  temperature?: string;
  status?: string;
  stage?: string;
  source?: string;
  campaign?: string;
  followUpStatus?: string;
}

interface LeadExportModalProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  allLeads: Lead[];
  filteredLeads?: Lead[];
  activeFilters?: ActiveLeadFiltersForExport;
  members: CompanyMember[];
  defaultPreset?: ExportPreset;
  onClose: () => void;
}

const PRESET_OPTIONS: Array<{
  id: ExportPreset;
  label: string;
  description: string;
  badgeClass?: string;
}> = [
  {
    id: 'all_permitted',
    label: 'All Permitted Leads',
    description: 'Every active lead your role is authorized to access in this company.',
  },
  {
    id: 'filtered',
    label: 'Current Filtered Leads',
    description: 'Exports the exact leads matching your current search and filter view.',
  },
  {
    id: 'executive',
    label: 'Executive-wise Leads',
    description: 'Export leads assigned to a specific sales executive or unassigned pool.',
  },
  {
    id: 'cold',
    label: 'Cold Leads',
    description: 'Leads classified as Cold (low immediate purchase intent).',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  {
    id: 'warm',
    label: 'Warm Leads',
    description: 'Leads classified as Warm (interested prospects evaluating purchase).',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  {
    id: 'hot',
    label: 'Hot Leads',
    description: 'Leads classified as Hot (high purchase intent, close to conversion).',
    badgeClass: 'bg-red-50 text-red-800 border-red-200',
  },
  {
    id: 'converted',
    label: 'Converted Leads',
    description: 'Leads marked Converted / Closed Won.',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
];

export function LeadExportModal({
  company,
  role,
  currentUid,
  allLeads,
  filteredLeads,
  activeFilters,
  members,
  defaultPreset = 'all_permitted',
  onClose,
}: LeadExportModalProps) {
  const { getIdTokenHeader } = useAuth();
  const canPickAnyExecutive = role === 'client_admin' || role === 'sales_manager';
  const activeMembers = useMemo(() => members.filter((m) => m.status === 'active'), [members]);

  const [preset, setPreset] = useState<ExportPreset>(defaultPreset);
  const [format, setFormat] = useState<ExportFormat>('csv');
  const [executiveUid, setExecutiveUid] = useState<string>(
    canPickAnyExecutive ? activeMembers[0]?.uid || activeMembers[0]?.id || UNASSIGNED_UID : currentUid
  );
  const [includeArchived, setIncludeArchived] = useState<boolean>(
    Boolean(activeFilters?.showArchived)
  );
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visiblePresets = useMemo(
    () =>
      PRESET_OPTIONS.filter((p) => {
        if (p.id === 'filtered' && !filteredLeads) return false;
        return true;
      }),
    [filteredLeads]
  );

  const previewLeads = useMemo(
    () =>
      selectLeadsForExport({
        allPermittedLeads: allLeads,
        filteredLeads: filteredLeads || allLeads,
        role,
        currentUid,
        preset,
        executiveUid,
        includeArchived,
      }),
    [allLeads, filteredLeads, role, currentUid, preset, executiveUid, includeArchived]
  );

  const handleExport = async () => {
    setExporting(true);
    setError(null);
    const safeCompany = company.id.replace(/[^a-zA-Z0-9_-]/g, '');
    const dateTag = new Date().toISOString().slice(0, 10);

    try {
      if (format === 'xlsx') {
        const rows = buildLeadsExportRows(previewLeads);
        const bytes = buildXlsxBytes(`${preset}_leads`, LEAD_EXPORT_HEADERS, rows, {
          neutralizeFormulas: true,
        });
        const blob = new Blob([bytes.buffer as ArrayBuffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        triggerBrowserDownload(blob, `${safeCompany}_${preset}_leads_${dateTag}.xlsx`);
        onClose();
        return;
      }

      // CSV format: prefer server-verified, role-scoped endpoint for company-authoritative CSV
      const queryParams = new URLSearchParams();
      queryParams.set('preset', preset);
      if (includeArchived) queryParams.set('includeArchived', 'true');
      if (preset === 'executive' && canPickAnyExecutive && executiveUid) {
        queryParams.set('executiveUid', executiveUid);
      } else if (preset === 'filtered' && activeFilters) {
        if (activeFilters.executiveUid && activeFilters.executiveUid !== 'all') {
          queryParams.set('executiveUid', activeFilters.executiveUid);
        }
        if (activeFilters.temperature && activeFilters.temperature !== 'all') {
          queryParams.set('temperature', activeFilters.temperature);
        }
        if (activeFilters.stage && activeFilters.stage !== 'all') {
          queryParams.set('stage', activeFilters.stage);
        }
        if (activeFilters.source && activeFilters.source !== 'all') {
          queryParams.set('source', activeFilters.source);
        }
        if (activeFilters.campaign && activeFilters.campaign !== 'all') {
          queryParams.set('campaign', activeFilters.campaign);
        }
        if (activeFilters.dateFrom) queryParams.set('dateFrom', activeFilters.dateFrom);
        if (activeFilters.dateTo) queryParams.set('dateTo', activeFilters.dateTo);
        if (activeFilters.search) queryParams.set('search', activeFilters.search);
      }

      let csvText = '';
      try {
        const authHeader = await getIdTokenHeader();
        const res = await fetch(`/api/tenant/export-leads?${queryParams.toString()}`, {
          method: 'GET',
          headers: { Authorization: authHeader },
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || 'Server denied CSV export.');
        }
        csvText = await res.text();
      } catch (serverErr) {
        // Only fall back to local formula-safe CSV if server isn't reachable (never bypass 403/401)
        const msg = serverErr instanceof Error ? serverErr.message : '';
        if (msg.toLowerCase().includes('denied') || msg.toLowerCase().includes('permission')) {
          throw serverErr;
        }
        csvText = buildSafeCsv(LEAD_EXPORT_HEADERS, buildLeadsExportRows(previewLeads));
      }

      const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
      triggerBrowserDownload(blob, `${safeCompany}_${preset}_leads_${dateTag}.csv`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export leads.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#142A48]/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 bg-[#F5F7FA] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <Download className="w-4 h-4 text-white" />
            </div>
            <div>
              <h3 className="font-display text-base font-semibold text-[#142A48]">
                Export Company Leads
              </h3>
              <p className="text-xs text-slate-500">
                {company.name} · Formula-injection safe CSV & macro-free Excel (.xlsx)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
              {error}
            </div>
          )}

          {role === 'sales_executive' && (
            <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 text-blue-700" />
              <span>
                Role-scoped export: as a Sales Executive, exports strictly include only leads
                assigned to you.
              </span>
            </div>
          )}

          {/* Export Scope Presets */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-[#142A48]">
              1. Select Lead Segment to Export
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {visiblePresets.map((item) => {
                const selected = preset === item.id;
                const count = selectLeadsForExport({
                  allPermittedLeads: allLeads,
                  filteredLeads: filteredLeads || allLeads,
                  role,
                  currentUid,
                  preset: item.id,
                  executiveUid,
                  includeArchived,
                }).length;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPreset(item.id)}
                    className={`text-left p-3 rounded-lg border transition-colors ${
                      selected
                        ? 'border-[#142A48] bg-[#F5F7FA] ring-1 ring-[#142A48]'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#142A48]">{item.label}</span>
                      <span
                        className={`font-mono-num text-[11px] px-1.5 py-0.5 rounded border ${
                          item.badgeClass || 'bg-slate-100 text-slate-700 border-slate-200'
                        }`}
                      >
                        {count}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1">{item.description}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Executive Selector when Executive-wise is chosen */}
          {preset === 'executive' && (
            <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 space-y-2">
              <label className="block text-xs font-medium text-[#142A48]">
                Select Sales Executive
              </label>
              {canPickAnyExecutive ? (
                <select
                  aria-label="Select executive to export"
                  value={executiveUid}
                  onChange={(e) => setExecutiveUid(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white text-[#142A48]"
                >
                  {activeMembers.map((m) => (
                    <option key={m.id} value={m.uid || m.id}>
                      {m.displayName} ({m.role.replace('_', ' ')})
                    </option>
                  ))}
                  <option value={UNASSIGNED_UID}>{UNASSIGNED_NAME}</option>
                </select>
              ) : (
                <p className="text-xs text-slate-600">
                  Restricted to your own assigned leads.
                </p>
              )}
            </div>
          )}

          {/* File Format & Archive Option */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-[#142A48]">2. File Format</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setFormat('csv')}
                  className={`p-2.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 ${
                    format === 'csv'
                      ? 'border-[#142A48] bg-[#142A48] text-white'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>CSV (Safe)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFormat('xlsx')}
                  className={`p-2.5 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 ${
                    format === 'xlsx'
                      ? 'border-[#142A48] bg-[#142A48] text-white'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel (.xlsx)</span>
                </button>
              </div>
            </div>

            {preset !== 'filtered' && (
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[#142A48]">
                  3. Archived Leads
                </label>
                <label className="flex items-center gap-2 p-2.5 rounded-lg border border-slate-200 text-xs text-slate-700 cursor-pointer bg-white">
                  <input
                    type="checkbox"
                    checked={includeArchived}
                    onChange={(e) => setIncludeArchived(e.target.checked)}
                  />
                  <span>Include archived leads in export</span>
                </label>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between text-xs text-slate-600 bg-[#F5F7FA] border border-slate-200 rounded-lg px-4 py-2.5">
            <span>
              Ready to export{' '}
              <strong className="font-mono-num text-[#142A48]">{previewLeads.length}</strong>{' '}
              permitted lead{previewLeads.length === 1 ? '' : 's'}
            </span>
            <span className="text-[11px] text-slate-500">Formula-injection protection active</span>
          </div>
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 bg-[#F5F7FA] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-[#142A48]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={exporting || previewLeads.length === 0}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-40"
            style={{ backgroundColor: 'var(--brand-primary)' }}
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {exporting
                ? 'Preparing Export...'
                : `Export ${previewLeads.length} Lead${previewLeads.length === 1 ? '' : 's'} (${format.toUpperCase()})`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
