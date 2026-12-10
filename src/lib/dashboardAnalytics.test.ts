import { describe, expect, it } from 'vitest';
import {
  buildKpiDrillDownPreset,
  computeDashboardAnalytics,
  DEFAULT_DASHBOARD_FILTERS,
  resolveDateRange,
  type DashboardKpiKey,
} from './dashboardAnalytics';
import { DEFAULT_PIPELINE_STAGES, filterAndSortLeads } from './validation';
import type { CompanyMember, DashboardFilters, Lead } from '../types/crm';

// Fixed reference clock: Wednesday, 2026-06-17 14:30:00 local time
const NOW = new Date(2026, 5, 17, 14, 30, 0, 0);

function localIso(year: number, monthIndex: number, day: number, hour = 10, minute = 0): string {
  return new Date(year, monthIndex, day, hour, minute, 0, 0).toISOString();
}

function localFollowUp(year: number, monthIndex: number, day: number, hour: number, minute = 0): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(monthIndex + 1)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
}

const MEMBERS: CompanyMember[] = [
  {
    id: 'exec-aarav',
    uid: 'exec-aarav',
    companyId: 'co-1',
    displayName: 'Aarav Sharma',
    email: 'aarav@demo.in',
    phone: '9876500001',
    role: 'sales_executive',
    designation: 'Senior Sales Executive',
    status: 'active',
    createdByUid: 'admin-1',
  },
  {
    id: 'exec-meera',
    uid: 'exec-meera',
    companyId: 'co-1',
    displayName: 'Meera Nair',
    email: 'meera@demo.in',
    phone: '9876500002',
    role: 'sales_executive',
    designation: 'Sales Executive',
    status: 'active',
    createdByUid: 'admin-1',
  },
  {
    id: 'mgr-rohan',
    uid: 'mgr-rohan',
    companyId: 'co-1',
    displayName: 'Rohan Desai',
    email: 'rohan@demo.in',
    phone: '9876500003',
    role: 'sales_manager',
    designation: 'Sales Manager',
    status: 'active',
    createdByUid: 'admin-1',
  },
];

function makeLead(overrides: Partial<Lead> & { id: string }): Lead {
  return {
    companyId: 'co-1',
    fullName: `Customer ${overrides.id}`,
    companyOrOrg: '',
    phone: '9876543210',
    email: `${overrides.id}@example.com`,
    source: 'Website',
    stage: 'New Enquiry',
    status: 'open',
    temperature: 'unclassified',
    lead_temperature: 'unclassified',
    dealValueInr: 100000,
    expectedDealValue: 100000,
    convertedDealValue: 0,
    assignedToUid: 'exec-aarav',
    assignedToName: 'Aarav Sharma',
    campaignName: 'MonsoonSUV',
    nextFollowUpAt: '',
    notesSummary: '',
    createdByUid: 'admin-1',
    isArchived: false,
    createdAt: localIso(2026, 5, 17, 9, 0),
    updatedAt: localIso(2026, 5, 17, 10, 0),
    ...overrides,
  };
}

/**
 * Known Synthetic Dataset (Reference date: 2026-06-17 14:30 local time)
 *
 * Non-archived leads (10 active records):
 * 1. L1  (Today, 2026-06-17)       - Aarav | Open | Hot          | Website  | MonsoonSUV | FU: Overdue (yesterday 10:00)  | Exp: 500,000
 * 2. L2  (Today, 2026-06-17)       - Meera | Open | Warm         | Referral | MonsoonSUV | FU: Today (today 16:00)        | Exp: 300,000
 * 3. L3  (Yesterday, 2026-06-16)   - Aarav | Won  | Hot (ignored)| Meta Ads | MonsoonSUV | FU: none                       | Conv: 800,000
 * 4. L4  (Yesterday, 2026-06-16)   - Meera | Open | Cold         | Meta Ads | Exchange26 | FU: Overdue (2026-06-15 09:00) | Exp: 200,000
 * 5. L5  (Last 7d, 2026-06-13)     - Aarav | Open | Unclassified | Walk-in  | Exchange26 | FU: Today (today 18:00)        | Exp: 150,000
 * 6. L6  (Last 7d, 2026-06-12)     - Meera | Lost | Warm (ignored)| Website | Exchange26 | FU: Overdue (ignored bc lost)  | Exp: 400,000
 * 7. L7  (This month, 2026-06-05)  - Aarav | Won  | Warm (ignored)| Website | MonsoonSUV | FU: none                       | Exp: 450,000 (Conv=0 -> fallback 450,000)
 * 8. L8  (Last 30d & Last month, 2026-05-22) - Meera | Open | Hot | Google Ads | SummerFest | FU: Overdue (2026-06-10 11:00) | Exp: 600,000
 * 9. L9  (Last month, 2026-05-10)  - Aarav | Won  | Cold (ignored)| Google Ads | SummerFest | FU: none                       | Conv: 700,000
 * 10. L10 (Older, 2026-04-15)      - Meera | Open | Cold         | Referral | SpringExpo | FU: Upcoming (2026-06-25 11:00)| Exp: 250,000
 *
 * Archived lead (MUST ALWAYS BE EXCLUDED):
 * 11. L_ARCH (Today, 2026-06-17)   - Aarav | Won  | Hot          | Website  | MonsoonSUV | Conv: 9,999,999 | isArchived: true
 */
const SYNTHETIC_LEADS: Lead[] = [
  makeLead({
    id: 'L1',
    assignedToUid: 'exec-aarav',
    assignedToName: 'Aarav Sharma',
    status: 'open',
    stage: 'Negotiation',
    temperature: 'hot',
    lead_temperature: 'hot',
    source: 'Website',
    campaignName: 'MonsoonSUV',
    expectedDealValue: 500000,
    dealValueInr: 500000,
    nextFollowUpAt: localFollowUp(2026, 5, 16, 10, 0), // Overdue
    createdAt: localIso(2026, 5, 17, 9, 15),
    updatedAt: localIso(2026, 5, 17, 11, 0),
  }),
  makeLead({
    id: 'L2',
    assignedToUid: 'exec-meera',
    assignedToName: 'Meera Nair',
    status: 'open',
    stage: 'Interested',
    temperature: 'warm',
    lead_temperature: 'warm',
    source: 'Referral',
    campaignName: 'MonsoonSUV',
    expectedDealValue: 300000,
    dealValueInr: 300000,
    nextFollowUpAt: localFollowUp(2026, 5, 17, 16, 0), // Due today
    createdAt: localIso(2026, 5, 17, 10, 30),
    updatedAt: localIso(2026, 5, 17, 12, 0),
  }),
  makeLead({
    id: 'L3',
    assignedToUid: 'exec-aarav',
    assignedToName: 'Aarav Sharma',
    status: 'won',
    stage: 'Converted',
    temperature: 'hot',
    lead_temperature: 'hot',
    source: 'Campaign',
    campaignName: 'MonsoonSUV',
    expectedDealValue: 750000,
    dealValueInr: 750000,
    convertedDealValue: 800000,
    createdAt: localIso(2026, 5, 16, 11, 0),
    updatedAt: localIso(2026, 5, 16, 16, 0),
  }),
  makeLead({
    id: 'L4',
    assignedToUid: 'exec-meera',
    assignedToName: 'Meera Nair',
    status: 'open',
    stage: 'Contacted',
    temperature: 'cold',
    lead_temperature: 'cold',
    source: 'Campaign',
    campaignName: 'Exchange26',
    expectedDealValue: 200000,
    dealValueInr: 200000,
    nextFollowUpAt: localFollowUp(2026, 5, 15, 9, 0), // Overdue
    createdAt: localIso(2026, 5, 16, 14, 0),
    updatedAt: localIso(2026, 5, 16, 15, 0),
  }),
  makeLead({
    id: 'L5',
    assignedToUid: 'exec-aarav',
    assignedToName: 'Aarav Sharma',
    status: 'open',
    stage: 'New Enquiry',
    temperature: 'unclassified',
    lead_temperature: 'unclassified',
    source: 'Walk-in',
    campaignName: 'Exchange26',
    expectedDealValue: 150000,
    dealValueInr: 150000,
    nextFollowUpAt: localFollowUp(2026, 5, 17, 18, 0), // Due today
    createdAt: localIso(2026, 5, 13, 12, 0),
    updatedAt: localIso(2026, 5, 14, 12, 0),
  }),
  makeLead({
    id: 'L6',
    assignedToUid: 'exec-meera',
    assignedToName: 'Meera Nair',
    status: 'lost',
    stage: 'Lost',
    temperature: 'warm',
    lead_temperature: 'warm',
    source: 'Website',
    campaignName: 'Exchange26',
    expectedDealValue: 400000,
    dealValueInr: 400000,
    convertedDealValue: 999999, // Must be ignored because status === 'lost'
    nextFollowUpAt: localFollowUp(2026, 5, 10, 10, 0), // Must be ignored because status === 'lost'
    createdAt: localIso(2026, 5, 12, 10, 0),
    updatedAt: localIso(2026, 5, 12, 17, 0),
  }),
  makeLead({
    id: 'L7',
    assignedToUid: 'exec-aarav',
    assignedToName: 'Aarav Sharma',
    status: 'won',
    stage: 'Converted',
    temperature: 'warm',
    lead_temperature: 'warm',
    source: 'Website',
    campaignName: 'MonsoonSUV',
    expectedDealValue: 450000,
    dealValueInr: 450000,
    convertedDealValue: 0, // Won with 0 convertedDealValue -> fallback to expectedDealValue (450,000)
    createdAt: localIso(2026, 5, 5, 11, 0),
    updatedAt: localIso(2026, 5, 6, 11, 0),
  }),
  makeLead({
    id: 'L8',
    assignedToUid: 'exec-meera',
    assignedToName: 'Meera Nair',
    status: 'open',
    stage: 'Demo or Test Drive Scheduled',
    temperature: 'hot',
    lead_temperature: 'hot',
    source: 'Phone Inquiry',
    campaignName: 'SummerFest',
    expectedDealValue: 600000,
    dealValueInr: 600000,
    nextFollowUpAt: localFollowUp(2026, 5, 10, 11, 0), // Overdue hot lead
    createdAt: localIso(2026, 4, 22, 10, 0), // 2026-05-22 (inside Last 30 Days & Last Month)
    updatedAt: localIso(2026, 5, 1, 10, 0),
  }),
  makeLead({
    id: 'L9',
    assignedToUid: 'exec-aarav',
    assignedToName: 'Aarav Sharma',
    status: 'won',
    stage: 'Converted',
    temperature: 'cold',
    lead_temperature: 'cold',
    source: 'Phone Inquiry',
    campaignName: 'SummerFest',
    expectedDealValue: 650000,
    dealValueInr: 650000,
    convertedDealValue: 700000,
    createdAt: localIso(2026, 4, 10, 10, 0), // 2026-05-10 (Last Month, outside Last 30 Days)
    updatedAt: localIso(2026, 4, 15, 10, 0),
  }),
  makeLead({
    id: 'L10',
    assignedToUid: 'exec-meera',
    assignedToName: 'Meera Nair',
    status: 'open',
    stage: 'Follow-up Scheduled',
    temperature: 'cold',
    lead_temperature: 'cold',
    source: 'Referral',
    campaignName: 'SpringExpo',
    expectedDealValue: 250000,
    dealValueInr: 250000,
    nextFollowUpAt: localFollowUp(2026, 5, 25, 11, 0), // Upcoming
    createdAt: localIso(2026, 3, 15, 10, 0), // 2026-04-15 (All Time only)
    updatedAt: localIso(2026, 3, 16, 10, 0),
  }),
  makeLead({
    id: 'L_ARCH',
    assignedToUid: 'exec-aarav',
    assignedToName: 'Aarav Sharma',
    status: 'won',
    stage: 'Converted',
    temperature: 'hot',
    lead_temperature: 'hot',
    source: 'Website',
    campaignName: 'MonsoonSUV',
    expectedDealValue: 9999999,
    convertedDealValue: 9999999,
    isArchived: true,
    createdAt: localIso(2026, 5, 17, 8, 0),
    updatedAt: localIso(2026, 5, 17, 8, 0),
  }),
];

describe('Dashboard Analytics Engine — Synthetic Data Verification', () => {
  it('computes all 13 KPIs accurately for All Time and excludes archived, converted, and lost leads from active temperatures', () => {
    const filters: DashboardFilters = { ...DEFAULT_DASHBOARD_FILTERS, datePreset: 'all_time' };
    const result = computeDashboardAnalytics({
      leads: SYNTHETIC_LEADS,
      members: MEMBERS,
      pipelineStages: DEFAULT_PIPELINE_STAGES,
      filters,
      role: 'client_admin',
      currentUid: 'admin-1',
      now: NOW,
    });

    // Non-archived leads: L1..L10 (10 total)
    expect(result.kpis.totalLeads).toBe(10);
    // Created today (2026-06-17): L1, L2 (L_ARCH excluded)
    expect(result.kpis.newLeadsToday).toBe(2);

    // Active Open Leads ONLY: L1(hot), L2(warm), L4(cold), L5(unclassified), L8(hot), L10(cold) = 6
    // L3 (won, hot), L6 (lost, warm), L7 (won, warm), L9 (won, cold) MUST BE EXCLUDED from temperatures!
    expect(result.kpis.activeOpenLeads).toBe(6);
    expect(result.kpis.unclassifiedLeads).toBe(1); // L5
    expect(result.kpis.coldLeads).toBe(2); // L4, L10
    expect(result.kpis.warmLeads).toBe(1); // L2
    expect(result.kpis.hotLeads).toBe(2); // L1, L8
    expect(
      result.kpis.unclassifiedLeads +
        result.kpis.coldLeads +
        result.kpis.warmLeads +
        result.kpis.hotLeads
    ).toBe(result.kpis.activeOpenLeads);

    // Converted & Lost
    expect(result.kpis.convertedLeads).toBe(3); // L3, L7, L9
    expect(result.kpis.lostLeads).toBe(1); // L6

    // Operational Follow-up Backlog (Active Open Leads only; L6 lost ignored)
    expect(result.kpis.todaysFollowUps).toBe(2); // L2, L5
    expect(result.kpis.overdueFollowUps).toBe(3); // L1, L4, L8
    expect(result.kpis.overdueHotLeads).toBe(2); // L1, L8

    // Converted Deal Value: L3 (800k) + L7 (fallback 450k) + L9 (700k) = 1,950,000
    // L6 (lost, 999,999) and L_ARCH (archived, 9,999,999) MUST BE EXCLUDED
    expect(result.kpis.convertedDealValue).toBe(1950000);

    // Conversion Rate: 3 / 10 = 30.0%; Closed Win Rate: 3 / (3 + 1) = 75.0%
    expect(result.kpis.conversionRate).toBe(30);
    expect(result.kpis.closedWinRate).toBe(75);
  });

  it('evaluates all 7 date presets (Today, Yesterday, Last 7d, Last 30d, This Month, Last Month, Custom)', () => {
    const runPreset = (
      datePreset: DashboardFilters['datePreset'],
      customFrom = '',
      customTo = ''
    ) =>
      computeDashboardAnalytics({
        leads: SYNTHETIC_LEADS,
        members: MEMBERS,
        pipelineStages: DEFAULT_PIPELINE_STAGES,
        filters: { ...DEFAULT_DASHBOARD_FILTERS, datePreset, customFrom, customTo },
        role: 'sales_manager',
        currentUid: 'mgr-rohan',
        now: NOW,
      });

    // Today (2026-06-17): L1, L2
    expect(runPreset('today').kpis.totalLeads).toBe(2);
    expect(runPreset('today').kpis.convertedLeads).toBe(0);

    // Yesterday (2026-06-16): L3 (won), L4 (open)
    const yest = runPreset('yesterday');
    expect(yest.kpis.totalLeads).toBe(2);
    expect(yest.kpis.convertedLeads).toBe(1);
    expect(yest.kpis.convertedDealValue).toBe(800000);
    expect(yest.kpis.conversionRate).toBe(50);

    // Last 7 Days (2026-06-11 .. 2026-06-17): L1, L2, L3, L4, L5, L6 (6 leads)
    const d7 = runPreset('last_7_days');
    expect(d7.kpis.totalLeads).toBe(6);
    expect(d7.kpis.convertedLeads).toBe(1);
    expect(d7.kpis.lostLeads).toBe(1);

    // Last 30 Days (2026-05-19 .. 2026-06-17): L1..L8 (8 leads; excludes L9 on May 10 and L10 on Apr 15)
    const d30 = runPreset('last_30_days');
    expect(d30.kpis.totalLeads).toBe(8);
    expect(d30.kpis.convertedLeads).toBe(2); // L3, L7
    expect(d30.kpis.convertedDealValue).toBe(1250000); // 800k + 450k
    expect(d30.kpis.conversionRate).toBe(25); // 2 / 8 = 25%

    // This Month (2026-06-01 .. 2026-06-17): L1..L7 (7 leads)
    const thisMonth = runPreset('this_month');
    expect(thisMonth.kpis.totalLeads).toBe(7);
    expect(thisMonth.kpis.convertedLeads).toBe(2);

    // Last Month (2026-05-01 .. 2026-05-31): L8 (May 22), L9 (May 10)
    const lastMonth = runPreset('last_month');
    expect(lastMonth.kpis.totalLeads).toBe(2);
    expect(lastMonth.kpis.convertedLeads).toBe(1); // L9
    expect(lastMonth.kpis.convertedDealValue).toBe(700000);

    // Custom Date Range (2026-06-05 .. 2026-06-16): L3, L4, L5, L6, L7 (5 leads)
    const custom = runPreset('custom', '2026-06-05', '2026-06-16');
    expect(custom.kpis.totalLeads).toBe(5);
    expect(custom.kpis.convertedLeads).toBe(2); // L3, L7
    expect(custom.kpis.lostLeads).toBe(1); // L6
    expect(custom.kpis.conversionRate).toBe(40);
  });

  it('reconciles all 12 columns of the Sales Team Performance Table with KPI totals', () => {
    const filters: DashboardFilters = { ...DEFAULT_DASHBOARD_FILTERS, datePreset: 'all_time' };
    const result = computeDashboardAnalytics({
      leads: SYNTHETIC_LEADS,
      members: MEMBERS,
      pipelineStages: DEFAULT_PIPELINE_STAGES,
      filters,
      role: 'client_admin',
      currentUid: 'admin-1',
      now: NOW,
    });

    const aarav = result.teamPerformance.find((r) => r.executiveUid === 'exec-aarav')!;
    const meera = result.teamPerformance.find((r) => r.executiveUid === 'exec-meera')!;

    // Aarav: L1 (open, hot, overdue), L3 (won), L5 (open, unclassified, today), L7 (won), L9 (won)
    expect(aarav).toMatchObject({
      assignedLeads: 5,
      unclassifiedLeads: 1,
      coldLeads: 0,
      warmLeads: 0,
      hotLeads: 1,
      convertedLeads: 3,
      lostLeads: 0,
      pendingFollowUps: 2, // L1 (overdue) + L5 (today)
      overdueHotLeads: 1, // L1
      conversionRate: 60, // 3/5
      convertedDealValue: 1950000,
    });

    // Meera: L2 (open, warm, today), L4 (open, cold, overdue), L6 (lost), L8 (open, hot, overdue), L10 (open, cold, upcoming)
    expect(meera).toMatchObject({
      assignedLeads: 5,
      unclassifiedLeads: 0,
      coldLeads: 2,
      warmLeads: 1,
      hotLeads: 1,
      convertedLeads: 0,
      lostLeads: 1,
      pendingFollowUps: 4, // L2 (today) + L4 (overdue) + L8 (overdue) + L10 (upcoming)
      overdueHotLeads: 1, // L8
      conversionRate: 0,
      convertedDealValue: 0,
    });

    // Totals row must mathematically reconcile with top-level KPIs
    expect(result.teamTotals.assignedLeads).toBe(result.kpis.totalLeads);
    expect(result.teamTotals.unclassifiedLeads).toBe(result.kpis.unclassifiedLeads);
    expect(result.teamTotals.coldLeads).toBe(result.kpis.coldLeads);
    expect(result.teamTotals.warmLeads).toBe(result.kpis.warmLeads);
    expect(result.teamTotals.hotLeads).toBe(result.kpis.hotLeads);
    expect(result.teamTotals.convertedLeads).toBe(result.kpis.convertedLeads);
    expect(result.teamTotals.lostLeads).toBe(result.kpis.lostLeads);
    expect(result.teamTotals.overdueHotLeads).toBe(result.kpis.overdueHotLeads);
    expect(result.teamTotals.convertedDealValue).toBe(result.kpis.convertedDealValue);
    expect(result.teamTotals.conversionRate).toBe(result.kpis.conversionRate);
  });

  it('strictly restricts sales_executive to their own performance even if a foreign executiveUid filter is passed', () => {
    const maliciousFilters: DashboardFilters = {
      ...DEFAULT_DASHBOARD_FILTERS,
      datePreset: 'all_time',
      executiveUid: 'exec-aarav', // Meera trying to inspect Aarav
    };

    const result = computeDashboardAnalytics({
      leads: SYNTHETIC_LEADS,
      members: MEMBERS,
      pipelineStages: DEFAULT_PIPELINE_STAGES,
      filters: maliciousFilters,
      role: 'sales_executive',
      currentUid: 'exec-meera',
      now: NOW,
    });

    expect(result.effectiveExecutiveUid).toBe('exec-meera');
    expect(result.kpis.totalLeads).toBe(5);
    expect(result.kpis.convertedLeads).toBe(0);
    expect(result.kpis.convertedDealValue).toBe(0);
    expect(result.kpis.overdueHotLeads).toBe(1); // Only L8
    expect(result.teamPerformance).toHaveLength(1);
    expect(result.teamPerformance[0].executiveUid).toBe('exec-meera');
  });

  it('filters accurately by Executive, Lead Source, and Campaign', () => {
    const res = computeDashboardAnalytics({
      leads: SYNTHETIC_LEADS,
      members: MEMBERS,
      pipelineStages: DEFAULT_PIPELINE_STAGES,
      filters: {
        ...DEFAULT_DASHBOARD_FILTERS,
        datePreset: 'all_time',
        executiveUid: 'exec-aarav',
        source: 'Website',
        campaign: 'MonsoonSUV',
      },
      role: 'client_admin',
      currentUid: 'admin-1',
      now: NOW,
    });

    // Only L1 (open, hot) and L7 (won, 450k) match Aarav + Website + MonsoonSUV
    expect(res.kpis.totalLeads).toBe(2);
    expect(res.kpis.hotLeads).toBe(1);
    expect(res.kpis.convertedLeads).toBe(1);
    expect(res.kpis.convertedDealValue).toBe(450000);
    expect(res.kpis.conversionRate).toBe(50);
  });

  it('produces accurate datasets for all 6 charts (temperature, source, funnel, daily, monthly, executive)', () => {
    const res = computeDashboardAnalytics({
      leads: SYNTHETIC_LEADS,
      members: MEMBERS,
      pipelineStages: DEFAULT_PIPELINE_STAGES,
      filters: { ...DEFAULT_DASHBOARD_FILTERS, datePreset: 'all_time' },
      role: 'client_admin',
      currentUid: 'admin-1',
      now: NOW,
    });

    // 1. Temperature distribution (Active open only: sum = 6)
    const tempSum = res.temperatureDistribution.reduce((s, d) => s + d.count, 0);
    expect(tempSum).toBe(6);
    expect(res.temperatureDistribution.find((d) => d.key === 'hot')?.count).toBe(2);

    // 2. Source breakdown (sum = 10)
    const srcSum = res.sourceBreakdown.reduce((s, d) => s + d.leads, 0);
    expect(srcSum).toBe(10);
    const website = res.sourceBreakdown.find((d) => d.source === 'Website')!;
    expect(website.leads).toBe(3); // L1, L6, L7
    expect(website.converted).toBe(1); // L7

    // 3. Pipeline funnel (excludes terminal Lost stage -> 9 leads across active & Converted stages)
    const funnelSum = res.pipelineFunnel.reduce((s, d) => s + d.count, 0);
    expect(funnelSum).toBe(9);
    expect(res.pipelineFunnel.find((s) => s.stage === 'Converted')?.count).toBe(3);

    // 4 & 5. Monthly trends & monthly converted deal value (6-month window ending Jun 2026)
    expect(res.monthlyTrends).toHaveLength(6);
    const june = res.monthlyTrends.find((m) => m.monthKey === '2026-06')!;
    const may = res.monthlyTrends.find((m) => m.monthKey === '2026-05')!;
    const april = res.monthlyTrends.find((m) => m.monthKey === '2026-04')!;
    expect(june.leads).toBe(7); // L1..L7
    expect(june.converted).toBe(2); // L3, L7
    expect(june.convertedDealValue).toBe(1250000);
    expect(may.leads).toBe(2); // L8, L9
    expect(may.converted).toBe(1); // L9
    expect(may.convertedDealValue).toBe(700000);
    expect(april.leads).toBe(1); // L10

    // 6. Daily trends contain June 17 with 2 leads
    const june17 = res.dailyTrends.find((d) => d.dateKey === '2026-06-17');
    expect(june17?.leads).toBe(2);

    // 7. Executive conversion chart includes both executives with leads
    expect(res.executiveConversion.length).toBe(2);
  });

  it('maintains 1-to-1 drill-down count parity across all 13 KPI cards with LeadsView filtering', () => {
    const filters: DashboardFilters = {
      ...DEFAULT_DASHBOARD_FILTERS,
      datePreset: 'last_30_days',
    };
    const analytics = computeDashboardAnalytics({
      leads: SYNTHETIC_LEADS,
      members: MEMBERS,
      pipelineStages: DEFAULT_PIPELINE_STAGES,
      filters,
      role: 'client_admin',
      currentUid: 'admin-1',
      now: NOW,
    });

    const expectedCountByKpi: Record<DashboardKpiKey, number> = {
      total_leads: analytics.kpis.totalLeads,
      new_leads_today: analytics.kpis.newLeadsToday,
      unclassified_leads: analytics.kpis.unclassifiedLeads,
      cold_leads: analytics.kpis.coldLeads,
      warm_leads: analytics.kpis.warmLeads,
      hot_leads: analytics.kpis.hotLeads,
      converted_leads: analytics.kpis.convertedLeads,
      lost_leads: analytics.kpis.lostLeads,
      todays_followups: analytics.kpis.todaysFollowUps,
      overdue_followups: analytics.kpis.overdueFollowUps,
      overdue_hot_leads: analytics.kpis.overdueHotLeads,
      converted_deal_value: analytics.kpis.convertedLeads,
      conversion_rate: analytics.kpis.convertedLeads,
    };

    for (const [kpiKey, expectedCount] of Object.entries(expectedCountByKpi) as Array<
      [DashboardKpiKey, number]
    >) {
      const preset = buildKpiDrillDownPreset(kpiKey, filters, 'client_admin', 'admin-1', NOW);
      const matched = filterAndSortLeads(
        SYNTHETIC_LEADS,
        {
          showArchived: false,
          dateFrom: preset.dateFrom,
          dateTo: preset.dateTo,
          executiveUid: preset.executiveUid,
          temperature: preset.temperature,
          status: preset.status,
          stage: preset.stage,
          source: preset.source,
          campaign: preset.campaign,
          followUpStatus: preset.followUpStatus,
        },
        'updatedAt',
        'desc',
        NOW
      );
      expect(matched.length, `Drill-down mismatch for KPI "${kpiKey}"`).toBe(expectedCount);
    }
  });

  it('normalizes reversed custom date ranges safely', () => {
    const range = resolveDateRange('custom', '2026-06-20', '2026-06-10', NOW);
    expect(range.fromYmd).toBe('2026-06-10');
    expect(range.toYmd).toBe('2026-06-20');
    expect(range.startMs!).toBeLessThan(range.endMs!);
  });
});
