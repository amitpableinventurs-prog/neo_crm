/**
 * Restore the CRM PostgreSQL database from a file made by "npm run db:backup" or
 * "npm run db:migrate-from-mongo".
 *
 *   npm run db:restore -- backups/neonage_crm-<timestamp>.json.gz --yes
 *
 * This REPLACES the current contents of every table in the backup, in one transaction. A safety
 * backup of the current data is written first (backups/before-restore-<timestamp>.json.gz).
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { closeDatabase, connectDatabase } from '../server/db/pg.ts';
import { exportSnapshot, importSnapshot, parseSnapshot, snapshotCounts } from '../server/db/backup.ts';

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
  const snapshot = parseSnapshot(source.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8'));
  const counts = snapshotCounts(snapshot);
  console.log(`Backup from ${snapshot.createdAt} (${snapshot.source}):`);
  for (const [name, n] of Object.entries(counts)) console.log(`  ${name.padEnd(32)} ${n}`);

  const database = await connectDatabase();
  console.log(`Target: ${database.label}`);
  if (!confirmed) {
    console.log('\nNothing changed. Re-run with --yes to replace the current data with this backup.');
    await closeDatabase();
    return;
  }

  // Safety net: snapshot the current data before overwriting it.
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const safety = path.resolve('backups', `before-restore-${stamp}.json.gz`);
  fs.mkdirSync(path.dirname(safety), { recursive: true });
  fs.writeFileSync(safety, zlib.gzipSync(JSON.stringify(await exportSnapshot(database))));

  await importSnapshot(database, snapshot);
  console.log(`\nRestore complete. Previous data saved to ${safety}`);
  await closeDatabase();
}

main().catch((err) => {
  console.error('Restore failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
