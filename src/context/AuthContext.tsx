import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  sendPasswordResetEmail,
  changePassword,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type User,
} from '../lib/db/auth';
import { doc, getDoc } from '../lib/db/firestore';
import { auth, db, googleProvider } from '../lib/firebase';
import { clearGoogleSheetsAccessToken } from '../lib/googleSheets';
import {
  base64ToSafeBlobUrl,
  DEFAULT_BRAND_ACCENT,
  DEFAULT_BRAND_PRIMARY,
} from '../lib/validation';
import {
  claimCompanyInvite,
  ensureBootstrappedSuperAdminRecord,
  ensureClientAdminMemberDoc,
  findPendingInvitesForEmail,
  subscribeBrandingAssets,
  subscribeCompanyDoc,
} from '../services/crmService';
import { recordAuthActivityEvent } from '../services/workforceService';
import type {
  BrandingAssets,
  Company,
  CompanyInvite,
  ServerSessionResponse,
  UserMembership,
} from '../types/crm';

export type ActiveConsoleMode = 'super_admin' | 'workspace';

const BOOTSTRAP_SUPER_ADMIN_EMAILS = new Set([
  'amit.port@gmail.com',
  'amitdasdn1@gmail.com',
  'pable.amit74@gmail.com',
]);

interface AuthContextValue {
  user: User | null;
  authReady: boolean;
  sessionLoading: boolean;
  isSuperAdmin: boolean;
  membership: UserMembership | null;
  company: Company | null;
  brandingAssets: BrandingAssets | null;
  resolvedLogoUrl: string;
  resolvedFaviconUrl: string;
  pendingInvites: CompanyInvite[];
  serverVerifiedAt: string | null;
  activeMode: ActiveConsoleMode;
  setActiveMode: (mode: ActiveConsoleMode) => void;
  signInWithGoogle: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<void>;
  signUpWithEmail: (email: string, password: string, displayName: string) => Promise<void>;
  changeMyPassword: (currentPassword: string, newPassword: string) => Promise<void>;
  sendRecoveryEmail: (email: string) => Promise<void>;
  signOutUser: () => Promise<void>;
  acceptInvite: (invite: CompanyInvite) => Promise<void>;
  refreshSession: (preferredMode?: ActiveConsoleMode) => Promise<void>;
  getIdTokenHeader: () => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function applyDocumentFavicon(href: string): void {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!href) {
    if (link) link.remove();
    return;
  }
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.href = href;
}

async function resolveSessionDirectFromFirestore(
  firebaseUser: User
): Promise<ServerSessionResponse> {
  const email = (firebaseUser.email || '').trim().toLowerCase();
  const isBootstrappedSuperAdmin =
    Boolean(firebaseUser.emailVerified) && BOOTSTRAP_SUPER_ADMIN_EMAILS.has(email);

  let isPlatformAdmin = isBootstrappedSuperAdmin;
  if (!isPlatformAdmin && firebaseUser.emailVerified) {
    try {
      const adminSnap = await getDoc(doc(db, 'platformAdmins', firebaseUser.uid));
      if (adminSnap.exists() && adminSnap.data()?.active === true) {
        isPlatformAdmin = true;
      }
    } catch {
      // Non-blocking fallback check
    }
  }

  let resolvedMembership: UserMembership | null = null;
  try {
    const memSnap = await getDoc(doc(db, 'userMemberships', firebaseUser.uid));
    if (memSnap.exists()) {
      resolvedMembership = memSnap.data() as UserMembership;
    }
  } catch {
    resolvedMembership = null;
  }

  let resolvedCompany: Company | null = null;
  if (resolvedMembership?.companyId) {
    try {
      const compSnap = await getDoc(doc(db, 'companies', resolvedMembership.companyId));
      if (compSnap.exists()) {
        resolvedCompany = compSnap.data() as Company;
      }
    } catch {
      resolvedCompany = null;
    }
  }

  return {
    authenticated: true,
    uid: firebaseUser.uid,
    email,
    emailVerified: Boolean(firebaseUser.emailVerified),
    isSuperAdmin: isPlatformAdmin,
    membership: resolvedMembership,
    company: resolvedCompany,
    verifiedAt: new Date().toISOString(),
  };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [membership, setMembership] = useState<UserMembership | null>(null);
  const [company, setCompany] = useState<Company | null>(null);
  const [brandingAssets, setBrandingAssets] = useState<BrandingAssets | null>(null);
  const [fallbackLogoBlobUrl, setFallbackLogoBlobUrl] = useState<string>('');
  const [fallbackFaviconBlobUrl, setFallbackFaviconBlobUrl] = useState<string>('');
  const [pendingInvites, setPendingInvites] = useState<CompanyInvite[]>([]);
  const [serverVerifiedAt, setServerVerifiedAt] = useState<string | null>(null);
  const [activeMode, setActiveMode] = useState<ActiveConsoleMode>('super_admin');
  const popupInFlightRef = useRef(false);

  const getIdTokenHeader = useCallback(async (): Promise<string> => {
    const current = auth.currentUser;
    if (!current) throw new Error('Not signed in.');
    const token = await current.getIdToken();
    return `Bearer ${token}`;
  }, []);

  const hydrateSessionFromServer = useCallback(
    async (firebaseUser: User, preferredMode?: ActiveConsoleMode) => {
      setSessionLoading(true);
      try {
        let data: ServerSessionResponse | null = null;

        try {
          const token = await firebaseUser.getIdToken(false);
          const res = await fetch('/api/session', {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: 'application/json',
            },
          });
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            data = (await res.json()) as ServerSessionResponse;
          }
        } catch {
          // Gracefully fall back to direct Firestore hydration when /api/session is unavailable
          // or when browser IndexedDB auth refresh transiently times out.
        }

        if (!data) {
          data = await resolveSessionDirectFromFirestore(firebaseUser);
        }

        const normalizedEmail = (firebaseUser.email || data.email || '').trim().toLowerCase();
        const effectiveSuperAdmin =
          Boolean(data.isSuperAdmin) ||
          (Boolean(firebaseUser.emailVerified) &&
            BOOTSTRAP_SUPER_ADMIN_EMAILS.has(normalizedEmail));

        // If user has no active membership yet, check for pending invitations for their verified email
        let pendingForUser: CompanyInvite[] = [];
        if (
          (!data.membership || data.membership.status !== 'active') &&
          normalizedEmail &&
          firebaseUser.emailVerified
        ) {
          pendingForUser = await findPendingInvitesForEmail(normalizedEmail).catch(() => []);
          // Seamlessly auto-activate when a newly invited teammate signs in with a single pending invite
          if (pendingForUser.length === 1 && !effectiveSuperAdmin) {
            try {
              await claimCompanyInvite(pendingForUser[0]);
              data = await resolveSessionDirectFromFirestore(firebaseUser);
              pendingForUser = [];
            } catch (claimErr) {
              console.warn('Automatic invite activation deferred to manual accept gate:', claimErr);
            }
          }
        }

        setIsSuperAdmin(effectiveSuperAdmin);
        setMembership(data.membership);
        setCompany(data.company);
        setServerVerifiedAt(data.verifiedAt || new Date().toISOString());
        setPendingInvites(pendingForUser);

        if (
          data.membership?.status === 'active' &&
          data.membership.role === 'client_admin' &&
          data.company &&
          data.company.status === 'active'
        ) {
          void ensureClientAdminMemberDoc(data.company.id, data.membership);
        }

        if (
          data.membership?.status === 'active' &&
          data.company &&
          data.company.status === 'active' &&
          data.company.workforceModuleEnabled !== false
        ) {
          const tokenResult = await firebaseUser.getIdTokenResult().catch(() => null);
          const sessionKey = `neonage_auth_logged_${firebaseUser.uid}_${data.membership.companyId}`;
          if (typeof sessionStorage !== 'undefined' && !sessionStorage.getItem(sessionKey)) {
            sessionStorage.setItem(sessionKey, '1');
            void recordAuthActivityEvent({
              companyId: data.membership.companyId,
              employeeUid: firebaseUser.uid,
              employeeName:
                data.membership.displayName || firebaseUser.displayName || normalizedEmail,
              timezone: data.company.timezone || 'Asia/Kolkata',
              eventType: 'crm_login',
              sessionStatus: 'active',
              sessionExpiresAtIso: tokenResult?.expirationTime || '',
            });
          }
        }

        if (effectiveSuperAdmin && firebaseUser.emailVerified) {
          void ensureBootstrappedSuperAdminRecord().catch((persistErr) => {
            console.warn('Platform admin record sync deferred:', persistErr);
          });
        }

        if (preferredMode) {
          setActiveMode(preferredMode);
        } else if (
          data.membership &&
          data.membership.status === 'active' &&
          !effectiveSuperAdmin
        ) {
          setActiveMode('workspace');
        } else if (effectiveSuperAdmin) {
          setActiveMode((prev) =>
            prev === 'workspace' && data.membership?.status === 'active'
              ? 'workspace'
              : 'super_admin'
          );
        } else {
          setActiveMode('workspace');
        }
      } catch (err) {
        console.warn('Session verification fallback error:', err);
        const normalizedEmail = (firebaseUser.email || '').trim().toLowerCase();
        const fallbackSuperAdmin =
          Boolean(firebaseUser.emailVerified) &&
          BOOTSTRAP_SUPER_ADMIN_EMAILS.has(normalizedEmail);
        setIsSuperAdmin(fallbackSuperAdmin);
        setMembership(null);
        setCompany(null);
      } finally {
        setSessionLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        await hydrateSessionFromServer(firebaseUser);
      } else {
        clearGoogleSheetsAccessToken();
        setIsSuperAdmin(false);
        setMembership(null);
        setCompany(null);
        setBrandingAssets(null);
        setPendingInvites([]);
        setServerVerifiedAt(null);
      }
      setAuthReady(true);
    });
    return () => unsub();
  }, [hydrateSessionFromServer]);

  // Keep active company branding & tenant assets live-synced from Firestore
  useEffect(() => {
    if (!authReady || !user || !membership?.companyId) {
      setBrandingAssets(null);
      return;
    }
    const unsubCompany = subscribeCompanyDoc(membership.companyId, (liveCompany) => {
      if (liveCompany) {
        setCompany(liveCompany);
      }
    });
    const unsubAssets = subscribeBrandingAssets(membership.companyId, setBrandingAssets);
    return () => {
      unsubCompany();
      unsubAssets();
    };
  }, [authReady, user, membership?.companyId]);

  // Convert tenant fallback resized bytes to safe Blob URLs (with cleanup)
  useEffect(() => {
    const nextLogo = brandingAssets?.logoBase64
      ? base64ToSafeBlobUrl(brandingAssets.logoBase64, brandingAssets.logoMime) || ''
      : '';
    setFallbackLogoBlobUrl(nextLogo);
    return () => {
      if (nextLogo) URL.revokeObjectURL(nextLogo);
    };
  }, [brandingAssets?.logoBase64, brandingAssets?.logoMime]);

  useEffect(() => {
    const nextFav = brandingAssets?.faviconBase64
      ? base64ToSafeBlobUrl(brandingAssets.faviconBase64, brandingAssets.faviconMime) || ''
      : '';
    setFallbackFaviconBlobUrl(nextFav);
    return () => {
      if (nextFav) URL.revokeObjectURL(nextFav);
    };
  }, [brandingAssets?.faviconBase64, brandingAssets?.faviconMime]);

  const resolvedLogoUrl = company?.logoUrl || fallbackLogoBlobUrl || '';
  const resolvedFaviconUrl =
    company?.faviconUrl || fallbackFaviconBlobUrl || resolvedLogoUrl || '';

  // Dynamically apply client company white-label CSS variables, page title, and favicon
  useEffect(() => {
    const root = document.documentElement;
    if (activeMode === 'workspace' && company) {
      root.style.setProperty('--brand-primary', company.brandPrimaryColor || DEFAULT_BRAND_PRIMARY);
      root.style.setProperty('--brand-accent', company.brandAccentColor || DEFAULT_BRAND_ACCENT);
      document.title = `${company.name} — Sales CRM`;
      applyDocumentFavicon(resolvedFaviconUrl);
    } else if (user) {
      root.style.setProperty('--brand-primary', DEFAULT_BRAND_PRIMARY);
      root.style.setProperty('--brand-accent', DEFAULT_BRAND_ACCENT);
      document.title = 'Neonage CRM — Platform Console';
      applyDocumentFavicon('');
    }
  }, [activeMode, company, resolvedFaviconUrl, user]);

  const signInWithGoogle = useCallback(async () => {
    if (popupInFlightRef.current) return;
    popupInFlightRef.current = true;
    try {
      await signInWithPopup(auth, googleProvider);
    } finally {
      popupInFlightRef.current = false;
    }
  }, []);

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    await signInWithEmailAndPassword(auth, email.trim(), password);
  }, []);

  const signUpWithEmail = useCallback(
    async (email: string, password: string, displayName: string) => {
      await createUserWithEmailAndPassword(auth, email.trim(), password, displayName.trim());
    },
    []
  );

  const changeMyPassword = useCallback(async (currentPassword: string, newPassword: string) => {
    await changePassword(currentPassword, newPassword);
  }, []);

  const sendRecoveryEmail = useCallback(async (email: string) => {
    await sendPasswordResetEmail(auth, email.trim());
  }, []);

  const signOutUser = useCallback(async () => {
    if (
      user &&
      membership?.status === 'active' &&
      company &&
      company.status === 'active' &&
      company.workforceModuleEnabled !== false
    ) {
      await recordAuthActivityEvent({
        companyId: membership.companyId,
        employeeUid: user.uid,
        employeeName: membership.displayName || user.displayName || user.email || 'Employee',
        timezone: company.timezone || 'Asia/Kolkata',
        eventType: 'crm_logout',
        sessionStatus: 'logged_out',
      });
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(`neonage_auth_logged_${user.uid}_${membership.companyId}`);
      }
    }
    clearGoogleSheetsAccessToken();
    await signOut(auth);
  }, [user, membership, company]);

  const acceptInvite = useCallback(
    async (invite: CompanyInvite) => {
      await claimCompanyInvite(invite);
      if (auth.currentUser) {
        await hydrateSessionFromServer(auth.currentUser, 'workspace');
      }
    },
    [hydrateSessionFromServer]
  );

  const refreshSession = useCallback(
    async (preferredMode?: ActiveConsoleMode) => {
      if (auth.currentUser) {
        await hydrateSessionFromServer(auth.currentUser, preferredMode);
      }
    },
    [hydrateSessionFromServer]
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        authReady,
        sessionLoading,
        isSuperAdmin,
        membership,
        company,
        brandingAssets,
        resolvedLogoUrl,
        resolvedFaviconUrl,
        pendingInvites,
        serverVerifiedAt,
        activeMode,
        setActiveMode,
        signInWithGoogle,
        signInWithEmail,
        signUpWithEmail,
        changeMyPassword,
        sendRecoveryEmail,
        signOutUser,
        acceptInvite,
        refreshSession,
        getIdTokenHeader,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
