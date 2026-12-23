/**
 * Server-side access policy for the document API (/api/db).
 *
 * Re-implements the access model of the original firestore.rules: who may read and write each
 * path. The policy also restricts which company fields each role may change, so no role can
 * raise its own privileges. Field contents are checked afterwards by dataRules.ts.
 *
 * Roles inside a company: client_admin > sales_manager > sales_executive.
 * Super Admin: platform data only. No default access to a company's leads or workforce data.
 */
import { getDocument, runQuery } from './store.ts';

export type TenantRole = 'client_admin' | 'sales_manager' | 'sales_executive';
type Data = Record<string, unknown> | null;

export interface AccessActor {
  uid: string;
  email: string;
}

export interface CompanyAccess {
  companyExists: boolean;
  companyActive: boolean;
  /** Active member of the company, whatever the company's subscription state. */
  memberActive: boolean;
  role: TenantRole | null;
}

const ROLES: TenantRole[] = ['client_admin', 'sales_manager', 'sales_executive'];

/** Company fields a Client Admin may change (Super Admin may change anything). */
const COMPANY_ADMIN_KEYS = new Set([
  'name', 'industry', 'city', 'companyEmail', 'companyPhone', 'timezone', 'currency',
  'logoUrl', 'faviconUrl', 'brandPrimaryColor', 'brandAccentColor', 'pipelineStages',
  'hotFollowUpHours', 'warmFollowUpDays', 'coldFollowUpDays', 'dataRetentionDays',
  'archivedLeadRetentionDays', 'activeUserCount', 'leadCount', 'updatedAt',
]);
const COMPANY_MEMBER_KEYS = new Set(['leadCount', 'updatedAt']);
const COMPANY_INVITEE_KEYS = new Set(['activeUserCount', 'updatedAt']);
const INVITE_CLAIM_KEYS = new Set(['status', 'claimedByUid', 'updatedAt']);

/** Sub-collections whose documents belong to one employee (owner field in brackets). */
const EMPLOYEE_OWNED: Record<string, string> = {
  attendance_sessions: 'employeeUid',
  break_sessions: 'employeeUid',
  employee_activity_events: 'employeeUid',
  meeting_reports: 'employeeUid',
  attendance_correction_requests: 'employeeUid',
  approved_leave_records: 'employeeUid',
  field_meetings: 'assignedEmployeeUid',
};
const APPEND_ONLY = new Set(['auditLogs', 'interactions', 'importHistory', 'employee_activity_events', 'platformAuditLogs']);

function str(v: unknown): string {
  return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

function normalizeForCompare(v: unknown): unknown {
  if (v instanceof Date) return { $d: v.getTime() };
  if (Array.isArray(v)) return v.map(normalizeForCompare);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = normalizeForCompare((v as Record<string, unknown>)[k]);
    }
    return out;
  }
  return v;
}

export function changedKeys(before: Data, after: Data): Set<string> {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const changed = new Set<string>();
  for (const k of keys) {
    const a = JSON.stringify(normalizeForCompare(before?.[k]));
    const b = JSON.stringify(normalizeForCompare(after?.[k]));
    if (a !== b) changed.add(k);
  }
  return changed;
}

function onlyKeys(changed: Set<string>, allowed: Set<string>): boolean {
  for (const k of changed) if (!allowed.has(k)) return false;
  return true;
}

/** Per-request evaluation context with memoized lookups. */
export class AccessContext {
  private docs = new Map<string, Promise<Data>>();
  private companies = new Map<string, Promise<CompanyAccess>>();
  private invites = new Map<string, Promise<boolean>>();
  private superAdmin: Promise<boolean> | null = null;

  readonly actor: AccessActor;
  private readonly isBootstrapSuperAdminEmail: (email: string) => boolean;

  constructor(actor: AccessActor, isBootstrapSuperAdminEmail: (email: string) => boolean) {
    this.actor = actor;
    this.isBootstrapSuperAdminEmail = isBootstrapSuperAdminEmail;
  }

  private doc(path: string): Promise<Data> {
    if (!this.docs.has(path)) {
      this.docs.set(
        path,
        getDocument(path)
          .then((d) => (d.exists ? d.data : null))
          .catch(() => null)
      );
    }
    return this.docs.get(path)!;
  }

  isSuperAdmin(): Promise<boolean> {
    if (!this.superAdmin) {
      this.superAdmin = (async () => {
        if (this.isBootstrapSuperAdminEmail(this.actor.email)) return true;
        const rec = await this.doc(`platformAdmins/${this.actor.uid}`);
        return Boolean(rec && rec.active === true);
      })();
    }
    return this.superAdmin;
  }

  company(companyId: string): Promise<CompanyAccess> {
    if (!this.companies.has(companyId)) {
      this.companies.set(companyId, this.resolveCompany(companyId));
    }
    return this.companies.get(companyId)!;
  }

  private async resolveCompany(companyId: string): Promise<CompanyAccess> {
    const none: CompanyAccess = { companyExists: false, companyActive: false, memberActive: false, role: null };
    if (!companyId || companyId.includes('/')) return none;
    const company = await this.doc(`companies/${companyId}`);
    if (!company) return none;
    const companyActive =
      company.status === 'active' &&
      company.subscriptionStatus !== 'suspended' &&
      company.subscriptionStatus !== 'expired';

    if (str(company.adminEmail).toLowerCase() === this.actor.email) {
      return { companyExists: true, companyActive, memberActive: true, role: 'client_admin' };
    }
    const member = await this.doc(`companies/${companyId}/members/${this.actor.uid}`);
    if (member) {
      const role = ROLES.includes(member.role as TenantRole) ? (member.role as TenantRole) : null;
      const active = member.status === 'active' && (member.companyId === undefined || member.companyId === companyId);
      return { companyExists: true, companyActive, memberActive: active && role !== null, role: active ? role : null };
    }
    const membership = await this.doc(`userMemberships/${this.actor.uid}`);
    if (membership && membership.companyId === companyId && membership.status === 'active') {
      const role = ROLES.includes(membership.role as TenantRole) ? (membership.role as TenantRole) : null;
      return { companyExists: true, companyActive, memberActive: role !== null, role };
    }
    return { companyExists: true, companyActive, memberActive: false, role: null };
  }

  /** True when an invite for the caller's email exists for this company (and role, if given). */
  hasInvite(companyId: string, role?: unknown): Promise<boolean> {
    const key = `${companyId}|${str(role)}`;
    if (!this.invites.has(key)) {
      this.invites.set(
        key,
        runQuery({
          parent: 'companyInvites',
          filters: [
            { field: 'email', op: '==', value: this.actor.email },
            { field: 'companyId', op: '==', value: companyId },
          ],
          limit: 25,
        })
          .then((rows) =>
            rows.some((r) => {
              const inv = r.data || {};
              const usable =
                inv.status === 'pending' || (inv.status === 'claimed' && inv.claimedByUid === this.actor.uid);
              return usable && (role === undefined || inv.role === role);
            })
          )
          .catch(() => false)
      );
    }
    return this.invites.get(key)!;
  }
}

interface Levels {
  sa: boolean;
  access: CompanyAccess;
  /** Active member of an active company. */
  member: boolean;
  admin: boolean;
  manager: boolean;
  adminOrManager: boolean;
  /** Client Admin read-only access to preserved data of a locked company. */
  exportAdmin: boolean;
}

async function levels(ctx: AccessContext, companyId: string): Promise<Levels> {
  const [sa, access] = await Promise.all([ctx.isSuperAdmin(), ctx.company(companyId)]);
  const member = access.memberActive && access.companyActive;
  const admin = member && access.role === 'client_admin';
  const manager = member && access.role === 'sales_manager';
  return {
    sa,
    access,
    member,
    admin,
    manager,
    adminOrManager: admin || manager,
    exportAdmin: access.memberActive && access.role === 'client_admin',
  };
}

function split(path: string): string[] {
  return path.split('/');
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function canRead(ctx: AccessContext, path: string, data: Data): Promise<boolean> {
  const seg = split(path);
  const uid = ctx.actor.uid;
  const email = ctx.actor.email;

  if (seg.length === 2) {
    const [col, id] = seg;
    switch (col) {
      case 'publicBranding':
        return true;
      case 'platformAdmins':
        return id === uid || (await ctx.isSuperAdmin());
      case 'userMemberships':
        if (id === uid || (await ctx.isSuperAdmin())) return true;
        return Boolean(data) && (await levels(ctx, str(data!.companyId))).admin;
      case 'companyInvites':
        if (await ctx.isSuperAdmin()) return true;
        if (!data) return false;
        if (str(data.email).toLowerCase() === email) return true;
        return (await levels(ctx, str(data.companyId))).admin;
      case 'companies': {
        if (await ctx.isSuperAdmin()) return true;
        return (await ctx.company(id)).memberActive;
      }
      default:
        return ctx.isSuperAdmin();
    }
  }

  if (seg[0] !== 'companies' || seg.length !== 4) return ctx.isSuperAdmin();
  const [, companyId, col, docId] = seg;
  const L = await levels(ctx, companyId);
  const d = data || {};

  switch (col) {
    case 'members':
      return L.sa || L.member || L.exportAdmin || docId === uid;
    case 'brandingAssets':
    case 'attendance_settings':
    case 'employee_teams':
    case 'holidays':
    case 'integrations':
      return L.member;
    case 'auditLogs':
      return L.admin;
    case 'leads':
    case 'followups':
      return L.exportAdmin || (L.member && (L.adminOrManager || d.assignedToUid === uid));
    case 'interactions':
      return (
        L.exportAdmin ||
        (L.member && (L.adminOrManager || d.authorUid === uid || d.leadAssigneeUid === uid))
      );
    case 'importHistory':
      return L.exportAdmin || (L.member && (L.adminOrManager || d.createdByUid === uid));
    case 'notifications':
      return L.member && d.recipientUid === uid;
    case 'integrationEvents':
    case 'automation_rules':
    case 'automation_logs':
      return L.adminOrManager;
    case 'automation_state':
      return false;
    case 'workforce_states':
      return L.member && (docId === uid || L.adminOrManager);
    default: {
      const ownerField = EMPLOYEE_OWNED[col];
      if (ownerField) {
        return (
          L.exportAdmin ||
          (L.member && (L.admin || d[ownerField] === uid || (L.manager && d.reportingManagerUid === uid)))
        );
      }
      return L.member;
    }
  }
}

// ---------------------------------------------------------------------------
// Writes (before = stored document or null, after = resulting document or null for delete)
// ---------------------------------------------------------------------------

export async function canWrite(ctx: AccessContext, path: string, before: Data, after: Data): Promise<boolean> {
  const seg = split(path);
  const uid = ctx.actor.uid;
  const email = ctx.actor.email;
  const sa = await ctx.isSuperAdmin();
  const isCreate = before === null;
  const isDelete = after === null;
  const subject = (after || before || {}) as Record<string, unknown>;

  if (seg.length === 2) {
    const [col, id] = seg;
    if (APPEND_ONLY.has(col) && !isCreate) return false;
    switch (col) {
      case 'platformAdmins':
      case 'platformAuditLogs':
        return sa && !isDelete;
      case 'userMemberships': {
        if (isDelete) return false;
        if (sa) return true;
        const fromCompany = str(before?.companyId);
        const toCompany = str(after!.companyId);
        if ((!before || fromCompany === toCompany) && (await levels(ctx, toCompany)).admin) return true;
        return (
          id === uid &&
          str(after!.email).toLowerCase() === email &&
          after!.status === 'active' &&
          (await ctx.hasInvite(toCompany, after!.role))
        );
      }
      case 'companyInvites': {
        if (isDelete) return false;
        if (sa) return true;
        const companyId = str(subject.companyId);
        if (before && str(before.companyId) !== str(after!.companyId)) return false;
        if ((await levels(ctx, companyId)).admin) return true;
        return (
          Boolean(before) &&
          str(before!.email).toLowerCase() === email &&
          before!.status === 'pending' &&
          after!.status === 'claimed' &&
          after!.claimedByUid === uid &&
          onlyKeys(changedKeys(before, after), INVITE_CLAIM_KEYS)
        );
      }
      case 'publicBranding':
        return !isDelete && (sa || (await levels(ctx, id)).admin);
      case 'companies': {
        if (isDelete) return false;
        if (sa) return true;
        if (isCreate) return false;
        const changed = changedKeys(before, after);
        const L = await levels(ctx, id);
        if (L.admin && onlyKeys(changed, COMPANY_ADMIN_KEYS)) return true;
        if (L.member && onlyKeys(changed, COMPANY_MEMBER_KEYS)) return true;
        return onlyKeys(changed, COMPANY_INVITEE_KEYS) && (await ctx.hasInvite(id));
      }
      default:
        return sa;
    }
  }

  if (seg[0] !== 'companies' || seg.length !== 4) return sa;
  const [, companyId, col, docId] = seg;
  if (APPEND_ONLY.has(col) && !isCreate) return false;
  if (str(subject.companyId) && str(subject.companyId) !== companyId) return false;
  const L = await levels(ctx, companyId);

  switch (col) {
    case 'members': {
      if (isDelete) return false;
      if (L.sa || L.admin) return true;
      if (docId !== uid) return false;
      const sameRights =
        Boolean(before) &&
        after!.role === before!.role &&
        after!.status === before!.status &&
        str(after!.companyId) === str(before!.companyId);
      if (sameRights && L.member) return true;
      return after!.status === 'active' && (await ctx.hasInvite(companyId, after!.role));
    }
    case 'auditLogs':
      return L.admin;
    case 'brandingAssets':
    case 'attendance_settings':
    case 'holidays':
      return L.admin;
    case 'employee_teams':
      return L.adminOrManager;
    case 'leads':
      if (isDelete) return L.admin;
      return (
        L.member &&
        (L.adminOrManager || ((isCreate || before!.assignedToUid === uid) && after!.assignedToUid === uid))
      );
    case 'followups':
      if (isDelete) return L.adminOrManager || (L.member && before!.assignedToUid === uid);
      return (
        L.member &&
        (L.adminOrManager || ((isCreate || before!.assignedToUid === uid) && after!.assignedToUid === uid))
      );
    case 'interactions':
      if (isDelete) return L.admin;
      return L.member && (L.adminOrManager || after!.authorUid === uid);
    case 'importHistory':
      return L.member;
    case 'automation_rules':
      return L.adminOrManager;
    case 'automation_logs':
    case 'automation_state':
      return false; // Written only by the server (server/automation.ts).
    case 'notifications':
      if (isDelete) return false;
      if (isCreate) return L.member;
      return L.member && (before!.recipientUid === uid || L.adminOrManager);
    case 'integrations':
      if (isCreate || isDelete) return L.adminOrManager;
      return L.member;
    case 'integrationEvents':
      if (isDelete) return false;
      return isCreate ? L.member : L.adminOrManager;
    case 'workforce_states':
      return L.member && !isDelete && (docId === uid || L.adminOrManager);
    default: {
      const ownerField = EMPLOYEE_OWNED[col];
      if (ownerField) {
        if (isDelete) return L.adminOrManager;
        return L.member && (L.adminOrManager || subject[ownerField] === uid);
      }
      return L.adminOrManager;
    }
  }
}
