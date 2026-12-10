import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderOpen,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  analyzeImportRows,
  buildLeadsExportRows,
  LEAD_EXPORT_HEADERS,
  LEAD_IMPORT_FIELDS,
  suggestColumnMappings,
  UNASSIGNED_NAME,
  UNASSIGNED_UID,
  type ColumnMapping,
} from '../lib/leadImportExport';
import {
  appendLeadsToSheetTab,
  canRoleImportFromGoogleSheets,
  clearGoogleSheetsAccessToken,
  connectGoogleSheetsAccount,
  createSpreadsheetWithLeads,
  extractSpreadsheetIdFromInput,
  fetchSpreadsheetMetadata,
  getGoogleSheetsAccessToken,
  getGoogleSheetsConnectedEmail,
  listGoogleSpreadsheets,
  overwriteSheetTabWithLeads,
  readSheetTabValues,
  type GoogleDriveSpreadsheetFile,
  type GoogleSpreadsheetMetadata,
  type ParsedGoogleSheetData,
} from '../lib/googleSheets';
import { getLeadTemperature } from '../lib/validation';
import {
  executeBulkLeadImport,
  type BulkImportExecutionResult,
} from '../services/crmService';
import type {
  Company,
  CompanyMember,
  ImportAssignmentMode,
  ImportDuplicateMode,
  Lead,
  LeadImportField,
  TenantRole,
} from '../types/crm';

interface GoogleSheetsIntegrationPanelProps {
  company: Company;
  role: TenantRole;
  currentUserName: string;
  members: CompanyMember[];
  leads: Lead[];
  filteredLeads?: Lead[];
  onDataMutated?: () => void;
}

type SheetsWorkflowTab = 'import' | 'export';
type ExportDestinationMode = 'create_new' | 'append_tab' | 'overwrite_tab';
type ExportLeadSubset = 'active' | 'all' | 'hot' | 'filtered';

interface PendingWriteConfirmation {
  mode: ExportDestinationMode;
  targetTitle: string;
  targetTab: string;
  leadCount: number;
  summary: string;
  warning?: string;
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

export function GoogleSheetsIntegrationPanel({
  company,
  role,
  currentUserName,
  members,
  leads,
  filteredLeads,
  onDataMutated,
}: GoogleSheetsIntegrationPanelProps) {
  const canUseSheets = canRoleImportFromGoogleSheets(role, company);
  const activeMembers = useMemo(
    () => members.filter((m) => m.status === 'active'),
    [members]
  );

  // In-memory Google Workspace OAuth session state
  const [accessToken, setAccessToken] = useState<string | null>(() =>
    getGoogleSheetsAccessToken()
  );
  const [connectedEmail, setConnectedEmail] = useState<string | null>(() =>
    getGoogleSheetsConnectedEmail()
  );
  const [connecting, setConnecting] = useState(false);

  // Workflow navigation & status banners
  const [workflowTab, setWorkflowTab] = useState<SheetsWorkflowTab>('import');
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    sheetUrl?: string;
  } | null>(null);

  // Drive spreadsheet browser + direct URL/ID loader
  const [driveFiles, setDriveFiles] = useState<GoogleDriveSpreadsheetFile[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(false);
  const [driveSearch, setDriveSearch] = useState('');
  const [manualSheetInput, setManualSheetInput] = useState('');

  // Active spreadsheet metadata & sheet tab contents
  const [selectedMeta, setSelectedMeta] = useState<GoogleSpreadsheetMetadata | null>(null);
  const [selectedTabTitle, setSelectedTabTitle] = useState('');
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [sheetData, setSheetData] = useState<ParsedGoogleSheetData | null>(null);

  // Import mapping, duplicate handling & execution state
  const [columnMapping, setColumnMapping] = useState<ColumnMapping>({});
  const [assignmentMode, setAssignmentMode] = useState<ImportAssignmentMode>('mapped_column');
  const [selectedExecutiveUid, setSelectedExecutiveUid] = useState<string>(UNASSIGNED_UID);
  const [duplicateMode, setDuplicateMode] = useState<ImportDuplicateMode>('skip');
  const [selectedUpdateFields, setSelectedUpdateFields] = useState<LeadImportField[]>([
    'city',
    'productInterest',
    'notesSummary',
  ]);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ processed: number; total: number } | null>(
    null
  );
  const [importResult, setImportResult] = useState<BulkImportExecutionResult | null>(null);

  // Export configuration + mandatory explicit confirmation dialog state
  const [exportSubset, setExportSubset] = useState<ExportLeadSubset>(
    filteredLeads && filteredLeads.length > 0 && filteredLeads.length !== leads.length
      ? 'filtered'
      : 'active'
  );
  const [exportMode, setExportMode] = useState<ExportDestinationMode>('create_new');
  const [newSpreadsheetTitle, setNewSpreadsheetTitle] = useState(
    `${company.name} — CRM Leads (${new Date().toISOString().slice(0, 10)})`
  );
  const [newSheetTabName, setNewSheetTabName] = useState('CRM Leads');
  const [includeHeaderOnAppend, setIncludeHeaderOnAppend] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingWriteConfirmation | null>(null);
  const [exporting, setExporting] = useState(false);

  const loadDriveSpreadsheets = useCallback(
    async (token: string, queryText = '') => {
      setLoadingDrive(true);
      try {
        const files = await listGoogleSpreadsheets(token, queryText);
        setDriveFiles(files);
      } catch (err) {
        if (!getGoogleSheetsAccessToken()) {
          setAccessToken(null);
          setConnectedEmail(null);
        }
        setFeedback({
          type: 'error',
          text:
            err instanceof Error
              ? err.message
              : 'Unable to list Google Sheets files from Google Drive.',
        });
      } finally {
        setLoadingDrive(false);
      }
    },
    []
  );

  useEffect(() => {
    if (accessToken && canUseSheets) {
      void loadDriveSpreadsheets(accessToken, '');
    }
  }, [accessToken, canUseSheets, loadDriveSpreadsheets]);

  const handleSignInGoogleSheets = async () => {
    setConnecting(true);
    setFeedback(null);
    try {
      const res = await connectGoogleSheetsAccount();
      setAccessToken(res.accessToken);
      setConnectedEmail(res.user.email || null);
      setFeedback({
        type: 'success',
        text: `Connected to Google Sheets as ${res.user.email || 'authorized Google account'}. Access token is held in memory for this session only.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Google Sheets authorization was cancelled or failed.',
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = () => {
    clearGoogleSheetsAccessToken();
    setAccessToken(null);
    setConnectedEmail(null);
    setDriveFiles([]);
    setSelectedMeta(null);
    setSelectedTabTitle('');
    setSheetData(null);
    setImportResult(null);
    setPendingConfirm(null);
    setFeedback({
      type: 'success',
      text: 'Disconnected Google Sheets and cleared the in-memory OAuth access token.',
    });
  };

  const loadTabData = useCallback(
    async (token: string, spreadsheetId: string, tabTitle: string) => {
      setLoadingSheet(true);
      setImportResult(null);
      setFeedback(null);
      try {
        const parsed = await readSheetTabValues(token, spreadsheetId, tabTitle);
        setSheetData(parsed);
        setColumnMapping(suggestColumnMappings(parsed.headers));
      } catch (err) {
        if (!getGoogleSheetsAccessToken()) {
          setAccessToken(null);
          setConnectedEmail(null);
        }
        setSheetData(null);
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'Unable to read data from the selected tab.',
        });
      } finally {
        setLoadingSheet(false);
      }
    },
    []
  );

  const handleSelectSpreadsheet = async (spreadsheetId: string) => {
    if (!accessToken) return;
    setLoadingSheet(true);
    setFeedback(null);
    setImportResult(null);
    try {
      const meta = await fetchSpreadsheetMetadata(accessToken, spreadsheetId);
      setSelectedMeta(meta);
      const firstTab = meta.sheets[0]?.title || '';
      setSelectedTabTitle(firstTab);
      if (firstTab) {
        await loadTabData(accessToken, meta.spreadsheetId, firstTab);
      } else {
        setSheetData({ headers: [], rows: [], totalNonEmptyRows: 0 });
      }
    } catch (err) {
      if (!getGoogleSheetsAccessToken()) {
        setAccessToken(null);
        setConnectedEmail(null);
      }
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to open Google Spreadsheet.',
      });
    } finally {
      setLoadingSheet(false);
    }
  };

  const handleOpenManualUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = extractSpreadsheetIdFromInput(manualSheetInput);
    if (!id) {
      setFeedback({
        type: 'error',
        text: 'Enter a valid Google Sheets URL (docs.google.com/spreadsheets/d/...) or spreadsheet ID.',
      });
      return;
    }
    await handleSelectSpreadsheet(id);
  };

  // Real-time import validation & duplicate detection against current company leads
  const importAnalysis = useMemo(() => {
    if (!sheetData || sheetData.rows.length === 0) return null;
    return analyzeImportRows({
      rows: sheetData.rows,
      mapping: columnMapping,
      existingCompanyLeads: leads,
      companyStages: company.pipelineStages,
      activeMembers,
      assignmentMode,
      selectedExecutiveUid,
    });
  }, [
    sheetData,
    columnMapping,
    leads,
    company.pipelineStages,
    activeMembers,
    assignmentMode,
    selectedExecutiveUid,
  ]);

  const hasMandatoryMappings = useMemo(() => {
    const mappedFields = new Set(Object.values(columnMapping).filter(Boolean));
    return mappedFields.has('fullName') && mappedFields.has('phone');
  }, [columnMapping]);

  const handleRunSheetImport = async () => {
    if (!selectedMeta || !sheetData || !importAnalysis || !hasMandatoryMappings) return;
    setImporting(true);
    setFeedback(null);
    setImportProgress({ processed: 0, total: importAnalysis.newRows.length + importAnalysis.duplicateRows.length });

    try {
      const chosenMember = activeMembers.find((m) => (m.uid || m.id) === selectedExecutiveUid);
      const assignedToName =
        assignmentMode === 'selected_executive' && chosenMember
          ? chosenMember.displayName
          : UNASSIGNED_NAME;

      const result = await executeBulkLeadImport({
        companyId: company.id,
        role,
        currentLeadCount: company.leadCount || leads.length,
        fileName: `Google Sheet: ${selectedMeta.title} [${selectedTabTitle}]`,
        fileFormat: 'google_sheets',
        actorName: currentUserName,
        totalRows: sheetData.rows.length,
        newRows: importAnalysis.newRows,
        duplicateRows: importAnalysis.duplicateRows,
        initialFailedCount: importAnalysis.failedRows.length,
        duplicateMode,
        selectedUpdateFields,
        assignmentMode,
        assignedToName,
        onProgress: (p) => setImportProgress({ processed: p.processed, total: p.total }),
      });

      setImportResult(result);
      setFeedback({
        type: 'success',
        text: `Imported ${result.importedCount} new lead(s), updated ${result.updatedCount}, skipped ${result.duplicateSkippedCount} duplicate(s), and flagged ${result.failedCount} invalid row(s) from "${selectedMeta.title}".`,
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Google Sheets lead import failed.',
      });
    } finally {
      setImporting(false);
      setImportProgress(null);
    }
  };

  // Compute leads selected for Google Sheets export
  const leadsToExport = useMemo(() => {
    switch (exportSubset) {
      case 'filtered':
        return filteredLeads || leads;
      case 'all':
        return leads;
      case 'hot':
        return leads.filter((l) => !l.isArchived && getLeadTemperature(l) === 'hot');
      case 'active':
      default:
        return leads.filter((l) => !l.isArchived);
    }
  }, [exportSubset, filteredLeads, leads]);

  // Step 1 of Export: Present mandatory explicit user confirmation dialog before ANY Sheets write
  const handleRequestExportConfirmation = () => {
    setFeedback(null);
    if (!accessToken) {
      setFeedback({ type: 'error', text: 'Connect Google Sheets first before exporting leads.' });
      return;
    }
    if (leadsToExport.length === 0) {
      setFeedback({ type: 'error', text: 'There are no matching leads to export.' });
      return;
    }

    if (exportMode === 'create_new') {
      const title = newSpreadsheetTitle.trim() || `${company.name} — CRM Leads`;
      const tab = newSheetTabName.trim() || 'CRM Leads';
      setPendingConfirm({
        mode: 'create_new',
        targetTitle: title,
        targetTab: tab,
        leadCount: leadsToExport.length,
        summary: `Create a new Google Spreadsheet named "${title}" (tab "${tab}") in your Google Drive and write ${leadsToExport.length} CRM lead record(s).`,
      });
      return;
    }

    if (!selectedMeta || !selectedTabTitle) {
      setFeedback({
        type: 'error',
        text: 'Select a target Google Spreadsheet and tab first before appending or overwriting.',
      });
      return;
    }

    if (exportMode === 'append_tab') {
      setPendingConfirm({
        mode: 'append_tab',
        targetTitle: selectedMeta.title,
        targetTab: selectedTabTitle,
        leadCount: leadsToExport.length,
        summary: `Append ${leadsToExport.length} CRM lead row(s)${
          includeHeaderOnAppend ? ' (plus header row)' : ''
        } to tab "${selectedTabTitle}" in spreadsheet "${selectedMeta.title}".`,
      });
      return;
    }

    setPendingConfirm({
      mode: 'overwrite_tab',
      targetTitle: selectedMeta.title,
      targetTab: selectedTabTitle,
      leadCount: leadsToExport.length,
      summary: `Clear all existing cells in tab "${selectedTabTitle}" of "${selectedMeta.title}" and replace them with ${leadsToExport.length} CRM lead record(s).`,
      warning:
        'This action clears cells A1:Z5000 in the selected tab before writing the fresh export. Existing data in that tab will be overwritten.',
    });
  };

  // Step 2 of Export: Execute write ONLY after user clicks Confirm in confirmation dialog
  const handleConfirmSheetWrite = async () => {
    if (!pendingConfirm || !accessToken) return;
    setExporting(true);
    setFeedback(null);
    const rows = buildLeadsExportRows(leadsToExport);

    try {
      if (pendingConfirm.mode === 'create_new') {
        const res = await createSpreadsheetWithLeads({
          accessToken,
          spreadsheetTitle: pendingConfirm.targetTitle,
          sheetTitle: pendingConfirm.targetTab,
          headers: LEAD_EXPORT_HEADERS,
          rows,
        });
        setFeedback({
          type: 'success',
          text: `Created Google Spreadsheet "${pendingConfirm.targetTitle}" with ${res.updatedRows} CRM lead(s).`,
          sheetUrl: res.spreadsheetUrl,
        });
        await loadDriveSpreadsheets(accessToken, driveSearch);
      } else if (pendingConfirm.mode === 'append_tab' && selectedMeta) {
        const res = await appendLeadsToSheetTab({
          accessToken,
          spreadsheetId: selectedMeta.spreadsheetId,
          sheetTitle: pendingConfirm.targetTab,
          headers: LEAD_EXPORT_HEADERS,
          rows,
          includeHeader: includeHeaderOnAppend,
        });
        setFeedback({
          type: 'success',
          text: `Appended ${res.updatedRows} CRM lead row(s) to "${selectedMeta.title}" → "${pendingConfirm.targetTab}".`,
          sheetUrl: selectedMeta.spreadsheetUrl,
        });
      } else if (pendingConfirm.mode === 'overwrite_tab' && selectedMeta) {
        const res = await overwriteSheetTabWithLeads({
          accessToken,
          spreadsheetId: selectedMeta.spreadsheetId,
          sheetTitle: pendingConfirm.targetTab,
          headers: LEAD_EXPORT_HEADERS,
          rows,
        });
        setFeedback({
          type: 'success',
          text: `Replaced tab "${pendingConfirm.targetTab}" in "${selectedMeta.title}" with ${res.updatedRows} CRM lead(s).`,
          sheetUrl: selectedMeta.spreadsheetUrl,
        });
      }
      setPendingConfirm(null);
    } catch (err) {
      if (!getGoogleSheetsAccessToken()) {
        setAccessToken(null);
        setConnectedEmail(null);
      }
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to write leads to Google Sheets.',
      });
    } finally {
      setExporting(false);
    }
  };

  if (!canUseSheets) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-2">
        <div className="flex items-center gap-2 text-[#142A48]">
          <FileSpreadsheet className="w-5 h-5" />
          <h2 className="font-display text-base font-semibold">Google Sheets Integration</h2>
        </div>
        <p className="text-xs text-slate-600">
          Google Sheets bulk import and export is restricted to Client Administrators and Sales
          Managers to protect tenant lead records.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Connection & Security Header Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-emerald-700" />
            <h2 className="font-display text-base font-semibold text-[#142A48]">
              Google Sheets Lead Sync
            </h2>
            <span
              className={`text-[11px] font-medium px-2 py-0.5 rounded border ${
                accessToken
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-slate-50 text-slate-600 border-slate-200'
              }`}
            >
              {accessToken ? 'Connected (Session Memory)' : 'Not Connected'}
            </span>
          </div>
          <p className="text-xs text-slate-600 max-w-2xl">
            Browse your Google Drive spreadsheets, map columns to import leads into{' '}
            <strong className="text-[#142A48]">{company.name}</strong> with duplicate protection, or
            export CRM leads directly to Google Sheets with explicit confirmation before any write.
          </p>
          {connectedEmail && accessToken && (
            <p className="text-[11px] text-slate-500 flex items-center gap-1.5 pt-0.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
              <span>
                Authorized Google account: <strong className="text-slate-700">{connectedEmail}</strong>{' '}
                · OAuth token is kept in browser memory only and cleared automatically on sign-out.
              </span>
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!accessToken ? (
            <button
              type="button"
              disabled={connecting}
              onClick={handleSignInGoogleSheets}
              className="inline-flex items-center gap-2.5 px-4 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg shadow-xs hover:bg-slate-50 disabled:opacity-60 transition-colors"
            >
              <GoogleGIcon />
              <span>{connecting ? 'Connecting...' : 'Sign in with Google'}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={loadingDrive}
                onClick={() => void loadDriveSpreadsheets(accessToken, driveSearch)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-200 rounded-lg hover:bg-slate-200 disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingDrive ? 'animate-spin' : ''}`} />
                <span>Refresh Drive</span>
              </button>
              <button
                type="button"
                onClick={handleDisconnect}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Disconnect</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-700" />
            )}
            <span>{feedback.text}</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {feedback.sheetUrl && (
              <a
                href={feedback.sheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold underline"
              >
                <span>Open in Google Sheets</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="underline opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Authenticated Workspace */}
      {accessToken && (
        <div className="space-y-5">
          {/* Mode Switcher: Import vs Export */}
          <div className="flex items-center gap-2 border-b border-slate-200 pb-3">
            <button
              type="button"
              onClick={() => setWorkflowTab('import')}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-colors ${
                workflowTab === 'import'
                  ? 'bg-[#142A48] text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:text-[#142A48]'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Import Leads from Google Sheets</span>
            </button>
            <button
              type="button"
              onClick={() => setWorkflowTab('export')}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg transition-colors ${
                workflowTab === 'export'
                  ? 'bg-[#142A48] text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:text-[#142A48]'
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Export CRM Leads to Google Sheets</span>
            </button>
          </div>

          {/* Shared Spreadsheet Picker (used for Import AND Append/Overwrite Export) */}
          {(workflowTab === 'import' || exportMode !== 'create_new') && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-1.5">
                    <FolderOpen className="w-4 h-4 text-slate-500" />
                    <span>1. Select Google Spreadsheet &amp; Sheet Tab</span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Pick a spreadsheet from Google Drive or paste its share URL / ID directly.
                  </p>
                </div>

                <form onSubmit={handleOpenManualUrl} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={manualSheetInput}
                    onChange={(e) => setManualSheetInput(e.target.value)}
                    placeholder="Paste Google Sheets URL or ID..."
                    className="w-56 sm:w-64 px-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                  />
                  <button
                    type="submit"
                    disabled={loadingSheet}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] disabled:opacity-60"
                  >
                    Open
                  </button>
                </form>
              </div>

              {/* Drive Search Bar */}
              <div className="flex items-center gap-2">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={driveSearch}
                    onChange={(e) => setDriveSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void loadDriveSpreadsheets(accessToken, driveSearch);
                      }
                    }}
                    placeholder="Search your Google Drive spreadsheets..."
                    className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-[#142A48]"
                  />
                </div>
                <button
                  type="button"
                  disabled={loadingDrive}
                  onClick={() => void loadDriveSpreadsheets(accessToken, driveSearch)}
                  className="px-3 py-1.5 text-xs font-medium text-[#142A48] bg-slate-100 rounded-lg hover:bg-slate-200"
                >
                  Search
                </button>
              </div>

              {/* Spreadsheet List */}
              {loadingDrive ? (
                <p className="text-xs text-slate-500 py-3">Loading spreadsheets from Google Drive...</p>
              ) : driveFiles.length === 0 ? (
                <p className="text-xs text-slate-500 py-3">
                  No Google Spreadsheets found matching your query. You can paste a spreadsheet URL
                  above or create a new one in the Export tab.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-52 overflow-y-auto pr-1">
                  {driveFiles.map((file) => {
                    const isSelected = selectedMeta?.spreadsheetId === file.id;
                    return (
                      <button
                        key={file.id}
                        type="button"
                        onClick={() => void handleSelectSpreadsheet(file.id)}
                        className={`text-left p-3 rounded-lg border transition-colors ${
                          isSelected
                            ? 'border-[#142A48] bg-[#142A48]/5'
                            : 'border-slate-200 hover:border-slate-300 bg-white'
                        }`}
                      >
                        <p className="text-xs font-semibold text-[#142A48] truncate">{file.name}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5 font-mono-num">
                          {file.modifiedTime
                            ? `Updated ${new Date(file.modifiedTime).toLocaleDateString()}`
                            : file.id.slice(0, 14)}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Dynamic Sheet Tab Selector */}
              {selectedMeta && (
                <div className="pt-3 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className="text-xs font-semibold text-[#142A48]">
                      Active Sheet: {selectedMeta.title}
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                      <span>Tab:</span>
                      <select
                        value={selectedTabTitle}
                        onChange={(e) => {
                          const nextTab = e.target.value;
                          setSelectedTabTitle(nextTab);
                          void loadTabData(accessToken, selectedMeta.spreadsheetId, nextTab);
                        }}
                        className="px-2.5 py-1 text-xs border border-slate-300 rounded-lg bg-white text-[#142A48] font-medium"
                      >
                        {selectedMeta.sheets.map((tab) => (
                          <option key={tab.sheetId} value={tab.title}>
                            {tab.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    {sheetData && (
                      <span className="text-[11px] font-mono-num text-slate-500">
                        {sheetData.totalNonEmptyRows} data row(s) · {sheetData.headers.length} col(s)
                      </span>
                    )}
                  </div>
                  <a
                    href={selectedMeta.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#142A48] hover:underline"
                  >
                    <span>Open Spreadsheet</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}
            </div>
          )}

          {/* ================================================================
              WORKFLOW A: IMPORT FROM GOOGLE SHEETS
          ================================================================ */}
          {workflowTab === 'import' && selectedMeta && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              {loadingSheet ? (
                <p className="text-xs text-slate-500 py-4">Reading rows from &ldquo;{selectedTabTitle}&rdquo;...</p>
              ) : !sheetData || sheetData.headers.length === 0 ? (
                <p className="text-xs text-slate-500 py-4">
                  The selected tab &ldquo;{selectedTabTitle}&rdquo; appears to be empty. Pick
                  another tab or add a header row in Google Sheets.
                </p>
              ) : (
                <>
                  {/* Preview Table (First 5 Rows) */}
                  <div className="space-y-2">
                    <h3 className="font-display text-sm font-semibold text-[#142A48]">
                      2. Sheet Preview (First {Math.min(5, sheetData.rows.length)} of{' '}
                      {sheetData.rows.length} Rows)
                    </h3>
                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-[#F8FAFC] border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                            {sheetData.headers.map((h, i) => (
                              <th key={i} className="py-2 px-3 whitespace-nowrap">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {sheetData.rows.slice(0, 5).map((row, rIdx) => (
                            <tr key={rIdx}>
                              {sheetData.headers.map((_, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="py-1.5 px-3 text-slate-700 max-w-[180px] truncate"
                                >
                                  {row[cIdx] || '—'}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Column Mapping */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-sm font-semibold text-[#142A48]">
                        3. Map Google Sheet Columns to CRM Fields
                      </h3>
                      <span className="text-[11px] text-slate-500">
                        Required: Customer Name &amp; Phone Number
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                      {sheetData.headers.map((header, idx) => (
                        <div
                          key={idx}
                          className="p-2.5 border border-slate-200 rounded-lg bg-[#F8FAFC] flex flex-col gap-1.5"
                        >
                          <span className="text-[11px] font-semibold text-[#142A48] truncate">
                            {header}
                          </span>
                          <select
                            value={columnMapping[idx] || ''}
                            onChange={(e) => {
                              const nextField = e.target.value as LeadImportField | '';
                              setColumnMapping((prev) => ({ ...prev, [idx]: nextField }));
                            }}
                            className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded bg-white text-slate-800"
                          >
                            <option value="">— Ignore column —</option>
                            {LEAD_IMPORT_FIELDS.map((field) => (
                              <option key={field.key} value={field.key}>
                                {field.label}
                                {field.required ? ' *' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Assignment & Duplicate Protection Options */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-[#142A48]">
                        Default Lead Assignment
                      </label>
                      <select
                        value={assignmentMode}
                        onChange={(e) => setAssignmentMode(e.target.value as ImportAssignmentMode)}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="mapped_column">
                          Use mapped executive column or leave Unassigned
                        </option>
                        <option value="unassigned">Leave all imported leads Unassigned</option>
                        <option value="selected_executive">
                          Assign imported leads to a specific executive
                        </option>
                      </select>
                      {assignmentMode === 'selected_executive' && (
                        <select
                          value={selectedExecutiveUid}
                          onChange={(e) => setSelectedExecutiveUid(e.target.value)}
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                        >
                          <option value={UNASSIGNED_UID}>Select sales executive...</option>
                          {activeMembers.map((m) => (
                            <option key={m.uid || m.id} value={m.uid || m.id}>
                              {m.displayName} ({m.role.replace('_', ' ')})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-[#142A48]">
                        Duplicate Lead Protection (Normalized Phone &amp; Email)
                      </label>
                      <select
                        value={duplicateMode}
                        onChange={(e) => setDuplicateMode(e.target.value as ImportDuplicateMode)}
                        className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="skip">
                          Skip duplicate leads (Recommended — never overwrite existing leads)
                        </option>
                        <option value="update_selected">
                          Update selected non-identity fields on matching leads
                        </option>
                      </select>

                      {duplicateMode === 'update_selected' && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {LEAD_IMPORT_FIELDS.filter((f) => f.updateable).map((field) => {
                            const checked = selectedUpdateFields.includes(field.key);
                            return (
                              <label
                                key={field.key}
                                className="inline-flex items-center gap-1.5 text-[11px] text-slate-700 bg-slate-50 border border-slate-200 px-2 py-1 rounded"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    setSelectedUpdateFields((prev) =>
                                      e.target.checked
                                        ? [...prev, field.key]
                                        : prev.filter((k) => k !== field.key)
                                    );
                                  }}
                                />
                                <span>{field.label}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Pre-Import Summary & Action */}
                  {importAnalysis && (
                    <div className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="flex flex-wrap items-center gap-5 text-xs">
                        <div>
                          <p className="text-[11px] text-slate-500">New Leads Ready</p>
                          <p className="font-mono-num text-base font-bold text-emerald-700">
                            {importAnalysis.newRows.length}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500">Duplicates Detected</p>
                          <p className="font-mono-num text-base font-bold text-amber-700">
                            {importAnalysis.duplicateRows.length}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500">Invalid Rows</p>
                          <p className="font-mono-num text-base font-bold text-red-700">
                            {importAnalysis.failedRows.length}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={
                          importing ||
                          !hasMandatoryMappings ||
                          (importAnalysis.newRows.length === 0 &&
                            (duplicateMode === 'skip' || importAnalysis.duplicateRows.length === 0))
                        }
                        onClick={handleRunSheetImport}
                        className="px-4 py-2 text-xs font-semibold text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] disabled:opacity-50 whitespace-nowrap"
                      >
                        {importing && importProgress
                          ? `Importing ${importProgress.processed}/${importProgress.total}...`
                          : `Import ${importAnalysis.newRows.length} New Lead${
                              importAnalysis.newRows.length === 1 ? '' : 's'
                            } into CRM`}
                      </button>
                    </div>
                  )}

                  {importResult && (
                    <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                      Import complete: <strong>{importResult.importedCount}</strong> created,{' '}
                      <strong>{importResult.updatedCount}</strong> updated,{' '}
                      <strong>{importResult.duplicateSkippedCount}</strong> duplicate(s) skipped,{' '}
                      <strong>{importResult.failedCount}</strong> failed.
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ================================================================
              WORKFLOW B: EXPORT CRM LEADS TO GOOGLE SHEETS
          ================================================================ */}
          {workflowTab === 'export' && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              <div>
                <h3 className="font-display text-sm font-semibold text-[#142A48]">
                  Configure Google Sheets Export
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Formula characters are sanitized automatically. You will be asked to explicitly
                  confirm before any spreadsheet is created or modified.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Leads to Export
                  </label>
                  <select
                    value={exportSubset}
                    onChange={(e) => setExportSubset(e.target.value as ExportLeadSubset)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    {filteredLeads && filteredLeads.length > 0 && (
                      <option value="filtered">
                        Current Filtered View ({filteredLeads.length} leads)
                      </option>
                    )}
                    <option value="active">
                      All Active Leads ({leads.filter((l) => !l.isArchived).length} leads)
                    </option>
                    <option value="hot">
                      Active Hot Leads Only (
                      {leads.filter((l) => !l.isArchived && getLeadTemperature(l) === 'hot').length}{' '}
                      leads)
                    </option>
                    <option value="all">
                      All Company Leads Including Archived ({leads.length} leads)
                    </option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Destination Mode
                  </label>
                  <select
                    value={exportMode}
                    onChange={(e) => setExportMode(e.target.value as ExportDestinationMode)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="create_new">Create a new Google Spreadsheet</option>
                    <option value="append_tab">Append rows to selected spreadsheet tab</option>
                    <option value="overwrite_tab">
                      Replace / overwrite selected spreadsheet tab
                    </option>
                  </select>
                </div>
              </div>

              {exportMode === 'create_new' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      New Spreadsheet Name
                    </label>
                    <input
                      type="text"
                      value={newSpreadsheetTitle}
                      onChange={(e) => setNewSpreadsheetTitle(e.target.value)}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Worksheet Tab Name
                    </label>
                    <input
                      type="text"
                      value={newSheetTabName}
                      onChange={(e) => setNewSheetTabName(e.target.value)}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
              )}

              {exportMode === 'append_tab' && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={includeHeaderOnAppend}
                    onChange={(e) => setIncludeHeaderOnAppend(e.target.checked)}
                  />
                  <span>Include header row (check if the target tab is currently blank)</span>
                </label>
              )}

              <div className="pt-3 border-t border-slate-200 flex items-center justify-between gap-4">
                <p className="text-xs text-slate-600">
                  Ready to sync{' '}
                  <strong className="font-mono-num text-[#142A48]">{leadsToExport.length}</strong>{' '}
                  lead record(s) across {LEAD_EXPORT_HEADERS.length} columns.
                </p>
                <button
                  type="button"
                  disabled={exporting || leadsToExport.length === 0}
                  onClick={handleRequestExportConfirmation}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Review &amp; Sync to Google Sheets</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* MANDATORY Explicit Confirmation Dialog for All Mutating/Destructive Google Sheets Writes */}
      {pendingConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-[#142A48]">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                <h3 className="font-display text-base font-semibold">
                  Confirm Google Sheets Update
                </h3>
              </div>
              <button
                type="button"
                disabled={exporting}
                onClick={() => setPendingConfirm(null)}
                aria-label="Close confirmation dialog"
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-700 leading-relaxed">{pendingConfirm.summary}</p>

            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-slate-200 text-xs space-y-1">
              <p>
                <span className="text-slate-500">Spreadsheet:</span>{' '}
                <strong className="text-[#142A48]">{pendingConfirm.targetTitle}</strong>
              </p>
              <p>
                <span className="text-slate-500">Tab:</span>{' '}
                <strong className="text-[#142A48]">{pendingConfirm.targetTab}</strong>
              </p>
              <p>
                <span className="text-slate-500">Records Affected:</span>{' '}
                <strong className="font-mono-num text-[#142A48]">
                  {pendingConfirm.leadCount} lead(s)
                </strong>
              </p>
            </div>

            {pendingConfirm.warning && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                {pendingConfirm.warning}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={exporting}
                onClick={() => setPendingConfirm(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={exporting}
                onClick={handleConfirmSheetWrite}
                className={`px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-60 ${
                  pendingConfirm.mode === 'overwrite_tab'
                    ? 'bg-red-700 hover:bg-red-800'
                    : 'bg-[#142A48] hover:bg-[#1c3960]'
                }`}
              >
                {exporting
                  ? 'Writing to Google Sheets...'
                  : pendingConfirm.mode === 'overwrite_tab'
                  ? 'Confirm Overwrite'
                  : 'Confirm & Write'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
