/**
 * PostgreSQL-backed document store that reproduces the subset of Firestore semantics the
 * Neonage CRM client relies on (document paths, sub-collections, merge/update writes,
 * equality/range queries, ordering, cursors, aggregates, batched + transactional commits).
 *
 * Storage layout: one `documents` table (see pg.ts). Each row holds
 *   path           full document path, e.g. "companies/acme/leads/lead_123"
 *   collection_id  last collection segment, e.g. "leads"
 *   parent         collection path,        e.g. "companies/acme/leads"
 *   version        monotonically increasing, used for transaction preconditions
 *   data           the document's fields as JSONB; timestamps are stored as {"$date": "<ISO>"}
 *                  (field names starting with "$" are rejected by dataRules, so this cannot clash)
 *
 * Query filters and ordering are evaluated in JavaScript over the rows of one parent collection,
 * with MongoDB-compatible semantics (the previous backend), so results match what the app saw
 * before. Scalar equality filters are also pushed down to SQL to narrow the rows read.
 */
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { db, type Sql } from './pg.ts';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const SEGMENT_PATTERN = /^[A-Za-z0-9_\-.@+]{1,200}$/;
const COLLECTION_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_\-]{0,99}$/;
const RESERVED_COLLECTION_PREFIXES = ['auth_', 'sys_', 'system'];

export class StoreError extends Error {
  // Declared explicitly (not as a constructor parameter property) so plain `node server.ts`
  // can run this file: Node's built-in TypeScript support only strips types.
  code: 'invalid-argument' | 'not-found' | 'aborted' | 'permission-denied' | 'internal';

  constructor(code: StoreError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

function splitPath(path: string): string[] {
  if (typeof path !== 'string' || !path) throw new StoreError('invalid-argument', 'Path is required.');
  const segments = path.split('/');
  for (const seg of segments) {
    if (!SEGMENT_PATTERN.test(seg)) {
      throw new StoreError('invalid-argument', `Invalid path segment "${seg}".`);
    }
  }
  for (let i = 0; i < segments.length; i += 2) {
    const id = segments[i];
    if (!COLLECTION_ID_PATTERN.test(id) || RESERVED_COLLECTION_PREFIXES.some((p) => id.startsWith(p))) {
      throw new StoreError('invalid-argument', `Collection "${id}" is not allowed.`);
    }
  }
  return segments;
}

export function parseDocPath(path: string): { collectionId: string; parent: string; id: string } {
  const segments = splitPath(path);
  if (segments.length % 2 !== 0) throw new StoreError('invalid-argument', `"${path}" is not a document path.`);
  return {
    collectionId: segments[segments.length - 2],
    parent: segments.slice(0, -1).join('/'),
    id: segments[segments.length - 1],
  };
}

export function parseCollectionPath(path: string): { collectionId: string } {
  const segments = splitPath(path);
  if (segments.length % 2 !== 1) throw new StoreError('invalid-argument', `"${path}" is not a collection path.`);
  return { collectionId: segments[segments.length - 1] };
}

// ---------------------------------------------------------------------------
// Value encodings
//   wire  (HTTP API):  { __ts: millis } <-> Date, { __sv: 'serverTimestamp' } sentinel
//   JSONB (database):  { $date: ISO string } <-> Date
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || v instanceof Date) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

export function wireToStore(value: unknown, now: Date): unknown {
  if (Array.isArray(value)) return value.map((v) => wireToStore(v, now));
  if (isPlainObject(value)) {
    if (typeof value.__ts === 'number' && Object.keys(value).length === 1) return new Date(value.__ts);
    if (value.__sv === 'serverTimestamp') return now;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = wireToStore(v, now);
    }
    return out;
  }
  return value;
}

export function storeToWire(value: unknown): unknown {
  if (value instanceof Date) return { __ts: value.getTime() };
  if (Array.isArray(value)) return value.map(storeToWire);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = storeToWire(v);
    return out;
  }
  return value;
}

/** Same as storeToWire but renders timestamps as ISO strings (shape returned by the Firestore REST decoder). */
export function storeToPlain(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(storeToPlain);
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = storeToPlain(v);
    return out;
  }
  return value;
}

/** Converts a stored value (with Date objects) to JSON that PostgreSQL JSONB accepts. */
export function toJson(value: unknown, where = 'value'): unknown {
  if (value instanceof Date) return { $date: Number.isNaN(value.getTime()) ? null : value.toISOString() };
  // JSONB cannot hold U+0000; it never carries meaning in CRM text.
  if (typeof value === 'string') return value.includes('\u0000') ? value.replace(/\u0000/g, '') : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value === null || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((v, i) => toJson(v === undefined ? null : v, `${where}[${i}]`));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k.replace(/\u0000/g, '')] = toJson(v, `${where}.${k}`);
    }
    return out;
  }
  throw new StoreError('invalid-argument', `Unsupported value type at ${where}.`);
}

/** Inverse of toJson. Map keys come back sorted, as Firestore returns them. */
export function fromJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fromJson);
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === '$date') {
      const iso = value.$date;
      return new Date(typeof iso === 'string' ? iso : NaN);
    }
    const out: Record<string, unknown> = {};
    for (const k of keys.sort()) out[k] = fromJson(value[k]);
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Value comparison (MongoDB BSON ordering, which the app relied on before)
// ---------------------------------------------------------------------------

function typeRank(v: unknown): number {
  if (v === null || v === undefined) return 1;
  if (typeof v === 'number') return 2;
  if (typeof v === 'string') return 3;
  if (Array.isArray(v)) return 5;
  if (v instanceof Date) return 9;
  if (typeof v === 'boolean') return 8;
  return 4; // map
}

function compareValues(a: unknown, b: unknown): number {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  switch (ra) {
    case 1:
      return 0;
    case 2:
      return (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
    case 3:
      return (a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0;
    case 8:
      return Number(a) - Number(b);
    case 9: {
      const ta = (a as Date).getTime();
      const tb = (b as Date).getTime();
      if (Number.isNaN(ta) || Number.isNaN(tb)) return Number.isNaN(ta) ? (Number.isNaN(tb) ? 0 : -1) : 1;
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    }
    case 5: {
      const xa = a as unknown[];
      const xb = b as unknown[];
      for (let i = 0; i < Math.min(xa.length, xb.length); i += 1) {
        const c = compareValues(xa[i], xb[i]);
        if (c) return c;
      }
      return xa.length - xb.length;
    }
    default: {
      const oa = a as Record<string, unknown>;
      const ob = b as Record<string, unknown>;
      const ka = Object.keys(oa).sort();
      const kb = Object.keys(ob).sort();
      for (let i = 0; i < Math.min(ka.length, kb.length); i += 1) {
        if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
        const c = compareValues(oa[ka[i]], ob[kb[i]]);
        if (c) return c;
      }
      return ka.length - kb.length;
    }
  }
}

const valuesEqual = (a: unknown, b: unknown) => compareValues(a, b) === 0;

function getField(obj: Record<string, unknown>, fieldPath: string): unknown {
  let cur: unknown = obj;
  for (const part of fieldPath.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface StoredDoc {
  path: string;
  id: string;
  exists: boolean;
  version: number;
  data: Record<string, unknown> | null;
}

interface DocRow {
  path: string;
  version: number;
  data: unknown;
}

function rowToDoc(r: DocRow): StoredDoc {
  return {
    path: r.path,
    id: r.path.split('/').pop() || '',
    exists: true,
    version: Number(r.version || 1),
    data: fromJson(r.data) as Record<string, unknown>,
  };
}

async function readDocument(sql: Sql, path: string): Promise<StoredDoc> {
  const { id } = parseDocPath(path);
  const { rows } = await sql.query<DocRow>('SELECT path, version, data FROM documents WHERE path = $1', [path]);
  return rows[0] ? rowToDoc(rows[0]) : { path, id, exists: false, version: 0, data: null };
}

export function getDocument(path: string): Promise<StoredDoc> {
  return readDocument(db(), path);
}

export type QueryOp =
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'in'
  | 'not-in'
  | 'array-contains'
  | 'array-contains-any';

export interface QuerySpec {
  parent: string;
  filters?: Array<{ field: string; op: QueryOp; value: unknown }>;
  orderBy?: Array<{ field: string; dir: 'asc' | 'desc' }>;
  limit?: number | null;
  limitToLast?: boolean;
  startAfter?: string | null;
}

const FIELD_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.]{0,199}$/;
const QUERY_OPS = new Set<QueryOp>(['==', '!=', '<', '<=', '>', '>=', 'in', 'not-in', 'array-contains', 'array-contains-any']);
const MAX_SCAN = 50000;

interface PreparedFilter {
  field: string;
  op: QueryOp;
  value: unknown;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

/** MongoDB `$in`: the field equals a listed value, or is an array containing one. */
function inList(fieldValue: unknown, list: unknown[]): boolean {
  if (list.some((v) => valuesEqual(fieldValue, v))) return true;
  return Array.isArray(fieldValue) && fieldValue.some((e) => list.some((v) => valuesEqual(e, v)));
}

/** MongoDB range operators only compare values of the same type; arrays match on any element. */
function inRange(fieldValue: unknown, value: unknown, test: (c: number) => boolean): boolean {
  if (fieldValue === undefined) return false;
  if (Array.isArray(fieldValue) && !Array.isArray(value)) {
    return fieldValue.some((e) => inRange(e, value, test));
  }
  return typeRank(fieldValue) === typeRank(value) && test(compareValues(fieldValue, value));
}

function matchesFilter(data: Record<string, unknown>, f: PreparedFilter): boolean {
  const v = getField(data, f.field);
  switch (f.op) {
    case '==':
      if (v === undefined) return false;
      if (f.value === null) return v === null;
      return valuesEqual(v, f.value) || (Array.isArray(v) && v.some((e) => valuesEqual(e, f.value)));
    case '!=':
      return v !== undefined && !(valuesEqual(v, f.value) || (Array.isArray(v) && v.some((e) => valuesEqual(e, f.value))));
    case '<':
      return inRange(v, f.value, (c) => c < 0);
    case '<=':
      return inRange(v, f.value, (c) => c <= 0);
    case '>':
      return inRange(v, f.value, (c) => c > 0);
    case '>=':
      return inRange(v, f.value, (c) => c >= 0);
    case 'in':
    case 'array-contains-any':
      return v !== undefined && inList(v, asList(f.value));
    case 'not-in':
      return v !== undefined && !inList(v, asList(f.value));
    case 'array-contains':
      return Array.isArray(v) && v.some((e) => valuesEqual(e, f.value));
    default:
      return false;
  }
}

function prepareQuery(spec: QuerySpec, now: Date) {
  if (!spec || typeof spec !== 'object') throw new StoreError('invalid-argument', 'A query is required.');
  parseCollectionPath(spec.parent);
  const filters: PreparedFilter[] = [];
  for (const f of spec.filters || []) {
    if (!FIELD_PATTERN.test(f.field)) throw new StoreError('invalid-argument', `Invalid field "${f.field}".`);
    if (!QUERY_OPS.has(f.op)) throw new StoreError('invalid-argument', `Unsupported operator "${String(f.op)}".`);
    filters.push({ field: f.field, op: f.op, value: wireToStore(f.value, now) });
  }
  const orderBy = (spec.orderBy || []).map((o) => {
    if (!FIELD_PATTERN.test(o.field)) throw new StoreError('invalid-argument', `Invalid field "${o.field}".`);
    return { field: o.field, desc: o.dir === 'desc' };
  });

  // Push scalar equality filters down to SQL (a superset of the JavaScript match, re-checked below).
  const where = ['parent = $1'];
  const params: unknown[] = [spec.parent];
  for (const f of filters) {
    const scalar = typeof f.value === 'string' || typeof f.value === 'boolean' ||
      (typeof f.value === 'number' && Number.isFinite(f.value));
    if (f.op !== '==' || !scalar) continue;
    params.push(f.field.split('.'), JSON.stringify(toJson(f.value)), JSON.stringify([toJson(f.value)]));
    const [p, v, arr] = [params.length - 2, params.length - 1, params.length];
    where.push(
      `(data #> $${p}::text[] = $${v}::jsonb OR (jsonb_typeof(data #> $${p}::text[]) = 'array' AND data #> $${p}::text[] @> $${arr}::jsonb))`
    );
  }
  return { filters, orderBy, sql: `SELECT path, version, data FROM documents WHERE ${where.join(' AND ')}`, params };
}

export type ReadFilter = (doc: StoredDoc) => Promise<boolean>;

export async function runQuery(spec: QuerySpec, canRead?: ReadFilter): Promise<StoredDoc[]> {
  const { filters, orderBy, sql, params } = prepareQuery(spec, new Date());
  const max = typeof spec.limit === 'number' && spec.limit >= 0 ? Math.min(spec.limit, 20000) : null;

  const { rows } = await db().query<DocRow>(sql, params);
  let docs = rows
    .map(rowToDoc)
    .filter((d) => filters.every((f) => matchesFilter(d.data!, f)))
    // Firestore excludes documents that lack an ordered field.
    .filter((d) => orderBy.every((o) => getField(d.data!, o.field) !== undefined));

  docs.sort((a, b) => {
    for (const o of orderBy) {
      const c = compareValues(getField(a.data!, o.field), getField(b.data!, o.field));
      if (c) return o.desc ? -c : c;
    }
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  if (docs.length > MAX_SCAN) docs = docs.slice(0, MAX_SCAN);

  if (canRead) {
    const visible: StoredDoc[] = [];
    for (const d of docs) {
      // Keep the cursor document even if hidden so startAfter still finds its position.
      if ((await canRead(d)) || d.path === spec.startAfter) visible.push(d);
    }
    docs = visible;
  }

  if (spec.startAfter) {
    const idx = docs.findIndex((d) => d.path === spec.startAfter);
    docs = idx >= 0 ? docs.slice(idx + 1) : docs;
  }
  if (max !== null) docs = spec.limitToLast ? docs.slice(-max) : docs.slice(0, max);
  return docs;
}

export interface AggregateSpec {
  [alias: string]: { type: 'count' } | { type: 'sum' | 'avg'; field: string };
}

export async function runAggregate(
  spec: QuerySpec,
  aggregates: AggregateSpec,
  canRead?: ReadFilter
): Promise<Record<string, number | null>> {
  const rows = await runQuery(spec, canRead);
  const out: Record<string, number | null> = {};
  for (const [alias, agg] of Object.entries(aggregates || {})) {
    if (agg.type === 'count') {
      out[alias] = rows.length;
      continue;
    }
    const nums = rows
      .map((r) => getField(r.data || {}, agg.field))
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (agg.type === 'sum') out[alias] = nums.reduce((a, b) => a + b, 0);
    else out[alias] = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export type WriteOp =
  | { type: 'set'; path: string; data: Record<string, unknown>; merge?: boolean }
  | { type: 'update'; path: string; data: Record<string, unknown> }
  | { type: 'delete'; path: string };

export interface Precondition {
  path: string;
  /** 0 = document must not exist. */
  version: number;
}

function deepMerge(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(source)) {
    const existing = out[k];
    out[k] = isPlainObject(v) && isPlainObject(existing) ? deepMerge(existing, v) : v;
  }
  return out;
}

function setFieldPath(obj: Record<string, unknown>, fieldPath: string, value: unknown): void {
  const parts = fieldPath.split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const next = cur[parts[i]];
    if (!isPlainObject(next)) cur[parts[i]] = {};
    cur = cur[parts[i]] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

let writeQueue: Promise<unknown> = Promise.resolve();
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(fn, fn);
  writeQueue = run.catch(() => undefined);
  return run;
}

/**
 * Emits the list of document paths touched by every committed write, in this process and (via
 * PostgreSQL NOTIFY, see startChangeFeed) in every other server process sharing the database.
 */
export const changeEvents = new EventEmitter();
changeEvents.setMaxListeners(0);

const CHANGE_CHANNEL = 'neonage_doc_changes';
const PROCESS_ORIGIN = crypto.randomBytes(8).toString('hex');
/** Arbitrary constant key for the PostgreSQL advisory lock that serialises commits across processes. */
const COMMIT_LOCK_KEY = 727_274_101;

/** Relays changes committed by other server processes (e.g. several Passenger/PM2 workers). */
export async function startChangeFeed(): Promise<void> {
  await db().listen(CHANGE_CHANNEL, (payload) => {
    try {
      const msg = JSON.parse(payload) as { o?: string; p?: unknown };
      if (msg.o !== PROCESS_ORIGIN && Array.isArray(msg.p)) changeEvents.emit('change', msg.p.map(String));
    } catch {
      // ignore malformed notifications
    }
  });
}

function notifyPayloads(paths: string[]): string[] {
  // NOTIFY payloads must stay under 8000 bytes.
  const out: string[] = [];
  let batch: string[] = [];
  let size = 0;
  for (const p of paths) {
    if (batch.length && size + p.length + 4 > 6000) {
      out.push(JSON.stringify({ o: PROCESS_ORIGIN, p: batch }));
      batch = [];
      size = 0;
    }
    batch.push(p);
    size += p.length + 4;
  }
  if (batch.length) out.push(JSON.stringify({ o: PROCESS_ORIGIN, p: batch }));
  return out;
}

/** Decides whether the caller may turn `before` into `after` (null = absent / deleted). */
export type WriteAuthorizer = (
  path: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null
) => Promise<boolean>;

export interface DocumentChange {
  path: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** Runs inside the commit's SQL transaction, after the documents are written. Use only `tx`. */
export type CommitHook = (tx: Sql, changes: DocumentChange[]) => Promise<void>;

class ConcurrentChange extends Error {}

async function attemptCommit(
  ops: WriteOp[],
  preconditions: Precondition[],
  authorize?: WriteAuthorizer,
  hook?: CommitHook
): Promise<string[]> {
  for (const pre of preconditions) {
    const current = await getDocument(pre.path);
    if (current.version !== pre.version) {
      throw new StoreError('aborted', `Document ${pre.path} changed during the transaction.`);
    }
  }

  // Validate and compute every write before applying any of them.
  const now = new Date();
  const working = new Map<string, Record<string, unknown> | null>();
  const versions = new Map<string, number>();
  const originals = new Map<string, Record<string, unknown> | null>();
  const loadCurrent = async (path: string) => {
    if (!working.has(path)) {
      const current = await getDocument(path);
      const data = current.exists ? (current.data as Record<string, unknown>) : null;
      originals.set(path, data);
      working.set(path, data);
      versions.set(path, current.version);
    }
    return working.get(path) ?? null;
  };

  for (const op of ops) {
    parseDocPath(op.path);
    const current = await loadCurrent(op.path);
    if (op.type === 'delete') {
      working.set(op.path, null);
    } else if (op.type === 'set') {
      const incoming = wireToStore(op.data || {}, now) as Record<string, unknown>;
      working.set(op.path, op.merge && current ? deepMerge(current, incoming) : incoming);
    } else if (op.type === 'update') {
      if (!current) throw new StoreError('not-found', `No document to update: ${op.path}`);
      const next = structuredClone(current);
      for (const [fieldPath, value] of Object.entries(op.data || {})) {
        if (value === undefined) continue;
        setFieldPath(next, fieldPath, wireToStore(value, now));
      }
      working.set(op.path, next);
    } else {
      throw new StoreError('invalid-argument', 'Unknown write type.');
    }
  }

  if (authorize) {
    for (const [path, data] of working) {
      if (!(await authorize(path, originals.get(path) ?? null, data))) {
        throw new StoreError('permission-denied', `Missing or insufficient permissions for ${path}.`);
      }
    }
  }

  const encoded = new Map<string, string | null>();
  for (const [path, data] of working) encoded.set(path, data === null ? null : JSON.stringify(toJson(data, path)));

  const paths = [...working.keys()];
  await db().transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [COMMIT_LOCK_KEY]);
    // Another server process may have written these documents since they were read above.
    const { rows } = await tx.query<{ path: string; version: number }>(
      'SELECT path, version FROM documents WHERE path = ANY($1::text[])',
      [[...new Set([...paths, ...preconditions.map((p) => p.path)])]]
    );
    const actual = new Map(rows.map((r) => [r.path, Number(r.version)]));
    for (const pre of preconditions) {
      if ((actual.get(pre.path) ?? 0) !== pre.version) {
        throw new StoreError('aborted', `Document ${pre.path} changed during the transaction.`);
      }
    }
    for (const path of paths) {
      if ((actual.get(path) ?? 0) !== (versions.get(path) ?? 0)) throw new ConcurrentChange(path);
    }

    for (const [path, json] of encoded) {
      if (json === null) {
        await tx.query('DELETE FROM documents WHERE path = $1', [path]);
        continue;
      }
      const { collectionId, parent } = parseDocPath(path);
      await tx.query(
        `INSERT INTO documents (path, collection_id, parent, version, data, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, now())
         ON CONFLICT (path) DO UPDATE
           SET version = EXCLUDED.version, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
        [path, collectionId, parent, (versions.get(path) || 0) + 1, json]
      );
    }
    if (hook) {
      await hook(
        tx,
        paths.map((path) => ({ path, before: originals.get(path) ?? null, after: working.get(path) ?? null }))
      );
    }
    for (const payload of notifyPayloads(paths)) {
      await tx.query('SELECT pg_notify($1, $2)', [CHANGE_CHANNEL, payload]);
    }
  });
  return paths;
}

export async function commitWrites(
  ops: WriteOp[],
  preconditions: Precondition[] = [],
  authorize?: WriteAuthorizer,
  hook?: CommitHook
): Promise<void> {
  if (!Array.isArray(ops) || ops.length > 2000) {
    throw new StoreError('invalid-argument', 'A commit may contain at most 2000 writes.');
  }
  if (!Array.isArray(preconditions)) throw new StoreError('invalid-argument', 'preconditions must be an array.');

  const changed = await withWriteLock(async () => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await attemptCommit(ops, preconditions, authorize, hook);
      } catch (err) {
        if (!(err instanceof ConcurrentChange)) throw err;
        if (attempt >= 5) {
          throw new StoreError('aborted', `Document ${err.message} is being changed by someone else. Please retry.`);
        }
      }
    }
  });

  changeEvents.emit('change', changed);
}
