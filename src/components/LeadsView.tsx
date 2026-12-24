import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { scoreLead, scoreLeads } from '../lib/smartInsights';
import { LeadScoreBadge } from './SmartInsightsCard';
import type { DocumentData, QueryDocumentSnapshot } from '../lib/db/firestore';
import {
  Archive,
  ArrowDownUp,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  FileSpreadsheet,
  Filter,
  MessageCircle,
  PhoneCall,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Upload,
  X,
} from 'lucide-react';
import {
  buildWhatsAppUrl,
  filterAndSortLeads,
  formatCurrency,
  formatDateTime,
  getExpectedDealValue,
  getFollowUpBucket,
  getLeadTemperature,
  LEAD_SOURCES,
  LEAD_TEMPERATURE_META,
  LEAD_TEMPERATURES,
  normalizePhoneForTel,
} from '../lib/validation';
import {
  archiveLead,
  bulkUpdateLeads,
  fetchPaginatedLeads,
  restoreLead,
  updateLeadFields,
} from '../services/crmService';
import type {
  Company,
  CompanyMember,
  FollowUp,
  Lead,
  LeadDrillDownPreset,
  LeadFollowUpFilter,
  LeadSortField,
  LeadSource,
  LeadStatusFilter,
  LeadTemperature,
  SortDirection,
  TenantRole,
} from '../types/crm';
import {
  buildLeadsTableForGoogleSheets,
  canRoleExportToGoogleSheets,
  canRoleImportFromGoogleSheets,
} from '../lib/googleSheets';
import { UNASSIGNED_NAME, UNASSIGNED_UID } from '../lib/leadImportExport';
import { GoogleSheetsExportModal } from './GoogleSheetsExportModal';
import { LeadDetailPage } from './LeadDetailPage';
import { LeadExportModal } from './LeadExportModal';
import { LeadFormModal } from './LeadFormModal';
import { LeadImportModal } from './LeadImportModal';
import { LeadTemperatureBadge } from './LeadTemperatureBadge';

interface LeadsViewProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  currentUserName: string;
  leads: Lead[];
  followUps: FollowUp[];
  members: CompanyMember[];
  showCreateModal: boolean;
  onCloseCreateModal: () => void;
  onOpenCreateModal: () => void;
  selectedLeadId?: string | null;
  onClearSelectedLead?: () => void;
  drillDownPreset?: LeadDrillDownPreset | null;
  onClearDrillDown?: () => void;
  onBackToDashboard?: () => void;
  onDataMutated?: () => void;
}

export function LeadsView({
  company,
  role,
  currentUid,
  currentUserName,
  leads,
  followUps,
  members,
  showCreateModal,
  onCloseCreateModal,
  onOpenCreateModal,
  selectedLeadId,
  onClearSelectedLead,
  drillDownPreset,
  onClearDrillDown,
  onBackToDashboard,
  onDataMutated,
}: LeadsViewProps) {
  const canAssignAndArchive = role === 'client_admin' || role === 'sales_manager';
  const canImportGoogleSheets = canRoleImportFromGoogleSheets(role, company);
  const canExportGoogleSheets = canRoleExportToGoogleSheets(role, company);
  const activeMembers = useMemo(() => members.filter((m) => m.status === 'active'), [members]);
  const currency = company.currency || 'INR';
  const timezone = company.timezone || 'Asia/Kolkata';

  // Active detail view, edit modal & bulk import/export modals
  const [detailLeadId, setDetailLeadId] = useState<string | null>(selectedLeadId || null);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importModalSourceMode, setImportModalSourceMode] = useState<'file' | 'google_sheets'>(
    'file'
  );
  const [showExportModal, setShowExportModal] = useState(false);
  const [showSheetsExportModal, setShowSheetsExportModal] = useState(false);

  // Archive View Toggle
  const [showArchived, setShowArchived] = useState(false);

  // Search & Filters
  const [search, setSearch] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [executiveFilter, setExecutiveFilter] = useState('all');
  const [tempFilter, setTempFilter] = useState<'all' | LeadTemperature>('all');
  const [statusFilter, setStatusFilter] = useState<LeadStatusFilter>('all');
  const [stageFilter, setStageFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | LeadSource>('all');
  const [campaignFilter, setCampaignFilter] = useState('all');
  const [followUpFilter, setFollowUpFilter] = useState<LeadFollowUpFilter>('all');

  // Sorting
  const [sortBy, setSortBy] = useState<LeadSortField>('updatedAt');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');

  // Pagination (Firestore cursor + local filtered pagination)
  const [pageSize, setPageSize] = useState(10);
  const [pageIndex, setPageIndex] = useState(0);
  const [firestorePageLeads, setFirestorePageLeads] = useState<Lead[] | null>(null);
  const [cursorStack, setCursorStack] = useState<Array<QueryDocumentSnapshot<DocumentData> | null>>([
    null,
  ]);
  const [firestoreHasMore, setFirestoreHasMore] = useState(false);
  const [usingFirestoreCursor, setUsingFirestoreCursor] = useState(false);
  const [loadingPage, setLoadingPage] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Multi-select & Bulk Actions
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkAssigneeUid, setBulkAssigneeUid] = useState('');
  const [bulkTemp, setBulkTemp] = useState<LeadTemperature | ''>('');
  const [bulkStage, setBulkStage] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  useEffect(() => {
    if (selectedLeadId) {
      setDetailLeadId(selectedLeadId);
    }
  }, [selectedLeadId]);

  // Apply Dashboard KPI drill-down filter preset whenever triggered
  useEffect(() => {
    if (!drillDownPreset) return;
    setDetailLeadId(null);
    setShowArchived(false);
    setSearch('');
    setDateFrom(drillDownPreset.dateFrom || '');
    setDateTo(drillDownPreset.dateTo || '');
    setExecutiveFilter(
      canAssignAndArchive ? drillDownPreset.executiveUid || 'all' : 'all'
    );
    setTempFilter(drillDownPreset.temperature || 'all');
    setStatusFilter(drillDownPreset.status || 'all');
    setStageFilter(drillDownPreset.stage || 'all');
    setSourceFilter(drillDownPreset.source || 'all');
    setCampaignFilter(drillDownPreset.campaign || 'all');
    setFollowUpFilter(drillDownPreset.followUpStatus || 'all');
    setPageIndex(0);
    setSelectedIds(new Set());
  }, [drillDownPreset, canAssignAndArchive]);

  const activeLead = useMemo(
    () => leads.find((l) => l.id === detailLeadId) || null,
    [leads, detailLeadId]
  );

  const uniqueCampaigns = useMemo(() => {
    const set = new Set<string>();
    for (const l of leads) {
      const c = (l.campaignName || '').trim();
      if (c) set.add(c);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [leads]);

  const activeCount = useMemo(() => leads.filter((l) => !l.isArchived).length, [leads]);
  const archivedCount = useMemo(() => leads.filter((l) => Boolean(l.isArchived)).length, [leads]);

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (dateFrom) n++;
    if (dateTo) n++;
    if (executiveFilter !== 'all') n++;
    if (tempFilter !== 'all') n++;
    if (statusFilter !== 'all') n++;
    if (stageFilter !== 'all') n++;
    if (sourceFilter !== 'all') n++;
    if (campaignFilter !== 'all') n++;
    if (followUpFilter !== 'all') n++;
    return n;
  }, [
    dateFrom,
    dateTo,
    executiveFilter,
    tempFilter,
    statusFilter,
    stageFilter,
    sourceFilter,
    campaignFilter,
    followUpFilter,
  ]);

  const hasClientFilter =
    Boolean(search.trim()) ||
    activeFilterCount > 0 ||
    showArchived ||
    (sortBy !== 'updatedAt' && sortBy !== 'createdAt');

  // Reset pagination when filters/sort/pageSize change
  useEffect(() => {
    setPageIndex(0);
    setCursorStack([null]);
    setSelectedIds(new Set());
  }, [
    search,
    showArchived,
    dateFrom,
    dateTo,
    executiveFilter,
    tempFilter,
    statusFilter,
    stageFilter,
    sourceFilter,
    campaignFilter,
    followUpFilter,
    sortBy,
    sortDir,
    pageSize,
    company.id,
  ]);

  // Real Firestore cursor-paginated query when viewing default Active list ordered by updatedAt/createdAt
  const loadFirestoreCursorPage = useCallback(async () => {
    if (hasClientFilter) {
      setUsingFirestoreCursor(false);
      setFirestorePageLeads(null);
      return;
    }

    setLoadingPage(true);
    try {
      const cursor = cursorStack[pageIndex] || null;
      const res = await fetchPaginatedLeads({
        companyId: company.id,
        role,
        uid: currentUid,
        pageSize,
        cursor,
        orderField: sortBy === 'createdAt' ? 'createdAt' : 'updatedAt',
        orderDirection: sortDir,
      });

      if (res.usedFallback) {
        setUsingFirestoreCursor(false);
        setFirestorePageLeads(null);
      } else {
        setUsingFirestoreCursor(true);
        setFirestorePageLeads(res.leads.filter((l) => !l.isArchived));
        setFirestoreHasMore(res.hasMore);
        if (res.nextCursor) {
          setCursorStack((prev) => {
            const next = [...prev];
            next[pageIndex + 1] = res.nextCursor;
            return next;
          });
        }
      }
    } catch {
      setUsingFirestoreCursor(false);
      setFirestorePageLeads(null);
    } finally {
      setLoadingPage(false);
    }
  }, [
    hasClientFilter,
    cursorStack,
    pageIndex,
    company.id,
    role,
    currentUid,
    pageSize,
    sortBy,
    sortDir,
  ]);

  useEffect(() => {
    void loadFirestoreCursorPage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageIndex, pageSize, sortBy, sortDir, hasClientFilter, refreshNonce, leads.length]);

  // Smart score for every lead in memory (one shared median deal value per company).
  const smartScores = useMemo(
    () =>
      scoreLeads(leads, {
        timezone: company.timezone || 'Asia/Kolkata',
        pipelineStages: company.pipelineStages,
        followUps,
      }),
    [leads, company.timezone, company.pipelineStages, followUps]
  );
  const smartScoreOf = useCallback(
    (lead: Lead) =>
      smartScores.get(lead.id) ||
      scoreLead(lead, { timezone: company.timezone || 'Asia/Kolkata', pipelineStages: company.pipelineStages, followUps }),
    [smartScores, company.timezone, company.pipelineStages, followUps]
  );

  const filteredLeads = useMemo(() => {
    const list = filterAndSortLeads(
        leads,
        {
          search,
          showArchived,
          dateFrom,
          dateTo,
          executiveUid: executiveFilter,
          temperature: tempFilter,
          status: statusFilter,
          stage: stageFilter,
          source: sourceFilter,
          campaign: campaignFilter,
          followUpStatus: followUpFilter,
        },
        sortBy,
        sortDir
      );
    if (sortBy !== 'smartScore') return list;
    const dir = sortDir === 'asc' ? 1 : -1;
    return list.sort((a, b) => (smartScoreOf(a).score - smartScoreOf(b).score) * dir);
  }, [
      leads,
      search,
      showArchived,
      dateFrom,
      dateTo,
      executiveFilter,
      tempFilter,
      statusFilter,
      stageFilter,
      sourceFilter,
      campaignFilter,
      followUpFilter,
      sortBy,
      sortDir,
      smartScoreOf,
    ]);

  const totalFilteredPages = Math.max(1, Math.ceil(filteredLeads.length / pageSize));
  const displayedLeads = useMemo(() => {
    if (usingFirestoreCursor && firestorePageLeads && !hasClientFilter) {
      // Merge freshest real-time fields from `leads` snapshot if available so inline edits reflect instantly
      const liveMap = new Map(leads.map((l) => [l.id, l]));
      return firestorePageLeads
        .map((row) => liveMap.get(row.id) || row)
        .filter((row) => !row.isArchived);
    }
    const start = pageIndex * pageSize;
    return filteredLeads.slice(start, start + pageSize);
  }, [usingFirestoreCursor, firestorePageLeads, hasClientFilter, leads, filteredLeads, pageIndex, pageSize]);

  const hasPrevPage = pageIndex > 0;
  const hasNextPage = usingFirestoreCursor && !hasClientFilter
    ? firestoreHasMore
    : pageIndex + 1 < totalFilteredPages;

  const selectedLeads = useMemo(
    () => displayedLeads.filter((l) => selectedIds.has(l.id)),
    [displayedLeads, selectedIds]
  );

  const activeLeadsFilterSummary = useMemo(() => {
    const parts: string[] = [];
    if (showArchived) parts.push('View: Archived');
    if (search.trim()) parts.push(`Search: "${search.trim()}"`);
    if (dateFrom || dateTo) parts.push(`Created: ${dateFrom || 'Start'} to ${dateTo || 'Today'}`);
    if (tempFilter !== 'all') parts.push(`Temp: ${LEAD_TEMPERATURE_META[tempFilter].label}`);
    if (statusFilter !== 'all') parts.push(`Status: ${statusFilter}`);
    if (stageFilter !== 'all') parts.push(`Stage: ${stageFilter}`);
    if (sourceFilter !== 'all') parts.push(`Source: ${sourceFilter}`);
    if (campaignFilter !== 'all') parts.push(`Campaign: ${campaignFilter}`);
    if (followUpFilter !== 'all') parts.push(`Follow-Up: ${followUpFilter}`);
    if (role !== 'sales_executive' && executiveFilter !== 'all') {
      const execName =
        executiveFilter === UNASSIGNED_UID
          ? UNASSIGNED_NAME
          : members.find((m) => (m.uid || m.id) === executiveFilter)?.displayName || executiveFilter;
      parts.push(`Executive: ${execName}`);
    }
    return parts.length > 0 ? parts.join(' · ') : 'All Active Leads (Default View)';
  }, [
    showArchived,
    search,
    dateFrom,
    dateTo,
    tempFilter,
    statusFilter,
    stageFilter,
    sourceFilter,
    campaignFilter,
    followUpFilter,
    role,
    executiveFilter,
    members,
  ]);

  const sheetsExportOptions = useMemo(() => {
    if (!showSheetsExportModal) return [];
    const options = [
      {
        id: 'filtered',
        label: 'Current Filtered Table',
        description: 'All matching leads across pages using your active filters & sort order.',
        payload: buildLeadsTableForGoogleSheets({
          leads: filteredLeads,
          company,
          role,
          currentUid,
          viewLabel: showArchived ? 'Archived Leads Table' : 'Filtered Leads Table',
          filterSummary: activeLeadsFilterSummary,
        }),
      },
      {
        id: 'current_page',
        label: `Current Page (Page ${pageIndex + 1})`,
        description: 'Only the rows currently visible on this page of the leads table.',
        payload: buildLeadsTableForGoogleSheets({
          leads: displayedLeads,
          company,
          role,
          currentUid,
          viewLabel: `Leads Table — Page ${pageIndex + 1}`,
          filterSummary: activeLeadsFilterSummary,
        }),
      },
    ];

    if (selectedLeads.length > 0) {
      options.unshift({
        id: 'selected',
        label: 'Selected Rows',
        description: 'Only the leads currently checked with checkboxes on this page.',
        payload: buildLeadsTableForGoogleSheets({
          leads: selectedLeads,
          company,
          role,
          currentUid,
          viewLabel: 'Selected Leads Table',
          filterSummary: activeLeadsFilterSummary,
        }),
      });
    }
    return options;
  }, [
    showSheetsExportModal,
    filteredLeads,
    displayedLeads,
    selectedLeads,
    company,
    role,
    currentUid,
    showArchived,
    activeLeadsFilterSummary,
    pageIndex,
  ]);

  const allOnPageSelected =
    displayedLeads.length > 0 && displayedLeads.every((l) => selectedIds.has(l.id));

  const toggleSelectAllOnPage = () => {
    if (allOnPageSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(displayedLeads.map((l) => l.id)));
    }
  };

  const toggleSelectOne = (leadId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(leadId)) next.delete(leadId);
      else next.add(leadId);
      return next;
    });
  };

  const resetAllFilters = () => {
    setSearch('');
    setDateFrom('');
    setDateTo('');
    setExecutiveFilter('all');
    setTempFilter('all');
    setStatusFilter('all');
    setStageFilter('all');
    setSourceFilter('all');
    setCampaignFilter('all');
    setFollowUpFilter('all');
    onClearDrillDown?.();
  };

  const notifyMutation = () => {
    setRefreshNonce((n) => n + 1);
    onDataMutated?.();
  };

  const handleInlineUpdate = async (
    lead: Lead,
    updates: Partial<{
      stage: string;
      lead_temperature: LeadTemperature;
      temperature: LeadTemperature;
      assignedToUid: string;
      assignedToName: string;
    }>
  ) => {
    setFeedback(null);
    try {
      const result = await updateLeadFields(company.id, lead.id, updates, {
        previousLead: lead,
        actorName: currentUserName,
        company,
        role,
        existingFollowUps: followUps,
        members,
      });
      const notes: string[] = [];
      if (result.cancelledFollowUps > 0) {
        notes.push(
          `Closed ${result.cancelledFollowUps} pending follow-up${result.cancelledFollowUps === 1 ? '' : 's'}.`
        );
      }
      if (result.autoFollowUpCreated) {
        notes.push('Scheduled automated follow-up task.');
      }
      if (result.escalatedFollowUpId) {
        notes.push('Escalated open follow-up to High priority.');
      }
      if (result.preservedCustomerAgreedDate) {
        notes.push('Preserved customer-agreed follow-up date.');
      }
      if (notes.length > 0) {
        setFeedback({
          type: 'success',
          text: `${lead.fullName}: ${notes.join(' ')}`,
        });
      }
      notifyMutation();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update lead.',
      });
    }
  };

  const handleArchiveOrRestore = async (lead: Lead) => {
    if (!canAssignAndArchive) return;
    setBusy(true);
    setFeedback(null);
    try {
      if (lead.isArchived) {
        await restoreLead(company.id, lead, currentUserName);
        setFeedback({ type: 'success', text: `Restored "${lead.fullName}" to active leads.` });
      } else {
        await archiveLead(company.id, lead, currentUserName);
        setFeedback({ type: 'success', text: `Archived "${lead.fullName}".` });
      }
      notifyMutation();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to update archive status.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleBulkAssign = async () => {
    if (!canAssignAndArchive || !bulkAssigneeUid || selectedLeads.length === 0) return;
    const isUnassigned = bulkAssigneeUid === UNASSIGNED_UID;
    const member = activeMembers.find((m) => (m.uid || m.id) === bulkAssigneeUid);
    if (!isUnassigned && !member) return;
    const targetUid = isUnassigned ? UNASSIGNED_UID : member!.uid || member!.id;
    const targetName = isUnassigned ? UNASSIGNED_NAME : member!.displayName;
    setBusy(true);
    setFeedback(null);
    try {
      const count = await bulkUpdateLeads(
        company.id,
        selectedLeads,
        {
          type: 'assign',
          assignedToUid: targetUid,
          assignedToName: targetName,
        },
        currentUserName
      );
      setSelectedIds(new Set());
      setBulkAssigneeUid('');
      notifyMutation();
      setFeedback({
        type: 'success',
        text: `Assigned ${count} lead${count === 1 ? '' : 's'} to ${targetName}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Bulk assignment failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleBulkTemperature = async () => {
    if (!bulkTemp || selectedLeads.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const count = await bulkUpdateLeads(
        company.id,
        selectedLeads,
        { type: 'temperature', temperature: bulkTemp },
        currentUserName
      );
      setSelectedIds(new Set());
      setBulkTemp('');
      notifyMutation();
      setFeedback({
        type: 'success',
        text: `Updated temperature to ${LEAD_TEMPERATURE_META[bulkTemp].label} for ${count} lead${count === 1 ? '' : 's'}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Bulk temperature update failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleBulkStage = async () => {
    if (!bulkStage || selectedLeads.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const count = await bulkUpdateLeads(
        company.id,
        selectedLeads,
        { type: 'stage', stage: bulkStage },
        currentUserName
      );
      setSelectedIds(new Set());
      setBulkStage('');
      notifyMutation();
      setFeedback({
        type: 'success',
        text: `Moved ${count} lead${count === 1 ? '' : 's'} to stage "${bulkStage}".`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Bulk stage update failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleBulkArchive = async (archived: boolean) => {
    if (!canAssignAndArchive || selectedLeads.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const count = await bulkUpdateLeads(
        company.id,
        selectedLeads,
        { type: 'archive', archived },
        currentUserName
      );
      setSelectedIds(new Set());
      notifyMutation();
      setFeedback({
        type: 'success',
        text: `${archived ? 'Archived' : 'Restored'} ${count} lead${count === 1 ? '' : 's'}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Bulk archive action failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  // Dedicated Full-Page Lead Detail View
  if (activeLead) {
    return (
      <>
        <LeadDetailPage
          company={company}
          role={role}
          currentUid={currentUid}
          currentUserName={currentUserName}
          lead={activeLead}
          members={members}
          followUps={followUps}
          smartScore={smartScoreOf(activeLead)}
          onBack={() => {
            setDetailLeadId(null);
            onClearSelectedLead?.();
          }}
          onEditLead={(leadToEdit) => setEditingLead(leadToEdit)}
          onDeleted={() => {
            setDetailLeadId(null);
            onClearSelectedLead?.();
            notifyMutation();
          }}
          onMutated={notifyMutation}
        />

        {(showCreateModal || editingLead) && (
          <LeadFormModal
            company={company}
            role={role}
            currentUid={currentUid}
            currentUserName={currentUserName}
            members={members}
            existingLeads={leads}
            editingLead={editingLead}
            onClose={() => {
              setEditingLead(null);
              onCloseCreateModal();
            }}
            onSaved={(savedId) => {
              setEditingLead(null);
              onCloseCreateModal();
              notifyMutation();
              if (savedId) setDetailLeadId(savedId);
            }}
            onOpenExistingLead={(existingId) => {
              setEditingLead(null);
              onCloseCreateModal();
              setDetailLeadId(existingId);
            }}
          />
        )}
      </>
    );
  }

  return (
    <div className="space-y-4">
      {drillDownPreset && (
        <div className="bg-white border border-slate-300 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
              Dashboard KPI Drill-Down
            </p>
            <p className="text-xs font-semibold text-[#142A48] mt-0.5 truncate">
              {drillDownPreset.label}{' '}
              <span className="font-mono-num font-normal text-slate-500">
                ({filteredLeads.length} matching record{filteredLeads.length === 1 ? '' : 's'})
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onBackToDashboard && (
              <button
                type="button"
                onClick={onBackToDashboard}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-200 rounded-lg hover:bg-slate-200 transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Dashboard</span>
              </button>
            )}
            <button
              type="button"
              onClick={resetAllFilters}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
            >
              Clear Filter
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-xs flex items-center justify-between gap-4 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Top Temperature Legend & Active/Archived Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-1 w-fit">
          <button
            type="button"
            onClick={() => setShowArchived(false)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
              !showArchived ? 'text-white' : 'text-slate-600 hover:text-[#142A48]'
            }`}
            style={!showArchived ? { backgroundColor: 'var(--brand-primary)' } : undefined}
          >
            Active Leads ({activeCount})
          </button>
          <button
            type="button"
            onClick={() => setShowArchived(true)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
              showArchived ? 'text-white' : 'text-slate-600 hover:text-[#142A48]'
            }`}
            style={showArchived ? { backgroundColor: 'var(--brand-primary)' } : undefined}
          >
            Archived ({archivedCount})
          </button>
        </div>

        {/* Temperature Quick Filter Chips */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setTempFilter('all')}
            className={`px-2.5 py-1 text-xs rounded-md border font-medium transition-colors ${
              tempFilter === 'all'
                ? 'bg-[#142A48] text-white border-[#142A48]'
                : 'bg-white text-slate-600 border-slate-200 hover:border-slate-300'
            }`}
          >
            All Temps
          </button>
          {LEAD_TEMPERATURES.map((t) => {
            const active = tempFilter === t;
            const meta = LEAD_TEMPERATURE_META[t];
            return (
              <button
                key={t}
                type="button"
                title={`${meta.label}: ${meta.description}`}
                onClick={() => setTempFilter(active ? 'all' : t)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border font-medium transition-all ${
                  meta.badgeClass
                } ${active ? 'ring-2 ring-offset-1 ring-[#142A48]' : 'opacity-85 hover:opacity-100'}`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Search, Sort & Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-lg lg:min-w-[280px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by customer name, mobile number, email, city, or product..."
              className="w-full pl-9 pr-8 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-[#142A48]"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:flex items-center gap-2 sm:flex-wrap">
            <button
              type="button"
              onClick={() => setFiltersOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border rounded-lg transition-colors ${
                filtersOpen || activeFilterCount > 0
                  ? 'border-[#142A48] text-[#142A48] bg-[#F5F7FA]'
                  : 'border-slate-200 text-slate-700 bg-white hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
            </button>

            <div className="order-first sm:order-none col-span-2 flex items-center gap-1.5 border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white min-w-0">
              <ArrowDownUp className="w-3.5 h-3.5 text-slate-400" />
              <select
                aria-label="Sort leads by"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as LeadSortField)}
                className="text-xs text-slate-700 bg-transparent focus:outline-none min-w-0 flex-1"
              >
                <option value="updatedAt">Last Updated</option>
                <option value="createdAt">Created Date</option>
                <option value="expectedDealValue">Expected Deal Value</option>
                <option value="nextFollowUpAt">Next Follow-up</option>
                <option value="fullName">Customer Name</option>
                <option value="smartScore">Smart Score</option>
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))}
                className="text-[11px] font-mono-num font-medium text-[#142A48] px-1.5 py-0.5 rounded bg-[#F5F7FA] hover:bg-slate-200"
                title="Toggle ascending or descending sort"
              >
                {sortDir === 'desc' ? 'DESC' : 'ASC'}
              </button>
            </div>

            {canImportGoogleSheets && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setImportModalSourceMode('file');
                    setShowImportModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import CSV/XLSX</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportModalSourceMode('google_sheets');
                    setShowImportModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-900 bg-white border border-emerald-300 rounded-lg hover:bg-emerald-50 transition-colors"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Import from Sheets</span>
                </button>
              </>
            )}

            {canExportGoogleSheets && (
              <button
                type="button"
                disabled={filteredLeads.length === 0}
                onClick={() => setShowSheetsExportModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-45 transition-colors"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                <span>Export to Sheets</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowExportModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export</span>
            </button>
          </div>
        </div>

        {/* Expanded 7-Filter Panel */}
        {filtersOpen && (
          <div className="pt-3 border-t border-slate-200 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Created From
                </label>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Created To
                </label>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Sales Stage
                </label>
                <select
                  aria-label="Filter by sales stage"
                  value={stageFilter}
                  onChange={(e) => setStageFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="all">All Stages</option>
                  {company.pipelineStages.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Lead Temperature
                </label>
                <select
                  aria-label="Filter by lead temperature"
                  value={tempFilter}
                  onChange={(e) => setTempFilter(e.target.value as 'all' | LeadTemperature)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="all">All Temperatures</option>
                  {LEAD_TEMPERATURES.map((t) => (
                    <option key={t} value={t}>
                      {LEAD_TEMPERATURE_META[t].label} ({LEAD_TEMPERATURE_META[t].colorName})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Lead Source
                </label>
                <select
                  aria-label="Filter by lead source"
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value as 'all' | LeadSource)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="all">All Sources</option>
                  {LEAD_SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Campaign Name
                </label>
                <select
                  aria-label="Filter by campaign"
                  value={campaignFilter}
                  onChange={(e) => setCampaignFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="all">All Campaigns</option>
                  {uniqueCampaigns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Follow-up Status
                </label>
                <select
                  aria-label="Filter by follow-up status"
                  value={followUpFilter}
                  onChange={(e) => setFollowUpFilter(e.target.value as LeadFollowUpFilter)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="all">All Follow-up States</option>
                  <option value="overdue">Overdue</option>
                  <option value="due_today">Due Today</option>
                  <option value="upcoming">Upcoming</option>
                  <option value="none">No Follow-up Scheduled</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Lead Outcome
                </label>
                <select
                  aria-label="Filter by lead outcome"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as LeadStatusFilter)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="all">All Statuses</option>
                  <option value="open">Active Open Only</option>
                  <option value="won">Converted (Won)</option>
                  <option value="lost">Lost</option>
                </select>
              </div>
              {canAssignAndArchive && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">
                    Assigned Executive
                  </label>
                  <select
                    aria-label="Filter by executive"
                    value={executiveFilter}
                    onChange={(e) => setExecutiveFilter(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="all">All Executives</option>
                    <option value={UNASSIGNED_UID}>{UNASSIGNED_NAME}</option>
                    {activeMembers.map((m) => (
                      <option key={m.id} value={m.uid || m.id}>
                        {m.displayName}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {activeFilterCount > 0 && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-[#142A48]"
                >
                  <Filter className="w-3 h-3" />
                  <span>Clear all filters</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bulk Action Bar */}
      {selectedLeads.length > 0 && (
        <div className="bg-[#142A48] text-white rounded-xl px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs">
            <span className="font-mono-num font-semibold">
              {selectedLeads.length} lead{selectedLeads.length === 1 ? '' : 's'} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-slate-300 hover:text-white underline"
            >
              Clear
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {canAssignAndArchive && (
              <div className="inline-flex items-center gap-1.5">
                <select
                  aria-label="Bulk assign executive"
                  value={bulkAssigneeUid}
                  onChange={(e) => setBulkAssigneeUid(e.target.value)}
                  className="px-2.5 py-1.5 text-xs bg-white text-[#142A48] rounded-md"
                >
                  <option value="">Assign Executive...</option>
                  <option value={UNASSIGNED_UID}>{UNASSIGNED_NAME}</option>
                  {activeMembers.map((m) => (
                    <option key={m.id} value={m.uid || m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy || !bulkAssigneeUid}
                  onClick={handleBulkAssign}
                  className="px-2.5 py-1.5 text-xs font-medium bg-white/15 hover:bg-white/25 rounded-md disabled:opacity-40"
                >
                  Assign
                </button>
              </div>
            )}

            <div className="inline-flex items-center gap-1.5">
              <select
                aria-label="Bulk update temperature"
                value={bulkTemp}
                onChange={(e) => setBulkTemp(e.target.value as LeadTemperature | '')}
                className="px-2.5 py-1.5 text-xs bg-white text-[#142A48] rounded-md"
              >
                <option value="">Set Temperature...</option>
                {LEAD_TEMPERATURES.map((t) => (
                  <option key={t} value={t}>
                    {LEAD_TEMPERATURE_META[t].label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || !bulkTemp}
                onClick={handleBulkTemperature}
                className="px-2.5 py-1.5 text-xs font-medium bg-white/15 hover:bg-white/25 rounded-md disabled:opacity-40"
              >
                Apply
              </button>
            </div>

            <div className="inline-flex items-center gap-1.5">
              <select
                aria-label="Bulk update stage"
                value={bulkStage}
                onChange={(e) => setBulkStage(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white text-[#142A48] rounded-md"
              >
                <option value="">Set Stage...</option>
                {company.pipelineStages.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || !bulkStage}
                onClick={handleBulkStage}
                className="px-2.5 py-1.5 text-xs font-medium bg-white/15 hover:bg-white/25 rounded-md disabled:opacity-40"
              >
                Move
              </button>
            </div>

            {canAssignAndArchive && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleBulkArchive(!showArchived)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white/15 hover:bg-white/25 rounded-md disabled:opacity-40"
              >
                {showArchived ? (
                  <>
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restore</span>
                  </>
                ) : (
                  <>
                    <Archive className="w-3.5 h-3.5" />
                    <span>Archive</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Leads Paginated Data Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loadingPage && displayedLeads.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-500">Loading paginated leads...</div>
        ) : displayedLeads.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm font-medium text-[#142A48] mb-1">
              {showArchived ? 'No archived leads found' : 'No matching leads found'}
            </p>
            <p className="text-xs text-slate-500 mb-5">
              {leads.length === 0
                ? 'Start capturing customer enquiries to build your sales pipeline.'
                : 'Adjust your search terms or active filters to view leads.'}
            </p>
            {leads.length === 0 && !showArchived ? (
              <button
                type="button"
                onClick={onOpenCreateModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add First Lead</span>
              </button>
            ) : (
              activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="px-4 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100"
                >
                  Reset Filters
                </button>
              )
            )}
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="mobile-cards w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-4 pr-2 w-9">
                    <input
                      type="checkbox"
                      aria-label="Select all leads on current page"
                      checked={allOnPageSelected}
                      onChange={toggleSelectAllOnPage}
                      className="rounded border-slate-300"
                    />
                  </th>
                  <th className="py-3 px-3">Customer & Contact</th>
                  <th className="py-3 px-3">Temperature</th>
                  <th className="py-3 px-3">Sales Stage</th>
                  <th className="py-3 px-3">Executive</th>
                  <th className="py-3 px-3 text-right">Expected ({currency})</th>
                  <th className="py-3 px-3">Next Follow-up</th>
                  <th className="py-3 pr-4 pl-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {displayedLeads.map((lead) => {
                  const temp = getLeadTemperature(lead);
                  const expectedVal = getExpectedDealValue(lead);
                  const fuBucket = getFollowUpBucket(lead.nextFollowUpAt);
                  const telHref = normalizePhoneForTel(lead.phone);
                  const waHref = buildWhatsAppUrl(
                    lead.phone,
                    `Hello ${lead.fullName}, contacting you from ${company.name}.`
                  );
                  const checked = selectedIds.has(lead.id);
                  const stageList = company.pipelineStages.includes(lead.stage)
                    ? company.pipelineStages
                    : [lead.stage, ...company.pipelineStages];
                  const readOnlyExec = role === 'sales_executive' && Boolean(lead.isArchived);

                  return (
                    <tr
                      key={lead.id}
                      className={`hover:bg-[#F5F7FA]/80 transition-colors ${
                        checked ? 'bg-blue-50/40' : ''
                      }`}
                    >
                      <td data-cell="select" className="py-3 pl-4 pr-2 align-top">
                        <input
                          type="checkbox"
                          aria-label={`Select ${lead.fullName}`}
                          checked={checked}
                          onChange={() => toggleSelectOne(lead.id)}
                          className="mt-1 rounded border-slate-300"
                        />
                      </td>
                      <td data-cell="title" className="py-3 px-3 align-top">
                        <button
                          type="button"
                          onClick={() => setDetailLeadId(lead.id)}
                          className="text-left group"
                        >
                          <p className="text-sm font-medium text-[#142A48] group-hover:underline flex items-center gap-1.5">
                            <span>{lead.fullName}</span>
                            <LeadScoreBadge score={smartScoreOf(lead)} />
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {lead.productInterest || lead.companyOrOrg || lead.source}
                            {lead.city ? ` · ${lead.city}` : ''}
                            {lead.campaignName ? ` · ${lead.campaignName}` : ''}
                          </p>
                        </button>
                        <div className="mt-1.5 flex items-center gap-2 flex-wrap text-[11px] text-slate-600">
                          {lead.phone && <span className="font-mono-num">{lead.phone}</span>}
                          {telHref && (
                            <a
                              href={telHref}
                              title={`Call ${lead.phone}`}
                              className="inline-flex items-center gap-0.5 text-blue-700 hover:underline font-medium"
                            >
                              <PhoneCall className="w-3 h-3" />
                              <span>Call</span>
                            </a>
                          )}
                          {waHref && (
                            <a
                              href={waHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`WhatsApp ${lead.phone}`}
                              className="inline-flex items-center gap-0.5 text-emerald-700 hover:underline font-medium"
                            >
                              <MessageCircle className="w-3 h-3" />
                              <span>WhatsApp</span>
                            </a>
                          )}
                        </div>
                      </td>

                      <td data-label="Temperature" className="py-3 px-3 align-top">
                        <div className="space-y-1.5">
                          <LeadTemperatureBadge temperature={temp} compact />
                          <select
                            aria-label={`Temperature for ${lead.fullName}`}
                            disabled={readOnlyExec}
                            value={temp}
                            onChange={(e) => {
                              const next = e.target.value as LeadTemperature;
                              void handleInlineUpdate(lead, {
                                lead_temperature: next,
                                temperature: next,
                              });
                            }}
                            className="block w-full max-w-[130px] text-[11px] px-1.5 py-1 border border-slate-200 rounded bg-white text-slate-700 disabled:opacity-50"
                          >
                            {LEAD_TEMPERATURES.map((t) => (
                              <option key={t} value={t}>
                                {LEAD_TEMPERATURE_META[t].label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </td>

                      <td data-label="Sales stage" className="py-3 px-3 align-top">
                        <select
                          aria-label={`Sales stage for ${lead.fullName}`}
                          disabled={readOnlyExec}
                          value={lead.stage}
                          onChange={(e) =>
                            void handleInlineUpdate(lead, { stage: e.target.value })
                          }
                          className="text-xs px-2 py-1.5 border border-slate-200 rounded-md bg-white text-[#142A48] max-w-[180px] disabled:opacity-50"
                        >
                          {stageList.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                        <p className="text-[11px] text-slate-500 mt-1">{lead.source}</p>
                      </td>

                      <td data-label="Executive" className="py-3 px-3 align-top">
                        {canAssignAndArchive ? (
                          <select
                            aria-label={`Assignee for ${lead.fullName}`}
                            value={lead.assignedToUid}
                            onChange={(e) => {
                              const nextUid = e.target.value;
                              const nextMember = activeMembers.find(
                                (m) => (m.uid || m.id) === nextUid
                              );
                              const nextName =
                                nextUid === UNASSIGNED_UID
                                  ? UNASSIGNED_NAME
                                  : nextMember?.displayName || lead.assignedToName;
                              void handleInlineUpdate(lead, {
                                assignedToUid: nextUid,
                                assignedToName: nextName,
                              });
                            }}
                            className="text-xs px-2 py-1.5 border border-slate-200 rounded-md bg-white text-slate-700 max-w-[150px]"
                          >
                            <option value={UNASSIGNED_UID}>{UNASSIGNED_NAME}</option>
                            {activeMembers.map((m) => (
                              <option key={m.id} value={m.uid || m.id}>
                                {m.displayName}
                              </option>
                            ))}
                            {lead.assignedToUid !== UNASSIGNED_UID &&
                              !activeMembers.some(
                                (m) => (m.uid || m.id) === lead.assignedToUid
                              ) && (
                                <option value={lead.assignedToUid}>{lead.assignedToName}</option>
                              )}
                          </select>
                        ) : (
                          <span className="text-slate-700 font-medium">{lead.assignedToName}</span>
                        )}
                      </td>

                      <td data-label="Expected value" className="py-3 px-3 align-top text-right font-mono-num">
                        <p className="font-medium text-[#142A48]">
                          {formatCurrency(expectedVal, currency)}
                        </p>
                        {lead.status === 'won' && (
                          <p className="text-[11px] text-emerald-700 mt-0.5">Converted</p>
                        )}
                        {lead.status === 'lost' && (
                          <p className="text-[11px] text-red-700 mt-0.5">Lost</p>
                        )}
                      </td>

                      <td data-label="Next follow-up" className="py-3 px-3 align-top font-mono-num whitespace-nowrap">
                        {lead.nextFollowUpAt ? (
                          <div>
                            <span
                              className={
                                fuBucket === 'overdue'
                                  ? 'text-red-700 font-semibold'
                                  : fuBucket === 'due_today'
                                    ? 'text-amber-700 font-semibold'
                                    : 'text-slate-700'
                              }
                            >
                              {formatDateTime(lead.nextFollowUpAt, timezone)}
                            </span>
                            {fuBucket === 'overdue' && (
                              <p className="text-[10px] font-sans text-red-700">Overdue</p>
                            )}
                            {fuBucket === 'due_today' && (
                              <p className="text-[10px] font-sans text-amber-700">Due today</p>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">None</span>
                        )}
                      </td>

                      <td data-cell="actions" className="py-3 pr-4 pl-3 align-top text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailLeadId(lead.id)}
                            className="px-2.5 py-1 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-200 rounded hover:bg-slate-200"
                          >
                            Open
                          </button>
                          {!readOnlyExec && (
                            <button
                              type="button"
                              onClick={() => setEditingLead(lead)}
                              title="Edit lead"
                              aria-label={`Edit ${lead.fullName}`}
                              className="p-1.5 text-slate-500 hover:text-[#142A48] rounded hover:bg-slate-100"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canAssignAndArchive && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleArchiveOrRestore(lead)}
                              title={lead.isArchived ? 'Restore lead' : 'Archive lead'}
                              aria-label={
                                lead.isArchived
                                  ? `Restore ${lead.fullName}`
                                  : `Archive ${lead.fullName}`
                              }
                              className="p-1.5 text-slate-500 hover:text-amber-700 rounded hover:bg-slate-100 disabled:opacity-40"
                            >
                              {lead.isArchived ? (
                                <RotateCcw className="w-3.5 h-3.5 text-emerald-700" />
                              ) : (
                                <Archive className="w-3.5 h-3.5" />
                              )}
                            </button>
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

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-slate-200 bg-[#F5F7FA] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center gap-3 flex-wrap">
            <span>
              Page <span className="font-mono-num font-semibold text-[#142A48]">{pageIndex + 1}</span>
              {!usingFirestoreCursor || hasClientFilter ? (
                <>
                  {' '}
                  of <span className="font-mono-num">{totalFilteredPages}</span> ({filteredLeads.length}{' '}
                  matching)
                </>
              ) : (
                <> · Showing {displayedLeads.length} records</>
              )}
            </span>
            <label className="inline-flex items-center gap-1.5">
              <span>Rows:</span>
              <select
                value={pageSize}
                onChange={(e) => setPageSize(Number(e.target.value))}
                className="px-2 py-1 border border-slate-300 rounded bg-white text-xs font-mono-num"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!hasPrevPage || loadingPage}
              onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-lg text-[#142A48] hover:bg-slate-50 disabled:opacity-40"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!hasNextPage || loadingPage}
              onClick={() => setPageIndex((p) => p + 1)}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-lg text-[#142A48] hover:bg-slate-50 disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Add / Edit Lead Modal */}
      {(showCreateModal || editingLead) && (
        <LeadFormModal
          company={company}
          role={role}
          currentUid={currentUid}
          currentUserName={currentUserName}
          members={members}
          existingLeads={leads}
          editingLead={editingLead}
          onClose={() => {
            setEditingLead(null);
            onCloseCreateModal();
          }}
          onSaved={() => {
            setEditingLead(null);
            onCloseCreateModal();
            notifyMutation();
          }}
          onOpenExistingLead={(existingId) => {
            setEditingLead(null);
            onCloseCreateModal();
            setDetailLeadId(existingId);
          }}
        />
      )}

      {/* Bulk Lead Import Wizard (CSV, XLSX & Google Sheets) + Import History Modal */}
      {showImportModal && (
        <LeadImportModal
          company={company}
          role={role}
          currentUid={currentUid}
          currentUserName={currentUserName}
          members={members}
          existingLeads={leads}
          initialSourceMode={importModalSourceMode}
          onClose={() => setShowImportModal(false)}
          onImportComplete={notifyMutation}
        />
      )}

      {/* Role-Scoped Lead Export Modal (CSV & XLSX) */}
      {showExportModal && (
        <LeadExportModal
          company={company}
          role={role}
          currentUid={currentUid}
          allLeads={leads}
          filteredLeads={filteredLeads}
          activeFilters={{
            search,
            showArchived,
            dateFrom,
            dateTo,
            executiveUid: executiveFilter,
            temperature: tempFilter,
            status: statusFilter,
            stage: stageFilter,
            source: sourceFilter,
            campaign: campaignFilter,
            followUpStatus: followUpFilter,
          }}
          members={members}
          defaultPreset={activeFilterCount > 0 || search.trim() ? 'filtered' : 'all_permitted'}
          onClose={() => setShowExportModal(false)}
        />
      )}

      {/* Direct Export Current Leads Table to Google Sheets Modal */}
      {showSheetsExportModal && canExportGoogleSheets && (
        <GoogleSheetsExportModal
          company={company}
          role={role}
          modalTitle="Export Leads Table to Google Sheets"
          modalSubtitle={`${company.name} · Export current leads data table via Google Sheets API`}
          defaultSpreadsheetTitle={`${company.name} — Leads Export (${new Date().toISOString().slice(0, 10)})`}
          defaultSheetTabTitle={showArchived ? 'Archived Leads' : 'Leads'}
          defaultIncludePreamble={false}
          datasetOptions={sheetsExportOptions}
          defaultDatasetId={selectedLeads.length > 0 ? 'selected' : 'filtered'}
          auditTargetId="leads_table_google_sheets"
          auditContextLabel="LeadsView data table"
          onClose={() => setShowSheetsExportModal(false)}
        />
      )}
    </div>
  );
}
