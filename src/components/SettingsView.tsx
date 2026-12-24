import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Copy,
  Database,
  Download,
  Globe,
  Info,
  Plus,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  buildCompanyBackupSnapshot,
  findRetentionExpiredLeads,
  normalizeRetentionPolicy,
} from '../lib/backupRestore';
import {
  DEFAULT_PIPELINE_STAGES,
  formatDateTime,
  SUPPORTED_CURRENCIES,
  SUPPORTED_TIMEZONES,
} from '../lib/validation';
import {
  DEFAULT_FOLLOW_UP_AUTOMATION,
  getCompanyAutomationIntervals,
} from '../lib/pipelineAutomation';
import {
  deleteLeadByAdmin,
  logCompanyBackupExport,
  probeCrossTenantFirestoreRead,
  updateCompanyRetentionPolicy,
  updateCompanySettings,
  uploadOrStoreBrandImage,
} from '../services/crmService';
import type {
  Company,
  CompanyAuditLog,
  CompanyMember,
  CurrencyCode,
  FollowUp,
  Lead,
  TenantRole,
} from '../types/crm';
import { MetaAdsIntegrationPanel } from './MetaAdsIntegrationPanel';
import { GoogleAdsIntegrationPanel } from './GoogleAdsIntegrationPanel';
import { WebsiteCaptureIntegrationPanel } from './WebsiteCaptureIntegrationPanel';
import { GoogleSheetsIntegrationPanel } from './GoogleSheetsIntegrationPanel';

interface SettingsViewProps {
  company: Company;
  role: TenantRole;
  currentUserName: string;
  members: CompanyMember[];
  leads: Lead[];
  followUps: FollowUp[];
  auditLogs: CompanyAuditLog[];
  onDataMutated?: () => void;
  onInspectLead?: (leadId: string) => void;
}

const BRAND_PRESETS = [
  { name: 'Neonage Executive Navy', primary: '#142A48', accent: '#D4AF37' },
  { name: 'Verdant Clinical Slate', primary: '#143D36', accent: '#C9A227' },
  { name: 'Deccan Charcoal & Amber', primary: '#1E293B', accent: '#D97706' },
  { name: 'Royal Indigo & Brass', primary: '#1E1B4B', accent: '#CA8A04' },
];

export function SettingsView({
  company,
  role,
  currentUserName,
  members,
  leads,
  followUps,
  auditLogs,
  onDataMutated,
  onInspectLead,
}: SettingsViewProps) {
  const { user, getIdTokenHeader, resolvedLogoUrl, resolvedFaviconUrl } = useAuth();
  const isAdmin = role === 'client_admin';
  const [activeSettingsTab, setActiveSettingsTab] = useState<
    'branding' | 'meta_ads' | 'google_ads' | 'website_capture' | 'google_sheets'
  >('branding');

  const [name, setName] = useState(company.name);
  const [industry, setIndustry] = useState(company.industry);
  const [city, setCity] = useState(company.city);
  const [companyEmail, setCompanyEmail] = useState(company.companyEmail || '');
  const [companyPhone, setCompanyPhone] = useState(company.companyPhone || '');
  const [timezone, setTimezone] = useState(company.timezone || 'Asia/Kolkata');
  const [currency, setCurrency] = useState<CurrencyCode>(company.currency || 'INR');
  const [logoUrl, setLogoUrl] = useState(company.logoUrl);
  const [faviconUrl, setFaviconUrl] = useState(company.faviconUrl || '');
  const [brandPrimaryColor, setBrandPrimaryColor] = useState(company.brandPrimaryColor);
  const [brandAccentColor, setBrandAccentColor] = useState(company.brandAccentColor);
  const [stages, setStages] = useState<string[]>(company.pipelineStages);
  const [newStage, setNewStage] = useState('');
  const initialIntervals = getCompanyAutomationIntervals(company);
  const [hotFollowUpHours, setHotFollowUpHours] = useState<number>(
    initialIntervals.hotFollowUpHours
  );
  const [warmFollowUpDays, setWarmFollowUpDays] = useState<number>(
    initialIntervals.warmFollowUpDays
  );
  const [coldFollowUpDays, setColdFollowUpDays] = useState<number>(
    initialIntervals.coldFollowUpDays
  );

  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingFavicon, setUploadingFavicon] = useState(false);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [copiedLoginUrl, setCopiedLoginUrl] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Data Privacy, Retention & Backup state (Client Admin only)
  const initialRetention = normalizeRetentionPolicy(company);
  const [dataRetentionDays, setDataRetentionDays] = useState<number>(
    initialRetention.dataRetentionDays
  );
  const [archivedLeadRetentionDays, setArchivedLeadRetentionDays] = useState<number>(
    initialRetention.archivedLeadRetentionDays
  );
  const [savingRetention, setSavingRetention] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [eraseLeadId, setEraseLeadId] = useState('');
  const [eraseConfirmText, setEraseConfirmText] = useState('');
  const [erasingLead, setErasingLead] = useState(false);

  // Tenant isolation self-test
  const [probeTarget, setProbeTarget] = useState('');
  const [probing, setProbing] = useState(false);
  const [probeSummary, setProbeSummary] = useState<string | null>(null);

  useEffect(() => {
    setName(company.name);
    setIndustry(company.industry);
    setCity(company.city);
    setCompanyEmail(company.companyEmail || '');
    setCompanyPhone(company.companyPhone || '');
    setTimezone(company.timezone || 'Asia/Kolkata');
    setCurrency(company.currency || 'INR');
    setLogoUrl(company.logoUrl);
    setFaviconUrl(company.faviconUrl || '');
    setBrandPrimaryColor(company.brandPrimaryColor);
    setBrandAccentColor(company.brandAccentColor);
    setStages(company.pipelineStages);
    const nextIntervals = getCompanyAutomationIntervals(company);
    setHotFollowUpHours(nextIntervals.hotFollowUpHours);
    setWarmFollowUpDays(nextIntervals.warmFollowUpDays);
    setColdFollowUpDays(nextIntervals.coldFollowUpDays);
    const nextRetention = normalizeRetentionPolicy(company);
    setDataRetentionDays(nextRetention.dataRetentionDays);
    setArchivedLeadRetentionDays(nextRetention.archivedLeadRetentionDays);
  }, [company]);

  const retentionReview = useMemo(
    () =>
      findRetentionExpiredLeads(leads, {
        dataRetentionDays,
        archivedLeadRetentionDays,
      }),
    [leads, dataRetentionDays, archivedLeadRetentionDays]
  );

  const handleSaveRetentionPolicy = async () => {
    if (!isAdmin) return;
    setSavingRetention(true);
    setFeedback(null);
    try {
      await updateCompanyRetentionPolicy(company.id, {
        dataRetentionDays,
        archivedLeadRetentionDays,
      });
      setFeedback({
        type: 'success',
        text: 'Workspace data retention policy saved and recorded in the administrative audit log.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not update retention policy.',
      });
    } finally {
      setSavingRetention(false);
    }
  };

  const handleDownloadTenantBackup = async () => {
    if (!isAdmin) return;
    setExportingBackup(true);
    setFeedback(null);
    try {
      const snapshot = buildCompanyBackupSnapshot({
        company,
        members,
        leads,
        followUps,
        exportedByEmail: user?.email || company.adminEmail,
      });
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${company.id}_backup_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      await logCompanyBackupExport(company.id, snapshot.counts);
      setFeedback({
        type: 'success',
        text: `Downloaded checksum-verified backup (${snapshot.counts.leads} leads, ${snapshot.counts.followUps} follow-ups). No OAuth tokens or webhook secrets are included.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to generate tenant backup.',
      });
    } finally {
      setExportingBackup(false);
    }
  };

  const handleEraseCustomerData = async () => {
    if (!isAdmin || !eraseLeadId || eraseConfirmText.trim().toUpperCase() !== 'ERASE') return;
    setErasingLead(true);
    setFeedback(null);
    try {
      const res = await deleteLeadByAdmin(company.id, eraseLeadId, company.leadCount);
      setEraseLeadId('');
      setEraseConfirmText('');
      onDataMutated?.();
      setFeedback({
        type: 'success',
        text: `Permanently erased customer record ${eraseLeadId}, ${res.deletedFollowUps} follow-up(s), and ${res.deletedInteractions} interaction(s).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not erase customer record.',
      });
    } finally {
      setErasingLead(false);
    }
  };

  const companyLoginUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?company=${encodeURIComponent(company.id)}`
      : `/?company=${encodeURIComponent(company.id)}`;

  const handleCopyLoginUrl = async () => {
    try {
      await navigator.clipboard.writeText(companyLoginUrl);
      setCopiedLoginUrl(true);
      setTimeout(() => setCopiedLoginUrl(false), 2000);
    } catch {
      setFeedback({ type: 'error', text: 'Could not copy login URL to clipboard.' });
    }
  };

  const handleAssetUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'logo' | 'favicon'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !isAdmin) return;

    if (kind === 'logo') setUploadingLogo(true);
    else setUploadingFavicon(true);
    setFeedback(null);

    try {
      const result = await uploadOrStoreBrandImage(company.id, file, kind, {
        name,
        logoUrl,
        faviconUrl,
        brandPrimaryColor,
        brandAccentColor,
      });

      if (result.storageMode === 'firebase_storage') {
        if (kind === 'logo') setLogoUrl(result.url);
        else setFaviconUrl(result.url);
        setStorageNotice(null);
      } else {
        // Fallback saved in tenant-scoped Firestore brandingAssets; clear URL so live Blob renders
        if (kind === 'logo') setLogoUrl('');
        else setFaviconUrl('');
        if (result.notice) setStorageNotice(result.notice);
      }

      const kb = (result.byteSize / 1024).toFixed(1);
      setFeedback({
        type: 'success',
        text: `${kind === 'logo' ? 'Company logo' : 'Favicon'} verified, resized to ${result.width}×${result.height}px (${kb} KB), and applied to ${company.name}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : `Could not process ${kind} image.`,
      });
    } finally {
      if (kind === 'logo') setUploadingLogo(false);
      else setUploadingFavicon(false);
    }
  };

  const handleAddStage = () => {
    const trimmed = newStage.trim();
    if (!trimmed || stages.length >= 12) return;
    if (stages.some((s) => s.toLowerCase() === trimmed.toLowerCase())) return;
    setStages([...stages, trimmed]);
    setNewStage('');
  };

  const handleRemoveStage = (index: number) => {
    if (stages.length <= 2) return;
    setStages(stages.filter((_, i) => i !== index));
  };

  const handleMoveStage = (index: number, direction: -1 | 1) => {
    const nextIdx = index + direction;
    if (nextIdx < 0 || nextIdx >= stages.length) return;
    const copy = [...stages];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    setStages(copy);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSaving(true);
    setFeedback(null);
    try {
      await updateCompanySettings(
        company.id,
        {
          name,
          industry,
          city,
          companyEmail,
          companyPhone,
          timezone,
          currency,
          logoUrl,
          faviconUrl,
          brandPrimaryColor,
          brandAccentColor,
          pipelineStages: stages,
          hotFollowUpHours,
          warmFollowUpDays,
          coldFollowUpDays,
        },
        {
          clearLogo: Boolean(logoUrl.trim()),
          clearFavicon: Boolean(faviconUrl.trim()),
        }
      );
      setFeedback({
        type: 'success',
        text: 'White-label profile, branding, regional settings, pipeline stages, and follow-up automation intervals saved.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save workspace settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRunCrossTenantProbe = async () => {
    setProbing(true);
    setProbeSummary(null);
    try {
      const fsResult = await probeCrossTenantFirestoreRead(probeTarget);
      const authHeader = await getIdTokenHeader();
      const apiRes = await fetch('/api/tenant/verify-isolation', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ targetCompanyId: probeTarget }),
      });
      const apiJson = (await apiRes.json()) as {
        serverGuard?: { allowed: boolean; statusCode: number; reason: string };
        firestoreRulesProbe?: { allowed: boolean; httpStatus: number };
      };

      const allBlocked =
        fsResult.denied &&
        apiJson.serverGuard?.allowed === false &&
        apiJson.firestoreRulesProbe?.allowed === false;

      setProbeSummary(
        allBlocked
          ? `PASS — Both database access rules (${fsResult.code}) and Express Server Guard (HTTP ${apiJson.serverGuard?.statusCode}) denied access from ${company.id} to ${probeTarget}.`
          : `ALERT — Probe against ${probeTarget} did not deny all layers. Review membership assignment.`
      );
    } catch (err) {
      setProbeSummary(err instanceof Error ? err.message : 'Isolation probe failed.');
    } finally {
      setProbing(false);
    }
  };

  const previewLogo = logoUrl.trim() || resolvedLogoUrl;
  const previewFavicon = faviconUrl.trim() || resolvedFaviconUrl;

  return (
    <div className={`space-y-6 ${activeSettingsTab !== 'branding' ? 'max-w-5xl' : 'max-w-4xl'}`}>
      {/* Settings Sub-Navigation (Company & Branding | Integrations > Meta Ads / Google Ads / Website Forms) */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 pt-3 flex items-center gap-2 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveSettingsTab('branding')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeSettingsTab === 'branding'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Company Profile &amp; Branding
        </button>
        <button
          type="button"
          onClick={() => setActiveSettingsTab('meta_ads')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeSettingsTab === 'meta_ads'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Integrations &rsaquo; Meta Ads
        </button>
        <button
          type="button"
          onClick={() => setActiveSettingsTab('google_ads')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeSettingsTab === 'google_ads'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Integrations &rsaquo; Google Ads
        </button>
        <button
          type="button"
          onClick={() => setActiveSettingsTab('website_capture')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeSettingsTab === 'website_capture'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Integrations &rsaquo; Website Forms
        </button>
        <button
          type="button"
          onClick={() => setActiveSettingsTab('google_sheets')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeSettingsTab === 'google_sheets'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Integrations &rsaquo; Google Sheets
        </button>
      </div>

      {activeSettingsTab === 'meta_ads' ? (
        <MetaAdsIntegrationPanel
          company={company}
          role={role}
          currentUserName={currentUserName}
          members={members}
          leads={leads}
          followUps={followUps}
          onDataMutated={onDataMutated}
          onInspectLead={onInspectLead}
        />
      ) : activeSettingsTab === 'google_ads' ? (
        <GoogleAdsIntegrationPanel
          company={company}
          role={role}
          currentUserName={currentUserName}
          members={members}
          leads={leads}
          followUps={followUps}
          onDataMutated={onDataMutated}
          onInspectLead={onInspectLead}
        />
      ) : activeSettingsTab === 'website_capture' ? (
        <WebsiteCaptureIntegrationPanel
          company={company}
          role={role}
          currentUserName={currentUserName}
          members={members}
          leads={leads}
          followUps={followUps}
          onDataMutated={onDataMutated}
          onInspectLead={onInspectLead}
        />
      ) : activeSettingsTab === 'google_sheets' ? (
        <GoogleSheetsIntegrationPanel
          company={company}
          role={role}
          currentUserName={currentUserName}
          members={members}
          leads={leads}
          onDataMutated={onDataMutated}
        />
      ) : (
        <>
          {feedback && (
            <div
              className={`p-3.5 rounded-lg border text-xs flex items-center justify-between gap-4 ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <span>{feedback.text}</span>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* White-Label Branding & Organization Settings */}
          <form
            onSubmit={handleSave}
            className="bg-white border border-slate-200 rounded-xl p-6 space-y-6"
          >
        <div className="pb-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-[#142A48]">
              Company Profile & White-Label Branding
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isAdmin
                ? 'Configure display name, logo, favicon, brand palette, contact details, currency, timezone, and sales pipeline stages.'
                : 'Read-only view. Only your Client Administrator can modify workspace settings.'}
            </p>
          </div>
          <span className="font-mono-num text-xs text-slate-500 shrink-0">ID: {company.id}</span>
        </div>

        {/* Company Identity & Contact */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Company Display Name
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              required
              minLength={2}
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Industry</label>
            <input
              type="text"
              disabled={!isAdmin}
              required
              minLength={2}
              maxLength={80}
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">City / Region</label>
            <input
              type="text"
              disabled={!isAdmin}
              required
              minLength={2}
              maxLength={80}
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Company Email</label>
            <input
              type="email"
              disabled={!isAdmin}
              maxLength={160}
              value={companyEmail}
              onChange={(e) => setCompanyEmail(e.target.value)}
              placeholder="sales@company.in"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Company Phone Number
            </label>
            <input
              type="tel"
              disabled={!isAdmin}
              maxLength={32}
              value={companyPhone}
              onChange={(e) => setCompanyPhone(e.target.value)}
              placeholder="+91 20 6721 4400"
              className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Company Timezone
            </label>
            <select
              disabled={!isAdmin}
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              {SUPPORTED_TIMEZONES.map((tz) => (
                <option key={tz.value} value={tz.value}>
                  {tz.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Default Currency
            </label>
            <select
              disabled={!isAdmin}
              value={currency}
              onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Logo & Favicon Upload Section */}
        <div className="pt-4 border-t border-slate-100 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-xs font-semibold text-[#142A48]">
                Company Logo & Browser Favicon
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Accepts PNG, JPG, and WebP up to 1 MB. Files are validated by binary signature and
                resized automatically (256px max logo · 64×64px favicon).
              </p>
            </div>
          </div>

          {storageNotice && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
              <Info className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>{storageNotice}</span>
            </div>
          )}

          {/* Logo Row */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
            <div className="sm:col-span-3 flex items-center gap-3">
              {previewLogo ? (
                <img
                  src={previewLogo}
                  alt="Company logo preview"
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0 bg-white"
                />
              ) : (
                <div
                  className="w-12 h-12 rounded-lg flex items-center justify-center text-white text-sm font-semibold shrink-0"
                  style={{ backgroundColor: brandPrimaryColor }}
                >
                  {name.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="text-xs">
                <p className="font-medium text-[#142A48]">Company Logo</p>
                <p className="text-slate-500">Sidebar, Header & Login</p>
              </div>
            </div>

            <div className="sm:col-span-6">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Logo HTTPS URL (optional override)
              </label>
              <input
                type="text"
                disabled={!isAdmin}
                maxLength={1000}
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
                placeholder="Uploaded automatically or paste https://..."
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">Upload Logo</label>
              <label
                className={`inline-flex items-center justify-center gap-1.5 w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg cursor-pointer hover:bg-slate-50 ${
                  !isAdmin || uploadingLogo ? 'opacity-50 pointer-events-none' : ''
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{uploadingLogo ? 'Processing...' : 'PNG/JPG/WebP'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  disabled={!isAdmin || uploadingLogo}
                  onChange={(e) => handleAssetUpload(e, 'logo')}
                />
              </label>
            </div>
          </div>

          {/* Favicon Row */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
            <div className="sm:col-span-3 flex items-center gap-3">
              {previewFavicon ? (
                <img
                  src={previewFavicon}
                  alt="Company favicon preview"
                  referrerPolicy="no-referrer"
                  className="w-10 h-10 rounded-md object-cover border border-slate-200 shrink-0 bg-white"
                />
              ) : (
                <div
                  className="w-10 h-10 rounded-md flex items-center justify-center text-white text-xs font-semibold shrink-0"
                  style={{ backgroundColor: brandPrimaryColor }}
                >
                  {name.slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="text-xs">
                <p className="font-medium text-[#142A48]">Browser Favicon</p>
                <p className="text-slate-500">64×64px Tab Icon</p>
              </div>
            </div>

            <div className="sm:col-span-6">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Favicon HTTPS URL (optional override)
              </label>
              <input
                type="text"
                disabled={!isAdmin}
                maxLength={1000}
                value={faviconUrl}
                onChange={(e) => setFaviconUrl(e.target.value)}
                placeholder="Defaults to company logo if empty"
                className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>

            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Upload Favicon
              </label>
              <label
                className={`inline-flex items-center justify-center gap-1.5 w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg cursor-pointer hover:bg-slate-50 ${
                  !isAdmin || uploadingFavicon ? 'opacity-50 pointer-events-none' : ''
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{uploadingFavicon ? 'Processing...' : 'PNG/JPG/WebP'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  disabled={!isAdmin || uploadingFavicon}
                  onChange={(e) => handleAssetUpload(e, 'favicon')}
                />
              </label>
            </div>
          </div>
        </div>

        {/* Brand Color Pickers */}
        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Primary Brand Color
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  disabled={!isAdmin}
                  value={brandPrimaryColor}
                  onChange={(e) => setBrandPrimaryColor(e.target.value)}
                  className="w-10 h-9 p-0.5 border border-slate-300 rounded-md cursor-pointer"
                />
                <input
                  type="text"
                  disabled={!isAdmin}
                  value={brandPrimaryColor}
                  onChange={(e) => setBrandPrimaryColor(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg uppercase"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Accent Highlight Color
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  disabled={!isAdmin}
                  value={brandAccentColor}
                  onChange={(e) => setBrandAccentColor(e.target.value)}
                  className="w-10 h-9 p-0.5 border border-slate-300 rounded-md cursor-pointer"
                />
                <input
                  type="text"
                  disabled={!isAdmin}
                  value={brandAccentColor}
                  onChange={(e) => setBrandAccentColor(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg uppercase"
                />
              </div>
            </div>
          </div>

          {isAdmin && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs text-slate-500">Presets:</span>
              {BRAND_PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  type="button"
                  onClick={() => {
                    setBrandPrimaryColor(preset.primary);
                    setBrandAccentColor(preset.accent);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-700 bg-[#F5F7FA] border border-slate-200 rounded-md hover:border-slate-300"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-xs"
                    style={{ backgroundColor: preset.primary }}
                  />
                  <span>{preset.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Configurable Sales Pipeline Stages */}
        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-[#142A48]">Sales Pipeline Stages</h3>
              <p className="text-xs text-slate-500">
                Configure and order 2 to 12 deal stages specific to {company.name}&apos;s sales
                process. Lead temperature is tracked separately.
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setStages([...DEFAULT_PIPELINE_STAGES])}
                  className="text-xs font-medium text-[#142A48] hover:underline"
                >
                  Load Standard 10-Stage Pipeline
                </button>
              )}
              <span className="font-mono-num text-xs text-slate-500">{stages.length} / 12</span>
            </div>
          </div>

          <div className="space-y-2">
            {stages.map((s, idx) => (
              <div
                key={`${s}_${idx}`}
                className="flex items-center justify-between gap-2 px-3 py-2 bg-[#F5F7FA] border border-slate-200 rounded-lg text-xs"
              >
                <span className="font-mono-num text-slate-400 w-5">{idx + 1}.</span>
                <span className="flex-1 font-medium text-[#142A48]">{s}</span>
                {isAdmin && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveStage(idx, -1)}
                      aria-label={`Move ${s} up`}
                      className="p-1 text-slate-400 hover:text-[#142A48] disabled:opacity-30"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === stages.length - 1}
                      onClick={() => handleMoveStage(idx, 1)}
                      aria-label={`Move ${s} down`}
                      className="p-1 text-slate-400 hover:text-[#142A48] disabled:opacity-30"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    {stages.length > 2 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveStage(idx)}
                        aria-label={`Remove ${s}`}
                        className="p-1 text-slate-400 hover:text-red-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {isAdmin && stages.length < 12 && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={60}
                value={newStage}
                onChange={(e) => setNewStage(e.target.value)}
                placeholder="Add new stage name..."
                className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
              <button
                type="button"
                onClick={handleAddStage}
                className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Stage</span>
              </button>
            </div>
          )}
        </div>

        {/* Follow-Up Automation Intervals */}
        <div className="pt-5 border-t border-slate-200 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                Follow-Up Automation Intervals
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure suggested follow-up schedules by lead temperature. Customer-agreed
                follow-up dates are always preserved.
              </p>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={() => {
                  setHotFollowUpHours(DEFAULT_FOLLOW_UP_AUTOMATION.hotFollowUpHours);
                  setWarmFollowUpDays(DEFAULT_FOLLOW_UP_AUTOMATION.warmFollowUpDays);
                  setColdFollowUpDays(DEFAULT_FOLLOW_UP_AUTOMATION.coldFollowUpDays);
                }}
                className="text-xs font-medium text-[#142A48] hover:underline self-start sm:self-auto"
              >
                Reset Defaults (24h / 3d / 7d)
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
              <label
                htmlFor="hot-followup-hours"
                className="block text-xs font-semibold text-red-700 mb-1"
              >
                Hot Lead Interval (Hours)
              </label>
              <input
                id="hot-followup-hours"
                type="number"
                min={1}
                max={168}
                disabled={!isAdmin}
                value={hotFollowUpHours}
                onChange={(e) => setHotFollowUpHours(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono-num bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
              />
              <p className="text-[11px] text-slate-500 mt-1">High priority · Default 24 hours</p>
            </div>

            <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
              <label
                htmlFor="warm-followup-days"
                className="block text-xs font-semibold text-amber-800 mb-1"
              >
                Warm Lead Interval (Days)
              </label>
              <input
                id="warm-followup-days"
                type="number"
                min={1}
                max={30}
                disabled={!isAdmin}
                value={warmFollowUpDays}
                onChange={(e) => setWarmFollowUpDays(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono-num bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
              />
              <p className="text-[11px] text-slate-500 mt-1">Medium priority · Default 3 days</p>
            </div>

            <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
              <label
                htmlFor="cold-followup-days"
                className="block text-xs font-semibold text-blue-700 mb-1"
              >
                Cold Lead Interval (Days)
              </label>
              <input
                id="cold-followup-days"
                type="number"
                min={1}
                max={60}
                disabled={!isAdmin}
                value={coldFollowUpDays}
                onChange={(e) => setColdFollowUpDays(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono-num bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
              />
              <p className="text-[11px] text-slate-500 mt-1">Low priority · Default 7 days</p>
            </div>
          </div>
        </div>

        {isAdmin && (
          <div className="pt-4 border-t border-slate-200 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 text-xs font-medium text-white rounded-lg disabled:opacity-60"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {saving ? 'Saving Settings...' : 'Save Workspace Settings'}
            </button>
          </div>
        )}
      </form>

      {/* Company-Specific Branded Login Link */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
        <div className="flex items-center gap-2">
          <Globe className="w-4 h-4 text-slate-500" />
          <h2 className="font-display text-sm font-semibold text-[#142A48]">
            Company-Specific Branded Login Portal
          </h2>
        </div>
        <p className="text-xs text-slate-500">
          Share this dedicated URL with {company.name} employees so they see your company logo,
          favicon, display name, and brand colors on the sign-in screen (zero customer or PII data
          exposed).
        </p>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <input
            type="text"
            readOnly
            value={companyLoginUrl}
            aria-label="Company-specific login link"
            className="flex-1 px-3 py-2 text-xs font-mono-num bg-[#F5F7FA] border border-slate-200 rounded-lg text-slate-700"
          />
          <button
            type="button"
            onClick={handleCopyLoginUrl}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>{copiedLoginUrl ? 'Copied' : 'Copy Login URL'}</span>
          </button>
        </div>
      </div>

      {/* Data Privacy, Retention & Authorized Backup (Client Admin only) */}
      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div>
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-[#142A48]" />
                <h2 className="font-display text-sm font-semibold text-[#142A48]">
                  Data Privacy, Retention &amp; Authorized Backup
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure tenant retention windows, export a checksum-verified JSON backup of{' '}
                {company.name}&apos;s data, or fulfill authorized customer data erasure requests.
              </p>
            </div>
            <button
              type="button"
              disabled={exportingBackup}
              onClick={handleDownloadTenantBackup}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-60 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingBackup ? 'Preparing Backup...' : 'Download JSON Backup'}</span>
            </button>
          </div>

          {/* Configurable Retention Policy */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <div>
              <label
                htmlFor="active-retention-days"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Active Lead Retention (Days)
              </label>
              <select
                id="active-retention-days"
                value={dataRetentionDays}
                onChange={(e) => setDataRetentionDays(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value={0}>Retain Indefinitely</option>
                <option value={180}>180 Days (6 Months)</option>
                <option value={365}>365 Days (1 Year)</option>
                <option value={730}>730 Days (2 Years)</option>
                <option value={1095}>1095 Days (3 Years)</option>
              </select>
            </div>
            <div>
              <label
                htmlFor="archived-retention-days"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                Archived Lead Retention (Days)
              </label>
              <select
                id="archived-retention-days"
                value={archivedLeadRetentionDays}
                onChange={(e) => setArchivedLeadRetentionDays(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value={0}>Retain Indefinitely</option>
                <option value={90}>90 Days</option>
                <option value={180}>180 Days</option>
                <option value={365}>365 Days (1 Year)</option>
                <option value={730}>730 Days (2 Years)</option>
              </select>
            </div>
            <button
              type="button"
              disabled={savingRetention}
              onClick={handleSaveRetentionPolicy}
              className="px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-60"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {savingRetention ? 'Saving Policy...' : 'Save Retention Policy'}
            </button>
          </div>

          <p className="text-xs text-slate-500">
            Records currently beyond configured retention window:{' '}
            <span className="font-mono-num font-medium text-[#142A48]">
              {retentionReview.expiredActiveLeads.length} active
            </span>{' '}
            ·{' '}
            <span className="font-mono-num font-medium text-[#142A48]">
              {retentionReview.expiredArchivedLeads.length} archived
            </span>
            .
          </p>

          {/* Authorized Customer Data Erasure */}
          <div className="pt-4 border-t border-slate-100 space-y-2.5">
            <h3 className="text-xs font-semibold text-red-800">
              Authorized Permanent Customer Data Erasure
            </h3>
            <p className="text-xs text-slate-500">
              Permanently deletes the selected lead, its follow-ups, and its interaction history
              within {company.name}. A non-PII erasure record is preserved in the audit log.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
              <select
                aria-label="Select customer lead to permanently erase"
                value={eraseLeadId}
                onChange={(e) => setEraseLeadId(e.target.value)}
                className="sm:col-span-6 px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Select lead record to permanently erase...</option>
                {leads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.fullName} ({l.id}) {l.isArchived ? '[Archived]' : ''}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={eraseConfirmText}
                onChange={(e) => setEraseConfirmText(e.target.value)}
                placeholder="Type ERASE to confirm"
                aria-label="Type ERASE to confirm permanent customer deletion"
                className="sm:col-span-3 px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
              />
              <button
                type="button"
                disabled={
                  erasingLead || !eraseLeadId || eraseConfirmText.trim().toUpperCase() !== 'ERASE'
                }
                onClick={handleEraseCustomerData}
                className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-red-700 rounded-lg hover:bg-red-800 disabled:opacity-40"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{erasingLead ? 'Erasing...' : 'Erase Lead Data'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Company Administrative Audit Log (Client Admin only) */}
      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-[#142A48]">
              Workspace Administrative Audit Log ({auditLogs.length})
            </h2>
            <span className="text-xs text-slate-500">Branding, Team & Settings</span>
          </div>
          {auditLogs.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No administrative actions recorded yet for {company.name}.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-5">Timestamp</th>
                    <th className="py-2.5 px-4">Action</th>
                    <th className="py-2.5 px-4">Actor</th>
                    <th className="py-2.5 px-5">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {auditLogs.slice(0, 15).map((log) => (
                    <tr key={log.id}>
                      <td className="py-2.5 px-5 font-mono-num text-slate-500 whitespace-nowrap">
                        {formatDateTime(log.createdAt, timezone)}
                      </td>
                      <td className="py-2.5 px-4 font-mono-num font-medium text-[#142A48] whitespace-nowrap">
                        {log.action}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">{log.actorEmail}</td>
                      <td className="py-2.5 px-5 text-slate-700">{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Tenant Isolation Self-Test Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              <h2 className="font-display text-sm font-semibold text-[#142A48]">
                Verify Cross-Tenant Data Isolation
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Test the live database access rules and the Node.js server guard by attempting to query
              another company&apos;s leads from your current workspace ({company.id}).
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <input
            type="text"
            value={probeTarget}
            onChange={(e) => setProbeTarget(e.target.value)}
            aria-label="Target foreign company ID to probe"
            className="flex-1 px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
            placeholder="Enter another company ID to verify isolation (e.g., comp_other_tenant)"
          />
          <button
            type="button"
            disabled={probing}
            onClick={handleRunCrossTenantProbe}
            className="px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1b365c] disabled:opacity-60 whitespace-nowrap"
          >
            {probing ? 'Testing...' : 'Probe Foreign Tenant'}
          </button>
        </div>

        {probeSummary && (
          <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 text-xs text-[#142A48] flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <span>{probeSummary}</span>
          </div>
        )}
      </div>
        </>
      )}
    </div>
  );
}
