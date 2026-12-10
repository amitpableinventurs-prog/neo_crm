import React, { useMemo, useState } from 'react';
import {
  BarChart2,
  Building2,
  Calendar,
  Check,
  Copy,
  Mail,
  Phone,
  Plus,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  formatCurrency,
  formatDateTime,
  formatShortDate,
  ROLE_LABELS,
} from '../lib/validation';
import { EMPLOYEE_WORK_TYPE_LABELS } from '../lib/workforceEngine';
import {
  createCompanyInvite,
  revokeCompanyInvite,
  updateTeamMember,
} from '../services/crmService';
import { createEmployeeTeam, deleteEmployeeTeam } from '../services/workforceService';
import { SetUserPasswordModal } from './PasswordTools';
import type {
  Company,
  CompanyAuditLog,
  CompanyInvite,
  CompanyMember,
  EmployeeTeam,
  EmployeeWorkType,
  FollowUp,
  Lead,
  TenantRole,
} from '../types/crm';

interface TeamViewProps {
  company: Company;
  role: TenantRole;
  currentUid: string;
  members: CompanyMember[];
  invites: CompanyInvite[];
  leads: Lead[];
  followUps: FollowUp[];
  auditLogs: CompanyAuditLog[];
  teams?: EmployeeTeam[];
  branches?: string[];
  onWorkforceChanged?: () => Promise<void>;
}

export function TeamView({
  company,
  role,
  currentUid,
  members,
  invites,
  leads,
  followUps,
  auditLogs,
  teams = [],
  branches = ['Head Office'],
  onWorkforceChanged,
}: TeamViewProps) {
  const isAdmin = role === 'client_admin';
  const canInspectOthers = role === 'client_admin' || role === 'sales_manager';
  const currency = company.currency || 'INR';
  const timezone = company.timezone || 'Asia/Kolkata';

  const activeMembers = useMemo(() => members.filter((m) => m.status === 'active'), [members]);
  const managerCandidates = useMemo(
    () =>
      activeMembers.filter(
        (m) => m.role === 'client_admin' || m.role === 'sales_manager'
      ),
    [activeMembers]
  );
  const availableBranches = useMemo(() => {
    const set = new Set<string>(branches.length > 0 ? branches : ['Head Office']);
    for (const m of members) {
      if (m.branchName) set.add(m.branchName);
    }
    return Array.from(set).sort();
  }, [branches, members]);
  const pendingInvites = useMemo(() => invites.filter((i) => i.status === 'pending'), [invites]);
  const seatCount = useMemo(() => {
    const activeEmails = new Set(activeMembers.map((m) => (m.email || '').trim().toLowerCase()));
    const uniquePending = pendingInvites.filter(
      (inv) => !activeEmails.has((inv.email || '').trim().toLowerCase())
    );
    return activeMembers.length + uniquePending.length;
  }, [activeMembers, pendingInvites]);
  const seatLimitReached = seatCount >= company.maxUsers;

  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [invitePhone, setInvitePhone] = useState('');
  const [inviteDesignation, setInviteDesignation] = useState('Sales Executive');
  const [inviteRole, setInviteRole] = useState<TenantRole>('sales_executive');
  const [inviteWorkType, setInviteWorkType] = useState<EmployeeWorkType>('office_sales');
  const [inviteEmployeeCode, setInviteEmployeeCode] = useState('');
  const [inviteTeamId, setInviteTeamId] = useState('');
  const [inviteManagerUid, setInviteManagerUid] = useState('');
  const [inviteBranchName, setInviteBranchName] = useState(() => branches[0] || 'Head Office');
  const [inviteJoiningDate, setInviteJoiningDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [busy, setBusy] = useState(false);
  const [copiedLinkKey, setCopiedLinkKey] = useState<string | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<{
    email: string;
    displayName: string;
    createsAccount: boolean;
  } | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    shareUrl?: string;
  } | null>(null);

  const workspaceSignInUrl = useMemo(() => {
    if (typeof window === 'undefined') return `/?company=${company.id}`;
    return `${window.location.origin}/?company=${encodeURIComponent(company.id)}`;
  }, [company.id]);

  const handleCopyInviteLink = async (key: string) => {
    try {
      await navigator.clipboard.writeText(workspaceSignInUrl);
      setCopiedLinkKey(key);
      window.setTimeout(() => setCopiedLinkKey((prev) => (prev === key ? null : prev)), 2500);
    } catch {
      setFeedback({
        type: 'success',
        text: `Share this sign-in link with your teammate: ${workspaceSignInUrl}`,
        shareUrl: workspaceSignInUrl,
      });
    }
  };

  // Sales Team Creation State (Client Admin)
  const [newTeamName, setNewTeamName] = useState('');
  const [newTeamBranch, setNewTeamBranch] = useState('Head Office');
  const [newTeamManagerUid, setNewTeamManagerUid] = useState('');
  const [newTeamDesc, setNewTeamDesc] = useState('');
  const [savingTeam, setSavingTeam] = useState(false);

  // Individual performance & workforce profile slide-over
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [editPhone, setEditPhone] = useState('');
  const [editDesignation, setEditDesignation] = useState('');
  const [editJoiningDate, setEditJoiningDate] = useState('');
  const [editEmployeeCode, setEditEmployeeCode] = useState('');
  const [editWorkType, setEditWorkType] = useState<EmployeeWorkType>('office_sales');
  const [editReportingManagerUid, setEditReportingManagerUid] = useState('');
  const [editTeamId, setEditTeamId] = useState('');
  const [editBranchName, setEditBranchName] = useState('Head Office');
  const [savingProfile, setSavingProfile] = useState(false);

  const selectedMember = useMemo(
    () => members.find((m) => m.id === selectedMemberId) || null,
    [members, selectedMemberId]
  );

  const openPerformanceDrawer = (member: CompanyMember) => {
    const isSelf = member.uid === currentUid || member.id === currentUid;
    if (!canInspectOthers && !isSelf) return;
    setSelectedMemberId(member.id);
    setEditPhone(member.phone || '');
    setEditDesignation(member.designation || '');
    setEditJoiningDate(member.joiningDate || '');
    setEditEmployeeCode(member.employeeCode || '');
    setEditWorkType(member.employeeWorkType || 'office_sales');
    setEditReportingManagerUid(member.reportingManagerUid || '');
    setEditTeamId(member.teamId || '');
    setEditBranchName(member.branchName || availableBranches[0] || 'Head Office');
  };

  const memberMetricsMap = useMemo(() => {
    const map = new Map<
      string,
      {
        assignedCount: number;
        openCount: number;
        convertedCount: number;
        lostCount: number;
        winRate: number;
        openPipelineValue: number;
        wonRevenueValue: number;
        pendingFollowUps: number;
        completedFollowUps: number;
        memberLeads: Lead[];
      }
    >();

    for (const m of members) {
      const key = m.uid || m.id;
      const memberLeads = leads.filter((l) => !l.isArchived && l.assignedToUid === key);
      const openLeads = memberLeads.filter((l) => l.status === 'open');
      const wonLeads = memberLeads.filter((l) => l.status === 'won');
      const lostLeads = memberLeads.filter((l) => l.status === 'lost');
      const closedTotal = wonLeads.length + lostLeads.length;
      const winRate =
        closedTotal > 0
          ? Math.round((wonLeads.length / closedTotal) * 100)
          : memberLeads.length > 0
            ? Math.round((wonLeads.length / memberLeads.length) * 100)
            : 0;

      const openPipelineValue = openLeads.reduce(
        (sum, l) => sum + (Number(l.dealValueInr) || 0),
        0
      );
      const wonRevenueValue = wonLeads.reduce(
        (sum, l) => sum + (Number(l.dealValueInr) || 0),
        0
      );
      const memberFollowUps = followUps.filter((f) => f.assignedToUid === key);
      const pendingFollowUps = memberFollowUps.filter((f) => f.status === 'pending').length;
      const completedFollowUps = memberFollowUps.filter((f) => f.status === 'completed').length;

      map.set(m.id, {
        assignedCount: memberLeads.length,
        openCount: openLeads.length,
        convertedCount: wonLeads.length,
        lostCount: lostLeads.length,
        winRate,
        openPipelineValue,
        wonRevenueValue,
        pendingFollowUps,
        completedFollowUps,
        memberLeads,
      });
    }
    return map;
  }, [members, leads, followUps]);

  const teamAuditLogs = useMemo(
    () => auditLogs.filter((log) => log.targetType === 'member' || log.targetType === 'invite'),
    [auditLogs]
  );

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    const normalizedEmail = inviteEmail.trim().toLowerCase();
    const isExistingPendingOrActive =
      activeMembers.some((m) => (m.email || '').trim().toLowerCase() === normalizedEmail) ||
      pendingInvites.some((i) => (i.email || '').trim().toLowerCase() === normalizedEmail);
    if (seatLimitReached && !isExistingPendingOrActive) {
      setFeedback({
        type: 'error',
        text: `Seat limit (${company.maxUsers}) reached. Contact Neonage Solutions to increase your licensed user quota.`,
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const selectedTeam = teams.find((t) => t.id === inviteTeamId);
      const selectedMgr = managerCandidates.find(
        (m) => (m.uid || m.id) === inviteManagerUid
      );
      await createCompanyInvite({
        companyId: company.id,
        companyName: company.name,
        email: normalizedEmail,
        displayName: inviteName,
        designation: inviteDesignation,
        phone: invitePhone,
        joiningDate: inviteJoiningDate,
        role: inviteRole,
        employeeWorkType: inviteWorkType,
        employeeCode: inviteEmployeeCode,
        teamId: inviteTeamId,
        teamName: selectedTeam?.name || '',
        reportingManagerUid: inviteManagerUid,
        reportingManagerName: selectedMgr?.displayName || '',
        branchName: inviteBranchName || availableBranches[0] || 'Head Office',
      });
      setInviteName('');
      setInviteEmail('');
      setInvitePhone('');
      setInviteDesignation('Sales Executive');
      setInviteEmployeeCode('');
      setInviteTeamId('');
      setInviteManagerUid('');
      setInviteWorkType('office_sales');
      setInviteBranchName(availableBranches[0] || 'Head Office');
      setInviteJoiningDate(new Date().toISOString().slice(0, 10));
      setShowInviteModal(false);
      setFeedback({
        type: 'success',
        text: `Access granted for ${normalizedEmail} as ${ROLE_LABELS[inviteRole]}. Share the workspace sign-in link below — they will enter ${company.name} automatically when they sign in. Use "Create Login" in Pending Invitations to give them a password, or they can sign up themselves with this email.`,
        shareUrl: workspaceSignInUrl,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to add employee.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRoleUpdate = async (member: CompanyMember, nextRole: TenantRole) => {
    if (!isAdmin) return;
    setFeedback(null);
    try {
      await updateTeamMember(company.id, member, { role: nextRole });
      setFeedback({
        type: 'success',
        text: `Updated ${member.displayName}'s role to ${ROLE_LABELS[nextRole]}. Action recorded in audit log.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not update role.',
      });
    }
  };

  const handleToggleActive = async (member: CompanyMember) => {
    if (!isAdmin) return;
    const nextStatus = member.status === 'active' ? 'inactive' : 'active';
    if (nextStatus === 'active' && seatLimitReached) {
      setFeedback({
        type: 'error',
        text: `Cannot reactivate ${member.displayName}: licensed user limit (${company.maxUsers}) reached. Deactivate another user or revoke a pending invite first.`,
      });
      return;
    }

    const delta = nextStatus === 'active' ? 1 : -1;
    setFeedback(null);
    try {
      await updateTeamMember(
        company.id,
        member,
        { status: nextStatus },
        delta,
        activeMembers.length
      );
      setFeedback({
        type: 'success',
        text: `${member.displayName} is now ${nextStatus === 'active' ? 'Active' : 'Deactivated'}. Action recorded in audit log.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not change employee status.',
      });
    }
  };

  const handleSaveEmployeeProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !selectedMember) return;
    setSavingProfile(true);
    setFeedback(null);
    try {
      const selectedMgr = managerCandidates.find(
        (m) => (m.uid || m.id) === editReportingManagerUid
      );
      const selectedTeam = teams.find((t) => t.id === editTeamId);
      await updateTeamMember(company.id, selectedMember, {
        phone: editPhone,
        designation: editDesignation,
        joiningDate: editJoiningDate,
        employeeCode: editEmployeeCode,
        employeeWorkType: editWorkType,
        reportingManagerUid: editReportingManagerUid,
        reportingManagerName: selectedMgr?.displayName || '',
        teamId: editTeamId,
        teamName: selectedTeam?.name || '',
        branchName: editBranchName,
      });
      if (onWorkforceChanged) await onWorkforceChanged();
      setFeedback({
        type: 'success',
        text: `Updated employee workforce profile for ${selectedMember.displayName}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not update employee details.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCreateTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || !newTeamName.trim()) return;
    setSavingTeam(true);
    setFeedback(null);
    try {
      const mgr = managerCandidates.find((m) => (m.uid || m.id) === newTeamManagerUid);
      await createEmployeeTeam(company.id, {
        name: newTeamName.trim(),
        branchName: newTeamBranch || 'Head Office',
        managerUid: newTeamManagerUid,
        managerName: mgr?.displayName || '',
        description: newTeamDesc.trim(),
      });
      setNewTeamName('');
      setNewTeamDesc('');
      setNewTeamManagerUid('');
      if (onWorkforceChanged) await onWorkforceChanged();
      setFeedback({ type: 'success', text: `Created sales team "${newTeamName.trim()}".` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to create team.',
      });
    } finally {
      setSavingTeam(false);
    }
  };

  const handleDeleteTeam = async (team: EmployeeTeam) => {
    if (!isAdmin) return;
    setFeedback(null);
    try {
      await deleteEmployeeTeam(company.id, team.id, team.name);
      if (onWorkforceChanged) await onWorkforceChanged();
      setFeedback({ type: 'success', text: `Removed sales team "${team.name}".` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not delete team.',
      });
    }
  };

  const handleRevokeInvite = async (invite: CompanyInvite) => {
    if (!isAdmin) return;
    setFeedback(null);
    try {
      await revokeCompanyInvite(company.id, invite.inviteId, invite.email);
      setFeedback({
        type: 'success',
        text: `Revoked invitation for ${invite.email}. Action recorded in audit log.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not revoke invitation.',
      });
    }
  };

  const selectedMetrics = selectedMember ? memberMetricsMap.get(selectedMember.id) : null;

  return (
    <div className="space-y-6">
      {passwordTarget && (
        <SetUserPasswordModal
          email={passwordTarget.email}
          displayName={passwordTarget.displayName}
          createsAccount={passwordTarget.createsAccount}
          onClose={() => setPasswordTarget(null)}
        />
      )}
      {feedback && (
        <div
          className={`p-3.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span className="flex-1 min-w-[220px]">{feedback.text}</span>
          <div className="flex items-center gap-3 shrink-0">
            {feedback.shareUrl && (
              <button
                type="button"
                onClick={() => void handleCopyInviteLink('banner')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 text-white font-medium hover:bg-emerald-800"
              >
                {copiedLinkKey === 'banner' ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Link Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Sign-In Link</span>
                  </>
                )}
              </button>
            )}
            <button type="button" onClick={() => setFeedback(null)} className="underline shrink-0">
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Seat Capacity & Access Summary */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-xs text-slate-500 mb-1">
            {company.name} · Licensed Seat Allocation
          </p>
          <p className="font-mono-num text-xl font-semibold text-[#142A48]">
            {activeMembers.length} active · {pendingInvites.length} pending / {company.maxUsers} max
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Employees sign in with their work email and a personal password. Admins can reset passwords from this page.
          </p>
        </div>
        {isAdmin && (
          <button
            type="button"
            disabled={seatLimitReached}
            onClick={() => setShowInviteModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-white rounded-lg disabled:opacity-50 whitespace-nowrap shrink-0"
            style={{ backgroundColor: 'var(--brand-primary)' }}
          >
            <UserPlus className="w-4 h-4" />
            <span>{seatLimitReached ? 'Seat Limit Reached' : 'Add / Invite Employee'}</span>
          </button>
        )}
      </div>

      {/* Team Directory Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-[#142A48]">
              Company Employees ({members.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {canInspectOthers
                ? 'Select any employee to review individual pipeline performance and conversion metrics.'
                : 'Read-only directory. Only Client Administrators can change roles or account status.'}
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Employee & Email</th>
                <th className="py-3 px-4">Work Type & Team</th>
                <th className="py-3 px-4">Designation & Manager</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Branch</th>
                <th className="py-3 px-4 text-right">Assigned</th>
                <th className="py-3 px-4 text-right">Converted</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {members.map((m) => {
                const stats = memberMetricsMap.get(m.id);
                const isSelf = m.uid === currentUid || m.id === currentUid;
                const canViewPerf = canInspectOthers || isSelf;
                const workTypeLabel =
                  EMPLOYEE_WORK_TYPE_LABELS[m.employeeWorkType || 'office_sales'];

                return (
                  <tr key={m.id} className="hover:bg-[#F5F7FA]/75">
                    <td className="py-3.5 px-5">
                      <p className="font-medium text-[#142A48]">
                        {m.displayName} {isSelf ? '(You)' : ''}
                      </p>
                      <p className="text-xs text-slate-500">
                        {m.employeeCode ? `${m.employeeCode} · ` : ''}
                        {m.email}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-xs">
                      <span className="inline-block px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-medium text-[#142A48]">
                        {workTypeLabel}
                      </span>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {m.teamName || 'No team'}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700">
                      <p>{m.designation || 'Team Member'}</p>
                      <p className="text-[11px] text-slate-500">
                        Mgr: {m.reportingManagerName || '—'}
                      </p>
                    </td>
                    <td className="py-3.5 px-4 text-xs">
                      {isAdmin && !isSelf ? (
                        <select
                          aria-label={`Role for ${m.displayName}`}
                          value={m.role}
                          onChange={(e) => handleRoleUpdate(m, e.target.value as TenantRole)}
                          className="px-2.5 py-1.5 border border-slate-200 rounded-md bg-white text-[#142A48]"
                        >
                          <option value="client_admin">Client Administrator</option>
                          <option value="sales_manager">Sales Manager</option>
                          <option value="sales_executive">Sales Executive</option>
                        </select>
                      ) : (
                        <span className="font-medium text-[#142A48]">{ROLE_LABELS[m.role]}</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {m.branchName || 'Head Office'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono-num text-xs font-medium text-[#142A48]">
                      {stats?.assignedCount ?? 0}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono-num text-xs font-semibold text-emerald-700">
                      {stats?.convertedCount ?? 0}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                      <span
                        className={m.status === 'active' ? 'text-emerald-700' : 'text-slate-500'}
                      >
                        {m.status === 'active' ? 'Active' : 'Deactivated'}
                      </span>
                    </td>
                    <td className="py-3.5 px-5 text-right whitespace-nowrap space-x-3">
                      {canViewPerf && (
                        <button
                          type="button"
                          onClick={() => openPerformanceDrawer(m)}
                          className="text-xs font-medium hover:underline"
                          style={{ color: 'var(--brand-primary)' }}
                        >
                          Performance
                        </button>
                      )}
                      {isAdmin && !isSelf && (
                        <button
                          type="button"
                          onClick={() => handleToggleActive(m)}
                          className={`text-xs font-medium hover:underline ${
                            m.status === 'active' ? 'text-red-700' : 'text-emerald-700'
                          }`}
                        >
                          {m.status === 'active' ? 'Deactivate' : 'Activate'}
                        </button>
                      )}
                      {isAdmin && !isSelf && m.email && (
                        <button
                          type="button"
                          onClick={() =>
                            setPasswordTarget({ email: m.email, displayName: m.displayName, createsAccount: false })
                          }
                          className="text-xs font-medium hover:underline text-slate-700"
                        >
                          Reset Password
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Sales Teams & Branch Structure (Client Admin) */}
      {isAdmin && company.workforceModuleEnabled !== false && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-slate-500" />
              <div>
                <h2 className="font-display text-base font-semibold text-[#142A48]">
                  Sales Teams &amp; Reporting Hierarchy ({teams.length})
                </h2>
                <p className="text-xs text-slate-500">
                  Create sales teams, assign reporting managers, and organize branches for scoped
                  workforce monitoring.
                </p>
              </div>
            </div>
          </div>

          <div className="p-6 space-y-5">
            <form
              onSubmit={handleCreateTeam}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 p-4 rounded-lg bg-[#F5F7FA] border border-slate-200"
            >
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Team Name *
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={newTeamName}
                  onChange={(e) => setNewTeamName(e.target.value)}
                  placeholder="e.g., West Field Sales"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Branch</label>
                <select
                  value={newTeamBranch}
                  onChange={(e) => setNewTeamBranch(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {availableBranches.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Team Manager
                </label>
                <select
                  value={newTeamManagerUid}
                  onChange={(e) => setNewTeamManagerUid(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Unassigned</option>
                  {managerCandidates.map((m) => (
                    <option key={m.uid || m.id} value={m.uid || m.id}>
                      {m.displayName} ({ROLE_LABELS[m.role]})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Notes / Territory
                </label>
                <input
                  type="text"
                  maxLength={200}
                  value={newTeamDesc}
                  onChange={(e) => setNewTeamDesc(e.target.value)}
                  placeholder="Optional territory"
                  className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={savingTeam}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white rounded-md disabled:opacity-60"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{savingTeam ? 'Creating...' : 'Create Team'}</span>
                </button>
              </div>
            </form>

            {teams.length === 0 ? (
              <p className="text-xs text-slate-500 text-center py-3">
                No sales teams configured yet. Create a team above and assign employees via each
                employee&apos;s Performance &amp; Profile drawer.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {teams.map((t) => {
                  const memberCount = members.filter((m) => m.teamId === t.id).length;
                  return (
                    <div
                      key={t.id}
                      className="p-3.5 rounded-lg border border-slate-200 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[#142A48] truncate">{t.name}</p>
                        <p className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                          <Building2 className="w-3 h-3" />
                          <span>{t.branchName || 'Head Office'}</span>
                          <span>·</span>
                          <span>{memberCount} member(s)</span>
                        </p>
                        <p className="text-[11px] text-slate-600 mt-1">
                          Manager: <strong>{t.managerName || 'Unassigned'}</strong>
                        </p>
                        {t.description && (
                          <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                            {t.description}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteTeam(t)}
                        title="Delete team"
                        className="p-1 text-slate-400 hover:text-red-700 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Pending Invitations (Client Admin only) */}
      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="font-display text-base font-semibold text-[#142A48]">
              Pending Invitations ({pendingInvites.length})
            </h2>
          </div>
          {pendingInvites.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No pending invitations. Invited employees activate their account automatically upon
              signing in with their invited email.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-3 px-5">Invitee</th>
                    <th className="py-3 px-4">Work Type &amp; Team</th>
                    <th className="py-3 px-4">Designation</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Joining Date</th>
                    <th className="py-3 px-4">Issued</th>
                    <th className="py-3 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {pendingInvites.map((inv) => (
                    <tr key={inv.inviteId}>
                      <td className="py-3 px-5">
                        <p className="font-medium text-[#142A48]">{inv.displayName}</p>
                        <p className="text-slate-500">
                          {inv.employeeCode ? `${inv.employeeCode} · ` : ''}
                          {inv.email}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        <p className="font-medium text-[#142A48]">
                          {EMPLOYEE_WORK_TYPE_LABELS[inv.employeeWorkType || 'office_sales']}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {inv.teamName || 'No team'} · {inv.branchName || 'Head Office'}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-slate-600">{inv.designation || '—'}</td>
                      <td className="py-3 px-4 font-medium text-slate-700">{ROLE_LABELS[inv.role]}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-600">
                        {inv.joiningDate || '—'}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-slate-500">
                        {formatShortDate(inv.createdAt, timezone)}
                      </td>
                      <td className="py-3 px-5 text-right whitespace-nowrap space-x-3">
                        <button
                          type="button"
                          onClick={() => void handleCopyInviteLink(inv.inviteId)}
                          className="font-medium hover:underline"
                          style={{ color: 'var(--brand-primary)' }}
                        >
                          {copiedLinkKey === inv.inviteId ? 'Copied!' : 'Copy Sign-In Link'}
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() =>
                              setPasswordTarget({
                                email: inv.email,
                                displayName: inv.displayName || inv.email,
                                createsAccount: true,
                              })
                            }
                            className="font-medium hover:underline text-slate-700"
                          >
                            Create Login
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleRevokeInvite(inv)}
                          className="text-red-700 font-medium hover:underline"
                        >
                          Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Team Administrative Audit Log (Client Admin only) */}
      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-slate-500" />
              <h2 className="font-display text-sm font-semibold text-[#142A48]">
                Team Administration Audit Log ({teamAuditLogs.length})
              </h2>
            </div>
            <span className="text-xs text-slate-500">Append-only · Tenant-scoped</span>
          </div>
          {teamAuditLogs.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No team administrative actions recorded yet. Employee invites, role changes, and
              activations appear here automatically.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#F5F7FA] border-b border-slate-200 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-5">Timestamp</th>
                    <th className="py-2.5 px-4">Action</th>
                    <th className="py-2.5 px-4">Actor</th>
                    <th className="py-2.5 px-5">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {teamAuditLogs.slice(0, 15).map((log) => (
                    <tr key={log.id}>
                      <td className="py-2.5 px-5 font-mono-num text-slate-500 whitespace-nowrap">
                        {formatDateTime(log.createdAt, timezone)}
                      </td>
                      <td className="py-2.5 px-4 font-mono-num font-medium text-[#142A48] whitespace-nowrap">
                        {log.action}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">{log.actorEmail}</td>
                      <td className="py-2.5 px-5 text-slate-700">{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ADD / INVITE EMPLOYEE MODAL */}
      {showInviteModal && isAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 mb-5">
              <h3 className="font-display text-base font-semibold text-[#142A48]">
                Add Employee to {company.name}
              </h3>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleInvite} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={inviteName}
                    onChange={(e) => setInviteName(e.target.value)}
                    placeholder="e.g., Sneha Kulkarni"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Employee ID (Optional)
                  </label>
                  <input
                    type="text"
                    maxLength={40}
                    value={inviteEmployeeCode}
                    onChange={(e) => setInviteEmployeeCode(e.target.value)}
                    placeholder="e.g., NS-104"
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Work Email (used to sign in) *
                </label>
                <input
                  type="email"
                  required
                  maxLength={160}
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@gmail.com"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Access Role *
                  </label>
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as TenantRole)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="sales_executive">Sales Executive</option>
                    <option value="sales_manager">Sales Manager</option>
                    <option value="client_admin">Client Administrator</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Working Type
                  </label>
                  <select
                    value={inviteWorkType}
                    onChange={(e) => setInviteWorkType(e.target.value as EmployeeWorkType)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="office_sales">Office Sales</option>
                    <option value="field_sales">Field Sales</option>
                    <option value="hybrid_sales">Hybrid Sales</option>
                  </select>
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-[#F5F7FA] border border-slate-200 text-[11px] text-slate-600">
                {inviteRole === 'client_admin'
                  ? 'Client Administrator: Full access to all leads, reports, team management, invitations, workforce attendance, and company settings.'
                  : inviteRole === 'sales_manager'
                    ? 'Sales Manager: Can view and assign team leads, monitor workforce attendance & field meetings, review reports, and manage follow-ups.'
                    : 'Sales Executive: Access to own assigned leads, follow-ups, pipeline updates, attendance check-in/out, and field visits.'}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Designation
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={inviteDesignation}
                    onChange={(e) => setInviteDesignation(e.target.value)}
                    placeholder="e.g., Sales Executive"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Assigned Branch
                  </label>
                  <select
                    value={inviteBranchName}
                    onChange={(e) => setInviteBranchName(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    {availableBranches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Sales Team
                  </label>
                  <select
                    value={inviteTeamId}
                    onChange={(e) => setInviteTeamId(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">No team yet</option>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Reporting Manager
                  </label>
                  <select
                    value={inviteManagerUid}
                    onChange={(e) => setInviteManagerUid(e.target.value)}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Unassigned</option>
                    {managerCandidates.map((m) => (
                      <option key={m.uid || m.id} value={m.uid || m.id}>
                        {m.displayName} ({ROLE_LABELS[m.role]})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Mobile Number
                  </label>
                  <input
                    type="tel"
                    maxLength={32}
                    value={invitePhone}
                    onChange={(e) => setInvitePhone(e.target.value)}
                    placeholder="+91 98XXX XXXXX"
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Joining Date
                  </label>
                  <input
                    type="date"
                    required
                    value={inviteJoiningDate}
                    onChange={(e) => setInviteJoiningDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono-num border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                Once added, give your teammate a login with "Create Login" (or they sign up themselves)
                using this email and automatically enters {company.name} with the role and team
                configured above.
              </p>
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowInviteModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  {busy ? 'Adding Employee...' : 'Add & Grant Access'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* INDIVIDUAL EMPLOYEE PERFORMANCE DRAWER */}
      {selectedMember && selectedMetrics && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/45">
          <div className="w-full max-w-xl bg-white h-full overflow-y-auto shadow-2xl flex flex-col">
            <div className="p-6 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-slate-500 mb-1">
                  {ROLE_LABELS[selectedMember.role]} ·{' '}
                  {selectedMember.status === 'active' ? 'Active' : 'Deactivated'}
                </p>
                <h3
                  className="font-display text-xl font-semibold"
                  style={{ color: 'var(--brand-primary)' }}
                >
                  {selectedMember.displayName}
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  {selectedMember.designation || 'Team Member'}
                </p>
                <div className="mt-3 flex items-center gap-4 text-xs text-slate-600 flex-wrap">
                  <span className="inline-flex items-center gap-1">
                    <Mail className="w-3.5 h-3.5 text-slate-400" />
                    {selectedMember.email}
                  </span>
                  {selectedMember.phone && (
                    <span className="inline-flex items-center gap-1 font-mono-num">
                      <Phone className="w-3.5 h-3.5 text-slate-400" />
                      {selectedMember.phone}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 font-mono-num">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    Joined {selectedMember.joiningDate || formatShortDate(selectedMember.createdAt, timezone)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedMemberId(null)}
                aria-label="Close individual performance panel"
                className="p-1.5 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 flex-1">
              {/* Individual KPI Summary */}
              <div>
                <div className="flex items-center gap-1.5 mb-3">
                  <BarChart2 className="w-4 h-4 text-slate-500" />
                  <h4 className="text-xs font-semibold text-[#142A48]">Individual Performance</h4>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
                    <p className="text-[11px] text-slate-500">Assigned Leads</p>
                    <p className="font-mono-num text-lg font-semibold text-[#142A48] mt-0.5">
                      {selectedMetrics.assignedCount}
                    </p>
                    <p className="text-[11px] text-slate-500">{selectedMetrics.openCount} open</p>
                  </div>
                  <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
                    <p className="text-[11px] text-slate-500">Converted Leads</p>
                    <p className="font-mono-num text-lg font-semibold text-emerald-700 mt-0.5">
                      {selectedMetrics.convertedCount}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {selectedMetrics.winRate}% win rate
                    </p>
                  </div>
                  <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200">
                    <p className="text-[11px] text-slate-500">Follow-ups</p>
                    <p className="font-mono-num text-lg font-semibold text-[#142A48] mt-0.5">
                      {selectedMetrics.pendingFollowUps}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {selectedMetrics.completedFollowUps} completed
                    </p>
                  </div>
                  <div className="p-3.5 rounded-lg bg-[#F5F7FA] border border-slate-200 sm:col-span-3 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-[11px] text-slate-500">Open Pipeline</p>
                      <p className="font-mono-num text-sm font-semibold text-[#142A48] mt-0.5">
                        {formatCurrency(selectedMetrics.openPipelineValue, currency)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[11px] text-slate-500">Closed Won Revenue</p>
                      <p className="font-mono-num text-sm font-semibold text-emerald-700 mt-0.5">
                        {formatCurrency(selectedMetrics.wonRevenueValue, currency)}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Client Admin Employee Metadata & Workforce Profile Editor */}
              {isAdmin && (
                <form
                  onSubmit={handleSaveEmployeeProfile}
                  className="pt-5 border-t border-slate-200 space-y-3"
                >
                  <h4 className="text-xs font-semibold text-[#142A48]">
                    Employee &amp; Workforce Configuration
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-600 mb-1">
                        Employee Working Type
                      </label>
                      <select
                        value={editWorkType}
                        onChange={(e) => setEditWorkType(e.target.value as EmployeeWorkType)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="office_sales">Office Sales</option>
                        <option value="field_sales">Field Sales</option>
                        <option value="hybrid_sales">Hybrid Sales</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 mb-1">Employee ID</label>
                      <input
                        type="text"
                        maxLength={40}
                        value={editEmployeeCode}
                        onChange={(e) => setEditEmployeeCode(e.target.value)}
                        placeholder="e.g., EMP-104"
                        className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 mb-1">
                        Reporting Manager
                      </label>
                      <select
                        value={editReportingManagerUid}
                        onChange={(e) => setEditReportingManagerUid(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">No Reporting Manager</option>
                        {managerCandidates
                          .filter((m) => (m.uid || m.id) !== (selectedMember.uid || selectedMember.id))
                          .map((m) => (
                            <option key={m.uid || m.id} value={m.uid || m.id}>
                              {m.displayName} ({ROLE_LABELS[m.role]})
                            </option>
                          ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 mb-1">Sales Team</label>
                      <select
                        value={editTeamId}
                        onChange={(e) => setEditTeamId(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="">Unassigned</option>
                        {teams.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 mb-1">
                        Assigned Office / Branch
                      </label>
                      <select
                        value={editBranchName}
                        onChange={(e) => setEditBranchName(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        {availableBranches.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 mb-1">Designation</label>
                      <input
                        type="text"
                        maxLength={80}
                        value={editDesignation}
                        onChange={(e) => setEditDesignation(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 mb-1">Mobile Number</label>
                      <input
                        type="tel"
                        maxLength={32}
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                        placeholder="+91 98XXX XXXXX"
                        className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 mb-1">Joining Date</label>
                      <input
                        type="date"
                        value={editJoiningDate}
                        onChange={(e) => setEditJoiningDate(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingProfile}
                      className="px-3.5 py-1.5 text-xs font-medium text-white rounded-md disabled:opacity-60"
                      style={{ backgroundColor: 'var(--brand-primary)' }}
                    >
                      {savingProfile ? 'Saving...' : 'Update Workforce Profile'}
                    </button>
                  </div>
                </form>
              )}

              {/* Assigned Leads List */}
              <div className="pt-5 border-t border-slate-200">
                <h4 className="text-xs font-semibold text-[#142A48] mb-3">
                  Assigned Leads ({selectedMetrics.memberLeads.length})
                </h4>
                {selectedMetrics.memberLeads.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No leads are currently assigned to this employee.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg">
                    {selectedMetrics.memberLeads.slice(0, 10).map((lead) => (
                      <div
                        key={lead.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-[#142A48] truncate">{lead.fullName}</p>
                          <p className="text-slate-500 truncate">
                            {lead.stage} · {lead.status.toUpperCase()}
                          </p>
                        </div>
                        <span className="font-mono-num font-medium text-[#142A48] shrink-0">
                          {formatCurrency(lead.dealValueInr, currency)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
