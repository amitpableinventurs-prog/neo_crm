import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import {
  buildSafeCsv,
  buildXlsxBytes,
  MAX_IMPORT_ROWS,
  parseCsvText,
  parseXlsxBytes,
} from './spreadsheet';
import {
  analyzeImportRows,
  buildFailedRowsCsv,
  buildSelectiveDuplicatePatch,
  generateSampleTemplateXlsx,
  LEAD_IMPORT_FIELDS,
  selectLeadsForExport,
  suggestColumnMappings,
  UNASSIGNED_NAME,
  UNASSIGNED_UID,
} from './leadImportExport';
import { sanitizeCsvValue } from '../../server/tenantGuard';
import { DEFAULT_PIPELINE_STAGES } from './validation';
import type { CompanyMember, Lead } from '../types/crm';

function makeLead(overrides: Partial<Lead>): Lead {
  return {
    id: overrides.id || 'lead_1',
    companyId: overrides.companyId || 'comp_apex_motors',
    fullName: overrides.fullName || 'Existing Customer',
    companyOrOrg: overrides.companyOrOrg || '',
    email: overrides.email ?? 'existing@example.in',
    phone: overrides.phone ?? '+91 98220 11111',
    alternatePhone: overrides.alternatePhone ?? '',
    city: overrides.city ?? 'Pune',
    productInterest: overrides.productInterest ?? 'SUV',
    source: overrides.source ?? 'Website',
    campaignName: overrides.campaignName ?? 'Q1 Ads',
    stage: overrides.stage ?? 'New Enquiry',
    lead_temperature: overrides.lead_temperature ?? 'warm',
    temperature: overrides.temperature ?? 'warm',
    expectedDealValue: overrides.expectedDealValue ?? 1200000,
    convertedDealValue: overrides.convertedDealValue ?? 0,
    dealValueInr: overrides.dealValueInr ?? 1200000,
    assignedToUid: overrides.assignedToUid ?? 'exec_ananya',
    assignedToName: overrides.assignedToName ?? 'Ananya Patil',
    nextFollowUpAt: overrides.nextFollowUpAt ?? '2026-12-10T10:00',
    lastContactedAt: overrides.lastContactedAt ?? '',
    notesSummary: overrides.notesSummary ?? 'Original note',
    lostReason: overrides.lostReason ?? '',
    status: overrides.status ?? 'open',
    isArchived: overrides.isArchived ?? false,
    archivedAt: overrides.archivedAt ?? '',
    phoneNormalized: overrides.phoneNormalized ?? '9822011111',
    emailNormalized: overrides.emailNormalized ?? 'existing@example.in',
    createdByUid: 'admin_1',
  };
}

const sampleMembers: CompanyMember[] = [
  {
    id: 'exec_ananya',
    companyId: 'comp_apex_motors',
    uid: 'exec_ananya',
    email: 'ananya.patil@apexmotors.in',
    displayName: 'Ananya Patil',
    designation: 'Senior Sales Executive',
    phone: '+91 98230 41202',
    role: 'sales_executive',
    status: 'active',
    createdByUid: 'admin_1',
  },
  {
    id: 'exec_siddharth',
    companyId: 'comp_apex_motors',
    uid: 'exec_siddharth',
    email: 'siddharth.joshi@apexmotors.in',
    displayName: 'Siddharth Joshi',
    designation: 'EV Executive',
    phone: '+91 98230 41203',
    role: 'sales_executive',
    status: 'active',
    createdByUid: 'admin_1',
  },
];

describe('Neonage CRM — Bulk Lead Import & Export Engine', () => {
  it('parses valid CSV files with quoted commas, BOM, and auto-suggests all 14 supported column mappings', () => {
    const csv = [
      '\uFEFFCustomer Name,Phone Number,Alternative Number,Email,City,Product or Service,Lead Source,Campaign,Assigned Executive,Lead Temperature,Sales Stage,Follow-up Date,Notes,Expected Deal Value',
      '"Sharma, Priya",+91 98220 55501,09822055502,priya@example.in,Mumbai,"EV SUV, Top Trim",Website,Monsoon Launch,ananya.patil@apexmotors.in,hot,Negotiation,15/12/2026,"Wants exchange quote, urgent","₹18,50,000"',
    ].join('\r\n');

    const parsed = parseCsvText(csv, 'valid_leads.csv');
    expect(parsed.headers).toHaveLength(14);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0][0]).toBe('Sharma, Priya');
    expect(parsed.rows[0][5]).toBe('EV SUV, Top Trim');

    const mapping = suggestColumnMappings(parsed.headers);
    const mappedValues = Object.values(mapping).filter(Boolean);
    expect(mappedValues).toHaveLength(LEAD_IMPORT_FIELDS.length);
    expect(mapping[0]).toBe('fullName');
    expect(mapping[1]).toBe('phone');
    expect(mapping[13]).toBe('expectedDealValue');

    const analysis = analyzeImportRows({
      rows: parsed.rows,
      mapping,
      existingCompanyLeads: [],
      companyStages: DEFAULT_PIPELINE_STAGES,
      activeMembers: sampleMembers,
      assignmentMode: 'mapped_column',
      selectedExecutiveUid: '',
    });

    expect(analysis.failedRows).toHaveLength(0);
    expect(analysis.duplicateRows).toHaveLength(0);
    expect(analysis.newRows).toHaveLength(1);
    expect(analysis.newRows[0].assignedToUid).toBe('exec_ananya');
    expect(analysis.newRows[0].lead_temperature).toBe('hot');
    expect(analysis.newRows[0].expectedDealValue).toBe(1850000);
    expect(analysis.newRows[0].nextFollowUpAt).toBe('2026-12-15T10:00');
  });

  it('generates a valid sample Excel (.xlsx) template and round-trip parses it cleanly', () => {
    const xlsxBytes = generateSampleTemplateXlsx({
      name: 'Apex Motors India',
      pipelineStages: DEFAULT_PIPELINE_STAGES,
    });

    // Verify ZIP signature PK\x03\x04
    expect(xlsxBytes[0]).toBe(0x50);
    expect(xlsxBytes[1]).toBe(0x4b);

    const parsed = parseXlsxBytes(xlsxBytes, 'sample_template.xlsx');
    expect(parsed.fileFormat).toBe('xlsx');
    expect(parsed.headers).toHaveLength(14);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0][0]).toBe('Rajeshwari Deshpande');
    expect(parsed.rows[1][13]).toBe('425000');

    const mapping = suggestColumnMappings(parsed.headers);
    const analysis = analyzeImportRows({
      rows: parsed.rows,
      mapping,
      existingCompanyLeads: [],
      companyStages: DEFAULT_PIPELINE_STAGES,
      activeMembers: sampleMembers,
      assignmentMode: 'unassigned',
      selectedExecutiveUid: '',
    });

    expect(analysis.failedRows).toHaveLength(0);
    expect(analysis.newRows).toHaveLength(3);
    expect(analysis.newRows[0].assignedToUid).toBe(UNASSIGNED_UID);
    expect(analysis.newRows[0].assignedToName).toBe(UNASSIGNED_NAME);
  });

  it('rejects malformed CSV/XLSX files, macro-enabled workbooks, and XXE/DOCTYPE payloads, and never executes formulas', () => {
    // 1. Empty CSV
    expect(() => parseCsvText('   ', 'empty.csv')).toThrow(/empty/i);

    // 2. Unclosed CSV quote
    expect(() => parseCsvText('Customer Name,Phone\n"Broken Quote,9822011111', 'bad.csv')).toThrow(
      /unclosed double-quote/i
    );

    // 3. Corrupt non-ZIP bytes claiming to be XLSX
    expect(() => parseXlsxBytes(new TextEncoder().encode('not-a-zip-file'), 'fake.xlsx')).toThrow(
      /Invalid XLSX/i
    );

    // 4. Macro-enabled workbook containing xl/vbaProject.bin
    const enc = new TextEncoder();
    const macroZip = zipSync({
      'xl/vbaProject.bin': enc.encode('macro-payload'),
      'xl/worksheets/sheet1.xml': enc.encode('<worksheet><sheetData/></worksheet>'),
    });
    expect(() => parseXlsxBytes(macroZip, 'macro.xlsx')).toThrow(/Macro-enabled/i);

    // 5. XXE / DOCTYPE declaration inside worksheet XML
    const xxeZip = zipSync({
      'xl/worksheets/sheet1.xml': enc.encode(
        '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><worksheet><sheetData/></worksheet>'
      ),
    });
    expect(() => parseXlsxBytes(xxeZip, 'xxe.xlsx')).toThrow(/Unsafe XML/i);

    // 6. Formula cell inside XLSX: <f> is ignored, only cached <v> literal is read, with warning
    const formulaZip = zipSync({
      'xl/worksheets/sheet1.xml': enc.encode(`<?xml version="1.0"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData>
            <row r="1">
              <c r="A1" t="inlineStr"><is><t>Customer Name</t></is></c>
              <c r="B1" t="inlineStr"><is><t>Phone</t></is></c>
              <c r="C1" t="inlineStr"><is><t>Expected Deal Value</t></is></c>
            </row>
            <row r="2">
              <c r="A2" t="inlineStr"><is><t>Safe Prospect</t></is></c>
              <c r="B2" t="inlineStr"><is><t>9822099999</t></is></c>
              <c r="C2"><f>SUM(100,200)</f><v>300</v></c>
            </row>
          </sheetData>
        </worksheet>`),
    });
    const parsedFormula = parseXlsxBytes(formulaZip, 'formula.xlsx');
    expect(parsedFormula.rows[0][2]).toBe('300');
    expect(parsedFormula.warnings.some((w) => w.includes('formulas were not executed'))).toBe(true);
  });

  it('detects normalized phone/email duplicates within company + in-file duplicates and enforces explicit selective update', () => {
    const existingLead = makeLead({
      id: 'lead_existing_1',
      fullName: 'Vikram Kulkarni',
      phone: '+91 98220-11111',
      phoneNormalized: '9822011111',
      email: 'vikram@company.in',
      emailNormalized: 'vikram@company.in',
      city: 'Pune',
      stage: 'Contacted',
      lead_temperature: 'cold',
      temperature: 'cold',
      notesSummary: 'Keep this original note safe',
    });

    const headers = [
      'Customer Name',
      'Phone Number',
      'Email',
      'City',
      'Sales Stage',
      'Lead Temperature',
      'Notes',
    ];
    const rows = [
      // Duplicate by normalized phone (09822011111 == 9822011111)
      ['Vikram K', '09822011111', '', 'Mumbai', 'Negotiation', 'hot', 'New note from import'],
      // Duplicate by case-insensitive email
      ['Vikram Duplicate Email', '9999988888', 'VIKRAM@COMPANY.IN', 'Delhi', 'Interested', 'warm', ''],
      // Brand new lead
      ['Meera Deshmukh', '+91 98111 22233', 'meera@example.in', 'Nagpur', 'New Enquiry', '', 'Fresh lead'],
      // In-file duplicate of Meera Deshmukh
      ['Meera Duplicate In File', '9811122233', '', 'Nagpur', 'New Enquiry', 'warm', 'Second copy'],
    ];

    const mapping = suggestColumnMappings(headers);
    const analysis = analyzeImportRows({
      rows,
      mapping,
      existingCompanyLeads: [existingLead],
      companyStages: DEFAULT_PIPELINE_STAGES,
      activeMembers: sampleMembers,
      assignmentMode: 'selected_executive',
      selectedExecutiveUid: 'exec_siddharth',
    });

    expect(analysis.failedRows).toHaveLength(0);
    expect(analysis.newRows).toHaveLength(1);
    expect(analysis.newRows[0].fullName).toBe('Meera Deshmukh');
    expect(analysis.newRows[0].lead_temperature).toBe('unclassified'); // defaults to unclassified!
    expect(analysis.newRows[0].assignedToUid).toBe('exec_siddharth');

    // 2 existing company duplicates + 1 in-file duplicate
    expect(analysis.duplicateRows).toHaveLength(3);
    expect(analysis.duplicateRows[0].existingLead?.id).toBe('lead_existing_1');
    expect(analysis.duplicateRows[1].existingLead?.id).toBe('lead_existing_1');
    expect(analysis.duplicateRows[2].existingLead).toBeNull();
    expect(analysis.duplicateRows[2].inFileDuplicateOfRow).toBe(4);

    // Selective update: ONLY updates checked fields ('stage' and 'lead_temperature'), NEVER silently overwrites 'notesSummary' or 'city'!
    const patch = buildSelectiveDuplicatePatch(
      existingLead,
      analysis.duplicateRows[0].parsed,
      ['stage', 'lead_temperature']
    );
    expect(patch).toEqual({
      stage: 'Negotiation',
      status: 'open',
      lead_temperature: 'hot',
      temperature: 'hot',
    });
    expect(patch).not.toHaveProperty('notesSummary');
    expect(patch).not.toHaveProperty('city');
    expect(patch).not.toHaveProperty('fullName');

    // Empty selected fields returns null (never silently overwrites)
    expect(buildSelectiveDuplicatePatch(existingLead, analysis.duplicateRows[0].parsed, [])).toBeNull();
  });

  it('captures missing mandatory fields & invalid formats into failedRows and exports formula-safe failed-rows CSV', () => {
    const headers = ['Customer Name', 'Phone Number', 'Email', 'Expected Deal Value', 'Follow-up Date'];
    const rows = [
      ['', '9822012345', 'a@b.in', '10000', '2026-12-01'], // missing name
      ['Valid Name', '', 'a@b.in', '10000', '2026-12-01'], // missing phone
      ['Bad Email User', '9822012346', 'not-an-email', '-500', 'not-a-date'], // invalid email, negative value, bad date
      ['=CMD|" /C calc"!A0', '123', '', '', ''], // formula injection payload + too-short phone
    ];

    const mapping = suggestColumnMappings(headers);
    const analysis = analyzeImportRows({
      rows,
      mapping,
      existingCompanyLeads: [],
      companyStages: DEFAULT_PIPELINE_STAGES,
      activeMembers: sampleMembers,
      assignmentMode: 'unassigned',
      selectedExecutiveUid: '',
    });

    expect(analysis.newRows).toHaveLength(0);
    expect(analysis.failedRows).toHaveLength(4);
    expect(analysis.failedRows[0].rowNumber).toBe(2);
    expect(analysis.failedRows[0].reasons[0]).toMatch(/Customer Name/i);
    expect(analysis.failedRows[1].reasons[0]).toMatch(/Phone Number/i);
    expect(analysis.failedRows[2].reasons.length).toBeGreaterThanOrEqual(3);

    const failedCsv = buildFailedRowsCsv(headers, analysis.failedRows);
    expect(failedCsv).toContain("'=CMD|"); // formula injection neutralized!
    expect(failedCsv).toContain('Row Number,Error Reason,Customer Name');
  });

  it('handles large imports (1,250 rows) within bounds and enforces the 2,000-row safety cap', () => {
    const lines = ['Customer Name,Phone Number,City,Lead Temperature'];
    for (let i = 1; i <= 1250; i++) {
      const phone = `98220${String(10000 + i).slice(-5)}`;
      lines.push(`Prospect ${i},${phone},Pune,${i % 3 === 0 ? 'hot' : ''}`);
    }

    const parsed = parseCsvText(lines.join('\n'), 'large_1250.csv');
    expect(parsed.rows).toHaveLength(1250);

    const mapping = suggestColumnMappings(parsed.headers);
    const analysis = analyzeImportRows({
      rows: parsed.rows,
      mapping,
      existingCompanyLeads: [],
      companyStages: DEFAULT_PIPELINE_STAGES,
      activeMembers: sampleMembers,
      assignmentMode: 'unassigned',
      selectedExecutiveUid: '',
    });

    expect(analysis.newRows).toHaveLength(1250);
    expect(analysis.failedRows).toHaveLength(0);
    expect(Math.ceil(analysis.newRows.length / 50)).toBe(25); // 25 controlled 50-row batches

    // Exceeding MAX_IMPORT_ROWS (2,000) is cleanly rejected
    const oversizedLines = ['Customer Name,Phone Number'];
    for (let i = 1; i <= MAX_IMPORT_ROWS + 5; i++) {
      oversizedLines.push(`Lead ${i},98000${String(10000 + (i % 90000)).slice(-5)}`);
    }
    expect(() => parseCsvText(oversizedLines.join('\n'), 'too_large.csv')).toThrow(/2,000/);
  });

  it('prevents spreadsheet formula injection in exported CSV & XLSX files and enforces RBAC across all 7 export presets', () => {
    // Formula injection neutralization checks (server + client)
    expect(sanitizeCsvValue('=HYPERLINK("http://evil.com","click")')).toBe(
      `"'=HYPERLINK(""http://evil.com"",""click"")"`
    );
    expect(sanitizeCsvValue('  =1+1')).toBe(`'  =1+1`);
    expect(sanitizeCsvValue('+123456')).toBe(`'+123456`);
    expect(sanitizeCsvValue('-SUM(A1:A2)')).toBe(`'-SUM(A1:A2)`);
    expect(sanitizeCsvValue('@SUM(1,2)')).toBe(`"'@SUM(1,2)"`);

    const safeCsv = buildSafeCsv(['Name', 'Notes'], [['Alice', '=IMPORTXML("http://x")']]);
    expect(safeCsv).toContain("'=IMPORTXML");

    const safeXlsx = buildXlsxBytes('Export', ['Name', 'Notes'], [['Alice', '=1+1']]);
    const reParsed = parseXlsxBytes(safeXlsx, 'export.xlsx');
    expect(reParsed.rows[0][1]).toBe("'=1+1");

    // 7 Export Presets & Role Isolation
    const leads: Lead[] = [
      makeLead({ id: 'l_cold', assignedToUid: 'exec_ananya', lead_temperature: 'cold', temperature: 'cold' }),
      makeLead({ id: 'l_warm', assignedToUid: 'exec_ananya', lead_temperature: 'warm', temperature: 'warm' }),
      makeLead({ id: 'l_hot', assignedToUid: 'exec_siddharth', lead_temperature: 'hot', temperature: 'hot' }),
      makeLead({
        id: 'l_won',
        assignedToUid: 'exec_siddharth',
        lead_temperature: 'hot',
        temperature: 'hot',
        stage: 'Converted',
        status: 'won',
      }),
      makeLead({ id: 'l_arch', assignedToUid: 'exec_ananya', isArchived: true }),
    ];

    // Manager exporting each preset
    expect(
      selectLeadsForExport({
        allPermittedLeads: leads,
        filteredLeads: [leads[0]],
        role: 'sales_manager',
        currentUid: 'mgr_1',
        preset: 'all_permitted',
      }).map((l) => l.id)
    ).toEqual(['l_cold', 'l_warm', 'l_hot', 'l_won']);

    expect(
      selectLeadsForExport({
        allPermittedLeads: leads,
        filteredLeads: [leads[0]],
        role: 'sales_manager',
        currentUid: 'mgr_1',
        preset: 'filtered',
      }).map((l) => l.id)
    ).toEqual(['l_cold']);

    expect(
      selectLeadsForExport({
        allPermittedLeads: leads,
        filteredLeads: leads,
        role: 'sales_manager',
        currentUid: 'mgr_1',
        preset: 'executive',
        executiveUid: 'exec_siddharth',
      }).map((l) => l.id)
    ).toEqual(['l_hot', 'l_won']);

    expect(
      selectLeadsForExport({
        allPermittedLeads: leads,
        filteredLeads: leads,
        role: 'sales_manager',
        currentUid: 'mgr_1',
        preset: 'cold',
      }).map((l) => l.id)
    ).toEqual(['l_cold']);

    expect(
      selectLeadsForExport({
        allPermittedLeads: leads,
        filteredLeads: leads,
        role: 'sales_manager',
        currentUid: 'mgr_1',
        preset: 'warm',
      }).map((l) => l.id)
    ).toEqual(['l_warm']);

    expect(
      selectLeadsForExport({
        allPermittedLeads: leads,
        filteredLeads: leads,
        role: 'sales_manager',
        currentUid: 'mgr_1',
        preset: 'hot',
      }).map((l) => l.id)
    ).toEqual(['l_hot', 'l_won']);

    expect(
      selectLeadsForExport({
        allPermittedLeads: leads,
        filteredLeads: leads,
        role: 'sales_manager',
        currentUid: 'mgr_1',
        preset: 'converted',
      }).map((l) => l.id)
    ).toEqual(['l_won']);

    // Sales Executive RBAC Isolation: even if requesting executive='exec_siddharth', Ananya can ONLY export her own assigned leads
    expect(
      selectLeadsForExport({
        allPermittedLeads: leads,
        filteredLeads: leads,
        role: 'sales_executive',
        currentUid: 'exec_ananya',
        preset: 'executive',
        executiveUid: 'exec_siddharth',
      }).map((l) => l.id)
    ).toEqual(['l_cold', 'l_warm']);
  });

  it('parses real-world Microsoft Excel XLSX files with printerSettings.bin, scientific-notation phones, styled empty far columns, and self-closing XML tags', () => {
    const enc = new TextEncoder();
    const realExcelZip = zipSync({
      // Standard Excel binary metadata that MUST NOT trigger false macro rejection
      'xl/printerSettings/printerSettings1.bin': enc.encode('binary-printer-settings'),
      'xl/workbook.xml': enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
        <x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <x:sheets>
            <x:sheet name="Leads Q4" sheetId="1" r:id="rId1"/>
          </x:sheets>
        </x:workbook>`),
      'xl/_rels/workbook.xml.rels': enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="../worksheets/sheet1.xml"/>
        </Relationships>`),
      // Reversed attribute order on <numFmt> (formatCode before numFmtId)
      'xl/styles.xml': enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
        <x:styleSheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <x:numFmts count="1">
            <x:numFmt formatCode="dd-mm-yyyy" numFmtId="164"/>
          </x:numFmts>
          <x:cellXfs count="2">
            <x:xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
            <x:xf numFmtId="164" fontId="0" fillId="0" borderId="0" applyNumberFormat="1"/>
          </x:cellXfs>
        </x:styleSheet>`),
      // Contains an empty <si/> AND a phonetic <rPh> run that must not shift indices or corrupt text
      'xl/sharedStrings.xml': enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
        <x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <x:si><x:t>Customer Name</x:t></x:si>
          <x:si/>
          <x:si><x:t>Phone No.</x:t></x:si>
          <x:si><x:t>Follow-up Date</x:t></x:si>
          <x:si><x:t>Aarav Mehta</x:t><x:rPh sb="0" eb="5"><x:t>PHONETIC</x:t></x:rPh></x:si>
          <x:si><x:t>Diya Nair</x:t></x:si>
        </x:sst>`),
      // Contains self-closing empty row, styled empty cell at AZ1 & XFD1, scientific-notation phone, .0 phone, and styled date serial
      'xl/worksheets/sheet1.xml': enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
        <x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <x:sheetData>
            <x:row r="1">
              <x:c r="A1" t="s"><x:v>0</x:v></x:c>
              <x:c r="B1" t="s"><x:v>2</x:v></x:c>
              <x:c r="C1" t="s"><x:v>3</x:v></x:c>
              <x:c r="AZ1" s="1"/>
              <x:c r="XFD1" s="1"/>
            </x:row>
            <x:row r="2" ht="15"/>
            <x:row r="3">
              <x:c r="A3" t="s"><x:v>4</x:v></x:c>
              <x:c r="B3"><x:v>9.1982204512E+11</x:v></x:c>
              <x:c r="C3" s="1"><x:v>46361</x:v></x:c>
            </x:row>
            <x:row r="4">
              <x:c r="A4" t="s"><x:v>5</x:v></x:c>
              <x:c r="B4"><x:v>9822045129.0</x:v></x:c>
              <x:c r="C4"><x:v>46362</x:v></x:c>
            </x:row>
          </x:sheetData>
        </x:worksheet>`),
    });

    const parsed = parseXlsxBytes(realExcelZip, 'real_excel_leads.xlsx');
    expect(parsed.selectedSheetName).toBe('Leads Q4');
    expect(parsed.headers).toEqual(['Customer Name', 'Phone No.', 'Follow-up Date']);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]).toEqual(['Aarav Mehta', '919822045120', '2026-12-05']);
    expect(parsed.rows[1]).toEqual(['Diya Nair', '9822045129', '46362']);

    const mapping = suggestColumnMappings(parsed.headers);
    expect(mapping[0]).toBe('fullName');
    expect(mapping[1]).toBe('phone');
    expect(mapping[2]).toBe('nextFollowUpAt');

    const analysis = analyzeImportRows({
      rows: parsed.rows,
      mapping,
      existingCompanyLeads: [],
      companyStages: DEFAULT_PIPELINE_STAGES,
      activeMembers: sampleMembers,
      assignmentMode: 'unassigned',
      selectedExecutiveUid: '',
    });

    expect(analysis.failedRows).toHaveLength(0);
    expect(analysis.newRows).toHaveLength(2);
    expect(analysis.newRows[0].phone).toBe('919822045120');
    expect(analysis.newRows[0].phoneNormalized).toBe('9822045120');
    expect(analysis.newRows[0].nextFollowUpAt).toBe('2026-12-05T10:00');
    // Unformatted Excel serial date 46362 in Follow-up Date column also parses cleanly
    expect(analysis.newRows[1].nextFollowUpAt).toBe('2026-12-06T10:00');

    // ActiveX and embedded OLE binaries MUST still be blocked
    const activeXZip = zipSync({
      'xl/activeX/activeX1.xml': enc.encode('<ocx/>'),
      'xl/worksheets/sheet1.xml': enc.encode('<worksheet><sheetData/></worksheet>'),
    });
    expect(() => parseXlsxBytes(activeXZip, 'activex.xlsx')).toThrow(/Macro-enabled/i);
  });

  it('auto-selects the first non-empty sheet in multi-sheet XLSX files, skips title banners, and handles re-imported escaped phones', () => {
    const enc = new TextEncoder();
    const multiSheetZip = zipSync({
      'xl/workbook.xml': enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets>
            <sheet name="Summary" sheetId="1" r:id="rId1"/>
            <sheet name="Campaign Leads" sheetId="2" r:id="rId2"/>
          </sheets>
        </workbook>`),
      'xl/_rels/workbook.xml.rels': enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
          <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>
        </Relationships>`),
      // Sheet 1 is blank
      'xl/worksheets/sheet1.xml': enc.encode('<worksheet><sheetData/></worksheet>'),
      // Sheet 2 has a single-cell title banner in row 1, headers in row 2 (starting at column B), and data in row 3
      'xl/worksheets/sheet2.xml': enc.encode(`<?xml version="1.0" encoding="UTF-8"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData>
            <row r="1">
              <c r="B1" t="inlineStr"><is><t>November 2026 Festival Leads</t></is></c>
            </row>
            <row r="2">
              <c r="B2" t="inlineStr"><is><t>Customer Name</t></is></c>
              <c r="C2" t="inlineStr"><is><t>Mobile No.</t></is></c>
              <c r="D2" t="inlineStr"><is><t>City</t></is></c>
            </row>
            <row r="3">
              <c r="B3" t="inlineStr"><is><t>Kiran Deshmukh</t></is></c>
              <c r="C3" t="inlineStr"><is><t>'+91 98220 77665</t></is></c>
              <c r="D3" t="inlineStr"><is><t>Pune</t></is></c>
            </row>
          </sheetData>
        </worksheet>`),
    });

    const parsed = parseXlsxBytes(multiSheetZip, 'multisheet.xlsx');
    expect(parsed.availableSheets).toEqual(['Summary', 'Campaign Leads']);
    expect(parsed.selectedSheetName).toBe('Campaign Leads');
    expect(parsed.headerRowNumber).toBe(2);
    expect(parsed.headers).toEqual(['Customer Name', 'Mobile No.', 'City']);
    expect(parsed.rows).toEqual([['Kiran Deshmukh', "'+91 98220 77665", 'Pune']]);

    const mapping = suggestColumnMappings(parsed.headers);
    const analysis = analyzeImportRows({
      rows: parsed.rows,
      mapping,
      existingCompanyLeads: [],
      companyStages: DEFAULT_PIPELINE_STAGES,
      activeMembers: sampleMembers,
      assignmentMode: 'unassigned',
      selectedExecutiveUid: '',
      firstDataRowNumber: (parsed.headerRowNumber || 1) + 1,
    });
    expect(analysis.failedRows).toHaveLength(0);
    expect(analysis.newRows).toHaveLength(1);
    expect(analysis.newRows[0].rowNumber).toBe(3);
    expect(analysis.newRows[0].phone).toBe('+91 98220 77665');
    expect(analysis.newRows[0].phoneNormalized).toBe('9822077665');
  });
});
