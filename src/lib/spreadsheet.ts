import { unzipSync, zipSync } from 'fflate';
import { escapeCsvCell } from './validation';
import type { ImportFileFormat } from '../types/crm';

export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB max upload size
export const MAX_IMPORT_ROWS = 2000; // 2,000 data rows max per import
export const MAX_IMPORT_COLUMNS = 100;
export const MAX_DECOMPRESSED_XML_BYTES = 30 * 1024 * 1024; // 30 MB zip-bomb defense

export interface ParsedSpreadsheet {
  fileName: string;
  fileFormat: ImportFileFormat;
  headers: string[];
  rows: string[][];
  totalRawRows: number;
  warnings: string[];
  availableSheets?: string[];
  selectedSheetName?: string;
  headerRowNumber?: number;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function escapeXml(input: string): string {
  return input
    .replace(/\u0000/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function neutralizeFormulaText(value: string): string {
  const clean = value.replace(/\u0000/g, '');
  if (/^[\s\t\r]*[=+\-@]|^[\t\r]/.test(clean)) {
    return `'${clean}`;
  }
  return clean;
}

/**
 * Strips NUL bytes and outer whitespace from untrusted spreadsheet cell text
 * while keeping valid phone prefixes (+91...).
 */
export function sanitizeImportedCellText(raw: string): string {
  return raw.replace(/\u0000/g, '').trim();
}

function columnLettersToIndex(letters: string): number {
  const upper = letters.toUpperCase();
  let idx = 0;
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i) - 64;
    if (code < 1 || code > 26) return -1;
    idx = idx * 26 + code;
  }
  return idx - 1;
}

function indexToColumnLetters(index: number): string {
  let n = index + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

export function excelSerialToIsoDate(serial: number, use1904DateSystem = false): string {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) {
    return String(serial);
  }
  let epochMs: number;
  if (use1904DateSystem) {
    epochMs = Date.UTC(1904, 0, 1) + Math.round(serial * 86400000);
  } else {
    // Excel 1900 epoch (adjusting for Lotus 1-2-3 leap year bug on serial >= 60)
    const adjusted = serial >= 60 ? serial - 1 : serial;
    epochMs = Date.UTC(1899, 11, 31) + Math.round(adjusted * 86400000);
  }
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return String(serial);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return hh === '00' && mi === '00' ? `${yyyy}-${mm}-${dd}` : `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
}

/**
 * Formats Excel numeric cell text so long integers stored in scientific notation
 * (e.g. phone numbers like 9.1982204512E+11) or whole numbers with trailing .0
 * (e.g. 9822045120.0) decode to exact plain digits instead of corrupting values.
 */
function formatExcelNumericValue(rawV: string): string {
  const trimmed = rawV.trim();
  if (!trimmed) return '';

  // Exact string expansion for scientific notation (preserves all mantissa digits cleanly)
  const sciMatch = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(trimmed);
  if (sciMatch) {
    const sign = sciMatch[1] === '-' ? '-' : '';
    const intPart = sciMatch[2];
    const fracPart = sciMatch[3] || '';
    const exp = parseInt(sciMatch[4], 10);

    if (Number.isFinite(exp) && Math.abs(exp) <= 20) {
      const digits = intPart + fracPart;
      const decimalPos = intPart.length + exp;

      if (decimalPos >= digits.length) {
        const expanded = digits + '0'.repeat(decimalPos - digits.length);
        return `${sign}${expanded.replace(/^0+(?=\d)/, '')}`;
      }
      if (decimalPos > 0) {
        const whole = digits.slice(0, decimalPos).replace(/^0+(?=\d)/, '') || '0';
        const frac = digits.slice(decimalPos).replace(/0+$/, '');
        return frac ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
      }
    }

    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      if (Math.abs(num) <= Number.MAX_SAFE_INTEGER && Math.abs(num - Math.round(num)) < 1e-6) {
        return Math.round(num).toFixed(0);
      }
      return String(num);
    }
    return trimmed;
  }

  // Strip redundant trailing .0 / .000 from integer-valued numeric cells (e.g. 9822045120.0)
  if (/^[+-]?\d+\.0+$/.test(trimmed)) {
    return trimmed.replace(/\.0+$/, '');
  }

  return trimmed;
}

function getXmlAttr(attrs: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactRegex = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const exact = exactRegex.exec(attrs);
  if (exact) return decodeXmlEntities(exact[1] ?? exact[2] ?? '');

  // Fallback for namespace-prefixed attribute (e.g., r:id or ns0:id when searching for "id")
  if (!name.includes(':')) {
    const prefixedRegex = new RegExp(
      `(?:^|\\s)[a-zA-Z0-9_]+:${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`
    );
    const prefixed = prefixedRegex.exec(attrs);
    if (prefixed) return decodeXmlEntities(prefixed[1] ?? prefixed[2] ?? '');
  }

  return null;
}

function resolvePosixPath(baseDir: string, target: string): string {
  const cleanTarget = target.replace(/\\/g, '/').trim();
  const rawSegments = cleanTarget.startsWith('/')
    ? cleanTarget.slice(1).split('/')
    : [...(baseDir ? baseDir.split('/') : []), ...cleanTarget.split('/')];

  const resolved: string[] = [];
  for (const seg of rawSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (resolved.length > 0) resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  return resolved.join('/');
}

function extractXmlTextRuns(innerXml: string): string {
  // Remove phonetic guide runs (<rPh>...</rPh>) so IME furigana/phonetics don't pollute cell text
  const withoutPhonetics = innerXml.replace(
    /<(?:[a-zA-Z0-9_]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_]+:)?rPh>/g,
    ''
  );
  const parts: string[] = [];
  const tRegex = /<(?:[a-zA-Z0-9_]+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?t>)/g;
  let tMatch: RegExpExecArray | null;
  while ((tMatch = tRegex.exec(withoutPhonetics)) !== null) {
    if (tMatch[1] !== undefined) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
  }
  return parts.join('');
}

function assertSafeXml(xml: string, entryName: string): void {
  if (xml.length > MAX_DECOMPRESSED_XML_BYTES) {
    throw new Error(`Spreadsheet entry "${entryName}" exceeds the safe memory limit.`);
  }
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(xml)) {
    throw new Error('Unsafe XML declarations (DOCTYPE/ENTITY) are blocked for security.');
  }
}

/**
 * RFC-4180 compliant CSV parser with strict size/row bounds and malformed quote detection.
 */
export function parseCsvText(csvText: string, fileName = 'upload.csv'): ParsedSpreadsheet {
  if (!csvText || !csvText.trim()) {
    throw new Error('The uploaded CSV file is empty.');
  }

  // Strip UTF-8 BOM if present
  const content = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];

    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === ',') {
      currentRow.push(sanitizeImportedCellText(currentField));
      currentField = '';
      fieldStarted = false;
      if (currentRow.length > MAX_IMPORT_COLUMNS) {
        throw new Error(`CSV exceeds the maximum supported limit of ${MAX_IMPORT_COLUMNS} columns.`);
      }
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && content[i + 1] === '\n') {
        i++;
      }
      currentRow.push(sanitizeImportedCellText(currentField));
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      fieldStarted = false;
      if (rows.length > MAX_IMPORT_ROWS + 1) {
        throw new Error(
          `CSV exceeds the maximum limit of ${MAX_IMPORT_ROWS.toLocaleString()} data rows per import. Split the file into smaller batches.`
        );
      }
      continue;
    }

    currentField += ch;
    fieldStarted = true;
  }

  if (inQuotes) {
    throw new Error('Malformed CSV file: an unclosed double-quote was detected.');
  }

  if (fieldStarted || currentRow.length > 0) {
    currentRow.push(sanitizeImportedCellText(currentField));
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow);
    }
  }

  if (rows.length === 0) {
    throw new Error('No header or data rows were found in the CSV file.');
  }

  const rawHeaders = rows[0].map((h, idx) => h || `Column ${idx + 1}`);
  if (rawHeaders.length === 0 || rawHeaders.every((h) => !h.trim())) {
    throw new Error('The CSV header row is empty.');
  }

  const dataRows = rows.slice(1).map((r) => {
    const normalized = new Array<string>(rawHeaders.length).fill('');
    for (let c = 0; c < rawHeaders.length; c++) {
      normalized[c] = r[c] ?? '';
    }
    return normalized;
  });

  if (dataRows.length === 0) {
    throw new Error('The CSV file contains headers but no data rows to import.');
  }

  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new Error(
      `CSV contains ${dataRows.length.toLocaleString()} rows, exceeding the ${MAX_IMPORT_ROWS.toLocaleString()}-row limit.`
    );
  }

  return {
    fileName,
    fileFormat: 'csv',
    headers: rawHeaders,
    rows: dataRows,
    totalRawRows: dataRows.length,
    warnings: [],
    headerRowNumber: 1,
  };
}

function parseSharedStringsXml(xml: string): string[] {
  assertSafeXml(xml, 'xl/sharedStrings.xml');
  const strings: string[] = [];
  // Handles both <si>...</si> and self-closing <si/> (plus optional XML namespace prefixes)
  const siRegex = /<(?:[a-zA-Z0-9_]+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?si>)/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    strings.push(inner === undefined ? '' : extractXmlTextRuns(inner));
  }
  return strings;
}

function parseDateStyleIndices(stylesXml: string): Set<number> {
  assertSafeXml(stylesXml, 'xl/styles.xml');
  const customDateFmtIds = new Set<number>();

  // Parse custom <numFmt .../> regardless of attribute order or XML namespace prefix
  const numFmtRegex = /<(?:[a-zA-Z0-9_]+:)?numFmt\b([^>]*?)\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = numFmtRegex.exec(stylesXml)) !== null) {
    const attrs = m[1];
    const idStr = getXmlAttr(attrs, 'numFmtId');
    const fmtCode = getXmlAttr(attrs, 'formatCode');
    if (!idStr || !fmtCode) continue;

    const id = Number(idStr);
    // Strip quoted literals, escaped chars, and bracketed locale/color tokens ([$-409], [Red])
    const cleanedCode = fmtCode
      .replace(/"[^"]*"/g, '')
      .replace(/\\./g, '')
      .replace(/\[[^\]]*\]/g, '')
      .toLowerCase();
    if (/[ymd]/.test(cleanedCode) && !/^[#0.,;%?e+\-\s/]+$/.test(cleanedCode)) {
      customDateFmtIds.add(id);
    }
  }

  const dateStyleIndices = new Set<number>();
  const cellXfsMatch =
    /<(?:[a-zA-Z0-9_]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?cellXfs>/.exec(stylesXml);
  if (!cellXfsMatch) return dateStyleIndices;

  // Match each opening <xf ...> or self-closing <xf .../> tag once
  const xfRegex = /<(?:[a-zA-Z0-9_]+:)?xf\b([^>]*?)(?:\/>|>)/g;
  let xfIndex = 0;
  let xfMatch: RegExpExecArray | null;
  while ((xfMatch = xfRegex.exec(cellXfsMatch[1])) !== null) {
    const attrs = xfMatch[1];
    const fmtIdStr = getXmlAttr(attrs, 'numFmtId');
    const applyNumFmt = getXmlAttr(attrs, 'applyNumberFormat');
    if (fmtIdStr && !(applyNumFmt === '0' && fmtIdStr === '0')) {
      const fmtId = Number(fmtIdStr);
      // Built-in Excel date/datetime numFmtIds: 14-22, 27-36, 45-47, 50-58
      if (
        (fmtId >= 14 && fmtId <= 22) ||
        (fmtId >= 27 && fmtId <= 36) ||
        (fmtId >= 45 && fmtId <= 47) ||
        (fmtId >= 50 && fmtId <= 58) ||
        customDateFmtIds.has(fmtId)
      ) {
        dateStyleIndices.add(xfIndex);
      }
    }
    xfIndex++;
  }
  return dateStyleIndices;
}

interface WorkbookSheetMeta {
  name: string;
  path: string;
  hidden: boolean;
}

function resolveWorkbookMeta(
  files: Record<string, Uint8Array>,
  decoder: TextDecoder
): { sheets: WorkbookSheetMeta[]; use1904DateSystem: boolean } {
  const workbookBytes = files['xl/workbook.xml'];
  const relsBytes = files['xl/_rels/workbook.xml.rels'];
  let use1904DateSystem = false;
  const resolvedSheets: WorkbookSheetMeta[] = [];

  if (workbookBytes) {
    const wbXml = decoder.decode(workbookBytes);
    assertSafeXml(wbXml, 'xl/workbook.xml');

    const wbPrMatch = /<(?:[a-zA-Z0-9_]+:)?workbookPr\b([^>]*?)\/?>/.exec(wbXml);
    if (wbPrMatch) {
      const d1904 = getXmlAttr(wbPrMatch[1], 'date1904');
      if (d1904 === '1' || d1904?.toLowerCase() === 'true') {
        use1904DateSystem = true;
      }
    }

    const relTargets = new Map<string, string>();
    if (relsBytes) {
      const relsXml = decoder.decode(relsBytes);
      assertSafeXml(relsXml, 'xl/_rels/workbook.xml.rels');

      const relRegex = /<(?:[a-zA-Z0-9_]+:)?Relationship\b([^>]*?)\/?>/g;
      let relMatch: RegExpExecArray | null;
      while ((relMatch = relRegex.exec(relsXml)) !== null) {
        const attrs = relMatch[1];
        const id = getXmlAttr(attrs, 'Id');
        const target = getXmlAttr(attrs, 'Target');
        const type = (getXmlAttr(attrs, 'Type') || '').toLowerCase();
        // Skip non-worksheet relationships (styles, sharedStrings, chartsheets, etc.)
        if (type && !type.includes('worksheet')) continue;
        if (id && target) {
          relTargets.set(id, target);
        }
      }
    }

    const sheetRegex = /<(?:[a-zA-Z0-9_]+:)?sheet\b([^>]*?)\/?>/g;
    let sheetMatch: RegExpExecArray | null;
    while ((sheetMatch = sheetRegex.exec(wbXml)) !== null) {
      const attrs = sheetMatch[1];
      const name = getXmlAttr(attrs, 'name') || `Sheet${resolvedSheets.length + 1}`;
      const rid = getXmlAttr(attrs, 'r:id') || getXmlAttr(attrs, 'id');
      const state = (getXmlAttr(attrs, 'state') || '').toLowerCase();
      const hidden = state === 'hidden' || state === 'veryhidden';
      if (!rid) continue;

      const rawTarget = relTargets.get(rid);
      if (!rawTarget) continue;

      // Try OOXML-standard resolution relative to xl/, then fallback for ../worksheets/ quirks
      const candidates = [
        resolvePosixPath('xl', rawTarget),
        resolvePosixPath('xl/_rels', rawTarget),
        resolvePosixPath('', rawTarget),
      ];
      const matchedPath = candidates.find((p) => Boolean(files[p] || files[p.toLowerCase()]));
      if (matchedPath) {
        resolvedSheets.push({ name, path: matchedPath, hidden });
      }
    }
  }

  if (resolvedSheets.length > 0) {
    return { sheets: resolvedSheets, use1904DateSystem };
  }

  // Fallback when workbook.xml or rels is absent/minimal (e.g. lightweight generated XLSX)
  const fallbackKeys = Array.from(
    new Set(
      Object.keys(files)
        .filter((k) => {
          const lower = k.toLowerCase();
          return (
            lower.startsWith('xl/worksheets/') &&
            lower.endsWith('.xml') &&
            !lower.includes('/_rels/')
          );
        })
        .map((k) => k.toLowerCase())
    )
  ).sort((a, b) => {
    const aNum = parseInt(/sheet(\d+)\.xml$/i.exec(a)?.[1] || '9999', 10);
    const bNum = parseInt(/sheet(\d+)\.xml$/i.exec(b)?.[1] || '9999', 10);
    return aNum - bNum || a.localeCompare(b);
  });

  if (fallbackKeys.length === 0) {
    throw new Error('Malformed XLSX file: no worksheet XML was found inside the workbook.');
  }

  return {
    sheets: fallbackKeys.map((path, idx) => ({
      name: `Sheet${idx + 1}`,
      path,
      hidden: false,
    })),
    use1904DateSystem,
  };
}

interface ParsedWorksheetGrid {
  rows: Array<{ excelRowNumber: number; cells: string[] }>;
  maxColIndex: number;
  formulaCellsIgnored: number;
  truncatedExtraCols: number;
}

function parseWorksheetXml(params: {
  sheetXml: string;
  sheetPath: string;
  sharedStrings: string[];
  dateStyleIndices: Set<number>;
  use1904DateSystem: boolean;
}): ParsedWorksheetGrid {
  const { sheetXml, sheetPath, sharedStrings, dateStyleIndices, use1904DateSystem } = params;
  assertSafeXml(sheetXml, sheetPath);

  const parsedRows: Array<{ excelRowNumber: number; cells: string[] }> = [];
  let maxColIndex = -1;
  let formulaCellsIgnored = 0;
  let truncatedExtraCols = 0;
  let implicitRowNum = 0;

  // Handles both <row ...>...</row> and self-closing <row .../> cleanly
  const rowRegex =
    /<(?:[a-zA-Z0-9_]+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?row>)/g;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowAttrs = rowMatch[1] || '';
    const rowBody = rowMatch[2];
    const explicitRowNum = Number(getXmlAttr(rowAttrs, 'r'));
    const excelRowNumber =
      Number.isInteger(explicitRowNum) && explicitRowNum > 0 ? explicitRowNum : implicitRowNum + 1;
    implicitRowNum = excelRowNumber;

    // Self-closing empty row (<row r="5"/>)
    if (rowBody === undefined || !rowBody.trim()) continue;

    const rowCells: string[] = [];
    let implicitCol = 0;

    const cellRegex =
      /<(?:[a-zA-Z0-9_]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?c>)/g;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';

      const refVal = getXmlAttr(attrs, 'r');
      const refMatch = refVal ? /^([A-Za-z]+)\d+$/.exec(refVal.trim()) : null;
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1]) : implicitCol;
      if (colIdx < 0) continue;
      implicitCol = colIdx + 1;

      const cellType = getXmlAttr(attrs, 't') || '';
      const styleStr = getXmlAttr(attrs, 's');
      const styleIdx = styleStr !== null && styleStr !== '' ? Number(styleStr) : -1;

      const hasFormulaTag = /<(?:[a-zA-Z0-9_]+:)?f\b/.test(body);
      if (hasFormulaTag) {
        formulaCellsIgnored++;
      }

      let value = '';
      if (cellType === 'inlineStr') {
        value = extractXmlTextRuns(body);
      } else {
        const vMatch =
          /<(?:[a-zA-Z0-9_]+:)?v\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_]+:)?v>)/.exec(body);
        const rawV = vMatch && vMatch[1] !== undefined ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const sIdx = Number(rawV);
          value =
            Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length
              ? sharedStrings[sIdx]
              : '';
        } else if (cellType === 'b') {
          value = rawV === '1' || rawV.toLowerCase() === 'true' ? 'TRUE' : 'FALSE';
        } else if (cellType === 'e') {
          value = '';
        } else if (cellType === 'str' || cellType === 'd') {
          // Cached string result from a formula or ISO 8601 date string — never re-evaluated
          value = rawV;
        } else {
          // Numeric or general value
          if (rawV && styleIdx >= 0 && dateStyleIndices.has(styleIdx)) {
            const num = Number(rawV);
            value = Number.isFinite(num)
              ? excelSerialToIsoDate(num, use1904DateSystem)
              : formatExcelNumericValue(rawV);
          } else {
            value = formatExcelNumericValue(rawV);
          }
        }
      }

      const sanitized = sanitizeImportedCellText(value);
      if (!sanitized) {
        // Ignore empty styled cells (including Excel's formatted trailing columns past Z/AZ/XFD)
        continue;
      }

      if (colIdx >= MAX_IMPORT_COLUMNS) {
        truncatedExtraCols++;
        continue;
      }

      if (colIdx > maxColIndex) maxColIndex = colIdx;
      while (rowCells.length <= colIdx) {
        rowCells.push('');
      }
      rowCells[colIdx] = sanitized;
    }

    if (rowCells.some((c) => c.length > 0)) {
      parsedRows.push({ excelRowNumber, cells: rowCells });
    }
    if (parsedRows.length > MAX_IMPORT_ROWS + 5) {
      throw new Error(
        `Spreadsheet exceeds the maximum limit of ${MAX_IMPORT_ROWS.toLocaleString()} data rows per import. Split the file into smaller batches.`
      );
    }
  }

  return { rows: parsedRows, maxColIndex, formulaCellsIgnored, truncatedExtraCols };
}

function looksLikeTitleBanner(firstRow: string[], nextRow: string[]): boolean {
  const firstNonEmpty = firstRow.filter((c) => c.trim().length > 0);
  const nextNonEmpty = nextRow.filter((c) => c.trim().length > 0);
  if (firstNonEmpty.length !== 1 || nextNonEmpty.length < 2) return false;
  // Confirm the next row looks like column headers (at least 2 alphabetic text cells)
  const textHeaderCount = nextNonEmpty.filter((cell) => /[a-zA-Z]{2,}/.test(cell)).length;
  return textHeaderCount >= 2;
}

function finalizeWorksheetGrid(params: {
  grid: ParsedWorksheetGrid;
  fileName: string;
  selectedSheetName: string;
  availableSheets: string[];
  extraWarnings?: string[];
}): ParsedSpreadsheet {
  const { grid, fileName, selectedSheetName, availableSheets, extraWarnings = [] } = params;
  const warnings = [...extraWarnings];

  if (grid.formulaCellsIgnored > 0) {
    warnings.push(
      `${grid.formulaCellsIgnored} formula cell${grid.formulaCellsIgnored === 1 ? '' : 's'} detected — formulas were not executed; only cached literal values were read.`
    );
  }
  if (grid.truncatedExtraCols > 0) {
    warnings.push(
      `Ignored ${grid.truncatedExtraCols} cell${grid.truncatedExtraCols === 1 ? '' : 's'} beyond the ${MAX_IMPORT_COLUMNS}-column limit.`
    );
  }

  if (grid.rows.length === 0) {
    throw new Error(`The Excel worksheet "${selectedSheetName}" is empty.`);
  }

  // Skip a single-cell title banner row above the real header row if detected
  let headerIdx = 0;
  if (grid.rows.length >= 3 && looksLikeTitleBanner(grid.rows[0].cells, grid.rows[1].cells)) {
    headerIdx = 1;
    warnings.push(
      `Skipped title banner on row ${grid.rows[0].excelRowNumber} and used row ${grid.rows[1].excelRowNumber} as column headers.`
    );
  }

  const headerEntry = grid.rows[headerIdx];
  const dataEntries = grid.rows.slice(headerIdx + 1);

  if (dataEntries.length === 0) {
    throw new Error(
      `The Excel worksheet "${selectedSheetName}" contains headers but no data rows to import.`
    );
  }

  if (dataEntries.length > MAX_IMPORT_ROWS) {
    throw new Error(
      `Spreadsheet contains ${dataEntries.length.toLocaleString()} data rows, exceeding the ${MAX_IMPORT_ROWS.toLocaleString()}-row limit. Split the file into smaller batches.`
    );
  }

  const totalCols = Math.max(headerEntry.cells.length, grid.maxColIndex + 1);

  // Trim leading completely empty columns (common when data starts at column B instead of A)
  let startCol = 0;
  while (startCol < totalCols - 1) {
    const headerEmpty = !(headerEntry.cells[startCol] || '').trim();
    const allDataEmpty = dataEntries.every((r) => !(r.cells[startCol] || '').trim());
    if (headerEmpty && allDataEmpty) {
      startCol++;
    } else {
      break;
    }
  }

  // Trim trailing completely empty columns where header is empty and all rows are empty
  let endCol = totalCols;
  while (endCol > startCol + 1) {
    const col = endCol - 1;
    const headerEmpty = !(headerEntry.cells[col] || '').trim();
    const allDataEmpty = dataEntries.every((r) => !(r.cells[col] || '').trim());
    if (headerEmpty && allDataEmpty) {
      endCol--;
    } else {
      break;
    }
  }

  const finalHeaders: string[] = [];
  for (let c = startCol; c < endCol; c++) {
    finalHeaders.push((headerEntry.cells[c] || '').trim() || `Column ${c - startCol + 1}`);
  }

  const dataRows = dataEntries.map((entry) => {
    const normalized = new Array<string>(finalHeaders.length).fill('');
    for (let c = startCol; c < endCol; c++) {
      normalized[c - startCol] = entry.cells[c] ?? '';
    }
    return normalized;
  });

  return {
    fileName,
    fileFormat: 'xlsx',
    headers: finalHeaders,
    rows: dataRows,
    totalRawRows: dataRows.length,
    warnings,
    availableSheets,
    selectedSheetName,
    headerRowNumber: headerEntry.excelRowNumber,
  };
}

/**
 * Safe OOXML (.xlsx) parser:
 * - Rejects macro-enabled / embedded-object archives (vbaProject, vbaData, macroSheets, activeX, embeddings)
 *   and DOCTYPE/XXE payloads while allowing benign Microsoft Excel metadata (e.g. printerSettings*.bin)
 * - Enforces decompressed XML memory limits against ZIP bombs (both header size & actual inflated bytes)
 * - Supports XML namespace prefixes, self-closing tags, multi-sheet workbooks, Excel numeric phones, and dates
 * - NEVER evaluates spreadsheet formulas (<f> tags are ignored; only cached literal values are read)
 */
export function parseXlsxBytes(
  bytes: Uint8Array,
  fileName = 'upload.xlsx',
  options?: { sheetName?: string }
): ParsedSpreadsheet {
  if (!bytes || bytes.length < 4) {
    throw new Error('The uploaded Excel file is empty or truncated.');
  }
  if (bytes.length > MAX_IMPORT_FILE_BYTES) {
    throw new Error(
      `File exceeds the ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB upload limit.`
    );
  }
  // Verify ZIP local file header signature (PK\x03\x04)
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    throw new Error('Invalid XLSX file format. Upload a genuine .xlsx Excel workbook or .csv file.');
  }

  let totalDeclaredUncompressed = 0;
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes, {
      filter: (file) => {
        const cleanName = file.name.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '');
        const nameLower = cleanName.toLowerCase();

        // Reject actual macro, ActiveX, and embedded executable payloads immediately.
        // Benign Excel metadata binaries such as xl/printerSettings/printerSettings1.bin are safely skipped.
        const isMacroOrExecutable =
          nameLower.includes('vbaproject') ||
          nameLower.includes('vbadata') ||
          nameLower.includes('/macrosheets/') ||
          nameLower.startsWith('xl/macrosheets/') ||
          nameLower.includes('/activex/') ||
          nameLower.startsWith('xl/activex/') ||
          nameLower.includes('/embeddings/') ||
          nameLower.startsWith('xl/embeddings/');
        if (isMacroOrExecutable) {
          throw new Error(
            'Macro-enabled workbooks are blocked for security. Save the spreadsheet as a standard .xlsx or .csv file.'
          );
        }

        // Only inflate XML/rels parts we actually inspect
        const needed =
          nameLower === 'xl/workbook.xml' ||
          nameLower === 'xl/_rels/workbook.xml.rels' ||
          nameLower === 'xl/sharedstrings.xml' ||
          nameLower === 'xl/styles.xml' ||
          (nameLower.startsWith('xl/worksheets/') &&
            nameLower.endsWith('.xml') &&
            !nameLower.includes('/_rels/'));
        if (!needed) return false;

        totalDeclaredUncompressed += file.originalSize || 0;
        if (totalDeclaredUncompressed > MAX_DECOMPRESSED_XML_BYTES) {
          throw new Error('Spreadsheet exceeds safe decompressed memory limits.');
        }
        return true;
      },
    });
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes('Macro-enabled') || err.message.includes('memory limits'))
    ) {
      throw err;
    }
    throw new Error('Malformed or corrupted XLSX workbook. Unable to read spreadsheet archive.');
  }

  // Verify actual inflated byte budget (protects against spoofed ZIP header sizes)
  let totalActualBytes = 0;
  const normalizedFiles: Record<string, Uint8Array> = {};
  for (const [key, val] of Object.entries(unzipped)) {
    totalActualBytes += val.byteLength;
    if (totalActualBytes > MAX_DECOMPRESSED_XML_BYTES) {
      throw new Error('Spreadsheet exceeds safe decompressed memory limits.');
    }
    const cleanKey = key.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '');
    normalizedFiles[cleanKey] = val;
    normalizedFiles[cleanKey.toLowerCase()] = val;
  }

  const decoder = new TextDecoder('utf-8');
  const { sheets, use1904DateSystem } = resolveWorkbookMeta(normalizedFiles, decoder);

  const visibleSheets = sheets.filter((s) => !s.hidden);
  const candidateSheets = visibleSheets.length > 0 ? visibleSheets : sheets;
  const availableSheetNames = candidateSheets.map((s) => s.name);

  const sharedStringsBytes =
    normalizedFiles['xl/sharedStrings.xml'] || normalizedFiles['xl/sharedstrings.xml'];
  const sharedStrings = sharedStringsBytes
    ? parseSharedStringsXml(decoder.decode(sharedStringsBytes))
    : [];

  const stylesBytes = normalizedFiles['xl/styles.xml'];
  const dateStyleIndices = stylesBytes
    ? parseDateStyleIndices(decoder.decode(stylesBytes))
    : new Set<number>();

  const loadSheetGrid = (sheet: WorkbookSheetMeta): ParsedWorksheetGrid => {
    const sheetBytes = normalizedFiles[sheet.path] || normalizedFiles[sheet.path.toLowerCase()];
    if (!sheetBytes) {
      throw new Error(`Malformed XLSX file: worksheet "${sheet.name}" content is missing.`);
    }
    return parseWorksheetXml({
      sheetXml: decoder.decode(sheetBytes),
      sheetPath: sheet.path,
      sharedStrings,
      dateStyleIndices,
      use1904DateSystem,
    });
  };

  // Explicit sheet requested by user
  if (options?.sheetName) {
    const requested =
      sheets.find((s) => s.name === options.sheetName) ||
      sheets.find((s) => s.name.toLowerCase() === options.sheetName?.toLowerCase());
    if (!requested) {
      throw new Error(`Worksheet "${options.sheetName}" was not found in this Excel workbook.`);
    }
    const grid = loadSheetGrid(requested);
    return finalizeWorksheetGrid({
      grid,
      fileName,
      selectedSheetName: requested.name,
      availableSheets: availableSheetNames,
    });
  }

  // Auto-select first visible worksheet; if empty or header-only, fall back to first sheet with data rows
  const firstSheet = candidateSheets[0];
  const firstGrid = loadSheetGrid(firstSheet);
  if (firstGrid.rows.length >= 2) {
    return finalizeWorksheetGrid({
      grid: firstGrid,
      fileName,
      selectedSheetName: firstSheet.name,
      availableSheets: availableSheetNames,
    });
  }

  for (let i = 1; i < candidateSheets.length; i++) {
    const altSheet = candidateSheets[i];
    const altGrid = loadSheetGrid(altSheet);
    if (altGrid.rows.length >= 2) {
      return finalizeWorksheetGrid({
        grid: altGrid,
        fileName,
        selectedSheetName: altSheet.name,
        availableSheets: availableSheetNames,
        extraWarnings: [
          `Worksheet "${firstSheet.name}" had no data rows; automatically loaded "${altSheet.name}".`,
        ],
      });
    }
  }

  // No sheet had >= 2 rows — surface a clear error from the first sheet
  return finalizeWorksheetGrid({
    grid: firstGrid,
    fileName,
    selectedSheetName: firstSheet.name,
    availableSheets: availableSheetNames,
  });
}

/**
 * Parses an uploaded browser File (.csv or .xlsx) completely in memory (never stored permanently).
 */
export async function parseUploadedSpreadsheetFile(
  file: File,
  options?: { sheetName?: string }
): Promise<ParsedSpreadsheet> {
  if (!file || file.size === 0) {
    throw new Error('The selected file is empty.');
  }
  if (file.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error(
      `File size (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the ${Math.round(
        MAX_IMPORT_FILE_BYTES / (1024 * 1024)
      )} MB upload limit.`
    );
  }

  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.xlsm') || lowerName.endsWith('.xlsb') || lowerName.endsWith('.xls')) {
    throw new Error(
      'Legacy .xls and macro-enabled .xlsm/.xlsb files are not supported. Save your file as .xlsx or .csv.'
    );
  }

  const isCsv = lowerName.endsWith('.csv') || file.type === 'text/csv';
  const isXlsx =
    lowerName.endsWith('.xlsx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  if (!isCsv && !isXlsx) {
    throw new Error('Unsupported file format. Please upload a .csv or .xlsx file.');
  }

  if (isCsv) {
    const text = await file.text();
    return parseCsvText(text, file.name);
  }

  const buffer = await file.arrayBuffer();
  return parseXlsxBytes(new Uint8Array(buffer), file.name, options);
}

/**
 * Generates a formula-injection-safe CSV string from headers and rows.
 */
export function buildSafeCsv(headers: string[], rows: Array<Array<string | number | null | undefined>>): string {
  const lines = [headers.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvCell(cell)).join(','));
  }
  return lines.join('\r\n');
}

/**
 * Generates a valid, lightweight, macro-free OOXML .xlsx workbook binary.
 * All text cells use safe inlineStr (never <f> formula nodes) and neutralize formula-leading strings.
 */
export function buildXlsxBytes(
  sheetName: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
  options?: { neutralizeFormulas?: boolean }
): Uint8Array {
  const safeSheetName = escapeXml(
    sheetName.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Leads'
  );
  const sanitizeStrings = options?.neutralizeFormulas !== false;

  const xmlRows: string[] = [];
  const allRows: Array<Array<string | number | null | undefined>> = [headers, ...rows];

  for (let rIdx = 0; rIdx < allRows.length; rIdx++) {
    const excelRowNum = rIdx + 1;
    const row = allRows[rIdx];
    const cellsXml: string[] = [];

    for (let cIdx = 0; cIdx < row.length; cIdx++) {
      const colRef = `${indexToColumnLetters(cIdx)}${excelRowNum}`;
      const rawVal = row[cIdx];

      if (rawVal === null || rawVal === undefined || rawVal === '') {
        continue;
      }

      if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rIdx > 0) {
        cellsXml.push(`<c r="${colRef}" t="n"><v>${rawVal}</v></c>`);
      } else {
        const strVal = String(rawVal);
        const finalText = sanitizeStrings && rIdx > 0 ? neutralizeFormulaText(strVal) : strVal;
        const styleAttr = rIdx === 0 ? ' s="1"' : '';
        cellsXml.push(
          `<c r="${colRef}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(
            finalText
          )}</t></is></c>`
        );
      }
    }

    xmlRows.push(`<row r="${excelRowNum}">${cellsXml.join('')}</row>`);
  }

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${safeSheetName}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF142A48"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF5F7FA"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${xmlRows.join('')}</sheetData>
</worksheet>`;

  const enc = new TextEncoder();
  return zipSync(
    {
      '[Content_Types].xml': enc.encode(contentTypesXml),
      '_rels/.rels': enc.encode(rootRelsXml),
      'xl/workbook.xml': enc.encode(workbookXml),
      'xl/_rels/workbook.xml.rels': enc.encode(workbookRelsXml),
      'xl/styles.xml': enc.encode(stylesXml),
      'xl/worksheets/sheet1.xml': enc.encode(sheetXml),
    },
    { level: 6 }
  );
}

export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
