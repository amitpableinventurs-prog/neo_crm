/**
 * Drop-in replacement for the subset of `firebase/auth` used by Neonage CRM, backed by the
 * local email + password accounts stored in PostgreSQL (/api/auth/*).
 */
import { apiGet, apiPost, BackendError, getStoredToken, onUnauthorized, setStoredToken } from './api';
import { resetRealtimeConnection } from './firestore';

export interface UserInfo {
  providerId: string;
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  phoneNumber: string | null;
}

export interface IdTokenResult {
  token: string;
  expirationTime: string;
  issuedAtTime: string;
  authTime: string;
  signInProvider: string | null;
  claims: Record<string, unknown>;
}

export interface User extends UserInfo {
  emailVerified: boolean;
  isAnonymous: boolean;
  tenantId: string | null;
  providerData: UserInfo[];
  getIdToken: (forceRefresh?: boolean) => Promise<string>;
  getIdTokenResult: (forceRefresh?: boolean) => Promise<IdTokenResult>;
}

export interface UserCredential {
  user: User;
  providerId: string | null;
  operationType: 'signIn';
}

interface ServerUser {
  uid: string;
  email: string;
  displayName: string;
}

type AuthListener = (user: User | null) => void;

export class Auth {
  currentUser: User | null = null;
  /** @internal */ listeners = new Set<AuthListener>();
  /** @internal */ initialized = false;
  /** @internal */ ready: Promise<void>;

  constructor() {
    this.ready = this.restore();
  }

  /** @internal */ setUser(user: User | null): void {
    this.currentUser = user;
    resetRealtimeConnection();
    for (const l of this.listeners) l(user);
  }

  private async restore(): Promise<void> {
    const token = getStoredToken();
    if (token) {
      try {
        const res = await apiGet<{ user: ServerUser; expiresAt: string }>('/api/auth/me');
        this.currentUser = buildUser(res.user, token, res.expiresAt);
      } catch (err) {
        if (err instanceof BackendError && err.status === 401) setStoredToken(null);
        this.currentUser = null;
      }
    }
    this.initialized = true;
    for (const l of this.listeners) l(this.currentUser);
  }
}

function buildUser(u: ServerUser, token: string, expiresAt: string): User {
  const info: UserInfo = {
    providerId: 'password',
    uid: u.uid,
    email: u.email,
    displayName: u.displayName || null,
    photoURL: null,
    phoneNumber: null,
  };
  return {
    ...info,
    providerId: 'local',
    emailVerified: true,
    isAnonymous: false,
    tenantId: null,
    providerData: [info],
    getIdToken: async () => getStoredToken() || token,
    getIdTokenResult: async () => ({
      token: getStoredToken() || token,
      expirationTime: expiresAt,
      issuedAtTime: new Date().toISOString(),
      authTime: new Date().toISOString(),
      signInProvider: 'password',
      claims: { email: u.email, email_verified: true },
    }),
  };
}

export function getAuth(): Auth {
  return auth;
}

export const auth = new Auth();

onUnauthorized(() => {
  if (auth.currentUser) {
    setStoredToken(null);
    auth.setUser(null);
  }
});

export function onAuthStateChanged(authInstance: Auth, callback: AuthListener): () => void {
  authInstance.listeners.add(callback);
  if (authInstance.initialized) {
    queueMicrotask(() => callback(authInstance.currentUser));
  }
  return () => {
    authInstance.listeners.delete(callback);
  };
}

async function completeSignIn(
  authInstance: Auth,
  res: { user: ServerUser; token: string; expiresAt: string }
): Promise<UserCredential> {
  setStoredToken(res.token);
  const user = buildUser(res.user, res.token, res.expiresAt);
  authInstance.setUser(user);
  return { user, providerId: null, operationType: 'signIn' };
}

export async function signInWithEmailAndPassword(
  authInstance: Auth,
  email: string,
  password: string
): Promise<UserCredential> {
  const res = await apiPost<{ user: ServerUser; token: string; expiresAt: string }>(
    '/api/auth/login',
    { email, password },
    { auth: false }
  );
  return completeSignIn(authInstance, res);
}

export async function createUserWithEmailAndPassword(
  authInstance: Auth,
  email: string,
  password: string,
  displayName?: string
): Promise<UserCredential> {
  const res = await apiPost<{ user: ServerUser; token: string; expiresAt: string }>(
    '/api/auth/register',
    { email, password, displayName: displayName || '' },
    { auth: false }
  );
  return completeSignIn(authInstance, res);
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await apiPost('/api/auth/change-password', { currentPassword, newPassword });
}

export async function signOut(authInstance: Auth): Promise<void> {
  setStoredToken(null);
  authInstance.setUser(null);
}

export async function sendPasswordResetEmail(_authInstance: Auth, _email: string): Promise<void> {
  throw new BackendError(
    'unsupported',
    'Password reset emails are not available in this self-hosted version. Ask your administrator, or run "npm run user:password -- <email> <new-password>" on the server.',
    400
  );
}

export class GoogleAuthProvider {
  readonly providerId = 'google.com';
  addScope(_scope: string): GoogleAuthProvider {
    return this;
  }
  setCustomParameters(_params: Record<string, string>): GoogleAuthProvider {
    return this;
  }
  static credentialFromResult(_result: UserCredential): { accessToken?: string } | null {
    return null;
  }
}

export async function signInWithPopup(_authInstance: Auth, _provider: GoogleAuthProvider): Promise<UserCredential> {
  throw new BackendError(
    'unsupported',
    'Google sign-in is not available in this self-hosted version. Use your email and password instead.',
    400
  );
}

/**
 * Admin action: set a new password for an employee (Client Admin: own company only; Super Admin:
 * any non-Super-Admin account). If the person has a pending invite but no login yet, the login
 * is created with this password. Returns whether a new login was created.
 */
export async function adminSetUserPassword(
  email: string,
  newPassword: string,
  displayName = ''
): Promise<{ created: boolean }> {
  const res = await apiPost<{ ok: boolean; created: boolean }>('/api/auth/admin/set-password', {
    email,
    newPassword,
    displayName,
  });
  return { created: Boolean(res.created) };
}

/** Admin helper: which of these emails already have a login. */
export async function fetchAccountStatus(emails: string[]): Promise<Record<string, boolean>> {
  if (emails.length === 0) return {};
  const res = await apiPost<{ accounts: Record<string, boolean> }>('/api/auth/admin/account-status', { emails });
  return res.accounts || {};
}
