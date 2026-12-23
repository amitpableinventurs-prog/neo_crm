/**
 * HTTP surface for local auth (/api/auth/*), the PostgreSQL document store (/api/db/*) and
 * uploaded files (/api/files/*). The browser-side Firestore-compatible shim in src/lib/db talks
 * to these routes. Every database read and write is checked against accessPolicy.ts.
 */
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { createRateLimitMiddleware } from '../rateLimiter.ts';
import { enqueueLeadEvents, scanCompany, wakeAutomationWorker } from '../automation.ts';
import { AccessContext, canRead, canWrite } from './accessPolicy.ts';
import { dataRules } from './dataRules.ts';
import { getStoredFile, saveUploadedFile } from './files.ts';
import {
  bearerToken,
  createUser,
  findUserByEmail,
  getUserById,
  issueToken,
  normalizeEmail,
  setUserPassword,
  validatePassword,
  verifyCredentials,
  verifyToken,
  type VerifiedToken,
} from './localAuth.ts';
import {
  changeEvents,
  commitWrites,
  getDocument,
  runAggregate,
  runQuery,
  StoreError,
  storeToWire,
  type AggregateSpec,
  type Precondition,
  type QuerySpec,
  type StoredDoc,
  type WriteOp,
} from './store.ts';

interface LocalAuthedRequest extends Request {
  localUser?: VerifiedToken;
}

/** Documents that the sign-in page reads before anybody is logged in. */
const PUBLIC_READ_PREFIXES = ['publicBranding/'];

function requireLocalUser(req: LocalAuthedRequest, res: Response, next: NextFunction): void {
  const token = bearerToken(req.headers.authorization);
  const decoded = token ? verifyToken(token) : null;
  if (!decoded) {
    res.status(401).json({ code: 'unauthenticated', error: 'Sign in required.' });
    return;
  }
  req.localUser = decoded;
  next();
}

function sendStoreError(res: Response, err: unknown): void {
  if (err instanceof StoreError) {
    const status =
      err.code === 'not-found' ? 404 : err.code === 'aborted' ? 409 : err.code === 'permission-denied' ? 403 : 400;
    res.status(status).json({ code: err.code, error: err.message });
    return;
  }
  console.error('[db-store]', err);
  res.status(500).json({ code: 'internal', error: err instanceof Error ? err.message : 'Database error.' });
}

function docToWire(d: StoredDoc) {
  return {
    path: d.path,
    id: d.id,
    exists: d.exists,
    version: d.version,
    data: d.data ? storeToWire(d.data) : null,
  };
}

export function createLocalBackendRouter(options: {
  isBootstrapSuperAdminEmail: (email: string) => boolean;
}): Router {
  const router = express.Router();
  // Loads the field validators from firestore.rules; throws at startup if they cannot be read.
  const rules = dataRules();
  // Only parse bodies for our own routes; webhook routes rely on the global raw-body parser.
  router.use(['/auth', '/db', '/automation'], express.json({ limit: '15mb' }));

  const contextFor = (user: VerifiedToken) =>
    new AccessContext({ uid: user.uid, email: normalizeEmail(user.email) }, options.isBootstrapSuperAdminEmail);

  const loginLimiter = createRateLimitMiddleware({
    windowMs: 60_000,
    maxRequests: 20,
    maxTrackedKeys: 5000,
    keyPrefix: 'local_auth',
    message: 'Too many sign-in attempts. Please wait a minute and try again.',
  });

  // ------------------------------------------------------------------ auth
  router.post('/auth/login', loginLimiter, async (req: Request, res: Response) => {
    const email = normalizeEmail(req.body?.email);
    const user = await verifyCredentials(email, String(req.body?.password || ''));
    if (!user) {
      res.status(401).json({ code: 'invalid-credential', error: 'Incorrect email or password.' });
      return;
    }
    res.json({ user, ...issueToken(user) });
  });

  router.post('/auth/register', loginLimiter, async (req: Request, res: Response) => {
    const email = normalizeEmail(req.body?.email);
    if (options.isBootstrapSuperAdminEmail(email)) {
      res.status(403).json({
        code: 'admin-not-allowed',
        error:
          'Super admin accounts cannot self-register. Use "npm run user:password" on the server to set their password.',
      });
      return;
    }
    try {
      const user = await createUser({
        email,
        password: String(req.body?.password || ''),
        displayName: String(req.body?.displayName || ''),
      });
      res.status(201).json({ user, ...issueToken(user) });
    } catch (err) {
      res.status(400).json({ code: 'invalid-argument', error: err instanceof Error ? err.message : 'Sign-up failed.' });
    }
  });

  router.get('/auth/me', requireLocalUser, async (req: LocalAuthedRequest, res: Response) => {
    const user = await getUserById(req.localUser!.uid);
    if (!user) {
      res.status(401).json({ code: 'unauthenticated', error: 'Account no longer exists.' });
      return;
    }
    res.json({ user, expiresAt: new Date(req.localUser!.exp * 1000).toISOString() });
  });

  router.post('/auth/change-password', requireLocalUser, async (req: LocalAuthedRequest, res: Response) => {
    const ok = await verifyCredentials(req.localUser!.email, String(req.body?.currentPassword || ''));
    if (!ok) {
      res.status(401).json({ code: 'invalid-credential', error: 'Current password is incorrect.' });
      return;
    }
    try {
      await setUserPassword(req.localUser!.email, String(req.body?.newPassword || ''));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ code: 'invalid-argument', error: err instanceof Error ? err.message : 'Update failed.' });
    }
  });

  /**
   * Admin password management.
   * - Super Admin: may set the password of any non-Super-Admin account, and create a login for
   *   any email that has a company invite.
   * - Client Admin: may set the password of employees of their own company, or create a login
   *   for someone with a pending invite to their company (temporary password).
   * Super Admin passwords can only be changed by their owner or with "npm run user:password".
   */
  router.post('/auth/admin/set-password', requireLocalUser, async (req: LocalAuthedRequest, res: Response) => {
    const targetEmail = normalizeEmail(req.body?.email);
    const newPassword = String(req.body?.newPassword || '');
    const pwError = validatePassword(newPassword);
    if (pwError) {
      res.status(400).json({ code: 'invalid-argument', error: pwError });
      return;
    }
    if (!targetEmail || options.isBootstrapSuperAdminEmail(targetEmail)) {
      res.status(403).json({ code: 'permission-denied', error: 'This account password cannot be changed here.' });
      return;
    }
    if (targetEmail === normalizeEmail(req.localUser!.email)) {
      res.status(400).json({ code: 'invalid-argument', error: 'Use "Change my password" for your own account.' });
      return;
    }

    const ctx = contextFor(req.localUser!);
    const isSuperAdmin = await ctx.isSuperAdmin();
    const target = await findUserByEmail(targetEmail);

    let allowed = isSuperAdmin;
    if (!allowed) {
      const myMembership = await getDocument(`userMemberships/${req.localUser!.uid}`).catch(() => null);
      const companyId = String(myMembership?.data?.companyId || '');
      const access = companyId ? await ctx.company(companyId) : null;
      const amAdmin = Boolean(access?.memberActive && access.companyActive && access.role === 'client_admin');
      if (amAdmin) {
        if (target) {
          const theirMembership = await getDocument(`userMemberships/${target.uid}`).catch(() => null);
          allowed = theirMembership?.data?.companyId === companyId;
        } else {
          const invites = await runQuery({
            parent: 'companyInvites',
            filters: [
              { field: 'email', op: '==', value: targetEmail },
              { field: 'companyId', op: '==', value: companyId },
              { field: 'status', op: '==', value: 'pending' },
            ],
            limit: 1,
          });
          allowed = invites.length > 0;
        }
      }
    }
    if (!allowed) {
      res.status(403).json({
        code: 'permission-denied',
        error: 'You can only set passwords for employees (or invited people) of your own company.',
      });
      return;
    }

    try {
      if (target) {
        await setUserPassword(targetEmail, newPassword);
        res.json({ ok: true, created: false });
      } else {
        const displayName = String(req.body?.displayName || '').trim();
        await createUser({ email: targetEmail, password: newPassword, displayName });
        res.json({ ok: true, created: true });
      }
    } catch (err) {
      res.status(400).json({ code: 'invalid-argument', error: err instanceof Error ? err.message : 'Update failed.' });
    }
  });

  /** Lets an admin see whether an email already has a login (no other details exposed). */
  router.post('/auth/admin/account-status', requireLocalUser, async (req: LocalAuthedRequest, res: Response) => {
    const ctx = contextFor(req.localUser!);
    const myMembership = await getDocument(`userMemberships/${req.localUser!.uid}`).catch(() => null);
    const companyId = String(myMembership?.data?.companyId || '');
    const access = companyId ? await ctx.company(companyId) : null;
    const isAdmin = (await ctx.isSuperAdmin()) || access?.role === 'client_admin';
    if (!isAdmin) {
      res.status(403).json({ code: 'permission-denied', error: 'Admins only.' });
      return;
    }
    const emails: unknown = req.body?.emails;
    if (!Array.isArray(emails) || emails.length > 500) {
      res.status(400).json({ code: 'invalid-argument', error: 'emails must be an array.' });
      return;
    }
    const result: Record<string, boolean> = {};
    for (const e of emails) {
      const email = normalizeEmail(e);
      if (email) result[email] = Boolean(await findUserByEmail(email));
    }
    res.json({ accounts: result });
  });

  // -------------------------------------------------------------------- db
  router.post('/db/get', async (req: LocalAuthedRequest, res: Response) => {
    const paths: unknown = req.body?.paths;
    if (!Array.isArray(paths) || paths.length === 0 || paths.length > 500) {
      res.status(400).json({ code: 'invalid-argument', error: 'paths must be a non-empty array.' });
      return;
    }
    const allPublic = paths.every(
      (p) => typeof p === 'string' && PUBLIC_READ_PREFIXES.some((prefix) => p.startsWith(prefix))
    );
    const user = verifyToken(bearerToken(req.headers.authorization));
    if (!allPublic && !user) {
      res.status(401).json({ code: 'unauthenticated', error: 'Sign in required.' });
      return;
    }
    try {
      const docs = await Promise.all(paths.map((p) => getDocument(String(p))));
      if (!allPublic) {
        const ctx = contextFor(user!);
        for (const d of docs) {
          // A missing document reveals nothing, so only existing ones are checked.
          if (d.exists && !(await canRead(ctx, d.path, d.data))) {
            throw new StoreError('permission-denied', `Missing or insufficient permissions for ${d.path}.`);
          }
        }
      }
      res.json({ docs: docs.map(docToWire) });
    } catch (err) {
      sendStoreError(res, err);
    }
  });

  router.post('/db/query', requireLocalUser, async (req: LocalAuthedRequest, res: Response) => {
    try {
      const ctx = contextFor(req.localUser!);
      const docs = await runQuery(req.body?.query as QuerySpec, (d) => canRead(ctx, d.path, d.data));
      res.json({ docs: docs.map(docToWire) });
    } catch (err) {
      sendStoreError(res, err);
    }
  });

  router.post('/db/aggregate', requireLocalUser, async (req: LocalAuthedRequest, res: Response) => {
    try {
      const ctx = contextFor(req.localUser!);
      const data = await runAggregate(
        req.body?.query as QuerySpec,
        req.body?.aggregates as AggregateSpec,
        (d) => canRead(ctx, d.path, d.data)
      );
      res.json({ data });
    } catch (err) {
      sendStoreError(res, err);
    }
  });

  router.post('/db/commit', requireLocalUser, async (req: LocalAuthedRequest, res: Response) => {
    try {
      const ctx = contextFor(req.localUser!);
      await commitWrites(
        (req.body?.writes || []) as WriteOp[],
        (req.body?.preconditions || []) as Precondition[],
        async (path, before, after) => {
          if (!(await canWrite(ctx, path, before, after))) return false;
          const problem = rules.check(path, before, after);
          if (problem) throw new StoreError('permission-denied', `Invalid data for ${path}: ${problem}`);
          return true;
        },
        enqueueLeadEvents
      );
      wakeAutomationWorker();
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof StoreError && err.code === 'permission-denied') {
        console.warn(`[access] denied write by ${req.localUser!.email}: ${err.message}`.slice(0, 600));
      }
      sendStoreError(res, err);
    }
  });

  // ------------------------------------------------------------ automation
  /** Runs the stale-lead and overdue-follow-up rules now instead of waiting for the next timed scan. */
  router.post('/automation/scan', requireLocalUser, async (req: LocalAuthedRequest, res: Response) => {
    const companyId = String(req.body?.companyId || '');
    try {
      const access = await contextFor(req.localUser!).company(companyId);
      const allowed =
        access.memberActive && access.companyActive && (access.role === 'client_admin' || access.role === 'sales_manager');
      if (!allowed) {
        res.status(403).json({ code: 'permission-denied', error: 'Only Admins and Sales Managers can run automation.' });
        return;
      }
      res.json(await scanCompany(companyId));
    } catch (err) {
      sendStoreError(res, err);
    }
  });

  // Server-sent events: every committed write broadcasts the document paths it touched so
  // open onSnapshot listeners in the browser can refresh themselves. Each user only receives
  // paths inside their own company (Super Admins also receive platform paths).
  router.get('/db/events', async (req: Request, res: Response) => {
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const user = verifyToken(token);
    if (!user) {
      res.status(401).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');

    let scope: { at: number; superAdmin: boolean; companyId: string } | null = null;
    const resolveScope = async () => {
      if (!scope || Date.now() - scope.at > 5000) {
        const ctx = contextFor(user);
        const membership = await getDocument(`userMemberships/${user.uid}`).catch(() => null);
        scope = {
          at: Date.now(),
          superAdmin: await ctx.isSuperAdmin(),
          companyId: String(membership?.data?.companyId || ''),
        };
      }
      return scope;
    };

    const onChange = async (paths: string[]) => {
      const s = await resolveScope();
      const visible = paths.filter((p) => {
        if (!p.startsWith('companies/')) return true;
        const companyId = p.split('/')[1];
        if (s.companyId && companyId === s.companyId) return true;
        // Super Admins see company records and member lists, never customer data paths.
        return s.superAdmin && (p.split('/').length === 2 || p.split('/')[2] === 'members');
      });
      if (visible.length) res.write(`data: ${JSON.stringify({ paths: visible })}\n\n`);
    };
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
    changeEvents.on('change', onChange);
    req.on('close', () => {
      clearInterval(heartbeat);
      changeEvents.off('change', onChange);
    });
  });

  // ------------------------------------------------------------------ files
  router.post(
    '/files/upload',
    requireLocalUser,
    express.raw({ type: () => true, limit: '5mb' }),
    async (req: LocalAuthedRequest, res: Response) => {
      try {
        const storagePath = String(req.query.path || '');
        const contentType = String(req.headers['content-type'] || 'application/octet-stream');
        const ctx = contextFor(req.localUser!);
        const companyId = /^companies\/([^/]+)\//.exec(storagePath)?.[1] || '';
        const access = companyId ? await ctx.company(companyId) : null;
        const allowed =
          (await ctx.isSuperAdmin()) ||
          Boolean(access?.memberActive && access.companyActive && access.role === 'client_admin');
        if (!allowed) {
          res.status(403).json({ code: 'permission-denied', error: 'Only the company administrator can upload files here.' });
          return;
        }
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const saved = await saveUploadedFile({
          storagePath,
          contentType,
          data: body,
          uploadedBy: req.localUser!.uid,
        });
        res.status(201).json(saved);
      } catch (err) {
        res.status(400).json({ code: 'invalid-argument', error: err instanceof Error ? err.message : 'Upload failed.' });
      }
    }
  );

  // Files are served publicly by unguessable id so <img src> works (logos appear on the login page).
  router.get('/files/:id', async (req: Request, res: Response) => {
    const file = await getStoredFile(String(req.params.id));
    if (!file) {
      res.status(404).json({ code: 'not-found', error: 'File not found.' });
      return;
    }
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Length', String(file.data.length));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    res.end(file.data);
  });

  return router;
}
