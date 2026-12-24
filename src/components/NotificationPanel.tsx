import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CalendarClock,
  CheckCheck,
  Flame,
  RefreshCw,
  UserPlus,
  Zap,
  X,
} from 'lucide-react';
import { DEFAULT_CRM_TIMEZONE, type WorkspaceAlertItem } from '../lib/pipelineAutomation';
import { formatDateTime } from '../lib/validation';

interface NotificationPanelProps {
  alerts: WorkspaceAlertItem[];
  timezone?: string;
  onRefresh: () => void;
  onOpenLead: (leadId: string, persistedNotificationId?: string) => void;
  onOpenFollowUps: () => void;
  onMarkAllRead: () => void;
}

export function NotificationPanel({
  alerts,
  timezone = DEFAULT_CRM_TIMEZONE,
  onRefresh,
  onOpenLead,
  onOpenFollowUps,
  onMarkAllRead,
}: NotificationPanelProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const unreadOrActiveCount = alerts.filter((a) => !a.isRead).length;
  const urgentHotOverdueCount = alerts.filter((a) => a.isUrgentHotOverdue).length;
  const hasUnreadPersisted = alerts.some((a) => a.source === 'persisted' && !a.isRead);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const renderIcon = (item: WorkspaceAlertItem) => {
    if (item.type === 'hot_lead_overdue') {
      return <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />;
    }
    if (item.type === 'hot_lead_priority') {
      return <Flame className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />;
    }
    if (item.type === 'automation_alert') {
      return <Zap className="w-4 h-4 text-[#142A48] shrink-0 mt-0.5" />;
    }
    if (item.type === 'lead_assigned') {
      return <UserPlus className="w-4 h-4 text-[#142A48] shrink-0 mt-0.5" />;
    }
    return (
      <CalendarClock
        className={`w-4 h-4 shrink-0 mt-0.5 ${
          item.type === 'followup_overdue' ? 'text-red-600' : 'text-amber-600'
        }`}
      />
    );
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={`Notifications (${unreadOrActiveCount} active)`}
        aria-expanded={open}
        className={`relative inline-flex items-center justify-center p-2 rounded-lg border transition-colors ${
          urgentHotOverdueCount > 0
            ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100/70'
            : 'border-slate-200 bg-white text-slate-600 hover:text-[#142A48] hover:bg-slate-50'
        }`}
      >
        <Bell className="w-4 h-4" />
        {unreadOrActiveCount > 0 && (
          <span
            className={`absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-mono-num font-semibold flex items-center justify-center text-white ${
              urgentHotOverdueCount > 0 ? 'bg-red-600' : 'bg-[#142A48]'
            }`}
          >
            {unreadOrActiveCount > 99 ? '99+' : unreadOrActiveCount}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed inset-x-3 top-[68px] sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-[390px] bg-white border border-slate-200 rounded-xl shadow-lg z-50 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-[#F5F7FA]">
            <div>
              <h2 className="font-display text-sm font-semibold text-[#142A48]">
                Alerts & Reminders
              </h2>
              <p className="text-[11px] text-slate-500">
                Calculated on open & refresh ({timezone})
              </p>
            </div>
            <div className="flex items-center gap-1">
              {hasUnreadPersisted && (
                <button
                  type="button"
                  onClick={onMarkAllRead}
                  title="Mark persisted alerts as read"
                  className="p-1.5 text-slate-500 hover:text-[#142A48] rounded-md"
                >
                  <CheckCheck className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onRefresh}
                title="Refresh alerts"
                className="p-1.5 text-slate-500 hover:text-[#142A48] rounded-md"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close notifications"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="max-h-[min(380px,60dvh)] overflow-y-auto divide-y divide-slate-100">
            {alerts.length === 0 ? (
              <div className="p-8 text-center">
                <Bell className="w-6 h-6 text-slate-300 mx-auto mb-2" />
                <p className="text-xs font-medium text-[#142A48]">You&apos;re all caught up</p>
                <p className="text-[11px] text-slate-500 mt-1">
                  No new assignments, overdue hot leads, or follow-ups due today.
                </p>
              </div>
            ) : (
              alerts.slice(0, 25).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    if (item.leadId) {
                      onOpenLead(item.leadId, item.persistedId);
                    } else {
                      onOpenFollowUps();
                    }
                  }}
                  className={`w-full text-left px-4 py-3 flex items-start gap-3 transition-colors hover:bg-[#F5F7FA] ${
                    item.isUrgentHotOverdue
                      ? 'bg-red-50/60'
                      : !item.isRead
                        ? 'bg-white'
                        : 'bg-slate-50/40 opacity-75'
                  }`}
                >
                  {renderIcon(item)}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p
                        className={`text-xs font-semibold truncate ${
                          item.isUrgentHotOverdue ? 'text-red-800' : 'text-[#142A48]'
                        }`}
                      >
                        {item.title}
                      </p>
                      {!item.isRead && (
                        <span className="text-[10px] font-medium text-[#142A48] shrink-0">
                          {item.isUrgentHotOverdue ? 'Urgent' : 'New'}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5 line-clamp-2">{item.message}</p>
                    {item.dueAt && (
                      <p className="font-mono-num text-[11px] text-slate-400 mt-1">
                        {formatDateTime(item.dueAt, timezone)}
                      </p>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="px-4 py-2.5 border-t border-slate-200 bg-[#F5F7FA] flex items-center justify-between text-xs">
            <span className="text-slate-500">
              <span className="font-mono-num font-medium text-[#142A48]">{alerts.length}</span>{' '}
              total alert{alerts.length === 1 ? '' : 's'}
            </span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenFollowUps();
              }}
              className="font-medium text-[#142A48] hover:underline"
            >
              Open Follow-ups
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
