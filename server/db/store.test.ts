import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase, connectDatabase, db } from './pg.ts';
import {
  changeEvents,
  commitWrites,
  getDocument,
  runAggregate,
  runQuery,
  storeToWire,
  StoreError,
  type QuerySpec,
} from './store.ts';
import { createUser, findUserByEmail, initLocalAuth, issueToken, setUserPassword, verifyCredentials, verifyToken } from './localAuth.ts';
import { getStoredFile, saveUploadedFile } from './files.ts';
import { exportSnapshot, importSnapshot, parseSnapshot, snapshotToSql } from './backup.ts';
import { PGlite } from '@electric-sql/pglite';

const ts = (iso: string) => ({ __ts: Date.parse(iso) });
const LEADS = 'companies/acme/leads';

async function seedLeads() {
  await commitWrites([
    { type: 'set', path: `${LEADS}/a`, data: { name: 'Asha', status: 'new', value: 500, tags: ['hot', 'web'], owner: { uid: 'u1' }, createdAt: ts('2026-12-01T10:00:00Z') } },
    { type: 'set', path: `${LEADS}/b`, data: { name: 'Bala', status: 'won', value: 1500, tags: ['web'], owner: { uid: 'u2' }, createdAt: ts('2026-12-03T10:00:00Z') } },
    { type: 'set', path: `${LEADS}/c`, data: { name: 'Chetan', status: 'new', value: 50, tags: [], owner: { uid: 'u1' }, createdAt: ts('2026-12-05T10:00:00Z'), note: null } },
    { type: 'set', path: `${LEADS}/d`, data: { name: 'Deepa', status: 'lost', owner: { uid: 'u3' } } },
    { type: 'set', path: 'companies/other/leads/x', data: { name: 'Other co', status: 'new', value: 9 } },
  ]);
}

const ids = (docs: { id: string }[]) => docs.map((d) => d.id);
const q = (extra: Partial<QuerySpec>) => runQuery({ parent: LEADS, ...extra });

beforeAll(async () => {
  await connectDatabase('pglite:memory');
  await initLocalAuth();
}, 60_000); // PGlite (WebAssembly PostgreSQL) can take a while to boot when tests run in parallel.

afterAll(async () => {
  await closeDatabase();
});

beforeEach(async () => {
  await db().query('DELETE FROM documents');
});

describe('documents', () => {
  it('round-trips nested data and timestamps, with versions', async () => {
    await seedLeads();
    const doc = await getDocument(`${LEADS}/a`);
    expect(doc.exists).toBe(true);
    expect(doc.version).toBe(1);
    expect(doc.data!.createdAt).toBeInstanceOf(Date);
    expect((doc.data!.createdAt as Date).toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(storeToWire(doc.data)).toMatchObject({ name: 'Asha', owner: { uid: 'u1' }, createdAt: ts('2026-12-01T10:00:00Z') });

    const missing = await getDocument(`${LEADS}/nope`);
    expect(missing).toMatchObject({ exists: false, version: 0, data: null });
  });

  it('applies update (dotted fields), merge, serverTimestamp and delete', async () => {
    await seedLeads();
    await commitWrites([
      { type: 'update', path: `${LEADS}/a`, data: { 'owner.name': 'Ravi', status: 'contacted', touchedAt: { __sv: 'serverTimestamp' } } },
      { type: 'set', path: `${LEADS}/b`, data: { owner: { team: 'north' } }, merge: true },
      { type: 'delete', path: `${LEADS}/c` },
    ]);
    const a = await getDocument(`${LEADS}/a`);
    expect(a.version).toBe(2);
    expect(a.data).toMatchObject({ status: 'contacted', owner: { uid: 'u1', name: 'Ravi' } });
    expect(a.data!.touchedAt).toBeInstanceOf(Date);
    expect((await getDocument(`${LEADS}/b`)).data!.owner).toEqual({ team: 'north', uid: 'u2' });
    expect((await getDocument(`${LEADS}/c`)).exists).toBe(false);

    await expect(commitWrites([{ type: 'update', path: `${LEADS}/zzz`, data: { a: 1 } }])).rejects.toMatchObject({ code: 'not-found' });
  });

  it('strips characters PostgreSQL JSONB cannot store', async () => {
    await commitWrites([{ type: 'set', path: `${LEADS}/n`, data: { name: 'A\u0000B' } }]);
    expect((await getDocument(`${LEADS}/n`)).data!.name).toBe('AB');
  });

  it('rejects invalid paths and reserved collections', async () => {
    await expect(getDocument('companies/acme')).resolves.toMatchObject({ exists: false });
    await expect(getDocument('auth_users/x')).rejects.toBeInstanceOf(StoreError);
    await expect(getDocument('companies')).rejects.toBeInstanceOf(StoreError);
    await expect(q({ parent: 'companies/acme/leads/a' })).rejects.toBeInstanceOf(StoreError);
  });
});

describe('queries', () => {
  beforeEach(seedLeads);

  it('scopes to the parent collection', async () => {
    expect(ids(await q({}))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('supports equality, inequality and nested fields', async () => {
    expect(ids(await q({ filters: [{ field: 'status', op: '==', value: 'new' }] }))).toEqual(['a', 'c']);
    expect(ids(await q({ filters: [{ field: 'owner.uid', op: '==', value: 'u1' }] }))).toEqual(['a', 'c']);
    expect(ids(await q({ filters: [{ field: 'note', op: '==', value: null }] }))).toEqual(['c']);
    expect(ids(await q({ filters: [{ field: 'status', op: '!=', value: 'new' }] }))).toEqual(['b', 'd']);
    // Equality on an array field matches arrays containing the value (previous MongoDB behaviour).
    expect(ids(await q({ filters: [{ field: 'tags', op: '==', value: 'web' }] }))).toEqual(['a', 'b']);
  });

  it('supports range filters on numbers and timestamps, type-bracketed', async () => {
    expect(ids(await q({ filters: [{ field: 'value', op: '>=', value: 500 }] }))).toEqual(['a', 'b']);
    expect(ids(await q({ filters: [{ field: 'value', op: '<', value: 500 }] }))).toEqual(['c']);
    expect(ids(await q({ filters: [{ field: 'value', op: '>', value: '1' }] }))).toEqual([]);
    expect(
      ids(await q({ filters: [{ field: 'createdAt', op: '>', value: ts('2026-12-02T00:00:00Z') }] }))
    ).toEqual(['b', 'c']);
  });

  it('supports in, not-in, array-contains and array-contains-any', async () => {
    expect(ids(await q({ filters: [{ field: 'status', op: 'in', value: ['won', 'lost'] }] }))).toEqual(['b', 'd']);
    expect(ids(await q({ filters: [{ field: 'status', op: 'not-in', value: ['won', 'lost'] }] }))).toEqual(['a', 'c']);
    expect(ids(await q({ filters: [{ field: 'tags', op: 'array-contains', value: 'hot' }] }))).toEqual(['a']);
    expect(ids(await q({ filters: [{ field: 'tags', op: 'array-contains-any', value: ['hot', 'web'] }] }))).toEqual(['a', 'b']);
  });

  it('orders (excluding docs without the field), limits and paginates', async () => {
    expect(ids(await q({ orderBy: [{ field: 'value', dir: 'desc' }] }))).toEqual(['b', 'a', 'c']);
    expect(ids(await q({ orderBy: [{ field: 'createdAt', dir: 'asc' }], limit: 2 }))).toEqual(['a', 'b']);
    expect(ids(await q({ orderBy: [{ field: 'createdAt', dir: 'asc' }], limit: 2, limitToLast: true }))).toEqual(['b', 'c']);
    expect(
      ids(await q({ orderBy: [{ field: 'value', dir: 'desc' }], startAfter: `${LEADS}/b`, limit: 1 }))
    ).toEqual(['a']);
    // "d" has no value field, so ordering by value leaves it out.
    expect(ids(await q({ orderBy: [{ field: 'status', dir: 'asc' }, { field: 'value', dir: 'desc' }] }))).toEqual([
      'a',
      'c',
      'b',
    ]);
    expect(ids(await q({ orderBy: [{ field: 'status', dir: 'asc' }] }))).toEqual(['d', 'a', 'c', 'b']);
  });

  it('applies the read filter but keeps cursor positions', async () => {
    const onlyU1 = async (d: { data: Record<string, unknown> | null }) => (d.data!.owner as { uid: string }).uid === 'u1';
    expect(ids(await runQuery({ parent: LEADS }, onlyU1))).toEqual(['a', 'c']);
    expect(ids(await runQuery({ parent: LEADS, startAfter: `${LEADS}/b` }, onlyU1))).toEqual(['c']);
  });

  it('computes aggregates', async () => {
    expect(
      await runAggregate({ parent: LEADS }, { n: { type: 'count' }, total: { type: 'sum', field: 'value' }, avg: { type: 'avg', field: 'value' } })
    ).toEqual({ n: 4, total: 2050, avg: 2050 / 3 });
  });

  it('rejects unsafe fields and unknown operators', async () => {
    await expect(q({ filters: [{ field: "x') OR 1=1 --", op: '==', value: 1 }] })).rejects.toBeInstanceOf(StoreError);
    await expect(q({ filters: [{ field: 'x', op: 'regex' as never, value: 1 }] })).rejects.toBeInstanceOf(StoreError);
  });
});

describe('commits', () => {
  it('honours transaction preconditions', async () => {
    await commitWrites([{ type: 'set', path: `${LEADS}/p`, data: { n: 1 } }]);
    await commitWrites([{ type: 'set', path: `${LEADS}/p`, data: { n: 2 } }], [{ path: `${LEADS}/p`, version: 1 }]);
    await expect(
      commitWrites([{ type: 'set', path: `${LEADS}/p`, data: { n: 3 } }], [{ path: `${LEADS}/p`, version: 1 }])
    ).rejects.toMatchObject({ code: 'aborted' });
    await expect(
      commitWrites([{ type: 'set', path: `${LEADS}/new` , data: { n: 1 } }], [{ path: `${LEADS}/p`, version: 0 }])
    ).rejects.toMatchObject({ code: 'aborted' });
    expect((await getDocument(`${LEADS}/p`)).data).toEqual({ n: 2 });
  });

  it('writes nothing when any write is denied', async () => {
    await expect(
      commitWrites(
        [
          { type: 'set', path: `${LEADS}/ok`, data: { n: 1 } },
          { type: 'set', path: `${LEADS}/denied`, data: { n: 1 } },
        ],
        [],
        async (path) => !path.endsWith('denied')
      )
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await getDocument(`${LEADS}/ok`)).exists).toBe(false);
  });

  it('serialises concurrent commits without losing increments', async () => {
    await commitWrites([{ type: 'set', path: `${LEADS}/counter`, data: { n: 0 } }]);
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        for (;;) {
          const cur = await getDocument(`${LEADS}/counter`);
          try {
            await commitWrites(
              [{ type: 'set', path: `${LEADS}/counter`, data: { n: (cur.data!.n as number) + 1 } }],
              [{ path: `${LEADS}/counter`, version: cur.version }]
            );
            return;
          } catch (err) {
            if ((err as StoreError).code !== 'aborted') throw err;
          }
        }
      })
    );
    expect((await getDocument(`${LEADS}/counter`)).data).toEqual({ n: 10 });
  });

  it('broadcasts changed paths', async () => {
    const seen: string[][] = [];
    const listener = (paths: string[]) => seen.push(paths);
    changeEvents.on('change', listener);
    await commitWrites([{ type: 'set', path: `${LEADS}/e`, data: { n: 1 } }]);
    changeEvents.off('change', listener);
    expect(seen).toEqual([[`${LEADS}/e`]]);
  });
});

describe('auth, files and backups', () => {
  it('creates users, verifies passwords and tokens', async () => {
    const user = await createUser({ email: 'Test@Example.com', password: 'secret-pass-1', displayName: 'Tester' });
    expect(user.email).toBe('test@example.com');
    await expect(createUser({ email: 'test@example.com', password: 'another-pass' })).rejects.toThrow(/already exists/);
    expect(await verifyCredentials('test@example.com', 'secret-pass-1')).toEqual(user);
    expect(await verifyCredentials('test@example.com', 'wrong-password')).toBeNull();
    await setUserPassword('test@example.com', 'new-secret-2');
    expect(await verifyCredentials('test@example.com', 'new-secret-2')).toEqual(user);
    await expect(setUserPassword('nobody@example.com', 'whatever-123')).rejects.toThrow(/No account/);
    expect(verifyToken(issueToken(user).token)).toMatchObject({ uid: user.uid });
    expect((await findUserByEmail('TEST@example.com'))!.uid).toBe(user.uid);
  });

  it('stores and serves uploaded images', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const saved = await saveUploadedFile({ storagePath: 'companies/acme/logo.png', contentType: 'image/png', data: png, uploadedBy: 'u1' });
    const file = await getStoredFile(saved.id);
    expect(file!.contentType).toBe('image/png');
    expect(file!.data.equals(png)).toBe(true);
    await expect(
      saveUploadedFile({ storagePath: 'companies/acme/x.svg', contentType: 'image/svg+xml', data: Buffer.from('<svg/>'), uploadedBy: 'u1' })
    ).rejects.toThrow();
  });

  it('backs up and restores every table exactly', async () => {
    await seedLeads();
    const before = await exportSnapshot(db());
    const text = JSON.stringify(before);

    await commitWrites([{ type: 'delete', path: `${LEADS}/a` }]);
    await db().query('DELETE FROM stored_files');
    await importSnapshot(db(), parseSnapshot(text));

    const after = await exportSnapshot(db());
    expect(after.tables).toEqual(before.tables);
    expect((await getDocument(`${LEADS}/a`)).data!.createdAt).toBeInstanceOf(Date);
    expect(() => parseSnapshot(JSON.stringify({ database: 'x', collections: {} }))).toThrow(/old MongoDB/);
  });

  it('exports a .sql file that recreates the database in an empty PostgreSQL', async () => {
    await seedLeads();
    await commitWrites([{ type: 'set', path: `${LEADS}/q`, data: { name: "O'Brien \\ 'quoted'", emoji: 'नमस्ते 🚗' } }]);
    const before = await exportSnapshot(db());
    const sql = snapshotToSql(before);

    const fresh = new PGlite();
    await fresh.exec(sql);
    const tables: Record<string, unknown[]> = {};
    for (const name of Object.keys(before.tables)) {
      const { rows } = await fresh.query<Record<string, unknown>>(`SELECT * FROM ${name}`);
      tables[name] = rows;
    }
    await fresh.close();

    expect(tables.documents).toHaveLength(before.tables.documents!.length);
    const q = (tables.documents as Array<{ path: string; data: unknown }>).find((r) => r.path === `${LEADS}/q`)!;
    expect(q.data).toEqual({ name: "O'Brien \\ 'quoted'", emoji: 'नमस्ते 🚗' });
    expect(tables.auth_users).toHaveLength(before.tables.auth_users!.length);
    expect(
      (tables.stored_files as Array<{ data: Uint8Array }>).map((r) => Buffer.from(r.data).toString('base64'))
    ).toEqual(before.tables.stored_files!.map((r) => r.data));
  }, 30_000); // boots a second embedded PostgreSQL
});
