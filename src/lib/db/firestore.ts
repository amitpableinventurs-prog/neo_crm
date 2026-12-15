/**
 * Drop-in replacement for the subset of the `firebase/firestore` modular API used by Neonage CRM,
 * backed by the PostgreSQL-backed server (/api/db/*). Function names and shapes intentionally match
 * Firestore so the service layer keeps working unchanged.
 */
import { apiPost, BackendError, getStoredToken } from './api';

export type DocumentData = Record<string, any>;
export type Unsubscribe = () => void;

// ---------------------------------------------------------------------------
// Timestamp & sentinels
// ---------------------------------------------------------------------------

export class Timestamp {
  constructor(
    public readonly seconds: number,
    public readonly nanoseconds: number
  ) {}

  static now(): Timestamp {
    return Timestamp.fromMillis(Date.now());
  }

  static fromDate(date: Date): Timestamp {
    return Timestamp.fromMillis(date.getTime());
  }

  static fromMillis(ms: number): Timestamp {
    const seconds = Math.floor(ms / 1000);
    return new Timestamp(seconds, Math.round((ms - seconds * 1000) * 1e6));
  }

  toMillis(): number {
    return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6);
  }

  toDate(): Date {
    return new Date(this.toMillis());
  }

  isEqual(other: Timestamp): boolean {
    return other instanceof Timestamp && other.seconds === this.seconds && other.nanoseconds === this.nanoseconds;
  }

  valueOf(): string {
    return `${String(this.seconds + 1e12).padStart(13, '0')}.${String(this.nanoseconds).padStart(9, '0')}`;
  }

  toJSON(): { seconds: number; nanoseconds: number; type: string } {
    return { seconds: this.seconds, nanoseconds: this.nanoseconds, type: 'firestore/timestamp/1.0' };
  }

  toString(): string {
    return `Timestamp(seconds=${this.seconds}, nanoseconds=${this.nanoseconds})`;
  }
}

class FieldValueSentinel {
  constructor(public readonly kind: 'serverTimestamp') {}
}
export type FieldValue = FieldValueSentinel;

export function serverTimestamp(): FieldValue {
  return new FieldValueSentinel('serverTimestamp');
}

function toWire(value: unknown): unknown {
  if (value instanceof Timestamp) return { __ts: value.toMillis() };
  if (value instanceof Date) return { __ts: value.getTime() };
  if (value instanceof FieldValueSentinel) return { __sv: value.kind };
  if (Array.isArray(value)) return value.map(toWire);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = toWire(v);
    }
    return out;
  }
  return value;
}

function fromWire(value: unknown): any {
  if (Array.isArray(value)) return value.map(fromWire);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.__ts === 'number' && Object.keys(obj).length === 1) return Timestamp.fromMillis(obj.__ts);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = fromWire(v);
    return out;
  }
  return value;
}

// ---------------------------------------------------------------------------
// References
// ---------------------------------------------------------------------------

export class Firestore {
  readonly type = 'firestore';
}

export function getFirestore(): Firestore {
  return new Firestore();
}

export class DocumentReference<T = DocumentData> {
  readonly type = 'document';
  constructor(public readonly path: string) {}
  get id(): string {
    return this.path.split('/').pop() || '';
  }
  get parent(): CollectionReference<T> {
    return new CollectionReference<T>(this.path.split('/').slice(0, -1).join('/'));
  }
  withConverter(): DocumentReference<T> {
    return this;
  }
}

export class Query<T = DocumentData> {
  readonly type: 'query' | 'collection' = 'query';
  constructor(
    public readonly collectionPath: string,
    public readonly constraints: QueryConstraint[] = []
  ) {}
  withConverter(): Query<T> {
    return this;
  }
}

export class CollectionReference<T = DocumentData> extends Query<T> {
  override readonly type = 'collection';
  constructor(public readonly path: string) {
    super(path, []);
  }
  get id(): string {
    return this.path.split('/').pop() || '';
  }
}

function joinSegments(base: string, segments: string[]): string {
  const parts = [base, ...segments]
    .filter((s) => s !== undefined && s !== null && s !== '')
    .flatMap((s) => String(s).split('/'))
    .filter(Boolean);
  return parts.join('/');
}

function autoId(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  let id = '';
  for (const b of bytes) id += chars[b % chars.length];
  return id;
}

export function collection(
  parent: Firestore | DocumentReference<any> | CollectionReference<any>,
  path: string,
  ...pathSegments: string[]
): CollectionReference<DocumentData> {
  const base = parent instanceof Firestore ? '' : parent.path;
  const full = joinSegments(base, [path, ...pathSegments]);
  if (full.split('/').length % 2 !== 1) {
    throw new BackendError('invalid-argument', `Invalid collection reference "${full}".`, 400);
  }
  return new CollectionReference(full);
}

export function doc(
  parent: Firestore | CollectionReference<any> | DocumentReference<any>,
  path?: string,
  ...pathSegments: string[]
): DocumentReference<DocumentData> {
  const base = parent instanceof Firestore ? '' : parent.path;
  let full = joinSegments(base, path === undefined ? [] : [path, ...pathSegments]);
  if (full.split('/').length % 2 === 1) full = `${full}/${autoId()}`;
  return new DocumentReference(full);
}

// ---------------------------------------------------------------------------
// Query constraints
// ---------------------------------------------------------------------------

export type WhereFilterOp =
  | '<'
  | '<='
  | '=='
  | '!='
  | '>='
  | '>'
  | 'array-contains'
  | 'in'
  | 'array-contains-any'
  | 'not-in';

export type QueryConstraint =
  | { kind: 'where'; field: string; op: WhereFilterOp; value: unknown }
  | { kind: 'orderBy'; field: string; dir: 'asc' | 'desc' }
  | { kind: 'limit'; value: number; last?: boolean }
  | { kind: 'startAfter'; cursorPath: string };

export function where(field: string, op: WhereFilterOp, value: unknown): QueryConstraint {
  return { kind: 'where', field, op, value };
}

export function orderBy(field: string, dir: 'asc' | 'desc' = 'asc'): QueryConstraint {
  return { kind: 'orderBy', field, dir };
}

export function limit(value: number): QueryConstraint {
  return { kind: 'limit', value };
}

export function limitToLast(value: number): QueryConstraint {
  return { kind: 'limit', value, last: true };
}

export function startAfter(snapshot: DocumentSnapshot<any> | QueryDocumentSnapshot<any>): QueryConstraint {
  return { kind: 'startAfter', cursorPath: snapshot.ref.path };
}

export function query<T>(base: Query<T> | CollectionReference<T>, ...constraints: QueryConstraint[]): Query<T> {
  return new Query<T>(base.collectionPath, [...base.constraints, ...constraints]);
}

function toQuerySpec(q: Query<any>) {
  const spec: {
    parent: string;
    filters: Array<{ field: string; op: WhereFilterOp; value: unknown }>;
    orderBy: Array<{ field: string; dir: 'asc' | 'desc' }>;
    limit: number | null;
    limitToLast: boolean;
    startAfter: string | null;
  } = { parent: q.collectionPath, filters: [], orderBy: [], limit: null, limitToLast: false, startAfter: null };
  for (const c of q.constraints) {
    if (c.kind === 'where') spec.filters.push({ field: c.field, op: c.op, value: toWire(c.value) });
    else if (c.kind === 'orderBy') spec.orderBy.push({ field: c.field, dir: c.dir });
    else if (c.kind === 'limit') {
      spec.limit = c.value;
      spec.limitToLast = Boolean(c.last);
    } else if (c.kind === 'startAfter') spec.startAfter = c.cursorPath;
  }
  return spec;
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

interface WireDoc {
  path: string;
  id: string;
  exists: boolean;
  version: number;
  data: Record<string, unknown> | null;
}

export class DocumentSnapshot<T = DocumentData> {
  readonly metadata = { hasPendingWrites: false, fromCache: false };
  constructor(
    public readonly ref: DocumentReference<T>,
    private readonly payload: T | undefined,
    /** @internal version used for transaction preconditions */
    readonly _version: number
  ) {}
  get id(): string {
    return this.ref.id;
  }
  exists(): this is QueryDocumentSnapshot<T> {
    return this.payload !== undefined;
  }
  data(): T | undefined {
    return this.payload === undefined ? undefined : (fromWire(structuredClone(this.payload)) as T);
  }
  get(fieldPath: string): any {
    let cur: any = this.data();
    for (const part of fieldPath.split('.')) {
      if (cur === null || cur === undefined) return undefined;
      cur = cur[part];
    }
    return cur;
  }
}

export class QueryDocumentSnapshot<T = DocumentData> extends DocumentSnapshot<T> {
  override data(): T {
    return super.data() as T;
  }
}

export class QuerySnapshot<T = DocumentData> {
  readonly metadata = { hasPendingWrites: false, fromCache: false };
  constructor(
    public readonly query: Query<T>,
    public readonly docs: Array<QueryDocumentSnapshot<T>>
  ) {}
  get size(): number {
    return this.docs.length;
  }
  get empty(): boolean {
    return this.docs.length === 0;
  }
  forEach(callback: (doc: QueryDocumentSnapshot<T>) => void): void {
    this.docs.forEach(callback);
  }
  docChanges(): Array<{ type: 'added'; doc: QueryDocumentSnapshot<T> }> {
    return this.docs.map((d) => ({ type: 'added' as const, doc: d }));
  }
}

function toDocSnapshot<T>(w: WireDoc): DocumentSnapshot<T> {
  return new DocumentSnapshot<T>(
    new DocumentReference<T>(w.path),
    w.exists ? ((w.data || {}) as T) : undefined,
    w.version
  );
}

function toQueryDocSnapshot<T>(w: WireDoc): QueryDocumentSnapshot<T> {
  return new QueryDocumentSnapshot<T>(new DocumentReference<T>(w.path), (w.data || {}) as T, w.version);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function getDoc<T = DocumentData>(ref: DocumentReference<T>): Promise<DocumentSnapshot<T>> {
  const res = await apiPost<{ docs: WireDoc[] }>('/api/db/get', { paths: [ref.path] });
  return toDocSnapshot<T>(res.docs[0]);
}
export const getDocFromServer = getDoc;

export async function getDocs<T = DocumentData>(q: Query<T>): Promise<QuerySnapshot<T>> {
  const res = await apiPost<{ docs: WireDoc[] }>('/api/db/query', { query: toQuerySpec(q) });
  return new QuerySnapshot<T>(q, res.docs.map((d) => toQueryDocSnapshot<T>(d)));
}
export const getDocsFromServer = getDocs;

type AggregateField =
  | { aggregateType: 'count' }
  | { aggregateType: 'sum' | 'avg'; field: string };

export function count(): AggregateField {
  return { aggregateType: 'count' };
}
export function sum(field: string): AggregateField {
  return { aggregateType: 'sum', field };
}
export function average(field: string): AggregateField {
  return { aggregateType: 'avg', field };
}

export async function getAggregateFromServer<S extends Record<string, AggregateField>>(
  q: Query<any>,
  spec: S
): Promise<{ data: () => { [K in keyof S]: S[K] extends { aggregateType: 'avg' } ? number | null : number } }> {
  const aggregates: Record<string, unknown> = {};
  for (const [alias, f] of Object.entries(spec)) {
    aggregates[alias] = f.aggregateType === 'count' ? { type: 'count' } : { type: f.aggregateType, field: f.field };
  }
  const res = await apiPost<{ data: Record<string, number | null> }>('/api/db/aggregate', {
    query: toQuerySpec(q),
    aggregates,
  });
  return { data: () => res.data as any };
}
export const getAggregate = getAggregateFromServer;

export async function getCountFromServer(q: Query<any>): Promise<{ data: () => { count: number } }> {
  return getAggregateFromServer(q, { count: count() });
}
export const getCount = getCountFromServer;

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

type WireWrite =
  | { type: 'set'; path: string; data: unknown; merge?: boolean }
  | { type: 'update'; path: string; data: unknown }
  | { type: 'delete'; path: string };

export interface SetOptions {
  merge?: boolean;
}

async function commit(writes: WireWrite[], preconditions: Array<{ path: string; version: number }> = []) {
  if (writes.length === 0) return;
  await apiPost('/api/db/commit', { writes, preconditions });
  // The server broadcasts the change, but refresh local listeners immediately for snappy UI.
  notifyLocalChange(writes.map((w) => w.path));
}

function buildUpdate(dataOrField: Record<string, unknown> | string, rest: unknown[]): Record<string, unknown> {
  if (typeof dataOrField === 'string') {
    const out: Record<string, unknown> = { [dataOrField]: rest[0] };
    for (let i = 1; i + 1 < rest.length; i += 2) out[String(rest[i])] = rest[i + 1];
    return toWire(out) as Record<string, unknown>;
  }
  return toWire(dataOrField) as Record<string, unknown>;
}

export async function setDoc<T>(ref: DocumentReference<T>, data: Partial<T> | DocumentData, options?: SetOptions): Promise<void> {
  await commit([{ type: 'set', path: ref.path, data: toWire(data), merge: Boolean(options?.merge) }]);
}

export async function updateDoc<T>(
  ref: DocumentReference<T>,
  data: Record<string, unknown> | string,
  ...rest: unknown[]
): Promise<void> {
  await commit([{ type: 'update', path: ref.path, data: buildUpdate(data, rest) }]);
}

export async function deleteDoc<T>(ref: DocumentReference<T>): Promise<void> {
  await commit([{ type: 'delete', path: ref.path }]);
}

export async function addDoc<T>(ref: CollectionReference<T>, data: Partial<T> | DocumentData): Promise<DocumentReference<T>> {
  const newRef = doc(ref) as unknown as DocumentReference<T>;
  await setDoc(newRef, data);
  return newRef;
}

export class WriteBatch {
  private writes: WireWrite[] = [];
  set<T>(ref: DocumentReference<T>, data: Partial<T> | DocumentData, options?: SetOptions): WriteBatch {
    this.writes.push({ type: 'set', path: ref.path, data: toWire(data), merge: Boolean(options?.merge) });
    return this;
  }
  update<T>(ref: DocumentReference<T>, data: Record<string, unknown> | string, ...rest: unknown[]): WriteBatch {
    this.writes.push({ type: 'update', path: ref.path, data: buildUpdate(data, rest) });
    return this;
  }
  delete<T>(ref: DocumentReference<T>): WriteBatch {
    this.writes.push({ type: 'delete', path: ref.path });
    return this;
  }
  async commit(): Promise<void> {
    const writes = this.writes;
    this.writes = [];
    await commit(writes);
  }
}

export function writeBatch(_db?: Firestore): WriteBatch {
  return new WriteBatch();
}

export class Transaction {
  /** @internal */ readonly reads = new Map<string, number>();
  /** @internal */ readonly writes: WireWrite[] = [];

  async get<T>(ref: DocumentReference<T>): Promise<DocumentSnapshot<T>> {
    const snap = await getDoc(ref);
    if (!this.reads.has(ref.path)) this.reads.set(ref.path, snap._version);
    return snap;
  }
  set<T>(ref: DocumentReference<T>, data: Partial<T> | DocumentData, options?: SetOptions): Transaction {
    this.writes.push({ type: 'set', path: ref.path, data: toWire(data), merge: Boolean(options?.merge) });
    return this;
  }
  update<T>(ref: DocumentReference<T>, data: Record<string, unknown> | string, ...rest: unknown[]): Transaction {
    this.writes.push({ type: 'update', path: ref.path, data: buildUpdate(data, rest) });
    return this;
  }
  delete<T>(ref: DocumentReference<T>): Transaction {
    this.writes.push({ type: 'delete', path: ref.path });
    return this;
  }
}

export async function runTransaction<R>(
  _db: Firestore,
  updateFunction: (transaction: Transaction) => Promise<R>,
  options?: { maxAttempts?: number }
): Promise<R> {
  const maxAttempts = options?.maxAttempts ?? 5;
  let lastError: unknown = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const tx = new Transaction();
    const result = await updateFunction(tx);
    try {
      await commit(
        tx.writes,
        [...tx.reads.entries()].map(([path, version]) => ({ path, version }))
      );
      return result;
    } catch (err) {
      lastError = err;
      if (err instanceof BackendError && err.code === 'aborted') continue;
      throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new BackendError('aborted', 'Transaction failed after retries.', 409);
}

// ---------------------------------------------------------------------------
// Realtime listeners (server-sent change events + refetch)
// ---------------------------------------------------------------------------

interface Listener {
  matches: (changedPath: string) => boolean;
  refresh: () => void;
}

const listeners = new Set<Listener>();
let eventSource: EventSource | null = null;
let eventSourceToken = '';
let fallbackTimer: ReturnType<typeof setInterval> | null = null;

function notifyLocalChange(paths: string[]): void {
  for (const l of listeners) {
    if (paths.some((p) => l.matches(p))) l.refresh();
  }
}

function ensureEventStream(): void {
  const token = getStoredToken();
  if (typeof EventSource === 'undefined') return;
  if (eventSource && eventSourceToken === token) return;
  eventSource?.close();
  eventSource = null;
  eventSourceToken = token;
  if (!token) return;
  eventSource = new EventSource(`/api/db/events?token=${encodeURIComponent(token)}`);
  eventSource.onmessage = (ev) => {
    try {
      const payload = JSON.parse(ev.data) as { paths?: string[] };
      if (Array.isArray(payload.paths)) notifyLocalChange(payload.paths);
    } catch {
      // Ignore malformed frames.
    }
  };
  // Safety net: if the stream drops, periodically refresh every listener.
  if (!fallbackTimer) {
    fallbackTimer = setInterval(() => {
      if (!eventSource || eventSource.readyState !== EventSource.OPEN) {
        for (const l of listeners) l.refresh();
      }
    }, 15_000);
  }
}

function stopEventStreamIfIdle(): void {
  if (listeners.size > 0) return;
  eventSource?.close();
  eventSource = null;
  eventSourceToken = '';
  if (fallbackTimer) {
    clearInterval(fallbackTimer);
    fallbackTimer = null;
  }
}

/** Called by the auth layer when the signed-in user changes. */
export function resetRealtimeConnection(): void {
  eventSource?.close();
  eventSource = null;
  eventSourceToken = '';
  if (listeners.size > 0) ensureEventStream();
}

type SnapshotObserver<S> = { next?: (snap: S) => void; error?: (err: Error) => void };

export function onSnapshot<T>(
  ref: DocumentReference<T>,
  onNext: ((snap: DocumentSnapshot<T>) => void) | SnapshotObserver<DocumentSnapshot<T>>,
  onError?: (err: Error) => void
): Unsubscribe;
export function onSnapshot<T>(
  q: Query<T>,
  onNext: ((snap: QuerySnapshot<T>) => void) | SnapshotObserver<QuerySnapshot<T>>,
  onError?: (err: Error) => void
): Unsubscribe;
export function onSnapshot(
  target: DocumentReference<any> | Query<any>,
  onNextOrObserver: ((snap: any) => void) | SnapshotObserver<any>,
  onError?: (err: Error) => void
): Unsubscribe {
  const next = typeof onNextOrObserver === 'function' ? onNextOrObserver : onNextOrObserver.next;
  const error = typeof onNextOrObserver === 'function' ? onError : onNextOrObserver.error;

  let active = true;
  let inFlight = false;
  let pending = false;
  let lastSignature = '';

  const fetchOnce = async () => {
    if (!active) return;
    if (inFlight) {
      pending = true;
      return;
    }
    inFlight = true;
    try {
      const snap = target instanceof DocumentReference ? await getDoc(target) : await getDocs(target);
      const signature = JSON.stringify(
        snap instanceof QuerySnapshot
          ? snap.docs.map((d) => [d.ref.path, d._version])
          : [snap.exists(), snap._version]
      );
      if (active && signature !== lastSignature) {
        lastSignature = signature;
        next?.(snap);
      }
    } catch (err) {
      if (active) {
        if (error) error(err instanceof Error ? err : new Error(String(err)));
        else console.error('onSnapshot error:', err);
      }
    } finally {
      inFlight = false;
      if (pending && active) {
        pending = false;
        void fetchOnce();
      }
    }
  };

  let debounce: ReturnType<typeof setTimeout> | null = null;
  const listener: Listener = {
    matches:
      target instanceof DocumentReference
        ? (p) => p === target.path
        : (p) => p.slice(0, p.lastIndexOf('/')) === target.collectionPath,
    refresh: () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => void fetchOnce(), 60);
    },
  };

  listeners.add(listener);
  ensureEventStream();
  void fetchOnce();

  return () => {
    active = false;
    if (debounce) clearTimeout(debounce);
    listeners.delete(listener);
    stopEventStreamIfIdle();
  };
}
