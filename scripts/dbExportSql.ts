/**
 * Export the whole CRM database as a plain .sql file (schema + data) for importing into another
 * PostgreSQL server with phpPgAdmin, pgAdmin or `psql -f`, without running Node there.
 *
 *   npm run db:export-sql                    -> backups/neonage_crm-<timestamp>.sql
 *   npm run db:export-sql -- my-file.sql
 *
 * Import into an EMPTY database. The file contains password hashes and the session signing
 * secret, so keep it private.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, connectDatabase } from '../server/db/pg.ts';
import { exportSnapshot, snapshotCounts, snapshotToSql } from '../server/db/backup.ts';

async function main(): Promise<void> {
  const database = await connectDatabase();
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const target = path.resolve(process.argv[2] || path.join('backups', `neonage_crm-${stamp}.sql`));
  fs.mkdirSync(path.dirname(target), { recursive: true });

  const snapshot = await exportSnapshot(database);
  fs.writeFileSync(target, snapshotToSql(snapshot), 'utf8');
  for (const [name, n] of Object.entries(snapshotCounts(snapshot))) console.log(`  ${name.padEnd(32)} ${n}`);
  console.log(`\nSource: ${database.label}`);
  console.log(`File:   ${target}`);
  await closeDatabase();
}

main().catch((err) => {
  console.error('SQL export failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
