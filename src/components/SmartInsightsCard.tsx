import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Mail, MessageCircle, PhoneCall, Sparkles } from 'lucide-react';
import type { Company, FollowUp, Lead } from '../types/crm';
import { buildWhatsAppUrl, normalizePhoneForTel } from '../lib/validation';
import {
  draftMessage,
  nextBestAction,
  scoreLead,
  type ActionUrgency,
  type LeadScore,
} from '../lib/smartInsights';

const URGENCY_META: Record<ActionUrgency, { label: string; className: string }> = {
  now: { label: 'Act now', className: 'bg-red-50 text-red-700 border-red-200' },
  today: { label: 'Today', className: 'bg-amber-50 text-amber-800 border-amber-200' },
  soon: { label: 'This week', className: 'bg-sky-50 text-sky-800 border-sky-200' },
  none: { label: 'No rush', className: 'bg-slate-50 text-slate-600 border-slate-200' },
};

export const GRADE_COLORS: Record<LeadScore['grade'], { ring: string; text: string; bg: string }> = {
  A: { ring: '#059669', text: 'text-emerald-700', bg: 'bg-emerald-50 border-emerald-200' },
  B: { ring: '#0284c7', text: 'text-sky-700', bg: 'bg-sky-50 border-sky-200' },
  C: { ring: '#d97706', text: 'text-amber-700', bg: 'bg-amber-50 border-amber-200' },
  D: { ring: '#94a3b8', text: 'text-slate-500', bg: 'bg-slate-50 border-slate-200' },
};

/** Small "82 A" badge used in lists. */
export function LeadScoreBadge({ score, title }: { score: LeadScore; title?: string }) {
  const c = GRADE_COLORS[score.grade];
  return (
    <span
      title={title || `Smart score ${score.score}/100 · ${score.label}`}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-semibold font-mono-num ${c.bg} ${c.text}`}
    >
      {score.score}
      <span className="opacity-70">{score.grade}</span>
    </span>
  );
}

function ScoreRing({ score }: { score: LeadScore }) {
  const r = 26;
  const circ = 2 * Math.PI * r;
  const c = GRADE_COLORS[score.grade];
  return (
    <div className="relative w-16 h-16 shrink-0" aria-label={`Smart score ${score.score} out of 100`}>
      <svg viewBox="0 0 64 64" className="w-16 h-16 -rotate-90">
        <circle cx="32" cy="32" r={r} fill="none" stroke="#e2e8f0" strokeWidth="6" />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke={c.ring}
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray={`${(score.score / 100) * circ} ${circ}`}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="font-mono-num text-lg font-semibold text-[#142A48]">{score.score}</span>
        <span className={`text-[10px] font-semibold ${c.text}`}>Grade {score.grade}</span>
      </div>
    </div>
  );
}

interface SmartInsightsCardProps {
  company: Company;
  lead: Lead;
  followUps: FollowUp[];
  interactionCount: number;
  senderName: string;
  /** Precomputed score (e.g. from the leads list); computed here when absent. */
  score?: LeadScore;
}

export function SmartInsightsCard({ company, lead, followUps, interactionCount, senderName, score: givenScore }: SmartInsightsCardProps) {
  const timezone = company.timezone || 'Asia/Kolkata';
  const ctx = useMemo(
    () => ({ timezone, pipelineStages: company.pipelineStages, followUps, interactionCount }),
    [timezone, company.pipelineStages, followUps, interactionCount]
  );
  const score = useMemo(() => givenScore || scoreLead(lead, ctx), [givenScore, lead, ctx]);
  const action = useMemo(() => nextBestAction(lead, ctx), [lead, ctx]);
  const draft = useMemo(
    () => draftMessage(lead, action, { companyName: company.name, senderName }),
    [lead, action, company.name, senderName]
  );

  const [showWhy, setShowWhy] = useState(false);
  const [showDraft, setShowDraft] = useState(false);
  const [text, setText] = useState(draft.body);
  const [copied, setCopied] = useState(false);
  useEffect(() => setText(draft.body), [draft.body]);

  const urgency = URGENCY_META[action.urgency];
  const canContact = action.channel !== null;
  const tel = !lead.optOutCall && !lead.doNotContact ? normalizePhoneForTel(lead.phone) : null;
  const wa = !lead.optOutWhatsApp && !lead.doNotContact ? buildWhatsAppUrl(lead.phone, text) : null;
  const mail =
    !lead.optOutEmail && !lead.doNotContact && lead.email
      ? `mailto:${lead.email}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(text)}`
      : null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4" aria-label="Smart insights">
      <div className="flex flex-col md:flex-row md:items-center gap-4">
        <div className="flex items-center gap-3 md:w-64 shrink-0">
          <ScoreRing score={score} />
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wide text-slate-500 flex items-center gap-1">
              <Sparkles className="w-3 h-3" /> Smart score
            </p>
            <p className="text-sm font-semibold text-[#142A48]">{score.label}</p>
            <button
              type="button"
              onClick={() => setShowWhy((v) => !v)}
              className="text-[11px] text-slate-500 hover:text-[#142A48] inline-flex items-center gap-0.5"
            >
              Why this score {showWhy ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          </div>
        </div>

        <div className="flex-1 min-w-0 md:border-l md:border-slate-200 md:pl-4">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-[11px] uppercase tracking-wide text-slate-500">Next best action</p>
            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${urgency.className}`}>{urgency.label}</span>
          </div>
          <p className="text-sm font-semibold text-[#142A48] mt-0.5">{action.title}</p>
          <p className="text-xs text-slate-600">{action.reason}</p>
        </div>

        {canContact && (
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {action.channel === 'call' && tel && (
              <a
                href={tel}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white rounded-lg hover:opacity-95"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                <PhoneCall className="w-3.5 h-3.5" /> Call now
              </a>
            )}
            <button
              type="button"
              onClick={() => setShowDraft((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-300 rounded-lg hover:bg-slate-100"
            >
              <Sparkles className="w-3.5 h-3.5" /> {showDraft ? 'Hide message' : 'Suggested message'}
            </button>
          </div>
        )}
      </div>

      {showWhy && (
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 pt-3 border-t border-slate-100">
          {score.factors.length === 0 && <li className="text-xs text-slate-500">Not enough information yet.</li>}
          {score.factors.map((f) => (
            <li key={f.label} className="flex items-center justify-between text-xs">
              <span className="text-slate-700">{f.label}</span>
              <span className={`font-mono-num font-semibold ${f.points > 0 ? 'text-emerald-700' : f.points < 0 ? 'text-red-600' : 'text-slate-400'}`}>
                {f.points > 0 ? `+${f.points}` : f.points}
              </span>
            </li>
          ))}
        </ul>
      )}

      {showDraft && canContact && (
        <div className="pt-3 border-t border-slate-100 space-y-2">
          <label className="text-[11px] uppercase tracking-wide text-slate-500" htmlFor={`smart-draft-${lead.id}`}>
            Message draft (edit before sending)
          </label>
          <textarea
            id={`smart-draft-${lead.id}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
          />
          <div className="flex items-center gap-2 flex-wrap">
            {wa && (
              <a
                href={wa}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
              >
                <MessageCircle className="w-3.5 h-3.5 text-emerald-700" /> Send on WhatsApp
              </a>
            )}
            {mail && (
              <a
                href={mail}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#142A48] bg-[#F5F7FA] border border-slate-200 rounded-lg hover:bg-slate-100"
              >
                <Mail className="w-3.5 h-3.5" /> Send by email
              </a>
            )}
            <button
              type="button"
              onClick={copy}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#142A48] bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <span className="text-[11px] text-slate-400">Remember to log the conversation afterwards.</span>
          </div>
        </div>
      )}
    </section>
  );
}
