/**
 * Create a local login or reset its password.
 *
 *   npm run user:password -- <email> <new-password> [display name]
 */
import 'dotenv/config';
import { closeDatabase, connectDatabase, describeDatabase } from '../server/db/pg.ts';
import { createUser, findUserByEmail, initLocalAuth, setUserPassword } from '../server/db/localAuth.ts';

async function main(): Promise<void> {
  const [email, password, ...nameParts] = process.argv.slice(2);
  if (!email || !password) {
    console.error('Usage: npm run user:password -- <email> <new-password> [display name]');
    process.exit(1);
  }
  await connectDatabase();
  await initLocalAuth();
  if (await findUserByEmail(email)) {
    await setUserPassword(email, password);
    console.log(`Password updated for ${email}.`);
  } else {
    const user = await createUser({ email, password, displayName: nameParts.join(' ') });
    console.log(`Account created for ${user.email} (uid ${user.uid}).`);
  }
  console.log(`Database: ${describeDatabase()}`);
  await closeDatabase();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
