import { describe, expect, it } from 'vitest';
import { evaluateTenantAccess, type VerifiedActorContext } from '../../server/tenantGuard';
import {
  computeCommercialPortfolioSummary,
  computeSubscriptionAlert,
  isWorkspaceLocked,
} from './commercialManagement';
import type { Company } from '../types/crm';

const NOW = new Date('2026-11-25T10:00:00.000Z');

function makeCompany(overrides: Partial<Company> = {}): Company {
  return {
    id: 'comp_test',
    name: 'Test Corp',
    industry: 'Automotive',
    city: 'Pune',
    logoUrl: '',
    brandPrimaryColor: '#142A48',
    brandAccentColor: '#D4AF37',
    status: 'active',
    subscriptionStatus: 'active',
    planName: 'Growth Annual',
    renewalDate: '2027-06-30',
    subscriptionStartDate: '2026-07-01',
    subscriptionExpiryDate: '2027-06-30',
    subscriptionAmountInr: 36000,
    paymentStatus: 'paid',
    enabledIntegrations: ['meta_ads', 'website_capture'],
    maxUsers: 20,
    activeUserCount: 8,
    leadCount: 150,
    pipelineStages: ['New Enquiry', 'Converted', 'Lost'],
    adminEmail: 'admin@testcorp.in',
    adminName: 'Asha Patil',
    createdByUid: 'super_1',
    createdAt: '2026-07-01T09:00:00.000Z',
    ...overrides,
  };
}

function makeActor(overrides: Partial<VerifiedActorContext> = {}): VerifiedActorContext {
  return {
    uid: 'user_1',
    email: 'admin@testcorp.in',
    emailVerified: true,
    isSuperAdmin: false,
    membership: {
      uid: 'user_1',
      email: 'admin@testcorp.in',
      displayName: 'Asha Patil',
      companyId: 'comp_test',
      role: 'client_admin',
      status: 'active',
    },
    company: {
      id: 'comp_test',
      name: 'Test Corp',
      status: 'active',
      subscriptionStatus: 'active',
      industry: 'Automotive',
      city: 'Pune',
      brandPrimaryColor: '#142A48',
      brandAccentColor: '#D4AF37',
      maxUsers: 20,
      activeUserCount: 8,
      leadCount: 150,
      pipelineStages: ['New Enquiry', 'Converted', 'Lost'],
    },
    ...overrides,
  };
}

describe('commercialManagement (subscription lifecycle & alerts)', () => {
  it('flags companies expiring within 14 days with warning alert', () => {
    const expiring = makeCompany({
      id: 'comp_exp',
      name: 'Near Renewal Ltd',
      subscriptionStatus: 'active',
      subscriptionExpiryDate: '2026-12-03', // 8 days after NOW
      renewalDate: '2026-12-03',
    });

    const alert = computeSubscriptionAlert(expiring, NOW);
    expect(alert.severity).toBe('warning');
    expect(alert.code).toBe('expiring_soon');
    expect(alert.daysRemaining).toBe(8);
    expect(isWorkspaceLocked(expiring)).toBe(false);
  });

  it('flags expired and suspended accounts as critical and locks workspace mutations', () => {
    const expired = makeCompany({
      id: 'comp_expired',
      name: 'Expired Clinic',
      status: 'active',
      subscriptionStatus: 'expired',
      subscriptionExpiryDate: '2026-11-10',
    });
    const suspended = makeCompany({
      id: 'comp_suspended',
      name: 'Suspended Motors',
      status: 'suspended',
      subscriptionStatus: 'suspended',
    });

    expect(computeSubscriptionAlert(expired, NOW).code).toBe('expired');
    expect(computeSubscriptionAlert(expired, NOW).severity).toBe('critical');
    expect(isWorkspaceLocked(expired)).toBe(true);

    expect(computeSubscriptionAlert(suspended, NOW).code).toBe('suspended');
    expect(computeSubscriptionAlert(suspended, NOW).severity).toBe('critical');
    expect(isWorkspaceLocked(suspended)).toBe(true);
  });

  it('computes accurate portfolio summary counts, seats, contract value, and sorted alerts', () => {
    const portfolio = computeCommercialPortfolioSummary(
      [
        makeCompany({ id: 'c1', subscriptionStatus: 'active', subscriptionAmountInr: 40000, activeUserCount: 10, maxUsers: 20, leadCount: 100 }),
        makeCompany({ id: 'c2', subscriptionStatus: 'trial', subscriptionAmountInr: 0, activeUserCount: 3, maxUsers: 5, leadCount: 25 }),
        makeCompany({ id: 'c3', subscriptionStatus: 'expiring_soon', subscriptionExpiryDate: '2026-12-01', subscriptionAmountInr: 24000, activeUserCount: 5, maxUsers: 10, leadCount: 80 }),
        makeCompany({ id: 'c4', subscriptionStatus: 'expired', subscriptionExpiryDate: '2026-11-01', subscriptionAmountInr: 18000, activeUserCount: 4, maxUsers: 10, leadCount: 60 }),
        makeCompany({ id: 'c5', status: 'suspended', subscriptionStatus: 'suspended', subscriptionAmountInr: 30000, activeUserCount: 2, maxUsers: 10, leadCount: 40 }),
      ],
      NOW
    );

    expect(portfolio.totalCompanies).toBe(5);
    expect(portfolio.activeCount).toBe(1);
    expect(portfolio.trialCount).toBe(1);
    expect(portfolio.expiringSoonCount).toBe(1);
    expect(portfolio.expiredCount).toBe(1);
    expect(portfolio.suspendedCount).toBe(1);
    expect(portfolio.totalActiveUsers).toBe(24);
    expect(portfolio.totalSeatCapacity).toBe(55);
    expect(portfolio.totalLeads).toBe(305);
    // Only non-expired/non-suspended active commercial contracts count toward active ledger value
    expect(portfolio.totalContractValueInr).toBe(64000);
    // Critical alerts (expired + suspended) sort ahead of warning alerts (expiring_soon)
    expect(portfolio.alerts).toHaveLength(3);
    expect(portfolio.alerts[0].severity).toBe('critical');
    expect(portfolio.alerts[2].severity).toBe('warning');
  });
});

describe('server tenantGuard (suspended/expired export preservation & isolation)', () => {
  it('blocks operational CRM access on suspended companies while allowing Client Admin authorized export', () => {
    const adminInSuspended = makeActor({
      company: {
        ...makeActor().company!,
        status: 'suspended',
        subscriptionStatus: 'suspended',
      },
    });

    expect(evaluateTenantAccess(adminInSuspended, 'comp_test', 'leads').allowed).toBe(false);
    expect(evaluateTenantAccess(adminInSuspended, 'comp_test', 'company_settings').allowed).toBe(
      false
    );
    expect(evaluateTenantAccess(adminInSuspended, 'comp_test', 'export').allowed).toBe(true);
  });

  it('blocks operational CRM access on expired companies while allowing Client Admin authorized export', () => {
    const adminInExpired = makeActor({
      company: {
        ...makeActor().company!,
        status: 'active',
        subscriptionStatus: 'expired',
      },
    });

    expect(evaluateTenantAccess(adminInExpired, 'comp_test', 'leads').allowed).toBe(false);
    expect(evaluateTenantAccess(adminInExpired, 'comp_test', 'export').allowed).toBe(true);
  });

  it('denies non-admin roles export on suspended or expired workspaces', () => {
    const execInSuspended = makeActor({
      membership: {
        ...makeActor().membership!,
        role: 'sales_executive',
      },
      company: {
        ...makeActor().company!,
        status: 'suspended',
        subscriptionStatus: 'suspended',
      },
    });

    expect(evaluateTenantAccess(execInSuspended, 'comp_test', 'export').allowed).toBe(false);
  });

  it('denies cross-tenant export and denies Super Admin default customer export', () => {
    const adminInSuspended = makeActor({
      company: {
        ...makeActor().company!,
        status: 'suspended',
        subscriptionStatus: 'suspended',
      },
    });
    expect(evaluateTenantAccess(adminInSuspended, 'comp_other', 'export').allowed).toBe(false);

    const superAdminNoMembership = makeActor({
      isSuperAdmin: true,
      membership: null,
      company: null,
    });
    const decision = evaluateTenantAccess(superAdminNoMembership, 'comp_test', 'export');
    expect(decision.allowed).toBe(false);
    expect(decision.statusCode).toBe(403);
  });
});
