/**
 * Runs the CRM automation rules on the server.
 *
 * Events: every lead write through /api/db/commit (manual entry, edits, bulk imports, synced ad and
 * website leads) adds a row to `automation_jobs` in the same PostgreSQL transaction, so an event is
 * never lost. A worker picks the rows up a few seconds later, once the browser has finished saving
 * its own follow-up and alert for that lead.
 * Scans: stale leads and overdue follow-ups are checked on a timer.
 *
 * Each rule run is one atomic commit whose log document may exist only once, so retries, restarts
 * and several server processes cannot apply a rule twice. Writes made here do not queue new
 * events, so rules cannot trigger each other in a loop.
 */
import crypto from 'node:crypto';
import {
  findOverdueFollowUpCandidates,
  findStaleLeadCandidates,
  getLeadLastActivityMs,
  matchesAutomationConditions,
  planAutomationRun,
} from '../src/lib/automationEngine.ts';
import { UNASSIGNED_UID } from '../src/lib/validation.ts';
import type { AutomationRule, AutomationTriggerType, Company, CompanyMember, FollowUp, Lead } from '../src/types/crm.ts';
import { dataRules } from './db/dataRules.ts';
import { db, type Sql } from './db/pg.ts';
import { commitWrites, getDocument, runQuery, StoreError, type DocumentChange, type Precondition, type WriteOp } from './db/store.ts';

const AUTHOR = 'automation';
const EVENT_DELAY_MS = 4_000;
const POLL_MS = 15_000;
const SCAN_MS = 15 * 60_000;
const MAX_ATTEMPTS = 5;
const MAX_PER_RULE_PER_SCAN = 200;
const LOG_RETENTION_DAYS = 90;
const RECENT_MS = 10 * 60_000;

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
const hash = (...parts: string[]) => crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 40);

// ---------------------------------------------------------------------------
// Event capture (inside the commit transaction)
// ---------------------------------------------------------------------------

function triggersFor(before: Record<string, unknown> | null, after: Record<string, unknown>, nowMs: number): AutomationTriggerType[] {
  if (after.status !== 'open' || after.isArchived === true) return [];
  const temp = (d: Record<string, unknown>) => d.lead_temperature ?? d.temperature ?? 'unclassified';
  const owned = Boolean(after.assignedToUid) && after.assignedToUid !== UNASSIGNED_UID;
  if (!before) {
    // A restored old lead is not a new enquiry.
    if (!(after.createdAt instanceof Date) || Math.abs(nowMs - after.createdAt.getTime()) > RECENT_MS) return [];
    const out: AutomationTriggerType[] = ['lead_created'];
    if (owned) out.push('lead_assigned');
    if (temp(after) !== 'unclassified') out.push('temperature_changed');
    return out;
  }
  const out: AutomationTriggerType[] = [];
  if (owned && before.assignedToUid !== after.assignedToUid) out.push('lead_assigned');
  if (before.stage !== after.stage) out.push('stage_changed');
  if (temp(before) !== temp(after)) out.push('temperature_changed');
  return out;
}

export async function enqueueLeadEvents(tx: Sql, changes: DocumentChange[]): Promise<void> {
  const rulesByCompany = new Map<string, Set<string>>();
  for (const { path, before, after } of changes) {
    const m = /^companies\/([^/]+)\/leads\/([^/]+)$/.exec(path);
    if (!m || !after) continue;
    const [, companyId, leadId] = m;
    let wanted = triggersFor(before, after, Date.now());
    if (wanted.length === 0) continue;
    let enabled = rulesByCompany.get(companyId);
    if (!enabled) {
      const { rows } = await tx.query<{ trigger: string }>(
        `SELECT DISTINCT data->>'trigger' AS trigger FROM documents WHERE parent = $1 AND data->'enabled' = 'true'::jsonb`,
        [`companies/${companyId}/automation_rules`]
      );
      enabled = new Set(rows.map((r) => r.trigger));
      rulesByCompany.set(companyId, enabled);
    }
    wanted = wanted.filter((t) => enabled.has(t));
    if (wanted.length === 0) continue;
    await tx.query(
      `INSERT INTO automation_jobs (id, company_id, lead_id, triggers, run_at)
       VALUES ($1, $2, $3, $4::jsonb, now() + $5 * interval '1 millisecond')`,
      [newId('job'), companyId, leadId, JSON.stringify(wanted), EVENT_DELAY_MS]
    );
  }
}

// ---------------------------------------------------------------------------
// Applying one rule to one lead
// ---------------------------------------------------------------------------

type RunResult = 'success' | 'skipped' | 'none';

async function loadCompany(companyId: string): Promise<Company | null> {
  const company = (await getDocument(`companies/${companyId}`)).data as unknown as Company | null;
  if (!company || company.status !== 'active') return null;
  return company.subscriptionStatus === 'suspended' || company.subscriptionStatus === 'expired' ? null : company;
}

async function list<T>(parent: string, filters: Record<string, unknown> = {}): Promise<T[]> {
  const rows = await runQuery({
    parent,
    filters: Object.entries(filters).map(([field, value]) => ({ field, op: '==' as const, value })),
  });
  return rows.map((r) => r.data as T);
}

/** Server writes skip the access policy but must still satisfy the field validators. */
async function requireValid(path: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null): Promise<boolean> {
  const problem = dataRules().check(path, before, after);
  if (problem) throw new StoreError('invalid-argument', `Automation produced invalid data for ${path}: ${problem}`);
  return true;
}

function logWrite(base: string, id: string, rule: AutomationRule, leadId: string, status: string, done: string, skipped: string, now: Date): WriteOp {
  return {
    type: 'set',
    path: `${base}/automation_logs/${id}`,
    data: {
      id, companyId: rule.companyId, ruleId: rule.id, ruleName: rule.name, trigger: rule.trigger, leadId, status,
      actionsSummary: done.slice(0, 400), skipReason: skipped.slice(0, 240), createdAt: now,
    },
  };
}

async function applyRule(company: Company, ruleId: string, leadId: string, logId: string): Promise<RunResult> {
  const base = `companies/${company.id}`;
  for (let attempt = 1; ; attempt += 1) {
    const [ruleDoc, leadDoc, logDoc] = await Promise.all([
      getDocument(`${base}/automation_rules/${ruleId}`),
      getDocument(`${base}/leads/${leadId}`),
      getDocument(`${base}/automation_logs/${logId}`),
    ]);
    if (!ruleDoc.data || !leadDoc.data || logDoc.exists) return 'none';
    const rule = ruleDoc.data as unknown as AutomationRule;
    const lead = leadDoc.data as unknown as Lead;
    if (!matchesAutomationConditions(rule, lead)) return 'none';

    const now = new Date();
    const teamIds = [...new Set(rule.actions.filter((a) => a.type === 'assign_round_robin').map((a) => a.teamId))];
    const cursorPath = (teamId: string) => `${base}/automation_state/rr_${teamId || 'all'}`;
    const [members, followUps, leadAlerts, cursorDocs] = await Promise.all([
      list<CompanyMember>(`${base}/members`),
      list<FollowUp>(`${base}/followups`, { leadId, status: 'pending' }),
      list<Record<string, unknown>>(`${base}/notifications`, { leadId }),
      Promise.all(teamIds.map((t) => getDocument(cursorPath(t)))),
    ]);
    const isPersonEvent = rule.trigger === 'lead_created' || rule.trigger === 'lead_assigned' || rule.trigger === 'temperature_changed';
    const plan = planAutomationRun({
      rule, lead, company, members, followUps, now,
      cursors: new Map(teamIds.map((t, i) => [t, String(cursorDocs[i].data?.lastAssignedUid || '')])),
      alreadyAlertedUids: new Set(
        isPersonEvent
          ? leadAlerts
              .filter((n) => n.createdByUid !== AUTHOR && n.createdAt instanceof Date && now.getTime() - n.createdAt.getTime() < RECENT_MS)
              .map((n) => String(n.recipientUid))
          : []
      ),
    });

    const did = plan.applied.length > 0;
    const writes: WriteOp[] = [
      logWrite(base, logId, rule, leadId, did ? 'success' : 'skipped', plan.applied.join('; '), plan.skipped.join(' '), now),
    ];
    const preconditions: Precondition[] = [
      { path: logDoc.path, version: 0 },
      { path: leadDoc.path, version: leadDoc.version },
      { path: ruleDoc.path, version: ruleDoc.version },
    ];
    const stamp = { createdByUid: AUTHOR, createdAt: now, updatedAt: now };
    const owner = plan.lead.assignedToUid || UNASSIGNED_UID;

    if (Object.keys(plan.leadPatch).length > 0) {
      writes.push({ type: 'update', path: leadDoc.path, data: { ...plan.leadPatch, updatedAt: now } });
    }
    if (plan.newFollowUp) {
      const id = newId('fu');
      writes.push({
        type: 'set',
        path: `${base}/followups/${id}`,
        data: {
          id, companyId: company.id, leadId, leadName: lead.fullName, assignedToUid: owner, assignedToName: plan.lead.assignedToName,
          ...plan.newFollowUp, status: 'pending', dedupeKey: `rule_${logId}`, autoGenerated: true,
          leadTemperature: plan.lead.lead_temperature || plan.lead.temperature, completedAt: '', cancelledReason: '', ...stamp,
        },
      });
    }
    if (plan.movedFollowUp) {
      const { id, ...fields } = plan.movedFollowUp;
      writes.push({ type: 'update', path: `${base}/followups/${id}`, data: { ...fields, updatedAt: now } });
    }
    for (const id of plan.cancelledFollowUpIds) {
      writes.push({
        type: 'update',
        path: `${base}/followups/${id}`,
        data: { status: 'cancelled', cancelledReason: 'Automatically closed because the lead was closed.', updatedAt: now },
      });
    }
    for (const alert of plan.alerts) {
      const id = newId('ntf');
      writes.push({
        type: 'set',
        path: `${base}/notifications/${id}`,
        data: {
          id, companyId: company.id, ...alert, leadId, leadName: lead.fullName, followUpId: '', isRead: false, readAt: '',
          dedupeKey: `rule_${logId}`, ...stamp,
        },
      });
    }
    const timeline = plan.notes.map((summary) => ({ channel: 'note', summary }));
    if (did) timeline.push({ channel: 'activity', summary: `${plan.applied.join('; ')}.` });
    for (const entry of timeline) {
      const id = newId('act');
      writes.push({
        type: 'set',
        path: `${base}/interactions/${id}`,
        data: {
          id, companyId: company.id, leadId, leadAssigneeUid: owner, ...entry,
          outcome: `Automation: ${rule.name}`.slice(0, 120), authorUid: AUTHOR, authorName: 'Automation', createdAt: now,
        },
      });
    }
    for (const [teamId, uid] of plan.cursors) {
      const cursor = cursorDocs[teamIds.indexOf(teamId)];
      preconditions.push({ path: cursor.path, version: cursor.version });
      writes.push({ type: 'set', path: cursor.path, data: { companyId: company.id, lastAssignedUid: uid, updatedAt: now } });
    }
    if (did) {
      writes.push({
        type: 'update',
        path: ruleDoc.path,
        data: { runCount: (rule.runCount || 0) + 1, lastRunAtIso: now.toISOString(), lastRunSummary: plan.applied.join('; ').slice(0, 240) },
      });
    }

    try {
      await commitWrites(writes, preconditions, requireValid);
      return did ? 'success' : 'skipped';
    } catch (err) {
      // Someone changed the lead or the rule meanwhile: decide again from the current data.
      if (!(err instanceof StoreError) || err.code !== 'aborted' || attempt >= 5) throw err;
    }
  }
}

async function recordFailure(rule: AutomationRule, leadId: string, logId: string, err: unknown): Promise<void> {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[automation] rule ${rule.id} failed for lead ${leadId}:`, message);
  const op = logWrite(`companies/${rule.companyId}`, logId, rule, leadId, 'failed', '', message, new Date());
  await commitWrites([op], [{ path: op.path, version: 0 }]).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Event worker
// ---------------------------------------------------------------------------

interface JobRow {
  id: string;
  company_id: string;
  lead_id: string;
  triggers: AutomationTriggerType[];
  attempts: number;
}

async function runJob(job: JobRow): Promise<void> {
  const company = await loadCompany(job.company_id);
  if (company) {
    const rules = (await list<AutomationRule>(`companies/${job.company_id}/automation_rules`, { enabled: true }))
      .filter((r) => job.triggers.includes(r.trigger))
      // Oldest rule first, so the order is predictable.
      .sort((a, b) => Number(a.createdAt) - Number(b.createdAt));
    let failure: unknown = null;
    for (const rule of rules) {
      const logId = `job_${hash(job.id, rule.id)}`;
      try {
        await applyRule(company, rule.id, job.lead_id, logId);
      } catch (err) {
        if (job.attempts >= MAX_ATTEMPTS) await recordFailure(rule, job.lead_id, logId, err);
        else failure = err;
      }
    }
    if (failure) throw failure; // Rules that already ran are skipped on the retry (their log exists).
  }
  await db().query('DELETE FROM automation_jobs WHERE id = $1', [job.id]);
}

/** Runs every job that is due. Safe to call from several processes at once. */
export async function runDueJobs(): Promise<number> {
  for (let done = 0; ; done += 1) {
    // Claiming moves run_at forward: if this process dies, the job becomes due again.
    const { rows } = await db().query<JobRow>(
      `UPDATE automation_jobs SET attempts = attempts + 1, run_at = now() + interval '2 minutes'
       WHERE id = (SELECT id FROM automation_jobs WHERE run_at <= now() ORDER BY run_at, created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id, company_id, lead_id, triggers, attempts`
    );
    if (!rows[0]) return done;
    try {
      await runJob(rows[0]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[automation] job ${rows[0].id} attempt ${rows[0].attempts}:`, message);
      if (rows[0].attempts >= MAX_ATTEMPTS) await db().query('DELETE FROM automation_jobs WHERE id = $1', [rows[0].id]);
      else await db().query('UPDATE automation_jobs SET last_error = $2 WHERE id = $1', [rows[0].id, message.slice(0, 500)]);
    }
  }
}

// ---------------------------------------------------------------------------
// Timed scans
// ---------------------------------------------------------------------------

export interface ScanResult {
  rules: number;
  matched: number;
  applied: number;
  skipped: number;
  failed: number;
}

const activeScans = new Map<string, Promise<ScanResult>>();

/** Runs the stale-lead and overdue-follow-up rules of one company. */
export function scanCompany(companyId: string): Promise<ScanResult> {
  const running = activeScans.get(companyId);
  if (running) return running;
  const scan = doScan(companyId).finally(() => activeScans.delete(companyId));
  activeScans.set(companyId, scan);
  return scan;
}

async function doScan(companyId: string): Promise<ScanResult> {
  const result: ScanResult = { rules: 0, matched: 0, applied: 0, skipped: 0, failed: 0 };
  const company = await loadCompany(companyId);
  if (!company) return result;
  const base = `companies/${companyId}`;
  const rules = (await list<AutomationRule>(`${base}/automation_rules`, { enabled: true })).filter(
    (r) => r.trigger === 'lead_stale' || r.trigger === 'followup_overdue'
  );
  result.rules = rules.length;
  if (rules.length === 0) return result;

  const timezone = company.timezone || undefined;
  for (const rule of rules) {
    const leads = await list<Lead>(`${base}/leads`, { status: 'open' });
    // The log id names the episode (last activity, or this due date), so each is handled once.
    const candidates =
      rule.trigger === 'lead_stale'
        ? findStaleLeadCandidates({ rule, leads, timezone }).map((lead) => ({
            leadId: lead.id,
            logId: `scan_${hash(rule.id, lead.id, String(getLeadLastActivityMs(lead, timezone || 'Asia/Kolkata')))}`,
          }))
        : findOverdueFollowUpCandidates({
            rule, leads, timezone, followUps: await list<FollowUp>(`${base}/followups`, { status: 'pending' }),
          }).map(({ lead, followUp }) => ({ leadId: lead.id, logId: `scan_${hash(rule.id, followUp.id, followUp.dueAt)}` }));

    const { rows } = await db().query<{ path: string }>('SELECT path FROM documents WHERE path = ANY($1::text[])', [
      candidates.map((c) => `${base}/automation_logs/${c.logId}`),
    ]);
    const handled = new Set(rows.map((r) => r.path));
    const todo = candidates.filter((c) => !handled.has(`${base}/automation_logs/${c.logId}`)).slice(0, MAX_PER_RULE_PER_SCAN);
    result.matched += todo.length;
    for (const { leadId, logId } of todo) {
      try {
        const outcome = await applyRule(company, rule.id, leadId, logId);
        if (outcome === 'success') result.applied += 1;
        else result.skipped += 1;
      } catch (err) {
        result.failed += 1;
        await recordFailure(rule, leadId, logId, err);
      }
    }
  }
  return result;
}

async function scanAllCompanies(): Promise<void> {
  const { rows } = await db().query<{ parent: string }>(
    `SELECT DISTINCT parent FROM documents
     WHERE collection_id = 'automation_rules' AND data->'enabled' = 'true'::jsonb
       AND data->>'trigger' IN ('lead_stale', 'followup_overdue')`
  );
  for (const { parent } of rows) {
    await scanCompany(parent.split('/')[1]).catch((err) => console.error(`[automation] scan of ${parent} failed:`, err));
  }
  await db().query(
    `DELETE FROM documents WHERE collection_id = 'automation_logs' AND updated_at < now() - $1 * interval '1 day'`,
    [LOG_RETENTION_DAYS]
  );
}

// ---------------------------------------------------------------------------
// Timers
// ---------------------------------------------------------------------------

let started = false;
let working = false;
let wakeTimer: ReturnType<typeof setTimeout> | null = null;

async function tick(): Promise<void> {
  if (working) return;
  working = true;
  try {
    await runDueJobs();
  } catch (err) {
    console.error('[automation] worker error:', err instanceof Error ? err.message : err);
  } finally {
    working = false;
  }
}

/** Called after a commit so its events run as soon as they are due, not at the next poll. */
export function wakeAutomationWorker(): void {
  if (!started || wakeTimer) return;
  wakeTimer = setTimeout(() => {
    wakeTimer = null;
    void tick();
  }, EVENT_DELAY_MS + 200);
  wakeTimer.unref();
}

export function startAutomation(): void {
  if (started) return;
  started = true;
  const scan = () => void scanAllCompanies().catch((err) => console.error('[automation] scan error:', err));
  setInterval(() => void tick(), POLL_MS).unref();
  setInterval(scan, SCAN_MS).unref();
  setTimeout(scan, 20_000).unref();
}
