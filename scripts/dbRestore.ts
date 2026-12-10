/**
 * Restore the CRM MongoDB database from a file made by "npm run db:backup".
 *
 *   npm run db:restore -- backups/neonage_crm-<timestamp>.json.gz --yes
 *
 * This REPLACES the current contents of every collection in the backup. A safety backup of the
 * current data is written first (backups/before-restore-<timestamp>.json.gz).
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { BSON } from 'mongodb';
import type { Document } from 'mongodb';
import { connectMongo, MONGODB_DB, MONGODB_URI } from '../server/mongo/store.ts';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const confirmed = args.includes('--yes');
  if (!file) {
    console.error('Usage: npm run db:restore -- <backup-file.json.gz> --yes');
    process.exit(1);
  }
  const source = path.resolve(file);
  if (!fs.existsSync(source)) {
    console.error(`Backup file not found: ${source}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(source);
  const text = source.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
  const snapshot = BSON.EJSON.parse(text, { relaxed: false }) as {
    database?: string;
    createdAt?: string;
    collections?: Record<string, Document[]>;
  };
  if (!snapshot.collections || typeof snapshot.collections !== 'object') {
    console.error('This file is not a Neonage CRM backup.');
    process.exit(1);
  }

  const names = Object.keys(snapshot.collections).sort();
  const total = names.reduce((n, c) => n + snapshot.collections![c].length, 0);
  console.log(`Backup from ${snapshot.createdAt || 'unknown date'} (${snapshot.database || '?'}): ${total} documents, ${names.length} collections`);
  console.log(`Target: ${MONGODB_URI}/${MONGODB_DB}`);

  if (!confirmed) {
    console.log('\nNothing changed. Re-run with --yes to replace the current data with this backup.');
    process.exit(0);
  }

  // Safety net: snapshot the current data before overwriting it.
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const safety = path.resolve('backups', `before-restore-${stamp}.json.gz`);
  execFileSync(process.execPath, ['--import', 'tsx', path.resolve('scripts/dbBackup.ts'), safety], { stdio: 'inherit' });

  const db = await connectMongo();
  for (const name of names) {
    const docs = snapshot.collections[name];
    await db.collection(name).deleteMany({});
    if (docs.length) await db.collection(name).insertMany(docs, { ordered: false });
    console.log(`  restored ${name.padEnd(32)} ${docs.length}`);
  }
  console.log(`\nRestore complete. Previous data saved to ${safety}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Restore failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
