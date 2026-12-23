/**
 * PostgreSQL connection and schema for the Neonage CRM server.
 *
 *   DATABASE_URL=postgres://user:password@host:5432/dbname   real PostgreSQL (required in production)
 *   DATABASE_URL=pglite:./data/pglite                         embedded PGlite database in a folder
 *   DATABASE_URL=pglite:memory                                embedded, in-memory (tests)
 *   DATABASE_URL unset                                        development only: pglite:./data/pglite
 *
 * PGlite is real PostgreSQL compiled to WebAssembly, so local development needs no database install.
 * It is a dev dependency and is only loaded when a pglite: URL is used.
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export interface SqlResult<R> {
  rows: R[];
  rowCount: number;
}

export interface Sql {
  query<R = Record<string, any>>(text: string, params?: unknown[]): Promise<SqlResult<R>>;
}

export interface Database extends Sql {
  /** Connection description with the password removed, safe to log. */
  label: string;
  /** Runs fn inside BEGIN/COMMIT. Use only `tx` inside fn, never the outer database. */
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
  /** Subscribes to NOTIFY messages on a channel (reconnects automatically on real PostgreSQL). */
  listen(channel: string, onMessage: (payload: string) => void): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_DEV_URL = 'pglite:./data/pglite';

/** Tables owned by the server. Column lists drive backup and restore. */
export const TABLES = {
  documents: {
    columns: ['path', 'collection_id', 'parent', 'version', 'data', 'updated_at'],
    json: ['data'],
    bytes: [] as string[],
  },
  auth_users: {
    columns: ['uid', 'email', 'display_name', 'password_hash', 'salt', 'created_at', 'updated_at'],
    json: [] as string[],
    bytes: [] as string[],
  },
  auth_meta: {
    columns: ['key', 'value'],
    json: [] as string[],
    bytes: [] as string[],
  },
  stored_files: {
    columns: ['id', 'storage_path', 'content_type', 'size', 'data', 'uploaded_by', 'created_at'],
    json: [] as string[],
    bytes: ['data'],
  },
  integration_state: {
    columns: ['provider', 'company_id', 'version', 'data', 'updated_at'],
    json: ['data'],
    bytes: [] as string[],
  },
} as const;

export type TableName = keyof typeof TABLES;

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS documents (
     path          TEXT PRIMARY KEY,
     collection_id TEXT NOT NULL,
     parent        TEXT NOT NULL,
     version       INTEGER NOT NULL DEFAULT 1,
     data          JSONB NOT NULL,
     updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS documents_parent_idx ON documents (parent)`,
  `CREATE INDEX IF NOT EXISTS documents_collection_idx ON documents (collection_id)`,
  `CREATE TABLE IF NOT EXISTS auth_users (
     uid           TEXT PRIMARY KEY,
     email         TEXT NOT NULL UNIQUE,
     display_name  TEXT NOT NULL,
     password_hash TEXT NOT NULL,
     salt          TEXT NOT NULL,
     created_at    TIMESTAMPTZ NOT NULL,
     updated_at    TIMESTAMPTZ NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS auth_meta (
     key   TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS stored_files (
     id           TEXT PRIMARY KEY,
     storage_path TEXT NOT NULL,
     content_type TEXT NOT NULL,
     size         INTEGER NOT NULL,
     data         BYTEA NOT NULL,
     uploaded_by  TEXT NOT NULL,
     created_at   TIMESTAMPTZ NOT NULL
   )`,
  // Meta, Google Ads and website form connections (server/integrationStore.ts); secrets are encrypted.
  `CREATE TABLE IF NOT EXISTS integration_state (
     provider   TEXT NOT NULL,
     company_id TEXT NOT NULL,
     version    INTEGER NOT NULL,
     data       JSONB NOT NULL,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (provider, company_id)
   )`,
  // Queue of lead events waiting for automation rules (server/automation.ts). Rows are short-lived,
  // so this table is not part of TABLES (backup and restore).
  `CREATE TABLE IF NOT EXISTS automation_jobs (
     id         TEXT PRIMARY KEY,
     company_id TEXT NOT NULL,
     lead_id    TEXT NOT NULL,
     triggers   JSONB NOT NULL,
     attempts   INTEGER NOT NULL DEFAULT 0,
     last_error TEXT NOT NULL DEFAULT '',
     run_at     TIMESTAMPTZ NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS automation_jobs_run_at_idx ON automation_jobs (run_at)`,
];

function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = '****';
    return u.toString();
  } catch {
    return url.replace(/:\/\/([^:/@]+):[^@]*@/, '://$1:****@');
  }
}

function resolveUrl(explicit?: string): string {
  const url = explicit || process.env.DATABASE_URL || '';
  if (url) return url;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'DATABASE_URL is not set. In production it must point at PostgreSQL, e.g. postgres://user:password@localhost:5432/neonage_crm'
    );
  }
  return DEFAULT_DEV_URL;
}

function postgresDatabase(url: string): Database {
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX || 10) });
  pool.on('error', (err) => console.error('[db] idle PostgreSQL client error:', err.message));

  const wrap = (client: pg.Pool | pg.PoolClient): Sql => ({
    async query(text, params) {
      const r = await client.query(text, params as unknown[] | undefined);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
  });

  return {
    label: redactUrl(url),
    ...wrap(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    async listen(channel, onMessage) {
      if (!/^[a-z_][a-z0-9_]*$/.test(channel)) throw new Error(`Invalid channel name ${channel}`);
      const connect = async (): Promise<void> => {
        const client = new pg.Client({ connectionString: url });
        let retried = false;
        const retry = (err?: Error) => {
          if (retried) return;
          retried = true;
          if (err) console.error(`[db] change feed connection lost (${err.message}); reconnecting in 5s`);
          client.end().catch(() => undefined);
          setTimeout(() => void connect().catch((e) => retry(e)), 5000).unref();
        };
        client.on('error', retry);
        client.on('end', () => retry());
        client.on('notification', (msg) => {
          if (msg.channel === channel && msg.payload) onMessage(msg.payload);
        });
        await client.connect();
        await client.query(`LISTEN ${channel}`);
      };
      await connect();
    },
    close: () => pool.end(),
  };
}

async function pgliteDatabase(location: string): Promise<Database> {
  let mod: typeof import('@electric-sql/pglite');
  try {
    mod = await import('@electric-sql/pglite');
  } catch {
    throw new Error(
      'DATABASE_URL uses the embedded PGlite database, but @electric-sql/pglite is not installed. ' +
        'Run "npm install" (with dev dependencies) or set DATABASE_URL to a PostgreSQL server.'
    );
  }
  if (location !== 'memory') fs.mkdirSync(path.dirname(path.resolve(location)), { recursive: true });
  const instance = location === 'memory' ? new mod.PGlite() : new mod.PGlite(location);
  await instance.waitReady;

  const wrap = (client: { query: typeof instance.query }): Sql => ({
    async query(text, params) {
      const r = await client.query(text, params as unknown[] | undefined);
      return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length };
    },
  });

  return {
    label: `pglite:${location}`,
    ...wrap(instance),
    transaction: (fn) => instance.transaction((tx) => fn(wrap(tx))),
    async listen(channel, onMessage) {
      await instance.listen(channel, onMessage);
    },
    close: () => instance.close(),
  };
}

let database: Database | null = null;

/** Connects (once) and creates any missing tables. */
export async function connectDatabase(explicitUrl?: string): Promise<Database> {
  if (database) return database;
  const url = resolveUrl(explicitUrl);
  const next = url.startsWith('pglite:') ? await pgliteDatabase(url.slice('pglite:'.length)) : postgresDatabase(url);
  for (const statement of SCHEMA) await next.query(statement);
  database = next;
  return database;
}

export function db(): Database {
  if (!database) throw new Error('The database is not connected yet.');
  return database;
}

export async function closeDatabase(): Promise<void> {
  const current = database;
  database = null;
  if (current) await current.close();
}

export function describeDatabase(explicitUrl?: string): string {
  if (database) return database.label;
  try {
    const url = resolveUrl(explicitUrl);
    return url.startsWith('pglite:') ? url : redactUrl(url);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
