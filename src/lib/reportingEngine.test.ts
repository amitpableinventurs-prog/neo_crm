import { describe, expect, it } from 'vitest';
import {
  buildReportCsv,
  DEFAULT_REPORT_FILTERS,
  describeAppliedFilters,
  generateReport,
  REPORT_DEFINITIONS,
  sanitizeReportCsvCell,
} from './reportingEngine';
import type { Company, CompanyMember, FollowUp, Lead, ReportFilters } from '../types/crm';

const NOW = new Date('2026-11-25T10:30:00.000Z');

const SAMPLE_COMPANY: Pick<Company, 'name' | 'currency' | 'timezone'> = {
  name: 'Apex Motors India',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
};

const SAMPLE_MEMBERS: CompanyMember[] = [
  {
    id: 'uid_admin',
    companyId: 'comp_apex',
    uid: 'uid_admin',
    email: 'admin@apex.in',
    displayName: 'Rohan Mehta',
    designation: 'Managing Director',
    phone: '+919820000001',
    role: 'client_admin',
    status: 'active',
    createdByUid: 'super',
  },
  {
    id: 'uid_exec1',
    companyId: 'comp_apex',
    uid: 'uid_exec1',
    email: 'ananya@apex.in',
    displayName: 'Ananya Sharma',
    designation: 'Senior Sales Executive',
    phone: '+919820000002',
    role: 'sales_executive',
    status: 'active',
    createdByUid: 'uid_admin',
  },
  {
    id: 'uid_exec2',
    companyId: 'comp_apex',
    uid: 'uid_exec2',
    email: 'vikram@apex.in',
    displayName: 'Vikram Nair',
    designation: 'Sales Executive',
    phone: '+919820000003',
    role: 'sales_executive',
    status: 'active',
    createdByUid: 'uid_admin',
  },
];

const SAMPLE_LEADS: Lead[] = [
  {
    id: 'lead_1',
    companyId: 'comp_apex',
    fullName: 'Siddharth Rao',
    companyOrOrg: 'Rao Logistics',
    email: 'sid@rao.in',
    phone: '+919811111111',
    productInterest: 'Apex EV SUV',
    source: 'Meta Ads',
    campaignName: 'Diwali_SUV_2026',
    stage: 'Converted',
    temperature: 'hot',
    lead_temperature: 'hot',
    expectedDealValue: 1800000,
    convertedDealValue: 1750000,
    dealValueInr: 1750000,
    assignedToUid: 'uid_exec1',
    assignedToName: 'Ananya Sharma',
    nextFollowUpAt: '',
    notesSummary: 'Paid booking advance',
    status: 'won',
    createdByUid: 'uid_admin',
    createdAt: '2026-11-20T09:00:00.000Z',
    updatedAt: '2026-11-22T09:00:00.000Z',
  },
  {
    id: 'lead_2',
    companyId: 'comp_apex',
    fullName: 'Meera Kulkarni',
    companyOrOrg: '',
    email: 'meera@example.com',
    phone: '+919822222222',
    productInterest: 'Apex Hybrid Sedan',
    source: 'Google Ads',
    campaignName: 'Search_Hybrid_Nov',
    stage: 'Test Drive / Demo',
    temperature: 'hot',
    lead_temperature: 'hot',
    expectedDealValue: 1500000,
    dealValueInr: 1500000,
    assignedToUid: 'uid_exec1',
    assignedToName: 'Ananya Sharma',
    nextFollowUpAt: '2026-11-24T10:00:00.000Z', // overdue relative to NOW
    notesSummary: 'High purchase intent',
    status: 'open',
    createdByUid: 'uid_exec1',
    createdAt: '2026-11-20T12:00:00.000Z',
    updatedAt: '2026-11-24T08:00:00.000Z',
  },
  {
    id: 'lead_3',
    companyId: 'comp_apex',
    fullName: 'Karan Desai',
    companyOrOrg: 'Desai Builders',
    email: 'karan@desai.in',
    phone: '+919833333333',
    productInterest: 'Apex EV SUV',
    source: 'Website',
    campaignName: 'Diwali_SUV_2026',
    stage: 'Proposal Sent',
    temperature: 'warm',
    lead_temperature: 'warm',
    expectedDealValue: 1900000,
    dealValueInr: 1900000,
    assignedToUid: 'uid_exec2',
    assignedToName: 'Vikram Nair',
    nextFollowUpAt: '2026-11-26T10:00:00.000Z',
    notesSummary: 'Comparing financing options',
    status: 'open',
    createdByUid: 'uid_admin',
    createdAt: '2026-11-18T11:00:00.000Z',
    updatedAt: '2026-11-19T11:00:00.000Z',
  },
  {
    id: 'lead_4',
    companyId: 'comp_apex',
    fullName: 'Pooja Verma',
    companyOrOrg: '',
    email: 'pooja@example.com',
    phone: '+919844444444',
    productInterest: 'Apex Hatchback',
    source: 'Meta Ads',
    campaignName: 'Diwali_SUV_2026',
    stage: 'Lost',
    temperature: 'cold',
    lead_temperature: 'cold',
    expectedDealValue: 900000,
    dealValueInr: 900000,
    assignedToUid: 'uid_exec2',
    assignedToName: 'Vikram Nair',
    nextFollowUpAt: '',
    notesSummary: 'Went with competitor financing',
    lostReason: 'Price too high',
    status: 'lost',
    createdByUid: 'uid_exec2',
    createdAt: '2026-10-15T09:00:00.000Z',
    updatedAt: '2026-10-20T09:00:00.000Z',
  },
  {
    id: 'lead_5',
    companyId: 'comp_apex',
    fullName: '=HYPERLINK("https://evil.test","FormulaLead")',
    companyOrOrg: '',
    email: 'unclass@example.com',
    phone: '+919855555555',
    productInterest: 'Apex EV SUV',
    source: 'Walk-in',
    campaignName: '',
    stage: 'New Enquiry',
    temperature: 'unclassified',
    lead_temperature: 'unclassified',
    expectedDealValue: 1600000,
    dealValueInr: 1600000,
    assignedToUid: 'uid_exec2',
    assignedToName: 'Vikram Nair',
    nextFollowUpAt: '2026-11-25T15:00:00.000Z',
    notesSummary: 'Walked in showroom',
    status: 'open',
    createdByUid: 'uid_exec2',
    createdAt: '2026-11-25T07:00:00.000Z',
    updatedAt: '2026-11-25T07:00:00.000Z',
  },
  {
    id: 'lead_archived',
    companyId: 'comp_apex',
    fullName: 'Archived Duplicate',
    companyOrOrg: '',
    email: 'arch@example.com',
    phone: '+919866666666',
    source: 'Website',
    stage: 'New Enquiry',
    temperature: 'cold',
    lead_temperature: 'cold',
    expectedDealValue: 500000,
    dealValueInr: 500000,
    assignedToUid: 'uid_exec1',
    assignedToName: 'Ananya Sharma',
    nextFollowUpAt: '',
    notesSummary: 'Archived',
    status: 'open',
    isArchived: true,
    createdByUid: 'uid_admin',
    createdAt: '2026-11-22T09:00:00.000Z',
    updatedAt: '2026-11-22T09:00:00.000Z',
  },
];

const SAMPLE_FOLLOWUPS: FollowUp[] = [
  {
    id: 'fu_1',
    companyId: 'comp_apex',
    leadId: 'lead_1',
    leadName: 'Siddharth Rao',
    assignedToUid: 'uid_exec1',
    assignedToName: 'Ananya Sharma',
    dueAt: '2026-11-21T09:00:00.000Z',
    type: 'call',
    priority: 'high',
    note: 'Closed booking',
    status: 'completed',
    createdByUid: 'uid_exec1',
    createdAt: '2026-11-20T09:30:00.000Z',
  },
  {
    id: 'fu_2',
    companyId: 'comp_apex',
    leadId: 'lead_2',
    leadName: 'Meera Kulkarni',
    assignedToUid: 'uid_exec1',
    assignedToName: 'Ananya Sharma',
    dueAt: '2026-11-24T09:00:00.000Z',
    type: 'test_drive',
    priority: 'high',
    note: 'Confirm showroom slot',
    status: 'pending',
    createdByUid: 'uid_exec1',
    createdAt: '2026-11-20T12:30:00.000Z',
  },
  {
    id: 'fu_3',
    companyId: 'comp_apex',
    leadId: 'lead_3',
    leadName: 'Karan Desai',
    assignedToUid: 'uid_exec2',
    assignedToName: 'Vikram Nair',
    dueAt: '2026-11-26T10:00:00.000Z',
    type: 'whatsapp',
    priority: 'medium',
    note: 'Send EMI schedule',
    status: 'pending',
    createdByUid: 'uid_exec2',
    createdAt: '2026-11-18T11:30:00.000Z',
  },
];

const ALL_TIME_FILTERS: ReportFilters = {
  ...DEFAULT_REPORT_FILTERS,
  datePreset: 'all_time',
};

describe('reportingEngine (8 essential reports & permissions)', () => {
  it('defines all 8 required essential reports', () => {
    expect(REPORT_DEFINITIONS).toHaveLength(8);
    expect(REPORT_DEFINITIONS.map((r) => r.id)).toEqual([
      'daily_leads',
      'monthly_sales',
      'employee_performance',
      'lead_temperature',
      'lead_source',
      'followup_productivity',
      'lost_reasons',
      'converted_sales_value',
    ]);
  });

  it('excludes archived leads across all reports and computes accurate Daily Lead Report', () => {
    const report = generateReport({
      reportId: 'daily_leads',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });

    // 5 non-archived leads across 4 distinct days
    expect(report.recordCount).toBe(5);
    expect(report.rows).toHaveLength(4);
    expect(report.totalsRow?.total).toBe(5);
    expect(report.totalsRow?.converted).toBe(1);
    expect(report.totalsRow?.lost).toBe(1);
  });

  it('computes Monthly Sales Report grouped by month with conversion rates and deal value', () => {
    const report = generateReport({
      reportId: 'monthly_sales',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });

    expect(report.rows).toHaveLength(2); // Nov 2026 and Oct 2026
    expect(report.rows[0].month).toBe('Nov 2026');
    expect(report.rows[0].total).toBe(4);
    expect(report.rows[0].converted).toBe(1);
    expect(report.rows[1].month).toBe('Oct 2026');
    expect(report.rows[1].lost).toBe(1);
  });

  it('computes Cold, Warm and Hot Lead Report excluding converted and lost leads from active intent', () => {
    const report = generateReport({
      reportId: 'lead_temperature',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });

    // Only 3 open leads: 1 Hot (lead_2), 1 Warm (lead_3), 0 Cold (lead_4 is lost), 1 Unclassified (lead_5)
    expect(report.recordCount).toBe(3);
    const byTemp = Object.fromEntries(report.rows.map((r) => [r.temperature, r.count]));
    expect(byTemp['Hot']).toBe(1);
    expect(byTemp['Warm']).toBe(1);
    expect(byTemp['Cold']).toBe(0);
    expect(byTemp['Unclassified']).toBe(1);
    expect(report.disclaimer).toContain('exclude 1 converted and 1 lost');
  });

  it('computes Employee Performance, Lead Source, Follow-up Productivity, Lost Reasons, and Converted Value reports', () => {
    const emp = generateReport({
      reportId: 'employee_performance',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });
    expect(emp.rows[0].executive).toBe('Ananya Sharma');
    expect(emp.rows[0].converted).toBe(1);

    const src = generateReport({
      reportId: 'lead_source',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });
    expect(src.rows[0].source).toBe('Meta Ads');
    expect(src.rows[0].total).toBe(2);

    const fu = generateReport({
      reportId: 'followup_productivity',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });
    expect(fu.recordCount).toBe(3);
    expect(fu.totalsRow?.completed).toBe(1);
    expect(fu.totalsRow?.overdue).toBe(1);

    const lost = generateReport({
      reportId: 'lost_reasons',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });
    expect(lost.recordCount).toBe(1);
    expect(lost.rows[0].reason).toBe('Price too high');

    const conv = generateReport({
      reportId: 'converted_sales_value',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });
    expect(conv.recordCount).toBe(1);
    expect(conv.rows[0].customer).toBe('Siddharth Rao');
    expect(conv.disclaimer).toContain('booked deal value');
  });

  it('enforces all 6 report filters accurately (date, executive, source, campaign, temperature, stage)', () => {
    const filtered = generateReport({
      reportId: 'daily_leads',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      filters: {
        datePreset: 'custom',
        customFrom: '2026-11-01',
        customTo: '2026-11-30',
        executiveUid: 'uid_exec1',
        source: 'Meta Ads',
        campaign: 'Diwali_SUV_2026',
        temperature: 'hot',
        stage: 'Converted',
      },
      role: 'sales_manager',
      currentUid: 'uid_admin',
      now: NOW,
    });

    expect(filtered.recordCount).toBe(1);
    expect(filtered.totalsRow?.converted).toBe(1);
  });

  it('strictly scopes reports to assigned records only for sales_executive role', () => {
    const execReport = generateReport({
      reportId: 'daily_leads',
      company: SAMPLE_COMPANY,
      leads: SAMPLE_LEADS,
      followUps: SAMPLE_FOLLOWUPS,
      members: SAMPLE_MEMBERS,
      // Even if someone passes executiveUid='uid_exec2', role scoping must restrict to uid_exec1
      filters: { ...ALL_TIME_FILTERS, executiveUid: 'uid_exec2' },
      role: 'sales_executive',
      currentUid: 'uid_exec1',
      now: NOW,
    });

    expect(execReport.recordCount).toBe(2); // only lead_1 and lead_2 belong to uid_exec1
    const desc = describeAppliedFilters(ALL_TIME_FILTERS, SAMPLE_MEMBERS, 'sales_executive');
    expect(desc).toContain('My Assigned Records');
  });

  it('neutralizes spreadsheet formula injection in CSV export and includes metadata header', () => {
    expect(sanitizeReportCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(sanitizeReportCsvCell('+1234')).toBe("'+1234");
    expect(sanitizeReportCsvCell('-SUM(A1:A2)')).toBe("'-SUM(A1:A2)");
    expect(sanitizeReportCsvCell('@evil')).toBe("'@evil");

    const report = generateReport({
      reportId: 'converted_sales_value',
      company: SAMPLE_COMPANY,
      leads: [
        {
          ...SAMPLE_LEADS[0],
          fullName: '=HYPERLINK("https://evil.test","Click")',
        },
      ],
      followUps: [],
      members: SAMPLE_MEMBERS,
      filters: ALL_TIME_FILTERS,
      role: 'client_admin',
      currentUid: 'uid_admin',
      now: NOW,
    });

    const csv = buildReportCsv({
      report,
      companyName: SAMPLE_COMPANY.name,
      appliedFiltersSummary: 'All Company Records',
    });

    expect(csv).toContain('Company,Apex Motors India');
    expect(csv).toContain('Report,Converted Sales Value Report');
    expect(csv).toContain('Reporting Period,All Time');
    expect(csv).toContain('Generated On,');
    expect(csv).toContain('"\'=HYPERLINK(""https://evil.test"",""Click"")"');
  });
});
