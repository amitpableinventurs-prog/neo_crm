/**
 * MongoDB-backed document store that reproduces the subset of Firestore semantics the
 * Neonage CRM client relies on (document paths, sub-collections, merge/update writes,
 * equality/range queries, ordering, cursors, aggregates, batched + transactional commits).
 *
 * Storage layout: every Firestore collection id maps to a MongoDB collection of the same
 * name. Each stored document carries:
 *   _id      full document path, e.g. "companies/acme/leads/lead_123"
 *   _parent  collection path,    e.g. "companies/acme/leads"
 *   _v       monotonically increasing version, used for transaction preconditions
 * plus the document's own fields at top level (timestamps stored as BSON Date).
 */
import { EventEmitter } from 'node:events';
import { MongoClient, type Collection, type Db, type Document, type Filter, type Sort } from 'mongodb';

export const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017';
export const MONGODB_DB = process.env.MONGODB_DB || 'neonage_crm';

let client: MongoClient | null = null;
let database: Db | null = null;

export async function connectMongo(): Promise<Db> {
  if (database) return database;
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  database = client.db(MONGODB_DB);
  return database;
}

export function mongoDb(): Db {
  if (!database) throw new Error('MongoDB is not connected yet.');
  return database;
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const SEGMENT_PATTERN = /^[A-Za-z0-9_\-.@+]{1,200}$/;
const COLLECTION_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_\-]{0,99}$/;
const RESERVED_COLLECTION_PREFIXES = ['auth_', 'sys_', 'system'];

export class StoreError extends Error {
  constructor(
    public code: 'invalid-argument' | 'not-found' | 'aborted' | 'permission-denied' | 'internal',
    message: string
  ) {
    super(message);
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

const ensuredIndexes = new Set<string>();
function coll(collectionId: string): Collection<Document> {
  const c = mongoDb().collection(collectionId);
  if (!ensuredIndexes.has(collectionId)) {
    ensuredIndexes.add(collectionId);
    void c.createIndex({ _parent: 1 }).catch(() => ensuredIndexes.delete(collectionId));
  }
  return c;
}

// ---------------------------------------------------------------------------
// Wire encoding: { __ts: millis } <-> Date, { __sv: 'serverTimestamp' } sentinel
// ---------------------------------------------------------------------------

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date);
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

function stripInternal(doc: Document): Record<string, unknown> {
  const { _id, _parent, _v, ...rest } = doc;
  void _id;
  void _parent;
  void _v;
  return rest;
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

export async function getDocument(path: string): Promise<StoredDoc> {
  const { collectionId, id } = parseDocPath(path);
  const found = await coll(collectionId).findOne({ _id: path as never });
  return {
    path,
    id,
    exists: Boolean(found),
    version: found ? Number(found._v || 1) : 0,
    data: found ? stripInternal(found) : null,
  };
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

function buildMongoQuery(spec: QuerySpec, now: Date): { filter: Filter<Document>; sort: Sort } {
  parseCollectionPath(spec.parent);
  const clauses: Filter<Document>[] = [{ _parent: spec.parent }];

  for (const f of spec.filters || []) {
    if (!FIELD_PATTERN.test(f.field)) throw new StoreError('invalid-argument', `Invalid field "${f.field}".`);
    const value = wireToStore(f.value, now);
    switch (f.op) {
      case '==':
        clauses.push({ [f.field]: value === null ? { $type: 'null' } : value });
        break;
      case '!=':
        clauses.push({ [f.field]: { $exists: true, $ne: value } });
        break;
      case '<':
        clauses.push({ [f.field]: { $lt: value } });
        break;
      case '<=':
        clauses.push({ [f.field]: { $lte: value } });
        break;
      case '>':
        clauses.push({ [f.field]: { $gt: value } });
        break;
      case '>=':
        clauses.push({ [f.field]: { $gte: value } });
        break;
      case 'in':
        clauses.push({ [f.field]: { $in: Array.isArray(value) ? value : [value] } });
        break;
      case 'not-in':
        clauses.push({ [f.field]: { $exists: true, $nin: Array.isArray(value) ? value : [value] } });
        break;
      case 'array-contains':
        clauses.push({ [f.field]: { $elemMatch: { $eq: value } } });
        break;
      case 'array-contains-any':
        clauses.push({ [f.field]: { $in: Array.isArray(value) ? value : [value] } });
        break;
      default:
        throw new StoreError('invalid-argument', `Unsupported operator "${String(f.op)}".`);
    }
  }

  const sort: Record<string, 1 | -1> = {};
  for (const o of spec.orderBy || []) {
    if (!FIELD_PATTERN.test(o.field)) throw new StoreError('invalid-argument', `Invalid field "${o.field}".`);
    // Firestore excludes documents that lack an ordered field.
    clauses.push({ [o.field]: { $exists: true } });
    sort[o.field] = o.dir === 'desc' ? -1 : 1;
  }
  sort._id = 1;

  return { filter: clauses.length === 1 ? clauses[0] : { $and: clauses }, sort };
}

export type ReadFilter = (doc: StoredDoc) => Promise<boolean>;

export async function runQuery(spec: QuerySpec, canRead?: ReadFilter): Promise<StoredDoc[]> {
  const { collectionId } = parseCollectionPath(spec.parent);
  const { filter, sort } = buildMongoQuery(spec, new Date());
  const max = typeof spec.limit === 'number' && spec.limit >= 0 ? Math.min(spec.limit, 20000) : null;

  // Without a cursor document or access filter, MongoDB can apply the limit directly.
  const directLimit = !canRead && !spec.startAfter && max !== null && !spec.limitToLast;
  let rows = await coll(collectionId)
    .find(filter)
    .sort(sort)
    .limit(directLimit ? max! : 50000)
    .toArray();

  if (canRead) {
    const visible: typeof rows = [];
    for (const r of rows) {
      const allowed = await canRead({
        path: String(r._id),
        id: String(r._id).split('/').pop() || '',
        exists: true,
        version: Number(r._v || 1),
        data: stripInternal(r),
      });
      // Keep the cursor document even if hidden so startAfter still finds its position.
      if (allowed || String(r._id) === spec.startAfter) visible.push(r);
    }
    rows = visible;
  }

  if (spec.startAfter) {
    const idx = rows.findIndex((r) => String(r._id) === spec.startAfter);
    rows = idx >= 0 ? rows.slice(idx + 1) : rows;
  }
  if (max !== null) rows = spec.limitToLast ? rows.slice(-max) : rows.slice(0, max);

  return rows.map((r) => ({
    path: String(r._id),
    id: String(r._id).split('/').pop() || '',
    exists: true,
    version: Number(r._v || 1),
    data: stripInternal(r),
  }));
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
  for (const [alias, agg] of Object.entries(aggregates)) {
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

function getField(obj: Record<string, unknown>, fieldPath: string): unknown {
  let cur: unknown = obj;
  for (const part of fieldPath.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[part];
  }
  return cur;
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

export const changeEvents = new EventEmitter();
changeEvents.setMaxListeners(0);

/** Decides whether the caller may turn `before` into `after` (null = absent / deleted). */
export type WriteAuthorizer = (
  path: string,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null
) => Promise<boolean>;

export async function commitWrites(
  ops: WriteOp[],
  preconditions: Precondition[] = [],
  authorize?: WriteAuthorizer
): Promise<void> {
  if (!Array.isArray(ops) || ops.length > 2000) {
    throw new StoreError('invalid-argument', 'A commit may contain at most 2000 writes.');
  }

  const changed = await withWriteLock(async () => {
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

    for (const [path, data] of working) {
      const { collectionId, parent } = parseDocPath(path);
      if (data === null) {
        await coll(collectionId).deleteOne({ _id: path as never });
      } else {
        const version = (versions.get(path) || 0) + 1;
        await coll(collectionId).replaceOne(
          { _id: path as never },
          { ...data, _parent: parent, _v: version },
          { upsert: true }
        );
      }
    }
    return [...working.keys()];
  });

  changeEvents.emit('change', changed);
}
