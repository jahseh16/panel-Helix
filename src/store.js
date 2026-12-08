import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, 'data');

const NOTICES_FILE = path.join(DATA_DIR, 'notices.json');
const APPS_FILE = path.join(DATA_DIR, 'apps.json');
const LOG_FILES = {
  event: path.join(DATA_DIR, 'events.jsonl'),
  error: path.join(DATA_DIR, 'errors.jsonl'),
};

// Al pasar este tamaño el log se rota a <nombre>.1 (se sobrescribe el anterior).
const MAX_LOG_BYTES = 8 * 1024 * 1024;

let notices = [];
let apps = {};
const queues = new Map();

function enqueue(key, task) {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  queues.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2));
  await fs.rename(tmp, file);
}

async function appendLine(file, record) {
  const line = `${JSON.stringify(record)}\n`;
  try {
    const { size } = await fs.stat(file);
    if (size > MAX_LOG_BYTES) await fs.rename(file, `${file}.1`);
  } catch {
    // el archivo aún no existe
  }
  await fs.appendFile(file, line);
}

async function readLines(file, limit) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // línea truncada por una caída del proceso: se ignora
    }
  }
  return out;
}

export const store = {
  async init() {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const loaded = await readJson(NOTICES_FILE, []);
    notices = Array.isArray(loaded) ? loaded : [];
    apps = await readJson(APPS_FILE, {});
    if (!apps || typeof apps !== 'object' || Array.isArray(apps)) apps = {};
  },

  listNotices() {
    return notices.map((notice) => ({ ...notice }));
  },

  async addNotice(notice) {
    notices = [notice, ...notices];
    await writeJson(NOTICES_FILE, notices);
    return notice;
  },

  async updateNotice(id, patch) {
    const index = notices.findIndex((notice) => notice.id === id);
    if (index < 0) return null;
    notices[index] = { ...notices[index], ...patch, id };
    await writeJson(NOTICES_FILE, notices);
    return notices[index];
  },

  async removeNotice(id) {
    const before = notices.length;
    notices = notices.filter((notice) => notice.id !== id);
    if (notices.length === before) return false;
    await writeJson(NOTICES_FILE, notices);
    return true;
  },

  /** Eventos y errores van a JSONL: append barato y sin reescribir el archivo entero. */
  async addLog(kind, record) {
    const file = LOG_FILES[kind];
    if (!file) throw new Error(`kind desconocido: ${kind}`);
    return enqueue(kind, () => appendLine(file, record));
  },

  async readLogs(kind, limit = 200) {
    const file = LOG_FILES[kind];
    if (!file) return [];
    const records = await readLines(file, limit);
    return records.reverse();
  },

  /** Etiquetas legibles por applicationId (editable a mano en data/apps.json). */
  apps() {
    return { ...apps };
  },
};
