import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FlaskConical,
  Info,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatDateTime } from '../lib/validation';
import {
  DEFAULT_GOOGLE_ADS_FIELD_MAPPING,
  fetchGoogleAdsIntegrationConfig,
  fetchIntegrationEvents,
  saveGoogleAdsIntegrationConfig,
  syncCapturedExternalLeadsToFirestore,
  UNASSIGNED_UID,
  upsertIntegrationEvent,
} from '../services/crmService';
import type {
  CapturedExternalLeadPayload,
  Company,
  CompanyMember,
  FollowUp,
  GoogleAdsConnectionStatus,
  GoogleAdsFieldMapping,
  GoogleAdsIntegrationConfig,
  IntegrationEventLog,
  Lead,
  MetaAssignmentMode,
  MetaAutomaticStrategy,
  TenantRole,
} from '../types/crm';

interface GoogleAdsIntegrationPanelProps {
  company: Company;
  role: TenantRole;
  currentUserName: string;
  members: CompanyMember[];
  leads: Lead[];
  followUps: FollowUp[];
  onDataMutated?: () => void;
  onInspectLead?: (leadId: string) => void;
}

interface ServerGoogleAdsStatusResponse {
  companyId: string;
  webhookUrl: string;
  connection: {
    status: GoogleAdsConnectionStatus;
    endpointId: string;
    keyConfigured: boolean;
    keyHint: string;
    defaultCampaignName: string;
    fieldMapping: GoogleAdsFieldMapping;
    assignmentMode: MetaAssignmentMode;
    automaticStrategy: MetaAutomaticStrategy;
    defaultAssigneeUid: string;
    defaultAssigneeName: string;
    lastSubmissionAt: string;
    lastLeadId: string;
    lastCrmLeadId: string;
    totalLeadsCaptured: number;
    lastTestAt: string;
    lastTestStatus: string;
    updatedAt: string;
  };
  events: IntegrationEventLog[];
  pendingCapturedLeads: CapturedExternalLeadPayload[];
}

const GOOGLE_ADS_STATUS_META: Record<
  GoogleAdsConnectionStatus,
  { label: string; bg: string; border: string; text: string }
> = {
  not_configured: {
    label: 'Not Configured',
    bg: 'bg-slate-100',
    border: 'border-slate-300',
    text: 'text-slate-700',
  },
  awaiting_verification: {
    label: 'Awaiting Verification',
    bg: 'bg-amber-50',
    border: 'border-amber-200',
    text: 'text-amber-900',
  },
  connected: {
    label: 'Connected (Verified Delivery)',
    bg: 'bg-emerald-50',
    border: 'border-emerald-200',
    text: 'text-emerald-900',
  },
  error: {
    label: 'Attention Required',
    bg: 'bg-red-50',
    border: 'border-red-200',
    text: 'text-red-900',
  },
};

export function GoogleAdsIntegrationPanel({
  company,
  role,
  currentUserName,
  members,
  leads,
  followUps,
  onDataMutated,
  onInspectLead,
}: GoogleAdsIntegrationPanelProps) {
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

  const [serverStatus, setServerStatus] = useState<ServerGoogleAdsStatusResponse | null>(null);
  const [firestoreConfig, setFirestoreConfig] = useState<GoogleAdsIntegrationConfig | null>(null);
  const [firestoreEvents, setFirestoreEvents] = useState<IntegrationEventLog[]>([]);

  // Shown ONCE immediately after key generation/rotation; never persisted in Firestore or re-fetched
  const [oneTimeWebhookKey, setOneTimeWebhookKey] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<string | null>(null);

  // Editable configuration fields
  const [defaultCampaignName, setDefaultCampaignName] = useState('Google Ads Lead Form');
  const [fieldMapping, setFieldMapping] = useState<GoogleAdsFieldMapping>(
    DEFAULT_GOOGLE_ADS_FIELD_MAPPING
  );
  const [assignmentMode, setAssignmentMode] = useState<MetaAssignmentMode>('automatic');
  const [automaticStrategy, setAutomaticStrategy] =
    useState<MetaAutomaticStrategy>('default_executive');
  const [defaultAssigneeUid, setDefaultAssigneeUid] = useState<string>(UNASSIGNED_UID);

  const syncPendingLeadsIfAny = useCallback(
    async (statusData: ServerGoogleAdsStatusResponse, existingFsCfg: GoogleAdsIntegrationConfig | null) => {
      if (!canSyncLeads || !statusData.pendingCapturedLeads || statusData.pendingCapturedLeads.length === 0) {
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
        await fetch('/api/integrations/google-ads/pending-leads/ack', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ captureIds: syncRes.syncedCaptureIds }),
        });

        const totalDelta = syncRes.createdIds.length;
        const prevCount = existingFsCfg?.totalLeadsCaptured || 0;
        if (isAdmin && syncRes.lastCapturedLead) {
          await saveGoogleAdsIntegrationConfig(company.id, {
            status: statusData.connection.status,
            endpointId: statusData.connection.endpointId,
            keyConfigured: statusData.connection.keyConfigured,
            keyHint: statusData.connection.keyHint,
            lastSubmissionAt: statusData.connection.lastSubmissionAt || existingFsCfg?.lastSubmissionAt || '',
            lastLeadId: syncRes.lastCapturedLead.id,
            totalLeadsCaptured: prevCount + totalDelta,
          });
        }

        // Persist sanitized server events to Firestore audit collection
        for (const evt of statusData.events.slice(0, 10)) {
          await upsertIntegrationEvent(company.id, {
            id: evt.id,
            provider: 'google_ads',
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
    [canSyncLeads, company, currentUserName, followUps, getIdTokenHeader, isAdmin, leads, members, onDataMutated, role]
  );

  const loadState = useCallback(async () => {
    setLoading(true);
    try {
      const [authHeader, fsCfg, fsEvts] = await Promise.all([
        getIdTokenHeader(),
        fetchGoogleAdsIntegrationConfig(company.id),
        fetchIntegrationEvents(company.id, 40),
      ]);

      setFirestoreConfig(fsCfg);
      setFirestoreEvents(fsEvts.filter((e) => e.provider === 'google_ads'));

      const res = await fetch('/api/integrations/google-ads/status', {
        headers: { Authorization: authHeader },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Could not load Google Ads integration status.');
      }
      let data = (await res.json()) as ServerGoogleAdsStatusResponse;

      // Hydrate server config from Firestore if server restarted or roster updated (Admin only)
      if (isAdmin && (fsCfg || roundRobinRoster.length > 0)) {
        const syncCfgRes = await fetch('/api/integrations/google-ads/config', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            hydrateEndpointId: fsCfg?.endpointId || undefined,
            defaultCampaignName: fsCfg?.defaultCampaignName || undefined,
            fieldMapping: fsCfg?.fieldMapping || undefined,
            assignmentMode: fsCfg?.assignmentMode || undefined,
            automaticStrategy: fsCfg?.automaticStrategy || undefined,
            defaultAssigneeUid: fsCfg?.defaultAssigneeUid || undefined,
            defaultAssigneeName: fsCfg?.defaultAssigneeName || undefined,
            roundRobinMembers: roundRobinRoster,
          }),
        });
        if (syncCfgRes.ok) {
          const updated = (await syncCfgRes.json()) as { status?: ServerGoogleAdsStatusResponse };
          if (updated.status) data = updated.status;
        }
      }

      setServerStatus(data);

      const sourceCfg = fsCfg || data.connection;
      setDefaultCampaignName(sourceCfg.defaultCampaignName || 'Google Ads Lead Form');
      setFieldMapping(sourceCfg.fieldMapping || DEFAULT_GOOGLE_ADS_FIELD_MAPPING);
      setAssignmentMode(sourceCfg.assignmentMode || 'automatic');
      setAutomaticStrategy(sourceCfg.automaticStrategy || 'default_executive');
      setDefaultAssigneeUid(sourceCfg.defaultAssigneeUid || UNASSIGNED_UID);

      await syncPendingLeadsIfAny(data, fsCfg);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to load Google Ads settings.',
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
      setFeedback({ type: 'error', text: `Could not copy ${label} to clipboard.` });
    }
  };

  const handleProvisionOrRotateKey = async (keepEndpointId: boolean) => {
    if (!isAdmin) return;
    setBusyAction('provision');
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/google-ads/provision', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ keepEndpointId }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        endpointId?: string;
        webhookUrl?: string;
        webhookKey?: string;
        keyHint?: string;
        status?: ServerGoogleAdsStatusResponse;
        error?: string;
      };
      if (!res.ok || !body.ok || !body.webhookKey) {
        throw new Error(body.error || 'Could not generate Google Ads webhook key.');
      }

      setOneTimeWebhookKey(body.webhookKey);
      if (body.status) setServerStatus(body.status);

      await saveGoogleAdsIntegrationConfig(
        company.id,
        {
          status: 'awaiting_verification',
          endpointId: body.endpointId || '',
          keyConfigured: true,
          keyHint: body.keyHint || '',
          defaultCampaignName,
          fieldMapping,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid,
          defaultAssigneeName:
            activeMembers.find((m) => (m.uid || m.id) === defaultAssigneeUid)?.displayName ||
            'Unassigned',
        },
        {
          action: keepEndpointId ? 'google_ads.rotate_key' : 'google_ads.provision_webhook',
          summary: keepEndpointId
            ? `Rotated Google Ads lead-form webhook key (${body.keyHint}).`
            : `Provisioned tenant-specific Google Ads webhook endpoint (${body.endpointId}).`,
        }
      );

      setFeedback({
        type: 'success',
        text: 'Secure Google Ads webhook key generated and stored encrypted on the server. Copy the key below now — it will not be shown again.',
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to provision Google Ads key.',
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
      const selectedExec = activeMembers.find((m) => (m.uid || m.id) === defaultAssigneeUid);
      const assigneeUid =
        assignmentMode === 'manual' ? UNASSIGNED_UID : defaultAssigneeUid || UNASSIGNED_UID;
      const assigneeName =
        assignmentMode === 'manual'
          ? 'Unassigned'
          : selectedExec?.displayName || 'Unassigned';

      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/google-ads/config', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          defaultCampaignName,
          fieldMapping,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid: assigneeUid,
          defaultAssigneeName: assigneeName,
          roundRobinMembers: roundRobinRoster,
        }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        status?: ServerGoogleAdsStatusResponse;
        error?: string;
      };
      if (!res.ok || !body.ok) {
        throw new Error(body.error || 'Could not save Google Ads mapping.');
      }

      if (body.status) setServerStatus(body.status);

      await saveGoogleAdsIntegrationConfig(
        company.id,
        {
          defaultCampaignName,
          fieldMapping,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid: assigneeUid,
          defaultAssigneeName: assigneeName,
        },
        {
          action: 'google_ads.update_config',
          summary: `Updated Google Ads lead-form field mapping and assignment (${assignmentMode === 'automatic' ? automaticStrategy : 'manual'}).`,
        }
      );

      setFeedback({
        type: 'success',
        text: 'Google Ads field mapping and salesperson assignment rules saved.',
      });
      onDataMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save configuration.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunTest = async (
    scenario:
      | 'valid_lead'
      | 'duplicate_lead_id'
      | 'invalid_key'
      | 'malformed_payload'
      | 'cross_tenant_probe'
  ) => {
    if (!isAdmin) return;
    setBusyAction(`test_${scenario}`);
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/google-ads/test', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ scenario }),
      });
      const body = (await res.json()) as {
        passed?: boolean;
        outcome?: { detail?: string; httpStatus?: number; capturedLead?: CapturedExternalLeadPayload };
        status?: ServerGoogleAdsStatusResponse;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(body.error || 'Google Ads test request failed.');
      }

      if (body.status) {
        setServerStatus(body.status);
        await syncPendingLeadsIfAny(body.status, firestoreConfig);
        onDataMutated?.();
        for (const evt of body.status.events.slice(0, 3)) {
          await upsertIntegrationEvent(company.id, {
            id: evt.id,
            provider: 'google_ads',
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

      const nowIso = new Date().toISOString();
      const summaryText = `${body.passed ? 'PASS' : 'CHECK'} (${scenario}) — ${body.outcome?.detail || 'Completed.'}`;
      await saveGoogleAdsIntegrationConfig(company.id, {
        lastTestAt: nowIso,
        lastTestStatus: summaryText,
      });

      const refreshedEvts = await fetchIntegrationEvents(company.id, 40);
      setFirestoreEvents(refreshedEvts.filter((e) => e.provider === 'google_ads'));

      setFeedback({
        type: body.passed ? 'success' : 'info',
        text: `[TEST SUBMISSION] ${summaryText}`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Test submission failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // Merge server and Firestore event logs deduplicated by id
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

  const effectiveStatus: GoogleAdsConnectionStatus =
    serverStatus?.connection.status || firestoreConfig?.status || 'not_configured';
  const statusMeta = GOOGLE_ADS_STATUS_META[effectiveStatus];
  const keyConfiguredOnServer = Boolean(serverStatus?.connection.keyConfigured);
  const webhookUrl =
    serverStatus?.webhookUrl ||
    (firestoreConfig?.endpointId && typeof window !== 'undefined'
      ? `${window.location.origin}/api/webhooks/google-ads/lead-form/${firestoreConfig.endpointId}`
      : '');
  const keyHint = serverStatus?.connection.keyHint || firestoreConfig?.keyHint || '';
  const lastSubmissionAt =
    serverStatus?.connection.lastSubmissionAt || firestoreConfig?.lastSubmissionAt || '';
  const totalCaptured = Math.max(
    serverStatus?.connection.totalLeadsCaptured || 0,
    firestoreConfig?.totalLeadsCaptured || 0
  );
  const lastLeadId = serverStatus?.connection.lastCrmLeadId || firestoreConfig?.lastLeadId || '';

  return (
    <div className="space-y-6">
      {/* Header & Honest Status Banner */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="font-display text-base font-semibold text-[#142A48]">
                Google Ads Lead-Form Webhook Integration
              </h2>
              <span
                className={`px-2.5 py-0.5 rounded-md border text-[11px] font-semibold ${statusMeta.bg} ${statusMeta.border} ${statusMeta.text}`}
              >
                {statusMeta.label}
              </span>
            </div>
            <p className="text-xs text-slate-600">
              Receive leads directly from official Google Ads Lead Form Assets into{' '}
              <span className="font-medium text-[#142A48]">{company.name}</span> with source{' '}
              <span className="font-mono-num">Google Ads</span> and default temperature{' '}
              <span className="font-medium">Unclassified</span>.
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

        {/* Truthful Scope Notice (Required) */}
        <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 text-xs text-slate-700 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-[#142A48] shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-[#142A48]">
              Scope &amp; Verification Notice — Google Ads Lead Form Assets Only
            </p>
            <p>
              Google Ads lead-form webhook integration captures submissions exclusively from Google
              Ads Lead Form Assets configured with your tenant webhook URL and key. It does{' '}
              <strong>not</strong> automatically retrieve every website enquiry or every Google Ads
              conversion. For enquiries submitted on your own website landing pages (including UTM
              parameters and GCLID), configure{' '}
              <strong>Integrations &rsaquo; Website Forms</strong>.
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

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
          <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Last Verified Submission</p>
            <p className="font-mono-num text-xs font-semibold text-[#142A48] mt-1">
              {lastSubmissionAt ? formatDateTime(lastSubmissionAt, timezone) : 'Awaiting first delivery'}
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
            <p className="text-[11px] font-medium text-slate-500">Captured Google Ads Leads</p>
            <p className="font-mono-num text-lg font-semibold text-[#142A48] mt-0.5">
              {totalCaptured}
            </p>
            <p className="text-[11px] text-slate-500">Deduplicated by provider lead_id</p>
          </div>
          <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Server Key Verification</p>
            <p className="text-xs font-semibold text-[#142A48] mt-1 flex items-center gap-1.5">
              <ShieldCheck
                className={`w-3.5 h-3.5 ${keyConfiguredOnServer ? 'text-emerald-700' : 'text-slate-400'}`}
              />
              <span>
                {keyConfiguredOnServer
                  ? `Active (${keyHint || 'Encrypted'})`
                  : firestoreConfig?.keyConfigured
                    ? 'Key rotation required after server restart'
                    : 'Not yet generated'}
              </span>
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Validated via constant-time server comparison
            </p>
          </div>
        </div>
      </div>

      {/* Step 1: Tenant-Specific Webhook URL & Secure Key */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-slate-500" />
              <span>1. Tenant Webhook URL &amp; Secure Key (google_key)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Paste both values into Google Ads &rsaquo; Lead Form Asset &rsaquo; Lead Delivery
              Option &rsaquo; Webhook. The key is encrypted server-side and never saved in the database.
            </p>
          </div>
          {isAdmin && (
            <div className="flex items-center gap-2 shrink-0">
              {keyConfiguredOnServer && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleProvisionOrRotateKey(true)}
                  className="px-3 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60"
                >
                  {busyAction === 'provision' ? 'Rotating...' : 'Rotate Key Only'}
                </button>
              )}
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleProvisionOrRotateKey(false)}
                className="px-3.5 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-60"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                {busyAction === 'provision'
                  ? 'Generating...'
                  : webhookUrl
                    ? 'Regenerate URL & Key'
                    : 'Generate Webhook URL & Key'}
              </button>
            </div>
          )}
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Tenant-Specific Webhook URL
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                readOnly
                value={webhookUrl || 'Click "Generate Webhook URL & Key" to create your tenant endpoint'}
                className="flex-1 min-w-0 px-3 py-2 text-xs font-mono-num bg-[#F5F7FA] border border-slate-200 rounded-lg text-slate-700"
              />
              <button
                type="button"
                disabled={!webhookUrl}
                onClick={() => void handleCopy('webhook_url', webhookUrl)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>{copiedTarget === 'webhook_url' ? 'Copied' : 'Copy URL'}</span>
              </button>
            </div>
          </div>

          {oneTimeWebhookKey ? (
            <div className="p-4 rounded-lg bg-amber-50 border border-amber-300 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700" />
                  <span>Copy Your Secure Webhook Key (Shown Once Only)</span>
                </p>
                <button
                  type="button"
                  onClick={() => setOneTimeWebhookKey(null)}
                  className="text-xs text-amber-900 underline"
                >
                  I have saved this key
                </button>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  readOnly
                  value={oneTimeWebhookKey}
                  className="flex-1 min-w-0 px-3 py-2 text-xs font-mono-num bg-white border border-amber-300 rounded-lg text-[#142A48]"
                />
                <button
                  type="button"
                  onClick={() => void handleCopy('webhook_key', oneTimeWebhookKey)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedTarget === 'webhook_key' ? 'Copied Key' : 'Copy Key'}</span>
                </button>
              </div>
              <p className="text-[11px] text-amber-900">
                Paste this value into the Google Ads <strong>Key</strong> field (delivered as{' '}
                <code className="font-mono-num">google_key</code>). Once dismissed, you can rotate
                for a fresh key at any time.
              </p>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-lg bg-[#F5F7FA] border border-slate-200 text-xs">
              <span className="text-slate-600">
                Webhook Key Status:{' '}
                <strong className="font-mono-num text-[#142A48]">
                  {keyConfiguredOnServer
                    ? `${keyHint} (encrypted on server — raw secret never returned)`
                    : 'No active key on server'}
                </strong>
              </span>
              {!keyConfiguredOnServer && firestoreConfig?.keyConfigured && isAdmin && (
                <span className="text-amber-800 font-medium">
                  Rotate key to reactivate server verification
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Step 2: Field Mapping & Salesperson Assignment */}
      <form
        onSubmit={handleSaveConfig}
        className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
      >
        <div className="pb-3 border-b border-slate-200">
          <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-500" />
            <span>2. Google Ads Field Mapping &amp; Lead Assignment</span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Map Google Ads <code className="font-mono-num">user_column_data</code> column IDs to
            Neonage CRM lead fields and configure automatic or manual sales assignment.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Customer Name Column ID
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              value={fieldMapping.fullName}
              onChange={(e) => setFieldMapping({ ...fieldMapping, fullName: e.target.value })}
              placeholder="FULL_NAME"
              className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Phone Number Column ID
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              value={fieldMapping.phone}
              onChange={(e) => setFieldMapping({ ...fieldMapping, phone: e.target.value })}
              placeholder="PHONE_NUMBER"
              className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Email Column ID
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              value={fieldMapping.email}
              onChange={(e) => setFieldMapping({ ...fieldMapping, email: e.target.value })}
              placeholder="EMAIL"
              className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              City Column ID
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              value={fieldMapping.city}
              onChange={(e) => setFieldMapping({ ...fieldMapping, city: e.target.value })}
              placeholder="CITY"
              className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Product / Service Column ID
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              value={fieldMapping.productInterest}
              onChange={(e) =>
                setFieldMapping({ ...fieldMapping, productInterest: e.target.value })
              }
              placeholder="PRODUCT_INTEREST or COMPANY_NAME"
              className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Notes / Comments Column ID
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              value={fieldMapping.notesSummary}
              onChange={(e) => setFieldMapping({ ...fieldMapping, notesSummary: e.target.value })}
              placeholder="COMMENTS (optional)"
              className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-100">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Fallback Campaign Label
            </label>
            <input
              type="text"
              disabled={!isAdmin}
              maxLength={120}
              value={defaultCampaignName}
              onChange={(e) => setDefaultCampaignName(e.target.value)}
              placeholder="Google Ads Lead Form"
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg disabled:bg-slate-50"
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Used when webhook omits a numeric campaign_id.
            </p>
          </div>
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
                Automatic — Round-Robin ({roundRobinRoster.length} active reps)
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
              {busyAction === 'save_config' ? 'Saving...' : 'Save Mapping & Assignment'}
            </button>
          </div>
        )}
      </form>

      {/* Step 3: Clearly-Labelled Test Submissions */}
      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-2">
                <FlaskConical className="w-4 h-4 text-slate-500" />
                <span>3. Test Submission &amp; Security Verification</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Verify server-side webhook key validation, duplicate <code className="font-mono-num">lead_id</code>{' '}
                protection, malformed payload rejection, and tenant isolation. Synthetic tests are
                clearly tagged and do <strong>not</strong> mark the integration as Connected.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busyAction !== null || !keyConfiguredOnServer}
              onClick={() => void handleRunTest('valid_lead')}
              className="px-3.5 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1c385e] disabled:opacity-50"
            >
              {busyAction === 'test_valid_lead' ? 'Running...' : 'Send Valid Test Lead'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !keyConfiguredOnServer}
              onClick={() => void handleRunTest('duplicate_lead_id')}
              className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50"
            >
              Test Duplicate lead_id
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !keyConfiguredOnServer}
              onClick={() => void handleRunTest('invalid_key')}
              className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50"
            >
              Test Invalid Key (401)
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !keyConfiguredOnServer}
              onClick={() => void handleRunTest('malformed_payload')}
              className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50"
            >
              Test Malformed Payload (400)
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !keyConfiguredOnServer}
              onClick={() => void handleRunTest('cross_tenant_probe')}
              className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50"
            >
              Test Cross-Tenant Isolation
            </button>
          </div>
        </div>
      )}

      {/* Step 4: Sanitized Error & Delivery History */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#142A48]">
              Google Ads Delivery &amp; Error History ({mergedEvents.length})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Sanitized operational log — customer phone numbers, emails, and webhook keys are never
              stored in event logs.
            </p>
          </div>
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
        </div>

        {mergedEvents.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No Google Ads webhook deliveries or errors recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-5">Time</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Provider Lead ID</th>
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
                    <td className="py-2.5 px-4 font-mono-num text-slate-700 whitespace-nowrap">
                      {evt.providerLeadId || '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono-num text-slate-500 whitespace-nowrap">
                      {evt.errorCode || 'OK'}
                    </td>
                    <td className="py-2.5 px-5 text-slate-700">{evt.errorMessage}</td>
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
