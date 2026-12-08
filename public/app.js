const TOKEN_KEY = 'dashboard_token';
const REFRESH_MS = 10_000;

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || '',
  labels: {},
  apps: [],
  notices: [],
  feed: [],
  installs: [],
  tab: 'activity',
  timer: null,
};

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );

function labelFor(appId) {
  return state.labels[appId] || appId;
}

function relativeTime(ms) {
  if (!ms) return '—';
  const diff = Date.now() - ms;
  if (diff < 60_000) return 'hace unos segundos';
  if (diff < 3_600_000) return `hace ${Math.floor(diff / 60_000)} min`;
  if (diff < 86_400_000) return `hace ${Math.floor(diff / 3_600_000)} h`;
  return `hace ${Math.floor(diff / 86_400_000)} d`;
}

function absoluteTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'medium' });
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`/api/admin${path}`, {
    ...options,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (response.status === 401) {
    logout();
    throw new Error('sesión caducada');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `error ${response.status}`);
  return data;
}

// ------------------------------------------------------------------ sesión

function showLogin(message = '') {
  $('#login').hidden = false;
  $('#app').hidden = true;
  $('#loginStatus').textContent = message;
  $('#loginStatus').className = message ? 'form-status bad' : 'form-status';
}

function logout() {
  sessionStorage.removeItem(TOKEN_KEY);
  state.token = '';
  clearInterval(state.timer);
  showLogin();
}

function startTimer() {
  clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (document.visibilityState === 'visible') refreshCurrentTab();
  }, REFRESH_MS);
}

async function login(password) {
  const response = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'no se pudo entrar');
  state.token = data.token;
  sessionStorage.setItem(TOKEN_KEY, data.token);
  $('#login').hidden = true;
  $('#app').hidden = false;
  await loadAll();
  startTimer();
}

// ------------------------------------------------------------------ vista

function renderStats() {
  const totals = state.totals || {
    events: 0,
    errors: 0,
    fatal: 0,
    events24h: 0,
    errors24h: 0,
    notices: 0,
  };
  const cards = [
    ['Eventos 24 h', totals.events24h, ''],
    ['Errores 24 h', totals.errors24h, totals.errors24h ? '' : ''],
    ['Cierres fatales', totals.fatal, totals.fatal ? 'danger' : ''],
    ['Instalaciones', state.installs.length, ''],
    ['Avisos activos', totals.notices, ''],
  ];
  $('#stats').innerHTML = cards
    .map(
      ([label, value, tone]) =>
        `<div class="stat"><div class="stat-label">${label}</div><div class="stat-value ${tone}">${escapeHtml(value)}</div></div>`,
    )
    .join('');
  $('#topSubtitle').textContent = state.apps.length
    ? state.apps.map((app) => `${labelFor(app.appId)} · ${app.installs} inst.`).join('  |  ')
    : 'Sin actividad registrada todavía';
}

function renderAppFilters() {
  const select = $('#filterApp');
  const current = select.value;
  const options = ['<option value="">Todas las apps</option>']
    .concat(
      state.apps.map(
        (app) => `<option value="${escapeHtml(app.appId)}">${escapeHtml(labelFor(app.appId))}</option>`,
      ),
    )
    .join('');
  select.innerHTML = options;
  select.value = current;
}

function renderTargetChips() {
  const chips = $('#targetChips');
  const known = state.apps.map((app) => app.appId);
  const entries = [['*', 'Todos'], ...known.map((appId) => [appId, labelFor(appId)])];
  const previous = new Set(
    [...chips.querySelectorAll('input:checked')].map((input) => input.value),
  );
  chips.innerHTML = entries
    .map(
      ([value, label]) =>
        `<label class="chip"><input type="checkbox" value="${escapeHtml(value)}" ${
          previous.has(value) ? 'checked' : ''
        } />${escapeHtml(label)}</label>`,
    )
    .join('');
}

function renderFeed() {
  const feed = $('#feed');
  if (!state.feed.length) {
    feed.innerHTML = '<p class="empty">Nada por aquí. Los eventos aparecerán en cuanto las apps envíen datos.</p>';
    return;
  }
  feed.innerHTML = state.feed
    .map((item) => {
      if (item.kind === 'event') {
        const title = item.event === 'feature' ? `feature · ${item.props?.name ?? ''}` : item.event;
        const props = Object.entries(item.props || {});
        return `<details class="feed-row">
          <summary>
            <span class="badge event">evento</span>
            <span class="feed-main">
              <span class="feed-title">${escapeHtml(title)}</span>
              <span class="feed-meta">
                <span>${escapeHtml(labelFor(item.appId))} ${escapeHtml(item.versionName)}</span>
                <span class="mono">${escapeHtml((item.installId || '').slice(0, 8))}</span>
              </span>
            </span>
            <span class="feed-time" title="${escapeHtml(absoluteTime(item.receivedAt))}">${relativeTime(item.receivedAt)}</span>
          </summary>
          <div class="feed-body">
            <dl class="kv">
              <dt>appId</dt><dd>${escapeHtml(item.appId)}</dd>
              <dt>installId</dt><dd>${escapeHtml(item.installId)}</dd>
              <dt>versión</dt><dd>${escapeHtml(item.versionName)} · sdk ${escapeHtml(item.sdk ?? '—')}</dd>
              <dt>franja</dt><dd>${escapeHtml(item.hour)}</dd>
            </dl>
            ${props.length ? `<pre>${escapeHtml(JSON.stringify(Object.fromEntries(props), null, 2))}</pre>` : ''}
          </div>
        </details>`;
      }
      return `<details class="feed-row">
        <summary>
          <span class="badge error">${item.fatal ? 'fatal' : 'error'}</span>
          <span class="feed-main">
            <span class="feed-title">${escapeHtml(item.type || 'excepción')}</span>
            <span class="feed-meta">
              <span>${escapeHtml(labelFor(item.appId))} ${escapeHtml(item.versionName)}</span>
              <span class="mono">${escapeHtml((item.installId || '').slice(0, 8))}</span>
              <span>${escapeHtml(item.where || 'sin contexto')}</span>
            </span>
          </span>
          <span class="feed-time" title="${escapeHtml(absoluteTime(item.receivedAt))}">${relativeTime(item.receivedAt)}</span>
        </summary>
        <div class="feed-body">
          <dl class="kv">
            <dt>mensaje</dt><dd>${escapeHtml(item.message || '(vacío)')}</dd>
            <dt>installId</dt><dd>${escapeHtml(item.installId)}</dd>
            <dt>appId</dt><dd>${escapeHtml(item.appId)}</dd>
            <dt>dónde</dt><dd>${escapeHtml(item.where)}</dd>
            <dt>franja</dt><dd>${escapeHtml(item.hour)}</dd>
          </dl>
          ${item.stack ? `<pre>${escapeHtml(item.stack)}</pre>` : ''}
        </div>
      </details>`;
    })
    .join('');
}

function targetSummary(notice) {
  const apps = (notice.appIds || ['*']).map((appId) => (appId === '*' ? 'todas' : labelFor(appId)));
  const parts = [apps.join(', ')];
  if (notice.installIds?.length) parts.push(`${notice.installIds.length} installId(s)`);
  if (notice.minVersion) parts.push(`≥ v${notice.minVersion}`);
  if (notice.maxVersion) parts.push(`≤ v${notice.maxVersion}`);
  if (notice.expiresAt) parts.push(`expira ${absoluteTime(notice.expiresAt)}`);
  return parts.join(' · ');
}

function renderNotices() {
  const list = $('#noticeList');
  if (!state.notices.length) {
    list.innerHTML = '<p class="empty">Todavía no hay avisos.</p>';
    return;
  }
  list.innerHTML = state.notices
    .map(
      (notice) => `<article class="notice-card ${notice.active === false ? 'off' : ''}">
        <div class="notice-top">
          <span class="badge ${escapeHtml(notice.level)}">${escapeHtml(notice.level)}</span>
          ${notice.active === false ? '<span class="badge off">inactivo</span>' : ''}
          <h3>${escapeHtml(notice.title)}</h3>
          <span class="muted small mono">${escapeHtml(notice.id)}</span>
        </div>
        ${notice.body ? `<div class="notice-body">${escapeHtml(notice.body)}</div>` : ''}
        ${notice.url ? `<div class="small"><a href="${escapeHtml(notice.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(notice.url)}</a></div>` : ''}
        <div class="notice-meta">
          <span>${escapeHtml(targetSummary(notice))}</span>
          <span>creado ${relativeTime(notice.createdAt)}</span>
        </div>
        <div class="notice-actions">
          <button class="btn ghost" data-action="toggle" data-id="${escapeHtml(notice.id)}">${
            notice.active === false ? 'Activar' : 'Desactivar'
          }</button>
          <button class="btn ghost danger" data-action="delete" data-id="${escapeHtml(notice.id)}">Eliminar</button>
        </div>
      </article>`,
    )
    .join('');
}

function renderInstalls() {
  const rows = $('#installRows');
  if (!state.installs.length) {
    rows.innerHTML = '<tr><td colspan="6" class="empty">Aún no hay instalaciones registradas.</td></tr>';
    return;
  }
  rows.innerHTML = state.installs
    .map(
      (item) => `<tr>
        <td class="mono">${escapeHtml(item.installId)}</td>
        <td>${escapeHtml(labelFor(item.appId))}</td>
        <td>${escapeHtml(item.versionName || '—')}</td>
        <td>${item.events}</td>
        <td>${item.errors}</td>
        <td title="${escapeHtml(absoluteTime(item.lastSeen))}">${relativeTime(item.lastSeen)}</td>
      </tr>`,
    )
    .join('');
}

// ------------------------------------------------------------------ carga de datos

async function loadActivity() {
  const params = new URLSearchParams({ limit: '150', kind: $('#filterKind').value });
  if ($('#filterApp').value) params.set('appId', $('#filterApp').value);
  const installId = $('#filterInstall').value.trim();
  if (installId) params.set('installId', installId);
  const { feed } = await api(`/feed?${params}`);
  state.feed = feed;
  renderFeed();
}

async function loadAll() {
  try {
    const overview = await api('/overview');
    state.labels = overview.labels || {};
    state.apps = overview.apps || [];
    state.totals = overview.totals;
    renderStats();
    renderAppFilters();
    renderTargetChips();

    const [{ notices }, { installs }] = await Promise.all([api('/notices'), api('/installs')]);
    state.notices = notices;
    state.installs = installs;
    renderNotices();
    renderInstalls();
    renderStats();
    await loadActivity();
  } catch (error) {
    if (state.token) console.error(error);
  }
}

async function refreshCurrentTab() {
  if (!state.token) return;
  try {
    if (state.tab === 'activity') await loadActivity();
    else if (state.tab === 'notices') {
      const [{ notices }, overview] = await Promise.all([api('/notices'), api('/overview')]);
      state.notices = notices;
      state.totals = overview.totals;
      renderNotices();
      renderStats();
    } else {
      const { installs } = await api('/installs');
      state.installs = installs;
      renderInstalls();
    }
  } catch {
    // sesión caducada: api() ya mostró el login
  }
}

// ------------------------------------------------------------------ eventos de UI

$('#loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  button.disabled = true;
  $('#loginStatus').textContent = 'Comprobando…';
  $('#loginStatus').className = 'form-status';
  try {
    await login(event.target.password.value);
  } catch (error) {
    showLogin(error.message);
  } finally {
    button.disabled = false;
  }
});

$('#logoutBtn').addEventListener('click', logout);
$('#refreshBtn').addEventListener('click', loadAll);

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((item) => item.classList.toggle('active', item === tab));
    state.tab = tab.dataset.tab;
    ['activity', 'notices', 'installs'].forEach((name) => {
      $(`#tab-${name}`).hidden = name !== state.tab;
    });
    refreshCurrentTab();
  });
});

['#filterApp', '#filterKind'].forEach((selector) =>
  $(selector).addEventListener('change', () => loadActivity().catch(() => {})),
);
let searchTimer;
$('#filterInstall').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadActivity().catch(() => {}), 300);
});

$('#targetChips').addEventListener('change', (event) => {
  const chips = [...$('#targetChips').querySelectorAll('input')];
  if (event.target.value === '*' && event.target.checked) {
    chips.forEach((input) => {
      if (input.value !== '*') input.checked = false;
    });
  }
  if (event.target.value !== '*' && event.target.checked) {
    chips.forEach((input) => {
      if (input.value === '*') input.checked = false;
    });
  }
});

$('#noticeForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const status = $('#formStatus');
  const button = form.querySelector('button[type="submit"]');
  const appIds = [...form.querySelectorAll('#targetChips input:checked')].map((input) => input.value);
  const extra = form.extraAppId.value.trim();
  if (extra) appIds.push(extra);
  if (!appIds.length) appIds.push('*');

  const body = {
    title: form.title.value.trim(),
    body: form.body.value,
    level: form.level.value,
    url: form.url.value.trim(),
    appIds,
    installIds: form.installIds.value
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    minVersion: form.minVersion.value.trim(),
    maxVersion: form.maxVersion.value.trim(),
  };
  if (form.expiresAt.value) body.expiresAt = new Date(form.expiresAt.value).getTime();

  button.disabled = true;
  status.textContent = 'Publicando…';
  status.className = 'form-status';
  try {
    await api('/notices', { method: 'POST', body });
    form.reset();
    $('#targetChips').querySelectorAll('input').forEach((input) => {
      input.checked = false;
    });
    status.textContent = 'Aviso publicado. Las apps lo verán en su próxima consulta (máx. 10 min).';
    status.className = 'form-status ok';
    const [{ notices }, overview] = await Promise.all([api('/notices'), api('/overview')]);
    state.notices = notices;
    state.totals = overview.totals;
    renderNotices();
    renderStats();
  } catch (error) {
    status.textContent = error.message;
    status.className = 'form-status bad';
  } finally {
    button.disabled = false;
  }
});

$('#noticeList').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  if (button.dataset.action === 'delete' && !confirm('¿Eliminar este aviso definitivamente?')) return;
  try {
    if (button.dataset.action === 'delete') {
      await api(`/notices/${button.dataset.id}`, { method: 'DELETE' });
    } else {
      const notice = state.notices.find((item) => item.id === button.dataset.id);
      await api(`/notices/${button.dataset.id}`, {
        method: 'PATCH',
        body: { active: notice.active === false },
      });
    }
    const [{ notices }, overview] = await Promise.all([api('/notices'), api('/overview')]);
    state.notices = notices;
    state.totals = overview.totals;
    renderNotices();
    renderStats();
  } catch (error) {
    alert(error.message);
  }
});

// ------------------------------------------------------------------ arranque

(async function boot() {
  if (!state.token) return showLogin();
  const { valid } = await fetch('/api/admin/session', {
    headers: { Authorization: `Bearer ${state.token}` },
  })
    .then((response) => response.json())
    .catch(() => ({ valid: false }));
  if (!valid) return showLogin('La sesión caducó, vuelve a entrar.');
  $('#login').hidden = true;
  $('#app').hidden = false;
  await loadAll();
  startTimer();
})();
