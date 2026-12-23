/**
 * One-time migration: read the old MongoDB database and write a PostgreSQL backup file that
 * "npm run db:restore" can load into any PostgreSQL (local or on the hosting server).
 *
 *   npm run db:migrate-from-mongo                      -> backups/from-mongo-<timestamp>.json.gz
 *   npm run db:migrate-from-mongo -- my-file.json.gz
 *
 * Reads MONGODB_URI (default mongodb://127.0.0.1:27017) and MONGODB_DB (default neonage_crm).
 * MongoDB is not modified. Logins, passwords, the session signing secret and uploaded files are
 * carried over, so users keep their passwords and stay signed in.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { MongoClient, type Document } from 'mongodb';
import { SNAPSHOT_FORMAT, snapshotCounts, type Snapshot } from '../server/db/backup.ts';
import { parseDocPath, toJson } from '../server/db/store.ts';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017';
const MONGODB_DB = process.env.MONGODB_DB || 'neonage_crm';

function iso(v: unknown, where: string): string {
  const d = v instanceof Date ? v : new Date(String(v ?? ''));
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date at ${where}`);
  return d.toISOString();
}

async function main(): Promise<void> {
  const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const mongo = client.db(MONGODB_DB);

  const names = (await mongo.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((n) => !n.startsWith('system.'))
    .sort();

  const tables: Required<Snapshot['tables']> = { documents: [], auth_users: [], auth_meta: [], stored_files: [], integration_state: [] };
  const skipped: string[] = [];

  for (const name of names) {
    const docs: Document[] = await mongo.collection(name).find({}).toArray();
    if (name === 'auth_users') {
      for (const d of docs) {
        tables.auth_users.push({
          uid: String(d._id),
          email: String(d.email),
          display_name: String(d.displayName ?? ''),
          password_hash: String(d.passwordHash),
          salt: String(d.salt),
          created_at: iso(d.createdAt, `auth_users/${d._id}.createdAt`),
          updated_at: iso(d.updatedAt ?? d.createdAt, `auth_users/${d._id}.updatedAt`),
        });
      }
    } else if (name === 'auth_meta') {
      for (const d of docs) {
        if (d._id === 'jwt' && typeof d.secret === 'string') tables.auth_meta.push({ key: 'jwt', value: d.secret });
      }
    } else if (name === 'sys_files') {
      for (const d of docs) {
        const bytes = Buffer.from(d.data.buffer as Uint8Array);
        tables.stored_files.push({
          id: String(d._id),
          storage_path: String(d.storagePath),
          content_type: String(d.contentType),
          size: bytes.length,
          data: bytes.toString('base64'),
          uploaded_by: String(d.uploadedBy ?? ''),
          created_at: iso(d.createdAt, `sys_files/${d._id}.createdAt`),
        });
      }
    } else if (name.startsWith('auth_') || name.startsWith('sys_')) {
      skipped.push(name);
    } else {
      for (const d of docs) {
        const { _id, _parent, _v, ...fields } = d;
        const docPath = String(_id);
        const { collectionId, parent } = parseDocPath(docPath);
        if (collectionId !== name || (_parent !== undefined && _parent !== parent)) {
          throw new Error(`Document ${docPath} in collection ${name} has an inconsistent path (_parent=${_parent}).`);
        }
        tables.documents.push({
          path: docPath,
          collection_id: collectionId,
          parent,
          version: Number(_v || 1),
          data: toJson(fields, docPath),
          updated_at: new Date().toISOString(),
        });
      }
    }
  }
  await client.close();

  const snapshot: Snapshot = {
    format: SNAPSHOT_FORMAT,
    version: 1,
    createdAt: new Date().toISOString(),
    source: `${MONGODB_URI}/${MONGODB_DB}`,
    tables,
  };
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const target = path.resolve(process.argv[2] || path.join('backups', `from-mongo-${stamp}.json.gz`));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, zlib.gzipSync(JSON.stringify(snapshot)));

  for (const [table, n] of Object.entries(snapshotCounts(snapshot))) console.log(`  ${table.padEnd(16)} ${n}`);
  if (skipped.length) console.log(`  skipped unknown internal collections: ${skipped.join(', ')}`);
  console.log(`\nRead from: ${MONGODB_URI}/${MONGODB_DB} (unchanged)`);
  console.log(`Wrote:     ${target}`);
  console.log(`\nNext: npm run db:restore -- "${path.relative(process.cwd(), target)}" --yes`);
}

main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
