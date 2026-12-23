/**
 * Whole-database snapshots used by `npm run db:backup`, `npm run db:restore` and
 * `npm run db:migrate-from-mongo`. A snapshot is plain JSON (gzipped on disk):
 * timestamps as ISO strings, JSONB columns as JSON, BYTEA columns as base64.
 */
import type { Database, Sql, TableName } from './pg.ts';
import { SCHEMA, TABLES } from './pg.ts';

export const SNAPSHOT_FORMAT = 'neonage-crm-postgres';

export interface Snapshot {
  format: typeof SNAPSHOT_FORMAT;
  version: 1;
  createdAt: string;
  source: string;
  tables: Partial<Record<TableName, Record<string, unknown>[]>>;
}

const TABLE_NAMES = Object.keys(TABLES) as TableName[];

export async function exportSnapshot(database: Database): Promise<Snapshot> {
  const tables: Snapshot['tables'] = {};
  for (const name of TABLE_NAMES) {
    const spec = TABLES[name];
    const { rows } = await database.query(`SELECT ${spec.columns.join(', ')} FROM ${name} ORDER BY ${spec.columns[0]}`);
    tables[name] = rows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const col of spec.columns) {
        const v = row[col];
        if ((spec.bytes as readonly string[]).includes(col)) out[col] = Buffer.from(v as Uint8Array).toString('base64');
        else if (v instanceof Date) out[col] = v.toISOString();
        else out[col] = v;
      }
      return out;
    });
  }
  return { format: SNAPSHOT_FORMAT, version: 1, createdAt: new Date().toISOString(), source: database.label, tables };
}

export function parseSnapshot(text: string): Snapshot {
  const parsed = JSON.parse(text) as Partial<Snapshot> & { collections?: unknown };
  if (parsed?.format !== SNAPSHOT_FORMAT || typeof parsed.tables !== 'object' || !parsed.tables) {
    if (parsed && 'collections' in parsed) {
      throw new Error(
        'This is a backup from the old MongoDB version. Convert it with "npm run db:migrate-from-mongo" while MongoDB is running, or restore it into MongoDB first.'
      );
    }
    throw new Error('This file is not a Neonage CRM backup.');
  }
  for (const name of Object.keys(parsed.tables)) {
    if (!TABLE_NAMES.includes(name as TableName)) throw new Error(`Unknown table "${name}" in backup.`);
  }
  return parsed as Snapshot;
}

export function snapshotCounts(snapshot: Snapshot): Record<string, number> {
  return Object.fromEntries(Object.entries(snapshot.tables).map(([k, rows]) => [k, rows?.length ?? 0]));
}

async function insertRows(tx: Sql, name: TableName, rows: Record<string, unknown>[]): Promise<void> {
  const spec = TABLES[name];
  const cols = spec.columns;
  const BATCH = 200;
  for (let start = 0; start < rows.length; start += BATCH) {
    const chunk = rows.slice(start, start + BATCH);
    const params: unknown[] = [];
    const tuples = chunk.map((row) => {
      const slots = cols.map((col) => {
        let v = row[col];
        if (v === undefined) throw new Error(`Backup row in ${name} is missing column "${col}".`);
        if ((spec.bytes as readonly string[]).includes(col)) v = Buffer.from(String(v), 'base64');
        else if ((spec.json as readonly string[]).includes(col)) v = JSON.stringify(v);
        params.push(v);
        return (spec.json as readonly string[]).includes(col) ? `$${params.length}::jsonb` : `$${params.length}`;
      });
      return `(${slots.join(', ')})`;
    });
    await tx.query(`INSERT INTO ${name} (${cols.join(', ')}) VALUES ${tuples.join(', ')}`, params);
  }
}

function sqlLiteral(value: unknown, kind: 'json' | 'bytes' | 'plain'): string {
  if (value === null || value === undefined) return 'NULL';
  if (kind === 'bytes') return `'\\x${Buffer.from(String(value), 'base64').toString('hex')}'::bytea`;
  if (kind === 'json') return `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return `'${String(value).replace(/\u0000/g, '').replace(/'/g, "''")}'`;
}

/**
 * Renders a snapshot as a plain .sql script (schema + data in one transaction) that any
 * PostgreSQL client can run, e.g. phpPgAdmin's SQL import or `psql -f`. It only adds rows,
 * so import it into an empty database; on a conflict the whole import rolls back.
 */
export function snapshotToSql(snapshot: Snapshot): string {
  const lines = [
    '-- Neonage CRM PostgreSQL export',
    `-- Created ${snapshot.createdAt} from ${snapshot.source}`,
    '-- Contains password hashes, the session signing secret and ad account connections: keep this file private.',
    "SET client_encoding = 'UTF8';",
    'SET standard_conforming_strings = on;',
    'BEGIN;',
    '',
    ...SCHEMA.map((s) => `${s.replace(/\n\s+/g, '\n  ')};`),
    '',
  ];
  for (const name of TABLE_NAMES) {
    const rows = snapshot.tables[name];
    if (!rows?.length) continue;
    const spec = TABLES[name];
    lines.push(`-- ${name}: ${rows.length} rows`);
    for (const row of rows) {
      const values = spec.columns.map((col) =>
        sqlLiteral(
          row[col],
          (spec.json as readonly string[]).includes(col) ? 'json' : (spec.bytes as readonly string[]).includes(col) ? 'bytes' : 'plain'
        )
      );
      lines.push(`INSERT INTO ${name} (${spec.columns.join(', ')}) VALUES (${values.join(', ')});`);
    }
    lines.push('');
  }
  lines.push('COMMIT;', '');
  return lines.join('\n');
}

/** Replaces the contents of every table present in the snapshot, atomically. */
export async function importSnapshot(database: Database, snapshot: Snapshot): Promise<void> {
  await database.transaction(async (tx) => {
    const { rows: key } = await tx.query<{ value: string }>(`SELECT value FROM auth_meta WHERE key = 'integration_key'`);
    for (const name of TABLE_NAMES) {
      const rows = snapshot.tables[name];
      if (!rows) continue;
      await tx.query(`DELETE FROM ${name}`);
      await insertRows(tx, name, rows);
    }
    // A backup from before connections were stored leaves the current ones in place: keep their key too.
    if (!snapshot.tables.integration_state && key[0]) {
      await tx.query(`INSERT INTO auth_meta (key, value) VALUES ('integration_key', $1) ON CONFLICT (key) DO NOTHING`, [key[0].value]);
    }
  });
}
