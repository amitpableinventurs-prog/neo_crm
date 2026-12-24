import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FlaskConical,
  Link2,
  Link2Off,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Webhook,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatDateTime } from '../lib/validation';
import { UNASSIGNED_UID } from '../lib/leadImportExport';
import {
  DEFAULT_META_FIELD_MAPPING,
  fetchIntegrationEvents,
  fetchMetaIntegrationConfig,
  saveMetaIntegrationConfig,
  syncCapturedMetaLeadsToFirestore,
  upsertIntegrationEvent,
} from '../services/crmService';
import type {
  CapturedMetaLeadPayload,
  Company,
  CompanyMember,
  FollowUp,
  IntegrationEventLog,
  IntegrationEventStatus,
  IntegrationEventType,
  Lead,
  MetaAssignmentMode,
  MetaAutomaticStrategy,
  MetaConnectionStatus,
  MetaFieldMapping,
  MetaIntegrationConfig,
  MetaLeadFormSummary,
  MetaPageSummary,
  TenantRole,
} from '../types/crm';

interface MetaAdsIntegrationPanelProps {
  company: Company;
  role: TenantRole;
  currentUserName: string;
  members: CompanyMember[];
  leads: Lead[];
  followUps: FollowUp[];
  onDataMutated?: () => void;
  onInspectLead?: (leadId: string) => void;
}

interface ServerEventDto {
  id: string;
  companyId: string;
  provider: 'meta_ads';
  eventType: IntegrationEventType;
  status: IntegrationEventStatus;
  providerLeadId: string;
  pageId: string;
  formId: string;
  errorCode: string;
  errorMessage: string;
  retryCount: number;
  isSynthetic: boolean;
  createdAt: string;
  updatedAt: string;
  canRetry?: boolean;
}

interface ServerMetaStatusResponse {
  companyId: string;
  serverEnv: {
    configured: boolean;
    hasAppId: boolean;
    hasAppSecret: boolean;
    hasVerifyToken: boolean;
    hasEncryptionKey: boolean;
    missingSecrets: string[];
    graphApiVersion: string;
    requiredScopes: string[];
  };
  urls: {
    oauthRedirectUri: string;
    webhookCallbackUrl: string;
  };
  connection: {
    status: MetaConnectionStatus;
    isLiveConnected: boolean;
    metaUserId: string;
    metaAccountName: string;
    connectedPageId: string;
    connectedPageName: string;
    instagramAccountUsername: string;
    webhookSubscribed: boolean;
    selectedFormId: string;
    selectedFormName: string;
    fieldMapping: MetaFieldMapping;
    assignmentMode: MetaAssignmentMode;
    automaticStrategy: MetaAutomaticStrategy;
    defaultAssigneeUid: string;
    defaultAssigneeName: string;
    lastLeadReceivedAt: string;
    lastLeadName: string;
    lastLeadId: string;
    lastCrmLeadId: string;
    totalLeadsCaptured: number;
    lastRealTestAt: string;
    lastRealTestStatus: string;
    lastSyntheticTestAt: string;
    lastSyntheticTestStatus: string;
    updatedAt: string;
  };
  availablePages: MetaPageSummary[];
  events: ServerEventDto[];
  pendingCapturedLeads: CapturedMetaLeadPayload[];
}

interface RealConnectionTestResult {
  isRealConnectionTest: true;
  ok: boolean;
  status: MetaConnectionStatus;
  testedAt: string;
  missingSecrets?: string[];
  grantedPermissions: string[];
  missingPermissions: string[];
  pageSubscribed: boolean;
  detail: string;
}

interface SyntheticTestResult {
  isSyntheticTest: true;
  scenario: string;
  passed: boolean;
  detail: string;
  testedAt: string;
  createdLeadId?: string;
}

const CRM_MAPPING_FIELDS: Array<{
  key: keyof MetaFieldMapping;
  label: string;
  placeholder: string;
  required?: boolean;
}> = [
  { key: 'fullName', label: 'Customer Name', placeholder: 'full_name', required: true },
  { key: 'phone', label: 'Mobile Number', placeholder: 'phone_number', required: true },
  { key: 'alternatePhone', label: 'Alternative Mobile', placeholder: 'alternative_phone' },
  { key: 'email', label: 'Email Address', placeholder: 'email' },
  { key: 'city', label: 'City', placeholder: 'city' },
  {
    key: 'productInterest',
    label: 'Product / Service Interest',
    placeholder: 'product_interest',
  },
  { key: 'notesSummary', label: 'Notes / Comments', placeholder: 'comments' },
];

const STANDARD_META_QUESTION_KEYS = [
  'full_name',
  'first_name',
  'last_name',
  'phone_number',
  'mobile_number',
  'alternative_phone',
  'email',
  'work_email',
  'city',
  'state',
  'product_interest',
  'service_interest',
  'vehicle_model',
  'comments',
  'notes',
];

function isTrustedOAuthOrigin(origin: string): boolean {
  if (typeof window === 'undefined' || !origin) return false;
  return origin === window.location.origin;
}

export function MetaAdsIntegrationPanel({
  company,
  role,
  currentUserName,
  members,
  leads,
  followUps,
  onDataMutated,
  onInspectLead,
}: MetaAdsIntegrationPanelProps) {
  const { getIdTokenHeader } = useAuth();
  const isAdmin = role === 'client_admin';
  const canSyncLeads = role === 'client_admin' || role === 'sales_manager';
  const timezone = company.timezone || 'Asia/Kolkata';

  const activeMembers = useMemo(
    () =>
      members
        .filter((m) => m.status === 'active')
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [members]
  );

  const [loading, setLoading] = useState(true);
  const [serverStatus, setServerStatus] = useState<ServerMetaStatusResponse | null>(null);
  const [firestoreConfig, setFirestoreConfig] = useState<MetaIntegrationConfig | null>(null);
  const [firestoreEvents, setFirestoreEvents] = useState<IntegrationEventLog[]>([]);

  // Form / Mapping / Assignment state
  const [selectedPageId, setSelectedPageId] = useState('');
  const [availableForms, setAvailableForms] = useState<MetaLeadFormSummary[]>([]);
  const [selectedFormId, setSelectedFormId] = useState('');
  const [selectedFormName, setSelectedFormName] = useState('');
  const [fieldMapping, setFieldMapping] = useState<MetaFieldMapping>({
    ...DEFAULT_META_FIELD_MAPPING,
  });
  const [assignmentMode, setAssignmentMode] = useState<MetaAssignmentMode>('automatic');
  const [automaticStrategy, setAutomaticStrategy] =
    useState<MetaAutomaticStrategy>('default_executive');
  const [defaultAssigneeUid, setDefaultAssigneeUid] = useState<string>(UNASSIGNED_UID);

  // UI states
  const [setupGuideExpanded, setSetupGuideExpanded] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(
    null
  );
  const [realTestResult, setRealTestResult] = useState<RealConnectionTestResult | null>(null);
  const [syntheticResult, setSyntheticResult] = useState<SyntheticTestResult | null>(null);
  const [eventFilter, setEventFilter] = useState<'all' | 'failed' | 'live' | 'synthetic'>('all');

  const leadsRef = useRef(leads);
  const followUpsRef = useRef(followUps);
  const membersRef = useRef(members);
  useEffect(() => {
    leadsRef.current = leads;
    followUpsRef.current = followUps;
    membersRef.current = members;
  }, [leads, followUps, members]);

  const syncPendingLeads = useCallback(
    async (
      pending: CapturedMetaLeadPayload[],
      eventsToPersist: ServerEventDto[],
      currentTotalCaptured: number
    ): Promise<{ createdCount: number; updatedCount: number; lastCreatedLeadId?: string }> => {
      if (!canSyncLeads) return { createdCount: 0, updatedCount: 0 };

      // Persist server-generated integration events to Firestore audit log
      for (const evt of eventsToPersist.slice(0, 10)) {
        if (evt.companyId === company.id) {
          await upsertIntegrationEvent(company.id, {
            id: evt.id,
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
      }

      if (pending.length === 0) {
        return { createdCount: 0, updatedCount: 0 };
      }

      const syncRes = await syncCapturedMetaLeadsToFirestore({
        company,
        role,
        capturedLeads: pending,
        existingLeads: leadsRef.current,
        existingFollowUps: followUpsRef.current,
        members: membersRef.current,
        actorName: currentUserName,
      });

      if (syncRes.syncedCaptureIds.length > 0) {
        const authHeader = await getIdTokenHeader();
        await fetch('/api/integrations/meta/pending-leads/ack', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ captureIds: syncRes.syncedCaptureIds }),
        });
      }

      if (isAdmin && syncRes.lastCapturedLead) {
        await saveMetaIntegrationConfig(company.id, {
          lastLeadReceivedAt: syncRes.lastCapturedLead.capturedAt,
          lastLeadName: syncRes.lastCapturedLead.fullName,
          lastLeadId: syncRes.lastCapturedLead.providerLeadId,
          totalLeadsCaptured: Math.max(
            currentTotalCaptured,
            (firestoreConfig?.totalLeadsCaptured || 0) + syncRes.createdIds.length
          ),
        });
      }

      if (syncRes.createdIds.length > 0 || syncRes.updatedIds.length > 0) {
        onDataMutated?.();
      }

      return {
        createdCount: syncRes.createdIds.length,
        updatedCount: syncRes.updatedIds.length,
        lastCreatedLeadId: syncRes.createdIds[0] || syncRes.updatedIds[0],
      };
    },
    [
      canSyncLeads,
      company,
      role,
      currentUserName,
      getIdTokenHeader,
      isAdmin,
      firestoreConfig?.totalLeadsCaptured,
      onDataMutated,
    ]
  );

  const loadMetaStatus = useCallback(
    async (hydrateServerFromFirestore = false) => {
      setLoading(true);
      try {
        const authHeader = await getIdTokenHeader();
        const [apiRes, fsConfig, fsEvents] = await Promise.all([
          fetch('/api/integrations/meta/status', {
            headers: { Authorization: authHeader },
          }),
          fetchMetaIntegrationConfig(company.id),
          canSyncLeads ? fetchIntegrationEvents(company.id) : Promise.resolve([]),
        ]);

        let statusJson: ServerMetaStatusResponse | null = null;
        if (apiRes.ok) {
          statusJson = (await apiRes.json()) as ServerMetaStatusResponse;
        }

        // Hydrate non-secret routing rules (form, field mapping, assignment, round-robin roster)
        // from Firestore into the server routing registry on initial load (never fakes live OAuth token!)
        if (hydrateServerFromFirestore && isAdmin && statusJson) {
          const sourceConfig = fsConfig || statusJson.connection;
          const activeRoster = membersRef.current
            .filter((m) => m.status === 'active')
            .map((m) => ({ uid: m.uid || m.id, displayName: m.displayName }));

          const cfgRes = await fetch('/api/integrations/meta/config', {
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              selectedFormId: sourceConfig.selectedFormId || '',
              selectedFormName: sourceConfig.selectedFormName || '',
              fieldMapping: sourceConfig.fieldMapping || DEFAULT_META_FIELD_MAPPING,
              assignmentMode: sourceConfig.assignmentMode || 'automatic',
              automaticStrategy: sourceConfig.automaticStrategy || 'default_executive',
              defaultAssigneeUid: sourceConfig.defaultAssigneeUid || UNASSIGNED_UID,
              defaultAssigneeName: sourceConfig.defaultAssigneeName || 'Unassigned',
              roundRobinMembers: activeRoster,
              hydratePageId: fsConfig?.connectedPageId || undefined,
              hydratePageName: fsConfig?.connectedPageName || undefined,
            }),
          });
          if (cfgRes.ok) {
            const updated = (await cfgRes.json()) as { status?: ServerMetaStatusResponse };
            if (updated.status) statusJson = updated.status;
          }
        }

        if (statusJson) {
          setServerStatus(statusJson);
          if (!statusJson.serverEnv.configured) {
            setSetupGuideExpanded(true);
          }

          const effectiveConfig = fsConfig;
          setSelectedPageId(
            statusJson.connection.connectedPageId || effectiveConfig?.connectedPageId || ''
          );
          setSelectedFormId(
            statusJson.connection.selectedFormId || effectiveConfig?.selectedFormId || ''
          );
          setSelectedFormName(
            statusJson.connection.selectedFormName || effectiveConfig?.selectedFormName || ''
          );
          setFieldMapping({
            ...DEFAULT_META_FIELD_MAPPING,
            ...(effectiveConfig?.fieldMapping || statusJson.connection.fieldMapping),
          });
          setAssignmentMode(
            effectiveConfig?.assignmentMode || statusJson.connection.assignmentMode || 'automatic'
          );
          setAutomaticStrategy(
            effectiveConfig?.automaticStrategy ||
              statusJson.connection.automaticStrategy ||
              'default_executive'
          );
          setDefaultAssigneeUid(
            effectiveConfig?.defaultAssigneeUid ||
              statusJson.connection.defaultAssigneeUid ||
              UNASSIGNED_UID
          );

          // Auto-sync any pending webhook-captured leads into Firestore
          if (canSyncLeads && statusJson.pendingCapturedLeads.length > 0) {
            const syncSummary = await syncPendingLeads(
              statusJson.pendingCapturedLeads,
              statusJson.events,
              statusJson.connection.totalLeadsCaptured
            );
            if (syncSummary.createdCount > 0 || syncSummary.updatedCount > 0) {
              setFeedback({
                type: 'success',
                text: `Synced ${syncSummary.createdCount} new and ${syncSummary.updatedCount} matched Meta Lead Ads record(s) into your workspace.`,
              });
            }
          }
        }

        setFirestoreConfig(fsConfig);
        setFirestoreEvents(fsEvents);
      } catch (err) {
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'Unable to load Meta Lead Ads configuration.',
        });
      } finally {
        setLoading(false);
      }
    },
    [company.id, getIdTokenHeader, canSyncLeads, isAdmin, syncPendingLeads]
  );

  useEffect(() => {
    void loadMetaStatus(true);
  }, [loadMetaStatus]);

  // Listen for official Meta OAuth popup callback messages
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      const data = event.data as
        | { type?: string; companyId?: string; message?: string }
        | undefined;
      if (!data || !data.type) return;

      if (data.type === 'META_OAUTH_SUCCESS') {
        setFeedback({
          type: 'success',
          text:
            data.message ||
            'Meta account authorized successfully. Select your Facebook Page below to subscribe leadgen webhooks.',
        });
        void loadMetaStatus(false).then(async () => {
          if (isAdmin) {
            const authHeader = await getIdTokenHeader();
            const res = await fetch('/api/integrations/meta/status', {
              headers: { Authorization: authHeader },
            });
            if (res.ok) {
              const latest = (await res.json()) as ServerMetaStatusResponse;
              setServerStatus(latest);
              await saveMetaIntegrationConfig(
                company.id,
                {
                  status: latest.connection.status,
                  metaUserId: latest.connection.metaUserId,
                  metaAccountName: latest.connection.metaAccountName,
                },
                {
                  action: 'META_OAUTH_CONNECTED',
                  summary: `Connected Meta account "${latest.connection.metaAccountName}" (${latest.availablePages.length} authorized Page(s)).`,
                }
              );
              const refreshedFs = await fetchMetaIntegrationConfig(company.id);
              setFirestoreConfig(refreshedFs);
            }
          }
        });
      } else if (data.type === 'META_OAUTH_ERROR') {
        setFeedback({
          type: 'error',
          text: data.message || 'Meta OAuth authorization was cancelled or failed.',
        });
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [company.id, getIdTokenHeader, isAdmin, loadMetaStatus]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setFeedback({ type: 'error', text: 'Clipboard copy failed.' });
    }
  };

  // Connect / Reconnect Meta OAuth Popup
  const handleStartMetaOAuth = async () => {
    if (!isAdmin) return;
    setBusyAction('oauth');
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/meta/oauth/start', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
      });
      const json = (await res.json()) as {
        setupRequired?: boolean;
        authUrl?: string;
        error?: string;
      };

      if (!res.ok) {
        setFeedback({ type: 'error', text: json.error || 'Failed to initiate Meta OAuth.' });
        return;
      }

      if (json.setupRequired || !json.authUrl) {
        setSetupGuideExpanded(true);
        setFeedback({
          type: 'info',
          text:
            json.error ||
            'Setup Required: Configure META_APP_ID, META_APP_SECRET, and META_WEBHOOK_VERIFY_TOKEN on the server before connecting Meta.',
        });
        return;
      }

      const popup = window.open(
        json.authUrl,
        'neonage_meta_oauth',
        'width=620,height=740,scrollbars=yes,resizable=yes'
      );
      if (!popup) {
        setFeedback({
          type: 'error',
          text: 'Browser blocked the Meta OAuth popup. Allow popups for this site and click Connect Meta Account again.',
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to start Meta OAuth flow.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // Disconnect Meta Account
  const handleDisconnect = async () => {
    if (!isAdmin) return;
    setBusyAction('disconnect');
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/meta/disconnect', {
        method: 'POST',
        headers: { Authorization: authHeader },
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        status?: ServerMetaStatusResponse;
      };
      if (!res.ok || !json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Failed to disconnect Meta account.' });
        return;
      }

      if (json.status) {
        setServerStatus(json.status);
      }
      setSelectedPageId('');
      setSelectedFormId('');
      setSelectedFormName('');
      setAvailableForms([]);
      setRealTestResult(null);

      await saveMetaIntegrationConfig(
        company.id,
        {
          status: json.status?.connection.status || 'disconnected',
          metaUserId: '',
          metaAccountName: '',
          connectedPageId: '',
          connectedPageName: '',
          instagramAccountUsername: '',
          webhookSubscribed: false,
          selectedFormId: '',
          selectedFormName: '',
        },
        {
          action: 'META_DISCONNECTED',
          summary: 'Disconnected Meta Lead Ads account, unsubscribed Page, and purged server tokens.',
        }
      );
      const updatedFs = await fetchMetaIntegrationConfig(company.id);
      setFirestoreConfig(updatedFs);

      setFeedback({
        type: 'success',
        text: 'Meta account disconnected and server-side encrypted OAuth tokens removed.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to disconnect Meta.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // Select & Subscribe Facebook Page
  const handleSelectPage = async () => {
    if (!isAdmin || !selectedPageId) return;
    setBusyAction('select_page');
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/meta/select-page', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ pageId: selectedPageId }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        webhookSubscribed?: boolean;
        subscriptionWarning?: string;
        forms?: MetaLeadFormSummary[];
        status?: ServerMetaStatusResponse;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setFeedback({
          type: 'error',
          text: json.error || 'Could not bind and subscribe selected Facebook Page.',
        });
        return;
      }

      if (json.forms) setAvailableForms(json.forms);
      if (json.status) {
        setServerStatus(json.status);
        await saveMetaIntegrationConfig(
          company.id,
          {
            status: json.status.connection.status,
            connectedPageId: json.status.connection.connectedPageId,
            connectedPageName: json.status.connection.connectedPageName,
            instagramAccountUsername: json.status.connection.instagramAccountUsername,
            webhookSubscribed: json.status.connection.webhookSubscribed,
          },
          {
            action: 'META_PAGE_BOUND',
            summary: `Bound Facebook Page "${json.status.connection.connectedPageName}" (${json.status.connection.connectedPageId}) — leadgen webhook subscribed: ${json.webhookSubscribed ? 'Yes' : 'No'}.`,
          }
        );
        const updatedFs = await fetchMetaIntegrationConfig(company.id);
        setFirestoreConfig(updatedFs);
      }

      setFeedback({
        type: json.webhookSubscribed ? 'success' : 'info',
        text: json.webhookSubscribed
          ? `Bound Facebook Page and subscribed to leadgen webhooks (${json.forms?.length || 0} Instant Form(s) loaded).`
          : `Page bound to workspace, but leadgen webhook subscription returned a warning: ${json.subscriptionWarning || 'Verify pages_manage_metadata permission and Business Manager Lead Access.'}`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to subscribe Facebook Page.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // Refresh Lead Forms from Meta Graph API
  const handleRefreshForms = async () => {
    if (!isAdmin || !selectedPageId) return;
    setBusyAction('forms');
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch(
        `/api/integrations/meta/forms/${encodeURIComponent(selectedPageId)}`,
        { headers: { Authorization: authHeader } }
      );
      const json = (await res.json()) as { forms?: MetaLeadFormSummary[]; error?: string };
      if (!res.ok) {
        setFeedback({ type: 'error', text: json.error || 'Could not load Meta Lead Forms.' });
        return;
      }
      setAvailableForms(json.forms || []);
      setFeedback({
        type: 'success',
        text: `Loaded ${(json.forms || []).length} official Instant Form(s) from Meta Graph API.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to refresh Lead Forms.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // Save Form Selection, Field Mapping & Salesperson Assignment Rules
  const handleSaveConfiguration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setBusyAction('save_config');
    setFeedback(null);
    try {
      const chosenMember = activeMembers.find((m) => (m.uid || m.id) === defaultAssigneeUid);
      const resolvedAssigneeUid =
        assignmentMode === 'manual' ? UNASSIGNED_UID : defaultAssigneeUid || UNASSIGNED_UID;
      const resolvedAssigneeName =
        resolvedAssigneeUid === UNASSIGNED_UID
          ? 'Unassigned'
          : chosenMember?.displayName || 'Assigned Sales Executive';

      const roundRobinMembers = activeMembers.map((m) => ({
        uid: m.uid || m.id,
        displayName: m.displayName,
      }));

      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/meta/config', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedFormId,
          selectedFormName,
          fieldMapping,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid: resolvedAssigneeUid,
          defaultAssigneeName: resolvedAssigneeName,
          roundRobinMembers,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        status?: ServerMetaStatusResponse;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Could not update server routing config.' });
        return;
      }

      if (json.status) setServerStatus(json.status);

      await saveMetaIntegrationConfig(
        company.id,
        {
          status: json.status?.connection.status || effectiveStatus,
          selectedFormId,
          selectedFormName,
          fieldMapping,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid: resolvedAssigneeUid,
          defaultAssigneeName: resolvedAssigneeName,
        },
        {
          action: 'META_CONFIG_SAVED',
          summary: `Updated Meta Lead Ads field mapping & assignment (${assignmentMode === 'manual' ? 'Manual queue' : automaticStrategy === 'round_robin' ? 'Automatic Round-Robin' : `Automatic -> ${resolvedAssigneeName}`}).`,
        }
      );

      const updatedFs = await fetchMetaIntegrationConfig(company.id);
      setFirestoreConfig(updatedFs);

      setFeedback({
        type: 'success',
        text: 'Meta Lead Ads form selection, field mapping, and salesperson assignment rules saved.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save Meta Ads configuration.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // REAL Live Meta Graph API Connection Test (NEVER simulates live connection)
  const handleVerifyLiveConnection = async () => {
    if (!isAdmin) return;
    setBusyAction('verify_live');
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch('/api/integrations/meta/verify-live', {
        method: 'POST',
        headers: { Authorization: authHeader },
      });
      const json = (await res.json()) as RealConnectionTestResult & { error?: string };
      if (!res.ok) {
        setFeedback({
          type: 'error',
          text: json.error || 'Live Meta verification request failed.',
        });
        return;
      }

      setRealTestResult(json);

      await saveMetaIntegrationConfig(company.id, {
        status: json.status,
        webhookSubscribed: json.pageSubscribed,
        lastRealTestAt: json.testedAt,
        lastRealTestStatus: json.ok ? 'VERIFIED_LIVE' : json.status.toUpperCase(),
      });
      const updatedFs = await fetchMetaIntegrationConfig(company.id);
      setFirestoreConfig(updatedFs);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Live Meta Graph API test failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // SYNTHETIC Webhook Event Simulator (Clearly labelled — NEVER alters live connection status)
  const handleRunSyntheticTest = async (
    scenario:
      | 'facebook_lead'
      | 'instagram_lead'
      | 'duplicate_leadgen'
      | 'invalid_signature'
      | 'unmapped_page'
      | 'transient_failure'
  ) => {
    if (!isAdmin) return;
    setBusyAction(`syn_${scenario}`);
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      // Ensure server has up-to-date active sales team before running assignment rules
      await fetch('/api/integrations/meta/config', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedFormId,
          selectedFormName,
          fieldMapping,
          assignmentMode,
          automaticStrategy,
          defaultAssigneeUid: assignmentMode === 'manual' ? UNASSIGNED_UID : defaultAssigneeUid,
          defaultAssigneeName:
            assignmentMode === 'manual'
              ? 'Unassigned'
              : activeMembers.find((m) => (m.uid || m.id) === defaultAssigneeUid)?.displayName ||
                'Unassigned',
          roundRobinMembers: activeMembers.map((m) => ({
            uid: m.uid || m.id,
            displayName: m.displayName,
          })),
        }),
      });

      const res = await fetch('/api/integrations/meta/synthetic-test', {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ scenario }),
      });
      const json = (await res.json()) as {
        passed?: boolean;
        scenario?: string;
        outcome?: {
          detail: string;
          events: ServerEventDto[];
          capturedLeads: CapturedMetaLeadPayload[];
        };
        status?: ServerMetaStatusResponse;
        error?: string;
      };

      if (!res.ok) {
        setFeedback({ type: 'error', text: json.error || 'Synthetic webhook test failed.' });
        return;
      }

      let createdLeadId: string | undefined;
      if (json.status) {
        setServerStatus(json.status);
        const syncSummary = await syncPendingLeads(
          json.status.pendingCapturedLeads,
          json.outcome?.events || [],
          json.status.connection.totalLeadsCaptured
        );
        createdLeadId = syncSummary.lastCreatedLeadId;
        if (!createdLeadId && json.outcome?.capturedLeads.length) {
          createdLeadId = json.status.connection.lastCrmLeadId || undefined;
        }
        onDataMutated?.();
      }

      const testedAt = new Date().toISOString();
      const detail = json.outcome?.detail || 'Synthetic test completed.';
      setSyntheticResult({
        isSyntheticTest: true,
        scenario,
        passed: Boolean(json.passed),
        detail,
        testedAt,
        createdLeadId,
      });

      await saveMetaIntegrationConfig(company.id, {
        lastSyntheticTestAt: testedAt,
        lastSyntheticTestStatus: `${json.passed ? 'PASS' : 'CHECK'} (${scenario})`,
      });
      const [updatedFs, updatedEvents] = await Promise.all([
        fetchMetaIntegrationConfig(company.id),
        fetchIntegrationEvents(company.id),
      ]);
      setFirestoreConfig(updatedFs);
      setFirestoreEvents(updatedEvents);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Synthetic webhook test failed.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // Retry a Failed Event (idempotent)
  const handleRetryEvent = async (eventId: string) => {
    if (!isAdmin) return;
    setBusyAction(`retry_${eventId}`);
    setFeedback(null);
    try {
      const authHeader = await getIdTokenHeader();
      const res = await fetch(
        `/api/integrations/meta/events/${encodeURIComponent(eventId)}/retry`,
        {
          method: 'POST',
          headers: { Authorization: authHeader },
        }
      );
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        event?: ServerEventDto;
        capturedLead?: CapturedMetaLeadPayload;
        savedLead?: { leadId: string; outcome: 'created' | 'matched' | 'duplicate' };
        status?: ServerMetaStatusResponse;
      };

      if (json.status) setServerStatus(json.status);

      if (json.event) {
        await upsertIntegrationEvent(company.id, {
          id: json.event.id,
          eventType: json.event.eventType,
          status: json.event.status,
          providerLeadId: json.event.providerLeadId,
          pageId: json.event.pageId,
          formId: json.event.formId,
          errorCode: json.event.errorCode,
          errorMessage: json.event.errorMessage,
          retryCount: json.event.retryCount,
          isSynthetic: json.event.isSynthetic,
        });
      }

      if (!res.ok || !json.ok) {
        setFeedback({
          type: 'error',
          text: json.error || 'Retry did not succeed yet. Event remains logged for follow-up.',
        });
      } else {
        const syncSummary = await syncPendingLeads(
          json.status?.pendingCapturedLeads || [],
          json.event ? [json.event] : [],
          json.status?.connection.totalLeadsCaptured || 0
        );
        const created = syncSummary.createdCount + (json.savedLead?.outcome === 'created' ? 1 : 0);
        const updated = syncSummary.updatedCount + (json.savedLead?.outcome === 'matched' ? 1 : 0);
        onDataMutated?.();
        setFeedback({
          type: 'success',
          text: `Failed event ${eventId} recovered cleanly (${created} lead created, ${updated} updated).`,
        });
      }

      const updatedEvents = await fetchIntegrationEvents(company.id);
      setFirestoreEvents(updatedEvents);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to retry event.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  // Derived display values (Server live state takes precedence for connection/secrets; Firestore preserves history across restarts)
  const serverEnv = serverStatus?.serverEnv;
  const effectiveStatus: MetaConnectionStatus =
    serverStatus?.connection.status || firestoreConfig?.status || 'setup_required';
  const isLiveConnected = Boolean(serverStatus?.connection.isLiveConnected);
  const connectedAccountName =
    serverStatus?.connection.metaAccountName || firestoreConfig?.metaAccountName || '';
  const connectedPageName =
    serverStatus?.connection.connectedPageName || firestoreConfig?.connectedPageName || '';
  const connectedPageId =
    serverStatus?.connection.connectedPageId || firestoreConfig?.connectedPageId || '';
  const instagramUsername =
    serverStatus?.connection.instagramAccountUsername ||
    firestoreConfig?.instagramAccountUsername ||
    '';
  const webhookSubscribed = Boolean(
    serverStatus?.connection.webhookSubscribed ?? firestoreConfig?.webhookSubscribed
  );
  const lastLeadReceivedAt =
    serverStatus?.connection.lastLeadReceivedAt || firestoreConfig?.lastLeadReceivedAt || '';
  const lastLeadName = serverStatus?.connection.lastLeadName || firestoreConfig?.lastLeadName || '';
  const lastLeadProviderId =
    serverStatus?.connection.lastLeadId || firestoreConfig?.lastLeadId || '';
  const totalLeadsCaptured = Math.max(
    serverStatus?.connection.totalLeadsCaptured || 0,
    firestoreConfig?.totalLeadsCaptured || 0
  );

  // Resolve exact runtime URLs (never placeholders)
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const oauthRedirectUri =
    serverStatus?.urls.oauthRedirectUri && !serverStatus.urls.oauthRedirectUri.includes('localhost')
      ? serverStatus.urls.oauthRedirectUri
      : currentOrigin
        ? `${currentOrigin}/api/integrations/meta/oauth/callback`
        : serverStatus?.urls.oauthRedirectUri || '/api/integrations/meta/oauth/callback';
  const webhookCallbackUrl =
    serverStatus?.urls.webhookCallbackUrl &&
    !serverStatus.urls.webhookCallbackUrl.includes('localhost')
      ? serverStatus.urls.webhookCallbackUrl
      : currentOrigin
        ? `${currentOrigin}/api/webhooks/meta/leadgen`
        : serverStatus?.urls.webhookCallbackUrl || '/api/webhooks/meta/leadgen';

  // Merge server events + Firestore persisted events (deduped by id)
  const mergedEvents = useMemo(() => {
    const byId = new Map<
      string,
      {
        id: string;
        eventType: IntegrationEventType;
        status: IntegrationEventStatus;
        providerLeadId: string;
        pageId: string;
        formId: string;
        errorCode: string;
        errorMessage: string;
        retryCount: number;
        isSynthetic: boolean;
        createdAt: unknown;
        canRetry: boolean;
      }
    >();

    for (const fe of firestoreEvents) {
      byId.set(fe.id, {
        id: fe.id,
        eventType: fe.eventType,
        status: fe.status,
        providerLeadId: fe.providerLeadId,
        pageId: fe.pageId,
        formId: fe.formId,
        errorCode: fe.errorCode,
        errorMessage: fe.errorMessage,
        retryCount: fe.retryCount,
        isSynthetic: fe.isSynthetic,
        createdAt: fe.createdAt,
        canRetry: false,
      });
    }

    for (const se of serverStatus?.events || []) {
      byId.set(se.id, {
        id: se.id,
        eventType: se.eventType,
        status: se.status,
        providerLeadId: se.providerLeadId,
        pageId: se.pageId,
        formId: se.formId,
        errorCode: se.errorCode,
        errorMessage: se.errorMessage,
        retryCount: se.retryCount,
        isSynthetic: se.isSynthetic,
        createdAt: se.createdAt,
        canRetry: Boolean(se.canRetry),
      });
    }

    const list = Array.from(byId.values());
    list.sort((a, b) => {
      const toMs = (v: unknown): number => {
        if (!v) return 0;
        if (typeof v === 'string') return new Date(v).getTime() || 0;
        if (typeof v === 'object' && v !== null && 'toMillis' in v) {
          return (v as { toMillis: () => number }).toMillis();
        }
        return 0;
      };
      return toMs(b.createdAt) - toMs(a.createdAt);
    });
    return list;
  }, [firestoreEvents, serverStatus?.events]);

  const failedEventCount = useMemo(
    () => mergedEvents.filter((e) => e.status === 'failed').length,
    [mergedEvents]
  );

  const filteredEvents = useMemo(() => {
    if (eventFilter === 'failed') return mergedEvents.filter((e) => e.status === 'failed');
    if (eventFilter === 'live') return mergedEvents.filter((e) => !e.isSynthetic);
    if (eventFilter === 'synthetic') return mergedEvents.filter((e) => e.isSynthetic);
    return mergedEvents;
  }, [mergedEvents, eventFilter]);

  const questionKeySuggestions = useMemo(() => {
    const keys = new Set<string>(STANDARD_META_QUESTION_KEYS);
    const chosenForm = availableForms.find((f) => f.id === selectedFormId);
    for (const q of chosenForm?.questions || []) {
      if (q.key) keys.add(q.key);
    }
    return Array.from(keys);
  }, [availableForms, selectedFormId]);

  const statusBadge = useMemo(() => {
    if (effectiveStatus === 'connected' && isLiveConnected) {
      return {
        label: 'Connected (Live Meta Graph API)',
        classes: 'bg-emerald-50 text-emerald-900 border-emerald-200',
        dot: 'bg-emerald-600',
      };
    }
    if (effectiveStatus === 'error') {
      return {
        label: 'Error — Action Required',
        classes: 'bg-red-50 text-red-900 border-red-200',
        dot: 'bg-red-600',
      };
    }
    if (effectiveStatus === 'disconnected') {
      return {
        label: 'Disconnected — Ready to Connect',
        classes: 'bg-slate-100 text-slate-800 border-slate-300',
        dot: 'bg-slate-500',
      };
    }
    return {
      label: 'Setup Required',
      classes: 'bg-amber-50 text-amber-900 border-amber-200',
      dot: 'bg-amber-600',
    };
  }, [effectiveStatus, isLiveConnected]);

  const lastCapturedMatchingLead = useMemo(
    () => (lastLeadProviderId ? leads.find((l) => l.metaLeadId === lastLeadProviderId) : undefined),
    [leads, lastLeadProviderId]
  );

  return (
    <div className="space-y-6">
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

      {/* 1. Connection Header & Health Summary */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pb-5 border-b border-slate-200">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="font-display text-base font-semibold text-[#142A48]">
                Meta Lead Ads Integration (Facebook & Instagram Instant Forms)
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-[11px] font-semibold ${statusBadge.classes}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dot}`} />
                <span>{statusBadge.label}</span>
              </span>
            </div>
            <p className="text-xs text-slate-600 max-w-2xl">
              Official Meta Graph API ({serverEnv?.graphApiVersion || 'v21.0'}) integration with
              HMAC-SHA256 webhook verification, encrypted server-side token storage, and strict
              Page-to-tenant workspace routing for <span className="font-medium">{company.name}</span>.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              type="button"
              disabled={loading || busyAction !== null}
              onClick={() => void loadMetaStatus(false)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            {isAdmin && (
              <>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleStartMetaOAuth()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg disabled:opacity-50"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Link2 className="w-3.5 h-3.5" />
                  <span>
                    {busyAction === 'oauth'
                      ? 'Opening Meta...'
                      : isLiveConnected
                        ? 'Reconnect Meta Account'
                        : 'Connect Meta Account'}
                  </span>
                </button>

                {(isLiveConnected || connectedPageId) && (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleDisconnect()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50"
                  >
                    <Link2Off className="w-3.5 h-3.5" />
                    <span>{busyAction === 'disconnect' ? 'Disconnecting...' : 'Disconnect'}</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {!isAdmin && (
          <div className="p-3 rounded-lg bg-[#F5F7FA] border border-slate-200 text-xs text-slate-600">
            Read-only view. Only your workspace Client Administrator can authorize Meta OAuth,
            change Page/Form bindings, or edit field mapping rules.
          </div>
        )}

        {/* Health KPI Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Authorized Meta Account</p>
            <p className="text-sm font-semibold text-[#142A48] mt-1 truncate">
              {connectedAccountName || 'Not Connected'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {isLiveConnected
                ? 'Encrypted server token active'
                : serverEnv?.configured
                  ? 'Awaiting OAuth authorization'
                  : 'Server Meta App credentials required'}
            </p>
          </div>

          <div className="p-4 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Connected Facebook Page</p>
            <p className="text-sm font-semibold text-[#142A48] mt-1 truncate">
              {connectedPageName || 'None Selected'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 font-mono-num truncate">
              {connectedPageId ? `ID: ${connectedPageId}` : 'Bind Page after OAuth'}
              {instagramUsername ? ` · IG @${instagramUsername}` : ''}
            </p>
          </div>

          <div className="p-4 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Last Successful Lead Received</p>
            <p className="text-sm font-semibold text-[#142A48] mt-1 truncate">
              {lastLeadName || 'No leads received yet'}
            </p>
            <div className="flex items-center justify-between gap-2 mt-0.5">
              <p className="text-[11px] text-slate-500 font-mono-num truncate">
                {lastLeadReceivedAt ? formatDateTime(lastLeadReceivedAt, timezone) : '—'}
              </p>
              {lastCapturedMatchingLead && onInspectLead && (
                <button
                  type="button"
                  onClick={() => onInspectLead(lastCapturedMatchingLead.id)}
                  className="text-[11px] font-medium text-[#142A48] underline shrink-0"
                >
                  Open Lead
                </button>
              )}
            </div>
          </div>

          <div className="p-4 rounded-lg bg-[#F5F7FA] border border-slate-200">
            <p className="text-[11px] font-medium text-slate-500">Webhook Health & Volume</p>
            <p className="font-mono-num text-sm font-semibold text-[#142A48] mt-1">
              {totalLeadsCaptured} Captured ·{' '}
              <span className={failedEventCount > 0 ? 'text-red-700' : 'text-emerald-700'}>
                {failedEventCount} Failed
              </span>
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              leadgen webhook: {webhookSubscribed ? 'Subscribed' : 'Not subscribed'}
            </p>
          </div>
        </div>
      </div>

      {/* 2. Setup Required / Official Meta Developer App Configuration Checklist */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <button
          type="button"
          onClick={() => setSetupGuideExpanded((v) => !v)}
          className="w-full px-6 py-4 flex items-center justify-between gap-4 text-left hover:bg-slate-50/70 transition-colors"
        >
          <div className="flex items-center gap-2.5">
            {serverEnv?.configured ? (
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            )}
            <div>
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                {serverEnv?.configured
                  ? 'Meta Developer App Endpoints & Server Secrets (Configured)'
                  : 'Setup Required — Meta Developer App & Server Secret Configuration'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {serverEnv?.configured
                  ? 'All required server environment secrets are present. View exact OAuth & Webhook URLs.'
                  : `Missing server secrets: ${(serverEnv?.missingSecrets || ['META_APP_ID', 'META_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN']).join(', ')}. Live Meta OAuth & webhooks require these server-side environment variables.`}
              </p>
            </div>
          </div>
          {setupGuideExpanded ? (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        {setupGuideExpanded && (
          <div className="px-6 pb-6 pt-2 border-t border-slate-200 space-y-5 text-xs">
            {/* Server Env Checklist */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                { key: 'META_APP_ID', ok: Boolean(serverEnv?.hasAppId), required: true },
                { key: 'META_APP_SECRET', ok: Boolean(serverEnv?.hasAppSecret), required: true },
                {
                  key: 'META_WEBHOOK_VERIFY_TOKEN',
                  ok: Boolean(serverEnv?.hasVerifyToken),
                  required: true,
                },
                {
                  key: 'META_TOKEN_ENCRYPTION_KEY',
                  ok: Boolean(serverEnv?.hasEncryptionKey),
                  required: false,
                },
              ].map((item) => (
                <div
                  key={item.key}
                  className="p-3 rounded-lg bg-[#F5F7FA] border border-slate-200 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="font-mono-num font-semibold text-[#142A48] truncate">{item.key}</p>
                    <p className="text-[11px] text-slate-500">
                      {item.required ? 'Required on server' : 'Recommended (AES-256)'}
                    </p>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                      item.ok
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : item.required
                          ? 'bg-amber-50 text-amber-900 border border-amber-200'
                          : 'bg-slate-100 text-slate-600 border border-slate-200'
                    }`}
                  >
                    {item.ok ? 'Set' : item.required ? 'Missing' : 'Auto'}
                  </span>
                </div>
              ))}
            </div>

            {/* Copyable Exact Runtime URLs */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block font-medium text-[#142A48]">
                  Valid OAuth Redirect URI (Meta App → Facebook Login → Settings)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={oauthRedirectUri}
                    className="flex-1 min-w-0 px-3 py-2 font-mono-num text-[11px] bg-[#F5F7FA] border border-slate-200 rounded-lg text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText('oauth', oauthRedirectUri)}
                    className="inline-flex items-center gap-1 px-3 py-2 font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{copiedKey === 'oauth' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block font-medium text-[#142A48]">
                  Leadgen Webhook Callback URL (Meta App → Webhooks → Page → leadgen)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={webhookCallbackUrl}
                    className="flex-1 min-w-0 px-3 py-2 font-mono-num text-[11px] bg-[#F5F7FA] border border-slate-200 rounded-lg text-slate-700"
                  />
                  <button
                    type="button"
                    onClick={() => void copyText('webhook', webhookCallbackUrl)}
                    className="inline-flex items-center gap-1 px-3 py-2 font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{copiedKey === 'webhook' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Official Meta Configuration Steps */}
            <div className="p-4 rounded-lg bg-[#F5F7FA] border border-slate-200 space-y-2 text-slate-700">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="font-semibold text-[#142A48]">
                  Official Meta Lead Ads App Review & Setup Checklist
                </p>
                <a
                  href="https://developers.facebook.com/docs/marketing-api/guides/lead-ads/"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[#142A48] font-medium hover:underline"
                >
                  <span>Official Meta Lead Ads Docs</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <ol className="list-decimal list-inside space-y-1 text-[11px] leading-relaxed">
                <li>
                  Create a Business App in Meta for Developers, add <strong>Facebook Login for Business</strong> and <strong>Webhooks</strong> products, and configure the exact OAuth Redirect URI and Webhook Callback URL shown above.
                </li>
                <li>
                  Configure server-side environment secrets <code className="font-mono-num">META_APP_ID</code>, <code className="font-mono-num">META_APP_SECRET</code>, <code className="font-mono-num">META_WEBHOOK_VERIFY_TOKEN</code>, and a 32-byte hex <code className="font-mono-num">META_TOKEN_ENCRYPTION_KEY</code> in Cloud Run / AI Studio Secrets (never in frontend code).
                </li>
                <li>
                  Subscribe the <strong>Page</strong> webhook object to the <code className="font-mono-num">leadgen</code> field. Meta sends <code className="font-mono-num">X-Hub-Signature-256</code> on every POST event, which Neonage CRM verifies cryptographically using raw request bytes.
                </li>
                <li>
                  Request Meta App Review for Advanced Access on:{' '}
                  <code className="font-mono-num">
                    {(serverEnv?.requiredScopes || []).join(', ')}
                  </code>
                  . In Meta Business Suite → Integrations → Leads Access, assign your Meta App CRM access to each client&apos;s Facebook Page (Instagram Instant Forms route automatically through the linked Facebook Page).
                </li>
              </ol>
            </div>
          </div>
        )}
      </div>

      {/* 3. Page Selection, Lead Form Selection, Field Mapping & Salesperson Assignment */}
      <form
        onSubmit={handleSaveConfiguration}
        className="bg-white border border-slate-200 rounded-xl p-6 space-y-6"
      >
        <div className="pb-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[#142A48]" />
            <div>
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                Page Binding, Instant Form Mapping & Lead Assignment Rules
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                All newly captured Meta leads are tagged <span className="font-medium">Source: Meta Ads</span>, start as{' '}
                <span className="font-medium">Unclassified</span> temperature, preserve campaign/ad/form attribution, and trigger automatic follow-up tasks when assigned.
              </p>
            </div>
          </div>
        </div>

        {/* Step A: Facebook Page & Instant Form Selection */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-[#142A48]">
              1. Facebook Page Selection (Tenant Binding)
            </label>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <select
                aria-label="Select authorized Facebook Page"
                disabled={!isAdmin || (serverStatus?.availablePages.length || 0) === 0}
                value={selectedPageId}
                onChange={(e) => setSelectedPageId(e.target.value)}
                className="sm:flex-1 min-w-0 px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
              >
                <option value="">
                  {(serverStatus?.availablePages.length || 0) === 0
                    ? 'Connect Meta Account via OAuth to load Pages'
                    : 'Choose an authorized Facebook Page...'}
                </option>
                {(serverStatus?.availablePages || []).map((page) => (
                  <option key={page.id} value={page.id}>
                    {page.name} ({page.id})
                    {page.instagramUsername ? ` · IG @${page.instagramUsername}` : ''}
                  </option>
                ))}
              </select>
              {isAdmin && (
                <button
                  type="button"
                  disabled={!selectedPageId || busyAction !== null || !isLiveConnected}
                  onClick={() => void handleSelectPage()}
                  className="px-3.5 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1b365c] disabled:opacity-50 whitespace-nowrap"
                >
                  {busyAction === 'select_page' ? 'Subscribing...' : 'Bind & Subscribe'}
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-500">
              Each Facebook Page can only be bound to one CRM tenant workspace. Incoming webhooks
              resolve the tenant strictly from this server-side Page binding.
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-xs font-semibold text-[#142A48]">
                2. Instant Lead Form Selection
              </label>
              {isAdmin && isLiveConnected && selectedPageId && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleRefreshForms()}
                  className="text-[11px] font-medium text-[#142A48] hover:underline"
                >
                  {busyAction === 'forms' ? 'Loading Forms...' : 'Refresh Forms from Meta'}
                </button>
              )}
            </div>

            {availableForms.length > 0 ? (
              <select
                aria-label="Select Meta Instant Form"
                disabled={!isAdmin}
                value={selectedFormId}
                onChange={(e) => {
                  const id = e.target.value;
                  const match = availableForms.find((f) => f.id === id);
                  setSelectedFormId(id);
                  setSelectedFormName(match?.name || '');
                }}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
              >
                <option value="">All Instant Forms on Connected Page</option>
                {availableForms.map((form) => (
                  <option key={form.id} value={form.id}>
                    {form.name} ({form.status} · {form.leadsCount} leads)
                  </option>
                ))}
              </select>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  disabled={!isAdmin}
                  maxLength={64}
                  value={selectedFormId}
                  onChange={(e) => setSelectedFormId(e.target.value)}
                  placeholder="All forms (or enter Form ID)"
                  className="px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
                <input
                  type="text"
                  disabled={!isAdmin}
                  maxLength={160}
                  value={selectedFormName}
                  onChange={(e) => setSelectedFormName(e.target.value)}
                  placeholder="Form display label (optional)"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
            )}
            <p className="text-[11px] text-slate-500">
              Leave Form ID blank to capture leads from every active Facebook & Instagram Instant
              Form on the connected Page.
            </p>
          </div>
        </div>

        {/* Step B: Form Field Mapping */}
        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-[#142A48]">
                3. Instant Form Field Mapping
              </h4>
              <p className="text-[11px] text-slate-500">
                Map Meta Instant Form question keys to Neonage CRM lead fields. Unmapped custom
                questions are preserved automatically in Lead Notes.
              </p>
            </div>
            {isAdmin && (
              <button
                type="button"
                onClick={() => setFieldMapping({ ...DEFAULT_META_FIELD_MAPPING })}
                className="text-xs font-medium text-[#142A48] hover:underline shrink-0"
              >
                Reset Defaults
              </button>
            )}
          </div>

          <datalist id="meta-question-key-suggestions">
            {questionKeySuggestions.map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {CRM_MAPPING_FIELDS.map((field) => (
              <div
                key={field.key}
                className="p-3 rounded-lg bg-[#F5F7FA] border border-slate-200 space-y-1"
              >
                <label className="block text-[11px] font-semibold text-[#142A48]">
                  {field.label}
                  {field.required && <span className="text-red-600 ml-0.5">*</span>}
                </label>
                <input
                  type="text"
                  list="meta-question-key-suggestions"
                  disabled={!isAdmin}
                  maxLength={80}
                  value={fieldMapping[field.key]}
                  onChange={(e) =>
                    setFieldMapping((prev) => ({
                      ...prev,
                      [field.key]: e.target.value,
                    }))
                  }
                  placeholder={field.placeholder}
                  className="w-full px-2.5 py-1.5 text-xs font-mono-num bg-white border border-slate-300 rounded-md disabled:bg-slate-100"
                />
              </div>
            ))}
          </div>
        </div>

        {/* Step C: Salesperson Assignment Rules */}
        <div className="pt-4 border-t border-slate-100 space-y-3">
          <div>
            <h4 className="text-xs font-semibold text-[#142A48]">
              4. Salesperson Assignment & Follow-Up Automation
            </h4>
            <p className="text-[11px] text-slate-500">
              Choose whether incoming Meta leads are assigned automatically (triggering an instant
              follow-up task & executive notification) or held unassigned for manual review.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Assignment Mode
              </label>
              <select
                aria-label="Lead assignment mode"
                disabled={!isAdmin}
                value={assignmentMode}
                onChange={(e) => setAssignmentMode(e.target.value as MetaAssignmentMode)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
              >
                <option value="automatic">Automatic Assignment</option>
                <option value="manual">Manual Assignment (Unassigned Queue)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Automatic Routing Strategy
              </label>
              <select
                aria-label="Automatic routing strategy"
                disabled={!isAdmin || assignmentMode === 'manual'}
                value={automaticStrategy}
                onChange={(e) => setAutomaticStrategy(e.target.value as MetaAutomaticStrategy)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
              >
                <option value="default_executive">Assign to Default Salesperson</option>
                <option value="round_robin">
                  Round-Robin Across Active Team ({activeMembers.length})
                </option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Default Salesperson
              </label>
              <select
                aria-label="Default salesperson"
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
        </div>

        {isAdmin && (
          <div className="pt-4 border-t border-slate-200 flex justify-end">
            <button
              type="submit"
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-medium text-white rounded-lg disabled:opacity-50"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <Save className="w-3.5 h-3.5" />
              <span>
                {busyAction === 'save_config' ? 'Saving...' : 'Save Meta Integration Settings'}
              </span>
            </button>
          </div>
        )}
      </form>

      {/* 4. Separated Testing Panels: Real Live Connection Test vs Synthetic Webhook Pipeline Tests */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Panel A: REAL Live Connection Verification */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="inline-block px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-semibold uppercase tracking-wide text-emerald-800 mb-1.5">
                Real Connection Test · Live Meta Graph API
              </span>
              <h3 className="font-display text-sm font-semibold text-[#142A48]">
                Verify Live Meta Credentials & Permissions
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Calls Meta Graph API <code className="font-mono-num">/me/permissions</code> and{' '}
                <code className="font-mono-num">/subscribed_apps</code> using server-encrypted
                tokens. Never fakes a live connection.
              </p>
            </div>
          </div>

          {isAdmin && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleVerifyLiveConnection()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#142A48] rounded-lg hover:bg-[#1b365c] disabled:opacity-50"
            >
              <Webhook className="w-3.5 h-3.5" />
              <span>
                {busyAction === 'verify_live'
                  ? 'Testing Live Meta API...'
                  : 'Run Live Meta Graph API Test'}
              </span>
            </button>
          )}

          {realTestResult ? (
            <div
              className={`p-3.5 rounded-lg border text-xs space-y-1.5 ${
                realTestResult.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span className="inline-flex items-center gap-1.5">
                  {realTestResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-amber-700" />
                  )}
                  <span>
                    {realTestResult.ok
                      ? 'LIVE CONNECTION VERIFIED'
                      : realTestResult.status === 'setup_required'
                        ? 'SETUP REQUIRED (NO LIVE CREDENTIALS)'
                        : 'LIVE CONNECTION NOT READY'}
                  </span>
                </span>
                <span className="font-mono-num text-[11px] opacity-80">
                  {formatDateTime(realTestResult.testedAt, timezone)}
                </span>
              </div>
              <p className="leading-relaxed">{realTestResult.detail}</p>
              {realTestResult.missingPermissions.length > 0 && (
                <p className="text-[11px] font-mono-num">
                  Missing scopes: {realTestResult.missingPermissions.join(', ')}
                </p>
              )}
            </div>
          ) : (
            <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 text-xs text-slate-600">
              {firestoreConfig?.lastRealTestAt
                ? `Last live test: ${firestoreConfig.lastRealTestStatus} (${formatDateTime(firestoreConfig.lastRealTestAt, timezone)}).`
                : 'No live Meta Graph API verification run yet in this workspace.'}
            </div>
          )}
        </div>

        {/* Panel B: Clearly Labelled SYNTHETIC Webhook Tests */}
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div>
            <span className="inline-block px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-semibold uppercase tracking-wide text-amber-900 mb-1.5">
              Synthetic Test Suite · Simulated Webhook Events (Not a Live Meta Connection)
            </span>
            <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-1.5">
              <FlaskConical className="w-4 h-4 text-amber-700" />
              <span>Verify 12-Step Ingestion, HMAC Security & Retry Handling</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Dispatches clearly labelled <code className="font-mono-num">[SYNTHETIC]</code>{' '}
              signed webhook payloads through the exact server pipeline without claiming live Meta
              OAuth connectivity.
            </p>
          </div>

          {isAdmin ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleRunSyntheticTest('facebook_lead')}
                className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 text-left disabled:opacity-50"
              >
                {busyAction === 'syn_facebook_lead'
                  ? 'Sending...'
                  : '1. Synthetic Facebook Lead'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleRunSyntheticTest('instagram_lead')}
                className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 text-left disabled:opacity-50"
              >
                {busyAction === 'syn_instagram_lead'
                  ? 'Sending...'
                  : '2. Synthetic Instagram Lead'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleRunSyntheticTest('duplicate_leadgen')}
                className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 text-left disabled:opacity-50"
              >
                {busyAction === 'syn_duplicate_leadgen'
                  ? 'Testing...'
                  : '3. Duplicate leadgen_id Check'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleRunSyntheticTest('invalid_signature')}
                className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 text-left disabled:opacity-50"
              >
                {busyAction === 'syn_invalid_signature'
                  ? 'Testing...'
                  : '4. Forged HMAC Signature (401)'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleRunSyntheticTest('unmapped_page')}
                className="px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100 text-left disabled:opacity-50"
              >
                {busyAction === 'syn_unmapped_page'
                  ? 'Testing...'
                  : '5. Unmapped Page / Spoofed Tenant'}
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleRunSyntheticTest('transient_failure')}
                className="px-3 py-2 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 text-left disabled:opacity-50"
              >
                {busyAction === 'syn_transient_failure'
                  ? 'Simulating...'
                  : '6. Rate-Limit Failure (429 Retry)'}
              </button>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Synthetic webhook simulation tools are restricted to Client Administrators.
            </p>
          )}

          {syntheticResult && (
            <div
              className={`p-3.5 rounded-lg border text-xs space-y-1 ${
                syntheticResult.passed
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-red-50 border-red-200 text-red-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2 font-semibold">
                <span>
                  [SYNTHETIC TEST] {syntheticResult.passed ? 'PASS' : 'FAILED'} —{' '}
                  {syntheticResult.scenario}
                </span>
                <span className="font-mono-num text-[11px] opacity-80">
                  {formatDateTime(syntheticResult.testedAt, timezone)}
                </span>
              </div>
              <p>{syntheticResult.detail}</p>
              {syntheticResult.createdLeadId && onInspectLead && (
                <button
                  type="button"
                  onClick={() => onInspectLead(syntheticResult.createdLeadId!)}
                  className="text-xs font-semibold underline mt-1 inline-block"
                >
                  Inspect Created Lead & Follow-Up Task
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 5. Failed & Recent Webhook Event Logs */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-sm font-semibold text-[#142A48]">
              Webhook Delivery & Failed Event Logs ({mergedEvents.length})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Audit trail of live Meta webhook deliveries, OAuth events, idempotent duplicate skips,
              and retryable failed events.
            </p>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                { id: 'all', label: `All (${mergedEvents.length})` },
                { id: 'failed', label: `Failed (${failedEventCount})` },
                {
                  id: 'live',
                  label: `Live (${mergedEvents.filter((e) => !e.isSynthetic).length})`,
                },
                {
                  id: 'synthetic',
                  label: `Synthetic (${mergedEvents.filter((e) => e.isSynthetic).length})`,
                },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setEventFilter(tab.id)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors ${
                  eventFilter === tab.id
                    ? 'bg-[#142A48] text-white border-[#142A48]'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {filteredEvents.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No {eventFilter === 'all' ? '' : `${eventFilter} `}Meta Lead Ads events recorded yet for{' '}
            {company.name}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F5F7FA] border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
                  <th className="py-2.5 px-4">Timestamp</th>
                  <th className="py-2.5 px-3">Mode</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Provider Lead ID</th>
                  <th className="py-2.5 px-3">Retries</th>
                  <th className="py-2.5 px-4">Details / Error</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredEvents.slice(0, 30).map((evt) => (
                  <tr key={evt.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-4 font-mono-num text-[11px] text-slate-500 whitespace-nowrap">
                      {formatDateTime(evt.createdAt, timezone)}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          evt.isSynthetic
                            ? 'bg-amber-50 text-amber-900 border border-amber-200'
                            : 'bg-blue-50 text-blue-900 border border-blue-200'
                        }`}
                      >
                        {evt.isSynthetic ? 'SYNTHETIC' : 'LIVE'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium capitalize ${
                          evt.status === 'processed' || evt.status === 'resolved'
                            ? 'bg-emerald-50 text-emerald-800'
                            : evt.status === 'failed'
                              ? 'bg-red-50 text-red-800'
                              : evt.status === 'duplicate_skipped'
                                ? 'bg-slate-100 text-slate-700'
                                : 'bg-amber-50 text-amber-800'
                        }`}
                      >
                        {evt.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-[11px] text-slate-700 whitespace-nowrap">
                      {evt.providerLeadId || '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-slate-600">{evt.retryCount}</td>
                    <td className="py-2.5 px-4 text-slate-700 max-w-md">
                      {evt.errorCode && (
                        <span className="font-mono-num text-[11px] font-semibold text-red-700 mr-1.5">
                          [{evt.errorCode}]
                        </span>
                      )}
                      <span>{evt.errorMessage || '—'}</span>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      {isAdmin && evt.status === 'failed' && evt.canRetry ? (
                        <button
                          type="button"
                          disabled={busyAction !== null}
                          onClick={() => void handleRetryEvent(evt.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-md hover:bg-slate-100 disabled:opacity-50"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{busyAction === `retry_${evt.id}` ? 'Retrying...' : 'Retry'}</span>
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400">—</span>
                      )}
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
