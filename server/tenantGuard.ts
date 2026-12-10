export type ServerTenantRole = 'client_admin' | 'sales_manager' | 'sales_executive';

export interface VerifiedActorContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  isSuperAdmin: boolean;
  membership: {
    uid: string;
    email: string;
    displayName: string;
    companyId: string;
    role: ServerTenantRole;
    status: 'active' | 'inactive';
  } | null;
  company: {
    id: string;
    name: string;
    status: 'active' | 'suspended';
    subscriptionStatus?: string;
    industry: string;
    city: string;
    companyEmail?: string;
    companyPhone?: string;
    timezone?: string;
    currency?: string;
    logoUrl?: string;
    faviconUrl?: string;
    brandPrimaryColor: string;
    brandAccentColor: string;
    maxUsers: number;
    activeUserCount: number;
    leadCount: number;
    pipelineStages: string[];
  } | null;
}

export interface TenantAuthorizationDecision {
  allowed: boolean;
  statusCode: number;
  reason: string;
}

export const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Pure, deterministic server-side tenant authorization guard.
 * Enforces strict tenant isolation and platform-admin privacy boundaries.
 */
export function evaluateTenantAccess(
  actor: VerifiedActorContext,
  targetCompanyId: string,
  resourceType: 'leads' | 'followups' | 'interactions' | 'company_settings' | 'team' | 'export'
): TenantAuthorizationDecision {
  if (!actor.uid || !actor.emailVerified) {
    return {
      allowed: false,
      statusCode: 401,
      reason: 'Verified authentication token is required.',
    };
  }

  if (!ID_PATTERN.test(targetCompanyId)) {
    return {
      allowed: false,
      statusCode: 400,
      reason: 'Invalid target company identifier.',
    };
  }

  // Platform Super Admin privacy invariant:
  // Customer contact records (leads, followups, interactions, export) are NEVER exposed
  // to Super Admin by default unless the user holds an explicit active membership in that company.
  if (!actor.membership) {
    if (
      actor.isSuperAdmin &&
      (resourceType === 'leads' ||
        resourceType === 'followups' ||
        resourceType === 'interactions' ||
        resourceType === 'export')
    ) {
      return {
        allowed: false,
        statusCode: 403,
        reason: 'Platform administrators cannot access customer contact records by default.',
      };
    }
    return {
      allowed: false,
      statusCode: 403,
      reason: 'No active company membership found for authenticated user.',
    };
  }

  if (actor.membership.status !== 'active') {
    return {
      allowed: false,
      statusCode: 403,
      reason: 'User membership is deactivated.',
    };
  }

  if (actor.membership.companyId !== targetCompanyId) {
    return {
      allowed: false,
      statusCode: 403,
      reason: `Cross-tenant access denied: caller belongs to ${actor.membership.companyId}, not ${targetCompanyId}.`,
    };
  }

  if (!actor.company || actor.company.id !== targetCompanyId) {
    return {
      allowed: false,
      statusCode: 403,
      reason: 'Tenant company record could not be verified.',
    };
  }

  const isLocked =
    actor.company.status !== 'active' ||
    actor.company.subscriptionStatus === 'suspended' ||
    actor.company.subscriptionStatus === 'expired';

  if (isLocked) {
    // Preserve authorized Client Administrator data export access even when suspended/expired
    if (resourceType === 'export' && actor.membership.role === 'client_admin') {
      return {
        allowed: true,
        statusCode: 200,
        reason: 'Authorized Client Administrator data export for suspended or expired workspace.',
      };
    }
    return {
      allowed: false,
      statusCode: 403,
      reason:
        actor.company.subscriptionStatus === 'expired'
          ? 'Company subscription has expired. Contact your Client Administrator or Neonage support.'
          : 'Company workspace is suspended.',
    };
  }

  if (resourceType === 'company_settings' && actor.membership.role !== 'client_admin') {
    return {
      allowed: false,
      statusCode: 403,
      reason: 'Only Client Administrators can modify company settings.',
    };
  }

  return {
    allowed: true,
    statusCode: 200,
    reason: 'Authorized tenant member.',
  };
}

export function sanitizeCsvValue(raw: string | number | null | undefined): string {
  const str = String(raw ?? '').replace(/\u0000/g, '');
  const formulaSafe = /^[\s\t\r]*[=+\-@]|^[\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}
