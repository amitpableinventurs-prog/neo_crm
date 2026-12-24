import React, { useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Building2,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Home,
  Kanban,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  Plug,
  Settings,
  Shield,
  UserCircle2,
  Users,
  UserSquare2,
  X,
  Zap,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ROLE_LABELS } from '../lib/validation';
import type { NavSection } from '../types/crm';

interface LayoutShellProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  workforceModuleEnabled?: boolean;
  topAction?: React.ReactNode;
  notificationSlot?: React.ReactNode;
  children: React.ReactNode;
}

interface NavItemConfig {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  requiresWorkforce?: boolean;
  managerOrAdminOnly?: boolean;
}

const ALL_NAV_ITEMS: NavItemConfig[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  {
    id: 'workforce',
    label: 'Workforce',
    icon: Activity,
    requiresWorkforce: true,
    managerOrAdminOnly: true,
  },
  { id: 'attendance', label: 'Attendance', icon: Clock, requiresWorkforce: true },
  { id: 'visits', label: 'Field Visits', icon: MapPin, requiresWorkforce: true },
  { id: 'leads', label: 'Leads', icon: UserSquare2 },
  { id: 'pipeline', label: 'Pipeline', icon: Kanban },
  { id: 'followups', label: 'Follow-ups', icon: CalendarClock },
  { id: 'team', label: 'Team', icon: Users },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'automation', label: 'Automation', icon: Zap, managerOrAdminOnly: true },
  { id: 'integrations', label: 'Integrations', icon: Plug },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function LayoutShell({
  activeSection,
  onSelectSection,
  workforceModuleEnabled,
  topAction,
  notificationSlot,
  children,
}: LayoutShellProps) {
  const { user, company, membership, resolvedLogoUrl, isSuperAdmin, setActiveMode, signOutUser } =
    useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const isWorkforceEnabled =
    workforceModuleEnabled !== undefined
      ? workforceModuleEnabled
      : company?.workforceModuleEnabled !== false;
  const isManagerOrAdmin =
    membership?.role === 'client_admin' || membership?.role === 'sales_manager';

  const visibleNavItems = useMemo(
    () =>
      ALL_NAV_ITEMS.filter((item) => {
        if (item.requiresWorkforce && !isWorkforceEnabled) return false;
        if (item.managerOrAdminOnly && !isManagerOrAdmin) return false;
        return true;
      }),
    [isWorkforceEnabled, isManagerOrAdmin]
  );

  const mobileBottomItems = useMemo<
    Array<{
      id: NavSection;
      label: string;
      icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
    }>
  >(() => {
    if (isWorkforceEnabled) {
      return [
        { id: 'dashboard', label: 'Home', icon: Home },
        { id: 'leads', label: 'Leads', icon: UserSquare2 },
        { id: 'visits', label: 'Visits', icon: MapPin },
        { id: 'attendance', label: 'Attendance', icon: Clock },
        { id: 'profile', label: 'Profile', icon: UserCircle2 },
      ];
    }
    return [
      { id: 'dashboard', label: 'Home', icon: Home },
      { id: 'leads', label: 'Leads', icon: UserSquare2 },
      { id: 'pipeline', label: 'Pipeline', icon: Kanban },
      { id: 'followups', label: 'Follow-ups', icon: CalendarClock },
      { id: 'profile', label: 'Profile', icon: UserCircle2 },
    ];
  }, [isWorkforceEnabled]);

  const brandName = company?.name || 'Neonage CRM';
  const currentNavLabel =
    activeSection === 'profile'
      ? 'My Profile'
      : visibleNavItems.find((item) => item.id === activeSection)?.label || 'Workspace';

  const renderLogo = () => {
    if (resolvedLogoUrl) {
      return (
        <img
          src={resolvedLogoUrl}
          alt={`${brandName} logo`}
          referrerPolicy="no-referrer"
          className="w-8 h-8 rounded-md object-cover shrink-0 border border-white/15 bg-white"
        />
      );
    }
    return (
      <div
        className="w-8 h-8 rounded-md flex items-center justify-center shrink-0 border border-white/20"
        style={{ backgroundColor: 'rgba(255,255,255,0.08)' }}
      >
        <Building2 className="w-4 h-4" style={{ color: 'var(--brand-accent)' }} />
      </div>
    );
  };

  const sidebarContent = (isMobile = false) => (
    <div
      className="h-full flex flex-col text-white select-none"
      style={{ backgroundColor: 'var(--brand-primary)' }}
    >
      {/* Brand Header */}
      <div className="h-16 px-4 flex items-center justify-between border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          {renderLogo()}
          {(!collapsed || isMobile) && (
            <span className="font-display text-sm font-semibold tracking-tight text-white truncate">
              {brandName}
            </span>
          )}
        </div>
        {isMobile ? (
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation menu"
            className="p-1.5 text-slate-300 hover:text-white rounded-md"
          >
            <X className="w-5 h-5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1.5 text-slate-300 hover:text-white rounded-md transition-colors"
          >
            {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        )}
      </div>

      {/* Main Navigation */}
      <nav className="flex-1 py-4 px-2.5 space-y-1 overflow-y-auto" aria-label="Workspace navigation">
        {visibleNavItems.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                setMobileOpen(false);
              }}
              title={collapsed && !isMobile ? item.label : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-white/14 text-white'
                  : 'text-slate-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <Icon
                className="w-4 h-4 shrink-0"
                style={isActive ? { color: 'var(--brand-accent)' } : undefined}
              />
              {(!collapsed || isMobile) && <span className="truncate">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Bottom Controls */}
      <div className="p-3 border-t border-white/10 space-y-2">
        {isSuperAdmin && (
          <button
            type="button"
            onClick={() => {
              setActiveMode('super_admin');
              setMobileOpen(false);
            }}
            title={collapsed && !isMobile ? 'Platform Console' : undefined}
            className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium text-white bg-white/10 hover:bg-white/15 transition-colors whitespace-nowrap"
          >
            <Shield className="w-4 h-4 shrink-0" style={{ color: 'var(--brand-accent)' }} />
            {(!collapsed || isMobile) && <span className="truncate">Super Admin Panel</span>}
          </button>
        )}

        <div className="flex items-center justify-between gap-2 px-2 py-1.5">
          {(!collapsed || isMobile) && (
            <button
              type="button"
              onClick={() => {
                onSelectSection('profile');
                setMobileOpen(false);
              }}
              className="min-w-0 text-left hover:opacity-90"
            >
              <p className="text-xs font-medium text-white truncate">
                {membership?.displayName || user?.displayName || user?.email}
              </p>
              <p className="text-[11px] text-slate-300 truncate">
                {membership ? ROLE_LABELS[membership.role] : 'Authorized User'}
              </p>
            </button>
          )}
          <button
            type="button"
            onClick={signOutUser}
            title="Sign Out"
            aria-label="Sign Out"
            className="p-2 text-slate-300 hover:text-white rounded-md hover:bg-white/10 transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F5F7FA] print:bg-white flex">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden md:block print:hidden shrink-0 transition-all duration-200 ${
          collapsed ? 'w-[72px]' : 'w-[252px]'
        }`}
      >
        <div className="sticky top-0 h-screen">{sidebarContent(false)}</div>
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden print:hidden flex">
          <div className="w-72 max-w-[85vw] h-full shadow-xl">{sidebarContent(true)}</div>
          <div
            className="flex-1 bg-slate-900/45"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean 3-Zone Top Bar */}
        <header
          className="sticky top-0 z-30 h-16 bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 print:hidden"
          style={{ borderTopWidth: '2px', borderTopColor: 'var(--brand-primary)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="md:hidden p-2 -ml-2 text-slate-600 hover:text-[#142A48] rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2.5 text-sm min-w-0">
              {resolvedLogoUrl && (
                <img
                  src={resolvedLogoUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="w-6 h-6 rounded object-cover border border-slate-200 shrink-0 hidden sm:block"
                />
              )}
              <span className="text-slate-500 hidden sm:inline truncate max-w-[180px]">
                {brandName}
              </span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1
                className="font-display font-semibold whitespace-nowrap truncate"
                style={{ color: 'var(--brand-primary)' }}
              >
                {currentNavLabel}
              </h1>
            </div>
          </div>

          <div className="hidden lg:flex items-center gap-2 text-xs text-slate-500 whitespace-nowrap">
            <span>{company?.city || 'India'}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">{company?.currency || 'INR'}</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium" style={{ color: 'var(--brand-primary)' }}>
              {membership ? ROLE_LABELS[membership.role] : ''}
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {notificationSlot}
            {topAction}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 pb-24 md:pb-8 max-w-[1440px] w-full mx-auto max-md:pb-[calc(6rem+env(safe-area-inset-bottom))]">
          {children}
        </main>
      </div>

      {/* Mobile-First Bottom Navigation (Home, Leads, Visits, Attendance, Profile) */}
      <nav
        aria-label="Mobile quick navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 print:hidden pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-5 h-16">
          {mobileBottomItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectSection(item.id)}
                className={`flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
                  isActive ? 'text-[#142A48]' : 'text-slate-500'
                }`}
                style={isActive ? { color: 'var(--brand-primary)' } : undefined}
              >
                <Icon className="w-5 h-5" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

