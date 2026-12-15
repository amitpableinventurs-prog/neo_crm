import React, { useEffect, useState } from 'react';
import {
  Building2,
  Download,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  ShieldCheck,
  ArrowRight,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getEffectiveExpiryDate, isWorkspaceLocked } from '../lib/commercialManagement';
import { sanitizeReportCsvCell } from '../lib/reportingEngine';
import {
  base64ToSafeBlobUrl,
  DEFAULT_BRAND_ACCENT,
  DEFAULT_BRAND_PRIMARY,
  LOGIN_BACKDROP_URL,
  ROLE_LABELS,
} from '../lib/validation';
import {
  fetchCompanyFollowUpsOnce,
  fetchCompanyLeadsOnce,
  fetchPublicBranding,
} from '../services/crmService';
import type { CompanyInvite, PublicBranding } from '../types/crm';

function setLoginFavicon(href: string): void {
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

export function AuthScreen() {
  const { signInWithEmail, signUpWithEmail } = useAuth();
  const [authTab, setAuthTab] = useState<'signup' | 'email' | 'reset'>('email');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // Company-specific white-label login state (loaded via ?company=<companyId>)
  const [requestedCompanyId, setRequestedCompanyId] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return new URLSearchParams(window.location.search).get('company')?.trim() || '';
  });
  const [companyBrand, setCompanyBrand] = useState<PublicBranding | null>(null);
  const [brandLogoBlob, setBrandLogoBlob] = useState<string>('');
  const [brandFaviconBlob, setBrandFaviconBlob] = useState<string>('');

  useEffect(() => {
    let active = true;
    if (!requestedCompanyId) {
      setCompanyBrand(null);
      return;
    }
    fetchPublicBranding(requestedCompanyId).then((brand) => {
      if (active) setCompanyBrand(brand);
    });
    return () => {
      active = false;
    };
  }, [requestedCompanyId]);

  useEffect(() => {
    const nextLogo = companyBrand?.logoBase64
      ? base64ToSafeBlobUrl(companyBrand.logoBase64, companyBrand.logoMime || 'image/png') || ''
      : '';
    setBrandLogoBlob(nextLogo);
    return () => {
      if (nextLogo) URL.revokeObjectURL(nextLogo);
    };
  }, [companyBrand?.logoBase64, companyBrand?.logoMime]);

  useEffect(() => {
    const nextFav = companyBrand?.faviconBase64
      ? base64ToSafeBlobUrl(companyBrand.faviconBase64, companyBrand.faviconMime || 'image/png') || ''
      : '';
    setBrandFaviconBlob(nextFav);
    return () => {
      if (nextFav) URL.revokeObjectURL(nextFav);
    };
  }, [companyBrand?.faviconBase64, companyBrand?.faviconMime]);

  const primaryColor = companyBrand?.brandPrimaryColor || DEFAULT_BRAND_PRIMARY;
  const accentColor = companyBrand?.brandAccentColor || DEFAULT_BRAND_ACCENT;
  const displayBrandName = companyBrand?.name || 'Neonage CRM';
  const resolvedBrandLogo = companyBrand?.logoUrl || brandLogoBlob || '';
  const resolvedBrandFavicon = companyBrand?.faviconUrl || brandFaviconBlob || resolvedBrandLogo;

  useEffect(() => {
    if (companyBrand) {
      document.title = `Sign In — ${companyBrand.name}`;
      setLoginFavicon(resolvedBrandFavicon);
    } else {
      document.title = 'Neonage CRM — Sign In';
      setLoginFavicon('');
    }
  }, [companyBrand, resolvedBrandFavicon]);

  const handleClearCompanyPortal = () => {
    setRequestedCompanyId('');
    setCompanyBrand(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('company');
      window.history.replaceState({}, '', url.toString());
    }
  };

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);
    if (password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await signUpWithEmail(email, password, displayName);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create the account.');
    } finally {
      setBusy(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      await signInWithEmail(email, password);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign-in failed.';
      setErrorMsg(msg);
    } finally {
      setBusy(false);
    }
  };


  return (
    <div className="min-h-screen bg-[#F5F7FA] grid lg:grid-cols-12 items-stretch">
      {/* Left Brand Architecture Panel */}
      <div
        className="relative hidden lg:flex lg:col-span-7 flex-col justify-between p-12 text-white overflow-hidden"
        style={{ backgroundColor: primaryColor }}
      >
        <img
          src={LOGIN_BACKDROP_URL}
          alt="Contemporary Indian corporate architecture at dusk"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-30"
        />
        <div
          className="absolute inset-0"
          style={{
            background: `linear-gradient(to top, ${primaryColor}, ${primaryColor}CC, ${primaryColor}A6)`,
          }}
        />

        <div className="relative z-10 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {resolvedBrandLogo ? (
              <img
                src={resolvedBrandLogo}
                alt={`${displayBrandName} logo`}
                referrerPolicy="no-referrer"
                className="w-10 h-10 rounded-lg object-cover border border-white/20 bg-white"
              />
            ) : (
              <div
                className="w-10 h-10 rounded-lg bg-white/10 border flex items-center justify-center"
                style={{ borderColor: `${accentColor}66` }}
              >
                <Building2 className="w-5 h-5" style={{ color: accentColor }} />
              </div>
            )}
            <span className="font-display text-lg font-semibold tracking-tight text-white">
              {displayBrandName}
            </span>
          </div>

          {companyBrand && (
            <button
              type="button"
              onClick={handleClearCompanyPortal}
              className="text-xs text-slate-200 hover:text-white underline"
            >
              Switch to Platform Login
            </button>
          )}
        </div>

        <div className="relative z-10 max-w-xl">
          <p className="text-xs font-medium tracking-wide mb-3" style={{ color: accentColor }}>
            {companyBrand
              ? `${companyBrand.name} · Dedicated Sales Workspace`
              : 'Neonage Solutions Pvt. Ltd. · Multi-Tenant Sales Platform'}
          </p>
          <h1 className="font-display text-4xl font-semibold leading-tight text-white text-balance mb-5">
            {companyBrand
              ? `Welcome to ${companyBrand.name}'s sales & lead execution portal.`
              : 'White-label sales execution built for growing Indian enterprises.'}
          </h1>
          <p className="text-sm text-slate-200 leading-relaxed max-w-lg">
            {companyBrand
              ? 'Sign in with your verified company account to manage assigned leads, schedule follow-ups, and track pipeline conversions inside your isolated workspace.'
              : 'Independent tenant workspaces, role-scoped lead pipelines, verifiable server-side authentication, and custom company branding from one reliable cloud deployment.'}
          </p>

          <div className="mt-10 pt-8 border-t border-white/15 grid grid-cols-3 gap-6 text-xs">
            <div>
              <p className="font-semibold text-white mb-1">Tenant Isolation</p>
              <p className="text-slate-300 leading-relaxed">
                Strict company-scoped server access rules and signed session checks.
              </p>
            </div>
            <div>
              <p className="font-semibold text-white mb-1">Four-Tier RBAC</p>
              <p className="text-slate-300 leading-relaxed">
                Super Admin, Client Admin, Sales Manager, and Sales Executive controls.
              </p>
            </div>
            <div>
              <p className="font-semibold text-white mb-1">White-Label Ready</p>
              <p className="text-slate-300 leading-relaxed">
                Custom logo, favicon, brand palette, and tailored sales stages per company.
              </p>
            </div>
          </div>
        </div>

        <div className="relative z-10 text-xs text-slate-300 flex items-center gap-3">
          {companyBrand ? (
            <>
              <span>Tenant Portal: {companyBrand.companyId}</span>
              <span aria-hidden="true">·</span>
              <span>Powered by Neonage CRM</span>
            </>
          ) : (
            <>
              <span>Automobile Dealerships</span>
              <span aria-hidden="true">·</span>
              <span>Clinics</span>
              <span aria-hidden="true">·</span>
              <span>Agencies</span>
              <span aria-hidden="true">·</span>
              <span>B2B Sales Teams</span>
            </>
          )}
        </div>
      </div>

      {/* Right Authentication Panel */}
      <div className="lg:col-span-5 flex items-center justify-center p-6 sm:p-10 bg-white">
        <div className="w-full max-w-md">
          <div className="lg:hidden flex items-center justify-between gap-2.5 mb-8">
            <div className="flex items-center gap-2.5">
              {resolvedBrandLogo ? (
                <img
                  src={resolvedBrandLogo}
                  alt={`${displayBrandName} logo`}
                  referrerPolicy="no-referrer"
                  className="w-9 h-9 rounded-lg object-cover border border-slate-200 bg-white"
                />
              ) : (
                <div
                  className="w-9 h-9 rounded-lg flex items-center justify-center"
                  style={{ backgroundColor: primaryColor }}
                >
                  <Building2 className="w-4 h-4" style={{ color: accentColor }} />
                </div>
              )}
              <span
                className="font-display text-lg font-semibold"
                style={{ color: primaryColor }}
              >
                {displayBrandName}
              </span>
            </div>
            {companyBrand && (
              <button
                type="button"
                onClick={handleClearCompanyPortal}
                className="text-xs text-slate-500 underline"
              >
                Default Login
              </button>
            )}
          </div>

          <h2 className="font-display text-2xl font-semibold mb-2" style={{ color: primaryColor }}>
            {companyBrand ? `Sign in to ${companyBrand.name}` : 'Sign in to your workspace'}
          </h2>
          <p className="text-sm text-slate-600 mb-7">
            Access is restricted to authorized administrators and invited company employees.
          </p>

          {/* Segmented Auth Method Selector */}
          <div className="flex items-center gap-1 p-1 bg-[#F5F7FA] border border-slate-200 rounded-lg mb-6">
            <button
              type="button"
              onClick={() => {
                setAuthTab('email');
                setErrorMsg(null);
                setInfoMsg(null);
              }}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                authTab === 'email'
                  ? 'bg-white text-[#142A48] shadow-xs'
                  : 'text-slate-600 hover:text-[#142A48]'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthTab('signup');
                setErrorMsg(null);
                setInfoMsg(null);
              }}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                authTab === 'signup'
                  ? 'bg-white text-[#142A48] shadow-xs'
                  : 'text-slate-600 hover:text-[#142A48]'
              }`}
            >
              Create Account
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthTab('reset');
                setErrorMsg(null);
                setInfoMsg(null);
              }}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                authTab === 'reset'
                  ? 'bg-white text-[#142A48] shadow-xs'
                  : 'text-slate-600 hover:text-[#142A48]'
              }`}
            >
              Recovery
            </button>
          </div>

          {errorMsg && (
            <div className="mb-5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 leading-relaxed">
              {errorMsg}
            </div>
          )}

          {infoMsg && (
            <div className="mb-5 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 leading-relaxed">
              {infoMsg}
            </div>
          )}

          {authTab === 'signup' && (
            <form onSubmit={handleSignUp} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Full Name</label>
                <div className="relative">
                  <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Your name"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Work Email</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.in"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Confirm Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat the password"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-4 text-sm font-medium text-white rounded-lg hover:opacity-95 disabled:opacity-60 transition-opacity"
                style={{ backgroundColor: primaryColor }}
              >
                {busy ? 'Creating account...' : 'Create Account'}
              </button>
              <p className="text-xs text-slate-500 leading-relaxed">
                Use the same email your company administrator invited. Your workspace opens
                automatically once the invite is matched.
              </p>
            </form>
          )}

          {authTab === 'email' && (
            <form onSubmit={handleEmailLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Work Email
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@company.in"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#142A48]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full py-2.5 px-4 text-sm font-medium text-white rounded-lg hover:opacity-95 disabled:opacity-60 transition-opacity"
                style={{ backgroundColor: primaryColor }}
              >
                {busy ? 'Signing in...' : 'Sign In'}
              </button>
              <p className="text-xs text-slate-500 leading-relaxed">
                New here? Use the Create Account tab with the email your administrator invited.
              </p>
            </form>
          )}

          {authTab === 'reset' && (
            <div className="space-y-3 text-xs text-slate-600 leading-relaxed">
              <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 flex gap-2.5">
                <KeyRound className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                <span>
                  Password reset emails are not sent in this self-hosted build. Ask your company
                  administrator to reset your password, or run this on the server:
                </span>
              </div>
              <code className="block p-3 rounded-lg bg-slate-900 text-slate-100 font-mono text-[11px] break-all">
                npm run user:password -- you@company.in NewPassword123
              </code>
            </div>
          )}

          <div className="mt-8 pt-6 border-t border-slate-200 text-xs text-slate-500 flex items-center justify-between">
            <span>{companyBrand ? companyBrand.name : 'Neonage Solutions Pvt. Ltd.'}</span>
            <span>Self-Hosted PostgreSQL Workspace</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function UnauthorizedOrInviteGate() {
  const {
    user,
    pendingInvites,
    acceptInvite,
    signOutUser,
    company,
    membership,
    getIdTokenHeader,
  } = useAuth();
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportingKind, setExportingKind] = useState<'leads' | 'followups' | null>(null);

  const handleClaim = async (invite: CompanyInvite) => {
    setClaimingId(invite.inviteId);
    setErrorMsg(null);
    try {
      await acceptInvite(invite);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to activate invitation.');
    } finally {
      setClaimingId(null);
    }
  };

  const lockedWorkspace = isWorkspaceLocked(company);
  const isExpiredSubscription =
    company?.subscriptionStatus === 'expired' && company?.status !== 'suspended';
  const isInactiveMember = membership && membership.status === 'inactive';
  const canClientAdminExport =
    lockedWorkspace &&
    Boolean(company) &&
    membership?.status === 'active' &&
    membership?.role === 'client_admin' &&
    membership?.companyId === company?.id;

  const triggerDownload = (filename: string, csvContent: string) => {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExportPreservedLeads = async () => {
    if (!company || !membership) return;
    setExportingKind('leads');
    setErrorMsg(null);
    setExportStatus(null);
    const dateStamp = new Date().toISOString().slice(0, 10);

    try {
      // Prefer server-verified export endpoint (authorized for Client Admin even when locked)
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/tenant/export-leads?preset=all_permitted&includeArchived=true', {
        headers: { Authorization: authHeader },
      });
      if (res.ok) {
        const csvText = await res.text();
        triggerDownload(`${company.id}_preserved_leads_${dateStamp}.csv`, csvText);
        setExportStatus('Downloaded authorized backup of all company leads (CSV).');
        return;
      }

      // Fallback: Read-only Firestore fetch allowed by isCompanyAdminReadOnlyExport rule
      const leads = await fetchCompanyLeadsOnce(company.id, 'client_admin', membership.uid, 2000);
      const cols = [
        'Lead ID',
        'Customer Name',
        'Mobile Number',
        'Alternative Mobile',
        'Email',
        'City',
        'Product/Service',
        'Lead Source',
        'Campaign',
        'Assigned Executive',
        'Temperature',
        'Sales Stage',
        'Status',
        'Expected Value',
        'Converted Value',
        'Next Follow-up',
        'Lost Reason',
        'Notes',
      ];
      const rows = leads.map((l) =>
        [
          l.id,
          l.fullName,
          l.phone,
          l.alternatePhone || '',
          l.email,
          l.city || '',
          l.productInterest || '',
          l.source,
          l.campaignName || '',
          l.assignedToName,
          l.lead_temperature || l.temperature,
          l.stage,
          l.status,
          l.expectedDealValue ?? l.dealValueInr ?? 0,
          l.convertedDealValue ?? 0,
          l.nextFollowUpAt || '',
          l.lostReason || '',
          l.notesSummary || '',
        ]
          .map(sanitizeReportCsvCell)
          .join(',')
      );
      const csv = `\uFEFF${[cols.map(sanitizeReportCsvCell).join(','), ...rows].join('\r\n')}`;
      triggerDownload(`${company.id}_preserved_leads_${dateStamp}.csv`, csv);
      setExportStatus(`Downloaded ${leads.length} preserved lead record(s) (CSV).`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to export company leads right now.'
      );
    } finally {
      setExportingKind(null);
    }
  };

  const handleExportPreservedFollowUps = async () => {
    if (!company || !membership) return;
    setExportingKind('followups');
    setErrorMsg(null);
    setExportStatus(null);
    const dateStamp = new Date().toISOString().slice(0, 10);

    try {
      const tasks = await fetchCompanyFollowUpsOnce(company.id, 'client_admin', membership.uid, 2000);
      const cols = [
        'Task ID',
        'Lead ID',
        'Customer Name',
        'Assigned Executive',
        'Follow-up Date/Time',
        'Type',
        'Priority',
        'Status',
        'Notes',
      ];
      const rows = tasks.map((t) =>
        [
          t.id,
          t.leadId,
          t.leadName,
          t.assignedToName,
          t.dueAt,
          t.type,
          t.priority,
          t.status,
          t.note,
        ]
          .map(sanitizeReportCsvCell)
          .join(',')
      );
      const csv = `\uFEFF${[cols.map(sanitizeReportCsvCell).join(','), ...rows].join('\r\n')}`;
      triggerDownload(`${company.id}_preserved_followups_${dateStamp}.csv`, csv);
      setExportStatus(`Downloaded ${tasks.length} preserved follow-up task(s) (CSV).`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to export company follow-ups right now.'
      );
    } finally {
      setExportingKind(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center p-6">
      <div className="max-w-lg w-full bg-white border border-slate-200 rounded-xl p-8">
        <div className="flex items-center justify-between mb-6 pb-5 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#142A48] flex items-center justify-center">
              <Building2 className="w-4 h-4 text-[#D4AF37]" />
            </div>
            <span className="font-display font-semibold text-[#142A48]">
              {company?.name || 'Neonage CRM'}
            </span>
          </div>
          <button
            type="button"
            onClick={signOutUser}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-[#142A48] whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>

        {lockedWorkspace && company ? (
          <div className="space-y-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-[#142A48] mb-2">
                {isExpiredSubscription ? 'Subscription Expired' : 'Workspace Suspended'}
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed">
                {isExpiredSubscription ? (
                  <>
                    The subscription for{' '}
                    <span className="font-medium text-[#142A48]">{company.name}</span> ended
                    {getEffectiveExpiryDate(company)
                      ? ` on ${getEffectiveExpiryDate(company)}`
                      : ''}
                    . Operational CRM editing is paused until renewed with Neonage Solutions.
                  </>
                ) : (
                  <>
                    The workspace for{' '}
                    <span className="font-medium text-[#142A48]">{company.name}</span> is currently
                    suspended by the platform administrator.
                  </>
                )}
              </p>
              {company.suspensionReason && (
                <p className="text-xs text-slate-500 mt-2">
                  Administrator note: {company.suspensionReason}
                </p>
              )}
            </div>

            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">
              <strong>Your Data Is Preserved:</strong> Neonage CRM never deletes company leads,
              follow-ups, or historical records when a subscription expires or an account is
              suspended.
            </div>

            {errorMsg && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                {errorMsg}
              </div>
            )}

            {exportStatus && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                {exportStatus}
              </div>
            )}

            {canClientAdminExport ? (
              <div className="pt-2 border-t border-slate-200 space-y-2.5">
                <p className="text-xs font-semibold text-[#142A48]">
                  Authorized Client Administrator Data Export
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  As an authorized Client Administrator, you retain read-only export access to
                  download complete CSV backups of your company records at any time.
                </p>
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={exportingKind !== null}
                    onClick={handleExportPreservedLeads}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] disabled:opacity-60"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {exportingKind === 'leads'
                        ? 'Exporting Leads...'
                        : 'Download Leads Backup (CSV)'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={exportingKind !== null}
                    onClick={handleExportPreservedFollowUps}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {exportingKind === 'followups'
                        ? 'Exporting Follow-ups...'
                        : 'Download Follow-ups (CSV)'}
                    </span>
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                Contact your Client Administrator ({company.adminEmail}) or Neonage Solutions
                support to renew or request an authorized data export.
              </p>
            )}
          </div>
        ) : isInactiveMember ? (
          <div>
            <h2 className="font-display text-xl font-semibold text-[#142A48] mb-2">
              Account Deactivated
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed mb-4">
              Your employee membership ({user?.email}) has been deactivated by your Client
              Administrator. Reach out to your company admin to reactivate access.
            </p>
          </div>
        ) : pendingInvites.length > 0 ? (
          <div>
            <h2 className="font-display text-xl font-semibold text-[#142A48] mb-2">
              Pending Workspace Invitation
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed mb-6">
              You have been invited to join an organization on Neonage CRM. Accept your authorized
              role below to activate your workspace.
            </p>
            {errorMsg && (
              <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                {errorMsg}
              </div>
            )}
            <div className="space-y-3">
              {pendingInvites.map((invite) => (
                <div
                  key={invite.inviteId}
                  className="p-4 border border-slate-200 rounded-lg bg-[#F5F7FA] flex items-center justify-between gap-4"
                >
                  <div>
                    <p className="text-sm font-semibold text-[#142A48]">
                      {invite.companyName || invite.companyId}
                    </p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      {ROLE_LABELS[invite.role]}
                      {invite.teamName ? ` · ${invite.teamName}` : ''}
                      {' · '}
                      {invite.email}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={claimingId === invite.inviteId}
                    onClick={() => handleClaim(invite)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1b365c] disabled:opacity-60 whitespace-nowrap"
                  >
                    <span>{claimingId === invite.inviteId ? 'Activating...' : 'Accept & Enter'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div>
            <h2 className="font-display text-xl font-semibold text-[#142A48] mb-2">
              Access Restricted to Authorized Users
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed mb-4">
              Signed in as <span className="font-medium text-[#142A48]">{user?.email}</span>, but
              no active company membership or pending invitation was found.
            </p>
            <p className="text-xs text-slate-500 leading-relaxed">
              Neonage CRM does not permit self-assigned company or administrator privileges. Ask
              your Client Administrator or Neonage Super Admin to send an invitation to your email.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
