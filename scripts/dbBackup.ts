/**
 * Back up the whole CRM PostgreSQL database into one compressed file.
 *
 *   npm run db:backup                  -> backups/neonage_crm-<timestamp>.json.gz
 *   npm run db:backup -- my-file.json.gz
 *
 * Restore with "npm run db:restore". (pg_dump works too if you have PostgreSQL tools.)
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { closeDatabase, connectDatabase } from '../server/db/pg.ts';
import { exportSnapshot, snapshotCounts } from '../server/db/backup.ts';

async function main(): Promise<void> {
  const database = await connectDatabase();
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const target = path.resolve(process.argv[2] || path.join('backups', `neonage_crm-${stamp}.json.gz`));
  fs.mkdirSync(path.dirname(target), { recursive: true });

  const snapshot = await exportSnapshot(database);
  const counts = snapshotCounts(snapshot);
  for (const [name, n] of Object.entries(counts)) console.log(`  ${name.padEnd(32)} ${n}`);

  fs.writeFileSync(target, zlib.gzipSync(JSON.stringify(snapshot)));
  console.log(`\nBacked up ${Object.values(counts).reduce((a, b) => a + b, 0)} rows`);
  console.log(`Source: ${database.label}`);
  console.log(`File:   ${target}`);
  await closeDatabase();
}

main().catch((err) => {
  console.error('Backup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
