/**
 * Local email + password authentication stored in PostgreSQL (replaces Firebase Auth).
 *
 * - Users live in the `auth_users` table (never reachable through the generic /api/db API).
 * - Passwords are hashed with scrypt (random per-user salt).
 * - Sessions are HMAC-SHA256 signed JWTs. The signing secret comes from LOCAL_AUTH_SECRET or is
 *   generated once and kept in `auth_meta`.
 */
import crypto from 'node:crypto';
import { db } from './pg.ts';

export interface AuthUserRecord {
  uid: string;
  email: string;
  displayName: string;
  passwordHash: string;
  salt: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PublicAuthUser {
  uid: string;
  email: string;
  displayName: string;
}

export interface VerifiedToken extends PublicAuthUser {
  exp: number;
}

const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
let signingSecret: Buffer | null = null;

interface AuthUserRow {
  uid: string;
  email: string;
  display_name: string;
  password_hash: string;
  salt: string;
  created_at: Date;
  updated_at: Date;
}

function fromRow(r: AuthUserRow): AuthUserRecord {
  return {
    uid: r.uid,
    email: r.email,
    displayName: r.display_name,
    passwordHash: r.password_hash,
    salt: r.salt,
    createdAt: new Date(r.created_at),
    updatedAt: new Date(r.updated_at),
  };
}

async function findUser(column: 'email' | 'uid', value: string): Promise<AuthUserRecord | null> {
  const { rows } = await db().query<AuthUserRow>(`SELECT * FROM auth_users WHERE ${column} = $1`, [value]);
  return rows[0] ? fromRow(rows[0]) : null;
}

export function normalizeEmail(email: unknown): string {
  return String(email || '').trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

export function validatePassword(password: unknown): string | null {
  const pw = String(password || '');
  if (pw.length < 8) return 'Password must be at least 8 characters.';
  if (pw.length > 200) return 'Password is too long.';
  return null;
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function newUid(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(28);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

export async function initLocalAuth(): Promise<void> {
  if (process.env.LOCAL_AUTH_SECRET && process.env.LOCAL_AUTH_SECRET.length >= 32) {
    signingSecret = Buffer.from(process.env.LOCAL_AUTH_SECRET, 'utf8');
    return;
  }
  // Concurrent first starts all keep whichever secret was inserted first.
  await db().query(`INSERT INTO auth_meta (key, value) VALUES ('jwt', $1) ON CONFLICT (key) DO NOTHING`, [
    crypto.randomBytes(48).toString('hex'),
  ]);
  const { rows } = await db().query<{ value: string }>(`SELECT value FROM auth_meta WHERE key = 'jwt'`);
  signingSecret = Buffer.from(rows[0].value, 'hex');
}

function toPublic(rec: AuthUserRecord): PublicAuthUser {
  return { uid: rec.uid, email: rec.email, displayName: rec.displayName };
}

export async function findUserByEmail(email: string): Promise<AuthUserRecord | null> {
  return findUser('email', normalizeEmail(email));
}

export async function createUser(params: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<PublicAuthUser> {
  const email = normalizeEmail(params.email);
  if (!isValidEmail(email)) throw new Error('Enter a valid email address.');
  const pwError = validatePassword(params.password);
  if (pwError) throw new Error(pwError);
  if (await findUserByEmail(email)) throw new Error('An account with this email already exists.');

  const salt = crypto.randomBytes(16).toString('hex');
  const now = new Date();
  const rec: AuthUserRecord = {
    uid: newUid(),
    email,
    displayName: String(params.displayName || '').trim().slice(0, 120) || email.split('@')[0],
    salt,
    passwordHash: hashPassword(params.password, salt),
    createdAt: now,
    updatedAt: now,
  };
  try {
    await db().query(
      `INSERT INTO auth_users (uid, email, display_name, password_hash, salt, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [rec.uid, rec.email, rec.displayName, rec.passwordHash, rec.salt, rec.createdAt, rec.updatedAt]
    );
  } catch (err) {
    // 23505 = unique_violation: the same email was registered concurrently.
    if ((err as { code?: string }).code === '23505') throw new Error('An account with this email already exists.');
    throw err;
  }
  return toPublic(rec);
}

export async function setUserPassword(email: string, password: string): Promise<void> {
  const pwError = validatePassword(password);
  if (pwError) throw new Error(pwError);
  const salt = crypto.randomBytes(16).toString('hex');
  const res = await db().query(
    'UPDATE auth_users SET salt = $1, password_hash = $2, updated_at = now() WHERE email = $3',
    [salt, hashPassword(password, salt), normalizeEmail(email)]
  );
  if (res.rowCount === 0) throw new Error('No account exists for that email.');
}

export async function verifyCredentials(email: string, password: string): Promise<PublicAuthUser | null> {
  const rec = await findUserByEmail(email);
  if (!rec) {
    // Spend comparable time so response timing does not reveal which emails exist.
    hashPassword(String(password || ''), 'timing-equalizer');
    return null;
  }
  const candidate = Buffer.from(hashPassword(String(password || ''), rec.salt), 'hex');
  const stored = Buffer.from(rec.passwordHash, 'hex');
  if (candidate.length !== stored.length || !crypto.timingSafeEqual(candidate, stored)) return null;
  return toPublic(rec);
}

export async function getUserById(uid: string): Promise<PublicAuthUser | null> {
  const rec = await findUser('uid', String(uid));
  return rec ? toPublic(rec) : null;
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function sign(data: string): string {
  if (!signingSecret) throw new Error('Local auth is not initialised.');
  return crypto.createHmac('sha256', signingSecret).update(data).digest('base64url');
}

export function issueToken(user: PublicAuthUser): { token: string; expiresAt: string } {
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + TOKEN_TTL_SECONDS;
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({ uid: user.uid, email: user.email, name: user.displayName, iat, exp })
  );
  const token = `${header}.${payload}.${sign(`${header}.${payload}`)}`;
  return { token, expiresAt: new Date(exp * 1000).toISOString() };
}

export function verifyToken(token: string): VerifiedToken | null {
  if (!token || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const expected = Buffer.from(sign(`${parts[0]}.${parts[1]}`));
  const actual = Buffer.from(parts[2]);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      uid?: string;
      email?: string;
      name?: string;
      exp?: number;
    };
    if (!payload.uid || !payload.email || !payload.exp) return null;
    if (payload.exp * 1000 < Date.now()) return null;
    return { uid: payload.uid, email: payload.email, displayName: payload.name || '', exp: payload.exp };
  } catch {
    return null;
  }
}

export function bearerToken(header: unknown): string {
  const value = String(header || '');
  return value.startsWith('Bearer ') ? value.slice('Bearer '.length).trim() : '';
}
