import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAutomationAction as action, createDefaultAutomationConditions as conditions } from '../src/lib/automationEngine.ts';
import { runDueJobs } from './automation.ts';
import { exportSnapshot, importSnapshot } from './db/backup.ts';
import { dataRules } from './db/dataRules.ts';
import { closeDatabase, connectDatabase, db, type Database } from './db/pg.ts';
import { commitWrites, getDocument, runQuery } from './db/store.ts';
import { adoptExistingWebsiteForms, IntegrationStore, loadFallbackEncryptionKey } from './integrationStore.ts';
import { databaseLeadSink } from './leadCapture.ts';
import { GoogleAdsLeadEngine, RoundRobinCoordinator, WebsiteLeadCaptureEngine, websiteLeadCaptureEngine } from './leadIngestion.ts';
import { MetaLeadAdsEngine, setFallbackEncryptionKey, signMetaWebhookBody, type LeadFetcherFn } from './metaLeadAds.ts';

const BASE = 'companies/acme';
const SECRET = 'app-secret';
type Row = Record<string, any>;
let sequence = 0;

const put = (path: string, data: Row) => commitWrites([{ type: 'set', path, data }]);
const all = async (col: string): Promise<Row[]> => (await runQuery({ parent: `${BASE}/${col}` })).map((d) => d.data!);
const member = (uid: string, role = 'sales_executive', extra: Row = {}) =>
  put(`${BASE}/members/${uid}`, { id: uid, companyId: 'acme', uid, email: `${uid}@x.co`, displayName: `Name ${uid}`, role, status: 'active', teamId: '', ...extra });

/** A server process of its own: separate memory, same database. */
async function startProcess() {
  await loadFallbackEncryptionKey();
  const coordinator = new RoundRobinCoordinator();
  const meta = new MetaLeadAdsEngine();
  const google = new GoogleAdsLeadEngine(coordinator);
  const web = new WebsiteLeadCaptureEngine({ coordinator });
  for (const engine of [meta, google, web]) engine.leadSink = databaseLeadSink;
  const store = new IntegrationStore({ meta_ads: meta, google_ads: google, website_capture: web });
  await store.refresh();
  return { meta, google, web, store };
}

const googleLead = (key: string, extra: Row = {}, columns: Row = {}) => ({
  lead_id: `g${(sequence += 1)}`, google_key: key, form_id: 11, campaign_id: 22,
  user_column_data: Object.entries({ FULL_NAME: 'Asha Rao', PHONE_NUMBER: '9876543210', EMAIL: 'asha@example.in', CITY: 'Pune', ...columns })
    .map(([column_id, string_value]) => ({ column_id, string_value })),
  ...extra,
});
const enquiry = (formToken: string, payload: Row) => ({ formToken, clientIp: '1.1.1.1', payload: { name: 'Kiran Shah', phone: '9822011223', ...payload } });

function metaDelivery(...ids: string[]) {
  const rawBody = JSON.stringify({ object: 'page', entry: [{ id: '1001', changes: ids.map((id) => ({ field: 'leadgen', value: { leadgen_id: id, page_id: '1001', form_id: '5' } })) }] });
  const leadFetcher: LeadFetcherFn = async ({ leadgenId }) => ({
    ok: true, transient: false, errorCode: '', errorMessage: '',
    lead: { id: leadgenId, platform: 'ig', campaign_name: 'Diwali', field_data: [{ name: 'full_name', values: [`Lead ${leadgenId}`] }, { name: 'phone_number', values: [`98111${leadgenId}`] }] },
  });
  return { rawBody, signatureHeader: signMetaWebhookBody(rawBody, SECRET), appSecret: SECRET, isSynthetic: false, leadFetcher };
}
function connectMeta(meta: MetaLeadAdsEngine) {
  meta.saveOAuthConnection({ companyId: 'acme', userId: 'u', userName: 'Acme', userAccessToken: 'user-token', expiresInSeconds: 999, pages: [{ id: '1001', name: 'Acme', accessToken: 'page-token' }] });
  meta.bindPageToCompany({ companyId: 'acme', pageId: '1001', pageName: 'Acme', webhookSubscribed: true });
}

async function expectValid() {
  const { rows } = await db().query<{ path: string }>(`SELECT path FROM documents WHERE parent LIKE '${BASE}/%' AND collection_id <> 'members'`);
  for (const { path } of rows) {
    expect(dataRules().check(path, null, (await getDocument(path)).data as Row), path).toBeNull();
  }
}

beforeAll(async () => {
  await connectDatabase('pglite:memory');
}, 60_000);
afterAll(closeDatabase);
beforeEach(async () => {
  vi.restoreAllMocks();
  await db().query('DELETE FROM documents');
  await db().query('DELETE FROM automation_jobs');
  await db().query('DELETE FROM integration_state');
  await put(BASE, { id: 'acme', name: 'Acme', status: 'active', subscriptionStatus: 'active', pipelineStages: ['New', 'Contacted', 'Lost'], timezone: 'Asia/Kolkata', leadCount: 4 });
  await member('AdminUID', 'client_admin');
  await member('SalesA');
  await member('SalesB');
});

describe('saving leads as they arrive', () => {
  it('stores a complete Google Ads lead with its follow-up, alert and note', async () => {
    const { google } = await startProcess();
    const { endpointId, webhookKey } = google.provisionOrRotateKey('acme');
    google.updateConfig('acme', { automaticStrategy: 'round_robin' });
    const outcome = await google.processWebhookDelivery({ endpointId, payload: googleLead(webhookKey) });
    expect(outcome).toMatchObject({ httpStatus: 200, processed: true });

    const [lead] = await all('leads');
    expect(lead).toMatchObject({
      fullName: 'Asha Rao', source: 'Google Ads', stage: 'New', assignedToUid: 'SalesA', phoneNormalized: '9876543210',
      googleCampaignId: '22', status: 'open', lead_temperature: 'unclassified',
    });
    expect(await all('followups')).toMatchObject([{ leadId: lead.id, assignedToUid: 'SalesA', dueAt: lead.nextFollowUpAt, status: 'pending' }]);
    expect(await all('notifications')).toMatchObject([{ recipientUid: 'SalesA', type: 'lead_assigned', leadId: lead.id }]);
    expect((await all('interactions')).map((i) => i.outcome).sort()).toEqual(['Follow-up Scheduled', 'Lead Created']);
    expect((await getDocument(BASE)).data).toMatchObject({ leadCount: 5 });
    expect(google.getSanitizedStatus('acme')).toMatchObject({ pendingCapturedLeads: [], connection: { lastCrmLeadId: lead.id } });
    await expectValid();
  });

  it('completes an existing customer without touching stage, and alerts the owner', async () => {
    const { google, web } = await startProcess();
    const { formToken } = web.provisionOrRotateToken('acme');
    await web.processPublicSubmission(enquiry(formToken, { message: 'First' }));
    const [{ id }] = await all('leads');
    await commitWrites([{ type: 'update', path: `${BASE}/leads/${id}`, data: { stage: 'Contacted', assignedToUid: 'SalesB', assignedToName: 'Name SalesB' } }]);

    const { endpointId, webhookKey } = google.provisionOrRotateKey('acme');
    const payload = googleLead(webhookKey, {}, { PHONE_NUMBER: '+91 98220 11223', FULL_NAME: 'Someone Else' });
    await google.processWebhookDelivery({ endpointId, payload });
    const leads = await all('leads');
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ fullName: 'Kiran Shah', stage: 'Contacted', source: 'Website', email: 'asha@example.in', emailNormalized: 'asha@example.in', city: 'Pune', googleLeadId: payload.lead_id });
    expect((await all('notifications')).filter((n) => n.type === 'automation_alert')).toMatchObject([{ recipientUid: 'SalesB', leadId: id }]);
    expect((await getDocument(BASE)).data).toMatchObject({ leadCount: 5 });
    await expectValid();
  });

  it('creates a visible new lead when the only match is archived', async () => {
    const { web } = await startProcess();
    const { formToken } = web.provisionOrRotateToken('acme');
    await web.processPublicSubmission(enquiry(formToken, {}));
    const [{ id }] = await all('leads');
    await commitWrites([{ type: 'update', path: `${BASE}/leads/${id}`, data: { isArchived: true } }]);
    await web.processPublicSubmission({ ...enquiry(formToken, {}), nowMs: Date.now() + 3_600_000 });
    expect((await all('leads')).filter((l) => !l.isArchived)).toHaveLength(1);
  });

  it('keeps odd input instead of rejecting the lead', async () => {
    const { google } = await startProcess();
    const { endpointId, webhookKey } = google.provisionOrRotateKey('acme');
    google.updateConfig('acme', { defaultAssigneeUid: 'GoneUser', defaultAssigneeName: 'Gone' });
    const res = await google.processWebhookDelivery({ endpointId, payload: googleLead(webhookKey, {}, { EMAIL: 'not an email', COMMENTS: `x\u0000${'y'.repeat(2000)}` }) });
    expect(res.processed).toBe(true);
    const [lead] = await all('leads');
    expect(lead).toMatchObject({ email: '', assignedToUid: 'unassigned' });
    expect(lead.notesSummary).toContain('not an email');
    await expectValid();
  });

  it('creates one lead when the same person enquires many times at once', async () => {
    const a = await startProcess();
    const { endpointId, webhookKey } = a.google.provisionOrRotateKey('acme');
    await a.store.save();
    const b = await startProcess();
    const results = await Promise.all([a, b, a, b, a].map((p) => p.google.processWebhookDelivery({ endpointId, payload: googleLead(webhookKey) })));
    expect(results.every((r) => r.processed)).toBe(true);
    expect(await all('leads')).toHaveLength(1);
  });

  it('runs automation rules on captured leads', async () => {
    const { web } = await startProcess();
    const now = new Date();
    await put(`${BASE}/automation_rules/r1`, {
      id: 'r1', companyId: 'acme', name: 'Assign', description: '', enabled: true, trigger: 'lead_created', conditions: conditions(),
      actions: [action('assign_round_robin')], runCount: 0, lastRunAtIso: '', lastRunSummary: '', createdByUid: 'AdminUID', createdByName: 'A', createdAt: now, updatedAt: now,
    });
    const { formToken } = web.provisionOrRotateToken('acme');
    web.updateConfig('acme', { assignmentMode: 'manual' });
    await web.processPublicSubmission(enquiry(formToken, {}));
    expect(await all('leads')).toMatchObject([{ assignedToUid: 'unassigned' }]);
    await db().query("UPDATE automation_jobs SET run_at = now() - interval '1 second'");
    expect(await runDueJobs()).toBe(1);
    expect((await all('leads'))[0].assignedToUid).not.toBe('unassigned');
  });
});

describe('when the database fails', () => {
  it('asks the sender to retry, and the retry succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { google, web, meta } = await startProcess();
    const { endpointId, webhookKey } = google.provisionOrRotateKey('acme');
    const { formToken } = web.provisionOrRotateToken('acme');
    connectMeta(meta);
    const payload = googleLead(webhookKey);
    const send = async () => [
      (await google.processWebhookDelivery({ endpointId, payload })).httpStatus,
      (await web.processPublicSubmission(enquiry(formToken, {}))).httpStatus,
      (await meta.processWebhookDelivery(metaDelivery('70001', '70002'))).httpStatus,
    ];
    const broken = vi.spyOn(databaseLeadSink, 'save').mockRejectedValue(new Error('connection lost'));
    expect(await send()).toEqual([500, 500, 500]);
    expect(await all('leads')).toHaveLength(0);
    const failed = meta.getSanitizedTenantStatus('acme').events.find((e) => e.canRetry)!;
    expect(failed.errorCode).toBe('LEAD_SAVE_FAILED');
    broken.mockRestore();
    expect(await send()).toEqual([200, 201, 200]);
    expect(await all('leads')).toHaveLength(4);
    // The retry button on the failed event does not add the lead again.
    expect((await meta.retryFailedEvent({ companyId: 'acme', eventId: failed.id, appSecret: SECRET })).ok).toBe(true);
    expect(await all('leads')).toHaveLength(4);
  });
});

describe('connections in the database', () => {
  it('survive a restart, with redelivered leads recognised', async () => {
    const before = await startProcess();
    const { endpointId, webhookKey } = before.google.provisionOrRotateKey('acme');
    before.google.updateConfig('acme', { automaticStrategy: 'round_robin' });
    const { formToken } = before.web.provisionOrRotateToken('acme');
    connectMeta(before.meta);
    const oauth = before.meta.createOAuthState('acme', 'AdminUID', 'https://x/cb');
    const payload = googleLead(webhookKey);
    await before.google.processWebhookDelivery({ endpointId, payload });
    await before.meta.processWebhookDelivery(metaDelivery('70001'));
    await before.store.save();
    const stored = JSON.stringify((await db().query('SELECT data FROM integration_state')).rows);
    for (const secret of [webhookKey, 'user-token', 'page-token']) expect(stored).not.toContain(secret);

    setFallbackEncryptionKey(Buffer.alloc(32, 1)); // a new process starts without the old key
    const after = await startProcess();
    await after.google.processWebhookDelivery({ endpointId, payload: googleLead(webhookKey, {}, { PHONE_NUMBER: '9000000001', EMAIL: 'n@x.in' }) });
    expect(await after.google.processWebhookDelivery({ endpointId, payload })).toMatchObject({ httpStatus: 200, duplicateSkipped: true });
    expect(await after.meta.processWebhookDelivery(metaDelivery('70001', '70002'))).toMatchObject({ duplicateCount: 1, processedCount: 1 });
    expect(after.meta.getDecryptedTokensForCompany('acme')).toEqual({ userAccessToken: 'user-token', pageAccessToken: 'page-token' });
    expect(after.meta.consumeOAuthState(oauth)).toMatchObject({ companyId: 'acme' });
    expect((await after.web.processPublicSubmission(enquiry(formToken, {}))).httpStatus).toBe(201);
    const owners = (await all('leads')).filter((l) => l.source === 'Google Ads').map((l) => l.assignedToUid).sort();
    expect(owners).toEqual(['SalesA', 'SalesB']); // the rotation continued
  });

  it('are shared between processes without losing either side of a concurrent change', async () => {
    const a = await startProcess();
    const b = await startProcess();
    const { endpointId, webhookKey } = a.google.provisionOrRotateKey('acme');
    await a.store.save();
    expect((await b.google.processWebhookDelivery({ endpointId, payload: googleLead(webhookKey) })).httpStatus).toBe(404);
    await b.store.refresh();
    // b receives a lead while a changes the settings; both save afterwards.
    await b.google.processWebhookDelivery({ endpointId, payload: googleLead(webhookKey) });
    a.google.updateConfig('acme', { defaultCampaignName: 'Diwali' });
    await Promise.all([a.store.save(), b.store.save()]);
    await Promise.all([a.store.refresh(), b.store.refresh()]);
    for (const p of [a, b]) expect(p.google.getSanitizedStatus('acme').connection).toMatchObject({ defaultCampaignName: 'Diwali', totalLeadsCaptured: 1 });

    // Rotating the key moves the address in every process.
    const next = a.google.provisionOrRotateKey('acme');
    await a.store.save();
    await b.store.refresh();
    expect((await b.google.processWebhookDelivery({ endpointId, payload: googleLead(webhookKey) })).httpStatus).toBe(404);
    expect((await b.google.processWebhookDelivery({ endpointId: next.endpointId, payload: googleLead(next.webhookKey) })).httpStatus).toBe(200);
  });

  it('keep unsaved changes after a failed save', async () => {
    const a = await startProcess();
    const { formToken } = a.web.provisionOrRotateToken('acme');
    const database = db() as Database;
    vi.spyOn(database, 'transaction').mockRejectedValueOnce(new Error('down'));
    await expect(a.store.save()).rejects.toThrow('down');
    await a.store.save();
    const b = await startProcess();
    expect(b.web.getSanitizedStatus('acme').connection.formToken).toBe(formToken);
  });

  it('adopt website forms set up before this version, but not a token claimed twice', async () => {
    const form = (formToken: string) => ({ formToken, enabled: true, formLabel: 'Contact', allowedOrigins: [], defaultAssigneeUid: 'SalesB', defaultAssigneeName: 'Name SalesB', totalLeadsCaptured: 3, lastSubmissionAt: '' });
    await put(`${BASE}/integrations/website_capture`, form(`web_${'a'.repeat(24)}`));
    await put('companies/two/integrations/website_capture', form(`web_${'b'.repeat(24)}`));
    await put('companies/three/integrations/website_capture', form(`web_${'b'.repeat(24)}`));
    expect(await adoptExistingWebsiteForms()).toBe(1);
    expect(await adoptExistingWebsiteForms()).toBe(0);
    websiteLeadCaptureEngine.leadSink = databaseLeadSink;
    expect((await websiteLeadCaptureEngine.processPublicSubmission(enquiry(`web_${'a'.repeat(24)}`, {}))).httpStatus).toBe(201);
    expect(await all('leads')).toMatchObject([{ assignedToUid: 'SalesB' }]);
    expect((await websiteLeadCaptureEngine.processPublicSubmission(enquiry(`web_${'b'.repeat(24)}`, {}))).httpStatus).toBe(404);
  });

  it('are part of backups, and stay usable when an older backup is restored', async () => {
    const a = await startProcess();
    a.google.provisionOrRotateKey('acme');
    await a.store.save();
    const key = a.google.getDecryptedKeyForInternalTest('acme');
    const snapshot = await exportSnapshot(db());
    expect(snapshot.tables.integration_state).toHaveLength(1);
    delete snapshot.tables.integration_state;
    snapshot.tables.auth_meta = snapshot.tables.auth_meta!.filter((r) => r.key !== 'integration_key');
    await importSnapshot(db(), snapshot);
    setFallbackEncryptionKey(Buffer.alloc(32, 1));
    expect((await startProcess()).google.getDecryptedKeyForInternalTest('acme')).toBe(key);
  });
});
