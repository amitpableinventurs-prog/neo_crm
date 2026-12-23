import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SmartPrioritiesPanel } from './components/SmartPrioritiesPanel';
import { Activity, Building2, Clock, KeyRound, LogOut, MapPin, Plus, UserCircle2 } from 'lucide-react';
import { ChangePasswordModal } from './components/PasswordTools';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AttendanceView } from './components/AttendanceView';
import { AuthScreen, UnauthorizedOrInviteGate } from './components/AuthScreen';
import { DashboardView } from './components/DashboardView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FieldVisitsView } from './components/FieldVisitsView';
import { FollowUpsView } from './components/FollowUpsView';
import { AutomationView } from './components/AutomationView';
import { IntegrationsView } from './components/IntegrationsView';
import { LayoutShell } from './components/LayoutShell';
import { LeadsView } from './components/LeadsView';
import { NotificationPanel } from './components/NotificationPanel';
import { PipelineView } from './components/PipelineView';
import { ReportsView } from './components/ReportsView';
import { SettingsView } from './components/SettingsView';
import { SuperAdminConsole } from './components/SuperAdminConsole';
import { TeamView } from './components/TeamView';
import { WorkforceDashboardView } from './components/WorkforceDashboardView';
import { computeSubscriptionAlert, isWorkspaceLocked } from './lib/commercialManagement';
import { buildWorkspaceNotifications, DEFAULT_CRM_TIMEZONE } from './lib/pipelineAutomation';
import { ROLE_LABELS } from './lib/validation';
import {
  createDefaultAttendanceSettings,
  EMPLOYEE_WORK_TYPE_LABELS,
  formatTimeInTimezone,
} from './lib/workforceEngine';
import {
  fetchCompanyFollowUpsOnce,
  fetchCompanyLeadsOnce,
  fetchCompanyNotificationsOnce,
  markAllNotificationsRead,
  markNotificationRead,
  subscribeCompanyAuditLogs,
  subscribeCompanyInvites,
  subscribeCompanyMembers,
} from './services/crmService';
import { fetchWorkforceBundle, type WorkforceDataBundle } from './services/workforceService';
import type {
  Company,
  CompanyAuditLog,
  CompanyInvite,
  CompanyMember,
  FollowUp,
  InAppNotification,
  Lead,
  LeadDrillDownPreset,
  NavSection,
  UserMembership,
} from './types/crm';

function createEmptyWorkforceBundle(
  companyId: string,
  uid: string,
  timezone: string
): WorkforceDataBundle {
  return {
    settings: createDefaultAttendanceSettings(companyId, timezone),
    teams: [],
    holidays: [],
    leaves: [],
    sessions: [],
    breaks: [],
    meetings: [],
    reports: [],
    corrections: [],
    activityEvents: [],
    myState: {
      employeeUid: uid,
      companyId,
      activeAttendanceSessionId: '',
      activeBreakId: '',
      activeMeetingId: '',
    },
  };
}

function CompanyWorkspace({
  company,
  membership,
}: {
  company: Company;
  membership: UserMembership;
}) {
  const { user, signOutUser } = useAuth();
  const [section, setSection] = useState<NavSection>('dashboard');
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [notifications, setNotifications] = useState<InAppNotification[]>([]);
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [invites, setInvites] = useState<CompanyInvite[]>([]);
  const [auditLogs, setAuditLogs] = useState<CompanyAuditLog[]>([]);
  const [showNewLeadModal, setShowNewLeadModal] = useState(false);
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [leadDrillDownPreset, setLeadDrillDownPreset] = useState<LeadDrillDownPreset | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [alertClock, setAlertClock] = useState(() => new Date());

  const loadedKeyRef = useRef<string>('');
  const uid = user?.uid || membership.uid;
  const currentUserName = membership.displayName || user?.displayName || 'Sales Rep';
  const timezone = company.timezone || DEFAULT_CRM_TIMEZONE;
  const workforceEnabled = company.workforceModuleEnabled !== false;

  const [workforceBundle, setWorkforceBundle] = useState<WorkforceDataBundle>(() =>
    createEmptyWorkforceBundle(company.id, uid, timezone)
  );
  const [workforceLoading, setWorkforceLoading] = useState(false);

  const refreshWorkforceBundle = useCallback(async () => {
    if (!workforceEnabled) return;
    setWorkforceLoading(true);
    try {
      const next = await fetchWorkforceBundle({
        companyId: company.id,
        role: membership.role,
        currentUid: uid,
        fallbackTimezone: timezone,
      });
      setWorkforceBundle(next);
    } catch (err) {
      console.error('Failed to load workforce module data:', err);
    } finally {
      setWorkforceLoading(false);
    }
  }, [workforceEnabled, company.id, membership.role, uid, timezone]);

  const bumpDataVersion = useCallback(() => {
    setAlertClock(new Date());
    setDataVersion((v) => v + 1);
  }, []);

  // Reset cached lists cleanly on tenant/user switch
  useEffect(() => {
    setLeads([]);
    setFollowUps([]);
    setNotifications([]);
    setLeadDrillDownPreset(null);
    setSelectedLeadId(null);
    setWorkforceBundle(createEmptyWorkforceBundle(company.id, uid, timezone));
    loadedKeyRef.current = '';
  }, [company.id, membership.role, uid, timezone]);

  // If Workforce module gets disabled by Super Admin while open, return safely to dashboard
  useEffect(() => {
    if (
      !workforceEnabled &&
      (section === 'workforce' || section === 'attendance' || section === 'visits')
    ) {
      setSection('dashboard');
    }
  }, [workforceEnabled, section]);

  // Lightweight membership listener (small team directory needed across Dashboard, Leads, Pipeline, Follow-ups, Team)
  useEffect(() => {
    const unsubMembers = subscribeCompanyMembers(company.id, setMembers);
    return () => {
      unsubMembers();
    };
  }, [company.id]);

  // Admin-only listeners scoped strictly to the sections that display them
  useEffect(() => {
    if (membership.role !== 'client_admin' || section !== 'team') {
      setInvites([]);
      return;
    }
    const unsubInvites = subscribeCompanyInvites(company.id, setInvites);
    return () => {
      unsubInvites();
    };
  }, [company.id, membership.role, section]);

  useEffect(() => {
    if (membership.role !== 'client_admin' || (section !== 'team' && section !== 'settings')) {
      setAuditLogs([]);
      return;
    }
    const unsubAuditLogs = subscribeCompanyAuditLogs(company.id, setAuditLogs);
    return () => {
      unsubAuditLogs();
    };
  }, [company.id, membership.role, section]);

  // Bounded one-time fetch on workspace open & manual/mutation refresh (zero continuous listeners, zero timers)
  useEffect(() => {
    const loadKey = `${company.id}:${membership.role}:${uid}:${dataVersion}`;
    if (loadedKeyRef.current === loadKey) return;

    let cancelled = false;
    void Promise.all([
      fetchCompanyLeadsOnce(company.id, membership.role, uid),
      fetchCompanyFollowUpsOnce(company.id, membership.role, uid),
      fetchCompanyNotificationsOnce(company.id, uid),
    ])
      .then(([nextLeads, nextFollowUps, nextNotifications]) => {
        if (cancelled) return;
        setLeads(nextLeads);
        setFollowUps(nextFollowUps);
        setNotifications(nextNotifications);
        setAlertClock(new Date());
        loadedKeyRef.current = loadKey;
      })
      .catch((err) => {
        if (!cancelled) {
          console.error('Failed to load tenant workspace data:', err);
        }
      });

    if (workforceEnabled) {
      void refreshWorkforceBundle();
    }

    return () => {
      cancelled = true;
    };
  }, [company.id, membership.role, uid, dataVersion, workforceEnabled, refreshWorkforceBundle]);

  const currentMember: CompanyMember = useMemo(() => {
    const found = members.find((m) => m.uid === uid || m.id === uid);
    if (found) return found;
    return {
      id: uid,
      uid,
      companyId: company.id,
      email: membership.email || user?.email || '',
      displayName: currentUserName,
      phone: '',
      role: membership.role,
      status: membership.status,
      designation: 'Sales Team',
      createdByUid: uid,
      employeeWorkType: workforceBundle.settings.defaultEmployeeWorkType || 'office_sales',
      branchName: workforceBundle.settings.branches[0] || 'Head Office',
    };
  }, [
    members,
    uid,
    company.id,
    membership.email,
    membership.role,
    membership.status,
    user?.email,
    currentUserName,
    workforceBundle.settings.defaultEmployeeWorkType,
    workforceBundle.settings.branches,
  ]);

  const myActiveSession = useMemo(() => {
    if (workforceBundle.myState.activeAttendanceSessionId) {
      const matched = workforceBundle.sessions.find(
        (s) => s.id === workforceBundle.myState.activeAttendanceSessionId && s.isActive
      );
      if (matched) return matched;
    }
    return workforceBundle.sessions.find((s) => s.employeeUid === uid && s.isActive) || null;
  }, [workforceBundle.myState.activeAttendanceSessionId, workforceBundle.sessions, uid]);

  const myActiveMeeting = useMemo(() => {
    if (workforceBundle.myState.activeMeetingId) {
      const matched = workforceBundle.meetings.find(
        (m) => m.id === workforceBundle.myState.activeMeetingId && m.status === 'in_progress'
      );
      if (matched) return matched;
    }
    return (
      workforceBundle.meetings.find(
        (m) => m.assignedEmployeeUid === uid && m.status === 'in_progress'
      ) || null
    );
  }, [workforceBundle.myState.activeMeetingId, workforceBundle.meetings, uid]);

  const workspaceAlerts = useMemo(
    () =>
      buildWorkspaceNotifications({
        persisted: notifications,
        leads,
        followUps,
        role: membership.role,
        currentUid: uid,
        timezone,
        now: alertClock,
      }),
    [notifications, leads, followUps, membership.role, uid, timezone, alertClock]
  );

  const handleOpenNewLead = () => {
    setSection('leads');
    setShowNewLeadModal(true);
  };

  const handleInspectLead = (leadId: string) => {
    setSelectedLeadId(leadId);
    setSection('leads');
  };

  const handleOpenAlertLead = (leadId: string, persistedNotificationId?: string) => {
    if (persistedNotificationId) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === persistedNotificationId ? { ...n, isRead: true } : n))
      );
      void markNotificationRead(company.id, persistedNotificationId).catch(() => {
        // Non-blocking
      });
    }
    handleInspectLead(leadId);
  };

  const handleMarkAllNotificationsRead = () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    void markAllNotificationsRead(company.id, notifications).catch(() => {
      // Non-blocking
    });
  };

  const handleDrillDownLeads = (preset: LeadDrillDownPreset) => {
    setSelectedLeadId(null);
    setLeadDrillDownPreset(preset);
    setSection('leads');
  };

  const topAction =
    section === 'dashboard' || section === 'leads' || section === 'pipeline' ? (
      <button
        type="button"
        onClick={handleOpenNewLead}
        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white rounded-lg hover:opacity-95 transition-opacity whitespace-nowrap shrink-0"
        style={{ backgroundColor: 'var(--brand-primary)' }}
      >
        <Plus className="w-3.5 h-3.5" />
        <span>New Lead</span>
      </button>
    ) : null;

  const notificationSlot = (
    <NotificationPanel
      alerts={workspaceAlerts}
      timezone={timezone}
      onRefresh={bumpDataVersion}
      onOpenLead={handleOpenAlertLead}
      onOpenFollowUps={() => setSection('followups')}
      onMarkAllRead={handleMarkAllNotificationsRead}
    />
  );

  const subscriptionAlert = useMemo(() => computeSubscriptionAlert(company), [company]);

  return (
    <LayoutShell
      activeSection={section}
      onSelectSection={setSection}
      workforceModuleEnabled={workforceEnabled}
      topAction={topAction}
      notificationSlot={notificationSlot}
    >
      {membership.role === 'client_admin' &&
        (subscriptionAlert.severity === 'warning' || subscriptionAlert.severity === 'critical') && (
          <div className="mb-4 px-4 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2 no-print">
            <span>
              <strong>Subscription Renewal Notice ({subscriptionAlert.label}):</strong>{' '}
              {subscriptionAlert.message}
            </span>
            <span className="text-[11px] text-amber-800">
              Contact Neonage Solutions to confirm renewal
            </span>
          </div>
        )}

      {/* Persistent Active Field Meeting Banner visible across all sections */}
      {workforceEnabled && myActiveMeeting && section !== 'visits' && (
        <div className="mb-4 px-4 py-3 rounded-xl bg-blue-50 border border-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
          <div className="flex items-start gap-2.5">
            <MapPin className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
            <div className="text-xs text-blue-950">
              <p className="font-semibold">
                Field Meeting In Progress: {myActiveMeeting.meetingTitle} (
                {myActiveMeeting.customerName || myActiveMeeting.leadName})
              </p>
              <p className="text-blue-800">
                Started at{' '}
                {formatTimeInTimezone(
                  myActiveMeeting.startedAt,
                  myActiveMeeting.startedAtIso,
                  workforceBundle.settings.timezone || timezone
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSection('visits')}
            className="px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 shrink-0"
          >
            Open Active Meeting
          </button>
        </div>
      )}

      {section === 'dashboard' && (
        <div className="space-y-5">
          {workforceEnabled && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
              <div className="flex items-center gap-3">
                <div
                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                    myActiveSession
                      ? myActiveSession.activeBreakId
                        ? 'bg-amber-500'
                        : 'bg-emerald-500'
                      : 'bg-slate-300'
                  }`}
                />
                <div>
                  <p className="text-xs font-semibold text-[#142A48]">
                    {myActiveSession
                      ? myActiveSession.activeBreakId
                        ? 'Attendance: On Break'
                        : `Attendance: Checked In since ${formatTimeInTimezone(
                            myActiveSession.checkInAt,
                            myActiveSession.checkInIso,
                            workforceBundle.settings.timezone || timezone
                          )}`
                      : 'Attendance: Not Checked In'}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {EMPLOYEE_WORK_TYPE_LABELS[currentMember.employeeWorkType || 'office_sales']} ·{' '}
                    {currentMember.branchName || 'Head Office'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSection('attendance')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white rounded-lg"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>{myActiveSession ? 'Manage Attendance' : 'Check In Now'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSection('visits')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 text-[#142A48] bg-white rounded-lg hover:bg-slate-50"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>Field Visits</span>
                </button>
                {(membership.role === 'client_admin' || membership.role === 'sales_manager') && (
                  <button
                    type="button"
                    onClick={() => setSection('workforce')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 text-[#142A48] bg-white rounded-lg hover:bg-slate-50"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    <span>Team Monitor</span>
                  </button>
                )}
              </div>
            </div>
          )}

          <SmartPrioritiesPanel
            company={company}
            role={membership.role}
            leads={leads}
            followUps={followUps}
            onOpenLead={handleInspectLead}
          />

          <DashboardView
            company={company}
            role={membership.role}
            currentUid={uid}
            members={members}
            dataVersion={dataVersion}
            onNavigate={setSection}
            onOpenNewLead={handleOpenNewLead}
            onDrillDownLeads={handleDrillDownLeads}
            onDataMutated={bumpDataVersion}
          />
        </div>
      )}

      {section === 'workforce' &&
        workforceEnabled &&
        (membership.role === 'client_admin' || membership.role === 'sales_manager') && (
          <WorkforceDashboardView
            company={company}
            role={membership.role}
            currentUid={uid}
            members={members}
            leads={leads}
            followUps={followUps}
            bundle={workforceBundle}
            loading={workforceLoading}
            onRefresh={refreshWorkforceBundle}
            onNavigateToVisits={() => setSection('visits')}
          />
        )}

      {section === 'attendance' && workforceEnabled && (
        <AttendanceView
          company={company}
          role={membership.role}
          currentUid={uid}
          currentMember={currentMember}
          members={members}
          leads={leads}
          followUps={followUps}
          bundle={workforceBundle}
          loading={workforceLoading}
          onRefresh={refreshWorkforceBundle}
          onDataMutated={bumpDataVersion}
        />
      )}

      {section === 'visits' && workforceEnabled && (
        <FieldVisitsView
          company={company}
          role={membership.role}
          currentUid={uid}
          currentMember={currentMember}
          members={members}
          leads={leads}
          bundle={workforceBundle}
          loading={workforceLoading}
          onRefresh={refreshWorkforceBundle}
          onDataMutated={bumpDataVersion}
        />
      )}

      {section === 'leads' && (
        <LeadsView
          company={company}
          role={membership.role}
          currentUid={uid}
          currentUserName={currentUserName}
          leads={leads}
          followUps={followUps}
          members={members}
          showCreateModal={showNewLeadModal}
          onCloseCreateModal={() => setShowNewLeadModal(false)}
          onOpenCreateModal={() => setShowNewLeadModal(true)}
          selectedLeadId={selectedLeadId}
          onClearSelectedLead={() => setSelectedLeadId(null)}
          drillDownPreset={leadDrillDownPreset}
          onClearDrillDown={() => setLeadDrillDownPreset(null)}
          onBackToDashboard={() => {
            setLeadDrillDownPreset(null);
            setSection('dashboard');
          }}
          onDataMutated={bumpDataVersion}
        />
      )}

      {section === 'pipeline' && (
        <PipelineView
          company={company}
          role={membership.role}
          currentUid={uid}
          currentUserName={currentUserName}
          leads={leads}
          followUps={followUps}
          members={members}
          onInspectLead={handleInspectLead}
          onDataMutated={bumpDataVersion}
        />
      )}

      {section === 'followups' && (
        <FollowUpsView
          company={company}
          role={membership.role}
          currentUid={uid}
          currentUserName={currentUserName}
          leads={leads}
          followUps={followUps}
          members={members}
          onInspectLead={handleInspectLead}
          onDataMutated={bumpDataVersion}
        />
      )}

      {section === 'team' && (
        <TeamView
          company={company}
          role={membership.role}
          currentUid={uid}
          members={members}
          invites={invites}
          leads={leads}
          followUps={followUps}
          auditLogs={auditLogs}
          teams={workforceBundle.teams}
          branches={workforceBundle.settings.branches}
          onWorkforceChanged={refreshWorkforceBundle}
        />
      )}

      {section === 'reports' && (
        <ReportsView
          company={company}
          role={membership.role}
          currentUid={uid}
          leads={leads}
          followUps={followUps}
          members={members}
        />
      )}

      {section === 'automation' && membership.role !== 'sales_executive' && (
        <AutomationView
          company={company}
          role={membership.role}
          currentUserName={currentUserName}
          members={members}
          teams={workforceBundle.teams}
          leads={leads}
          onInspectLead={handleInspectLead}
        />
      )}

      {section === 'integrations' && (
        <IntegrationsView
          company={company}
          role={membership.role}
          currentUserName={currentUserName}
          members={members}
          leads={leads}
          followUps={followUps}
          onDataMutated={bumpDataVersion}
          onInspectLead={handleInspectLead}
        />
      )}

      {section === 'settings' && (
        <SettingsView
          company={company}
          role={membership.role}
          currentUserName={currentUserName}
          members={members}
          leads={leads}
          followUps={followUps}
          auditLogs={auditLogs}
          onDataMutated={bumpDataVersion}
          onInspectLead={handleInspectLead}
        />
      )}

      {section === 'profile' && (
        <div className="max-w-xl mx-auto space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-center gap-4 pb-4 border-b border-slate-200">
              <div
                className="w-12 h-12 rounded-xl flex items-center justify-center text-white shrink-0"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                <UserCircle2 className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-lg font-semibold text-[#142A48] truncate">
                  {currentMember.displayName}
                </h2>
                <p className="text-xs text-slate-500 truncate">
                  {currentMember.email || user?.email}
                </p>
              </div>
            </div>

            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <dt className="text-slate-500">Workspace</dt>
                <dd className="font-medium text-[#142A48] mt-0.5 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  <span>{company.name}</span>
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Access Role</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">
                  {ROLE_LABELS[membership.role]}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Working Type</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">
                  {EMPLOYEE_WORK_TYPE_LABELS[currentMember.employeeWorkType || 'office_sales']}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Employee ID</dt>
                <dd className="font-mono-num font-medium text-[#142A48] mt-0.5">
                  {currentMember.employeeCode || 'Not Assigned'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Team</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">
                  {currentMember.teamName || 'Unassigned'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Reporting Manager</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">
                  {currentMember.reportingManagerName || '—'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Assigned Branch</dt>
                <dd className="font-medium text-[#142A48] mt-0.5">
                  {currentMember.branchName || 'Head Office'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Timezone</dt>
                <dd className="font-mono-num font-medium text-[#142A48] mt-0.5">
                  {workforceBundle.settings.timezone || timezone}
                </dd>
              </div>
            </dl>

            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
              Signing out of Neonage CRM ends your browser authentication session only. It never
              checks you out of work attendance or ends an active field meeting.
            </div>

            <button
              type="button"
              onClick={() => setShowChangePassword(true)}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-xs font-semibold text-[#142A48] bg-slate-50 border border-slate-200 rounded-xl hover:bg-slate-100"
            >
              <KeyRound className="w-4 h-4" />
              <span>Change My Password</span>
            </button>
            {showChangePassword && <ChangePasswordModal onClose={() => setShowChangePassword(false)} />}

            <button
              type="button"
              onClick={signOutUser}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl hover:bg-red-100"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out of CRM</span>
            </button>
          </div>
        </div>
      )}
    </LayoutShell>
  );
}

function AppRouter() {
  const { authReady, sessionLoading, user, isSuperAdmin, membership, company, activeMode } =
    useAuth();

  if (!authReady || sessionLoading) {
    return (
      <div className="min-h-screen bg-[#F5F7FA] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <p className="font-display text-base font-semibold text-[#142A48]">Neonage CRM</p>
          <p className="text-xs text-slate-500">Verifying session and tenant access...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen />;
  }

  // Super Admin viewing Platform Governance Console
  if (isSuperAdmin && activeMode === 'super_admin') {
    return <SuperAdminConsole />;
  }

  // Authorized Active Company Member inside Active (non-suspended, non-expired) Company Workspace
  if (
    membership &&
    membership.status === 'active' &&
    company &&
    !isWorkspaceLocked(company)
  ) {
    return <CompanyWorkspace company={company} membership={membership} />;
  }

  // Fallback for Super Admin if workspace switched to a suspended company
  if (isSuperAdmin) {
    return <SuperAdminConsole />;
  }

  // Uninvited, Deactivated, Pending Invite, or Suspended Company Gate
  return <UnauthorizedOrInviteGate />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppRouter />
      </AuthProvider>
    </ErrorBoundary>
  );
}
