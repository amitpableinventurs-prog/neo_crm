import type {
  Company,
  IntegrationProvider,
  PaymentStatus,
  SubscriptionStatus,
} from '../types/crm';

export const SUBSCRIPTION_STATUS_META: Record<
  SubscriptionStatus,
  { label: string; textClass: string; dotClass: string; description: string }
> = {
  trial: {
    label: 'Trial',
    textClass: 'text-sky-700',
    dotClass: 'bg-sky-500',
    description: 'Evaluation period active before commercial conversion.',
  },
  active: {
    label: 'Active',
    textClass: 'text-emerald-700',
    dotClass: 'bg-emerald-500',
    description: 'Commercial subscription active and in good standing.',
  },
  expiring_soon: {
    label: 'Expiring Soon',
    textClass: 'text-amber-700',
    dotClass: 'bg-amber-500',
    description: 'Renewal due shortly. Follow up manually for renewal confirmation.',
  },
  expired: {
    label: 'Expired',
    textClass: 'text-rose-700',
    dotClass: 'bg-rose-500',
    description: 'Subscription term ended. Data preserved; Client Admin export remains available.',
  },
  suspended: {
    label: 'Suspended',
    textClass: 'text-red-700',
    dotClass: 'bg-red-600',
    description: 'Workspace access suspended by Super Admin. Data preserved; export available to Client Admin.',
  },
  past_due: {
    label: 'Expiring Soon',
    textClass: 'text-amber-700',
    dotClass: 'bg-amber-500',
    description: 'Legacy past-due status; review renewal and payment manually.',
  },
};

export const PRIMARY_SUBSCRIPTION_STATUSES: ReadonlyArray<{
  value: Exclude<SubscriptionStatus, 'past_due'>;
  label: string;
}> = [
  { value: 'trial', label: 'Trial' },
  { value: 'active', label: 'Active' },
  { value: 'expiring_soon', label: 'Expiring Soon' },
  { value: 'expired', label: 'Expired' },
  { value: 'suspended', label: 'Suspended' },
];

export const PAYMENT_STATUS_META: Record<
  PaymentStatus,
  { label: string; textClass: string }
> = {
  paid: { label: 'Paid', textClass: 'text-emerald-700' },
  pending: { label: 'Pending', textClass: 'text-amber-700' },
  overdue: { label: 'Overdue', textClass: 'text-red-700' },
  trial: { label: 'Trial', textClass: 'text-sky-700' },
  waived: { label: 'Waived', textClass: 'text-slate-600' },
};

export const PAYMENT_STATUS_OPTIONS: ReadonlyArray<{
  value: PaymentStatus;
  label: string;
}> = [
  { value: 'paid', label: 'Paid' },
  { value: 'pending', label: 'Pending' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'trial', label: 'Trial' },
  { value: 'waived', label: 'Waived' },
];

export const INTEGRATION_OPTIONS: ReadonlyArray<{
  id: IntegrationProvider;
  label: string;
  shortLabel: string;
}> = [
  { id: 'meta_ads', label: 'Meta Lead Ads', shortLabel: 'Meta Ads' },
  { id: 'google_ads', label: 'Google Ads Lead Forms', shortLabel: 'Google Ads' },
  { id: 'website_capture', label: 'Website Lead Capture', shortLabel: 'Website API' },
];

export const EXPIRY_WARNING_DAYS = 14;

export type SubscriptionAlertSeverity = 'critical' | 'warning' | 'info' | 'none';

export interface SubscriptionAlert {
  companyId: string;
  companyName: string;
  severity: SubscriptionAlertSeverity;
  code: 'suspended' | 'expired' | 'overdue_expiry' | 'expiring_soon' | 'healthy';
  daysRemaining: number | null;
  expiryDate: string;
  label: string;
  message: string;
}

export interface CommercialPortfolioSummary {
  totalCompanies: number;
  trialCount: number;
  activeCount: number;
  expiringSoonCount: number;
  expiredCount: number;
  suspendedCount: number;
  totalActiveUsers: number;
  totalSeatCapacity: number;
  totalLeads: number;
  totalContractValueInr: number;
  alerts: SubscriptionAlert[];
}

export function getEffectiveExpiryDate(company: Pick<Company, 'subscriptionExpiryDate' | 'renewalDate'>): string {
  return (company.subscriptionExpiryDate || company.renewalDate || '').trim();
}

export function parseDateYmdToUtcMs(ymd: string): number | null {
  const m = ymd.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  return Number.isNaN(ms) ? null : ms;
}

export function isWorkspaceLocked(company: Pick<Company, 'status' | 'subscriptionStatus'> | null | undefined): boolean {
  if (!company) return false;
  return (
    company.status === 'suspended' ||
    company.subscriptionStatus === 'suspended' ||
    company.subscriptionStatus === 'expired'
  );
}

export function computeSubscriptionAlert(
  company: Pick<
    Company,
    'id' | 'name' | 'status' | 'subscriptionStatus' | 'subscriptionExpiryDate' | 'renewalDate' | 'paymentStatus'
  >,
  now = new Date()
): SubscriptionAlert {
  const expiryDate = getEffectiveExpiryDate(company);
  const expiryMs = expiryDate ? parseDateYmdToUtcMs(expiryDate) : null;
  const todayUtcStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0);
  const daysRemaining =
    expiryMs !== null ? Math.floor((expiryMs - todayUtcStart) / (24 * 60 * 60 * 1000)) : null;

  if (company.status === 'suspended' || company.subscriptionStatus === 'suspended') {
    return {
      companyId: company.id,
      companyName: company.name,
      severity: 'critical',
      code: 'suspended',
      daysRemaining,
      expiryDate,
      label: 'Suspended',
      message: `${company.name} is suspended. All tenant data is preserved and Client Admin export remains available.`,
    };
  }

  if (company.subscriptionStatus === 'expired') {
    return {
      companyId: company.id,
      companyName: company.name,
      severity: 'critical',
      code: 'expired',
      daysRemaining,
      expiryDate,
      label: 'Expired',
      message: `${company.name} subscription expired${expiryDate ? ` on ${expiryDate}` : ''}. Renew manually to restore CRM writes.`,
    };
  }

  if (daysRemaining !== null && daysRemaining < 0) {
    return {
      companyId: company.id,
      companyName: company.name,
      severity: 'critical',
      code: 'overdue_expiry',
      daysRemaining,
      expiryDate,
      label: `Overdue ${Math.abs(daysRemaining)}d`,
      message: `${company.name} passed its expiry date (${expiryDate}) ${Math.abs(daysRemaining)} day(s) ago. Review payment and update status.`,
    };
  }

  if (
    company.subscriptionStatus === 'expiring_soon' ||
    company.subscriptionStatus === 'past_due' ||
    (daysRemaining !== null && daysRemaining <= EXPIRY_WARNING_DAYS)
  ) {
    const daysText =
      daysRemaining === 0
        ? 'expires today'
        : daysRemaining !== null && daysRemaining > 0
        ? `expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'} (${expiryDate})`
        : 'is marked Expiring Soon';
    return {
      companyId: company.id,
      companyName: company.name,
      severity: 'warning',
      code: 'expiring_soon',
      daysRemaining,
      expiryDate,
      label: daysRemaining !== null ? `Expires in ${daysRemaining}d` : 'Expiring Soon',
      message: `${company.name} ${daysText}. Coordinate manual renewal with the Client Administrator.`,
    };
  }

  return {
    companyId: company.id,
    companyName: company.name,
    severity: 'none',
    code: 'healthy',
    daysRemaining,
    expiryDate,
    label: company.subscriptionStatus === 'trial' ? 'Trial Active' : 'Active',
    message: expiryDate
      ? `${company.name} subscription is active through ${expiryDate}.`
      : `${company.name} subscription is active.`,
  };
}

export function computeCommercialPortfolioSummary(
  companies: Company[],
  now = new Date()
): CommercialPortfolioSummary {
  let trialCount = 0;
  let activeCount = 0;
  let expiringSoonCount = 0;
  let expiredCount = 0;
  let suspendedCount = 0;
  let totalActiveUsers = 0;
  let totalSeatCapacity = 0;
  let totalLeads = 0;
  let totalContractValueInr = 0;
  const alerts: SubscriptionAlert[] = [];

  for (const company of companies) {
    totalActiveUsers += company.activeUserCount || 0;
    totalSeatCapacity += company.maxUsers || 0;
    totalLeads += company.leadCount || 0;

    const alert = computeSubscriptionAlert(company, now);
    if (alert.severity === 'critical' || alert.severity === 'warning') {
      alerts.push(alert);
    }

    if (company.status === 'suspended' || company.subscriptionStatus === 'suspended') {
      suspendedCount += 1;
    } else if (company.subscriptionStatus === 'expired') {
      expiredCount += 1;
    } else if (
      company.subscriptionStatus === 'expiring_soon' ||
      company.subscriptionStatus === 'past_due' ||
      alert.code === 'expiring_soon' ||
      alert.code === 'overdue_expiry'
    ) {
      expiringSoonCount += 1;
      totalContractValueInr += Number(company.subscriptionAmountInr || 0);
    } else if (company.subscriptionStatus === 'trial') {
      trialCount += 1;
      totalContractValueInr += Number(company.subscriptionAmountInr || 0);
    } else {
      activeCount += 1;
      totalContractValueInr += Number(company.subscriptionAmountInr || 0);
    }
  }

  const severityOrder: Record<SubscriptionAlertSeverity, number> = {
    critical: 0,
    warning: 1,
    info: 2,
    none: 3,
  };

  alerts.sort((a, b) => {
    const sDiff = severityOrder[a.severity] - severityOrder[b.severity];
    if (sDiff !== 0) return sDiff;
    const da = a.daysRemaining ?? 9999;
    const db = b.daysRemaining ?? 9999;
    return da - db;
  });

  return {
    totalCompanies: companies.length,
    trialCount,
    activeCount,
    expiringSoonCount,
    expiredCount,
    suspendedCount,
    totalActiveUsers,
    totalSeatCapacity,
    totalLeads,
    totalContractValueInr,
    alerts,
  };
}

export function formatCompanyCreatedDate(createdAt: Company['createdAt']): string {
  if (!createdAt) return '—';
  let date: Date | null = null;
  if (typeof createdAt === 'string') {
    const parsed = new Date(createdAt);
    date = Number.isNaN(parsed.getTime()) ? null : parsed;
  } else if (typeof createdAt === 'object' && 'toDate' in createdAt && typeof createdAt.toDate === 'function') {
    date = createdAt.toDate();
  } else if (typeof createdAt === 'object' && 'toMillis' in createdAt && typeof createdAt.toMillis === 'function') {
    date = new Date(createdAt.toMillis());
  }
  if (!date) return '—';
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}
