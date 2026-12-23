/**
 * Keeps the Meta, Google Ads and website form connections in PostgreSQL (`integration_state`), so
 * webhook addresses, keys and assignment rotation survive restarts and are shared by every server
 * process. The engines still work on their in-memory copy: a request first loads rows changed by
 * another process, and its own changes are saved before its response is sent.
 *
 * Secrets inside the state are already encrypted by the engines (see encryptSecret).
 */
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { NextFunction, Request, Response } from 'express';
import { databaseLeadSink } from './leadCapture.ts';
import { googleAdsLeadEngine, websiteLeadCaptureEngine } from './leadIngestion.ts';
import { metaLeadAdsEngine, setFallbackEncryptionKey } from './metaLeadAds.ts';
import { db } from './db/pg.ts';

export type EngineState = Record<string, unknown>;

export interface StatefulEngine {
  exportState(companyId: string): EngineState;
  importState(companyId: string, state: EngineState): void;
  /** Companies used since the last call; only these can have changed. */
  takeTouched(): string[];
}

/** JSON copy, so later changes to the live objects do not alter a snapshot. */
const copy = (state: EngineState): EngineState => JSON.parse(JSON.stringify(state)) as EngineState;

/** `theirs`, except for the fields that `mine` changed since `base`. */
function merge(base: EngineState, mine: EngineState, theirs: EngineState): EngineState {
  const out = { ...theirs };
  for (const key of Object.keys(mine)) if (!isDeepStrictEqual(mine[key], base[key])) out[key] = mine[key];
  return out;
}

export class IntegrationStore {
  private engines: Record<string, StatefulEngine>;
  private known = new Map<string, { version: number; base: EngineState }>();
  private unsaved = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(engines: Record<string, StatefulEngine>) {
    this.engines = engines;
  }

  /** Loads the rows that are new or were changed by another server process. */
  async refresh(): Promise<void> {
    const { rows } = await db().query<{ provider: string; company_id: string; version: number }>(
      'SELECT provider, company_id, version FROM integration_state'
    );
    for (const { provider, company_id: companyId, version } of rows) {
      if (!this.engines[provider] || Number(version) <= (this.known.get(`${provider}|${companyId}`)?.version ?? 0)) continue;
      const { rows: found } = await db().query<{ version: number; data: EngineState }>(
        'SELECT version, data FROM integration_state WHERE provider = $1 AND company_id = $2',
        [provider, companyId]
      );
      if (found[0]) this.apply(provider, companyId, Number(found[0].version), found[0].data);
    }
  }

  private apply(provider: string, companyId: string, version: number, data: EngineState, snapshot?: EngineState): void {
    const key = `${provider}|${companyId}`;
    const known = this.known.get(key);
    if (known && known.version > version) return;
    const base = snapshot ?? known?.base;
    // Keep changes that a request in progress has made here but not saved yet.
    const next = base ? merge(base, copy(this.engines[provider].exportState(companyId)), data) : data;
    this.engines[provider].importState(companyId, copy(next));
    this.known.set(key, { version, base: data });
  }

  /** Saves every changed connection. */
  save(alsoCompanyId = ''): Promise<void> {
    const run = this.queue.then(async () => {
      for (const [provider, engine] of Object.entries(this.engines)) {
        for (const companyId of engine.takeTouched()) this.unsaved.add(`${provider}|${companyId}`);
        if (alsoCompanyId && this.known.has(`${provider}|${alsoCompanyId}`)) this.unsaved.add(`${provider}|${alsoCompanyId}`);
      }
      for (const key of [...this.unsaved]) {
        const [provider, companyId] = key.split('|');
        await this.saveOne(provider, companyId);
        this.unsaved.delete(key); // After a failure it stays listed for the next save.
      }
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async saveOne(provider: string, companyId: string): Promise<void> {
    const mine = copy(this.engines[provider].exportState(companyId));
    const known = this.known.get(`${provider}|${companyId}`);
    if (known && isDeepStrictEqual(mine, known.base)) return;
    const saved = await db().transaction(async (tx) => {
      await tx.query(
        `INSERT INTO integration_state (provider, company_id, version, data) VALUES ($1, $2, 0, '{}'::jsonb) ON CONFLICT DO NOTHING`,
        [provider, companyId]
      );
      const { rows } = await tx.query<{ version: number; data: EngineState }>(
        'SELECT version, data FROM integration_state WHERE provider = $1 AND company_id = $2 FOR UPDATE',
        [provider, companyId]
      );
      const version = Number(rows[0].version);
      const data = version === (known?.version ?? 0) ? mine : merge(known?.base ?? {}, mine, rows[0].data);
      await tx.query(
        'UPDATE integration_state SET version = $3, data = $4::jsonb, updated_at = now() WHERE provider = $1 AND company_id = $2',
        [provider, companyId, version + 1, JSON.stringify(data)]
      );
      return { version: version + 1, data };
    });
    this.apply(provider, companyId, saved.version, saved.data, mine);
  }
}

export const integrationStore = new IntegrationStore({
  meta_ads: metaLeadAdsEngine,
  google_ads: googleAdsLeadEngine,
  website_capture: websiteLeadCaptureEngine,
});

/** The stable key for stored secrets when META_TOKEN_ENCRYPTION_KEY is not set. */
export async function loadFallbackEncryptionKey(): Promise<void> {
  await db().query(`INSERT INTO auth_meta (key, value) VALUES ('integration_key', $1) ON CONFLICT (key) DO NOTHING`, [
    crypto.randomBytes(32).toString('hex'),
  ]);
  const { rows } = await db().query<{ value: string }>(`SELECT value FROM auth_meta WHERE key = 'integration_key'`);
  setFallbackEncryptionKey(Buffer.from(rows[0].value, 'hex'));
}

/**
 * Website forms set up before connections were stored: their settings are in the company's
 * integration document, so existing forms keep working without an admin opening the page.
 */
export async function adoptExistingWebsiteForms(): Promise<number> {
  const { rows } = await db().query<{ company_id: string; data: Record<string, any> }>(
    `SELECT split_part(path, '/', 2) AS company_id, data FROM documents
     WHERE collection_id = 'integrations' AND path LIKE 'companies/%/integrations/website_capture' AND data->>'formToken' <> ''
       AND NOT EXISTS (SELECT 1 FROM integration_state s WHERE s.provider = 'website_capture' AND s.company_id = split_part(path, '/', 2))`
  );
  const uses = new Map<string, number>();
  for (const { data } of rows) uses.set(data.formToken, (uses.get(data.formToken) ?? 0) + 1);
  let adopted = 0;
  for (const { company_id: companyId, data } of rows) {
    if (uses.get(data.formToken) !== 1) continue; // Unclear owner: an admin must reopen the page.
    const cfg = websiteLeadCaptureEngine.updateConfig(companyId, { ...data, hydrateFormToken: data.formToken });
    cfg.lastSubmissionAt = String(data.lastSubmissionAt || '');
    cfg.totalLeadsCaptured = Number(data.totalLeadsCaptured) || 0;
    adopted += 1;
  }
  if (adopted) await integrationStore.save();
  return adopted;
}

/** Connects the engines to the database. Call once, before the server accepts requests. */
export async function startIntegrations(): Promise<void> {
  await loadFallbackEncryptionKey();
  for (const engine of [metaLeadAdsEngine, googleAdsLeadEngine, websiteLeadCaptureEngine]) engine.leadSink = databaseLeadSink;
  await integrationStore.refresh();
  await adoptExistingWebsiteForms();
}

/** Express middleware for every route that uses the engines. */
export function withIntegrationState(req: Request, res: Response, next: NextFunction): void {
  const isAdminRoute = req.originalUrl.startsWith('/api/integrations');
  const send = res.send.bind(res);
  res.send = (body?: unknown) => {
    res.send = send;
    // Rejected public requests are not worth a write each; their counters are saved with the next one.
    if (!isAdminRoute && res.statusCode >= 400 && res.statusCode < 500) return send(body);
    const companyId = (req as Request & { actor?: { membership?: { companyId?: string } | null } }).actor?.membership?.companyId;
    integrationStore.save(companyId).then(
      () => send(body),
      (err) => {
        console.error('[integrations] could not save connection state:', err instanceof Error ? err.message : err);
        // A webhook's lead is already stored; only an admin's settings change must report the failure.
        if (!isAdminRoute) return send(body);
        return res.status(500).type('json').send(JSON.stringify({ error: 'Could not save the integration settings. Please try again.' }));
      }
    );
    return res;
  };
  integrationStore.refresh().then(
    () => next(),
    (err) => {
      console.error('[integrations] could not load connection state:', err instanceof Error ? err.message : err);
      res.send = send;
      res.status(503).json({ error: 'The database is temporarily unavailable. Please try again.' });
    }
  );
}
