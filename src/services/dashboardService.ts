import {
  collection,
  count,
  getAggregateFromServer,
  getCountFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  sum,
  Timestamp,
  where,
  type DocumentData,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from '../lib/db/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  computeDashboardAnalytics,
  resolveDateRange,
  type DashboardAnalyticsResult,
  type ServerAggregateSnapshot,
} from '../lib/dashboardAnalytics';
import type { CompanyMember, DashboardFilters, Lead, TenantRole } from '../types/crm';

export const DASHBOARD_PAGE_SIZE = 250;
export const MAX_DASHBOARD_SCAN_DOCS = 2000;
export const DASHBOARD_CACHE_TTL_MS = 60_000;

export interface DashboardQueryResponse {
  analytics: DashboardAnalyticsResult;
  meta: ServerAggregateSnapshot;
  fetchedAt: number;
  fromCache: boolean;
}

interface CacheEntry {
  expiresAt: number;
  response: DashboardQueryResponse;
}

const dashboardCache = new Map<string, CacheEntry>();

export function invalidateDashboardCache(companyId?: string): void {
  if (!companyId) {
    dashboardCache.clear();
    return;
  }
  for (const key of dashboardCache.keys()) {
    if (key.startsWith(`${companyId}|`)) {
      dashboardCache.delete(key);
    }
  }
}

function isMissingIndexError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  const msg = ((err as { message?: string })?.message || '').toLowerCase();
  return code === 'failed-precondition' || msg.includes('index');
}

function buildBaseEqualityConstraints(
  companyId: string,
  role: TenantRole,
  uid: string,
  filters: DashboardFilters
): QueryConstraint[] {
  const constraints: QueryConstraint[] = [where('companyId', '==', companyId)];
  // Hard RBAC: Sales Executives can ONLY query their own assigned leads
  if (role === 'sales_executive') {
    constraints.push(where('assignedToUid', '==', uid));
  } else if (filters.executiveUid && filters.executiveUid !== 'all') {
    constraints.push(where('assignedToUid', '==', filters.executiveUid));
  }
  if (filters.source && filters.source !== 'all') {
    constraints.push(where('source', '==', filters.source));
  }
  if (filters.campaign && filters.campaign !== 'all') {
    constraints.push(where('campaignName', '==', filters.campaign));
  }
  return constraints;
}

/**
 * Runs Firestore server-side aggregate queries (`getCountFromServer` & `getAggregateFromServer`)
 * so headline metrics cost 1 read per 1,000 index entries without downloading documents.
 */
async function fetchServerSideAggregates(params: {
  companyId: string;
  role: TenantRole;
  uid: string;
  filters: DashboardFilters;
  now: Date;
}): Promise<Omit<ServerAggregateSnapshot, 'usedIndexedDateWindow' | 'scannedLeadDocs' | 'truncatedByCap'>> {
  const leadsCol = collection(db, 'companies', params.companyId, 'leads');
  const followUpsCol = collection(db, 'companies', params.companyId, 'followups');
  const baseEq = buildBaseEqualityConstraints(
    params.companyId,
    params.role,
    params.uid,
    params.filters
  );

  const startOfToday = new Date(
    params.now.getFullYear(),
    params.now.getMonth(),
    params.now.getDate(),
    0,
    0,
    0,
    0
  );

  const followUpEq: QueryConstraint[] = [
    where('companyId', '==', params.companyId),
    where('status', '==', 'pending'),
  ];
  if (params.role === 'sales_executive') {
    followUpEq.push(where('assignedToUid', '==', params.uid));
  } else if (params.filters.executiveUid && params.filters.executiveUid !== 'all') {
    followUpEq.push(where('assignedToUid', '==', params.filters.executiveUid));
  }

  let usedServerAggregates = false;
  let allTimeActiveLeads: number | null = null;
  let allTimeConvertedLeads: number | null = null;
  let allTimeLostLeads: number | null = null;
  let allTimeConvertedDealValue: number | null = null;
  let newLeadsTodayCount: number | null = null;
  let pendingFollowUpDocsCount: number | null = null;

  const [totalRes, archivedRes, wonRes, lostRes, todayRes, pendingFuRes] =
    await Promise.allSettled([
      getCountFromServer(query(leadsCol, ...baseEq)),
      getCountFromServer(query(leadsCol, ...baseEq, where('isArchived', '==', true))),
      getAggregateFromServer(query(leadsCol, ...baseEq, where('status', '==', 'won')), {
        wonCount: count(),
        convertedValueSum: sum('convertedDealValue'),
      }),
      getCountFromServer(query(leadsCol, ...baseEq, where('status', '==', 'lost'))),
      getCountFromServer(
        query(leadsCol, ...baseEq, where('createdAt', '>=', Timestamp.fromDate(startOfToday)))
      ),
      getCountFromServer(query(followUpsCol, ...followUpEq)),
    ]);

  if (totalRes.status === 'fulfilled') {
    usedServerAggregates = true;
    const totalAll = totalRes.value.data().count;
    const archivedCount =
      archivedRes.status === 'fulfilled' ? archivedRes.value.data().count : 0;
    allTimeActiveLeads = Math.max(0, totalAll - archivedCount);
  }

  if (wonRes.status === 'fulfilled') {
    usedServerAggregates = true;
    allTimeConvertedLeads = wonRes.value.data().wonCount;
    const rawSum = Number(wonRes.value.data().convertedValueSum ?? 0);
    if (Number.isFinite(rawSum) && rawSum > 0) {
      allTimeConvertedDealValue = rawSum;
    }
  }

  if (lostRes.status === 'fulfilled') {
    usedServerAggregates = true;
    allTimeLostLeads = lostRes.value.data().count;
  }

  if (todayRes.status === 'fulfilled') {
    usedServerAggregates = true;
    newLeadsTodayCount = todayRes.value.data().count;
  }

  if (pendingFuRes.status === 'fulfilled') {
    usedServerAggregates = true;
    pendingFollowUpDocsCount = pendingFuRes.value.data().count;
  }

  return {
    usedServerAggregates,
    allTimeActiveLeads,
    allTimeConvertedLeads,
    allTimeLostLeads,
    allTimeConvertedDealValue,
    newLeadsTodayCount,
    pendingFollowUpDocsCount,
  };
}

/**
 * Fetches leads using an indexed, date-bounded, cursor-paginated query (never a continuous
 * onSnapshot listener), gracefully falling back if a composite index is still provisioning.
 */
async function fetchIndexedLeadsWindow(params: {
  companyId: string;
  role: TenantRole;
  uid: string;
  filters: DashboardFilters;
  windowStartDate: Date | null;
}): Promise<{ leads: Lead[]; usedIndexedDateWindow: boolean; truncatedByCap: boolean }> {
  const path = `companies/${params.companyId}/leads`;
  const leadsCol = collection(db, 'companies', params.companyId, 'leads');
  const baseEq = buildBaseEqualityConstraints(
    params.companyId,
    params.role,
    params.uid,
    params.filters
  );

  const runPaginated = async (
    extraConstraints: QueryConstraint[],
    eqConstraints: QueryConstraint[]
  ): Promise<{ leads: Lead[]; truncatedByCap: boolean }> => {
    const collected: Lead[] = [];
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    let truncatedByCap = false;

    while (collected.length < MAX_DASHBOARD_SCAN_DOCS) {
      const remaining = MAX_DASHBOARD_SCAN_DOCS - collected.length;
      const batchLimit = Math.min(DASHBOARD_PAGE_SIZE, remaining + 1);
      const qConstraints: QueryConstraint[] = [...eqConstraints, ...extraConstraints];
      if (cursor) {
        qConstraints.push(startAfter(cursor));
      }
      qConstraints.push(limit(batchLimit));

      const snap = await getDocs(query(leadsCol, ...qConstraints));
      if (snap.empty) break;

      const hasMoreBeyondCap = snap.docs.length > remaining;
      const sliceDocs = hasMoreBeyondCap ? snap.docs.slice(0, remaining) : snap.docs;
      for (const d of sliceDocs) {
        collected.push(d.data() as Lead);
      }

      if (hasMoreBeyondCap) {
        truncatedByCap = true;
        break;
      }
      if (snap.docs.length < batchLimit) {
        break;
      }
      cursor = snap.docs[snap.docs.length - 1];
    }

    return { leads: collected, truncatedByCap };
  };

  // Attempt 1: Indexed date-bounded query with orderBy('createdAt', 'desc')
  try {
    const extra: QueryConstraint[] = [];
    if (params.windowStartDate) {
      extra.push(where('createdAt', '>=', Timestamp.fromDate(params.windowStartDate)));
    }
    extra.push(orderBy('createdAt', 'desc'));
    const res = await runPaginated(extra, baseEq);
    return {
      leads: res.leads,
      usedIndexedDateWindow: true,
      truncatedByCap: res.truncatedByCap,
    };
  } catch (err) {
    if (!isMissingIndexError(err)) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  }

  // Attempt 2: Fallback to single-field equality indexed cursor pagination when composite index is not deployed yet
  const minimalEq: QueryConstraint[] = [where('companyId', '==', params.companyId)];
  if (params.role === 'sales_executive') {
    minimalEq.push(where('assignedToUid', '==', params.uid));
  }
  try {
    const res = await runPaginated([], minimalEq);
    return {
      leads: res.leads,
      usedIndexedDateWindow: false,
      truncatedByCap: res.truncatedByCap,
    };
  } catch (fallbackErr) {
    handleFirestoreError(fallbackErr, OperationType.LIST, path);
  }
}

/**
 * Fetches ONLY active open leads (never converted/lost/archived history) to keep
 * Today's Follow-ups, Overdue Follow-ups, and Overdue Hot Leads exact across narrow date filters.
 */
async function fetchActiveOpenBacklogLeads(params: {
  companyId: string;
  role: TenantRole;
  uid: string;
  filters: DashboardFilters;
}): Promise<Lead[]> {
  const leadsCol = collection(db, 'companies', params.companyId, 'leads');
  const eqConstraints: QueryConstraint[] = [
    where('companyId', '==', params.companyId),
    where('status', '==', 'open'),
  ];
  if (params.role === 'sales_executive') {
    eqConstraints.push(where('assignedToUid', '==', params.uid));
  } else if (params.filters.executiveUid && params.filters.executiveUid !== 'all') {
    eqConstraints.push(where('assignedToUid', '==', params.filters.executiveUid));
  }

  try {
    const snap = await getDocs(query(leadsCol, ...eqConstraints, limit(500)));
    return snap.docs.map((d) => d.data() as Lead);
  } catch {
    return [];
  }
}

/**
 * Primary optimized Firestore loader for the Neonage CRM Sales Dashboard.
 * Combines server-side aggregate queries with date-bounded cursor-paginated queries
 * and a 60-second TTL cache, completely eliminating continuous full-collection listeners.
 */
export async function fetchOptimizedDashboardData(params: {
  companyId: string;
  role: TenantRole;
  uid: string;
  filters: DashboardFilters;
  members: CompanyMember[];
  pipelineStages: string[];
  forceRefresh?: boolean;
  now?: Date;
}): Promise<DashboardQueryResponse> {
  const now = params.now || new Date();
  const effectiveExec =
    params.role === 'sales_executive' ? params.uid : params.filters.executiveUid || 'all';
  const cacheKey = [
    params.companyId,
    params.role,
    params.uid,
    params.filters.datePreset,
    params.filters.customFrom,
    params.filters.customTo,
    effectiveExec,
    params.filters.source,
    params.filters.campaign,
    params.members.length,
    params.pipelineStages.join(','),
  ].join('|');

  if (!params.forceRefresh) {
    const cached = dashboardCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.response, fromCache: true };
    }
  }

  const range = resolveDateRange(
    params.filters.datePreset,
    params.filters.customFrom,
    params.filters.customTo,
    now
  );

  // Compute minimal date window needed for selected period + trailing 6-month charts
  let windowStartDate: Date | null = null;
  if (range.preset !== 'all_time') {
    const anchor = range.endMs !== null ? new Date(range.endMs) : now;
    const sixMonthsStart = new Date(anchor.getFullYear(), anchor.getMonth() - 5, 1, 0, 0, 0, 0);
    if (range.startMs !== null && range.startMs < sixMonthsStart.getTime()) {
      windowStartDate = new Date(range.startMs);
    } else {
      windowStartDate = sixMonthsStart;
    }
  }

  // Run server-side aggregates + date-bounded paginated window + open backlog concurrently
  const [serverAgg, windowResult, backlogLeads] = await Promise.all([
    fetchServerSideAggregates({
      companyId: params.companyId,
      role: params.role,
      uid: params.uid,
      filters: params.filters,
      now,
    }),
    fetchIndexedLeadsWindow({
      companyId: params.companyId,
      role: params.role,
      uid: params.uid,
      filters: params.filters,
      windowStartDate,
    }),
    windowStartDate
      ? fetchActiveOpenBacklogLeads({
          companyId: params.companyId,
          role: params.role,
          uid: params.uid,
          filters: params.filters,
        })
      : Promise.resolve([]),
  ]);

  const meta: ServerAggregateSnapshot = {
    ...serverAgg,
    usedIndexedDateWindow: windowResult.usedIndexedDateWindow,
    scannedLeadDocs: windowResult.leads.length,
    truncatedByCap: windowResult.truncatedByCap,
  };

  const analytics = computeDashboardAnalytics({
    leads: windowResult.leads,
    backlogLeads,
    members: params.members,
    pipelineStages: params.pipelineStages,
    filters: params.filters,
    role: params.role,
    currentUid: params.uid,
    serverAggregates: meta,
    now,
  });

  const response: DashboardQueryResponse = {
    analytics,
    meta,
    fetchedAt: Date.now(),
    fromCache: false,
  };

  dashboardCache.set(cacheKey, {
    expiresAt: Date.now() + DASHBOARD_CACHE_TTL_MS,
    response,
  });

  return response;
}
