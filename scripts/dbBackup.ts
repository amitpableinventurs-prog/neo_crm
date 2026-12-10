/**
 * Back up every collection of the CRM MongoDB database into one compressed file.
 *
 *   npm run db:backup                  -> backups/neonage_crm-<timestamp>.json.gz
 *   npm run db:backup -- my-file.json.gz
 *
 * Uses Extended JSON, so dates, binary files and numbers restore exactly.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { BSON } from 'mongodb';
import { connectMongo, MONGODB_DB, MONGODB_URI } from '../server/mongo/store.ts';

async function main(): Promise<void> {
  const db = await connectMongo();
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const target = path.resolve(process.argv[2] || path.join('backups', `${MONGODB_DB}-${stamp}.json.gz`));
  fs.mkdirSync(path.dirname(target), { recursive: true });

  const names = (await db.listCollections({}, { nameOnly: true }).toArray())
    .map((c) => c.name)
    .filter((n) => !n.startsWith('system.'))
    .sort();

  const snapshot: { database: string; createdAt: string; collections: Record<string, unknown[]> } = {
    database: MONGODB_DB,
    createdAt: new Date().toISOString(),
    collections: {},
  };
  let total = 0;
  for (const name of names) {
    const docs = await db.collection(name).find({}).toArray();
    snapshot.collections[name] = docs;
    total += docs.length;
    console.log(`  ${name.padEnd(32)} ${docs.length}`);
  }

  const json = BSON.EJSON.stringify(snapshot, { relaxed: false });
  fs.writeFileSync(target, zlib.gzipSync(json));
  console.log(`\nBacked up ${total} documents from ${names.length} collections`);
  console.log(`Source: ${MONGODB_URI}/${MONGODB_DB}`);
  console.log(`File:   ${target}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Backup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
