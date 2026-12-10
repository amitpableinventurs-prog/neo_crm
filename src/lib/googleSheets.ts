import { GoogleAuthProvider, signInWithPopup, type User } from './db/auth';
import { auth } from './firebase';
import { UNASSIGNED_NAME } from './leadImportExport';
import type { GeneratedReport } from './reportingEngine';
import {
  formatDateTime,
  getConvertedDealValue,
  getExpectedDealValue,
  getLeadTemperature,
  LEAD_TEMPERATURE_META,
} from './validation';
import type { Company, Lead, TenantRole } from '../types/crm';

/**
 * Authorized Google Workspace OAuth scopes for Google Drive & Google Sheets.
 * Kept strictly synchronized with set_up_oauth configuration.
 */
export const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
] as const;

const googleSheetsProvider = new GoogleAuthProvider();
for (const scope of GOOGLE_SHEETS_SCOPES) {
  googleSheetsProvider.addScope(scope);
}
googleSheetsProvider.setCustomParameters({ prompt: 'consent select_account' });

// Strict in-memory OAuth token cache (NEVER persisted to localStorage or sessionStorage).
let cachedAccessToken: string | null = null;
let cachedAccessTokenEmail: string | null = null;
let isAuthorizingSheets = false;

export interface GoogleDriveSpreadsheetFile {
  id: string;
  name: string;
  modifiedTime?: string;
  webViewLink?: string;
}

export interface GoogleSheetTabInfo {
  sheetId: number;
  title: string;
  rowCount: number;
  columnCount: number;
}

export interface GoogleSpreadsheetMetadata {
  spreadsheetId: string;
  title: string;
  spreadsheetUrl: string;
  sheets: GoogleSheetTabInfo[];
}

export interface ParsedGoogleSheetData {
  headers: string[];
  rows: string[][];
  totalNonEmptyRows: number;
}

export function getGoogleSheetsAccessToken(): string | null {
  return cachedAccessToken;
}

export function getGoogleSheetsConnectedEmail(): string | null {
  return cachedAccessTokenEmail;
}

export function clearGoogleSheetsAccessToken(): void {
  cachedAccessToken = null;
  cachedAccessTokenEmail = null;
}

export function isGoogleSheetsAuthorizing(): boolean {
  return isAuthorizingSheets;
}

/**
 * Initiates client-side Google Workspace OAuth via Firebase Auth popup (must be called from user click).
 * Reuses the existing initialized Firebase Auth instance and stores the OAuth access token in memory only.
 */
export async function connectGoogleSheetsAccount(): Promise<{
  user: User;
  accessToken: string;
}> {
  if (isAuthorizingSheets) {
    throw new Error('Google Sheets authorization popup is already open. Please complete or close it first.');
  }
  isAuthorizingSheets = true;
  try {
    const result = await signInWithPopup(auth, googleSheetsProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        'Google did not return an OAuth access token for Google Sheets. Please try signing in again and grant Google Sheets permission.'
      );
    }
    cachedAccessToken = credential.accessToken;
    cachedAccessTokenEmail = result.user.email || null;
    return {
      user: result.user,
      accessToken: cachedAccessToken,
    };
  } finally {
    isAuthorizingSheets = false;
  }
}

/**
 * Extracts a Google Spreadsheet ID from either a full Google Sheets URL or a raw ID string.
 */
export function extractSpreadsheetIdFromInput(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{15,120})/);
  if (urlMatch?.[1]) {
    return urlMatch[1];
  }

  if (/^[a-zA-Z0-9_-]{15,120}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

/**
 * Safely quotes a Google Sheets tab title in A1 notation (handles spaces and single quotes).
 */
export function formatSheetA1Range(sheetTitle: string, cellRange: string): string {
  const escaped = sheetTitle.replace(/'/g, "''");
  return `'${escaped}'!${cellRange}`;
}

/**
 * Neutralizes spreadsheet formula injection (=, +, -, @) on string values before writing to Google Sheets.
 */
export function sanitizeCellForSheets(value: string | number | null | undefined): string | number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  const str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

async function googleApiFetch<T>(
  url: string,
  accessToken: string,
  init: RequestInit = {}
): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });

  if (res.status === 401) {
    clearGoogleSheetsAccessToken();
    throw new Error(
      'Your Google Sheets session expired. Please click "Sign in with Google" to reconnect.'
    );
  }

  const data = (await res.json().catch(() => ({}))) as {
    error?: { message?: string; status?: string };
  } & T;

  if (!res.ok) {
    const msg =
      data?.error?.message || `Google API request failed with HTTP ${res.status}.`;
    throw new Error(msg);
  }

  return data;
}

/**
 * Lists Google Sheets files accessible to the authorized Google account via Drive API v3.
 */
export async function listGoogleSpreadsheets(
  accessToken: string,
  searchQuery = ''
): Promise<GoogleDriveSpreadsheetFile[]> {
  const clauses = [
    "mimeType='application/vnd.google-apps.spreadsheet'",
    'trashed=false',
  ];
  const cleanedSearch = searchQuery.trim().replace(/['\\]/g, '');
  if (cleanedSearch) {
    clauses.push(`name contains '${cleanedSearch}'`);
  }

  const params = new URLSearchParams({
    q: clauses.join(' and '),
    orderBy: 'modifiedTime desc',
    pageSize: '25',
    fields: 'files(id,name,modifiedTime,webViewLink)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const data = await googleApiFetch<{ files?: GoogleDriveSpreadsheetFile[] }>(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    accessToken
  );

  return Array.isArray(data.files) ? data.files : [];
}

/**
 * Fetches spreadsheet metadata and real sheet tab names (never assumes "Sheet1").
 */
export async function fetchSpreadsheetMetadata(
  accessToken: string,
  spreadsheetId: string
): Promise<GoogleSpreadsheetMetadata> {
  const params = new URLSearchParams({
    fields:
      'spreadsheetId,spreadsheetUrl,properties(title),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))',
  });

  const data = await googleApiFetch<{
    spreadsheetId?: string;
    spreadsheetUrl?: string;
    properties?: { title?: string };
    sheets?: Array<{
      properties?: {
        sheetId?: number;
        title?: string;
        gridProperties?: { rowCount?: number; columnCount?: number };
      };
    }>;
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?${params.toString()}`,
    accessToken
  );

  const sheets: GoogleSheetTabInfo[] = (data.sheets || [])
    .map((s) => ({
      sheetId: Number(s.properties?.sheetId ?? 0),
      title: String(s.properties?.title || '').trim(),
      rowCount: Number(s.properties?.gridProperties?.rowCount ?? 0),
      columnCount: Number(s.properties?.gridProperties?.columnCount ?? 0),
    }))
    .filter((s) => Boolean(s.title));

  return {
    spreadsheetId: data.spreadsheetId || spreadsheetId,
    title: data.properties?.title || 'Untitled Spreadsheet',
    spreadsheetUrl:
      data.spreadsheetUrl ||
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`,
    sheets,
  };
}

/**
 * Reads values from a specific sheet tab (bounded to A1:AX2005 for 50 columns & 2,000 data rows + header).
 */
export async function readSheetTabValues(
  accessToken: string,
  spreadsheetId: string,
  sheetTitle: string
): Promise<ParsedGoogleSheetData> {
  const a1Range = formatSheetA1Range(sheetTitle, 'A1:AX2005');
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values/${encodeURIComponent(a1Range)}?majorDimension=ROWS`;

  const data = await googleApiFetch<{ values?: unknown[][] }>(url, accessToken);
  const rawValues = Array.isArray(data.values) ? data.values : [];

  if (rawValues.length === 0) {
    return { headers: [], rows: [], totalNonEmptyRows: 0 };
  }

  const headers = rawValues[0].map((cell, idx) => {
    const label = String(cell ?? '').trim();
    return label || `Column ${idx + 1}`;
  });

  const rows: string[][] = [];
  for (let i = 1; i < rawValues.length; i++) {
    const rawRow = rawValues[i];
    if (!Array.isArray(rawRow)) continue;
    const normalized = headers.map((_, colIdx) => String(rawRow[colIdx] ?? '').trim());
    if (normalized.some((cell) => cell !== '')) {
      rows.push(normalized);
    }
  }

  return {
    headers,
    rows,
    totalNonEmptyRows: rows.length,
  };
}

export interface GoogleSheetsTablePayload {
  headers: string[];
  rows: Array<Array<string | number>>;
  preambleRows?: Array<Array<string | number>>;
  footerRows?: Array<Array<string | number>>;
  rowCount: number;
}

/**
 * Strips characters disallowed by Google Sheets tab names (:, \, /, ?, *, [, ])
 * and clamps length to the Google Sheets API 100-character limit.
 */
export function sanitizeSheetTabTitle(title: string, fallback = 'Export'): string {
  const cleaned = String(title || '')
    .replace(/[:\\/?*[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .trim();
  return cleaned || fallback;
}

/**
 * Evaluates whether a tenant member is authorized to export their scoped data table to Google Sheets.
 * - Active companies: client_admin, sales_manager, and sales_executive (strictly role-scoped).
 * - Suspended / expired companies: only client_admin retains authorized data export access.
 */
export function canRoleExportToGoogleSheets(
  role: TenantRole | null | undefined,
  company: Pick<Company, 'status' | 'subscriptionStatus'> | null | undefined
): boolean {
  if (!role || !company) return false;
  const isAllowedRole =
    role === 'client_admin' || role === 'sales_manager' || role === 'sales_executive';
  if (!isAllowedRole) return false;

  const isCompanyLocked =
    company.status === 'suspended' ||
    company.subscriptionStatus === 'suspended' ||
    company.subscriptionStatus === 'expired';

  if (isCompanyLocked) {
    return role === 'client_admin';
  }
  return true;
}

/**
 * Evaluates whether a tenant member is authorized to bulk-import leads from Google Sheets.
 * Strictly restricted to active Client Administrators and Sales Managers in an active company
 * (matching Firestore security rules on /companies/{companyId}/importHistory and leads).
 */
export function canRoleImportFromGoogleSheets(
  role: TenantRole | null | undefined,
  company: Pick<Company, 'status' | 'subscriptionStatus'> | null | undefined
): boolean {
  if (!role || !company) return false;
  if (role !== 'client_admin' && role !== 'sales_manager') return false;

  const isCompanyLocked =
    company.status === 'suspended' ||
    company.subscriptionStatus === 'suspended' ||
    company.subscriptionStatus === 'expired';

  return !isCompanyLocked;
}

/**
 * Converts a fetched Google Sheets tab into the standard ParsedSpreadsheet shape consumed
 * by the 8-stage bulk LeadImportModal wizard, enforcing row/column caps and safe cell text.
 */
export function convertGoogleSheetToParsedSpreadsheet(params: {
  spreadsheetTitle: string;
  sheetTitle: string;
  sheetData: ParsedGoogleSheetData;
  maxRows?: number;
  maxColumns?: number;
}): {
  fileName: string;
  fileFormat: 'google_sheets';
  headers: string[];
  rows: string[][];
  totalRawRows: number;
  warnings: string[];
} {
  const maxRows = params.maxRows ?? 2000;
  const maxColumns = params.maxColumns ?? 50;
  const warnings: string[] = [];

  if (!params.sheetData.headers || params.sheetData.headers.length === 0) {
    throw new Error(
      `Tab "${params.sheetTitle}" is empty or missing a header row. Add column headers in row 1 and try again.`
    );
  }

  let headers = params.sheetData.headers.map((h, idx) => {
    const clean = String(h ?? '').replace(/\u0000/g, '').trim();
    return clean || `Column ${idx + 1}`;
  });

  if (headers.length > maxColumns) {
    warnings.push(
      `Sheet contains ${headers.length} columns; only the first ${maxColumns} columns were loaded.`
    );
    headers = headers.slice(0, maxColumns);
  }

  const totalRawRows = params.sheetData.rows.length;
  if (totalRawRows === 0) {
    throw new Error(
      `Tab "${params.sheetTitle}" has headers but no lead rows to import.`
    );
  }

  let rawRows = params.sheetData.rows;
  if (rawRows.length > maxRows) {
    warnings.push(
      `Sheet exceeds the ${maxRows.toLocaleString()}-row safety cap; only the first ${maxRows.toLocaleString()} rows were loaded.`
    );
    rawRows = rawRows.slice(0, maxRows);
  }

  const rows = rawRows.map((row) =>
    headers.map((_, colIdx) => {
      const raw = String(row[colIdx] ?? '').replace(/\u0000/g, '').trim();
      return raw;
    })
  );

  const cleanTitle = (params.spreadsheetTitle || 'Google Sheet').trim().slice(0, 120);
  const cleanTab = sanitizeSheetTabTitle(params.sheetTitle, 'Sheet').slice(0, 60);
  const fileName = `Google Sheet: ${cleanTitle} [${cleanTab}]`.slice(0, 200);

  return {
    fileName,
    fileFormat: 'google_sheets',
    headers,
    rows,
    totalRawRows,
    warnings,
  };
}

/**
 * Assembles and formula-sanitizes the full 2D matrix sent to the Google Sheets Values API.
 */
export function assembleSheetValues(params: {
  headers: string[];
  rows: Array<Array<string | number>>;
  preambleRows?: Array<Array<string | number>>;
  footerRows?: Array<Array<string | number>>;
  includeHeader?: boolean;
  includePreamble?: boolean;
}): Array<Array<string | number>> {
  const includeHeader = params.includeHeader !== false;
  const includePreamble = params.includePreamble !== false;

  const matrix: Array<Array<string | number>> = [];

  if (includePreamble && params.preambleRows && params.preambleRows.length > 0) {
    for (const r of params.preambleRows) {
      matrix.push(r.map((cell) => sanitizeCellForSheets(cell)));
    }
  }

  if (includeHeader && params.headers.length > 0) {
    matrix.push(params.headers.map((h) => sanitizeCellForSheets(h)));
  }

  for (const r of params.rows) {
    matrix.push(r.map((cell) => sanitizeCellForSheets(cell)));
  }

  if (params.footerRows && params.footerRows.length > 0) {
    for (const r of params.footerRows) {
      matrix.push(r.map((cell) => sanitizeCellForSheets(cell)));
    }
  }

  return matrix;
}

/**
 * Builds a role-scoped, table-accurate Google Sheets export payload for the current LeadsView table.
 * Hard RBAC guard: Sales Executives can ONLY ever export leads assigned to their own UID.
 */
export function buildLeadsTableForGoogleSheets(params: {
  leads: Lead[];
  company: Pick<Company, 'id' | 'name' | 'currency' | 'timezone'>;
  role: TenantRole;
  currentUid: string;
  viewLabel?: string;
  filterSummary?: string;
}): GoogleSheetsTablePayload {
  const { company, role, currentUid, viewLabel = 'Leads Data Table', filterSummary = 'None' } =
    params;
  const currency = company.currency || 'INR';
  const timezone = company.timezone || 'Asia/Kolkata';

  // Hard RBAC safety guard: enforce company match & executive ownership scope
  const permittedLeads = params.leads.filter((lead) => {
    if (lead.companyId && lead.companyId !== company.id) return false;
    if (role === 'sales_executive') {
      return lead.assignedToUid === currentUid;
    }
    return true;
  });

  const headers = [
    'Customer Name',
    'Company / Org',
    'Phone',
    'Email',
    'City',
    'Product / Service',
    'Lead Source',
    'Campaign',
    'Temperature',
    'Sales Stage',
    'Status',
    'Assigned Executive',
    `Expected Deal Value (${currency})`,
    `Converted Deal Value (${currency})`,
    'Next Follow-Up',
    'Last Updated',
  ];

  const rows: Array<Array<string | number>> = permittedLeads.map((lead) => {
    const temp = getLeadTemperature(lead);
    const statusLabel =
      lead.status === 'won' ? 'Converted (Won)' : lead.status === 'lost' ? 'Lost' : 'Open';

    return [
      lead.fullName || '',
      lead.companyOrOrg || '',
      lead.phone || '',
      lead.email || '',
      lead.city || '',
      lead.productInterest || '',
      lead.source || '',
      lead.campaignName || '',
      LEAD_TEMPERATURE_META[temp].label,
      lead.stage || '',
      lead.isArchived ? `${statusLabel} (Archived)` : statusLabel,
      lead.assignedToName || UNASSIGNED_NAME,
      getExpectedDealValue(lead),
      lead.status === 'won' ? getConvertedDealValue(lead) : 0,
      lead.nextFollowUpAt ? formatDateTime(lead.nextFollowUpAt, timezone) : '',
      lead.updatedAt ? formatDateTime(lead.updatedAt, timezone) : '',
    ];
  });

  const generatedDisplay = formatDateTime(new Date().toISOString(), timezone);
  const scopeLabel =
    role === 'sales_executive' ? 'Assigned Leads Only (Sales Executive)' : 'Company Tenant Scope';

  const preambleRows: Array<Array<string | number>> = [
    ['Company', company.name],
    ['Export View', viewLabel],
    ['Role Scope', scopeLabel],
    ['Generated On', generatedDisplay],
    ['Active Filters', filterSummary],
    ['Matching Records', rows.length],
    [],
  ];

  return {
    headers,
    rows,
    preambleRows,
    rowCount: rows.length,
  };
}

/**
 * Builds a structured Google Sheets export payload for the currently active ReportsView report table,
 * matching the report's metadata masthead, visible columns, data rows, and summary totals row.
 */
export function buildReportTableForGoogleSheets(params: {
  report: GeneratedReport;
  companyName: string;
  appliedFiltersSummary: string;
  role: TenantRole;
}): GoogleSheetsTablePayload {
  const { report, companyName, appliedFiltersSummary, role } = params;

  const headers = report.columns.map((c) => c.label);
  const rows: Array<Array<string | number>> = report.rows.map((row) =>
    report.columns.map((col) => {
      const val = row[col.key];
      if (val === undefined || val === null) return '';
      return val;
    })
  );

  const footerRows: Array<Array<string | number>> =
    report.totalsRow && report.rows.length > 0
      ? [
          report.columns.map((col) => {
            const val = report.totalsRow![col.key];
            if (val === undefined || val === null) return '';
            return val;
          }),
        ]
      : [];

  const scopeLabel =
    role === 'sales_executive'
      ? 'My Assigned Records (Sales Executive)'
      : 'Full Company Tenant Scope';

  const preambleRows: Array<Array<string | number>> = [
    ['Company', companyName],
    ['Report', report.title],
    ['Reporting Period', report.periodLabel],
    ['Generated On', report.generatedAtDisplay],
    ['Data Scope', scopeLabel],
    ['Applied Filters', appliedFiltersSummary],
    [],
  ];

  return {
    headers,
    rows,
    preambleRows,
    footerRows,
    rowCount: rows.length,
  };
}

/**
 * Creates a brand-new Google Spreadsheet populated with sanitized CRM table rows.
 * Caller MUST obtain explicit user confirmation before invoking.
 */
export async function createSpreadsheetWithLeads(params: {
  accessToken: string;
  spreadsheetTitle: string;
  sheetTitle: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  preambleRows?: Array<Array<string | number>>;
  footerRows?: Array<Array<string | number>>;
  includePreamble?: boolean;
}): Promise<{ spreadsheetId: string; spreadsheetUrl: string; updatedRows: number }> {
  const cleanTitle = params.spreadsheetTitle.trim() || 'CRM Export';
  const cleanTab = sanitizeSheetTabTitle(params.sheetTitle, 'Export');

  const created = await googleApiFetch<{
    spreadsheetId: string;
    spreadsheetUrl: string;
    sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
  }>('https://sheets.googleapis.com/v4/spreadsheets', params.accessToken, {
    method: 'POST',
    body: JSON.stringify({
      properties: { title: cleanTitle },
      sheets: [{ properties: { title: cleanTab } }],
    }),
  });

  const resolvedTab = created.sheets?.[0]?.properties?.title || cleanTab;
  const resolvedSheetId = created.sheets?.[0]?.properties?.sheetId;
  const values = assembleSheetValues({
    headers: params.headers,
    rows: params.rows,
    preambleRows: params.preambleRows,
    footerRows: params.footerRows,
    includeHeader: true,
    includePreamble: params.includePreamble,
  });

  const a1Range = formatSheetA1Range(resolvedTab, 'A1');
  await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      created.spreadsheetId
    )}/values/${encodeURIComponent(a1Range)}?valueInputOption=USER_ENTERED`,
    params.accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({
        range: a1Range,
        majorDimension: 'ROWS',
        values,
      }),
    }
  );

  // Apply clean bold header styling & freeze up to the table header row (best-effort, non-blocking)
  if (typeof resolvedSheetId === 'number' && params.headers.length > 0) {
    const preambleLen =
      params.includePreamble !== false && params.preambleRows ? params.preambleRows.length : 0;
    const headerRowIndex = preambleLen;
    const footerStartIndex = headerRowIndex + 1 + params.rows.length;
    const requests: Array<Record<string, unknown>> = [
      {
        repeatCell: {
          range: {
            sheetId: resolvedSheetId,
            startRowIndex: headerRowIndex,
            endRowIndex: headerRowIndex + 1,
            startColumnIndex: 0,
            endColumnIndex: params.headers.length,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.08, green: 0.16, blue: 0.28 },
              textFormat: {
                bold: true,
                foregroundColor: { red: 1, green: 1, blue: 1 },
              },
            },
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat)',
        },
      },
      {
        updateSheetProperties: {
          properties: {
            sheetId: resolvedSheetId,
            gridProperties: { frozenRowCount: headerRowIndex + 1 },
          },
          fields: 'gridProperties.frozenRowCount',
        },
      },
    ];

    if (params.footerRows && params.footerRows.length > 0) {
      requests.push({
        repeatCell: {
          range: {
            sheetId: resolvedSheetId,
            startRowIndex: footerStartIndex,
            endRowIndex: footerStartIndex + params.footerRows.length,
            startColumnIndex: 0,
            endColumnIndex: params.headers.length,
          },
          cell: {
            userEnteredFormat: {
              backgroundColor: { red: 0.95, green: 0.97, blue: 0.98 },
              textFormat: { bold: true },
            },
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat)',
        },
      });
    }

    await googleApiFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        created.spreadsheetId
      )}:batchUpdate`,
      params.accessToken,
      {
        method: 'POST',
        body: JSON.stringify({ requests }),
      }
    ).catch(() => {
      // Formatting is cosmetic; data has already been written successfully.
    });
  }

  return {
    spreadsheetId: created.spreadsheetId,
    spreadsheetUrl:
      created.spreadsheetUrl ||
      `https://docs.google.com/spreadsheets/d/${encodeURIComponent(created.spreadsheetId)}/edit`,
    updatedRows: params.rows.length,
  };
}

/**
 * Appends sanitized CRM table rows to an existing Google Sheet tab.
 * Caller MUST obtain explicit user confirmation before invoking.
 */
export async function appendLeadsToSheetTab(params: {
  accessToken: string;
  spreadsheetId: string;
  sheetTitle: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  includeHeader: boolean;
  preambleRows?: Array<Array<string | number>>;
  footerRows?: Array<Array<string | number>>;
  includePreamble?: boolean;
}): Promise<{ updatedRows: number }> {
  const values = assembleSheetValues({
    headers: params.headers,
    rows: params.rows,
    preambleRows: params.preambleRows,
    footerRows: params.footerRows,
    includeHeader: params.includeHeader,
    includePreamble: params.includePreamble ?? false,
  });

  const a1Range = formatSheetA1Range(params.sheetTitle, 'A1');
  await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      params.spreadsheetId
    )}/values/${encodeURIComponent(
      a1Range
    )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    params.accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        range: a1Range,
        majorDimension: 'ROWS',
        values,
      }),
    }
  );

  return { updatedRows: params.rows.length };
}

/**
 * Clears an existing Google Sheet tab and writes fresh headers + sanitized CRM table rows.
 * Caller MUST obtain explicit user confirmation before invoking.
 */
export async function overwriteSheetTabWithLeads(params: {
  accessToken: string;
  spreadsheetId: string;
  sheetTitle: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  preambleRows?: Array<Array<string | number>>;
  footerRows?: Array<Array<string | number>>;
  includePreamble?: boolean;
}): Promise<{ updatedRows: number }> {
  const clearRange = formatSheetA1Range(params.sheetTitle, 'A1:ZZ10000');
  await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      params.spreadsheetId
    )}/values/${encodeURIComponent(clearRange)}:clear`,
    params.accessToken,
    {
      method: 'POST',
      body: JSON.stringify({}),
    }
  );

  const values = assembleSheetValues({
    headers: params.headers,
    rows: params.rows,
    preambleRows: params.preambleRows,
    footerRows: params.footerRows,
    includeHeader: true,
    includePreamble: params.includePreamble,
  });

  const writeRange = formatSheetA1Range(params.sheetTitle, 'A1');
  await googleApiFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      params.spreadsheetId
    )}/values/${encodeURIComponent(writeRange)}?valueInputOption=USER_ENTERED`,
    params.accessToken,
    {
      method: 'PUT',
      body: JSON.stringify({
        range: writeRange,
        majorDimension: 'ROWS',
        values,
      }),
    }
  );

  return { updatedRows: params.rows.length };
}
