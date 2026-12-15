import React, { useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldCheck } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { Company, CompanyMember, FollowUp, Lead, TenantRole } from '../types/crm';
import { MetaAdsIntegrationPanel } from './MetaAdsIntegrationPanel';
import { GoogleAdsIntegrationPanel } from './GoogleAdsIntegrationPanel';
import { GoogleSheetsIntegrationPanel } from './GoogleSheetsIntegrationPanel';
import { WebsiteCaptureIntegrationPanel } from './WebsiteCaptureIntegrationPanel';

interface IntegrationsViewProps {
  company: Company;
  role: TenantRole;
  currentUserName: string;
  members: CompanyMember[];
  leads: Lead[];
  followUps: FollowUp[];
  onDataMutated?: () => void;
  onInspectLead?: (leadId: string) => void;
}

const PLANNED_CONNECTORS = [
  {
    name: 'IndiaMART & Justdial Connectors',
    category: 'Indian B2B Marketplaces',
    description:
      'Automated buyer inquiry sync with source tagging and instant round-robin sales assignment.',
    stage: 'Planned',
  },
  {
    name: 'WhatsApp Business Cloud API',
    category: 'Customer Messaging',
    description:
      'Template follow-up reminders and conversation logging directly inside the lead interaction timeline.',
    stage: 'Planned',
  },
  {
    name: 'SMTP & Google Workspace Email Sync',
    category: 'Email',
    description:
      'Two-way proposal email logging and follow-up digest notifications for sales managers.',
    stage: 'Planned',
  },
];

export function IntegrationsView({
  company,
  role,
  currentUserName,
  members,
  leads,
  followUps,
  onDataMutated,
  onInspectLead,
}: IntegrationsViewProps) {
  const { getIdTokenHeader } = useAuth();
  const [activeConnector, setActiveConnector] = useState<
    'meta_ads' | 'google_ads' | 'website_capture' | 'google_sheets'
  >('google_ads');
  const [testingApi, setTestingApi] = useState(false);
  const [apiResult, setApiResult] = useState<string | null>(null);

  const handleTestTenantApi = async () => {
    setTestingApi(true);
    setApiResult(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/tenant/summary', {
        headers: { Authorization: authHeader },
      });
      const body = (await res.json()) as {
        companyId?: string;
        totalLeads?: number;
        error?: string;
      };
      if (!res.ok) {
        setApiResult(`Server rejected request (${res.status}): ${body.error || 'Unauthorized'}`);
      } else {
        setApiResult(
          `Verified OK — Server resolved tenant ${body.companyId} with ${body.totalLeads} authorized lead(s).`
        );
      }
    } catch (err) {
      setApiResult(err instanceof Error ? err.message : 'API check failed.');
    } finally {
      setTestingApi(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Integration Connector Switcher */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 pt-3 flex items-center gap-2 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveConnector('google_ads')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeConnector === 'google_ads'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Google Ads Lead Forms
        </button>
        <button
          type="button"
          onClick={() => setActiveConnector('website_capture')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeConnector === 'website_capture'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Website Lead Capture
        </button>
        <button
          type="button"
          onClick={() => setActiveConnector('meta_ads')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeConnector === 'meta_ads'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Meta Lead Ads
        </button>
        <button
          type="button"
          onClick={() => setActiveConnector('google_sheets')}
          className={`px-3.5 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
            activeConnector === 'google_sheets'
              ? 'text-[#142A48] border-[#142A48]'
              : 'text-slate-500 border-transparent hover:text-slate-800'
          }`}
        >
          Google Sheets Import &amp; Sync
        </button>
      </div>

      {/* Active Lead Ingestion Connector Panel */}
      {activeConnector === 'google_ads' ? (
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
      ) : activeConnector === 'website_capture' ? (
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
      ) : activeConnector === 'google_sheets' ? (
        <GoogleSheetsIntegrationPanel
          company={company}
          role={role}
          currentUserName={currentUserName}
          members={members}
          leads={leads}
          onDataMutated={onDataMutated}
        />
      ) : (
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
      )}

      {/* Core Tenant API Verification */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              <h2 className="font-display text-base font-semibold text-[#142A48]">
                Active Core Tenant API &amp; Lead Ingestion Endpoints
              </h2>
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Secure email login, multi-tenant PostgreSQL storage, and server-side
              webhook &amp; public form ingestion are active for{' '}
              <span className="font-medium">{company.name}</span>.
            </p>
          </div>
          <button
            type="button"
            disabled={testingApi}
            onClick={handleTestTenantApi}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white rounded-lg whitespace-nowrap shrink-0 disabled:opacity-60"
            style={{ backgroundColor: 'var(--brand-primary)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${testingApi ? 'animate-spin' : ''}`} />
            <span>{testingApi ? 'Verifying...' : 'Verify Server Tenant API'}</span>
          </button>
        </div>

        {apiResult && (
          <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 text-xs text-[#142A48] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{apiResult}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-2 border-t border-slate-100 text-xs">
          <div>
            <p className="font-semibold text-[#142A48]">Google Ads Webhook</p>
            <p className="font-mono-num text-slate-500 mt-0.5 break-all">
              POST /api/webhooks/google-ads/lead-form/:id
            </p>
          </div>
          <div>
            <p className="font-semibold text-[#142A48]">Website Lead Capture</p>
            <p className="font-mono-num text-slate-500 mt-0.5 break-all">
              POST /api/public/website-leads/:token
            </p>
          </div>
          <div>
            <p className="font-semibold text-[#142A48]">Meta Leadgen Webhook</p>
            <p className="font-mono-num text-slate-500 mt-0.5 break-all">
              POST /api/webhooks/meta/leadgen
            </p>
          </div>
          <div>
            <p className="font-semibold text-[#142A48]">Role-Scoped Export</p>
            <p className="font-mono-num text-slate-500 mt-0.5 break-all">
              GET /api/tenant/export-leads
            </p>
          </div>
        </div>
      </div>

      {/* Additional Connectors Roadmap */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="font-display text-base font-semibold text-[#142A48]">
            Additional Connectors Roadmap
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Additional third-party connectors built strictly on official APIs without paid AI
            dependencies.
          </p>
        </div>
        <div className="divide-y divide-slate-200">
          {PLANNED_CONNECTORS.map((conn) => (
            <div
              key={conn.name}
              className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div>
                <p className="text-sm font-semibold text-[#142A48]">{conn.name}</p>
                <p className="text-xs text-slate-500 mt-0.5">
                  {conn.category} · {conn.description}
                </p>
              </div>
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
                {conn.stage}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

