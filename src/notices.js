import crypto from 'node:crypto';

export const LEVELS = new Set(['info', 'warning', 'update']);
const MAX_NOTICES = 20;
const MAX_BODY = 4000;

/** Igual que compareVersions() en DashboardHook.kt: lo que no es número cuenta como 0. */
export function compareVersions(a, b) {
  const pa = String(a).split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const pb = String(b).split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const size = Math.max(pa.length, pb.length);
  for (let i = 0; i < size; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function targetsApp(notice, appId) {
  const targets = Array.isArray(notice.appIds) && notice.appIds.length ? notice.appIds : ['*'];
  return targets.includes('*') || targets.includes(appId);
}

function targetsInstall(notice, installId) {
  const targets = Array.isArray(notice.installIds) ? notice.installIds.filter(Boolean) : [];
  if (!targets.length) return true;
  // El hook actual no manda installId al pedir avisos: un aviso dirigido a un
  // ID concreto solo se entrega si el cliente incluye &installId= en la petición.
  return Boolean(installId) && targets.includes(installId);
}

/** Aviso tal como lo entiende el cliente Android (y como lo pinta el panel). */
export function toClientNotice(notice) {
  const out = {
    id: String(notice.id).slice(0, 64),
    title: String(notice.title).slice(0, 120),
    body: String(notice.body ?? '').slice(0, MAX_BODY),
    level: LEVELS.has(notice.level) ? notice.level : 'info',
  };
  if (typeof notice.url === 'string' && notice.url.startsWith('https://') && notice.url.length <= 500) {
    out.url = notice.url;
  }
  if (notice.minVersion) out.minVersion = String(notice.minVersion);
  if (notice.maxVersion) out.maxVersion = String(notice.maxVersion);
  if (Number.isFinite(notice.expiresAt)) out.expiresAt = notice.expiresAt;
  return out;
}

export function activeNotices(notices, { appId, version, installId }) {
  const now = Date.now();
  const result = [];
  for (const notice of notices) {
    if (result.length >= MAX_NOTICES) break;
    if (notice.active === false) continue;
    if (!notice.id || !notice.title) continue;
    if (Number.isFinite(notice.expiresAt) && notice.expiresAt <= now) continue;
    if (!targetsApp(notice, appId)) continue;
    if (!targetsInstall(notice, installId)) continue;
    if (notice.minVersion && compareVersions(version || '0', notice.minVersion) < 0) continue;
    if (notice.maxVersion && compareVersions(version || '0', notice.maxVersion) > 0) continue;
    result.push(toClientNotice(notice));
  }
  return result;
}

/**
 * ETag por app + versión + installId: el cliente cachea una sola copia de
 * "notices", así que dos apps distintas nunca deben compartir ETag.
 */
export function etagFor({ appId, version, installId, payload }) {
  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify([appId, version, installId || '', payload]))
    .digest('hex')
    .slice(0, 32);
  return `"${digest}"`;
}

export function newNoticeId() {
  return crypto.randomBytes(6).toString('base64url').slice(0, 10);
}
