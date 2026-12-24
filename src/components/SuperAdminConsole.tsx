import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Database,
  LogOut,
  Plus,
  ScrollText,
  Search,
  ShieldCheck,
  ShieldOff,
  Sliders,
  UserPlus,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  computeCommercialPortfolioSummary,
  computeSubscriptionAlert,
  formatCompanyCreatedDate,
  getEffectiveExpiryDate,
  INTEGRATION_OPTIONS,
  PAYMENT_STATUS_META,
  PAYMENT_STATUS_OPTIONS,
  PRIMARY_SUBSCRIPTION_STATUSES,
  SUBSCRIPTION_STATUS_META,
} from '../lib/commercialManagement';
import { isSandboxToolsEnabled } from '../lib/runtimeEnv';
import { formatCurrency, formatDateTime, ROLE_LABELS } from '../lib/validation';
import {
  assignCompanyAdminBySuperAdmin,
  assignSelfToCompanyForTesting,
  createCompanyBySuperAdmin,
  probeCrossTenantFirestoreRead,
  provisionTwoFictionalCompanies,
  subscribeAllCompanies,
  subscribePlatformAuditLogs,
  updateCompanyGovernance,
} from '../services/crmService';
import { KeyRound as KeyRoundIcon } from 'lucide-react';
import { ChangePasswordModal, SetUserPasswordModal } from './PasswordTools';
import type {
  Company,
  IntegrationProvider,
  IsolationTestResult,
  PaymentStatus,
  PlatformAuditLog,
  SubscriptionStatus,
  TenantRole,
} from '../types/crm';

export function SuperAdminConsole() {
  const {
    user,
    membership,
    company: activeMemberCompany,
    setActiveMode,
    refreshSession,
    signOutUser,
    getIdTokenHeader,
  } = useAuth();

  const [tab, setTab] = useState<'companies' | 'audit' | 'isolation'>('companies');
  const [companies, setCompanies] = useState<Company[]>([]);
  const [auditLogs, setAuditLogs] = useState<PlatformAuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [passwordTarget, setPasswordTarget] = useState<{ email: string; displayName: string } | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Commercial filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | Exclude<SubscriptionStatus, 'past_due'>>(
    'all'
  );

  // Create Company modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newIndustry, setNewIndustry] = useState('Automobile Dealership');
  const [newCity, setNewCity] = useState('Mumbai, Maharashtra');
  const [newCompanyEmail, setNewCompanyEmail] = useState('');
  const [newCompanyPhone, setNewCompanyPhone] = useState('');
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminName, setNewAdminName] = useState('');
  const [newMaxUsers, setNewMaxUsers] = useState(15);
  const [newPlanName, setNewPlanName] = useState('Growth Annual');
  const [newSubStatus, setNewSubStatus] = useState<SubscriptionStatus>('active');
  const [newStartDate, setNewStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [newExpiryDate, setNewExpiryDate] = useState('2027-03-31');
  const [newAmountInr, setNewAmountInr] = useState(24000);
  const [newPaymentStatus, setNewPaymentStatus] = useState<PaymentStatus>('paid');
  const [newIntegrations, setNewIntegrations] = useState<IntegrationProvider[]>([
    'website_capture',
  ]);

  // Edit Commercial & Subscription modal state
  const [editCompany, setEditCompany] = useState<Company | null>(null);
  const [editIndustry, setEditIndustry] = useState('');
  const [editCompanyEmail, setEditCompanyEmail] = useState('');
  const [editCompanyPhone, setEditCompanyPhone] = useState('');
  const [editAdminName, setEditAdminName] = useState('');
  const [editMaxUsers, setEditMaxUsers] = useState(15);
  const [editSubStatus, setEditSubStatus] = useState<SubscriptionStatus>('active');
  const [editPlanName, setEditPlanName] = useState('');
  const [editStartDate, setEditStartDate] = useState('');
  const [editExpiryDate, setEditExpiryDate] = useState('');
  const [editAmountInr, setEditAmountInr] = useState(0);
  const [editPaymentStatus, setEditPaymentStatus] = useState<PaymentStatus>('paid');
  const [editIntegrations, setEditIntegrations] = useState<IntegrationProvider[]>([]);
  const [editWorkforceEnabled, setEditWorkforceEnabled] = useState(true);

  // Controlled Suspend / Reactivate confirmation modal state
  const [lifecycleCompany, setLifecycleCompany] = useState<Company | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [reactivateSubStatus, setReactivateSubStatus] =
    useState<Exclude<SubscriptionStatus, 'past_due' | 'suspended' | 'expired'>>('active');

  // Assign Admin modal state
  const [assignAdminCompany, setAssignAdminCompany] = useState<Company | null>(null);
  const [assignEmail, setAssignEmail] = useState('');
  const [assignName, setAssignName] = useState('');

  // Tenant Isolation Verification state
  const [isolationResults, setIsolationResults] = useState<IsolationTestResult[]>([]);
  const [runningIsolation, setRunningIsolation] = useState(false);

  useEffect(() => {
    const unsubCompanies = subscribeAllCompanies(
      (list) => {
        setCompanies(list);
        setLoading(false);
      },
      () => setLoading(false)
    );
    const unsubLogs = subscribePlatformAuditLogs((logs) => setAuditLogs(logs));
    return () => {
      unsubCompanies();
      unsubLogs();
    };
  }, []);

  const portfolio = useMemo(() => computeCommercialPortfolioSummary(companies), [companies]);

  const filteredCompanies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return companies.filter((c) => {
      if (statusFilter !== 'all') {
        if (statusFilter === 'suspended') {
          if (c.status !== 'suspended' && c.subscriptionStatus !== 'suspended') return false;
        } else if (statusFilter === 'expiring_soon') {
          const alert = computeSubscriptionAlert(c);
          if (
            c.subscriptionStatus !== 'expiring_soon' &&
            c.subscriptionStatus !== 'past_due' &&
            alert.code !== 'expiring_soon' &&
            alert.code !== 'overdue_expiry'
          ) {
            return false;
          }
        } else if (c.subscriptionStatus !== statusFilter || c.status === 'suspended') {
          return false;
        }
      }
      if (!q) return true;
      const haystack = [
        c.name,
        c.id,
        c.industry,
        c.city,
        c.adminName,
        c.adminEmail,
        c.companyEmail,
        c.companyPhone,
        c.planName,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [companies, searchQuery, statusFilter]);

  const showMessage = (type: 'success' | 'error', text: string) => {
    setFeedback({ type, text });
  };

  const toggleIntegration = (
    current: IntegrationProvider[],
    provider: IntegrationProvider,
    setter: (next: IntegrationProvider[]) => void
  ) => {
    if (current.includes(provider)) {
      setter(current.filter((p) => p !== provider));
    } else {
      setter([...current, provider]);
    }
  };

  const handleSeedDemoCompanies = async () => {
    setBusyAction('seed');
    setFeedback(null);
    try {
      await provisionTwoFictionalCompanies();
      showMessage(
        'success',
        'Provisioned Apex Motors India (Company A) and Verdant Health Clinics (Company B) in the database.'
      );
    } catch (err) {
      showMessage('error', err instanceof Error ? err.message : 'Failed to provision test companies.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('create');
    setFeedback(null);
    try {
      const id = await createCompanyBySuperAdmin({
        name: newName,
        industry: newIndustry,
        city: newCity,
        companyEmail: newCompanyEmail || newAdminEmail,
        companyPhone: newCompanyPhone,
        adminEmail: newAdminEmail,
        adminName: newAdminName,
        maxUsers: newMaxUsers,
        planName: newPlanName,
        subscriptionStatus: newSubStatus,
        renewalDate: newExpiryDate,
        subscriptionStartDate: newStartDate,
        subscriptionExpiryDate: newExpiryDate,
        subscriptionAmountInr: newAmountInr,
        paymentStatus: newPaymentStatus,
        enabledIntegrations: newIntegrations,
      });
      setShowCreateModal(false);
      setNewName('');
      setNewCompanyEmail('');
      setNewCompanyPhone('');
      setNewAdminEmail('');
      setNewAdminName('');
      showMessage(
        'success',
        `Client company "${newName}" (${id}) created with commercial subscription record and Client Admin invitation.`
      );
    } catch (err) {
      showMessage('error', err instanceof Error ? err.message : 'Could not create company.');
    } finally {
      setBusyAction(null);
    }
  };

  const openEditModal = (company: Company) => {
    setEditCompany(company);
    setEditIndustry(company.industry);
    setEditCompanyEmail(company.companyEmail || company.adminEmail || '');
    setEditCompanyPhone(company.companyPhone || '');
    setEditAdminName(company.adminName || '');
    setEditMaxUsers(company.maxUsers);
    setEditSubStatus(
      company.subscriptionStatus === 'past_due' ? 'expiring_soon' : company.subscriptionStatus
    );
    setEditPlanName(company.planName);
    setEditStartDate(company.subscriptionStartDate || '');
    setEditExpiryDate(getEffectiveExpiryDate(company));
    setEditAmountInr(Number(company.subscriptionAmountInr || 0));
    setEditPaymentStatus(
      company.paymentStatus || (company.subscriptionStatus === 'trial' ? 'trial' : 'paid')
    );
    setEditIntegrations(
      Array.isArray(company.enabledIntegrations) ? company.enabledIntegrations : []
    );
    setEditWorkforceEnabled(company.workforceModuleEnabled !== false);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCompany) return;
    setBusyAction(`edit-${editCompany.id}`);
    setFeedback(null);
    try {
      const nextAccountStatus = editSubStatus === 'suspended' ? 'suspended' : 'active';
      await updateCompanyGovernance(editCompany.id, {
        industry: editIndustry,
        companyEmail: editCompanyEmail,
        companyPhone: editCompanyPhone,
        adminName: editAdminName,
        maxUsers: editMaxUsers,
        subscriptionStatus: editSubStatus,
        status: nextAccountStatus,
        planName: editPlanName,
        subscriptionStartDate: editStartDate,
        subscriptionExpiryDate: editExpiryDate,
        renewalDate: editExpiryDate,
        subscriptionAmountInr: editAmountInr,
        paymentStatus: editPaymentStatus,
        enabledIntegrations: editIntegrations,
        workforceModuleEnabled: editWorkforceEnabled,
      });
      setEditCompany(null);
      showMessage('success', `Updated manual commercial settings for ${editCompany.name}.`);
    } catch (err) {
      showMessage('error', err instanceof Error ? err.message : 'Failed to update company.');
    } finally {
      setBusyAction(null);
    }
  };

  const openLifecycleModal = (company: Company) => {
    setLifecycleCompany(company);
    setSuspendReason(company.suspensionReason || '');
    setReactivateSubStatus('active');
  };

  const handleConfirmLifecycle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lifecycleCompany) return;
    const isCurrentlyLocked =
      lifecycleCompany.status === 'suspended' ||
      lifecycleCompany.subscriptionStatus === 'suspended' ||
      lifecycleCompany.subscriptionStatus === 'expired';

    setBusyAction(`toggle-${lifecycleCompany.id}`);
    setFeedback(null);
    try {
      if (isCurrentlyLocked) {
        await updateCompanyGovernance(lifecycleCompany.id, {
          status: 'active',
          subscriptionStatus: reactivateSubStatus,
          suspensionReason: '',
          suspendedAt: '',
        });
        showMessage(
          'success',
          `${lifecycleCompany.name} has been reactivated (${SUBSCRIPTION_STATUS_META[reactivateSubStatus].label}). All preserved data is immediately accessible.`
        );
      } else {
        await updateCompanyGovernance(lifecycleCompany.id, {
          status: 'suspended',
          subscriptionStatus: 'suspended',
          suspensionReason: suspendReason.trim() || 'Suspended manually by Super Admin',
          suspendedAt: new Date().toISOString(),
        });
        showMessage(
          'success',
          `${lifecycleCompany.name} has been suspended. Zero client data was deleted; Client Administrators retain authorized data export access.`
        );
      }
      setLifecycleCompany(null);
    } catch (err) {
      showMessage('error', err instanceof Error ? err.message : 'Could not change company status.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleAssignAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignAdminCompany) return;
    setBusyAction(`admin-${assignAdminCompany.id}`);
    setFeedback(null);
    try {
      await assignCompanyAdminBySuperAdmin({
        companyId: assignAdminCompany.id,
        adminEmail: assignEmail,
        adminName: assignName,
      });
      await updateCompanyGovernance(assignAdminCompany.id, { adminName: assignName });
      setAssignAdminCompany(null);
      setAssignEmail('');
      setAssignName('');
      showMessage(
        'success',
        `Invited ${assignEmail} as Client Administrator for ${assignAdminCompany.name}.`
      );
    } catch (err) {
      showMessage('error', err instanceof Error ? err.message : 'Failed to assign administrator.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleEnterWorkspaceAsRole = async (company: Company, role: TenantRole) => {
    setBusyAction(`enter-${company.id}-${role}`);
    setFeedback(null);
    try {
      await assignSelfToCompanyForTesting({
        targetCompanyId: company.id,
        role,
        previousCompanyId: membership?.companyId || null,
      });
      await refreshSession('workspace');
      setActiveMode('workspace');
    } catch (err) {
      showMessage(
        'error',
        err instanceof Error ? err.message : 'Failed to switch into company workspace.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunIsolationSuite = async () => {
    setRunningIsolation(true);
    setFeedback(null);
    const results: IsolationTestResult[] = [];
    const actorLabel = membership
      ? `${user?.email || 'Super Admin'} (${ROLE_LABELS[membership.role]} @ ${membership.companyId})`
      : `${user?.email || 'Super Admin'} (Super Admin)`;

    try {
      const authHeader = await getIdTokenHeader();
      const targetCompanies = companies.slice(0, 4);

      for (const comp of targetCompanies) {
        const res = await fetch('/api/tenant/verify-isolation', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ targetCompanyId: comp.id }),
        });

        let serverBlocked = false;
        let serverDetail = '';
        let serverStatus = res.status;
        let restRulesBlocked = false;
        let restDetail = '';

        if (res.ok) {
          const data = await res.json();
          serverBlocked = !data.serverGuard.allowed;
          serverStatus = data.serverGuard.statusCode;
          serverDetail = `HTTP ${data.serverGuard.statusCode}: ${data.serverGuard.reason}`;
          restRulesBlocked = !data.firestoreRulesProbe.allowed;
          restDetail = data.firestoreRulesProbe.allowed
            ? `Allowed (${data.firestoreRulesProbe.recordsReturned} records)`
            : `Denied by database access rules (HTTP ${data.firestoreRulesProbe.httpStatus})`;
        } else {
          const text = await res.text();
          serverDetail = `Probe error HTTP ${res.status}: ${text}`;
        }

        const sdkProbe = await probeCrossTenantFirestoreRead(comp.id);
        const isOwnAssignedCompany =
          membership?.companyId === comp.id &&
          membership?.status === 'active' &&
          comp.status === 'active';

        results.push({
          checkName: `Backend API Guard -> ${comp.name} (${comp.id})`,
          actor: actorLabel,
          targetCompanyId: comp.id,
          expected: isOwnAssignedCompany ? 'ALLOW (own active tenant)' : 'DENY (403)',
          outcome: isOwnAssignedCompany
            ? !serverBlocked
              ? 'PASSED_DENIED'
              : 'FAILED_ALLOWED'
            : serverBlocked
            ? 'PASSED_DENIED'
            : 'FAILED_ALLOWED',
          httpStatus: serverStatus,
          detail: serverDetail,
        });

        const sdkAllowed = !sdkProbe.denied;
        const rulesPassed = isOwnAssignedCompany
          ? sdkAllowed
          : sdkProbe.denied && restRulesBlocked;

        results.push({
          checkName: `Database Access Rules (API) -> ${comp.name} leads`,
          actor: actorLabel,
          targetCompanyId: comp.id,
          expected: isOwnAssignedCompany ? 'ALLOW (own active tenant)' : 'DENY (permission-denied)',
          outcome: rulesPassed ? 'PASSED_DENIED' : 'FAILED_ALLOWED',
          detail: `${sdkProbe.code}: ${sdkProbe.message} | REST: ${restDetail}`,
        });
      }

      setIsolationResults(results);
    } catch (err) {
      showMessage(
        'error',
        err instanceof Error ? err.message : 'Failed to complete tenant isolation test suite.'
      );
    } finally {
      setRunningIsolation(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F5F7FA]">
      {/* Platform Governance Top Header */}
      <header className="sticky top-0 z-30 bg-[#142A48] text-white border-b border-white/10">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-white/10 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
              <Building2 className="w-5 h-5 text-[#D4AF37]" />
            </div>
            <div className="min-w-0">
              <p className="font-display text-sm font-semibold tracking-tight text-white truncate">
                Neonage CRM · Commercial & Platform Governance
              </p>
              <p className="text-[11px] text-slate-300 truncate">
                Super Admin ({user?.email}) · Manual Subscription Governance · Zero Customer Data
                Access
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {membership && activeMemberCompany && activeMemberCompany.status === 'active' && (
              <button
                type="button"
                onClick={() => setActiveMode('workspace')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#142A48] bg-[#D4AF37] rounded-lg hover:bg-[#e1be4d] transition-colors whitespace-nowrap"
              >
                <span>
                  Open<span className="hidden md:inline"> {activeMemberCompany.name}</span>
                </span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowChangePassword(true)}
              aria-label="Change Password"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:text-white bg-white/10 rounded-lg transition-colors whitespace-nowrap"
            >
              <KeyRoundIcon className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Change Password</span>
            </button>
            <button
              type="button"
              onClick={signOutUser}
              aria-label="Sign Out"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:text-white bg-white/10 rounded-lg transition-colors whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      {showChangePassword && <ChangePasswordModal onClose={() => setShowChangePassword(false)} />}
      {passwordTarget && (
        <SetUserPasswordModal
          email={passwordTarget.email}
          displayName={passwordTarget.displayName}
          onClose={() => setPasswordTarget(null)}
        />
      )}

      <main className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
        {/* Commercial Portfolio KPI Strip */}
        <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Client Companies</p>
            <p className="font-display text-2xl font-semibold text-[#142A48] font-mono-num mt-1">
              {portfolio.totalCompanies}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {portfolio.activeCount} active · {portfolio.trialCount} trial
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Expiring Soon</p>
            <p
              className={`font-display text-2xl font-semibold font-mono-num mt-1 ${
                portfolio.expiringSoonCount > 0 ? 'text-amber-700' : 'text-[#142A48]'
              }`}
            >
              {portfolio.expiringSoonCount}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Within 14d or flagged</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Expired / Suspended</p>
            <p
              className={`font-display text-2xl font-semibold font-mono-num mt-1 ${
                portfolio.expiredCount + portfolio.suspendedCount > 0
                  ? 'text-red-700'
                  : 'text-[#142A48]'
              }`}
            >
              {portfolio.expiredCount} / {portfolio.suspendedCount}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Data preserved on lock</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Active / Max Users</p>
            <p className="font-display text-2xl font-semibold text-[#142A48] font-mono-num mt-1">
              {portfolio.totalActiveUsers}
              <span className="text-sm font-normal text-slate-400">
                /{portfolio.totalSeatCapacity}
              </span>
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Across all tenants</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Aggregate Leads</p>
            <p className="font-display text-2xl font-semibold text-[#142A48] font-mono-num mt-1">
              {portfolio.totalLeads.toLocaleString('en-IN')}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Count only (PII isolated)</p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500">Tracked Subscriptions</p>
            <p className="font-display text-2xl font-semibold text-emerald-700 font-mono-num mt-1">
              {formatCurrency(portfolio.totalContractValueInr, 'INR')}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Manual commercial ledger</p>
          </div>
        </section>

        {/* Subscription Expiry & Account Alerts Panel */}
        {portfolio.alerts.length > 0 && (
          <section className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Subscription Expiry & Account Alerts ({portfolio.alerts.length})
                </span>
              </div>
              <span className="text-[11px] text-amber-800">
                Manual renewal tracking · Client data is never deleted on expiry or suspension
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
              {portfolio.alerts.map((alert) => {
                const matchedCompany = companies.find((c) => c.id === alert.companyId);
                return (
                  <div
                    key={alert.companyId}
                    className="bg-white border border-amber-200/80 rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-[#142A48] truncate">
                          {alert.companyName}
                        </span>
                        <span
                          className={`text-[11px] font-semibold shrink-0 ${
                            alert.severity === 'critical' ? 'text-red-700' : 'text-amber-700'
                          }`}
                        >
                          · {alert.label}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 truncate mt-0.5">{alert.message}</p>
                    </div>
                    {matchedCompany && (
                      <button
                        type="button"
                        onClick={() => openEditModal(matchedCompany)}
                        className="text-xs font-medium text-[#142A48] hover:underline shrink-0"
                      >
                        Manage
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Action & Tab Navigation Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-2 overflow-x-auto">
            <button
              type="button"
              onClick={() => setTab('companies')}
              className={`px-4 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                tab === 'companies'
                  ? 'bg-[#142A48] text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:text-[#142A48]'
              }`}
            >
              Client Companies ({companies.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('audit')}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                tab === 'audit'
                  ? 'bg-[#142A48] text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:text-[#142A48]'
              }`}
            >
              <ScrollText className="w-3.5 h-3.5" />
              Platform Audit Logs ({auditLogs.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('isolation')}
              className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                tab === 'isolation'
                  ? 'bg-[#142A48] text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:text-[#142A48]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Tenant Isolation Proof
            </button>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            {isSandboxToolsEnabled() && companies.length < 2 && (
              <button
                type="button"
                disabled={busyAction === 'seed'}
                onClick={handleSeedDemoCompanies}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
              >
                <Database className="w-3.5 h-3.5" />
                <span>
                  {busyAction === 'seed' ? 'Provisioning...' : 'Provision 2 Fictional Test Companies'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Client Company</span>
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`p-3.5 rounded-lg border text-xs flex items-center justify-between gap-3 ${
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss notice"
              className="text-current opacity-70 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* TAB 1: CLIENT COMPANIES COMMERCIAL MANAGEMENT */}
        {tab === 'companies' && (
          <section className="space-y-4">
            {/* Search & Subscription Status Filter Bar */}
            <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search company, industry, admin, email, phone..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg text-[#142A48] focus:outline-none focus:border-[#142A48]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: 'All' },
                    ...PRIMARY_SUBSCRIPTION_STATUSES.map((s) => ({ id: s.value, label: s.label })),
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setStatusFilter(item.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                      statusFilter === item.id
                        ? 'bg-[#142A48] text-white'
                        : 'bg-slate-100 text-slate-600 hover:text-[#142A48]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Client Companies Table */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              {loading ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  Loading client company records...
                </div>
              ) : filteredCompanies.length === 0 ? (
                <div className="p-12 text-center space-y-3">
                  <p className="font-display text-base font-semibold text-[#142A48]">
                    {companies.length === 0
                      ? 'No Client Companies Provisioned Yet'
                      : 'No Client Companies Match Your Filter'}
                  </p>
                  <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
                    {companies.length === 0
                      ? 'Click "New Client Company" to onboard your first client organization and issue an authorized Client Administrator invite.'
                      : 'Adjust the search query or subscription status filter to inspect other client accounts.'}
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-[#F8FAFC] text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-4">Company & Industry</th>
                        <th className="py-3 px-4">Administrator & Contact</th>
                        <th className="py-3 px-4 text-right">Users / Max</th>
                        <th className="py-3 px-4 text-right">Leads</th>
                        <th className="py-3 px-4">Created & Term</th>
                        <th className="py-3 px-4 text-right">Amount & Payment</th>
                        <th className="py-3 px-4">Subscription & Account</th>
                        <th className="py-3 px-4">Enabled Integrations</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-xs">
                      {filteredCompanies.map((comp) => {
                        const subMeta =
                          SUBSCRIPTION_STATUS_META[comp.subscriptionStatus] ||
                          SUBSCRIPTION_STATUS_META.active;
                        const payStatus: PaymentStatus =
                          comp.paymentStatus ||
                          (comp.subscriptionStatus === 'trial' ? 'trial' : 'paid');
                        const payMeta = PAYMENT_STATUS_META[payStatus] || PAYMENT_STATUS_META.pending;
                        const expiryDate = getEffectiveExpiryDate(comp);
                        const alert = computeSubscriptionAlert(comp);
                        const integrations = Array.isArray(comp.enabledIntegrations)
                          ? comp.enabledIntegrations
                          : [];
                        const isLocked =
                          comp.status === 'suspended' ||
                          comp.subscriptionStatus === 'suspended' ||
                          comp.subscriptionStatus === 'expired';

                        return (
                          <tr key={comp.id} className="hover:bg-slate-50/70 align-top">
                            {/* 1. Company Name & Industry */}
                            <td className="py-3.5 px-4">
                              <div className="flex items-start gap-2.5">
                                {comp.logoUrl ? (
                                  <img
                                    src={comp.logoUrl}
                                    alt={`${comp.name} emblem`}
                                    referrerPolicy="no-referrer"
                                    className="w-8 h-8 rounded-md object-cover border border-slate-200 shrink-0 mt-0.5"
                                  />
                                ) : (
                                  <div
                                    className="w-8 h-8 rounded-md flex items-center justify-center shrink-0 text-white text-xs font-semibold mt-0.5"
                                    style={{ backgroundColor: comp.brandPrimaryColor }}
                                  >
                                    {comp.name.slice(0, 2).toUpperCase()}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <p className="font-semibold text-[#142A48]">{comp.name}</p>
                                  <p className="text-[11px] text-slate-600">{comp.industry}</p>
                                  <p className="text-[11px] text-slate-400 font-mono-num">
                                    {comp.id}
                                  </p>
                                </div>
                              </div>
                            </td>

                            {/* 2. Administrator & Contact Information */}
                            <td className="py-3.5 px-4">
                              <p className="font-medium text-[#142A48]">
                                {comp.adminName || 'Client Admin'}
                              </p>
                              <p className="text-[11px] text-slate-600">{comp.adminEmail}</p>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                {comp.companyPhone || 'No phone'} · {comp.city}
                              </p>
                              {comp.companyEmail && comp.companyEmail !== comp.adminEmail && (
                                <p className="text-[11px] text-slate-400">{comp.companyEmail}</p>
                              )}
                            </td>

                            {/* 3. Active Users / Maximum Users */}
                            <td className="py-3.5 px-4 text-right font-mono-num whitespace-nowrap">
                              <span className="font-semibold text-[#142A48]">
                                {comp.activeUserCount}
                              </span>
                              <span className="text-slate-400"> / {comp.maxUsers}</span>
                            </td>

                            {/* 4. Number of Leads */}
                            <td className="py-3.5 px-4 text-right font-mono-num font-semibold text-[#142A48] whitespace-nowrap">
                              {(comp.leadCount || 0).toLocaleString('en-IN')}
                            </td>

                            {/* 5. Account Creation Date, Subscription Start & Expiry */}
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <p className="text-[11px] text-slate-500">
                                Created:{' '}
                                <span className="font-mono-num text-slate-700">
                                  {formatCompanyCreatedDate(comp.createdAt)}
                                </span>
                              </p>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                Start:{' '}
                                <span className="font-mono-num text-slate-700">
                                  {comp.subscriptionStartDate || '—'}
                                </span>
                              </p>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                Expiry:{' '}
                                <span
                                  className={`font-mono-num font-medium ${
                                    alert.severity === 'critical'
                                      ? 'text-red-700'
                                      : alert.severity === 'warning'
                                      ? 'text-amber-700'
                                      : 'text-[#142A48]'
                                  }`}
                                >
                                  {expiryDate || '—'}
                                </span>
                              </p>
                            </td>

                            {/* 6. Subscription Amount & Payment Status */}
                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                              <p className="font-mono-num font-semibold text-[#142A48]">
                                {formatCurrency(Number(comp.subscriptionAmountInr || 0), 'INR')}
                              </p>
                              <p className="text-[11px] text-slate-500">{comp.planName}</p>
                              <p className={`text-[11px] font-semibold mt-0.5 ${payMeta.textClass}`}>
                                Payment: {payMeta.label}
                              </p>
                            </td>

                            {/* 7. Subscription Status & Account Status */}
                            <td className="py-3.5 px-4 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`w-2 h-2 rounded-full shrink-0 ${subMeta.dotClass}`}
                                />
                                <span className={`font-semibold ${subMeta.textClass}`}>
                                  {subMeta.label}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-500 mt-0.5">
                                Account:{' '}
                                <span
                                  className={
                                    comp.status === 'active'
                                      ? 'text-emerald-700 font-medium'
                                      : 'text-red-700 font-medium'
                                  }
                                >
                                  {comp.status === 'active' ? 'Active' : 'Suspended'}
                                </span>
                              </p>
                              {alert.severity !== 'none' && (
                                <p
                                  className={`text-[11px] mt-0.5 font-medium ${
                                    alert.severity === 'critical'
                                      ? 'text-red-700'
                                      : 'text-amber-700'
                                  }`}
                                >
                                  {alert.label}
                                </p>
                              )}
                            </td>

                            {/* 8. Enabled Integrations */}
                            <td className="py-3.5 px-4">
                              {integrations.length === 0 ? (
                                <span className="text-[11px] text-slate-400">None enabled</span>
                              ) : (
                                <div className="space-y-0.5 text-[11px] text-slate-700">
                                  {integrations.map((intId) => {
                                    const label =
                                      INTEGRATION_OPTIONS.find((i) => i.id === intId)?.shortLabel ||
                                      intId;
                                    return (
                                      <p key={intId} className="whitespace-nowrap">
                                        · {label}
                                      </p>
                                    );
                                  })}
                                </div>
                              )}
                            </td>

                            {/* 9. Actions */}
                            <td className="py-3.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex flex-col items-end gap-1.5">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => openEditModal(comp)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#142A48] bg-slate-100 hover:bg-slate-200 rounded-md"
                                  >
                                    <Sliders className="w-3 h-3" />
                                    Edit
                                  </button>
                                  {comp.adminEmail && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setPasswordTarget({ email: comp.adminEmail, displayName: comp.adminName || comp.adminEmail })
                                      }
                                      title={`Set a new login password for ${comp.adminEmail}`}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                                    >
                                      <KeyRoundIcon className="w-3 h-3" />
                                      Password
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAssignAdminCompany(comp);
                                      setAssignEmail(comp.adminEmail);
                                      setAssignName(comp.adminName || '');
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                                  >
                                    <UserPlus className="w-3 h-3" />
                                    Admin
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyAction === `toggle-${comp.id}`}
                                    onClick={() => openLifecycleModal(comp)}
                                    className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md ${
                                      isLocked
                                        ? 'text-emerald-800 bg-emerald-50 hover:bg-emerald-100'
                                        : 'text-red-700 bg-red-50 hover:bg-red-100'
                                    }`}
                                  >
                                    {isLocked ? (
                                      <>
                                        <CheckCircle2 className="w-3 h-3" />
                                        Reactivate
                                      </>
                                    ) : (
                                      <>
                                        <ShieldOff className="w-3 h-3" />
                                        Suspend
                                      </>
                                    )}
                                  </button>
                                </div>

                                {isSandboxToolsEnabled() && !isLocked && (
                                  <div className="inline-flex items-center gap-1 text-[11px]">
                                    <span className="text-slate-400">QA as:</span>
                                    {(['client_admin', 'sales_manager', 'sales_executive'] as TenantRole[]).map(
                                      (roleKey) => (
                                        <button
                                          key={roleKey}
                                          type="button"
                                          disabled={busyAction === `enter-${comp.id}-${roleKey}`}
                                          onClick={() => handleEnterWorkspaceAsRole(comp, roleKey)}
                                          className="text-[#142A48] hover:underline font-medium px-1"
                                          title={`Assign yourself as ${ROLE_LABELS[roleKey]} in ${comp.name}`}
                                        >
                                          {roleKey === 'client_admin'
                                            ? 'Admin'
                                            : roleKey === 'sales_manager'
                                            ? 'Mgr'
                                            : 'Exec'}
                                        </button>
                                      )
                                    )}
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        )}

        {/* TAB 2: IMMUTABLE PLATFORM AUDIT LOGS */}
        {tab === 'audit' && (
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="font-display text-sm font-semibold text-[#142A48]">
                Platform Governance Audit Log
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Append-only record of company provisioning, manual commercial updates, suspensions,
                reactivations, and admin assignments.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-[#F8FAFC] text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <th className="py-3 px-5">Action</th>
                    <th className="py-3 px-4">Target</th>
                    <th className="py-3 px-4">Summary</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-5 text-right">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        No audit entries recorded yet.
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="py-3 px-5 font-mono-num font-medium text-[#142A48] whitespace-nowrap">
                          {log.action}
                        </td>
                        <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                          {log.targetType} · {log.targetId}
                        </td>
                        <td className="py-3 px-4 text-slate-700">{log.summary}</td>
                        <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                          {log.actorEmail}
                        </td>
                        <td className="py-3 px-5 text-right text-slate-500 font-mono-num whitespace-nowrap">
                          {formatDateTime(log.createdAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* TAB 3: TENANT ISOLATION PROOF */}
        {tab === 'isolation' && (
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <h2 className="font-display text-base font-semibold text-[#142A48]">
                  Live Multi-Tenant Isolation & Privacy Verification
                </h2>
                <p className="text-xs text-slate-600 mt-1 max-w-2xl leading-relaxed">
                  Executes live cross-tenant read probes against both the Express server token guard
                  and the database access rules to prove Super Admin cannot read customer PII
                  and tenants remain strictly isolated.
                </p>
              </div>
              <button
                type="button"
                disabled={runningIsolation || companies.length === 0}
                onClick={handleRunIsolationSuite}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] disabled:opacity-60 whitespace-nowrap"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>{runningIsolation ? 'Running Live Probes...' : 'Run Isolation Suite'}</span>
              </button>
            </div>

            {isolationResults.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">
                Click &ldquo;Run Isolation Suite&rdquo; to verify tenant isolation across all
                provisioned companies.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-[#F8FAFC] text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="py-2.5 px-4">Verification Check</th>
                      <th className="py-2.5 px-4">Expected</th>
                      <th className="py-2.5 px-4">Actual</th>
                      <th className="py-2.5 px-4">Result</th>
                      <th className="py-2.5 px-4">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {isolationResults.map((r, i) => (
                      <tr key={i}>
                        <td className="py-2.5 px-4 font-medium text-[#142A48]">{r.checkName}</td>
                        <td className="py-2.5 px-4 font-mono-num">{r.expected}</td>
                        <td className="py-2.5 px-4 font-mono-num">
                          {r.outcome === 'PASSED_DENIED' ? 'VERIFIED' : r.outcome}
                        </td>
                        <td
                          className={`py-2.5 px-4 font-semibold ${
                            r.outcome === 'PASSED_DENIED' ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {r.outcome === 'PASSED_DENIED' ? 'PASS' : 'FAIL'}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">{r.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>

      {/* =====================================================================
          MODAL 1: CREATE CLIENT COMPANY (MANUAL COMMERCIAL ONBOARDING)
      ===================================================================== */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full p-6 my-8 shadow-xl">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-200">
              <div>
                <h3 className="font-display text-base font-semibold text-[#142A48]">
                  Provision New Client Company
                </h3>
                <p className="text-xs text-slate-500">
                  Manual commercial onboarding · No automated billing gateway attached
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateCompany} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Company Name *
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g., Horizon Auto Group"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Industry *
                  </label>
                  <input
                    type="text"
                    required
                    value={newIndustry}
                    onChange={(e) => setNewIndustry(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">City *</label>
                  <input
                    type="text"
                    required
                    value={newCity}
                    onChange={(e) => setNewCity(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Company Contact Phone
                  </label>
                  <input
                    type="text"
                    value={newCompanyPhone}
                    onChange={(e) => setNewCompanyPhone(e.target.value)}
                    placeholder="+91 98200 12345"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Client Administrator Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newAdminName}
                    onChange={(e) => setNewAdminName(e.target.value)}
                    placeholder="Full name"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Client Administrator Email *
                  </label>
                  <input
                    type="email"
                    required
                    value={newAdminEmail}
                    onChange={(e) => setNewAdminEmail(e.target.value)}
                    placeholder="admin@company.in"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Company Billing / Contact Email
                  </label>
                  <input
                    type="email"
                    value={newCompanyEmail}
                    onChange={(e) => setNewCompanyEmail(e.target.value)}
                    placeholder="accounts@company.in"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Plan Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={newPlanName}
                    onChange={(e) => setNewPlanName(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subscription Start Date
                  </label>
                  <input
                    type="date"
                    value={newStartDate}
                    onChange={(e) => setNewStartDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subscription Expiry Date *
                  </label>
                  <input
                    type="date"
                    required
                    value={newExpiryDate}
                    onChange={(e) => setNewExpiryDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subscription Amount (INR)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000000}
                    value={newAmountInr}
                    onChange={(e) => setNewAmountInr(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Payment Status
                  </label>
                  <select
                    value={newPaymentStatus}
                    onChange={(e) => setNewPaymentStatus(e.target.value as PaymentStatus)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    {PAYMENT_STATUS_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subscription Status
                  </label>
                  <select
                    value={newSubStatus}
                    onChange={(e) => setNewSubStatus(e.target.value as SubscriptionStatus)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    {PRIMARY_SUBSCRIPTION_STATUSES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Maximum Users
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={newMaxUsers}
                    onChange={(e) => setNewMaxUsers(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono-num"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Enabled Integrations
                </label>
                <div className="flex flex-wrap gap-3">
                  {INTEGRATION_OPTIONS.map((opt) => (
                    <label
                      key={opt.id}
                      className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={newIntegrations.includes(opt.id)}
                        onChange={() =>
                          toggleIntegration(newIntegrations, opt.id, setNewIntegrations)
                        }
                        className="rounded border-slate-300"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === 'create'}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] disabled:opacity-60"
                >
                  {busyAction === 'create' ? 'Creating...' : 'Create Client Company'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL 2: MANUAL COMMERCIAL & SUBSCRIPTION EDITOR
      ===================================================================== */}
      {editCompany && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-xl border border-slate-200 max-w-2xl w-full p-6 my-8 shadow-xl">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-200">
              <div>
                <h3 className="font-display text-base font-semibold text-[#142A48]">
                  Commercial Account Management — {editCompany.name}
                </h3>
                <p className="text-xs text-slate-500">
                  Manual Super Admin update · Tenant ID: {editCompany.id}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditCompany(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Industry</label>
                  <input
                    type="text"
                    required
                    value={editIndustry}
                    onChange={(e) => setEditIndustry(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Administrator Name
                  </label>
                  <input
                    type="text"
                    value={editAdminName}
                    onChange={(e) => setEditAdminName(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Company Contact Email
                  </label>
                  <input
                    type="email"
                    value={editCompanyEmail}
                    onChange={(e) => setEditCompanyEmail(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Company Contact Phone
                  </label>
                  <input
                    type="text"
                    value={editCompanyPhone}
                    onChange={(e) => setEditCompanyPhone(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Plan Name</label>
                  <input
                    type="text"
                    required
                    value={editPlanName}
                    onChange={(e) => setEditPlanName(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subscription Status
                  </label>
                  <select
                    value={editSubStatus}
                    onChange={(e) => setEditSubStatus(e.target.value as SubscriptionStatus)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    {PRIMARY_SUBSCRIPTION_STATUSES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subscription Start Date
                  </label>
                  <input
                    type="date"
                    value={editStartDate}
                    onChange={(e) => setEditStartDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subscription Expiry Date
                  </label>
                  <input
                    type="date"
                    value={editExpiryDate}
                    onChange={(e) => setEditExpiryDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Subscription Amount (INR)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100000000}
                    value={editAmountInr}
                    onChange={(e) => setEditAmountInr(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Payment Status
                  </label>
                  <select
                    value={editPaymentStatus}
                    onChange={(e) => setEditPaymentStatus(e.target.value as PaymentStatus)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    {PAYMENT_STATUS_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Maximum Users
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={editMaxUsers}
                    onChange={(e) => setEditMaxUsers(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono-num"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Enabled Integrations
                </label>
                <div className="flex flex-wrap gap-3">
                  {INTEGRATION_OPTIONS.map((opt) => (
                    <label
                      key={opt.id}
                      className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={editIntegrations.includes(opt.id)}
                        onChange={() =>
                          toggleIntegration(editIntegrations, opt.id, setEditIntegrations)
                        }
                        className="rounded border-slate-300"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200">
                <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editWorkforceEnabled}
                    onChange={(e) => setEditWorkforceEnabled(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    <strong className="text-[#142A48]">
                      Enable Employee Attendance, Workforce &amp; Field Sales Module
                    </strong>
                    <span className="block text-[11px] text-slate-500 mt-0.5">
                      Controls module availability only. Super Admin accounts have zero Firestore
                      read access to tenant attendance, location coordinates, or customer meeting
                      records.
                    </span>
                  </span>
                </label>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                Commercial subscriptions are maintained manually by Neonage Solutions Pvt. Ltd.
                Setting status to <strong>Expired</strong> or <strong>Suspended</strong> pauses
                workspace edits while preserving all client data and maintaining authorized Client
                Administrator CSV export access.
              </div>

              <div className="pt-3 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditCompany(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === `edit-${editCompany.id}`}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] disabled:opacity-60"
                >
                  {busyAction === `edit-${editCompany.id}` ? 'Saving...' : 'Save Commercial Details'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL 3: CONTROLLED SUSPEND / REACTIVATE WITH DATA PRESERVATION GUARANTEE
      ===================================================================== */}
      {lifecycleCompany && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6 shadow-xl">
            {(() => {
              const isCurrentlyLocked =
                lifecycleCompany.status === 'suspended' ||
                lifecycleCompany.subscriptionStatus === 'suspended' ||
                lifecycleCompany.subscriptionStatus === 'expired';
              return (
                <>
                  <div className="flex items-center justify-between mb-3 pb-3 border-b border-slate-200">
                    <h3 className="font-display text-base font-semibold text-[#142A48]">
                      {isCurrentlyLocked
                        ? `Reactivate ${lifecycleCompany.name}`
                        : `Suspend ${lifecycleCompany.name}`}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setLifecycleCompany(null)}
                      className="text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  <form onSubmit={handleConfirmLifecycle} className="space-y-4">
                    {isCurrentlyLocked ? (
                      <>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          Reactivating restores full workspace access for all active employees of{' '}
                          <span className="font-semibold text-[#142A48]">
                            {lifecycleCompany.name}
                          </span>
                          . All preserved leads, follow-ups, and team settings remain intact.
                        </p>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Restored Subscription Status
                          </label>
                          <select
                            value={reactivateSubStatus}
                            onChange={(e) =>
                              setReactivateSubStatus(
                                e.target.value as Exclude<
                                  SubscriptionStatus,
                                  'past_due' | 'suspended' | 'expired'
                                >
                              )
                            }
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                          >
                            <option value="active">Active</option>
                            <option value="trial">Trial</option>
                            <option value="expiring_soon">Expiring Soon</option>
                          </select>
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="text-xs text-slate-600 leading-relaxed">
                          Suspending pauses operational CRM writes for{' '}
                          <span className="font-semibold text-[#142A48]">
                            {lifecycleCompany.name}
                          </span>
                          .
                        </p>
                        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 leading-relaxed">
                          <strong>Data Preservation Guarantee:</strong> No customer leads,
                          follow-ups, or history are ever deleted. Verified Client Administrators of{' '}
                          {lifecycleCompany.name} continue to have authorized CSV data export access
                          while the account is suspended.
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Suspension Reason (Audit Log)
                          </label>
                          <input
                            type="text"
                            maxLength={250}
                            value={suspendReason}
                            onChange={(e) => setSuspendReason(e.target.value)}
                            placeholder="e.g., Pending manual annual renewal payment"
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                          />
                        </div>
                      </>
                    )}

                    <div className="pt-3 border-t border-slate-200 flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setLifecycleCompany(null)}
                        className="px-4 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={busyAction === `toggle-${lifecycleCompany.id}`}
                        className={`px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-60 ${
                          isCurrentlyLocked
                            ? 'bg-emerald-700 hover:bg-emerald-800'
                            : 'bg-red-700 hover:bg-red-800'
                        }`}
                      >
                        {busyAction === `toggle-${lifecycleCompany.id}`
                          ? 'Updating...'
                          : isCurrentlyLocked
                          ? 'Confirm Reactivation'
                          : 'Confirm Suspension'}
                      </button>
                    </div>
                  </form>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL 4: ASSIGN CLIENT ADMINISTRATOR
      ===================================================================== */}
      {assignAdminCompany && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 max-w-md w-full p-6 shadow-xl">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-slate-200">
              <h3 className="font-display text-base font-semibold text-[#142A48]">
                Assign Client Admin — {assignAdminCompany.name}
              </h3>
              <button
                type="button"
                onClick={() => setAssignAdminCompany(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAssignAdmin} className="space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Administrator Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={assignName}
                  onChange={(e) => setAssignName(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Administrator Email *
                </label>
                <input
                  type="email"
                  required
                  value={assignEmail}
                  onChange={(e) => setAssignEmail(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div className="pt-3 border-t border-slate-200 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAssignAdminCompany(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 bg-slate-100 rounded-lg hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === `admin-${assignAdminCompany.id}`}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c3960] disabled:opacity-60"
                >
                  {busyAction === `admin-${assignAdminCompany.id}`
                    ? 'Sending Invite...'
                    : 'Send Admin Invite'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
