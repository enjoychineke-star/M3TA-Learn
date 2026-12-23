// @ts-check
/**
 * M3taLearn — Third-Party Ecosystem Integrations UI.
 * Connects, disconnects, and synchronizes 8 providers:
 * Google Drive, Google Calendar, Zoom, Microsoft Teams, Notion, GitHub, Dropbox, OneDrive.
 */
(() => {
  'use strict';

  const shared = /** @type {any} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {any} */ (Reflect.get(window, 'M3Shell'));

  if (!shared || !shell) {
    throw new Error('config.js and shell.js must load before integrations.js');
  }

  const CONFIG = shared;
  const Shell = shell;

  const PROVIDER_ICONS = {
    google_drive: '<svg viewBox="0 0 24 24"><path fill="#4285F4" d="M8.2 2.5l5.5 9.5-2.8 4.8L5.4 7.3z"/><path fill="#34A853" d="M15.8 12l2.8 4.8H7.3l-2.8-4.8z"/><path fill="#FBBC05" d="M13.7 2.5h5.5l5.5 9.5h-5.5z"/></svg>',
    google_calendar: '<svg viewBox="0 0 24 24"><path fill="#4285F4" d="M19 4h-1V2h-2v2H8V2H6v2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V9h14v11z"/><path fill="#EA4335" d="M12 11h5v5h-5z"/></svg>',
    zoom: '<svg viewBox="0 0 24 24"><path fill="#2D8CFF" d="M4.5 5h11a2.5 2.5 0 0 1 2.5 2.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 2 16.5v-9A2.5 2.5 0 0 1 4.5 5zm14.5 4.5 5-3.5v12l-5-3.5v-5z"/></svg>',
    microsoft_teams: '<svg viewBox="0 0 24 24"><path fill="#5059C9" d="M19.5 7h-6a1.5 1.5 0 0 0-1.5 1.5v7a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5v-7A1.5 1.5 0 0 0 19.5 7z"/><circle cx="16.5" cy="4" r="2.5" fill="#5059C9"/><path fill="#7B83EB" d="M9.5 9h-5A1.5 1.5 0 0 0 3 10.5v8A1.5 1.5 0 0 0 4.5 20h5a1.5 1.5 0 0 0 1.5-1.5v-8A1.5 1.5 0 0 0 9.5 9z"/><circle cx="7" cy="5.5" r="3" fill="#7B83EB"/></svg>',
    notion: '<svg viewBox="0 0 24 24"><path fill="#FFF" d="M4.46 3.65l10.87-1.11a2.5 2.5 0 0 1 2.76 2.37l.79 13.91a2.5 2.5 0 0 1-2.36 2.64L5.65 22.56a2.5 2.5 0 0 1-2.64-2.36L2.22 6.29A2.5 2.5 0 0 1 4.46 3.65z"/><path fill="#000" d="M7 8h2l4 7V8h2v8h-2l-4-7v7H7z"/></svg>',
    github: '<svg viewBox="0 0 24 24"><path fill="#FFF" d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2c-3.3.7-4-1.6-4-1.6-.6-1.4-1.4-1.8-1.4-1.8-1.1-.7.1-.7.1-.7 1.2.1 1.9 1.3 1.9 1.3 1.1 1.8 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.3.5-2.4 1.2-3.2 0-.3-.5-1.5.1-3.2 0 0 1-.3 3.3 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.7.2 2.9.1 3.2.8.8 1.2 1.9 1.2 3.2 0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3"/></svg>',
    dropbox: '<svg viewBox="0 0 24 24"><path fill="#0061FF" d="M6 3.5 12 7.5 6 11.5 0 7.5zm12 0L24 7.5l-6 4-6-4zm-12 12L0 11.5l6-4 6 4zm12 0-6-4 6-4 6 4zm-6 1.2 6-4 5.3 3.5L12 21.5l-7.3-5.3L6 12.7z"/></svg>',
    onedrive: '<svg viewBox="0 0 24 24"><path fill="#0078D4" d="M19.4 11.5c-.2-.9-.7-1.7-1.4-2.3-1.2-1.1-2.9-1.5-4.5-1.1-.7-1.7-2.1-3.1-3.9-3.8C8 3.7 6.2 4 4.8 5.1 3.4 6.2 2.6 7.8 2.6 9.6c-.8.3-1.5.8-2 1.5-.7.9-1 2-1 3.1 0 2.9 2.3 5.2 5.2 5.2h14.3c2.7 0 4.9-2.2 4.9-4.9 0-1.8-1-3.5-2.6-4.3z"/></svg>',
  };

  const PROVIDER_DESCRIPTIONS = {
    google_drive: 'Export study summaries, solved past papers, and formula sheets directly to your Google Drive.',
    google_calendar: 'Sync daily revision plans, study timetable sessions, and exam dates automatically to your calendar.',
    zoom: 'Spin up 1-on-1 virtual AI tutor video sessions and host peer group study rooms.',
    microsoft_teams: 'Receive class announcement notifications, homework assignments, and study group invitations.',
    notion: 'Export syllabus progress, topic notes, and interactive revision card databases into your Notion workspace.',
    github: 'Back up your Python and algorithm solutions from the Code Evaluation playground to private repositories.',
    dropbox: 'Cloud backup for past paper PDFs, class worksheets, and handwritten math captures.',
    onedrive: 'Synchronize Microsoft Office lecture handouts, syllabus documents, and revision notes.',
  };

  /** @type {any[]} */
  let cachedProviders = [];

  async function request(method, path, body) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs ?? 15000);
    try {
      const headers = { Accept: 'application/json' };
      if (body) headers['Content-Type'] = 'application/json';
      const csrf = document.querySelector('meta[name="csrf-token"]');
      if (method !== 'GET' && csrf instanceof HTMLMetaElement && csrf.content) {
        headers['X-CSRF-Token'] = csrf.content;
      }

      const response = await fetch(`${CONFIG.apiBase}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text();
        return { ok: false, error: text };
      }
      return { ok: true, data: await response.json() };
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      window.clearTimeout(timer);
    }
  }

  function showNotice(msg, isError = false) {
    const el = document.getElementById('notice-msg');
    if (!el) return;
    el.hidden = false;
    el.className = isError ? 'notice notice--error' : 'notice notice--info';
    el.textContent = msg;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => {
      el.hidden = true;
    }, 6000);
  }

  async function loadProviders() {
    const grid = document.getElementById('providers-grid');
    if (!grid) return;

    const res = await request('GET', '/integrations');
    if (!res.ok) {
      grid.innerHTML = `<div class="cell-empty">Unable to load integrations: ${escapeHtml(res.error || 'Server error')}</div>`;
      return;
    }

    cachedProviders = res.data.providers || [];
    renderProvidersGrid();
  }

  function renderProvidersGrid() {
    const grid = document.getElementById('providers-grid');
    if (!grid) return;
    grid.innerHTML = '';

    cachedProviders.forEach((p) => {
      const card = document.createElement('div');
      card.className = 'integ-card';

      const iconHtml = PROVIDER_ICONS[p.provider] || '<span class="dot"></span>';
      const descText = PROVIDER_DESCRIPTIONS[p.provider] || 'Third-party productivity integration.';
      const statusBadge = p.connected
        ? '<span class="integ-status-badge integ-status-badge--connected">Connected</span>'
        : '<span class="integ-status-badge integ-status-badge--disconnected">Not Connected</span>';

      const metaInfo = p.connected
        ? `<div>Account: <strong>${escapeHtml(p.accountEmail || '')}</strong></div>
           <div>Last Synced: <strong>${p.lastSyncedAt ? new Date(p.lastSyncedAt).toLocaleString() : 'Just now'}</strong></div>`
        : `<div>Status: <strong>Available to connect</strong></div>`;

      const actionButtons = p.connected
        ? `<button type="button" class="btn btn--primary btn--sm btn-sync" data-provider="${p.provider}">Sync Now</button>
           <button type="button" class="btn btn--secondary btn--sm btn-disconnect" data-provider="${p.provider}">Disconnect</button>`
        : `<button type="button" class="btn btn--accent btn--sm btn-connect" data-provider="${p.provider}" data-name="${escapeHtml(p.name)}">Connect</button>`;

      card.innerHTML = `
        <div>
          <div class="integ-card__top">
            <div class="integ-card__icon-box">${iconHtml}</div>
            ${statusBadge}
          </div>
          <h3 class="integ-card__title">${escapeHtml(p.name)}</h3>
          <div class="integ-card__cat">${escapeHtml(p.category)}</div>
          <p class="integ-card__desc">${escapeHtml(descText)}</p>
        </div>
        <div>
          <div class="integ-card__meta">${metaInfo}</div>
          <div class="integ-card__actions">${actionButtons}</div>
        </div>
      `;
      grid.appendChild(card);
    });

    bindCardActions();
  }

  function bindCardActions() {
    // Connect Buttons
    document.querySelectorAll('.btn-connect').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const target = /** @type {HTMLElement} */ (e.currentTarget);
        const provider = target.dataset.provider || '';
        const name = target.dataset.name || 'Provider';
        openConnectModal(provider, name);
      });
    });

    // Sync Buttons
    document.querySelectorAll('.btn-sync').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const target = /** @type {HTMLButtonElement} */ (e.currentTarget);
        const provider = target.dataset.provider;
        if (!provider) return;
        target.disabled = true;
        target.textContent = 'Syncing...';
        try {
          const res = await request('POST', `/integrations/${provider}/sync`, {});
          if (res.ok) {
            showNotice(res.data.summary || `Synced with ${provider}!`);
            await loadProviders();
            await loadLogs();
          } else {
            showNotice(res.error || `Sync failed: ${provider}`, true);
          }
        } finally {
          target.disabled = false;
          target.textContent = 'Sync Now';
        }
      });
    });

    // Disconnect Buttons
    document.querySelectorAll('.btn-disconnect').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        const target = /** @type {HTMLButtonElement} */ (e.currentTarget);
        const provider = target.dataset.provider;
        if (!provider) return;
        if (!confirm(`Are you sure you want to disconnect this integration?`)) return;
        target.disabled = true;
        target.textContent = 'Disconnecting...';
        try {
          const res = await request('DELETE', `/integrations/${provider}`);
          if (res.ok) {
            showNotice(`Disconnected integration.`);
            await loadProviders();
            await loadLogs();
          } else {
            showNotice(res.error || `Disconnect failed`, true);
          }
        } finally {
          target.disabled = false;
          target.textContent = 'Disconnect';
        }
      });
    });
  }

  // Connect Modal Handling
  const modal = /** @type {HTMLDialogElement | null} */ (document.getElementById('connect-modal'));
  const modalClose = document.getElementById('modal-close');
  const modalCancel = document.getElementById('modal-cancel');
  const connectForm = /** @type {HTMLFormElement | null} */ (document.getElementById('connect-form'));

  function openConnectModal(provider, name) {
    if (!modal) return;
    const titleEl = document.getElementById('modal-provider-title');
    const descEl = document.getElementById('modal-provider-desc');
    const hiddenInput = /** @type {HTMLInputElement | null} */ (document.getElementById('connect-provider-id'));

    if (titleEl) titleEl.textContent = `Connect ${name}`;
    if (descEl) descEl.textContent = `Authorize M3taLearn to sync study data with your ${name} account.`;
    if (hiddenInput) hiddenInput.value = provider;

    if (typeof modal.showModal === 'function') {
      modal.showModal();
    } else {
      modal.setAttribute('open', 'true');
    }
  }

  function closeConnectModal() {
    if (!modal) return;
    if (typeof modal.close === 'function') modal.close();
    else modal.removeAttribute('open');
  }

  if (modalClose) modalClose.addEventListener('click', closeConnectModal);
  if (modalCancel) modalCancel.addEventListener('click', closeConnectModal);

  if (connectForm) {
    connectForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const emailInput = /** @type {HTMLInputElement | null} */ (document.getElementById('connect-email'));
      const nameInput = /** @type {HTMLInputElement | null} */ (document.getElementById('connect-name'));
      const providerInput = /** @type {HTMLInputElement | null} */ (document.getElementById('connect-provider-id'));

      const email = emailInput?.value.trim();
      const name = nameInput?.value.trim();
      const provider = providerInput?.value.trim();

      if (!email || !name || !provider) return;

      const submitBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('modal-submit'));
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Connecting...';
      }

      try {
        const res = await request('POST', `/integrations/${provider}/connect`, {
          accountEmail: email,
          accountName: name,
          scopes: [],
          settings: {},
        });

        if (res.ok) {
          closeConnectModal();
          showNotice(`Successfully connected ${res.data.name}!`);
          await loadProviders();
          await loadLogs();
        } else {
          showNotice(res.error || `Connection failed`, true);
        }
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Confirm Connection';
        }
      }
    });
  }

  async function loadLogs() {
    const tbody = document.getElementById('logs-tbody');
    if (!tbody) return;

    const res = await request('GET', '/integrations/logs?limit=15');
    if (!res.ok) {
      tbody.innerHTML = `<tr><td colspan="6" class="cell-empty">Unable to load activity logs.</td></tr>`;
      return;
    }

    const logs = res.data.logs || [];
    if (logs.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="cell-empty">No integration actions recorded yet. Connect a provider above to get started.</td></tr>`;
      return;
    }

    tbody.innerHTML = '';
    logs.forEach((log) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><strong>${escapeHtml(log.provider)}</strong></td>
        <td><code>${escapeHtml(log.action)}</code></td>
        <td>${log.itemsSynced}</td>
        <td><span class="pill-success">${escapeHtml(log.status)}</span></td>
        <td>${escapeHtml(log.summary)}</td>
        <td>${new Date(log.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  const refreshLogsBtn = document.getElementById('btn-refresh-logs');
  if (refreshLogsBtn) {
    refreshLogsBtn.addEventListener('click', () => loadLogs());
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Initialize
  Shell.init({ current: 'integrations' });
  loadProviders();
  loadLogs();
})();