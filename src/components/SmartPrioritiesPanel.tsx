import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Sparkles } from 'lucide-react';
import type { Company, FollowUp, Lead, TenantRole } from '../types/crm';
import { rankLeadsForAttention, type ActionUrgency } from '../lib/smartInsights';
import { LeadScoreBadge } from './SmartInsightsCard';

const URGENCY_DOT: Record<ActionUrgency, { label: string; className: string }> = {
  now: { label: 'Now', className: 'bg-red-50 text-red-700 border-red-200' },
  today: { label: 'Today', className: 'bg-amber-50 text-amber-800 border-amber-200' },
  soon: { label: 'This week', className: 'bg-sky-50 text-sky-800 border-sky-200' },
  none: { label: '', className: '' },
};

interface SmartPrioritiesPanelProps {
  company: Company;
  role: TenantRole;
  leads: Lead[];
  followUps: FollowUp[];
  onOpenLead: (leadId: string) => void;
}

/** "Who should I contact next?" — open leads ranked by urgency and smart score. */
export function SmartPrioritiesPanel({ company, role, leads, followUps, onOpenLead }: SmartPrioritiesPanelProps) {
  // Re-rank every minute so "due today" turns into "overdue" without a reload.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  const [showAll, setShowAll] = useState(false);

  const ranked = useMemo(
    () =>
      rankLeadsForAttention(
        leads,
        { now: new Date(clock), timezone: company.timezone || 'Asia/Kolkata', pipelineStages: company.pipelineStages, followUps },
        100
      ),
    [leads, followUps, company.timezone, company.pipelineStages, clock]
  );
  const counts = useMemo(() => {
    const c = { now: 0, today: 0, soon: 0 };
    for (const item of ranked) if (item.action.urgency !== 'none') c[item.action.urgency] += 1;
    return c;
  }, [ranked]);

  if (!leads.length) return null;
  const visible = showAll ? ranked.slice(0, 20) : ranked.slice(0, 5);
  const showAssignee = role !== 'sales_executive';

  return (
    <section className="bg-white border border-slate-200 rounded-xl" aria-label="Smart priorities">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-semibold text-[#142A48] flex items-center gap-1.5">
            <Sparkles className="w-4 h-4" style={{ color: 'var(--brand-accent)' }} />
            {role === 'sales_executive' ? 'Who to contact next' : 'Smart priorities'}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Open leads ranked by urgency and smart score, with the suggested next step.
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-[11px]">
          <span className={`px-2 py-0.5 rounded-md border font-medium ${URGENCY_DOT.now.className}`}>{counts.now} now</span>
          <span className={`px-2 py-0.5 rounded-md border font-medium ${URGENCY_DOT.today.className}`}>{counts.today} today</span>
          <span className={`px-2 py-0.5 rounded-md border font-medium ${URGENCY_DOT.soon.className}`}>{counts.soon} this week</span>
        </div>
      </div>

      {ranked.length === 0 ? (
        <p className="px-5 py-6 text-xs text-slate-500 text-center">Nothing urgent: every open lead has a follow-up planned.</p>
      ) : (
        <ul className="divide-y divide-slate-100">
          {visible.map(({ lead, score, action }) => (
            <li key={lead.id}>
              <button
                type="button"
                onClick={() => onOpenLead(lead.id)}
                className="w-full text-left px-5 py-3 flex items-center gap-3 hover:bg-slate-50"
              >
                <span className={`w-20 shrink-0 text-center px-2 py-0.5 rounded-md border text-[10px] font-semibold ${URGENCY_DOT[action.urgency].className}`}>
                  {URGENCY_DOT[action.urgency].label}
                </span>
                <span className="flex-1 min-w-0">
                  <span className="flex items-center gap-1.5">
                    <span className="text-sm font-medium text-[#142A48] truncate">{lead.fullName}</span>
                    <LeadScoreBadge score={score} />
                    <span className="text-[11px] text-slate-400 truncate hidden md:inline">· {lead.stage}</span>
                  </span>
                  <span className="block text-xs text-slate-600 truncate">
                    <span className="font-medium text-slate-800">{action.title}</span> — {action.reason}
                  </span>
                </span>
                {showAssignee && (
                  <span className="hidden lg:block w-36 shrink-0 text-[11px] text-slate-500 truncate text-right">{lead.assignedToName}</span>
                )}
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {ranked.length > 5 && (
        <div className="px-5 py-2.5 border-t border-slate-100 text-right">
          <button
            type="button"
            onClick={() => setShowAll((v) => !v)}
            className="text-xs font-medium text-[#142A48] hover:underline"
          >
            {showAll ? 'Show top 5' : `Show ${Math.min(20, ranked.length)} of ${ranked.length}`}
          </button>
        </div>
      )}
    </section>
  );
}
