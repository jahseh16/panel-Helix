import crypto from 'node:crypto';

const TTL_MS = 12 * 60 * 60 * 1000;
const WINDOW_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 10;

const password = process.env.ADMIN_PASSWORD || '';
export const generatedPassword = password ? null : crypto.randomBytes(9).toString('base64url');
const secret = process.env.ADMIN_SECRET || crypto.randomBytes(32).toString('hex');

const attempts = new Map();

export function checkPassword(candidate) {
  const expected = password || generatedPassword;
  if (typeof candidate !== 'string' || candidate.length === 0) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Límite simple en memoria: 10 intentos fallidos por IP cada 10 minutos. */
export function tooManyAttempts(ip) {
  const now = Date.now();
  const entry = attempts.get(ip);
  if (!entry || now - entry.startedAt > WINDOW_MS) {
    attempts.set(ip, { startedAt: now, count: 0 });
    return false;
  }
  return entry.count >= MAX_ATTEMPTS;
}

export function recordFailure(ip) {
  const entry = attempts.get(ip) ?? { startedAt: Date.now(), count: 0 };
  entry.count += 1;
  attempts.set(ip, entry);
}

export function issueToken() {
  const expiresAt = Date.now() + TTL_MS;
  const payload = Buffer.from(JSON.stringify({ expiresAt })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return { token: `${payload}.${signature}`, expiresAt };
}

export function verifyToken(token) {
  if (typeof token !== 'string') return false;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const { expiresAt } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return typeof expiresAt === 'number' && expiresAt > Date.now();
  } catch {
    return false;
  }
}

export function requireAdmin(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!verifyToken(token)) return res.status(401).json({ error: 'no autorizado' });
  next();
}
