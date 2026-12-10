import { describe, expect, it } from 'vitest';
import {
  BACKUP_FORMAT_VERSION,
  buildCompanyBackupSnapshot,
  findRetentionExpiredLeads,
  normalizeRetentionPolicy,
  validateAndPlanBackupRestore,
} from './backupRestore';
import type { Company, CompanyMember, FollowUp, Lead } from '../types/crm';

function makeSyntheticCompany(id = 'comp_synth_alpha'): Company {
  return {
    id,
    name: 'Synthetic Alpha Enterprises',
    industry: 'Automotive',
    city: 'Pune',
    companyEmail: 'sales@synth-alpha.example',
    companyPhone: '+91 20 6721 0000',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    logoUrl: '',
    brandPrimaryColor: '#142A48',
    brandAccentColor: '#D4AF37',
    status: 'active',
    subscriptionStatus: 'active',
    planName: 'Growth',
    renewalDate: '2027-01-01',
    maxUsers: 25,
    activeUserCount: 3,
    leadCount: 2,
    pipelineStages: ['New Lead', 'Contacted', 'Qualified', 'Converted', 'Lost'],
    dataRetentionDays: 365,
    archivedLeadRetentionDays: 180,
    adminEmail: 'admin@synth-alpha.example',
    createdByUid: 'uid_super',
  };
}

function makeSyntheticMembers(companyId = 'comp_synth_alpha'): CompanyMember[] {
  return [
    {
      id: 'uid_admin_1',
      companyId,
      uid: 'uid_admin_1',
      email: 'admin@synth-alpha.example',
      displayName: 'Ananya Deshmukh',
      designation: 'Sales Director',
      phone: '+91 98220 00001',
      role: 'client_admin',
      status: 'active',
      createdByUid: 'uid_super',
    },
    // Foreign tenant record that MUST be stripped out during backup creation
    {
      id: 'uid_foreign',
      companyId: 'comp_other_tenant',
      uid: 'uid_foreign',
      email: 'intruder@other.example',
      displayName: 'Foreign User',
      designation: 'Admin',
      phone: '',
      role: 'client_admin',
      status: 'active',
      createdByUid: 'uid_super',
    },
  ];
}

function makeSyntheticLeads(companyId = 'comp_synth_alpha'): Lead[] {
  return [
    {
      id: 'lead_synth_001',
      companyId,
      fullName: 'Vikram Kulkarni',
      companyOrOrg: 'Kulkarni Logistics',
      email: 'vikram@kulkarni.example',
      phone: '+91 98221 11223',
      source: 'Website',
      campaignName: 'Q4 Fleet Enquiry',
      stage: 'Qualified',
      temperature: 'hot',
      lead_temperature: 'hot',
      expectedDealValue: 1850000,
      convertedDealValue: 0,
      dealValueInr: 1850000,
      assignedToUid: 'uid_admin_1',
      assignedToName: 'Ananya Deshmukh',
      nextFollowUpAt: '2026-12-01T11:00',
      notesSummary: 'Requested 3-unit fleet quotation.',
      status: 'open',
      isArchived: false,
      createdByUid: 'uid_admin_1',
      createdAt: '2026-11-01T09:00:00.000Z',
      updatedAt: '2026-11-20T09:00:00.000Z',
    },
    {
      id: 'lead_synth_002',
      companyId,
      fullName: 'Meera Joshi',
      companyOrOrg: 'Joshi Dental',
      email: 'meera@joshi.example',
      phone: '+91 98221 99887',
      source: 'Meta Ads',
      campaignName: 'Diwali SUV Campaign',
      stage: 'Converted',
      temperature: 'warm',
      lead_temperature: 'warm',
      expectedDealValue: 1200000,
      convertedDealValue: 1180000,
      dealValueInr: 1200000,
      assignedToUid: 'uid_admin_1',
      assignedToName: 'Ananya Deshmukh',
      nextFollowUpAt: '',
      notesSummary: 'Delivered and invoiced.',
      status: 'won',
      isArchived: false,
      createdByUid: 'uid_admin_1',
      createdAt: '2025-05-01T09:00:00.000Z',
      updatedAt: '2025-06-01T09:00:00.000Z',
    },
  ];
}

function makeSyntheticFollowUps(companyId = 'comp_synth_alpha'): FollowUp[] {
  return [
    {
      id: 'fu_synth_001',
      companyId,
      leadId: 'lead_synth_001',
      leadName: 'Vikram Kulkarni',
      assignedToUid: 'uid_admin_1',
      assignedToName: 'Ananya Deshmukh',
      dueAt: '2026-12-01T11:00',
      type: 'call',
      priority: 'high',
      note: 'Share revised fleet financing schedule.',
      status: 'pending',
      createdByUid: 'uid_admin_1',
      createdAt: '2026-11-20T10:00:00.000Z',
    },
  ];
}

describe('Backup & Synthetic Restoration Round-Trip Verification', () => {
  it('exports a tenant-scoped checksum-verified backup and restores synthetic records cleanly', () => {
    const company = makeSyntheticCompany();
    const members = makeSyntheticMembers(company.id);
    const leads = makeSyntheticLeads(company.id);
    const followUps = makeSyntheticFollowUps(company.id);

    const snapshot = buildCompanyBackupSnapshot({
      company,
      members,
      leads,
      followUps,
      exportedByEmail: 'admin@synth-alpha.example',
      exportedAt: new Date('2026-11-26T00:00:00.000Z'),
    });

    expect(snapshot.formatVersion).toBe(BACKUP_FORMAT_VERSION);
    expect(snapshot.companyId).toBe(company.id);
    // Foreign member from comp_other_tenant MUST be excluded
    expect(snapshot.members).toHaveLength(1);
    expect(snapshot.counts).toEqual({ members: 1, leads: 2, followUps: 1 });
    expect(snapshot.checksum).toMatch(/^fnv64_[a-f0-9]{16}$/);

    // Ensure zero secrets/tokens exist in serialized backup JSON
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('accessToken');
    expect(serialized).not.toContain('encryptedWebhookKey');
    expect(serialized).not.toContain('google_key');

    // Simulate clean disaster-recovery restore into an empty tenant workspace
    const restorePlan = validateAndPlanBackupRestore({
      rawJson: serialized,
      targetCompanyId: company.id,
      existingLeads: [],
      existingFollowUps: [],
    });

    expect(restorePlan.valid).toBe(true);
    expect(restorePlan.checksumVerified).toBe(true);
    expect(restorePlan.errors).toHaveLength(0);
    expect(restorePlan.leadsToRestore).toHaveLength(2);
    expect(restorePlan.followUpsToRestore).toHaveLength(1);
    expect(restorePlan.leadsToRestore[0].fullName).toBe('Vikram Kulkarni');
    expect(restorePlan.leadsToRestore[1].convertedDealValue).toBe(1180000);
    expect(restorePlan.followUpsToRestore[0].leadId).toBe('lead_synth_001');
  });

  it('skips existing duplicate leads non-destructively during partial re-restore', () => {
    const company = makeSyntheticCompany();
    const leads = makeSyntheticLeads(company.id);
    const followUps = makeSyntheticFollowUps(company.id);

    const snapshot = buildCompanyBackupSnapshot({
      company,
      members: makeSyntheticMembers(company.id),
      leads,
      followUps,
      exportedByEmail: 'admin@synth-alpha.example',
    });

    // Simulate 1 lead still present in workspace (by normalized phone) and 1 missing lead
    const restorePlan = validateAndPlanBackupRestore({
      rawJson: JSON.stringify(snapshot),
      targetCompanyId: company.id,
      existingLeads: [leads[0]],
      existingFollowUps: [],
    });

    expect(restorePlan.valid).toBe(true);
    expect(restorePlan.skippedDuplicateLeadIds).toEqual(['lead_synth_001']);
    expect(restorePlan.leadsToRestore.map((l) => l.id)).toEqual(['lead_synth_002']);
    // Follow-up for existing lead_synth_001 is still safely restorable
    expect(restorePlan.followUpsToRestore.map((f) => f.id)).toEqual(['fu_synth_001']);
  });

  it('blocks cross-tenant backup restoration and detects tampered checksums', () => {
    const company = makeSyntheticCompany('comp_synth_alpha');
    const snapshot = buildCompanyBackupSnapshot({
      company,
      members: makeSyntheticMembers(company.id),
      leads: makeSyntheticLeads(company.id),
      followUps: makeSyntheticFollowUps(company.id),
      exportedByEmail: 'admin@synth-alpha.example',
    });

    // 1. Cross-tenant restore attempt into comp_synth_beta
    const crossTenant = validateAndPlanBackupRestore({
      rawJson: JSON.stringify(snapshot),
      targetCompanyId: 'comp_synth_beta',
      existingLeads: [],
      existingFollowUps: [],
    });
    expect(crossTenant.valid).toBe(false);
    expect(crossTenant.errors.some((e) => e.includes('Cross-tenant restore blocked'))).toBe(true);

    // 2. Tampered backup payload (altering deal value after export)
    const tampered = JSON.parse(JSON.stringify(snapshot));
    tampered.leads[0].expectedDealValue = 999999999;
    const tamperedPlan = validateAndPlanBackupRestore({
      rawJson: JSON.stringify(tampered),
      targetCompanyId: company.id,
      existingLeads: [],
      existingFollowUps: [],
    });
    expect(tamperedPlan.valid).toBe(false);
    expect(tamperedPlan.checksumVerified).toBe(false);
    expect(tamperedPlan.errors.some((e) => e.includes('checksum mismatch'))).toBe(true);
  });
});

describe('Data Privacy — Configurable Retention Policy Evaluation', () => {
  it('identifies active and archived leads exceeding configured retention windows', () => {
    const now = new Date('2026-11-26T00:00:00.000Z');
    const leads: Lead[] = [
      ...makeSyntheticLeads('comp_synth_alpha'),
      {
        ...makeSyntheticLeads('comp_synth_alpha')[0],
        id: 'lead_archived_old',
        isArchived: true,
        archivedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const review = findRetentionExpiredLeads(
      leads,
      normalizeRetentionPolicy({ dataRetentionDays: 365, archivedLeadRetentionDays: 180 }),
      now
    );

    expect(review.expiredActiveLeads.map((l) => l.id)).toEqual(['lead_synth_002']);
    expect(review.expiredArchivedLeads.map((l) => l.id)).toEqual(['lead_archived_old']);

    // 0 = retain indefinitely -> zero records flagged
    const indefinite = findRetentionExpiredLeads(
      leads,
      normalizeRetentionPolicy({ dataRetentionDays: 0, archivedLeadRetentionDays: 0 }),
      now
    );
    expect(indefinite.expiredActiveLeads).toHaveLength(0);
    expect(indefinite.expiredArchivedLeads).toHaveLength(0);
  });
});
