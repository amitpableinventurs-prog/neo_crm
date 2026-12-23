import React, { useEffect, useMemo, useState } from 'react';
import { Pencil, Play, Plus, Trash2, X, Zap } from 'lucide-react';
import {
  AUTOMATION_ACTION_META,
  AUTOMATION_RECIPIENT_LABELS,
  AUTOMATION_TEMPLATE_VARIABLES,
  AUTOMATION_TRIGGERS,
  createDefaultAutomationAction,
  createDefaultAutomationConditions,
  getAutomationTemplates,
  getAutomationTriggerMeta,
  MAX_AUTOMATION_ACTIONS_PER_RULE,
  summarizeAutomationAction,
  summarizeAutomationConditions,
  VALID_AUTOMATION_ACTIONS,
} from '../lib/automationEngine';
import { getFollowUpTypeLabel, PRIMARY_FOLLOW_UP_TYPES } from '../lib/pipelineAutomation';
import {
  DEFAULT_PIPELINE_STAGES,
  formatDateTime,
  LEAD_SOURCES,
  LEAD_TEMPERATURE_META,
  LEAD_TEMPERATURES,
} from '../lib/validation';
import {
  deleteAutomationRule,
  runAutomationScan,
  saveAutomationRule,
  setAutomationRuleEnabled,
  subscribeAutomationLogs,
  subscribeAutomationRules,
  type AutomationRuleDraft,
} from '../services/automationService';
import type {
  AutomationAction,
  AutomationActionType,
  AutomationConditions,
  AutomationLog,
  AutomationRecipientMode,
  AutomationRule,
  AutomationTriggerType,
  Company,
  CompanyMember,
  EmployeeTeam,
  FollowUpPriority,
  FollowUpType,
  Lead,
  LeadSource,
  LeadTemperature,
  TenantRole,
} from '../types/crm';

interface AutomationViewProps {
  company: Company;
  role: TenantRole;
  currentUserName: string;
  members: CompanyMember[];
  teams: EmployeeTeam[];
  leads: Lead[];
  onInspectLead: (leadId: string) => void;
}

const FIELD = 'w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white';
const PRIMARY_BUTTON =
  'inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white rounded-lg bg-[#142A48] hover:opacity-90 disabled:opacity-50';
const PLAIN_BUTTON =
  'inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50';
const LOG_STATUS = {
  success: { label: 'Done', className: 'text-emerald-700' },
  skipped: { label: 'Skipped', className: 'text-slate-500' },
  failed: { label: 'Failed', className: 'text-red-700' },
} as const;

const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Something went wrong. Please try again.');

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-slate-600 mb-1">{label}</span>
      {children}
    </label>
  );
}

export function AutomationView({
  company,
  role,
  currentUserName,
  members,
  teams,
  leads,
  onInspectLead,
}: AutomationViewProps) {
  const [rules, setRules] = useState<AutomationRule[] | null>(null);
  const [logs, setLogs] = useState<AutomationLog[]>([]);
  const [draft, setDraft] = useState<AutomationRuleDraft | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const stages = company.pipelineStages.length > 0 ? company.pipelineStages : DEFAULT_PIPELINE_STAGES;
  const templates = useMemo(() => getAutomationTemplates(stages), [stages]);
  const leadNames = useMemo(() => new Map(leads.map((l) => [l.id, l.fullName])), [leads]);
  const hasScanRule = (rules || []).some((r) => r.enabled && getAutomationTriggerMeta(r.trigger).mode === 'scan');

  useEffect(() => {
    const onError = (err: Error) => setMessage({ text: errorText(err), error: true });
    const stopRules = subscribeAutomationRules(company.id, setRules, onError);
    const stopLogs = subscribeAutomationLogs(company.id, setLogs, onError);
    return () => {
      stopRules();
      stopLogs();
    };
  }, [company.id]);

  const run = async (key: string, work: () => Promise<string | void>) => {
    setBusy(key);
    setMessage(null);
    try {
      const text = await work();
      if (text) setMessage({ text, error: false });
    } catch (err) {
      setMessage({ text: errorText(err), error: true });
    } finally {
      setBusy('');
    }
  };

  const handleScan = () =>
    run('scan', async () => {
      const r = await runAutomationScan(company.id);
      if (r.matched === 0) return 'Check finished. No new stale leads or overdue follow-ups.';
      return `Check finished. ${r.matched} matched: ${r.applied} done, ${r.skipped} skipped, ${r.failed} failed.`;
    });

  const handleDelete = (rule: AutomationRule) => {
    if (!window.confirm(`Delete the rule "${rule.name}"? Its history stays in the activity list.`)) return;
    void run(rule.id, () => deleteAutomationRule(rule, role));
  };

  const newRule = (from?: (typeof templates)[number]) =>
    setDraft({
      name: from?.name || '',
      description: from?.description || '',
      enabled: true,
      trigger: from?.trigger || 'lead_created',
      conditions: from?.conditions || createDefaultAutomationConditions(),
      actions: from?.actions || [createDefaultAutomationAction()],
    });

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-slate-600 max-w-xl">
          Rules apply to every lead: typed in, imported, or from ads and your website. An owner or follow-up date chosen
          by a person is never changed.
        </p>
        <div className="flex gap-2">
          {hasScanRule && (
            <button type="button" className={PLAIN_BUTTON} onClick={handleScan} disabled={busy === 'scan'}>
              <Play className="w-3.5 h-3.5" />
              {busy === 'scan' ? 'Checking…' : 'Check leads now'}
            </button>
          )}
          <button type="button" className={PRIMARY_BUTTON} onClick={() => newRule()}>
            <Plus className="w-3.5 h-3.5" />
            New rule
          </button>
        </div>
      </div>

      {message && (
        <p
          role={message.error ? 'alert' : 'status'}
          className={`text-sm rounded-lg border px-4 py-2.5 ${
            message.error ? 'bg-red-50 border-red-200 text-red-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {message.text}
        </p>
      )}

      <section className="bg-white border border-slate-200 rounded-xl">
        <h2 className="font-display text-base font-semibold text-[#142A48] px-5 py-4 border-b border-slate-200">Rules</h2>
        {rules === null ? (
          <p className="px-5 py-6 text-sm text-slate-500">Loading rules…</p>
        ) : rules.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500">No rules yet. Start from a ready-made rule below.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {rules.map((rule) => (
              <li key={rule.id} className="px-5 py-4 flex items-start gap-4">
                <button
                  type="button"
                  role="switch"
                  aria-checked={rule.enabled}
                  aria-label={`${rule.name} is ${rule.enabled ? 'on' : 'off'}`}
                  disabled={busy === rule.id}
                  onClick={() => run(rule.id, () => setAutomationRuleEnabled(rule, role, !rule.enabled))}
                  className={`mt-0.5 w-9 h-5 rounded-full p-0.5 shrink-0 transition-colors ${rule.enabled ? 'bg-emerald-600' : 'bg-slate-300'}`}
                >
                  <span className={`block w-4 h-4 rounded-full bg-white transition-transform ${rule.enabled ? 'translate-x-4' : ''}`} />
                </button>
                <div className="min-w-0 flex-1 text-xs text-slate-600 space-y-1">
                  <p className="text-sm font-semibold text-[#142A48]">{rule.name}</p>
                  <p>
                    <strong className="font-medium">When:</strong> {getAutomationTriggerMeta(rule.trigger).label} ·{' '}
                    {summarizeAutomationConditions(rule.conditions, rule.trigger)}
                  </p>
                  <p>
                    <strong className="font-medium">Then:</strong> {rule.actions.map(summarizeAutomationAction).join(', ')}
                  </p>
                  <p className="text-slate-500">
                    {rule.runCount > 0
                      ? `Applied ${rule.runCount} time${rule.runCount === 1 ? '' : 's'}, last ${formatDateTime(rule.lastRunAtIso, company.timezone)}`
                      : 'Not applied yet'}
                  </p>
                </div>
                <button type="button" aria-label={`Edit ${rule.name}`} className="p-2 text-slate-500 hover:text-[#142A48]" onClick={() => setDraft(rule)}>
                  <Pencil className="w-4 h-4" />
                </button>
                <button type="button" aria-label={`Delete ${rule.name}`} className="p-2 text-slate-500 hover:text-red-700" onClick={() => handleDelete(rule)}>
                  <Trash2 className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="font-display text-base font-semibold text-[#142A48] mb-3">Ready-made rules</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {templates.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => newRule(t)}
              className="text-left bg-white border border-slate-200 rounded-xl p-4 hover:border-[#142A48]"
            >
              <span className="flex items-center gap-1.5 text-sm font-semibold text-[#142A48]">
                <Zap className="w-3.5 h-3.5 shrink-0" />
                {t.name}
              </span>
              <span className="block text-xs text-slate-600 mt-1.5">{t.description}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-xl">
        <h2 className="font-display text-base font-semibold text-[#142A48] px-5 py-4 border-b border-slate-200">Recent activity</h2>
        {logs.length === 0 ? (
          <p className="px-5 py-6 text-sm text-slate-500">Nothing has run yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500">
                <tr>
                  {['Time', 'Rule', 'Lead', 'Result', 'Details'].map((h) => (
                    <th key={h} className="px-5 py-2.5 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.map((log) => (
                  <tr key={log.id} className="align-top">
                    <td className="px-5 py-2.5 whitespace-nowrap text-slate-500">{formatDateTime(log.createdAt, company.timezone)}</td>
                    <td className="px-5 py-2.5">{log.ruleName}</td>
                    <td className="px-5 py-2.5">
                      {leadNames.has(log.leadId) ? (
                        <button type="button" className="text-left text-[#142A48] font-medium underline" onClick={() => onInspectLead(log.leadId)}>
                          {leadNames.get(log.leadId)}
                        </button>
                      ) : (
                        <span className="text-slate-500">Not in current list</span>
                      )}
                    </td>
                    <td className={`px-5 py-2.5 font-semibold ${LOG_STATUS[log.status].className}`}>{LOG_STATUS[log.status].label}</td>
                    <td className="px-5 py-2.5 text-slate-600">{[log.actionsSummary, log.skipReason].filter(Boolean).join(' · ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {draft && (
        <RuleEditor
          initial={draft}
          stages={stages}
          members={members.filter((m) => m.status === 'active' && m.uid)}
          teams={teams}
          onClose={() => setDraft(null)}
          onSave={async (next) => {
            await saveAutomationRule(company.id, role, currentUserName, next);
            setDraft(null);
            setMessage({ text: `Rule "${next.name.trim()}" saved.`, error: false });
          }}
        />
      )}
    </div>
  );
}

interface RuleEditorProps {
  initial: AutomationRuleDraft;
  stages: string[];
  members: CompanyMember[];
  teams: EmployeeTeam[];
  onClose: () => void;
  onSave: (draft: AutomationRuleDraft) => Promise<void>;
}

function RuleEditor({ initial, stages, members, teams, onClose, onSave }: RuleEditorProps) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const { trigger, conditions, actions } = draft;

  const setCondition = (patch: Partial<AutomationConditions>) =>
    setDraft((d) => ({ ...d, conditions: { ...d.conditions, ...patch } }));
  const setAction = (index: number, patch: Partial<AutomationAction>) =>
    setDraft((d) => ({ ...d, actions: d.actions.map((a, i) => (i === index ? { ...a, ...patch } : a)) }));

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onSave(draft);
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const stageOptions = (current: string) => (current && !stages.includes(current) ? [current, ...stages] : stages);

  const memberSelect = (a: AutomationAction, index: number, label: string) => (
    <Field label={label}>
      <select
        className={FIELD}
        value={a.targetUid}
        onChange={(e) =>
          setAction(index, {
            targetUid: e.target.value,
            targetName: members.find((m) => m.uid === e.target.value)?.displayName || '',
          })
        }
      >
        <option value="">Choose a teammate</option>
        {a.targetUid && !members.some((m) => m.uid === a.targetUid) && (
          <option value={a.targetUid}>{a.targetName || 'Former teammate'} (inactive)</option>
        )}
        {members.map((m) => (
          <option key={m.uid} value={m.uid}>{m.displayName}</option>
        ))}
      </select>
    </Field>
  );

  const prioritySelect = (a: AutomationAction, index: number) => (
    <Field label="Priority">
      <select className={FIELD} value={a.priority} onChange={(e) => setAction(index, { priority: e.target.value as FollowUpPriority })}>
        <option value="high">High</option>
        <option value="medium">Medium</option>
        <option value="low">Low</option>
      </select>
    </Field>
  );

  const noteInput = (a: AutomationAction, index: number, label: string) => (
    <div className="sm:col-span-2">
      <Field label={label}>
        <textarea className={FIELD} rows={2} maxLength={400} value={a.noteTemplate} onChange={(e) => setAction(index, { noteTemplate: e.target.value })} />
      </Field>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="rule-editor-title"
        onSubmit={handleSubmit}
        className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 max-h-[92vh] overflow-y-auto shadow-xl space-y-5"
      >
        <div className="flex items-center justify-between pb-4 border-b border-slate-200">
          <h3 id="rule-editor-title" className="font-display text-lg font-semibold text-[#142A48]">
            {initial.id ? 'Edit rule' : 'New rule'}
          </h3>
          <button type="button" aria-label="Close" onClick={onClose} className="p-1.5 text-slate-500 hover:text-slate-800">
            <X className="w-4 h-4" />
          </button>
        </div>

        <Field label="Rule name">
          <input className={FIELD} required minLength={2} maxLength={100} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-[#142A48] mb-2">When</legend>
          <Field label="Event">
            <select className={FIELD} value={trigger} onChange={(e) => setDraft({ ...draft, trigger: e.target.value as AutomationTriggerType })}>
              {AUTOMATION_TRIGGERS.map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </select>
          </Field>
          <p className="text-xs text-slate-500">{getAutomationTriggerMeta(trigger).description}</p>
          <div className="grid sm:grid-cols-2 gap-3">
            {trigger === 'lead_stale' && (
              <Field label="Days without an update">
                <input type="number" min={1} max={180} required className={FIELD} value={conditions.staleDays || ''} onChange={(e) => setCondition({ staleDays: Number(e.target.value) })} />
              </Field>
            )}
            {trigger === 'followup_overdue' && (
              <Field label="Hours overdue">
                <input type="number" min={1} max={720} required className={FIELD} value={conditions.overdueHours || ''} onChange={(e) => setCondition({ overdueHours: Number(e.target.value) })} />
              </Field>
            )}
            <Field label="Source">
              <select className={FIELD} value={conditions.source} onChange={(e) => setCondition({ source: e.target.value as 'any' | LeadSource })}>
                <option value="any">Any source</option>
                {LEAD_SOURCES.map((s) => <option key={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="Temperature">
              <select className={FIELD} value={conditions.temperature} onChange={(e) => setCondition({ temperature: e.target.value as 'any' | LeadTemperature })}>
                <option value="any">Any temperature</option>
                {LEAD_TEMPERATURES.map((t) => <option key={t} value={t}>{LEAD_TEMPERATURE_META[t].label}</option>)}
              </select>
            </Field>
            <Field label="Stage">
              <select className={FIELD} value={conditions.stage} onChange={(e) => setCondition({ stage: e.target.value })}>
                <option value="">Any stage</option>
                {stageOptions(conditions.stage).map((s) => <option key={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="City contains">
              <input className={FIELD} maxLength={80} value={conditions.city} onChange={(e) => setCondition({ city: e.target.value })} />
            </Field>
            <Field label="Minimum deal value">
              <input type="number" min={0} max={1000000000} className={FIELD} value={conditions.minDealValue || ''} placeholder="0" onChange={(e) => setCondition({ minDealValue: Number(e.target.value) })} />
            </Field>
            <label className="flex items-center gap-2 text-sm text-slate-700 sm:mt-6">
              <input type="checkbox" checked={conditions.onlyUnassigned} onChange={(e) => setCondition({ onlyUnassigned: e.target.checked })} />
              Only leads without an owner
            </label>
          </div>
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-sm font-semibold text-[#142A48] mb-2">Then</legend>
          {actions.map((a, i) => (
            <div key={i} className="border border-slate-200 rounded-lg p-4 grid sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2 flex items-end gap-2">
                <div className="flex-1">
                  <Field label={`Action ${i + 1}`}>
                    <select className={FIELD} value={a.type} onChange={(e) => setAction(i, createDefaultAutomationAction(e.target.value as AutomationActionType))}>
                      {VALID_AUTOMATION_ACTIONS.map((t) => <option key={t} value={t}>{AUTOMATION_ACTION_META[t].label}</option>)}
                    </select>
                  </Field>
                </div>
                {actions.length > 1 && (
                  <button type="button" aria-label={`Remove action ${i + 1}`} className="p-2.5 text-slate-500 hover:text-red-700" onClick={() => setDraft({ ...draft, actions: actions.filter((_, j) => j !== i) })}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
              <p className="sm:col-span-2 text-xs text-slate-500">{AUTOMATION_ACTION_META[a.type].description}</p>

              {a.type === 'assign_round_robin' && (
                <Field label="Team">
                  <select className={FIELD} value={a.teamId} onChange={(e) => setAction(i, { teamId: e.target.value })}>
                    <option value="">Everyone</option>
                    {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </Field>
              )}
              {a.type === 'assign_specific' && memberSelect(a, i, 'Teammate')}
              {a.type === 'set_temperature' && (
                <Field label="Temperature">
                  <select className={FIELD} value={a.temperature} onChange={(e) => setAction(i, { temperature: e.target.value as LeadTemperature })}>
                    {LEAD_TEMPERATURES.map((t) => <option key={t} value={t}>{LEAD_TEMPERATURE_META[t].label}</option>)}
                  </select>
                </Field>
              )}
              {a.type === 'move_stage' && (
                <Field label="Stage">
                  <select className={FIELD} value={a.stage} onChange={(e) => setAction(i, { stage: e.target.value })}>
                    <option value="">Choose a stage</option>
                    {stageOptions(a.stage).map((s) => <option key={s}>{s}</option>)}
                  </select>
                </Field>
              )}
              {a.type === 'create_followup' && (
                <>
                  <Field label="Type">
                    <select className={FIELD} value={a.followUpType} onChange={(e) => setAction(i, { followUpType: e.target.value as FollowUpType })}>
                      {PRIMARY_FOLLOW_UP_TYPES.map((t) => <option key={t} value={t}>{getFollowUpTypeLabel(t)}</option>)}
                    </select>
                  </Field>
                  <Field label="Due after (hours)">
                    <input type="number" min={0} max={720} required className={FIELD} value={a.delayHours} onChange={(e) => setAction(i, { delayHours: Number(e.target.value) })} />
                  </Field>
                  {prioritySelect(a, i)}
                  {noteInput(a, i, 'Task note')}
                </>
              )}
              {a.type === 'send_notification' && (
                <>
                  <Field label="Send to">
                    <select className={FIELD} value={a.recipientMode} onChange={(e) => setAction(i, { recipientMode: e.target.value as AutomationRecipientMode })}>
                      {(Object.keys(AUTOMATION_RECIPIENT_LABELS) as AutomationRecipientMode[]).map((m) => (
                        <option key={m} value={m}>{AUTOMATION_RECIPIENT_LABELS[m]}</option>
                      ))}
                    </select>
                  </Field>
                  {prioritySelect(a, i)}
                  {a.recipientMode === 'specific_member' && memberSelect(a, i, 'Teammate')}
                  <div className="sm:col-span-2">
                    <Field label="Title">
                      <input className={FIELD} maxLength={140} value={a.titleTemplate} onChange={(e) => setAction(i, { titleTemplate: e.target.value })} />
                    </Field>
                  </div>
                  {noteInput(a, i, 'Message')}
                </>
              )}
              {a.type === 'add_note' && noteInput(a, i, 'Note')}
            </div>
          ))}
          {actions.length < MAX_AUTOMATION_ACTIONS_PER_RULE && (
            <button type="button" className={PLAIN_BUTTON} onClick={() => setDraft({ ...draft, actions: [...actions, createDefaultAutomationAction()] })}>
              <Plus className="w-3.5 h-3.5" />
              Add action
            </button>
          )}
          <p className="text-xs text-slate-500">
            Text can include {AUTOMATION_TEMPLATE_VARIABLES.map((v) => v.token).join(', ')}.
          </p>
        </fieldset>

        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2 pt-4 border-t border-slate-200">
          <button type="button" className={PLAIN_BUTTON} onClick={onClose}>Cancel</button>
          <button type="submit" className={PRIMARY_BUTTON} disabled={saving}>{saving ? 'Saving…' : 'Save rule'}</button>
        </div>
      </form>
    </div>
  );
}
