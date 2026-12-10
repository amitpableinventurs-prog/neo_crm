import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  FolderOpen,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  Table2,
  X,
} from 'lucide-react';
import {
  appendLeadsToSheetTab,
  canRoleExportToGoogleSheets,
  clearGoogleSheetsAccessToken,
  connectGoogleSheetsAccount,
  createSpreadsheetWithLeads,
  extractSpreadsheetIdFromInput,
  fetchSpreadsheetMetadata,
  getGoogleSheetsAccessToken,
  getGoogleSheetsConnectedEmail,
  listGoogleSpreadsheets,
  overwriteSheetTabWithLeads,
  sanitizeSheetTabTitle,
  type GoogleDriveSpreadsheetFile,
  type GoogleSheetsTablePayload,
  type GoogleSpreadsheetMetadata,
} from '../lib/googleSheets';
import { logCompanyAudit } from '../services/crmService';
import type { Company, TenantRole } from '../types/crm';

export interface GoogleSheetsExportDatasetOption {
  id: string;
  label: string;
  description: string;
  payload: GoogleSheetsTablePayload;
}

interface GoogleSheetsExportModalProps {
  company: Company;
  role: TenantRole;
  modalTitle: string;
  modalSubtitle: string;
  defaultSpreadsheetTitle: string;
  defaultSheetTabTitle: string;
  defaultIncludePreamble?: boolean;
  datasetOptions: GoogleSheetsExportDatasetOption[];
  defaultDatasetId?: string;
  auditTargetId: string;
  auditContextLabel: string;
  onClose: () => void;
}

type ExportDestinationMode = 'create_new' | 'append_tab' | 'overwrite_tab';

interface PendingExportConfirmation {
  mode: ExportDestinationMode;
  targetTitle: string;
  targetTab: string;
  rowCount: number;
  columnCount: number;
  includePreamble: boolean;
  includeHeader: boolean;
  warning?: string;
}

interface ExportSuccessResult {
  spreadsheetTitle: string;
  sheetTitle: string;
  spreadsheetUrl: string;
  exportedRows: number;
  mode: ExportDestinationMode;
}

function GoogleGIcon() {
  return (
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      className="w-4 h-4 shrink-0"
      aria-hidden="true"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
      <path fill="none" d="M0 0h48v48H0z" />
    </svg>
  );
}

export function GoogleSheetsExportModal({
  company,
  role,
  modalTitle,
  modalSubtitle,
  defaultSpreadsheetTitle,
  defaultSheetTabTitle,
  defaultIncludePreamble = false,
  datasetOptions,
  defaultDatasetId,
  auditTargetId,
  auditContextLabel,
  onClose,
}: GoogleSheetsExportModalProps) {
  const isAuthorized = canRoleExportToGoogleSheets(role, company);

  // In-memory Google Workspace OAuth state
  const [accessToken, setAccessToken] = useState<string | null>(() => getGoogleSheetsAccessToken());
  const [connectedEmail, setConnectedEmail] = useState<string | null>(() =>
    getGoogleSheetsConnectedEmail()
  );
  const [connecting, setConnecting] = useState(false);

  // Selected dataset slice
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>(
    defaultDatasetId || datasetOptions[0]?.id || ''
  );

  const activeDataset = useMemo(
    () => datasetOptions.find((d) => d.id === selectedDatasetId) || datasetOptions[0],
    [datasetOptions, selectedDatasetId]
  );

  const payload = activeDataset?.payload;
  const hasPreamble = Boolean(payload?.preambleRows && payload.preambleRows.length > 0);
  const [includePreamble, setIncludePreamble] = useState<boolean>(
    defaultIncludePreamble && hasPreamble
  );

  // Export target configuration
  const [mode, setMode] = useState<ExportDestinationMode>('create_new');
  const [newSpreadsheetTitle, setNewSpreadsheetTitle] = useState<string>(defaultSpreadsheetTitle);
  const [newSheetTabTitle, setNewSheetTabTitle] = useState<string>(
    sanitizeSheetTabTitle(defaultSheetTabTitle, 'Export')
  );
  const [appendIncludeHeader, setAppendIncludeHeader] = useState<boolean>(false);

  // Existing spreadsheet browser & tab selector
  const [driveFiles, setDriveFiles] = useState<GoogleDriveSpreadsheetFile[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(false);
  const [driveSearch, setDriveSearch] = useState('');
  const [manualSheetInput, setManualSheetInput] = useState('');
  const [selectedMeta, setSelectedMeta] = useState<GoogleSpreadsheetMetadata | null>(null);
  const [selectedTabTitle, setSelectedTabTitle] = useState('');
  const [loadingMeta, setLoadingMeta] = useState(false);

  // Confirmation, execution, error & success states
  const [pendingConfirm, setPendingConfirm] = useState<PendingExportConfirmation | null>(null);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<ExportSuccessResult | null>(null);

  const loadDriveSpreadsheets = useCallback(
    async (token: string, queryText = '') => {
      setLoadingDrive(true);
      setError(null);
      try {
        const files = await listGoogleSpreadsheets(token, queryText);
        setDriveFiles(files);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Unable to list your Google Spreadsheets.';
        setError(message);
        if (!getGoogleSheetsAccessToken()) {
          setAccessToken(null);
          setConnectedEmail(null);
        }
      } finally {
        setLoadingDrive(false);
      }
    },
    []
  );

  useEffect(() => {
    if (accessToken && isAuthorized && mode !== 'create_new' && driveFiles.length === 0) {
      void loadDriveSpreadsheets(accessToken, '');
    }
  }, [accessToken, isAuthorized, mode, driveFiles.length, loadDriveSpreadsheets]);

  const handleConnectGoogle = async () => {
    setConnecting(true);
    setError(null);
    try {
      const { accessToken: token, user } = await connectGoogleSheetsAccount();
      setAccessToken(token);
      setConnectedEmail(user.email || null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Google sign-in was cancelled or failed. Please try again.'
      );
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnectGoogle = () => {
    clearGoogleSheetsAccessToken();
    setAccessToken(null);
    setConnectedEmail(null);
    setDriveFiles([]);
    setSelectedMeta(null);
    setSelectedTabTitle('');
    setPendingConfirm(null);
    setError(null);
  };

  const handleSelectExistingSpreadsheet = async (spreadsheetId: string) => {
    if (!accessToken) return;
    setLoadingMeta(true);
    setError(null);
    try {
      const meta = await fetchSpreadsheetMetadata(accessToken, spreadsheetId);
      setSelectedMeta(meta);
      setSelectedTabTitle(meta.sheets[0]?.title || '');
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load spreadsheet tabs. Verify you have access to this Google Sheet.'
      );
      if (!getGoogleSheetsAccessToken()) {
        setAccessToken(null);
        setConnectedEmail(null);
      }
    } finally {
      setLoadingMeta(false);
    }
  };

  const handleLoadManualUrl = () => {
    const id = extractSpreadsheetIdFromInput(manualSheetInput);
    if (!id) {
      setError('Enter a valid Google Sheets URL or Spreadsheet ID.');
      return;
    }
    void handleSelectExistingSpreadsheet(id);
  };

  const handleRequestConfirmation = () => {
    setError(null);
    if (!payload || payload.rowCount === 0) {
      setError('There are no rows available in the selected table to export.');
      return;
    }

    if (mode === 'create_new') {
      const cleanTitle = newSpreadsheetTitle.trim() || defaultSpreadsheetTitle;
      const cleanTab = sanitizeSheetTabTitle(newSheetTabTitle, 'Export');
      setPendingConfirm({
        mode: 'create_new',
        targetTitle: cleanTitle,
        targetTab: cleanTab,
        rowCount: payload.rowCount,
        columnCount: payload.headers.length,
        includePreamble: hasPreamble && includePreamble,
        includeHeader: true,
      });
      return;
    }

    if (!selectedMeta || !selectedTabTitle) {
      setError('Select an existing Google Spreadsheet and target tab before exporting.');
      return;
    }

    setPendingConfirm({
      mode,
      targetTitle: selectedMeta.title,
      targetTab: selectedTabTitle,
      rowCount: payload.rowCount,
      columnCount: payload.headers.length,
      includePreamble: mode === 'overwrite_tab' && hasPreamble && includePreamble,
      includeHeader: mode === 'overwrite_tab' ? true : appendIncludeHeader,
      warning:
        mode === 'overwrite_tab'
          ? `This will clear all existing cell values in tab "${selectedTabTitle}" before writing the exported table.`
          : undefined,
    });
  };

  const handleConfirmExecuteExport = async () => {
    if (!accessToken || !payload || !pendingConfirm) return;
    setExporting(true);
    setError(null);

    try {
      if (pendingConfirm.mode === 'create_new') {
        const created = await createSpreadsheetWithLeads({
          accessToken,
          spreadsheetTitle: pendingConfirm.targetTitle,
          sheetTitle: pendingConfirm.targetTab,
          headers: payload.headers,
          rows: payload.rows,
          preambleRows: payload.preambleRows,
          footerRows: payload.footerRows,
          includePreamble: pendingConfirm.includePreamble,
        });

        setSuccess({
          spreadsheetTitle: pendingConfirm.targetTitle,
          sheetTitle: pendingConfirm.targetTab,
          spreadsheetUrl: created.spreadsheetUrl,
          exportedRows: created.updatedRows,
          mode: 'create_new',
        });
      } else if (pendingConfirm.mode === 'append_tab' && selectedMeta) {
        const res = await appendLeadsToSheetTab({
          accessToken,
          spreadsheetId: selectedMeta.spreadsheetId,
          sheetTitle: pendingConfirm.targetTab,
          headers: payload.headers,
          rows: payload.rows,
          includeHeader: pendingConfirm.includeHeader,
          footerRows: payload.footerRows,
          includePreamble: false,
        });

        setSuccess({
          spreadsheetTitle: selectedMeta.title,
          sheetTitle: pendingConfirm.targetTab,
          spreadsheetUrl: selectedMeta.spreadsheetUrl,
          exportedRows: res.updatedRows,
          mode: 'append_tab',
        });
      } else if (pendingConfirm.mode === 'overwrite_tab' && selectedMeta) {
        const res = await overwriteSheetTabWithLeads({
          accessToken,
          spreadsheetId: selectedMeta.spreadsheetId,
          sheetTitle: pendingConfirm.targetTab,
          headers: payload.headers,
          rows: payload.rows,
          preambleRows: payload.preambleRows,
          footerRows: payload.footerRows,
          includePreamble: pendingConfirm.includePreamble,
        });

        setSuccess({
          spreadsheetTitle: selectedMeta.title,
          sheetTitle: pendingConfirm.targetTab,
          spreadsheetUrl: selectedMeta.spreadsheetUrl,
          exportedRows: res.updatedRows,
          mode: 'overwrite_tab',
        });
      }

      setPendingConfirm(null);

      // Non-blocking audit log for Client Admins (no PII stored)
      if (role === 'client_admin') {
        void logCompanyAudit({
          companyId: company.id,
          action: 'google_sheets_export',
          targetType: 'integration',
          targetId: auditTargetId,
          summary: `Exported ${payload.rowCount} row(s) from ${auditContextLabel} to Google Sheets (${pendingConfirm.mode}).`,
        }).catch(() => {
          // Audit logging should never block an already-completed Google Sheets export.
        });
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to export data table to Google Sheets. Please try again.'
      );
      if (!getGoogleSheetsAccessToken()) {
        setAccessToken(null);
        setConnectedEmail(null);
        setPendingConfirm(null);
      }
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#142A48]/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-xl border border-slate-200 max-w-3xl w-full shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 bg-[#F5F7FA] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-emerald-700 flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <h3 className="font-display text-base font-semibold text-[#142A48] truncate">
                {modalTitle}
              </h3>
              <p className="text-xs text-slate-500 truncate">{modalSubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Google Sheets export modal"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 space-y-5 max-h-[76vh] overflow-y-auto">
          {!isAuthorized ? (
            <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Export Permission Restricted</p>
                <p className="mt-1">
                  Your current role or company account status does not permit exporting to Google
                  Sheets. Contact your Client Administrator for assistance.
                </p>
              </div>
            </div>
          ) : (
            <>
              {error && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start justify-between gap-3">
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={() => setError(null)}
                    className="underline shrink-0"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {role === 'sales_executive' && (
                <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900 flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0 text-blue-700" />
                  <span>
                    Role-scoped export: as a Sales Executive, only records assigned to you in{' '}
                    <strong>{company.name}</strong> are included.
                  </span>
                </div>
              )}

              {/* SUCCESS STATE */}
              {success ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-6 space-y-4">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <h4 className="font-display text-sm font-semibold text-emerald-950">
                        Exported to Google Sheets Successfully
                      </h4>
                      <p className="text-xs text-emerald-900">
                        Wrote{' '}
                        <strong className="font-mono-num">{success.exportedRows}</strong> data row
                        {success.exportedRows === 1 ? '' : 's'} to{' '}
                        <strong>{success.spreadsheetTitle}</strong> (tab:{' '}
                        <strong>{success.sheetTitle}</strong>).
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <a
                      href={success.spreadsheetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors"
                    >
                      <span>Open in Google Sheets</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => setSuccess(null)}
                      className="px-3.5 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      Export Again
                    </button>
                  </div>
                </div>
              ) : !accessToken ? (
                /* STEP 1: OFFICIAL GOOGLE SIGN-IN CONNECT PROMPT */
                <div className="rounded-xl border border-slate-200 bg-[#F5F7FA] p-6 space-y-4 text-center">
                  <div className="w-11 h-11 rounded-xl bg-white border border-slate-200 flex items-center justify-center mx-auto">
                    <FileSpreadsheet className="w-5 h-5 text-emerald-700" />
                  </div>
                  <div className="max-w-md mx-auto space-y-1.5">
                    <h4 className="font-display text-sm font-semibold text-[#142A48]">
                      Connect Google Sheets to Export
                    </h4>
                    <p className="text-xs text-slate-600">
                      Sign in with your Google account to create a new Google Sheet or write to an
                      existing spreadsheet tab. Your OAuth token stays strictly in memory for this
                      session.
                    </p>
                  </div>
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      disabled={connecting}
                      onClick={() => void handleConnectGoogle()}
                      className="inline-flex items-center justify-center gap-2.5 h-10 px-4 rounded-md bg-white border border-[#747775] text-[#1F1F1F] text-sm font-medium shadow-xs hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50 transition-colors"
                    >
                      <GoogleGIcon />
                      <span>{connecting ? 'Connecting to Google...' : 'Sign in with Google'}</span>
                    </button>
                  </div>
                  {payload && (
                    <p className="text-[11px] text-slate-500">
                      Ready to export{' '}
                      <strong className="font-mono-num text-[#142A48]">{payload.rowCount}</strong>{' '}
                      row{payload.rowCount === 1 ? '' : 's'} across{' '}
                      <strong className="font-mono-num text-[#142A48]">
                        {payload.headers.length}
                      </strong>{' '}
                      columns.
                    </p>
                  )}
                </div>
              ) : pendingConfirm ? (
                /* STEP 3: EXPLICIT CONFIRMATION STEP BEFORE ANY GOOGLE SHEETS WRITE */
                <div className="rounded-xl border border-slate-300 bg-[#F8FAFC] p-5 space-y-4">
                  <div className="flex items-start gap-3">
                    <div
                      className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                        pendingConfirm.warning
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {pendingConfirm.warning ? (
                        <AlertTriangle className="w-4 h-4" />
                      ) : (
                        <ShieldCheck className="w-4 h-4" />
                      )}
                    </div>
                    <div>
                      <h4 className="font-display text-sm font-semibold text-[#142A48]">
                        Confirm Export to Google Sheets
                      </h4>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Review the exact spreadsheet target and row count before Neonage CRM writes
                        to your Google Drive.
                      </p>
                    </div>
                  </div>

                  {pendingConfirm.warning && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 font-medium">
                      {pendingConfirm.warning}
                    </div>
                  )}

                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-white border border-slate-200 rounded-lg p-4 text-xs">
                    <div>
                      <dt className="text-[11px] text-slate-500">Operation</dt>
                      <dd className="font-semibold text-[#142A48] mt-0.5">
                        {pendingConfirm.mode === 'create_new'
                          ? 'Create New Google Spreadsheet'
                          : pendingConfirm.mode === 'append_tab'
                          ? 'Append Rows to Existing Tab'
                          : 'Overwrite Existing Sheet Tab'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Google Account</dt>
                      <dd className="font-medium text-[#142A48] mt-0.5 truncate">
                        {connectedEmail || 'Authorized Google Session'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Spreadsheet Name</dt>
                      <dd className="font-medium text-[#142A48] mt-0.5">
                        {pendingConfirm.targetTitle}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Sheet Tab</dt>
                      <dd className="font-medium text-[#142A48] mt-0.5">
                        {pendingConfirm.targetTab}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Data Volume</dt>
                      <dd className="font-mono-num font-semibold text-[#142A48] mt-0.5">
                        {pendingConfirm.rowCount} row{pendingConfirm.rowCount === 1 ? '' : 's'} ×{' '}
                        {pendingConfirm.columnCount} columns
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-slate-500">Tenant & Safety</dt>
                      <dd className="text-slate-700 mt-0.5">
                        {company.name} · Formula-injection sanitized
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                /* STEP 2: CONFIGURE EXPORT DESTINATION & PREVIEW */
                <>
                  {/* Connected Google Account Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs">
                    <div className="flex items-center gap-2 text-emerald-950 min-w-0">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span className="truncate">
                        Connected to Google Sheets
                        {connectedEmail ? (
                          <>
                            {' '}
                            as <strong>{connectedEmail}</strong>
                          </>
                        ) : null}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleDisconnectGoogle}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-900 hover:underline shrink-0"
                    >
                      <LogOut className="w-3 h-3" />
                      <span>Disconnect</span>
                    </button>
                  </div>

                  {/* Optional Dataset Slice Selector (e.g., All Filtered / Current Page / Selected) */}
                  {datasetOptions.length > 1 && (
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-[#142A48]">
                        1. Table Rows to Export
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {datasetOptions.map((opt) => {
                          const selected = opt.id === activeDataset?.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={opt.payload.rowCount === 0}
                              onClick={() => setSelectedDatasetId(opt.id)}
                              className={`text-left p-2.5 rounded-lg border transition-colors disabled:opacity-45 ${
                                selected
                                  ? 'border-[#142A48] bg-[#F5F7FA] ring-1 ring-[#142A48]'
                                  : 'border-slate-200 bg-white hover:border-slate-300'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="text-xs font-semibold text-[#142A48] truncate">
                                  {opt.label}
                                </span>
                                <span className="font-mono-num text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 shrink-0">
                                  {opt.payload.rowCount}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">
                                {opt.description}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Destination Mode Selector */}
                  <div className="space-y-2">
                    <label className="block text-xs font-semibold text-[#142A48]">
                      {datasetOptions.length > 1 ? '2. Google Sheets Destination' : '1. Google Sheets Destination'}
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {(
                        [
                          {
                            id: 'create_new',
                            label: 'Create New Sheet',
                            desc: 'Creates a fresh spreadsheet in your Drive.',
                          },
                          {
                            id: 'append_tab',
                            label: 'Append to Existing',
                            desc: 'Adds rows to the bottom of a selected tab.',
                          },
                          {
                            id: 'overwrite_tab',
                            label: 'Overwrite Tab',
                            desc: 'Clears and replaces a selected sheet tab.',
                          },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setMode(opt.id);
                            setError(null);
                          }}
                          className={`text-left p-2.5 rounded-lg border transition-colors ${
                            mode === opt.id
                              ? 'border-emerald-700 bg-emerald-50/70 ring-1 ring-emerald-700'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <p className="text-xs font-semibold text-[#142A48]">{opt.label}</p>
                          <p className="text-[11px] text-slate-500 mt-0.5">{opt.desc}</p>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Destination Specific Controls */}
                  {mode === 'create_new' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 rounded-lg bg-[#F5F7FA] border border-slate-200">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          New Spreadsheet Title
                        </label>
                        <input
                          type="text"
                          value={newSpreadsheetTitle}
                          onChange={(e) => setNewSpreadsheetTitle(e.target.value)}
                          maxLength={140}
                          className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-600 mb-1">
                          Worksheet Tab Name
                        </label>
                        <input
                          type="text"
                          value={newSheetTabTitle}
                          onChange={(e) => setNewSheetTabTitle(e.target.value)}
                          maxLength={100}
                          className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3 p-4 rounded-lg bg-[#F5F7FA] border border-slate-200">
                      {/* Search Google Drive or Paste URL */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="flex items-center gap-1.5">
                          <div className="relative flex-1">
                            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={driveSearch}
                              onChange={(e) => setDriveSearch(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && accessToken) {
                                  void loadDriveSpreadsheets(accessToken, driveSearch);
                                }
                              }}
                              placeholder="Search your Google Sheets..."
                              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48]"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={loadingDrive}
                            onClick={() =>
                              accessToken && void loadDriveSpreadsheets(accessToken, driveSearch)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-lg text-[#142A48] hover:bg-slate-50 disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${loadingDrive ? 'animate-spin' : ''}`}
                            />
                            <span>Find</span>
                          </button>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={manualSheetInput}
                            onChange={(e) => setManualSheetInput(e.target.value)}
                            placeholder="Or paste Sheet URL / Spreadsheet ID"
                            className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48]"
                          />
                          <button
                            type="button"
                            disabled={loadingMeta}
                            onClick={handleLoadManualUrl}
                            className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-lg text-[#142A48] hover:bg-slate-50 disabled:opacity-50"
                          >
                            Load
                          </button>
                        </div>
                      </div>

                      {/* Drive Spreadsheet List */}
                      {loadingDrive ? (
                        <p className="text-xs text-slate-500 py-2">
                          Loading Google Spreadsheets from your Drive...
                        </p>
                      ) : driveFiles.length > 0 ? (
                        <div className="max-h-36 overflow-y-auto divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                          {driveFiles.map((file) => {
                            const isPicked = selectedMeta?.spreadsheetId === file.id;
                            return (
                              <button
                                key={file.id}
                                type="button"
                                onClick={() => void handleSelectExistingSpreadsheet(file.id)}
                                className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 transition-colors ${
                                  isPicked
                                    ? 'bg-emerald-50 text-emerald-950 font-medium'
                                    : 'hover:bg-slate-50 text-[#142A48]'
                                }`}
                              >
                                <span className="inline-flex items-center gap-2 min-w-0">
                                  <FolderOpen className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                  <span className="truncate">{file.name}</span>
                                </span>
                                {isPicked && (
                                  <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-700 shrink-0">
                                    Selected
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-500">
                          No matching spreadsheets listed. Search above or paste a spreadsheet URL.
                        </p>
                      )}

                      {/* Dynamic Tab Selector (never assumes "Sheet1") */}
                      {loadingMeta && (
                        <p className="text-xs text-slate-500">Fetching worksheet tabs...</p>
                      )}
                      {selectedMeta && !loadingMeta && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Target Sheet Tab ({selectedMeta.title})
                            </label>
                            <select
                              aria-label="Select target Google Sheet tab"
                              value={selectedTabTitle}
                              onChange={(e) => setSelectedTabTitle(e.target.value)}
                              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48]"
                            >
                              {selectedMeta.sheets.map((tab) => (
                                <option key={tab.sheetId} value={tab.title}>
                                  {tab.title}
                                </option>
                              ))}
                            </select>
                          </div>

                          {mode === 'append_tab' && (
                            <div className="flex items-end">
                              <label className="flex items-center gap-2 px-3 py-2 text-xs text-slate-700 bg-white border border-slate-200 rounded-lg w-full cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={appendIncludeHeader}
                                  onChange={(e) => setAppendIncludeHeader(e.target.checked)}
                                />
                                <span>Include column headers before appended rows</span>
                              </label>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Metadata Header Option */}
                  {hasPreamble && mode !== 'append_tab' && (
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={includePreamble}
                        onChange={(e) => setIncludePreamble(e.target.checked)}
                      />
                      <span>
                        Include summary header block (Company name, period, generation date &
                        applied filters)
                      </span>
                    </label>
                  )}

                  {/* Compact Table Preview Strip */}
                  {payload && (
                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="px-3.5 py-2 bg-[#F8FAFC] border-b border-slate-200 flex items-center justify-between gap-2 text-[11px] text-slate-600">
                        <span className="inline-flex items-center gap-1.5 font-medium text-[#142A48]">
                          <Table2 className="w-3.5 h-3.5 text-slate-500" />
                          <span>
                            Export Preview ({payload.rowCount} row
                            {payload.rowCount === 1 ? '' : 's'} × {payload.headers.length} columns)
                          </span>
                        </span>
                        <span className="text-slate-500">Formula-injection protection active</span>
                      </div>
                      {payload.rowCount === 0 ? (
                        <p className="p-4 text-xs text-slate-500 text-center">
                          No rows match the current table filters.
                        </p>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left border-collapse text-[11px]">
                            <thead>
                              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                                {payload.headers.slice(0, 6).map((h) => (
                                  <th key={h} className="py-1.5 px-2.5 font-semibold whitespace-nowrap">
                                    {h}
                                  </th>
                                ))}
                                {payload.headers.length > 6 && (
                                  <th className="py-1.5 px-2.5 font-normal text-slate-400 whitespace-nowrap">
                                    +{payload.headers.length - 6} more
                                  </th>
                                )}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-slate-700">
                              {payload.rows.slice(0, 3).map((row, idx) => (
                                <tr key={idx}>
                                  {row.slice(0, 6).map((cell, cIdx) => (
                                    <td
                                      key={cIdx}
                                      className="py-1.5 px-2.5 max-w-[160px] truncate"
                                    >
                                      {String(cell ?? '') || '—'}
                                    </td>
                                  ))}
                                  {payload.headers.length > 6 && (
                                    <td className="py-1.5 px-2.5 text-slate-400">…</td>
                                  )}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-[#F5F7FA] flex items-center justify-end gap-2">
          {pendingConfirm ? (
            <>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setPendingConfirm(null)}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-[#142A48] disabled:opacity-40"
              >
                Back
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleConfirmExecuteExport()}
                className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-40 ${
                  pendingConfirm.warning
                    ? 'bg-amber-700 hover:bg-amber-800'
                    : 'bg-emerald-700 hover:bg-emerald-800'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>
                  {exporting
                    ? 'Exporting to Google Sheets...'
                    : 'Confirm & Export to Google Sheets'}
                </span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-[#142A48]"
              >
                {success ? 'Done' : 'Cancel'}
              </button>
              {isAuthorized && accessToken && !success && (
                <button
                  type="button"
                  disabled={!payload || payload.rowCount === 0}
                  onClick={handleRequestConfirmation}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-40"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>
                    Review & Export ({payload?.rowCount || 0} Row
                    {payload?.rowCount === 1 ? '' : 's'})
                  </span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
