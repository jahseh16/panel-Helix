import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { store } from './src/store.js';
import { activeNotices, etagFor, newNoticeId, LEVELS } from './src/notices.js';
import {
  checkPassword,
  generatedPassword,
  issueToken,
  recordFailure,
  requireAdmin,
  tooManyAttempts,
  verifyToken,
} from './src/auth.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4500);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '64kb' }));

// ------------------------------------------------------------------ utilidades

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const integer = (value) => (Number.isFinite(Number(value)) ? Math.trunc(Number(value)) : null);

function normalizeCommon(body) {
  return {
    appId: text(body.appId, 120),
    versionName: text(body.versionName, 40),
    installId: text(body.installId, 64),
    platform: text(body.platform, 20) || 'android',
    sdk: integer(body.sdk),
    hour: text(body.hour, 20),
  };
}

function normalizeProps(props) {
  if (!props || typeof props !== 'object' || Array.isArray(props)) return {};
  const out = {};
  for (const [key, value] of Object.entries(props).slice(0, 40)) {
    out[text(key, 40)] = text(value, 120);
  }
  return out;
}

function jsonError(res, status, message) {
  return res.status(status).json({ error: message });
}

// ------------------------------------------------------------------ API del móvil
// Montada en "/" y en "/api": DashboardHook usa una base tipo https://host/api,
// pero también funciona si compilas la app con la raíz del dominio.

const ingest = express.Router();

ingest.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type, If-None-Match');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

ingest.post('/events', async (req, res) => {
  const common = normalizeCommon(req.body ?? {});
  if (common.appId) {
    await store.addLog('event', {
      ...common,
      receivedAt: Date.now(),
      event: text(req.body.event, 64) || 'unknown',
      props: normalizeProps(req.body.props),
    });
  }
  res.sendStatus(204);
});

ingest.post('/errors', async (req, res) => {
  const common = normalizeCommon(req.body ?? {});
  if (common.appId) {
    await store.addLog('error', {
      ...common,
      receivedAt: Date.now(),
      fatal: req.body.fatal === true,
      where: text(req.body.where, 80),
      type: text(req.body.type, 160),
      message: text(req.body.message, 300),
      stack: text(req.body.stack, 4000),
    });
  }
  res.sendStatus(204);
});

ingest.get('/notices', (req, res) => {
  const appId = text(req.query.appId, 120);
  const version = text(req.query.version, 40);
  const installId = text(req.query.installId, 64);
  if (!appId) return jsonError(res, 400, 'falta appId');

  const payload = activeNotices(store.listNotices(), { appId, version, installId });
  const etag = etagFor({ appId, version, installId, payload });
  res.set('ETag', etag);
  res.set('Cache-Control', 'no-cache');
  if (req.get('if-none-match') === etag) return res.status(304).end();
  // Array suelto: DashboardHook también acepta { "notices": [...] }.
  return res.json(payload);
});

ingest.get('/health', (req, res) => res.json({ ok: true, at: Date.now() }));

app.use('/', ingest);
app.use('/api', ingest);

// ------------------------------------------------------------------ panel de administración

const admin = express.Router();

admin.post('/login', (req, res) => {
  const ip = req.ip || 'desconocida';
  if (tooManyAttempts(ip)) return jsonError(res, 429, 'demasiados intentos, espera unos minutos');
  if (!checkPassword(req.body?.password)) {
    recordFailure(ip);
    return jsonError(res, 401, 'contraseña incorrecta');
  }
  const { token, expiresAt } = issueToken();
  res.json({ token, expiresAt });
});

admin.get('/session', (req, res) => {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  res.json({ valid: verifyToken(token) });
});

admin.use(requireAdmin);

admin.get('/apps', (req, res) => {
  res.json({ labels: store.apps() });
});

admin.get('/overview', async (req, res) => {
  const [events, errors] = await Promise.all([store.readLogs('event', 20000), store.readLogs('error', 20000)]);
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const apps = new Map();

  const track = (record) => {
    const entry = apps.get(record.appId) ?? {
      appId: record.appId,
      events: 0,
      errors: 0,
      fatal: 0,
      installs: new Set(),
      lastSeen: 0,
    };
    entry.events += record.kind === 'event' ? 1 : 0;
    entry.errors += record.kind === 'error' ? 1 : 0;
    entry.fatal += record.kind === 'error' && record.fatal ? 1 : 0;
    if (record.installId) entry.installs.add(record.installId);
    entry.lastSeen = Math.max(entry.lastSeen, record.receivedAt || 0);
    apps.set(record.appId, entry);
  };

  for (const record of events) track({ ...record, kind: 'event', receivedAt: record.receivedAt });
  for (const record of errors) track({ ...record, kind: 'error', receivedAt: record.receivedAt });

  res.json({
    labels: store.apps(),
    totals: {
      events: events.length,
      errors: errors.length,
      fatal: errors.filter((record) => record.fatal).length,
      events24h: events.filter((record) => record.receivedAt >= since).length,
      errors24h: errors.filter((record) => record.receivedAt >= since).length,
      notices: store.listNotices().filter((notice) => notice.active !== false).length,
    },
    apps: [...apps.values()]
      .map((entry) => ({ ...entry, installs: entry.installs.size }))
      .sort((a, b) => b.lastSeen - a.lastSeen),
  });
});

admin.get('/feed', async (req, res) => {
  const limit = Math.min(Math.max(integer(req.query.limit) || 100, 1), 500);
  const kind = ['event', 'error'].includes(req.query.kind) ? req.query.kind : 'all';
  const appId = text(req.query.appId, 120);
  const installId = text(req.query.installId, 64);

  const [events, errors] = await Promise.all([
    kind === 'error' ? [] : store.readLogs('event', limit * 2),
    kind === 'event' ? [] : store.readLogs('error', limit * 2),
  ]);

  const matches = (record) => (!appId || record.appId === appId) && (!installId || record.installId === installId);

  const feed = [
    ...events.filter(matches).map((record) => ({ ...record, kind: 'event' })),
    ...errors.filter(matches).map((record) => ({ ...record, kind: 'error' })),
  ]
    .sort((a, b) => (b.receivedAt || 0) - (a.receivedAt || 0))
    .slice(0, limit);

  res.json({ feed });
});

admin.get('/installs', async (req, res) => {
  const appId = text(req.query.appId, 120);
  const [events, errors] = await Promise.all([store.readLogs('event', 20000), store.readLogs('error', 20000)]);
  const installs = new Map();
  const all = [
    ...events.map((record) => ({ record, kind: 'event' })),
    ...errors.map((record) => ({ record, kind: 'error' })),
  ];
  for (const { record, kind } of all) {
    if (!record.installId) continue;
    if (appId && record.appId !== appId) continue;
    const entry = installs.get(record.installId) ?? {
      installId: record.installId,
      appId: record.appId,
      versionName: record.versionName,
      lastSeen: 0,
      events: 0,
      errors: 0,
    };
    entry.events += kind === 'event' ? 1 : 0;
    entry.errors += kind === 'error' ? 1 : 0;
    if (record.receivedAt > entry.lastSeen) {
      entry.lastSeen = record.receivedAt;
      entry.versionName = record.versionName;
    }
    installs.set(record.installId, entry);
  }
  res.json({ installs: [...installs.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, 300) });
});

admin.get('/notices', (req, res) => res.json({ notices: store.listNotices() }));

function parseNoticeInput(body, current = {}) {
  const patch = {};
  if (body.title !== undefined) patch.title = text(body.title, 120).trim();
  if (body.body !== undefined) patch.body = text(body.body, 4000);
  if (body.level !== undefined) patch.level = LEVELS.has(body.level) ? body.level : 'info';
  if (body.url !== undefined) {
    const url = text(body.url, 600).trim();
    if (url && !url.startsWith('https://')) throw new Error('la URL del aviso debe empezar por https://');
    patch.url = url || null;
  }
  if (body.appIds !== undefined) {
    const list = Array.isArray(body.appIds) ? body.appIds : [body.appIds];
    patch.appIds = [...new Set(list.map((value) => text(value, 120).trim()).filter(Boolean))].slice(0, 50);
    if (!patch.appIds.length) patch.appIds = ['*'];
  }
  if (body.installIds !== undefined) {
    const list = Array.isArray(body.installIds) ? body.installIds : [body.installIds];
    patch.installIds = [...new Set(list.map((value) => text(value, 64).trim()).filter(Boolean))].slice(0, 100);
  }
  if (body.minVersion !== undefined) patch.minVersion = text(body.minVersion, 40).trim() || null;
  if (body.maxVersion !== undefined) patch.maxVersion = text(body.maxVersion, 40).trim() || null;
  if (body.expiresAt !== undefined) {
    if (body.expiresAt === null || body.expiresAt === '') patch.expiresAt = null;
    else {
      const value = typeof body.expiresAt === 'number' ? body.expiresAt : Date.parse(body.expiresAt);
      if (!Number.isFinite(value)) throw new Error('expiresAt inválido');
      patch.expiresAt = Math.trunc(value);
    }
  }
  if (body.active !== undefined) patch.active = body.active !== false;
  return { ...current, ...patch };
}

admin.post('/notices', async (req, res) => {
  let notice;
  try {
    notice = parseNoticeInput(req.body ?? {});
  } catch (error) {
    return jsonError(res, 400, error.message);
  }
  if (!notice.title) return jsonError(res, 400, 'el título es obligatorio');
  const now = Date.now();
  const created = {
    id: newNoticeId(),
    title: notice.title,
    body: notice.body ?? '',
    level: notice.level ?? 'info',
    url: notice.url ?? null,
    appIds: notice.appIds ?? ['*'],
    installIds: notice.installIds ?? [],
    minVersion: notice.minVersion ?? null,
    maxVersion: notice.maxVersion ?? null,
    expiresAt: notice.expiresAt ?? null,
    active: notice.active !== false,
    createdAt: now,
    updatedAt: now,
  };
  await store.addNotice(created);
  res.status(201).json({ notice: created });
});

admin.patch('/notices/:id', async (req, res) => {
  const current = store.listNotices().find((notice) => notice.id === req.params.id);
  if (!current) return jsonError(res, 404, 'aviso no encontrado');
  let next;
  try {
    next = parseNoticeInput(req.body ?? {}, current);
  } catch (error) {
    return jsonError(res, 400, error.message);
  }
  if (!next.title) return jsonError(res, 400, 'el título es obligatorio');
  const updated = await store.updateNotice(current.id, { ...next, updatedAt: Date.now() });
  res.json({ notice: updated });
});

admin.delete('/notices/:id', async (req, res) => {
  const removed = await store.removeNotice(req.params.id);
  if (!removed) return jsonError(res, 404, 'aviso no encontrado');
  res.json({ ok: true });
});

app.use('/api/admin', admin);

// ------------------------------------------------------------------ interfaz web

app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));

// Los endpoints del móvil nunca deben devolver un HTML de error: se ignoran en silencio.
app.use((error, req, res, next) => {
  if (req.path === '/events' || req.path === '/errors' || req.path.endsWith('/events') || req.path.endsWith('/errors')) {
    return res.sendStatus(204);
  }
  if (error?.type === 'entity.parse.failed') return jsonError(res, 400, 'JSON inválido');
  return next(error);
});

app.use((error, req, res, _next) => {
  console.error('[error]', error);
  res.status(500).json({ error: 'error interno' });
});

await store.init();

app.listen(PORT, HOST, () => {
  console.log(`Dashboard escuchando en http://localhost:${PORT}`);
  if (generatedPassword) {
    console.log(`ADMIN_PASSWORD no definida. Contraseña temporal del panel: ${generatedPassword}`);
    console.log('Defínela en el .env (o en PM2) para que sea estable entre reinicios.');
  }
});
