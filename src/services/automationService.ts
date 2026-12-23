/** Browser side of CRM automation: managing rules and reading the run history. Rules run on the server. */
import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Unsubscribe,
} from '../lib/db/firestore';
import { apiPost } from '../lib/db/api';
import { auth, db } from '../lib/firebase';
import {
  sanitizeAutomationAction,
  sanitizeAutomationConditions,
  validateAutomationRuleInput,
} from '../lib/automationEngine';
import { clampString, generateDocId } from '../lib/validation';
import { logCompanyAudit } from './crmService';
import type { AutomationLog, AutomationRule, TenantRole } from '../types/crm';

export type AutomationRuleDraft = Pick<
  AutomationRule,
  'name' | 'description' | 'enabled' | 'trigger' | 'conditions' | 'actions'
> & { id?: string };

const RULES = 'automation_rules';

export function subscribeAutomationRules(
  companyId: string,
  onData: (rules: AutomationRule[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const q = query(collection(db, 'companies', companyId, RULES), orderBy('createdAt', 'desc'));
  return onSnapshot(q, (snap) => onData(snap.docs.map((d) => d.data() as AutomationRule)), onError);
}

export function subscribeAutomationLogs(
  companyId: string,
  onData: (logs: AutomationLog[]) => void,
  onError: (err: Error) => void
): Unsubscribe {
  const q = query(collection(db, 'companies', companyId, 'automation_logs'), orderBy('createdAt', 'desc'), limit(100));
  return onSnapshot(q, (snap) => onData(snap.docs.map((d) => d.data() as AutomationLog)), onError);
}

/** The audit log accepts entries from Client Admins only. */
async function audit(companyId: string, role: TenantRole, action: string, targetId: string, summary: string): Promise<void> {
  if (role !== 'client_admin') return;
  await logCompanyAudit({ companyId, action, targetType: 'automation', targetId, summary }).catch((err) =>
    console.warn('Automation audit entry was not saved:', err)
  );
}

export async function saveAutomationRule(
  companyId: string,
  role: TenantRole,
  actorName: string,
  draft: AutomationRuleDraft
): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('Authentication required.');
  const fields = {
    name: clampString(draft.name, 100),
    description: clampString(draft.description, 300),
    enabled: draft.enabled,
    trigger: draft.trigger,
    conditions: sanitizeAutomationConditions(draft.conditions),
    actions: draft.actions.map(sanitizeAutomationAction),
  };
  const problem = validateAutomationRuleInput(fields);
  if (problem) throw new Error(problem);

  const id = draft.id || generateDocId('auto');
  const ref = doc(db, 'companies', companyId, RULES, id);
  if (draft.id) {
    await updateDoc(ref, { ...fields, updatedAt: serverTimestamp() });
  } else {
    await setDoc(ref, {
      id,
      companyId,
      ...fields,
      runCount: 0,
      lastRunAtIso: '',
      lastRunSummary: '',
      createdByUid: user.uid,
      createdByName: clampString(actorName, 100),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
  await audit(companyId, role, draft.id ? 'AUTOMATION_RULE_UPDATED' : 'AUTOMATION_RULE_CREATED', id, `Rule "${fields.name}" saved.`);
}

export async function setAutomationRuleEnabled(rule: AutomationRule, role: TenantRole, enabled: boolean): Promise<void> {
  await updateDoc(doc(db, 'companies', rule.companyId, RULES, rule.id), { enabled, updatedAt: serverTimestamp() });
  await audit(rule.companyId, role, enabled ? 'AUTOMATION_RULE_ENABLED' : 'AUTOMATION_RULE_PAUSED', rule.id, `Rule "${rule.name}" ${enabled ? 'turned on' : 'paused'}.`);
}

export async function deleteAutomationRule(rule: AutomationRule, role: TenantRole): Promise<void> {
  await deleteDoc(doc(db, 'companies', rule.companyId, RULES, rule.id));
  await audit(rule.companyId, role, 'AUTOMATION_RULE_DELETED', rule.id, `Rule "${rule.name}" deleted.`);
}

export function runAutomationScan(companyId: string) {
  return apiPost<{ rules: number; matched: number; applied: number; skipped: number; failed: number }>(
    '/api/automation/scan',
    { companyId }
  );
}
