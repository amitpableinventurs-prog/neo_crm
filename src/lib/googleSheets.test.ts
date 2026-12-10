import { describe, expect, it } from 'vitest';
import {
  assembleSheetValues,
  buildLeadsTableForGoogleSheets,
  buildReportTableForGoogleSheets,
  canRoleExportToGoogleSheets,
  canRoleImportFromGoogleSheets,
  clearGoogleSheetsAccessToken,
  convertGoogleSheetToParsedSpreadsheet,
  extractSpreadsheetIdFromInput,
  formatSheetA1Range,
  getGoogleSheetsAccessToken,
  GOOGLE_SHEETS_SCOPES,
  sanitizeCellForSheets,
  sanitizeSheetTabTitle,
} from './googleSheets';
import type { GeneratedReport } from './reportingEngine';
import type { Lead } from '../types/crm';

function makeLead(overrides: Partial<Lead>): Lead {
  return {
    id: 'lead_1',
    companyId: 'comp_alpha',
    fullName: 'Aarav Sharma',
    companyOrOrg: 'Sharma Industries',
    phone: '+91 9876543210',
    email: 'aarav@example.com',
    city: 'Mumbai',
    productInterest: 'ERP Suite',
    source: 'Website',
    campaignName: 'Q4 Search',
    stage: 'Qualified',
    temperature: 'hot',
    lead_temperature: 'hot',
    status: 'open',
    dealValueInr: 150000,
    expectedDealValue: 150000,
    convertedDealValue: 0,
    assignedToUid: 'exec_1',
    assignedToName: 'Priya Nair',
    nextFollowUpAt: '',
    notesSummary: '',
    isArchived: false,
    createdByUid: 'admin_1',
    ...overrides,
  };
}

describe('Google Sheets Integration Helpers', () => {
  it('declares all configured Google Drive and Google Sheets OAuth scopes', () => {
    expect(GOOGLE_SHEETS_SCOPES).toEqual([
      'https://www.googleapis.com/auth/drive',
      'https://www.googleapis.com/auth/drive.file',
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/spreadsheets.readonly',
    ]);
  });

  it('extracts spreadsheet IDs cleanly from full Google Sheets URLs and raw IDs', () => {
    expect(
      extractSpreadsheetIdFromInput(
        'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0'
      )
    ).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');

    expect(
      extractSpreadsheetIdFromInput('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms')
    ).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');

    expect(extractSpreadsheetIdFromInput('not a url')).toBeNull();
    expect(extractSpreadsheetIdFromInput('')).toBeNull();
  });

  it('escapes single quotes and spaces in dynamic sheet tab A1 ranges without hardcoding Sheet1', () => {
    expect(formatSheetA1Range('Q4 Inbound Leads', 'A1:Z2000')).toBe("'Q4 Inbound Leads'!A1:Z2000");
    expect(formatSheetA1Range("Sales Team's Pipeline", 'A1')).toBe("'Sales Team''s Pipeline'!A1");
  });

  it('sanitizes invalid Google Sheets tab title characters and clamps to 100 chars', () => {
    expect(sanitizeSheetTabTitle('Q4: Sales / Revenue? [2026]*\\')).toBe('Q4 Sales Revenue 2026');
    expect(sanitizeSheetTabTitle('   :/*/   ', 'Leads')).toBe('Leads');
    expect(sanitizeSheetTabTitle('A'.repeat(140)).length).toBe(100);
  });

  it('neutralizes spreadsheet formula injection payloads before writing to Google Sheets', () => {
    expect(sanitizeCellForSheets('=HYPERLINK("http://evil.example","click")')).toBe(
      '\'=HYPERLINK("http://evil.example","click")'
    );
    expect(sanitizeCellForSheets('+1+1')).toBe("'+1+1");
    expect(sanitizeCellForSheets('-2*3')).toBe("'-2*3");
    expect(sanitizeCellForSheets('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCellForSheets('Normal Customer')).toBe('Normal Customer');
    expect(sanitizeCellForSheets(450000)).toBe(450000);
  });

  it('keeps access token strictly in memory and clears cleanly on sign-out', () => {
    clearGoogleSheetsAccessToken();
    expect(getGoogleSheetsAccessToken()).toBeNull();
  });

  it('enforces tenant and account-status RBAC for Google Sheets table export', () => {
    expect(
      canRoleExportToGoogleSheets('client_admin', { status: 'active', subscriptionStatus: 'active' })
    ).toBe(true);
    expect(
      canRoleExportToGoogleSheets('sales_manager', { status: 'active', subscriptionStatus: 'trial' })
    ).toBe(true);
    expect(
      canRoleExportToGoogleSheets('sales_executive', {
        status: 'active',
        subscriptionStatus: 'expiring_soon',
      })
    ).toBe(true);

    // Suspended or expired accounts retain authorized export ONLY for client_admin
    expect(
      canRoleExportToGoogleSheets('client_admin', {
        status: 'suspended',
        subscriptionStatus: 'suspended',
      })
    ).toBe(true);
    expect(
      canRoleExportToGoogleSheets('sales_manager', {
        status: 'suspended',
        subscriptionStatus: 'suspended',
      })
    ).toBe(false);
    expect(
      canRoleExportToGoogleSheets('sales_executive', {
        status: 'active',
        subscriptionStatus: 'expired',
      })
    ).toBe(false);
  });

  it('builds role-scoped and tenant-isolated leads table payloads for Google Sheets', () => {
    const company = {
      id: 'comp_alpha',
      name: 'Alpha Motors',
      currency: 'INR' as const,
      timezone: 'Asia/Kolkata',
    };
    const leads = [
      makeLead({ id: 'l1', companyId: 'comp_alpha', assignedToUid: 'exec_1', fullName: '=CMD()' }),
      makeLead({ id: 'l2', companyId: 'comp_alpha', assignedToUid: 'exec_2', fullName: 'Rohan Mehta' }),
      makeLead({ id: 'l3', companyId: 'comp_other', assignedToUid: 'exec_1', fullName: 'Cross Tenant Leak' }),
    ];

    // Sales Executive sees ONLY their own assigned leads in their own company
    const execPayload = buildLeadsTableForGoogleSheets({
      leads,
      company,
      role: 'sales_executive',
      currentUid: 'exec_1',
    });
    expect(execPayload.rowCount).toBe(1);
    expect(execPayload.rows[0][0]).toBe('=CMD()');

    // Client Admin sees all leads in their company, never cross-tenant leads
    const adminPayload = buildLeadsTableForGoogleSheets({
      leads,
      company,
      role: 'client_admin',
      currentUid: 'admin_1',
    });
    expect(adminPayload.rowCount).toBe(2);
    expect(adminPayload.headers).toContain('Expected Deal Value (INR)');

    // Formula injection neutralized during final matrix assembly
    const matrix = assembleSheetValues({
      headers: execPayload.headers,
      rows: execPayload.rows,
      preambleRows: execPayload.preambleRows,
      includePreamble: false,
      includeHeader: true,
    });
    expect(matrix[0][0]).toBe('Customer Name');
    expect(matrix[1][0]).toBe("'=CMD()");
  });

  it('builds structured report table payloads including metadata preamble and totals footer', () => {
    const mockReport: GeneratedReport = {
      reportId: 'lead_source',
      title: 'Lead Source Report',
      subtitle: 'Channel breakdown',
      periodLabel: 'Last 30 Days',
      dateRange: {
        preset: 'last_30_days',
        label: 'Last 30 Days',
        startMs: 0,
        endMs: 1000,
        fromYmd: '2026-10-27',
        toYmd: '2026-11-26',
      },
      generatedAtIso: '2026-11-26T10:00:00.000Z',
      generatedAtDisplay: '26 Nov 2026, 3:30 PM',
      kpis: [],
      columns: [
        { key: 'source', label: 'Lead Source', align: 'left' },
        { key: 'leads', label: 'Leads', align: 'right' },
        { key: 'value', label: 'Converted Value', align: 'right' },
      ],
      rows: [
        { source: 'Meta Ads', leads: 12, value: '₹4,50,000' },
        { source: '=SUM(1,2)', leads: 5, value: '₹1,20,000' },
      ],
      totalsRow: { source: 'Total', leads: 17, value: '₹5,70,000' },
      chartData: [],
      recordCount: 17,
    };

    const payload = buildReportTableForGoogleSheets({
      report: mockReport,
      companyName: 'Alpha Motors',
      appliedFiltersSummary: 'All Sources',
      role: 'client_admin',
    });

    expect(payload.rowCount).toBe(2);
    expect(payload.headers).toEqual(['Lead Source', 'Leads', 'Converted Value']);
    expect(payload.footerRows).toEqual([['Total', 17, '₹5,70,000']]);

    const matrix = assembleSheetValues({
      headers: payload.headers,
      rows: payload.rows,
      preambleRows: payload.preambleRows,
      footerRows: payload.footerRows,
      includeHeader: true,
      includePreamble: true,
    });

    expect(matrix[0]).toEqual(['Company', 'Alpha Motors']);
    expect(matrix[1]).toEqual(['Report', 'Lead Source Report']);
    // Preamble has 7 rows (6 metadata + 1 blank separator), then headers at index 7
    expect(matrix[7]).toEqual(['Lead Source', 'Leads', 'Converted Value']);
    expect(matrix[8]).toEqual(['Meta Ads', 12, '₹4,50,000']);
    expect(matrix[9]).toEqual(["'=SUM(1,2)", 5, '₹1,20,000']);
    expect(matrix[10]).toEqual(['Total', 17, '₹5,70,000']);
  });

  it('restricts Google Sheets bulk lead import strictly to active Client Admins and Sales Managers', () => {
    expect(
      canRoleImportFromGoogleSheets('client_admin', {
        status: 'active',
        subscriptionStatus: 'active',
      })
    ).toBe(true);
    expect(
      canRoleImportFromGoogleSheets('sales_manager', {
        status: 'active',
        subscriptionStatus: 'trial',
      })
    ).toBe(true);
    expect(
      canRoleImportFromGoogleSheets('sales_executive', {
        status: 'active',
        subscriptionStatus: 'active',
      })
    ).toBe(false);
    expect(
      canRoleImportFromGoogleSheets('client_admin', {
        status: 'suspended',
        subscriptionStatus: 'suspended',
      })
    ).toBe(false);
    expect(
      canRoleImportFromGoogleSheets('sales_manager', {
        status: 'active',
        subscriptionStatus: 'expired',
      })
    ).toBe(false);
  });

  it('converts Google Sheets tab values into a ParsedSpreadsheet with row/column caps and empty-tab validation', () => {
    const parsed = convertGoogleSheetToParsedSpreadsheet({
      spreadsheetTitle: 'Inbound Campaign Leads',
      sheetTitle: 'Nov 2026 / Meta',
      sheetData: {
        headers: ['Customer Name', 'Phone Number', 'Email'],
        rows: [
          ['Priya Verma', '+91 9876543210', 'priya@example.com'],
          ['Rohan Shah', '+91 9811122233', ''],
        ],
        totalNonEmptyRows: 2,
      },
    });

    expect(parsed.fileFormat).toBe('google_sheets');
    expect(parsed.fileName).toBe('Google Sheet: Inbound Campaign Leads [Nov 2026 Meta]');
    expect(parsed.headers).toEqual(['Customer Name', 'Phone Number', 'Email']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.warnings).toEqual([]);

    // Clamps rows above maxRows with a clear warning
    const clamped = convertGoogleSheetToParsedSpreadsheet({
      spreadsheetTitle: 'Large Sheet',
      sheetTitle: 'Leads',
      sheetData: {
        headers: ['Name', 'Phone'],
        rows: [
          ['A', '9000000001'],
          ['B', '9000000002'],
          ['C', '9000000003'],
        ],
        totalNonEmptyRows: 3,
      },
      maxRows: 2,
    });
    expect(clamped.rows).toHaveLength(2);
    expect(clamped.warnings.length).toBe(1);

    // Rejects empty tabs cleanly
    expect(() =>
      convertGoogleSheetToParsedSpreadsheet({
        spreadsheetTitle: 'Empty Sheet',
        sheetTitle: 'Blank',
        sheetData: { headers: ['Name', 'Phone'], rows: [], totalNonEmptyRows: 0 },
      })
    ).toThrow(/no lead rows/i);
  });
});
