import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Code2,
  Copy,
  FlaskConical,
  Globe,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatDateTime } from '../lib/validation';
import {
  fetchIntegrationEvents,
  fetchWebsiteCaptureConfig,
  saveWebsiteCaptureConfig,
  syncCapturedExternalLeadsToFirestore,
  UNASSIGNED_UID,
  upsertIntegrationEvent,
} from '../services/crmService';
import type {
  CapturedExternalLeadPayload,
  Company,
  CompanyMember,
  FollowUp,
  IntegrationEventLog,
  Lead,
  MetaAssignmentMode,
  MetaAutomaticStrategy,
  TenantRole,
  WebsiteCaptureIntegrationConfig,
  WebsiteCaptureStatus,
} from '../types/crm';

interface WebsiteCaptureIntegrationPanelProps {
  company: Company;
  role: TenantRole;
  currentUserName: string;
  members: CompanyMember[];
  leads: Lead[];
  followUps: FollowUp[];
  onDataMutated?: () => void;
  onInspectLead?: (leadId: string) => void;
}

interface ServerWebsiteCaptureStatusResponse {
  companyId: string;
  endpointUrl: string;
  connection: {
    status: WebsiteCaptureStatus;
    enabled: boolean;
    formToken: string;
    formLabel: string;
    allowedOrigins: string[];
    requireConsent: boolean;
    honeypotEnabled: boolean;
    defaultCampaignName: string;
    assignmentMode: MetaAssignmentMode;
    automaticStrategy: MetaAutomaticStrategy;
    defaultAssigneeUid: string;
    defaultAssigneeName: string;
    lastSubmissionAt: string;
    lastLeadId: string;
    lastCrmLeadId: string;
    totalLeadsCaptured: number;
    spamBlockedCount: number;
    rateLimitedCount: number;
    updatedAt: string;
  };
  events: IntegrationEventLog[];
  pendingCapturedLeads: CapturedExternalLeadPayload[];
}

const WEBSITE_STATUS_META: Record<
  WebsiteCaptureStatus,
  { label: string; bg: string; border: string; text: string }
> = {
  not_configured: {
    label: 'Not Configured',
    bg: 'bg-slate-100',
    border: 'border-slate-300',
    text: 'text-slate-700',
  },
  ready: {
    label: 'Ready — Awaiting Live Submission',
    bg: 'bg-amber-50',
    border: 'border-amber-200',
    text: 'text-amber-900',
  },
  connected: {
    label: 'Connected (Live Submissions Active)',
    bg: 'bg-emerald-50',
    border: 'border-emerald-200',
    text: 'text-emerald-900',
  },
  disabled: {
    label: 'Disabled',
    bg: 'bg-red-50',
    border: 'border-red-200',
    text: 'text-red-900',
  },
};

export function WebsiteCaptureIntegrationPanel({
  company,
  role,
  currentUserName,
  members,
  leads,
  followUps,
  onDataMutated,
  onInspectLead,
}: WebsiteCaptureIntegrationPanelProps) {
  const { getIdTokenHeader } = useAuth();
  const isAdmin = role === 'client_admin';
  const canSyncLeads = role === 'client_admin' || role === 'sales_manager';
  const timezone = company.timezone || 'Asia/Kolkata';

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === 'active'),
    [members]
  );
  const roundRobinRoster = useMemo(
    () =>
      activeMembers
        .filter((m) => m.role === 'sales_executive' || m.role === 'sales_manager')
        .map((m) => ({ uid: m.uid || m.id, displayName: m.displayName })),
    [activeMembers]
  );

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(
    null
  );
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);

  const [serverStatus, setServerStatus] = useState<ServerWebsiteCaptureStatusResponse | null>(null);
  const [firestoreConfig, setFirestoreConfig] = useState<WebsiteCaptureIntegrationConfig | null>(
    null
  );
  const [firestoreEvents, setFirestoreEvents] = useState<IntegrationEventLog[]>([]);

  // Form controls
  const [enabled, setEnabled] = useState(true);
  const [formLabel, setFormLabel] = useState('Website Enquiry Form');
  const [defaultCampaignName, setDefaultCampaignName] = useState('Website Enquiry');
  const [allowedOriginsText, setAllowedOriginsText] = useState('');
  const [requireConsent, setRequireConsent] = useState(false);
  const [honeypotEnabled, setHoneypotEnabled] = useState(true);
  const [assignmentMode, setAssignmentMode] = useState<MetaAssignmentMode>('automatic');
  const [automaticStrategy, setAutomaticStrategy] =
    useState<MetaAutomaticStrategy>('default_executive');
  const [defaultAssigneeUid, setDefaultAssigneeUid] = useState<string>(UNASSIGNED_UID);

  const syncPendingLeadsIfAny = useCallback(
    async (
      statusData: ServerWebsiteCaptureStatusResponse,
      existingFsCfg: WebsiteCaptureIntegrationConfig | null
    ) => {
      if (
        !canSyncLeads ||
        !statusData.pendingCapturedLeads ||
        statusData.pendingCapturedLeads.length === 0
      ) {
        return;
      }
      const syncRes = await syncCapturedExternalLeadsToFirestore({
        company,
        role,
        capturedLeads: statusData.pendingCapturedLeads,
        existingLeads: leads,
        existingFollowUps: followUps,
        members,
        actorName: currentUserName,
      });

      if (syncRes.syncedCaptureIds.length > 0) {
        const authHeader = await getIdTokenHeader();
        await fetch('/api/integrations/website-capture/pending-leads/ack', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ captureIds: syncRes.syncedCaptureIds }),
        });

        const prevCount = existingFsCfg?.totalLeadsCaptured || 0;
        if (isAdmin && syncRes.lastCapturedLead) {
          await saveWebsiteCaptureConfig(company.id, {
            status: statusData.connection.status,
            enabled: statusData.connection.enabled,
            formToken: statusData.connection.formToken,
            lastSubmissionAt:
              statusData.connection.lastSubmissionAt || existingFsCfg?.lastSubmissionAt || '',
            lastLeadId: syncRes.lastCapturedLead.id,
            totalLeadsCaptured: prevCount + syncRes.createdIds.length,
            spamBlockedCount: Math.max(
              existingFsCfg?.spamBlockedCount || 0,
              statusData.connection.spamBlockedCount || 0
            ),
            rateLimitedCount: Math.max(
              existingFsCfg?.rateLimitedCount || 0,
              statusData.connection.rateLimitedCount || 0
            ),
          });
        }

        for (const evt of statusData.events.slice(0, 10)) {
          await upsertIntegrationEvent(company.id, {
            id: evt.id,
            provider: 'website_capture',
            eventType: evt.eventType,
            status: evt.status,
            providerLeadId: evt.providerLeadId,
            pageId: evt.pageId,
            formId: evt.formId,
            errorCode: evt.errorCode,
            errorMessage: evt.errorMessage,
            retryCount: evt.retryCount,
            isSynthetic: evt.isSynthetic,
          });
        }

        onDataMutated?.();
      }
    },
    [
      canSyncLeads,
      company,
      currentUserName,
      followUps,
      getIdTokenHeader,
      isAdmin,
      leads,
      members,
      onDataMutated,
      role,
    ]
  );

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const [authHeader, fsCfg, fsEvts] = await Promise.all([
        getIdTokenHeader(),
        fetchWebsiteCaptureConfig(company.id),
        fetchIntegrationEvents(company.id, 40),
      ]);

      setFirestoreConfig(fsCfg);
      setFirestoreEvents(fsEvts.filter((e) => e.provider === 'website_capture'));

      const res = await fetch('/api/integrations/website-capture/status', {
        headers: { Authorization: authHeader },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Could not load Website Lead Capture status.');
      }
      let data = (await res.json()) as ServerWebsiteCaptureStatusResponse;

      if (isAdmin && (fsCfg || roundRobinRoster.length > 0)) {
        const syncCfgRes = await fetch('/api/integrations/website-capture/config', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            hydrateFormToken: fsCfg?.formToken || undefined,
            enabled: fsCfg?.enabled,
            formLabel: fsCfg?.formLabel || undefined,
            allowedOrigins: fsCfg?.allowedOrigins || undefined,
            requireConsent: fsCfg?.requireConsent,
            honeypotEnabled: fsCfg?.honeypotEnabled,
            defaultCampaignName: fsCfg?.defaultCampaignName || undefined,
            assignmentMode: fsCfg?.assignmentMode || undefined,
            automaticStrategy: fsCfg?.automaticStrategy || undefined,
            defaultAssigneeUid: fsCfg?.defaultAssigneeUid || undefined,
            defaultAssigneeName: fsCfg?.defaultAssigneeName || undefined,
            roundRobinMembers: roundRobinRoster,
          }),
        });
        if (syncCfgRes.ok) {
          const updated = (await syncCfgRes.json()) as {
            status?: ServerWebsiteCaptureStatusResponse;
          };
          if (updated.status) data = updated.status;
        }
      }

      setServerStatus(data);

      const src = fsCfg || data.connection;
      setEnabled(Boolean(src.enabled));
      setFormLabel(src.formLabel || 'Website Enquiry Form');
      setDefaultCampaignName(src.defaultCampaignName || 'Website Enquiry');
      setAllowedOriginsText((src.allowedOrigins || []).join('\n'));
      setRequireConsent(Boolean(src.requireConsent));
      setHoneypotEnabled(src.honeypotEnabled !== false);
      setAssignmentMode(src.assignmentMode || 'automatic');
      setAutomaticStrategy(src.automaticStrategy || 'default_executive');
      setDefaultAssigneeUid(src.defaultAssigneeUid || UNASSIGNED_UID);

      await syncPendingLeadsIfAny(data, fsCfg);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load Website Lead Capture settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [company.id, getIdTokenHeader, isAdmin, roundRobinRoster, syncPendingLeadsIfAny]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const handleCopy = async (label: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(label);
      setTimeout(() => setCopiedTarget(null), 2000);
    } catch {
      setFeedback({ type: 'error', text: `Could not copy ${label}.` });
    }
  };

  const handleProvisionOrRotateToken = async () => {
    if (!isAdmin) return;
    setBusyAction('provision');
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/website-capture/provision', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ enabled: true }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        formToken?: string;
        endpointUrl?: string;
        status?: ServerWebsiteCaptureStatusResponse;
        error?: string;
      };
      if (!res.ok || !body.ok || !body.formToken) {
        throw new Error(body.error || 'Could not provision website form endpoint.');
      }

      if (body.status) setServerStatus(body.status);
      setEnabled(true);

      await saveWebsiteCaptureConfig(
        company.id,
        {
          status: 'ready',
          enabled: true,
          formToken: body.formToken,
          formLabel,
          defaultCampaignName,
          allowedOrigins: allowedOriginsText
            .split(/[\n,]/)
            .map((s) => s.trim())
            .filter(Boolean),
          requireConsent,
          honeypotEnabled,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid,
          defaultAssigneeName:
            activeMembers.find((m) => (m.uid || m.id) === defaultAssigneeUid)?.displayName ||
            'Unassigned',
        },
        {
          action: 'website_capture.provision_endpoint',
          summary: `Provisioned public website lead capture endpoint (${body.formToken.slice(0, 12)}...).`,
        }
      );

      setFeedback({
        type: 'success',
        text: 'Public website enquiry endpoint provisioned. Embed the form snippet below on your external website.',
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Provisioning failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setBusyAction('save_config');
    setFeedback(null);
    try {
      const parsedOrigins = allowedOriginsText
        .split(/[\n,]/)
        .map((s) => s.trim().replace(/\/+$/, ''))
        .filter(Boolean)
        .slice(0, 10);

      const selectedExec = activeMembers.find((m) => (m.uid || m.id) === defaultAssigneeUid);
      const assigneeUid =
        assignmentMode === 'manual' ? UNASSIGNED_UID : defaultAssigneeUid || UNASSIGNED_UID;
      const assigneeName =
        assignmentMode === 'manual' ? 'Unassigned' : selectedExec?.displayName || 'Unassigned';

      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/website-capture/config', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          enabled,
          formLabel,
          allowedOrigins: parsedOrigins,
          requireConsent,
          honeypotEnabled,
          defaultCampaignName,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid: assigneeUid,
          defaultAssigneeName: assigneeName,
          roundRobinMembers: roundRobinRoster,
        }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        status?: ServerWebsiteCaptureStatusResponse;
        error?: string;
      };
      if (!res.ok || !body.ok) {
        throw new Error(body.error || 'Could not save website form settings.');
      }

      if (body.status) setServerStatus(body.status);

      await saveWebsiteCaptureConfig(
        company.id,
        {
          status: body.status?.connection.status || (enabled ? 'ready' : 'disabled'),
          enabled,
          formLabel,
          allowedOrigins: parsedOrigins,
          requireConsent,
          honeypotEnabled,
          defaultCampaignName,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid: assigneeUid,
          defaultAssigneeName: assigneeName,
        },
        {
          action: 'website_capture.update_config',
          summary: `Updated Website Lead Capture settings (enabled=${enabled}, origins=${parsedOrigins.length}, requireConsent=${requireConsent}).`,
        }
      );

      setFeedback({
        type: 'success',
        text: 'Website lead capture security controls, origin allowlist, and assignment rules saved.',
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save settings.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunTest = async (
    scenario:
      | 'valid_submission'
      | 'duplicate_burst'
      | 'honeypot_spam'
      | 'malformed_payload'
      | 'cross_tenant_probe'
  ) => {
    if (!isAdmin) return;
    setBusyAction(`test_${scenario}`);
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/website-capture/test', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ scenario }),
      });
      const body = (await res.json()) as {
        passed?: boolean;
        outcome?: { detail?: string; httpStatus?: number };
        status?: ServerWebsiteCaptureStatusResponse;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error || 'Test submission failed.');
      }

      if (body.status) {
        setServerStatus(body.status);
        await syncPendingLeadsIfAny(body.status, firestoreConfig);
        onDataMutated?.();
        for (const evt of body.status.events.slice(0, 3)) {
          await upsertIntegrationEvent(company.id, {
            id: evt.id,
            provider: 'website_capture',
            eventType: evt.eventType,
            status: evt.status,
            providerLeadId: evt.providerLeadId,
            pageId: evt.pageId,
            formId: evt.formId,
            errorCode: evt.errorCode,
            errorMessage: evt.errorMessage,
            retryCount: evt.retryCount,
            isSynthetic: true,
          });
        }
      }

      const refreshedEvts = await fetchIntegrationEvents(company.id, 40);
      setFirestoreEvents(refreshedEvts.filter((e) => e.provider === 'website_capture'));

      setFeedback({
        type: body.passed ? 'success' : 'info',
        text: `[TEST] ${body.passed ? 'PASS' : 'CHECK'} (${scenario}) — ${body.outcome?.detail || 'Completed.'}`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Test execution failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const mergedEvents = useMemo(() => {
    const map = new Map<string, IntegrationEventLog>();
    for (const evt of serverStatus?.events || []) {
      map.set(evt.id, evt);
    }
    for (const evt of firestoreEvents) {
      if (!map.has(evt.id)) map.set(evt.id, evt);
    }
    return Array.from(map.values()).slice(0, 30);
  }, [serverStatus?.events, firestoreEvents]);

  const effectiveStatus: WebsiteCaptureStatus =
    serverStatus?.connection.status || firestoreConfig?.status || 'not_configured';
  const statusMeta = WEBSITE_STATUS_META[effectiveStatus];
  const lastLeadId = serverStatus?.connection.lastCrmLeadId || firestoreConfig?.lastLeadId || '';
  const formToken = serverStatus?.connection.formToken || firestoreConfig?.formToken || '';
  const endpointUrl =
    serverStatus?.endpointUrl ||
    (formToken && typeof window !== 'undefined'
      ? `${window.location.origin}/api/public/website-leads/${formToken}`
      : '');
  const lastSubmissionAt =
    serverStatus?.connection.lastSubmissionAt || firestoreConfig?.lastSubmissionAt || '';
  const totalCaptured = Math.max(
    serverStatus?.connection.totalLeadsCaptured || 0,
    firestoreConfig?.totalLeadsCaptured || 0
  );
  const spamBlocked = Math.max(
    serverStatus?.connection.spamBlockedCount || 0,
    firestoreConfig?.spamBlockedCount || 0
  );
  const rateLimited = Math.max(
    serverStatus?.connection.rateLimitedCount || 0,
    firestoreConfig?.rateLimitedCount || 0
  );

  // Ready-to-embed external website HTML + JS integration snippet (zero private API keys!)
  const embedSnippet = useMemo(() => {
    const targetUrl =
      endpointUrl || 'https://YOUR_CRM_DOMAIN/api/public/website-leads/YOUR_FORM_TOKEN';
    return `<form id="neonage-enquiry-form">
  <input name="name" type="text" placeholder="Full Name *" required />
  <input name="phone" type="tel" placeholder="Mobile Number *" required />
  <input name="email" type="email" placeholder="Email Address" />
  <input name="city" type="text" placeholder="City" />
  <input name="product" type="text" placeholder="Product or Service Interest" />
  <textarea name="message" placeholder="Your Message"></textarea>
  <label>
    <input name="consent" type="checkbox" ${requireConsent ? 'required ' : ''}/>
    I agree to be contacted regarding my enquiry.
  </label>
  <!-- Hidden anti-spam honeypot field (keep empty and hidden via CSS) -->
  <input name="_hp" type="text" tabindex="-1" autocomplete="off" style="display:none" />
  <button type="submit">Submit Enquiry</button>
</form>

<script>
(function () {
  var form = document.getElementById('neonage-enquiry-form');
  var loadedAt = Date.now();
  var params = new URLSearchParams(window.location.search);

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    var fd = new FormData(form);
    var payload = {
      name: fd.get('name') || '',
      phone: fd.get('phone') || '',
      email: fd.get('email') || '',
      city: fd.get('city') || '',
      product: fd.get('product') || '',
      message: fd.get('message') || '',
      consent: form.querySelector('[name="consent"]').checked,
      consentText: 'Submitted via website enquiry form',
      utm_source: params.get('utm_source') || '',
      utm_medium: params.get('utm_medium') || '',
      utm_campaign: params.get('utm_campaign') || '',
      utm_content: params.get('utm_content') || '',
      utm_term: params.get('utm_term') || '',
      gclid: params.get('gclid') || '',
      _hp: fd.get('_hp') || '',
      _formLoadedAt: loadedAt
    };

    var res = await fetch('${targetUrl}', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    var data = await res.json();
    if (res.ok && data.ok) {
      form.reset();
      alert('Thank you! Your enquiry has been received.');
    } else {
      alert(data.message || 'Please verify your details and try again.');
    }
  });
})();
</script>`;
  }, [endpointUrl, requireConsent]);

  return (
    <div className="space-y-6">
      {/* Header & Honest Status */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="font-display text-base font-semibold text-[#142A48]">
                Website Lead Capture Endpoint
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-md border text-[11px] font-semibold ${statusMeta.bg} ${statusMeta.border} ${statusMeta.text}`}
              >
                {statusMeta.label}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              Capture enquiries from external company websites and landing pages directly into{' '}
              <span className="font-medium text-[#142A48]">{company.name}</span> with UTM tracking,
              GCLID attribution, consent capture, server-side rate limiting, and anti-spam guards.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadState()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 shrink-0 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Status</span>
          </button>
        </div>

        {/* Security Architecture Notice */}
        <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 text-xs text-slate-700 flex items-start gap-2.5">
          <Lock className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-[#142A48]">
              Zero Private API Keys Exposed in Public Website Code
            </p>
            <p className="mt-0.5">
              Your website submits to an opaque, rotatable publishable form URL. Tenant routing is
              resolved strictly server-side from the token (any client-supplied tenant ID is
              ignored), protected by sliding-window rate limits (10/min per IP, 60/min per form),
              honeypot &amp; timing checks, script filtering, and optional domain allowlisting.
            </p>
          </div>
        </div>

        {feedback && (
          <div
            className={`p-3.5 rounded-lg border text-xs flex items-center justify-between gap-4 ${
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : feedback.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <span>{feedback.text}</span>
            <button type="button" onClick={() => setFeedback(null)} className="underline shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {/* Metrics Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Last Live Submission</p>
            <p className="font-mono-num text-xs font-semibold text-[#142A48] mt-1">
              {lastSubmissionAt ? formatDateTime(lastSubmissionAt, timezone) : 'No live submissions yet'}
            </p>
            {lastLeadId && onInspectLead && (
              <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-600">
                <span className="font-mono-num truncate">{lastLeadId}</span>
                <button
                  type="button"
                  onClick={() => onInspectLead(lastLeadId)}
                  className="text-blue-700 hover:underline shrink-0"
                >
                  View Lead
                </button>
              </div>
            )}
          </div>
          <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Captured Website Leads</p>
            <p className="font-mono-num text-lg font-semibold text-[#142A48] mt-0.5">
              {totalCaptured}
            </p>
            <p className="text-[11px] text-slate-500">Source: Website · Temp: Unclassified</p>
          </div>
          <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Spam &amp; Abuse Blocked</p>
            <p className="font-mono-num text-lg font-semibold text-[#142A48] mt-0.5 flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-amber-700" />
              <span>{spamBlocked + rateLimited}</span>
            </p>
            <p className="text-[11px] text-slate-500">
              Honeypot, fast-bot, script &amp; rate-limit guards
            </p>
          </div>
        </div>
      </div>

      {/* Step 1: Public Form Endpoint */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-2">
              <Globe className="w-4 h-4 text-slate-500" />
              <span>1. Public Website Form Endpoint</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Accepts <code className="font-mono-num">POST</code> JSON requests with Name, Phone,
              Email, City, Product/Service, Message, Consent, UTM parameters, and GCLID.
            </p>
          </div>
          {isAdmin && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleProvisionOrRotateToken()}
              className="px-3.5 py-2 text-xs font-medium text-white rounded-lg shrink-0 disabled:opacity-60"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {busyAction === 'provision'
                ? 'Provisioning...'
                : endpointUrl
                  ? 'Rotate Form Endpoint'
                  : 'Create Form Endpoint'}
            </button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            readOnly
            value={endpointUrl || 'Click "Create Form Endpoint" to provision your public URL'}
            className="flex-1 min-w-0 px-3 py-2 text-xs font-mono-num bg-[#F5F7FA] border border-slate-200 rounded-lg text-slate-700"
          />
          <button
            type="button"
            disabled={!endpointUrl}
            onClick={() => void handleCopy('endpoint_url', endpointUrl)}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>{copiedTarget === 'endpoint_url' ? 'Copied' : 'Copy Endpoint'}</span>
          </button>
        </div>
      </div>

      {/* Step 2: Security Controls, Domain Allowlist & Assignment */}
      <form
        onSubmit={handleSaveConfig}
        className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
      >
        <div className="pb-3 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-500" />
            <span>2. Protection Rules &amp; Lead Assignment</span>
          </h3>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Form Label</label>
            <input
              type="text"
              disabled={!isAdmin}
              maxLength={120}
              value={formLabel}
              onChange={(e) => setFormLabel(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Fallback Campaign Name
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              maxLength={120}
              value={defaultCampaignName}
              onChange={(e) => setDefaultCampaignName(e.target.value)}
              placeholder="Website Enquiry"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Overridden automatically when <code className="font-mono-num">utm_campaign</code> is
              present.
            </p>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Allowed Website Origins (Recommended for Production — 1 per line, max 10)
          </label>
          <textarea
            rows={2}
            disabled={!isAdmin}
            value={allowedOriginsText}
            onChange={(e) => setAllowedOriginsText(e.target.value)}
            placeholder={'https://www.yourcompany.in\nhttps://offers.yourcompany.in'}
            className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
          />
          <p className="text-[11px] text-slate-500 mt-1">
            Leave empty to accept submissions from any HTTPS domain; add your exact site origins to
            restrict cross-origin browser requests strictly to your domains.
          </p>
        </div>

        <div className="flex flex-wrap gap-6 pt-1 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Endpoint Enabled</span>
          </label>
          <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={honeypotEnabled}
              onChange={(e) => setHoneypotEnabled(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Honeypot &amp; Timing Spam Guard</span>
          </label>
          <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              disabled={!isAdmin}
              checked={requireConsent}
              onChange={(e) => setRequireConsent(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>Require Explicit Consent Checkbox</span>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Salesperson Assignment Mode
            </label>
            <select
              disabled={!isAdmin}
              value={assignmentMode === 'manual' ? 'manual' : automaticStrategy}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'manual') {
                  setAssignmentMode('manual');
                } else {
                  setAssignmentMode('automatic');
                  setAutomaticStrategy(v as MetaAutomaticStrategy);
                }
              }}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              <option value="default_executive">Automatic — Default Salesperson</option>
              <option value="round_robin">
                Automatic — Concurrency-Safe Round-Robin ({roundRobinRoster.length} active reps)
              </option>
              <option value="manual">Manual — Leave Unassigned in Queue</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Default Salesperson
            </label>
            <select
              disabled={!isAdmin || assignmentMode === 'manual'}
              value={defaultAssigneeUid}
              onChange={(e) => setDefaultAssigneeUid(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              <option value={UNASSIGNED_UID}>Unassigned</option>
              {activeMembers.map((m) => (
                <option key={m.id} value={m.uid || m.id}>
                  {m.displayName} ({m.role.replace('_', ' ')})
                </option>
              ))}
            </select>
          </div>
        </div>

        {isAdmin && (
          <div className="flex justify-end pt-2">
            <button
              type="submit"
              disabled={busyAction !== null}
              className="px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-60"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {busyAction === 'save_config' ? 'Saving...' : 'Save Website Capture Settings'}
            </button>
          </div>
        )}
      </form>

      {/* Step 3: External Website Integration Instructions & Embed Snippet */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-2">
              <Code2 className="w-4 h-4 text-slate-500" />
              <span>3. External Website Integration Instructions (HTML &amp; Fetch)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Drop this lightweight snippet into any WordPress, Webflow, Next.js, or static landing
              page. It automatically reads <code className="font-mono-num">utm_*</code> and{' '}
              <code className="font-mono-num">gclid</code> query parameters when present and
              permitted.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopy('embed_snippet', embedSnippet)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 shrink-0"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>{copiedTarget === 'embed_snippet' ? 'Copied Snippet' : 'Copy HTML/JS Snippet'}</span>
          </button>
        </div>

        <pre className="p-4 rounded-lg bg-[#0F1E34] text-slate-100 text-[11px] font-mono-num overflow-x-auto leading-relaxed max-h-80">
          <code>{embedSnippet}</code>
        </pre>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px] text-slate-600 pt-1">
          <div className="p-3 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="font-semibold text-[#142A48]">Supported Contact Fields</p>
            <p className="mt-1 font-mono-num">name, phone, email, city, product, message, consent</p>
          </div>
          <div className="p-3 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="font-semibold text-[#142A48]">Attribution Parameters</p>
            <p className="mt-1 font-mono-num">
              utm_source, utm_medium, utm_campaign, utm_content, utm_term, gclid
            </p>
          </div>
          <div className="p-3 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="font-semibold text-[#142A48]">Anti-Spam Fields</p>
            <p className="mt-1 font-mono-num">
              _hp (hidden honeypot, must stay blank), _formLoadedAt (epoch ms)
            </p>
          </div>
        </div>
      </div>

      {/* Step 4: Interactive Verification Tests */}
      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-slate-500" />
              <span>4. Test Website Lead Capture &amp; Spam Guards</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Run end-to-end validation against your live endpoint logic. Test submissions are
              tagged <code className="font-mono-num">[TEST]</code> and do not flip status to
              Connected.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busyAction !== null || !formToken}
              onClick={() => void handleRunTest('valid_submission')}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c385e] disabled:opacity-50"
            >
              {busyAction === 'test_valid_submission'
                ? 'Submitting...'
                : 'Send Valid Enquiry + UTM/GCLID'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !formToken}
              onClick={() => void handleRunTest('duplicate_burst')}
              className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50"
            >
              Test Duplicate Burst
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !formToken}
              onClick={() => void handleRunTest('honeypot_spam')}
              className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50"
            >
              Test Honeypot Spam (422)
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !formToken}
              onClick={() => void handleRunTest('malformed_payload')}
              className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50"
            >
              Test Invalid Input (400)
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !formToken}
              onClick={() => void handleRunTest('cross_tenant_probe')}
              className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50"
            >
              Test Cross-Tenant Isolation
            </button>
          </div>
        </div>
      )}

      {/* Step 5: Sanitized Event & Security Log */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#142A48]">
              Website Capture &amp; Spam Guard History ({mergedEvents.length})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Sanitized operational logs — zero customer phone numbers, emails, or form message
              contents are recorded here.
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-emerald-700 font-medium shrink-0">
            <ShieldCheck className="w-4 h-4" />
            <span>PII-Redacted</span>
          </div>
        </div>

        {mergedEvents.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No website form submissions or security events logged yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-5">Time</th>
                  <th className="py-2.5 px-4">Event</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Code</th>
                  <th className="py-2.5 px-5">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {mergedEvents.map((evt) => (
                  <tr key={evt.id}>
                    <td className="py-2.5 px-5 font-mono-num text-slate-500 whitespace-nowrap">
                      {formatDateTime(evt.createdAt, timezone)}
                    </td>
                    <td className="py-2.5 px-4 font-mono-num text-slate-600 whitespace-nowrap">
                      {evt.eventType}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <span
                        className={`font-semibold capitalize ${
                          evt.status === 'failed'
                            ? 'text-red-700'
                            : evt.status === 'duplicate_skipped'
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {evt.status.replace('_', ' ')}
                      </span>
                      {evt.isSynthetic && (
                        <span className="ml-1.5 text-[10px] font-mono-num text-slate-500">
                          [TEST]
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 font-mono-num text-slate-500 whitespace-nowrap">
                      {evt.errorCode || 'OK'}
                    </td>
                    <td className="py-2.5 px-5 text-slate-700 flex items-center gap-1.5">
                      {evt.status === 'processed' && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      )}
                      <span>{evt.errorMessage}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
