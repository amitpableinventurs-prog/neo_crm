import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderOpen,
  History,
  Loader2,
  LogOut,
  RefreshCw,
  Search,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  canRoleImportFromGoogleSheets,
  clearGoogleSheetsAccessToken,
  connectGoogleSheetsAccount,
  convertGoogleSheetToParsedSpreadsheet,
  extractSpreadsheetIdFromInput,
  fetchSpreadsheetMetadata,
  getGoogleSheetsAccessToken,
  getGoogleSheetsConnectedEmail,
  listGoogleSpreadsheets,
  readSheetTabValues,
  type GoogleDriveSpreadsheetFile,
  type GoogleSpreadsheetMetadata,
} from '../lib/googleSheets';
import {
  analyzeImportRows,
  buildFailedRowsCsv,
  generateSampleTemplateXlsx,
  LEAD_IMPORT_FIELDS,
  suggestColumnMappings,
  UNASSIGNED_NAME,
  type ColumnMapping,
  type ImportAnalysisResult,
} from '../lib/leadImportExport';
import {
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_ROWS,
  parseUploadedSpreadsheetFile,
  parseXlsxBytes,
  triggerBrowserDownload,
  type ParsedSpreadsheet,
} from '../lib/spreadsheet';
import { formatDateTime } from '../lib/validation';
import {
  executeBulkLeadImport,
  fetchCompanyLeadsForImportDedup,
  IMPORT_BATCH_SIZE,
  subscribeImportHistory,
  type BulkImportExecutionResult,
  type BulkImportProgress,
} from '../services/crmService';
import type {
  Company,
  CompanyMember,
  ImportAssignmentMode,
  ImportDuplicateMode,
  ImportHistoryRecord,
  Lead,
  LeadImportField,
  TenantRole,
} from '../types/crm';

interface LeadImportModalProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  currentUserName: string;
  members: CompanyMember[];
  existingLeads: Lead[];
  initialSourceMode?: 'file' | 'google_sheets';
  onClose: () => void;
  onImportComplete: () => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5 | 6;
// Mapping of UI steps to the 8 workflow stages:
// 1 = Step 1: Upload File
// 2 = Step 2: Preview First 10 Rows
// 3 = Steps 3 & 4: Auto-Suggested Column Mapping, Manual Adjustment & Assignment
// 4 = Steps 5 & 6: Validation & Duplicate Detection (Skip vs Selective Update)
// 5 = Step 7: Import Summary & Confirmation
// 6 = Step 8: Controlled Batch Execution & Completion

const STEP_LABELS: Array<{ id: WizardStep; short: string }> = [
  { id: 1, short: '1. Upload' },
  { id: 2, short: '2. Preview' },
  { id: 3, short: '3-4. Map Fields' },
  { id: 4, short: '5-6. Validate & Dedup' },
  { id: 5, short: '7. Summary' },
  { id: 6, short: '8. Import' },
];

const UPDATEABLE_FIELDS = LEAD_IMPORT_FIELDS.filter((f) => f.updateable);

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

export function LeadImportModal({
  company,
  role,
  currentUid,
  currentUserName,
  members,
  existingLeads,
  initialSourceMode = 'file',
  onClose,
  onImportComplete,
}: LeadImportModalProps) {
  const canImport = canRoleImportFromGoogleSheets(role, company);
  const activeMembers = useMemo(() => members.filter((m) => m.status === 'active'), [members]);
  const timezone = company.timezone || 'Asia/Kolkata';
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<'wizard' | 'history'>('wizard');
  const [sourceMode, setSourceMode] = useState<'file' | 'google_sheets'>(initialSourceMode);
  const [step, setStep] = useState<WizardStep>(1);
  const [dragOver, setDragOver] = useState(false);

  // Google Sheets OAuth + Drive Picker state (token kept strictly in memory)
  const [sheetsToken, setSheetsToken] = useState<string | null>(() => getGoogleSheetsAccessToken());
  const [sheetsEmail, setSheetsEmail] = useState<string | null>(() =>
    getGoogleSheetsConnectedEmail()
  );
  const [connectingSheets, setConnectingSheets] = useState(false);
  const [driveFiles, setDriveFiles] = useState<GoogleDriveSpreadsheetFile[]>([]);
  const [loadingDrive, setLoadingDrive] = useState(false);
  const [driveSearch, setDriveSearch] = useState('');
  const [manualSheetUrl, setManualSheetUrl] = useState('');
  const [selectedSheetMeta, setSelectedSheetMeta] = useState<GoogleSpreadsheetMetadata | null>(
    null
  );
  const [selectedSheetTab, setSelectedSheetTab] = useState('');
  const [loadingSheetMeta, setLoadingSheetMeta] = useState(false);

  // Parsed spreadsheet state (kept strictly in memory — never permanently stored)
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsedSheet, setParsedSheet] = useState<ParsedSpreadsheet | null>(null);
  const [uploadedXlsxBytes, setUploadedXlsxBytes] = useState<Uint8Array | null>(null);

  // Step 3-4: Column Mapping & Assignment
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [assignmentMode, setAssignmentMode] = useState<ImportAssignmentMode>('selected_executive');
  const [selectedExecutiveUid, setSelectedExecutiveUid] = useState<string>(
    activeMembers.find((m) => (m.uid || m.id) === currentUid)?.uid ||
      activeMembers[0]?.uid ||
      activeMembers[0]?.id ||
      ''
  );

  // Step 5-6: Validation & Duplicate Detection
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<ImportAnalysisResult | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<ImportDuplicateMode>('skip');
  const [selectedUpdateFields, setSelectedUpdateFields] = useState<LeadImportField[]>([
    'stage',
    'lead_temperature',
    'expectedDealValue',
    'notesSummary',
  ]);
  const [inspectionTab, setInspectionTab] = useState<'duplicates' | 'failed'>('duplicates');

  // Step 8: Batch Execution Progress & Result
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState<BulkImportProgress | null>(null);
  const [execResult, setExecResult] = useState<BulkImportExecutionResult | null>(null);
  const [execError, setExecError] = useState<string | null>(null);

  // Import History
  const [history, setHistory] = useState<ImportHistoryRecord[]>([]);

  useEffect(() => {
    if (!canImport) return;
    const unsub = subscribeImportHistory(company.id, setHistory, () => {
      setHistory([]);
    });
    return () => unsub();
  }, [company.id, canImport]);

  const mappedTargets = useMemo(() => {
    const set = new Set<LeadImportField>();
    Object.values(mapping).forEach((v) => {
      if (v) set.add(v);
    });
    return set;
  }, [mapping]);

  const hasMandatoryMappings = mappedTargets.has('fullName') && mappedTargets.has('phone');

  const resolvedAssignmentLabel = useMemo(() => {
    if (assignmentMode === 'unassigned') return UNASSIGNED_NAME;
    if (assignmentMode === 'mapped_column') return 'From Mapped Column';
    const member = activeMembers.find((m) => (m.uid || m.id) === selectedExecutiveUid);
    return member ? member.displayName : UNASSIGNED_NAME;
  }, [assignmentMode, selectedExecutiveUid, activeMembers]);

  const handleDownloadSampleTemplate = () => {
    const bytes = generateSampleTemplateXlsx(company);
    const blob = new Blob([bytes.buffer as ArrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const safeName = company.id.replace(/[^a-zA-Z0-9_-]/g, '');
    triggerBrowserDownload(blob, `${safeName}_lead_import_template.xlsx`);
  };

  const handleDownloadFailedRows = () => {
    if (!parsedSheet || !analysis || analysis.failedRows.length === 0) return;
    const csv = buildFailedRowsCsv(parsedSheet.headers, analysis.failedRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const base = parsedSheet.fileName.replace(/\.(csv|xlsx)$/i, '').replace(/[^a-zA-Z0-9_-]/g, '_');
    triggerBrowserDownload(blob, `${base}_failed_rows.csv`);
  };

  const loadGoogleDriveSheets = useCallback(async (token: string, queryText = '') => {
    setLoadingDrive(true);
    setParseError(null);
    try {
      const files = await listGoogleSpreadsheets(token, queryText);
      setDriveFiles(files);
    } catch (err) {
      if (!getGoogleSheetsAccessToken()) {
        setSheetsToken(null);
        setSheetsEmail(null);
      }
      setParseError(
        err instanceof Error ? err.message : 'Unable to list spreadsheets from Google Drive.'
      );
    } finally {
      setLoadingDrive(false);
    }
  }, []);

  useEffect(() => {
    if (canImport && sourceMode === 'google_sheets' && sheetsToken && driveFiles.length === 0) {
      void loadGoogleDriveSheets(sheetsToken, '');
    }
  }, [canImport, sourceMode, sheetsToken, driveFiles.length, loadGoogleDriveSheets]);

  const handleConnectGoogleSheets = async () => {
    setConnectingSheets(true);
    setParseError(null);
    try {
      const { accessToken, user } = await connectGoogleSheetsAccount();
      setSheetsToken(accessToken);
      setSheetsEmail(user.email || null);
      await loadGoogleDriveSheets(accessToken, '');
    } catch (err) {
      setParseError(
        err instanceof Error
          ? err.message
          : 'Google sign-in was cancelled or failed. Please try again.'
      );
    } finally {
      setConnectingSheets(false);
    }
  };

  const handleDisconnectGoogleSheets = () => {
    clearGoogleSheetsAccessToken();
    setSheetsToken(null);
    setSheetsEmail(null);
    setDriveFiles([]);
    setSelectedSheetMeta(null);
    setSelectedSheetTab('');
    setParseError(null);
  };

  const handlePickSpreadsheet = async (spreadsheetId: string) => {
    if (!sheetsToken) return;
    setLoadingSheetMeta(true);
    setParseError(null);
    try {
      const meta = await fetchSpreadsheetMetadata(sheetsToken, spreadsheetId);
      setSelectedSheetMeta(meta);
      setSelectedSheetTab(meta.sheets[0]?.title || '');
    } catch (err) {
      if (!getGoogleSheetsAccessToken()) {
        setSheetsToken(null);
        setSheetsEmail(null);
      }
      setParseError(
        err instanceof Error
          ? err.message
          : 'Unable to open Google Spreadsheet. Verify access permissions.'
      );
    } finally {
      setLoadingSheetMeta(false);
    }
  };

  const handleOpenManualSheetUrl = () => {
    const id = extractSpreadsheetIdFromInput(manualSheetUrl);
    if (!id) {
      setParseError('Enter a valid Google Sheets URL or Spreadsheet ID.');
      return;
    }
    void handlePickSpreadsheet(id);
  };

  const handleLoadSelectedGoogleSheetTab = async () => {
    if (!sheetsToken || !selectedSheetMeta || !selectedSheetTab) {
      setParseError('Select a Google Spreadsheet and worksheet tab first.');
      return;
    }
    setParsing(true);
    setParseError(null);
    setAnalysis(null);
    setExecResult(null);
    setExecError(null);

    try {
      const rawTab = await readSheetTabValues(
        sheetsToken,
        selectedSheetMeta.spreadsheetId,
        selectedSheetTab
      );
      const sheet = convertGoogleSheetToParsedSpreadsheet({
        spreadsheetTitle: selectedSheetMeta.title,
        sheetTitle: selectedSheetTab,
        sheetData: rawTab,
        maxRows: MAX_IMPORT_ROWS,
      });
      const suggested = suggestColumnMappings(sheet.headers);
      setParsedSheet(sheet);
      setMapping(suggested);
      const hasExecCol = Object.values(suggested).includes('assignedExecutive');
      if (hasExecCol) {
        setAssignmentMode('mapped_column');
      } else if (selectedExecutiveUid) {
        setAssignmentMode('selected_executive');
      } else {
        setAssignmentMode('unassigned');
      }
      setStep(2);
    } catch (err) {
      if (!getGoogleSheetsAccessToken()) {
        setSheetsToken(null);
        setSheetsEmail(null);
      }
      setParseError(
        err instanceof Error ? err.message : 'Unable to read rows from the selected Google Sheet.'
      );
    } finally {
      setParsing(false);
    }
  };

  const applyParsedSheet = (sheet: ParsedSpreadsheet) => {
    const suggested = suggestColumnMappings(sheet.headers);
    setParsedSheet(sheet);
    setMapping(suggested);
    const hasExecCol = Object.values(suggested).includes('assignedExecutive');
    if (hasExecCol) {
      setAssignmentMode('mapped_column');
    } else if (selectedExecutiveUid) {
      setAssignmentMode('selected_executive');
    } else {
      setAssignmentMode('unassigned');
    }
  };

  const handleFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    setParsing(true);
    setParseError(null);
    setAnalysis(null);
    setExecResult(null);
    setExecError(null);
    setUploadedXlsxBytes(null);

    try {
      const lowerName = file.name.toLowerCase();
      const isXlsx =
        lowerName.endsWith('.xlsx') ||
        file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

      let sheet: ParsedSpreadsheet;
      if (isXlsx && file.size > 0 && file.size <= MAX_IMPORT_FILE_BYTES) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        sheet = parseXlsxBytes(bytes, file.name);
        setUploadedXlsxBytes(bytes);
      } else {
        sheet = await parseUploadedSpreadsheetFile(file);
      }

      applyParsedSheet(sheet);
      setStep(2);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Unable to parse spreadsheet file.');
    } finally {
      setParsing(false);
    }
  };

  const handleSwitchXlsxSheet = (targetSheetName: string) => {
    if (!uploadedXlsxBytes || !parsedSheet) return;
    setParseError(null);
    setAnalysis(null);
    try {
      const sheet = parseXlsxBytes(uploadedXlsxBytes, parsedSheet.fileName, {
        sheetName: targetSheetName,
      });
      applyParsedSheet(sheet);
    } catch (err) {
      setParseError(
        err instanceof Error ? err.message : `Unable to read worksheet "${targetSheetName}".`
      );
    }
  };

  const handleChangeMapping = (colIndex: number, target: LeadImportField | '') => {
    setMapping((prev) => {
      const next = { ...prev };
      // Prevent duplicate mapping of the same CRM field across two source columns
      if (target) {
        for (const [key, val] of Object.entries(next)) {
          if (Number(key) !== colIndex && val === target) {
            next[Number(key)] = '';
          }
        }
      }
      next[colIndex] = target;
      return next;
    });
  };

  const handleRunValidationAndDedup = async () => {
    if (!parsedSheet || !hasMandatoryMappings) return;
    setAnalyzing(true);
    setParseError(null);

    try {
      let companyLeads = existingLeads;
      try {
        const fresh = await fetchCompanyLeadsForImportDedup(company.id);
        if (fresh.length >= existingLeads.length) {
          companyLeads = fresh;
        }
      } catch {
        // Fallback to live subscribed company leads if query hits transient issue
      }

      const result = analyzeImportRows({
        rows: parsedSheet.rows,
        mapping,
        existingCompanyLeads: companyLeads,
        companyStages: company.pipelineStages,
        activeMembers,
        assignmentMode,
        selectedExecutiveUid,
        firstDataRowNumber: (parsedSheet.headerRowNumber || 1) + 1,
      });

      setAnalysis(result);
      setDuplicateMode('skip'); // Always default to Skip duplicates — never silently overwrite
      setInspectionTab(result.duplicateRows.length > 0 ? 'duplicates' : 'failed');
      setStep(4);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : 'Validation failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const toggleUpdateField = (field: LeadImportField) => {
    setSelectedUpdateFields((prev) =>
      prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field]
    );
  };

  const updatableDuplicatesCount = useMemo(() => {
    if (!analysis) return 0;
    if (duplicateMode !== 'update_selected' || selectedUpdateFields.length === 0) return 0;
    const seen = new Set<string>();
    let count = 0;
    for (const d of analysis.duplicateRows) {
      if (d.existingLead && !seen.has(d.existingLead.id)) {
        seen.add(d.existingLead.id);
        count++;
      }
    }
    return count;
  }, [analysis, duplicateMode, selectedUpdateFields]);

  const totalOperationsPlanned = (analysis?.newRows.length || 0) + updatableDuplicatesCount;
  const totalBatchesPlanned = Math.max(1, Math.ceil(totalOperationsPlanned / IMPORT_BATCH_SIZE));

  const handleConfirmImport = async () => {
    if (!parsedSheet || !analysis) return;
    setStep(6);
    setImporting(true);
    setExecError(null);
    setProgress({
      processed: 0,
      total: totalOperationsPlanned,
      currentBatch: 0,
      totalBatches: totalBatchesPlanned,
    });

    try {
      const res = await executeBulkLeadImport({
        companyId: company.id,
        role,
        currentLeadCount: company.leadCount,
        fileName: parsedSheet.fileName,
        fileFormat: parsedSheet.fileFormat,
        actorName: currentUserName,
        totalRows: analysis.totalRows,
        newRows: analysis.newRows,
        duplicateRows: analysis.duplicateRows,
        initialFailedCount: analysis.failedRows.length,
        duplicateMode,
        selectedUpdateFields: duplicateMode === 'update_selected' ? selectedUpdateFields : [],
        assignmentMode,
        assignedToName: resolvedAssignmentLabel,
        onProgress: (p) => setProgress(p),
      });

      setExecResult(res);
      onImportComplete();
    } catch (err) {
      setExecError(err instanceof Error ? err.message : 'Bulk lead import failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleResetWizard = () => {
    setParsedSheet(null);
    setUploadedXlsxBytes(null);
    setMapping({});
    setAnalysis(null);
    setExecResult(null);
    setExecError(null);
    setProgress(null);
    setParseError(null);
    setStep(1);
  };

  if (!canImport) {
    return (
      <div className="fixed inset-0 z-50 bg-[#142A48]/45 flex items-center justify-center p-4">
        <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-base font-semibold text-[#142A48]">
              Bulk Import Restricted
            </h3>
            <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700">
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Bulk lead import is restricted to Client Administrators and Sales Managers to preserve
            company-wide duplicate checks and assignment governance. Sales Executives can add
            individual leads or export their own assigned leads.
          </p>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-white rounded-lg"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-[#142A48]/50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white rounded-xl border border-slate-200 max-w-5xl w-full max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="relative shrink-0 px-4 sm:px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 bg-[#F5F7FA]">
          <div className="flex items-center gap-3 min-w-0 pr-8 sm:pr-0">
            <div
              className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <FileSpreadsheet className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <h3 className="font-display text-base font-semibold text-[#142A48] truncate">
                Bulk Lead Import
              </h3>
              <p className="text-xs text-slate-500 truncate">
                {company.name} · Safe CSV, XLSX &amp; Google Sheets import · Up to{' '}
                {MAX_IMPORT_ROWS.toLocaleString()} rows /{' '}
                {Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab('wizard')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  activeTab === 'wizard' ? 'text-white' : 'text-slate-600 hover:text-[#142A48]'
                }`}
                style={activeTab === 'wizard' ? { backgroundColor: 'var(--brand-primary)' } : undefined}
              >
                Import Wizard
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('history')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  activeTab === 'history' ? 'text-white' : 'text-slate-600 hover:text-[#142A48]'
                }`}
                style={activeTab === 'history' ? { backgroundColor: 'var(--brand-primary)' } : undefined}
              >
                <History className="w-3.5 h-3.5" />
                <span>History ({history.length})</span>
              </button>
            </div>

            <button
              type="button"
              disabled={importing}
              onClick={onClose}
              aria-label="Close import modal"
              className="absolute top-4 right-3 sm:static p-1.5 text-slate-400 hover:text-slate-700 rounded-lg disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Stepper Bar (Wizard Tab) */}
        {activeTab === 'wizard' && (
          <div className="shrink-0 px-4 sm:px-6 py-2.5 border-b border-slate-200 bg-white overflow-x-auto">
            <div className="flex items-center gap-2 min-w-max">
              {STEP_LABELS.map((item, idx) => {
                const isDone = step > item.id;
                const isCurrent = step === item.id;
                return (
                  <React.Fragment key={item.id}>
                    <div
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium ${
                        isCurrent
                          ? 'bg-[#142A48] text-white'
                          : isDone
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {isDone && <CheckCircle2 className="w-3 h-3 text-emerald-600" />}
                      <span>{item.short}</span>
                    </div>
                    {idx < STEP_LABELS.length - 1 && <span className="text-slate-300 text-xs">/</span>}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        )}

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          {activeTab === 'history' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-semibold text-[#142A48]">Company Import History</h4>
                  <p className="text-xs text-slate-500">
                    Audit trail of bulk lead imports. Source spreadsheets are parsed in memory and
                    never permanently stored.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadSampleTemplate}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#142A48] border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Sample Excel Template</span>
                </button>
              </div>

              {history.length === 0 ? (
                <div className="border border-slate-200 rounded-xl p-10 text-center text-xs text-slate-500">
                  No bulk lead imports have been recorded for {company.name} yet.
                </div>
              ) : (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-[#F5F7FA] border-b border-slate-200 text-slate-500 font-medium">
                          <th className="py-2.5 px-4">Date</th>
                          <th className="py-2.5 px-3">File</th>
                          <th className="py-2.5 px-3">Imported By</th>
                          <th className="py-2.5 px-3 text-right">Imported</th>
                          <th className="py-2.5 px-3 text-right">Updated</th>
                          <th className="py-2.5 px-3 text-right">Duplicates</th>
                          <th className="py-2.5 px-3 text-right">Failed</th>
                          <th className="py-2.5 px-4">Policy</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {history.map((rec) => (
                          <tr key={rec.id} className="hover:bg-[#F5F7FA]/60">
                            <td className="py-2.5 px-4 font-mono-num whitespace-nowrap text-slate-600">
                              {formatDateTime(rec.createdAt, timezone)}
                            </td>
                            <td className="py-2.5 px-3">
                              <p className="font-medium text-[#142A48] truncate max-w-[200px]">
                                {rec.fileName}
                              </p>
                              <p className="text-[11px] text-slate-500 uppercase">
                                {rec.fileFormat === 'google_sheets' ? 'Google Sheets' : rec.fileFormat}{' '}
                                · {rec.totalRows} rows · {rec.assignedToName}
                              </p>
                            </td>
                            <td className="py-2.5 px-3 text-slate-700">{rec.importedByName}</td>
                            <td className="py-2.5 px-3 text-right font-mono-num font-semibold text-emerald-700">
                              {rec.importedCount}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-blue-700">
                              {rec.updatedCount}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-amber-700">
                              {rec.duplicateCount}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-num text-red-700">
                              {rec.failedCount}
                            </td>
                            <td className="py-2.5 px-4 text-[11px] text-slate-600">
                              {rec.duplicateMode === 'update_selected'
                                ? `Update (${rec.updatedFields.length} fields)`
                                : 'Skip duplicates'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
              {parseError && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{parseError}</span>
                </div>
              )}

              {/* STEP 1: CHOOSE SOURCE (UPLOAD CSV/XLSX OR GOOGLE SHEETS) */}
              {step === 1 && (
                <div className="space-y-5">
                  {/* Source Switcher */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSourceMode('file');
                        setParseError(null);
                      }}
                      className={`text-left p-3.5 rounded-xl border transition-colors flex items-start gap-3 ${
                        sourceMode === 'file'
                          ? 'border-[#142A48] bg-[#F5F7FA] ring-1 ring-[#142A48]'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0">
                        <Upload className="w-4 h-4 text-[#142A48]" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-[#142A48]">
                          Upload CSV / Excel (.xlsx)
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Import a local spreadsheet file from your computer.
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setSourceMode('google_sheets');
                        setParseError(null);
                      }}
                      className={`text-left p-3.5 rounded-xl border transition-colors flex items-start gap-3 ${
                        sourceMode === 'google_sheets'
                          ? 'border-emerald-700 bg-emerald-50/70 ring-1 ring-emerald-700'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="w-9 h-9 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
                        <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-[#142A48]">
                          Import from Google Sheets
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Connect Google Sheets, choose a spreadsheet tab, and run duplicate checks.
                        </p>
                      </div>
                    </button>
                  </div>

                  {sourceMode === 'file' ? (
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOver(true);
                      }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOver(false);
                        void handleFileSelected(e.dataTransfer.files?.[0]);
                      }}
                      className={`border-2 border-dashed rounded-xl p-10 text-center transition-colors ${
                        dragOver
                          ? 'border-[#142A48] bg-[#F5F7FA]'
                          : 'border-slate-300 bg-[#F5F7FA]/40 hover:border-slate-400'
                      }`}
                    >
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                        onChange={(e) => {
                          void handleFileSelected(e.target.files?.[0]);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                      <div className="w-12 h-12 rounded-xl bg-white border border-slate-200 flex items-center justify-center mx-auto mb-3">
                        {parsing ? (
                          <Loader2 className="w-5 h-5 text-[#142A48] animate-spin" />
                        ) : (
                          <Upload className="w-5 h-5 text-[#142A48]" />
                        )}
                      </div>
                      <h4 className="text-sm font-semibold text-[#142A48]">
                        {parsing
                          ? 'Parsing spreadsheet safely...'
                          : 'Upload CSV or Excel (.xlsx) Lead File'}
                      </h4>
                      <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                        Drag and drop your file here, or browse from your computer. Macro-enabled
                        workbooks and formulas are never executed.
                      </p>
                      <div className="mt-5 flex items-center justify-center gap-3 flex-wrap">
                        <button
                          type="button"
                          disabled={parsing}
                          onClick={() => fileInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-50"
                          style={{ backgroundColor: 'var(--brand-primary)' }}
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>Choose CSV / XLSX File</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleDownloadSampleTemplate}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download Sample Excel Template (.xlsx)</span>
                        </button>
                      </div>
                    </div>
                  ) : !sheetsToken ? (
                    <div className="rounded-xl border border-slate-200 bg-[#F5F7FA] p-8 text-center space-y-4">
                      <div className="w-12 h-12 rounded-xl bg-white border border-slate-200 flex items-center justify-center mx-auto">
                        <FileSpreadsheet className="w-5 h-5 text-emerald-700" />
                      </div>
                      <div className="max-w-md mx-auto space-y-1.5">
                        <h4 className="font-display text-sm font-semibold text-[#142A48]">
                          Connect Google Sheets to Import Leads
                        </h4>
                        <p className="text-xs text-slate-600">
                          Sign in with Google to browse your Drive spreadsheets or paste a Google
                          Sheet URL. Your OAuth token stays strictly in browser memory for this
                          session.
                        </p>
                      </div>
                      <div className="flex justify-center">
                        <button
                          type="button"
                          disabled={connectingSheets}
                          onClick={() => void handleConnectGoogleSheets()}
                          className="inline-flex items-center justify-center gap-2.5 h-10 px-4 rounded-md bg-white border border-[#747775] text-[#1F1F1F] text-sm font-medium shadow-xs hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50 transition-colors"
                        >
                          <GoogleGIcon />
                          <span>
                            {connectingSheets ? 'Connecting to Google...' : 'Sign in with Google'}
                          </span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs">
                        <div className="flex items-center gap-2 text-emerald-950 min-w-0">
                          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                          <span className="truncate">
                            Connected to Google Sheets
                            {sheetsEmail ? (
                              <>
                                {' '}
                                as <strong>{sheetsEmail}</strong>
                              </>
                            ) : null}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={handleDisconnectGoogleSheets}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-900 hover:underline shrink-0"
                        >
                          <LogOut className="w-3 h-3" />
                          <span>Disconnect</span>
                        </button>
                      </div>

                      {/* Search Drive or Paste Sheet URL */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="flex items-center gap-1.5">
                          <div className="relative flex-1">
                            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              value={driveSearch}
                              onChange={(e) => setDriveSearch(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && sheetsToken) {
                                  e.preventDefault();
                                  void loadGoogleDriveSheets(sheetsToken, driveSearch);
                                }
                              }}
                              placeholder="Search your Google Sheets..."
                              className="w-full pl-8 pr-2.5 py-2 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48]"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={loadingDrive}
                            onClick={() =>
                              sheetsToken && void loadGoogleDriveSheets(sheetsToken, driveSearch)
                            }
                            className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium bg-white border border-slate-300 rounded-lg text-[#142A48] hover:bg-slate-50 disabled:opacity-50"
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
                            value={manualSheetUrl}
                            onChange={(e) => setManualSheetUrl(e.target.value)}
                            placeholder="Or paste Google Sheets URL / Spreadsheet ID..."
                            className="flex-1 px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48]"
                          />
                          <button
                            type="button"
                            disabled={loadingSheetMeta}
                            onClick={handleOpenManualSheetUrl}
                            className="px-3 py-2 text-xs font-medium bg-[#142A48] text-white rounded-lg hover:bg-[#1c3960] disabled:opacity-50"
                          >
                            Load
                          </button>
                        </div>
                      </div>

                      {/* Drive Spreadsheet Picker */}
                      {loadingDrive ? (
                        <p className="text-xs text-slate-500 py-2">
                          Loading Google Spreadsheets from your Drive...
                        </p>
                      ) : driveFiles.length > 0 ? (
                        <div className="max-h-44 overflow-y-auto divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                          {driveFiles.map((file) => {
                            const isSelected = selectedSheetMeta?.spreadsheetId === file.id;
                            return (
                              <button
                                key={file.id}
                                type="button"
                                onClick={() => void handlePickSpreadsheet(file.id)}
                                className={`w-full text-left px-3.5 py-2.5 text-xs flex items-center justify-between gap-2 transition-colors ${
                                  isSelected
                                    ? 'bg-emerald-50 text-emerald-950 font-medium'
                                    : 'hover:bg-slate-50 text-[#142A48]'
                                }`}
                              >
                                <span className="inline-flex items-center gap-2 min-w-0">
                                  <FolderOpen className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                  <span className="truncate">{file.name}</span>
                                </span>
                                <span className="text-[11px] font-mono-num text-slate-500 shrink-0">
                                  {isSelected
                                    ? 'Selected'
                                    : file.modifiedTime
                                      ? new Date(file.modifiedTime).toLocaleDateString()
                                      : ''}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-slate-500">
                          No spreadsheets listed. Search above or paste a Google Sheets URL.
                        </p>
                      )}

                      {/* Dynamic Tab Selector & Load CTA */}
                      {loadingSheetMeta && (
                        <p className="text-xs text-slate-500">Fetching worksheet tabs...</p>
                      )}
                      {selectedSheetMeta && !loadingSheetMeta && (
                        <div className="pt-3 border-t border-slate-200 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
                          <div className="flex-1 max-w-md space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <label className="text-[11px] font-semibold text-[#142A48]">
                                Select Worksheet Tab ({selectedSheetMeta.title})
                              </label>
                              <a
                                href={selectedSheetMeta.spreadsheetUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-[11px] text-emerald-800 hover:underline"
                              >
                                <span>Open Sheet</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>
                            <select
                              aria-label="Select worksheet tab to import"
                              value={selectedSheetTab}
                              onChange={(e) => setSelectedSheetTab(e.target.value)}
                              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-[#142A48]"
                            >
                              {selectedSheetMeta.sheets.map((tab) => (
                                <option key={tab.sheetId} value={tab.title}>
                                  {tab.title}
                                </option>
                              ))}
                            </select>
                          </div>

                          <button
                            type="button"
                            disabled={parsing || !selectedSheetTab}
                            onClick={() => void handleLoadSelectedGoogleSheetTab()}
                            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                          >
                            {parsing ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ArrowRight className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {parsing ? 'Reading Google Sheet...' : 'Load Tab & Preview Leads'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                    <div className="border border-slate-200 rounded-lg p-3.5 bg-white">
                      <p className="font-semibold text-[#142A48] mb-1">Supported Sources &amp; Limits</p>
                      <p className="text-slate-600">
                        Supports <strong>.csv</strong>, <strong>.xlsx</strong>, and live{' '}
                        <strong>Google Sheets</strong> tabs up to{' '}
                        <span className="font-mono-num">2,000 rows</span> per import.
                      </p>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-3.5 bg-white">
                      <p className="font-semibold text-[#142A48] mb-1">Zero Permanent File Storage</p>
                      <p className="text-slate-600">
                        Spreadsheets and Google Sheets rows are parsed in browser memory and
                        discarded after import; only summary counts are logged in Import History.
                      </p>
                    </div>
                    <div className="border border-slate-200 rounded-lg p-3.5 bg-white">
                      <p className="font-semibold text-[#142A48] mb-1">Safe Duplicate Governance</p>
                      <p className="text-slate-600">
                        Phone numbers and emails are normalized within {company.name}. Duplicates
                        are skipped by default unless you select specific fields to update.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 2: PREVIEW FIRST 10 ROWS */}
              {step === 2 && parsedSheet && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#F5F7FA] border border-slate-200 rounded-lg px-4 py-3 text-xs">
                    <div>
                      <p className="font-semibold text-[#142A48]">
                        {parsedSheet.fileName}
                        {parsedSheet.selectedSheetName ? (
                          <span className="font-normal text-slate-500">
                            {' '}
                            · Sheet: <strong className="text-[#142A48]">{parsedSheet.selectedSheetName}</strong>
                          </span>
                        ) : null}
                      </p>
                      <p className="text-slate-500 mt-0.5">
                        Format: <strong className="uppercase">{parsedSheet.fileFormat}</strong> ·{' '}
                        <span className="font-mono-num font-semibold text-[#142A48]">
                          {parsedSheet.totalRawRows}
                        </span>{' '}
                        data rows ·{' '}
                        <span className="font-mono-num font-semibold text-[#142A48]">
                          {parsedSheet.headers.length}
                        </span>{' '}
                        columns detected
                      </p>
                    </div>
                    <div className="flex items-center gap-3 flex-wrap">
                      {parsedSheet.fileFormat === 'xlsx' &&
                        uploadedXlsxBytes &&
                        parsedSheet.availableSheets &&
                        parsedSheet.availableSheets.length > 1 && (
                          <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#142A48]">
                            <span>Worksheet:</span>
                            <select
                              aria-label="Select Excel worksheet"
                              value={parsedSheet.selectedSheetName || parsedSheet.availableSheets[0]}
                              onChange={(e) => handleSwitchXlsxSheet(e.target.value)}
                              className="px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md text-[#142A48]"
                            >
                              {parsedSheet.availableSheets.map((sheetName) => (
                                <option key={sheetName} value={sheetName}>
                                  {sheetName}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      <span className="text-[11px] font-medium text-slate-600">
                        Showing first {Math.min(10, parsedSheet.rows.length)} rows
                      </span>
                    </div>
                  </div>

                  {parsedSheet.warnings.length > 0 && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                      {parsedSheet.warnings.join(' ')}
                    </div>
                  )}

                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-[#F5F7FA] border-b border-slate-200 text-slate-600 font-medium">
                            <th className="py-2.5 px-3 font-mono-num text-slate-400">#</th>
                            {parsedSheet.headers.map((h, i) => (
                              <th key={i} className="py-2.5 px-3 whitespace-nowrap">
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {parsedSheet.rows.slice(0, 10).map((row, rIdx) => (
                            <tr key={rIdx} className="hover:bg-[#F5F7FA]/60">
                              <td className="py-2 px-3 font-mono-num text-slate-400">
                                {(parsedSheet.headerRowNumber || 1) + 1 + rIdx}
                              </td>
                              {parsedSheet.headers.map((_h, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="py-2 px-3 text-slate-700 max-w-[200px] truncate"
                                  title={row[cIdx] || ''}
                                >
                                  {row[cIdx] || <span className="text-slate-300">—</span>}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* STEPS 3 & 4: AUTO-SUGGESTED & ADJUSTABLE COLUMN MAPPING + ASSIGNMENT */}
              {step === 3 && parsedSheet && (
                <div className="space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-semibold text-[#142A48]">
                        Map Spreadsheet Columns to CRM Fields
                      </h4>
                      <p className="text-xs text-slate-500">
                        Columns were auto-suggested from your header row. Adjust any mapping below.
                        Mandatory fields: <strong>Customer Name</strong> and{' '}
                        <strong>Phone Number</strong>.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <span
                        className={`px-2 py-1 rounded border font-medium ${
                          mappedTargets.has('fullName')
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                      >
                        Customer Name {mappedTargets.has('fullName') ? '✓' : 'Required'}
                      </span>
                      <span
                        className={`px-2 py-1 rounded border font-medium ${
                          mappedTargets.has('phone')
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-red-50 border-red-200 text-red-700'
                        }`}
                      >
                        Phone Number {mappedTargets.has('phone') ? '✓' : 'Required'}
                      </span>
                    </div>
                  </div>

                  {/* Mapping Table */}
                  <div className="border border-slate-200 rounded-xl overflow-hidden">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-[#F5F7FA] border-b border-slate-200 text-slate-500 font-medium">
                          <th className="py-2.5 px-4">Spreadsheet Column</th>
                          <th className="py-2.5 px-3">Sample Data (First 2 Rows)</th>
                          <th className="py-2.5 px-4">CRM Target Field</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {parsedSheet.headers.map((header, colIdx) => {
                          const selectedField = mapping[colIdx] || '';
                          const sample1 = parsedSheet.rows[0]?.[colIdx] || '';
                          const sample2 = parsedSheet.rows[1]?.[colIdx] || '';
                          return (
                            <tr key={colIdx} className="hover:bg-[#F5F7FA]/50">
                              <td className="py-2.5 px-4 font-medium text-[#142A48]">{header}</td>
                              <td className="py-2.5 px-3 text-slate-500 max-w-[260px] truncate">
                                {[sample1, sample2].filter(Boolean).join(' · ') || '—'}
                              </td>
                              <td className="py-2.5 px-4">
                                <select
                                  aria-label={`Map column ${header}`}
                                  value={selectedField}
                                  onChange={(e) =>
                                    handleChangeMapping(
                                      colIdx,
                                      e.target.value as LeadImportField | ''
                                    )
                                  }
                                  className={`w-full max-w-[240px] px-2.5 py-1.5 text-xs border rounded-lg bg-white ${
                                    selectedField
                                      ? 'border-[#142A48] text-[#142A48] font-medium'
                                      : 'border-slate-200 text-slate-500'
                                  }`}
                                >
                                  <option value="">Ignore Column</option>
                                  {LEAD_IMPORT_FIELDS.map((field) => (
                                    <option key={field.key} value={field.key}>
                                      {field.label}
                                      {field.required ? ' *' : ''}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Lead Assignment Options */}
                  <div className="border border-slate-200 rounded-xl p-4 bg-[#F5F7FA]/60 space-y-3">
                    <h5 className="text-xs font-semibold text-[#142A48]">
                      Lead Assignment for Imported Records
                    </h5>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <label
                        className={`p-3 rounded-lg border cursor-pointer bg-white space-y-2 ${
                          assignmentMode === 'selected_executive'
                            ? 'border-[#142A48] ring-1 ring-[#142A48]'
                            : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="assignmentMode"
                            checked={assignmentMode === 'selected_executive'}
                            onChange={() => setAssignmentMode('selected_executive')}
                          />
                          <span className="font-medium text-[#142A48]">
                            Assign all to one executive
                          </span>
                        </div>
                        {assignmentMode === 'selected_executive' && (
                          <select
                            aria-label="Select executive for all imported leads"
                            value={selectedExecutiveUid}
                            onChange={(e) => setSelectedExecutiveUid(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white"
                          >
                            {activeMembers.map((m) => (
                              <option key={m.id} value={m.uid || m.id}>
                                {m.displayName} ({m.role.replace('_', ' ')})
                              </option>
                            ))}
                          </select>
                        )}
                      </label>

                      <label
                        className={`p-3 rounded-lg border cursor-pointer bg-white space-y-1.5 ${
                          assignmentMode === 'unassigned'
                            ? 'border-[#142A48] ring-1 ring-[#142A48]'
                            : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="assignmentMode"
                            checked={assignmentMode === 'unassigned'}
                            onChange={() => setAssignmentMode('unassigned')}
                          />
                          <span className="font-medium text-[#142A48]">Leave leads unassigned</span>
                        </div>
                        <p className="text-[11px] text-slate-500 pl-5">
                          Imported as Unassigned for managers to distribute later.
                        </p>
                      </label>

                      <label
                        className={`p-3 rounded-lg border cursor-pointer bg-white space-y-1.5 ${
                          assignmentMode === 'mapped_column'
                            ? 'border-[#142A48] ring-1 ring-[#142A48]'
                            : 'border-slate-200'
                        } ${!mappedTargets.has('assignedExecutive') ? 'opacity-60' : ''}`}
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="radio"
                            name="assignmentMode"
                            disabled={!mappedTargets.has('assignedExecutive')}
                            checked={assignmentMode === 'mapped_column'}
                            onChange={() => setAssignmentMode('mapped_column')}
                          />
                          <span className="font-medium text-[#142A48]">
                            Use mapped Executive column
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 pl-5">
                          Matches active employees by email or name; unmatched rows stay Unassigned.
                        </p>
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {/* STEPS 5 & 6: VALIDATION & DUPLICATE DETECTION */}
              {step === 4 && analysis && (
                <div className="space-y-5">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="border border-slate-200 rounded-xl p-3.5 bg-white">
                      <p className="text-[11px] text-slate-500">Total Rows Checked</p>
                      <p className="font-mono-num text-xl font-semibold text-[#142A48] mt-1">
                        {analysis.totalRows}
                      </p>
                    </div>
                    <div className="border border-emerald-200 rounded-xl p-3.5 bg-emerald-50/50">
                      <p className="text-[11px] text-emerald-700">Valid New Leads</p>
                      <p className="font-mono-num text-xl font-semibold text-emerald-800 mt-1">
                        {analysis.newRows.length}
                      </p>
                    </div>
                    <div className="border border-amber-200 rounded-xl p-3.5 bg-amber-50/50">
                      <p className="text-[11px] text-amber-700">Duplicates Found</p>
                      <p className="font-mono-num text-xl font-semibold text-amber-800 mt-1">
                        {analysis.duplicateRows.length}
                      </p>
                    </div>
                    <div className="border border-red-200 rounded-xl p-3.5 bg-red-50/50">
                      <p className="text-[11px] text-red-700">Failed Validation</p>
                      <p className="font-mono-num text-xl font-semibold text-red-800 mt-1">
                        {analysis.failedRows.length}
                      </p>
                    </div>
                  </div>

                  {/* Duplicate Policy Selector */}
                  {analysis.duplicateRows.length > 0 && (
                    <div className="border border-slate-200 rounded-xl p-4 bg-[#F5F7FA]/60 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="text-xs font-semibold text-[#142A48]">
                          Duplicate Handling Policy (Same Company Only)
                        </h4>
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-600">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Never silently overwrites existing leads</span>
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <label
                          className={`p-3 rounded-lg border cursor-pointer bg-white ${
                            duplicateMode === 'skip'
                              ? 'border-[#142A48] ring-1 ring-[#142A48]'
                              : 'border-slate-200'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="radio"
                              name="duplicateMode"
                              checked={duplicateMode === 'skip'}
                              onChange={() => setDuplicateMode('skip')}
                            />
                            <span className="font-semibold text-[#142A48]">
                              Skip duplicates (Recommended Default)
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-1 pl-5">
                            Keep all existing company lead records untouched and import only new
                            leads.
                          </p>
                        </label>

                        <label
                          className={`p-3 rounded-lg border cursor-pointer bg-white ${
                            duplicateMode === 'update_selected'
                              ? 'border-[#142A48] ring-1 ring-[#142A48]'
                              : 'border-slate-200'
                          }`}
                        >
                          <div className="flex items-center gap-2">
                            <input
                              type="radio"
                              name="duplicateMode"
                              checked={duplicateMode === 'update_selected'}
                              onChange={() => setDuplicateMode('update_selected')}
                            />
                            <span className="font-semibold text-[#142A48]">
                              Update selected fields in existing leads
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 mt-1 pl-5">
                            Only checked fields with non-empty spreadsheet values will update
                            matched existing leads.
                          </p>
                        </label>
                      </div>

                      {duplicateMode === 'update_selected' && (
                        <div className="pt-2 border-t border-slate-200 space-y-2">
                          <p className="text-[11px] font-medium text-slate-700">
                            Select exact fields permitted to update on matching existing leads:
                          </p>
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                            {UPDATEABLE_FIELDS.map((f) => (
                              <label
                                key={f.key}
                                className="inline-flex items-center gap-1.5 text-xs text-slate-700 bg-white border border-slate-200 rounded-md px-2.5 py-1.5 cursor-pointer"
                              >
                                <input
                                  type="checkbox"
                                  checked={selectedUpdateFields.includes(f.key)}
                                  onChange={() => toggleUpdateField(f.key)}
                                />
                                <span>{f.label}</span>
                              </label>
                            ))}
                          </div>
                          {selectedUpdateFields.length === 0 && (
                            <p className="text-[11px] text-red-700">
                              Select at least one field to update, or switch back to Skip
                              duplicates.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Inspection Lists (Duplicates & Failed Rows) */}
                  {(analysis.duplicateRows.length > 0 || analysis.failedRows.length > 0) && (
                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-4 py-2.5 bg-[#F5F7FA] border-b border-slate-200 flex items-center justify-between gap-3 flex-wrap">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setInspectionTab('duplicates')}
                            className={`px-3 py-1 text-xs font-medium rounded-md ${
                              inspectionTab === 'duplicates'
                                ? 'bg-[#142A48] text-white'
                                : 'text-slate-600 hover:bg-slate-200/70'
                            }`}
                          >
                            Duplicates ({analysis.duplicateRows.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setInspectionTab('failed')}
                            className={`px-3 py-1 text-xs font-medium rounded-md ${
                              inspectionTab === 'failed'
                                ? 'bg-[#142A48] text-white'
                                : 'text-slate-600 hover:bg-slate-200/70'
                            }`}
                          >
                            Failed Rows ({analysis.failedRows.length})
                          </button>
                        </div>

                        {analysis.failedRows.length > 0 && (
                          <button
                            type="button"
                            onClick={handleDownloadFailedRows}
                            className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-md hover:bg-red-100"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download Failed Rows (.csv)</span>
                          </button>
                        )}
                      </div>

                      <div className="max-h-56 overflow-y-auto">
                        {inspectionTab === 'duplicates' ? (
                          analysis.duplicateRows.length === 0 ? (
                            <p className="p-6 text-center text-xs text-slate-500">
                              No duplicate leads detected.
                            </p>
                          ) : (
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-slate-200 text-slate-500 bg-white sticky top-0">
                                  <th className="py-2 px-3">Row</th>
                                  <th className="py-2 px-3">Uploaded Lead</th>
                                  <th className="py-2 px-3">Matched Record</th>
                                  <th className="py-2 px-3">Reason</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {analysis.duplicateRows.slice(0, 50).map((d, idx) => (
                                  <tr key={idx}>
                                    <td className="py-2 px-3 font-mono-num text-slate-500">
                                      {d.parsed.rowNumber}
                                    </td>
                                    <td className="py-2 px-3">
                                      <p className="font-medium text-[#142A48]">
                                        {d.parsed.fullName}
                                      </p>
                                      <p className="text-[11px] font-mono-num text-slate-500">
                                        {d.parsed.phone}
                                        {d.parsed.email ? ` · ${d.parsed.email}` : ''}
                                      </p>
                                    </td>
                                    <td className="py-2 px-3 text-slate-700">
                                      {d.existingLead ? (
                                        <>
                                          <p className="font-medium">{d.existingLead.fullName}</p>
                                          <p className="text-[11px] text-slate-500">
                                            {d.existingLead.stage} · {d.existingLead.assignedToName}
                                          </p>
                                        </>
                                      ) : (
                                        <span className="text-amber-700">
                                          In-file duplicate (Row {d.inFileDuplicateOfRow})
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2 px-3 text-amber-800">
                                      {d.matchReasons.join('; ')}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )
                        ) : analysis.failedRows.length === 0 ? (
                          <p className="p-6 text-center text-xs text-slate-500">
                            All rows passed mandatory field validation.
                          </p>
                        ) : (
                          <table className="w-full text-left border-collapse text-xs">
                            <thead>
                              <tr className="border-b border-slate-200 text-slate-500 bg-white sticky top-0">
                                <th className="py-2 px-3">Row</th>
                                <th className="py-2 px-3">Validation Errors</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {analysis.failedRows.slice(0, 50).map((f, idx) => (
                                <tr key={idx}>
                                  <td className="py-2 px-3 font-mono-num text-slate-500">
                                    Row {f.rowNumber}
                                  </td>
                                  <td className="py-2 px-3 text-red-700">{f.reasons.join(' ')}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* STEP 7: IMPORT SUMMARY & CONFIRMATION */}
              {step === 5 && parsedSheet && analysis && (
                <div className="space-y-5">
                  <div className="border border-slate-200 rounded-xl p-5 bg-[#F5F7FA]/60 space-y-4">
                    <div>
                      <h4 className="text-sm font-semibold text-[#142A48]">
                        Pre-Import Confirmation Summary
                      </h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Review the exact operation counts before committing records to{' '}
                        <strong>{company.name}</strong>.
                      </p>
                    </div>

                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                      <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                        <p className="text-[11px] text-slate-500">New Leads to Create</p>
                        <p className="font-mono-num text-2xl font-semibold text-emerald-700 mt-1">
                          {analysis.newRows.length}
                        </p>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                        <p className="text-[11px] text-slate-500">Existing Leads to Update</p>
                        <p className="font-mono-num text-2xl font-semibold text-blue-700 mt-1">
                          {updatableDuplicatesCount}
                        </p>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                        <p className="text-[11px] text-slate-500">Duplicates Skipped</p>
                        <p className="font-mono-num text-2xl font-semibold text-amber-700 mt-1">
                          {analysis.duplicateRows.length - updatableDuplicatesCount}
                        </p>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-lg p-3.5">
                        <p className="text-[11px] text-slate-500">Failed Rows (Excluded)</p>
                        <p className="font-mono-num text-2xl font-semibold text-red-700 mt-1">
                          {analysis.failedRows.length}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-white border border-slate-200 rounded-lg p-4">
                      <div>
                        <p className="text-slate-500">Source File</p>
                        <p className="font-medium text-[#142A48] mt-0.5">
                          {parsedSheet.fileName} ({parsedSheet.fileFormat.toUpperCase()})
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-500">Lead Assignment</p>
                        <p className="font-medium text-[#142A48] mt-0.5">
                          {resolvedAssignmentLabel}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-500">Duplicate Policy</p>
                        <p className="font-medium text-[#142A48] mt-0.5">
                          {duplicateMode === 'update_selected'
                            ? `Update selected fields (${selectedUpdateFields.length})`
                            : 'Skip duplicates'}
                        </p>
                      </div>
                      <div>
                        <p className="text-slate-500">Controlled Batch Plan</p>
                        <p className="font-mono-num font-medium text-[#142A48] mt-0.5">
                          {totalOperationsPlanned} writes · {totalBatchesPlanned} batch
                          {totalBatchesPlanned === 1 ? '' : 'es'} ({IMPORT_BATCH_SIZE} max/batch)
                        </p>
                      </div>
                    </div>

                    {analysis.failedRows.length > 0 && (
                      <div className="flex items-center justify-between gap-3 bg-red-50 border border-red-200 rounded-lg px-4 py-2.5 text-xs">
                        <span className="text-red-800">
                          {analysis.failedRows.length} row(s) failed validation and will not be
                          imported.
                        </span>
                        <button
                          type="button"
                          onClick={handleDownloadFailedRows}
                          className="inline-flex items-center gap-1 font-medium text-red-900 underline shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Download Failed Rows</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* STEP 8: BATCH EXECUTION & COMPLETION */}
              {step === 6 && (
                <div className="py-6 space-y-5">
                  {importing ? (
                    <div className="max-w-lg mx-auto text-center space-y-4">
                      <Loader2 className="w-9 h-9 text-[#142A48] animate-spin mx-auto" />
                      <div>
                        <h4 className="text-sm font-semibold text-[#142A48]">
                          Importing Confirmed Leads in Controlled Batches...
                        </h4>
                        <p className="text-xs text-slate-500 mt-1 font-mono-num">
                          Batch {progress?.currentBatch || 1} of {progress?.totalBatches || 1} ·{' '}
                          {progress?.processed || 0} / {progress?.total || totalOperationsPlanned}{' '}
                          records processed
                        </p>
                      </div>
                      <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className="h-full transition-all duration-300"
                          style={{
                            backgroundColor: 'var(--brand-primary)',
                            width: `${
                              progress && progress.total > 0
                                ? Math.round((progress.processed / progress.total) * 100)
                                : 15
                            }%`,
                          }}
                        />
                      </div>
                    </div>
                  ) : execError ? (
                    <div className="max-w-lg mx-auto p-5 rounded-xl bg-red-50 border border-red-200 text-center space-y-3">
                      <AlertTriangle className="w-8 h-8 text-red-600 mx-auto" />
                      <h4 className="text-sm font-semibold text-red-900">Import Interrupted</h4>
                      <p className="text-xs text-red-800">{execError}</p>
                    </div>
                  ) : execResult ? (
                    <div className="max-w-2xl mx-auto space-y-5">
                      <div className="text-center space-y-2">
                        {execResult.status === 'failed' ? (
                          <AlertTriangle className="w-10 h-10 text-red-600 mx-auto" />
                        ) : execResult.status === 'partial' ? (
                          <AlertTriangle className="w-10 h-10 text-amber-600 mx-auto" />
                        ) : (
                          <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
                        )}
                        <h4 className="font-display text-base font-semibold text-[#142A48]">
                          {execResult.status === 'failed'
                            ? 'Bulk Lead Import Failed'
                            : execResult.status === 'partial'
                              ? 'Bulk Lead Import Completed with Warnings'
                              : 'Bulk Lead Import Completed'}
                        </h4>
                        <p className="text-xs text-slate-500">
                          Recorded in Import History · Source file discarded from memory
                        </p>
                      </div>

                      {execResult.batchErrors && execResult.batchErrors.length > 0 && (
                        <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 space-y-1">
                          <p className="font-semibold text-red-900">
                            Some records could not be saved:
                          </p>
                          <ul className="list-disc pl-4 space-y-0.5">
                            {execResult.batchErrors.map((errMsg, idx) => (
                              <li key={idx}>{errMsg}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                        <div className="border border-emerald-200 bg-emerald-50/50 rounded-lg p-3.5">
                          <p className="text-[11px] text-emerald-700">Imported</p>
                          <p className="font-mono-num text-2xl font-semibold text-emerald-800">
                            {execResult.importedCount}
                          </p>
                        </div>
                        <div className="border border-blue-200 bg-blue-50/50 rounded-lg p-3.5">
                          <p className="text-[11px] text-blue-700">Updated</p>
                          <p className="font-mono-num text-2xl font-semibold text-blue-800">
                            {execResult.updatedCount}
                          </p>
                        </div>
                        <div className="border border-amber-200 bg-amber-50/50 rounded-lg p-3.5">
                          <p className="text-[11px] text-amber-700">Duplicates Skipped</p>
                          <p className="font-mono-num text-2xl font-semibold text-amber-800">
                            {execResult.duplicateSkippedCount}
                          </p>
                        </div>
                        <div className="border border-red-200 bg-red-50/50 rounded-lg p-3.5">
                          <p className="text-[11px] text-red-700">Failed</p>
                          <p className="font-mono-num text-2xl font-semibold text-red-800">
                            {execResult.failedCount}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-center gap-3 flex-wrap">
                        {analysis && analysis.failedRows.length > 0 && (
                          <button
                            type="button"
                            onClick={handleDownloadFailedRows}
                            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Download Failed Rows (.csv)</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setActiveTab('history')}
                          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                        >
                          <History className="w-3.5 h-3.5" />
                          <span>View Import History</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleResetWizard}
                          className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-[#142A48]"
                        >
                          Import Another File
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </>
          )}
        </div>

        {/* Modal Footer Navigation */}
        {activeTab === 'wizard' && (
          <div className="px-6 py-3.5 border-t border-slate-200 bg-[#F5F7FA] flex items-center justify-between gap-3">
            <div>
              {step > 1 && step < 6 && (
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() => setStep((s) => (s - 1) as WizardStep)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {step < 6 && (
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-[#142A48]"
                >
                  Cancel
                </button>
              )}

              {step === 2 && (
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <span>Continue to Column Mapping</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}

              {step === 3 && (
                <button
                  type="button"
                  disabled={!hasMandatoryMappings || analyzing}
                  onClick={() => void handleRunValidationAndDedup()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-40"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  {analyzing ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Validating & Checking Duplicates...</span>
                    </>
                  ) : (
                    <>
                      <span>Validate & Detect Duplicates</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              )}

              {step === 4 && (
                <button
                  type="button"
                  disabled={
                    duplicateMode === 'update_selected' && selectedUpdateFields.length === 0
                  }
                  onClick={() => setStep(5)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-40"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <span>Review Import Summary</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              )}

              {step === 5 && (
                <button
                  type="button"
                  disabled={totalOperationsPlanned === 0}
                  onClick={() => void handleConfirmImport()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-40"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Confirm & Import ({totalOperationsPlanned} Records)</span>
                </button>
              )}

              {step === 6 && !importing && (
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  Done
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
