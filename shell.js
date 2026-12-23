// @ts-check
/**
 * M3taLearn — app shell shared by every signed-in page: sidebar, topbar, mobile drawer,
 * sign out and toasts.
 *
 * A page provides three empty containers (<aside id="side">, <div id="scrim" hidden>,
 * <header id="topbar">) and calls M3Shell.mount({ current }). Everything is built with DOM APIs;
 * no markup string ever reaches innerHTML (the icon sprite is parsed as XML from a constant).
 *
 * Needs (loaded first): config.js
 * Exposes `window.M3Shell`: mount, setUser, loadUser, toast, redirectToLogin, dom { h, icon }.
 *
 * Endpoint contract (JSON, cookies via credentials: same-origin):
 *   GET  {apiBase}/me           → 200 { name: string } · 401 not signed in
 *   POST {authBase}/logout      → 204
 */
(() => {
  'use strict';

  /**
   * @typedef {{ useMock: boolean, apiBase: string, authBase: string, loginUrl: string, dashboardUrl: string, tutorUrl: string, onboardingUrl: string, plannerUrl: string, quizUrl: string, analyticsUrl: string, classesUrl: string, teacherUrl: string, adminUrl: string, moduleUrl: string, mockSessionKey: string, requestTimeoutMs: number }} SharedConfig
   * @typedef {{ id: string, label: string, icon: string, href: string }} NavItem
   * @typedef {{ code: 'unauthorized' | 'network' | 'server', message: string }} ShellError
   * @typedef {'student' | 'teacher' | 'admin'} Role
   * @typedef {{ ok: true, data: { name: string, role: Role } } | { ok: false, error: ShellError }} UserResult
   * @typedef {{ ok: true } | { ok: false, error: ShellError }} VoidResult
   * @typedef {{ current: string }} MountOptions
   */

  /** @type {SharedConfig | undefined} */
  const maybeConfig = /** @type {SharedConfig | undefined} */ (Reflect.get(window, 'M3Config'));
  if (!maybeConfig) throw new Error('config.js must load before shell.js');
  /** @type {SharedConfig} */
  const SHARED = maybeConfig;

  const SVG_NS = 'http://www.w3.org/2000/svg';

  /** @type {readonly NavItem[]} */
  /** Student sections. Teachers get TEACHER_NAV. The role always comes from the server; the browser cannot choose it. */
  const NAV = [
    { id: 'dashboard', label: 'Dashboard', icon: 'i-dashboard', href: SHARED.dashboardUrl },
    { id: 'assessment', label: 'Assessment', icon: 'i-quiz', href: 'assessment.html' },
    { id: 'study-plan', label: 'Study plan', icon: 'i-calendar', href: SHARED.plannerUrl },
    { id: 'quizzes', label: 'Quizzes', icon: 'i-quiz', href: SHARED.quizUrl },
    { id: 'analytics', label: 'Analytics', icon: 'i-analytics', href: SHARED.analyticsUrl },
    { id: 'ai-tutor', label: 'AI Tutor', icon: 'i-tutor', href: SHARED.tutorUrl },
    { id: 'notes', label: 'Notes', icon: 'i-notes', href: SHARED.notesUrl || 'notes.html' },
    { id: 'flashcards', label: 'Flashcards', icon: 'i-cards', href: SHARED.flashcardsUrl || 'flashcards.html' },
    { id: 'classes', label: 'My classes', icon: 'i-class', href: SHARED.classesUrl },
    { id: 'universities', label: 'Campus & Courseware', icon: 'i-class', href: SHARED.universitiesUrl || 'universities.html' },
    { id: 'community', label: 'Community', icon: 'i-community', href: `${SHARED.moduleUrl}?m=community` },
    { id: 'integrations', label: 'Integrations', icon: 'i-plug', href: 'integrations.html' },
    { id: 'subscriptions', label: 'Plans & Billing', icon: 'i-spark', href: SHARED.subscriptionsUrl || 'subscriptions.html' },
    { id: 'settings', label: 'Settings', icon: 'i-settings', href: `${SHARED.moduleUrl}?m=settings` },
  ];

  const TEACHER_NAV = [
    { id: 'teacher', label: 'Teacher dashboard', icon: 'i-class', href: SHARED.teacherUrl },
    { id: 'universities', label: 'Campus & Courseware', icon: 'i-class', href: SHARED.universitiesUrl || 'universities.html' },
    { id: 'subscriptions', label: 'Plans & Billing', icon: 'i-spark', href: SHARED.subscriptionsUrl || 'subscriptions.html' },
    { id: 'settings', label: 'Settings', icon: 'i-settings', href: `${SHARED.moduleUrl}?m=settings` },
  ];

  const ADMIN_NAV = [
    { id: 'admin', label: 'Admin dashboard', icon: 'i-admin', href: SHARED.adminUrl },
    { id: 'universities', label: 'University Portal', icon: 'i-class', href: SHARED.universitiesUrl || 'universities.html' },
    { id: 'subscriptions', label: 'Plans & Billing', icon: 'i-spark', href: SHARED.subscriptionsUrl || 'subscriptions.html' },
    { id: 'settings', label: 'Settings', icon: 'i-settings', href: `${SHARED.moduleUrl}?m=settings` },
  ];

  /** @type {Readonly<Record<Role, string>>} */
  const ROLE_LABEL = Object.freeze({ student: 'Student', teacher: 'Teacher', admin: 'Admin' });

  /** Extra icons, added to the shared sprite. */
  const EXTRA_SYMBOLS = `<symbol id="i-class" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.5h18v11H3z"/><path d="M8 20.5h8M12 16.5v4"/><path d="M7 10h6M7 13h4"/></symbol><symbol id="i-spark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/></symbol><symbol id="i-admin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4.5 6v5.500c0 4.300 3 7.700 7.500 9.500 4.500-1.800 7.500-5.200 7.500-9.500V6L12 3Z"/><path d="m9 12 2.200 2.200L15.500 10"/></symbol><symbol id="i-plug" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v6m-4-6v6m-2 4h12a2 2 0 0 1 2 2v2a4 4 0 0 1-4 4h-2v4h-4v-4H8a4 4 0 0 1-4-4v-2a2 2 0 0 1 2-2Z"/></symbol>`;

  /** @type {Role} */
  let currentRole = 'student';
  let currentSection = '';

  /* The icons every signed-in page shares. Pages keep their own page-specific icons inline. */
  const SPRITE_SYMBOLS = `<symbol id="m3-mark" viewBox="0 0 100 67">
      <path d="M7 58V9l23 24L53 9v49M66 9h27L77 29h8l9 10v10l-8 9H66" fill="none" stroke="currentColor" stroke-width="8" stroke-linejoin="miter" stroke-miterlimit="6"/>
    </symbol>
<symbol id="i-dashboard" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="7" height="8" rx="2"/><rect x="13.5" y="3.5" width="7" height="5" rx="2"/><rect x="13.5" y="11.5" width="7" height="9" rx="2"/><rect x="3.5" y="14.5" width="7" height="6" rx="2"/></symbol>
<symbol id="i-calendar" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/></symbol>
<symbol id="i-quiz" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8.5 12 2.5 2.5 4.5-5"/></symbol>
<symbol id="i-analytics" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 20V10M12 20V4M19 20v-7"/></symbol>
<symbol id="i-tutor" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a7.5 7.5 0 0 1-11 6.6L4 20l1.4-4.6A7.5 7.5 0 1 1 20 12Z"/><path d="M9 11.5h6M9 14.5h3.5"/></symbol>
<symbol id="i-notes" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h8l4 4V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/><path d="M14.5 3.5V8H19M9 13h6M9 16.5h4"/></symbol>
<symbol id="i-cards" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="8" width="14" height="11" rx="2.5"/><path d="M7 5h12.5A1.5 1.5 0 0 1 21 6.5V15"/></symbol>
<symbol id="i-community" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8.5" r="3.2"/><path d="M3 20c.5-3.4 3-5.2 6-5.2s5.5 1.8 6 5.2"/><circle cx="17" cy="9.5" r="2.5"/><path d="M17.5 14.6c2 .3 3.2 1.8 3.5 4.4"/></symbol>
<symbol id="i-settings" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></symbol>
<symbol id="i-logout" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4H6.500A2.500 2.500 0 0 0 4 6.500v11A2.500 2.500 0 0 0 6.500 20H10M15 8l4 4-4 4M19 12H9"/></symbol>
<symbol id="i-menu" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></symbol>
<symbol id="i-close" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></symbol>
<symbol id="i-alert" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.200v.1"/></symbol>
<symbol id="i-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.500 4.500 4.500L19 7.500"/></symbol>
<symbol id="i-refresh" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.300 5.700M20 5v6h-6"/></symbol>
<symbol id="i-send" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5m-6 6 6-6 6 6"/></symbol>
<symbol id="i-stop" viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2.2" fill="currentColor"/></symbol>
<symbol id="i-plus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></symbol>
<symbol id="i-arrow-down" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14m-6-6 6 6 6-6"/></symbol>`;

  /* ======================================================================
     DOM helpers
     ====================================================================== */

  /**
   * @param {string} tag
   * @param {string} [className]
   * @param {string} [text]
   * @returns {HTMLElement}
   */
  function h(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** @param {string} id sprite symbol id @returns {SVGSVGElement} */
  function icon(id) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', `#${id}`);
    svg.appendChild(use);
    return svg;
  }

  /** @param {string} className @param {string} label @returns {HTMLButtonElement} */
  function iconButton(className, label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.setAttribute('aria-label', label);
    return btn;
  }

  function installSprite() {
    if (document.getElementById('m3-shell-sprite')) return;
    const xml = `<svg xmlns="${SVG_NS}" id="m3-shell-sprite" class="sprite" aria-hidden="true" focusable="false">${SPRITE_SYMBOLS}${EXTRA_SYMBOLS}</svg>`;
    const parsed = new DOMParser().parseFromString(xml, 'image/svg+xml');
    const root = parsed.documentElement;
    if (root.nodeName !== 'svg') throw new Error('The shell icon sprite failed to parse');
    document.body.prepend(document.importNode(root, true));
  }

  /** @param {string} id @returns {HTMLElement} */
  function required(id) {
    const node = document.getElementById(id);
    if (!(node instanceof HTMLElement)) throw new Error(`The page must provide #${id}`);
    return node;
  }

  /* ======================================================================
     Toasts
     ====================================================================== */

  /** @param {string} message */
  function toast(message) {
    let host = document.getElementById('toasts');
    if (!(host instanceof HTMLElement)) {
      host = h('div', 'toasts');
      host.id = 'toasts';
      host.setAttribute('aria-live', 'polite');
      document.body.appendChild(host);
    }
    const item = h('div', 'toast', message);
    item.setAttribute('role', 'status');
    host.appendChild(item);
    window.setTimeout(() => item.remove(), 4200);
  }

  /* ======================================================================
     Announcements from the admins
     ====================================================================== */

  const MOCK_ANNOUNCEMENTS_KEY = 'm3ta.admin.mock.v1';
  const DISMISSED_KEY = 'm3ta.announcements.dismissed';
  const MAX_BANNERS = 3;

  /** @typedef {{ id: string, title: string, body: string, level: 'info' | 'important' }} Notice */

  /** @param {unknown} raw @returns {Notice[]} Only well-formed entries; anything odd is dropped. */
  function parseNotices(raw) {
    if (!Array.isArray(raw)) return [];
    /** @type {Notice[]} */
    const out = [];
    for (const item of raw.slice(0, 20)) {
      if (!isRecord(item)) continue;
      const { id, title, body, level } = item;
      if (typeof id !== 'string' || id.length === 0 || id.length > 64) continue;
      if (typeof title !== 'string' || title.trim().length === 0 || title.length > 80) continue;
      if (typeof body !== 'string' || body.trim().length === 0 || body.length > 600) continue;
      if (level !== 'info' && level !== 'important') continue;
      out.push({ id, title, body, level });
    }
    return out;
  }

  /**
   * Live announcements meant for this person. In demo mode they come from the admin page's demo data
   * (only for the same browser tab session); a real server answers GET {apiBase}/announcements with
   * { announcements: [{ id, title, body, level }] } already filtered for the signed-in person.
   * @param {Role} role @returns {Promise<Notice[]>}
   */
  async function fetchNotices(role) {
    if (SHARED.useMock) {
      try {
        const raw = window.sessionStorage.getItem(MOCK_ANNOUNCEMENTS_KEY);
        const store = raw ? /** @type {unknown} */ (JSON.parse(raw)) : null;
        if (!isRecord(store) || !Array.isArray(store.announcements)) return [];
        return parseNotices(store.announcements.filter((a) => isRecord(a) && a.status === 'live'
          && (a.audience === 'everyone' || (a.audience === 'teachers' && role === 'teacher') || (a.audience === 'students' && role === 'student'))));
      } catch {
        return [];
      }
    }
    const result = await request('GET', `${SHARED.apiBase}/announcements`);
    return result.ok && isRecord(result.data) ? parseNotices(result.data.announcements) : [];
  }

  /** @returns {string[]} ids this browser has dismissed */
  function dismissedIds() {
    try {
      const parsed = /** @type {unknown} */ (JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? '[]'));
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string').slice(-200) : [];
    } catch {
      return [];
    }
  }

  /** @param {string} id */
  function dismiss(id) {
    try {
      window.localStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissedIds(), id].slice(-200)));
    } catch {
      /* storage blocked: it comes back next visit */
    }
  }

  /** Shows live announcements as banners at the top of the page. Admins manage them, so they do not see them. @param {Role} role */
  async function showAnnouncements(role) {
    const main = document.getElementById('main');
    if (!(main instanceof HTMLElement)) return;
    document.getElementById('announcements')?.remove();
    if (role === 'admin') return;
    const seen = new Set(dismissedIds());
    const notices = (await fetchNotices(role)).filter((n) => !seen.has(n.id)).slice(0, MAX_BANNERS);
    document.getElementById('announcements')?.remove();
    if (notices.length === 0) return;
    const wrap = h('div', 'announce-wrap');
    wrap.id = 'announcements';
    for (const n of notices) {
      const banner = h('section', `announce announce--${n.level}`);
      banner.setAttribute('aria-label', `Announcement: ${n.title}`);
      const text = h('div', 'announce__text');
      text.append(h('strong', undefined, n.title), h('p', undefined, n.body));
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'announce__close';
      close.setAttribute('aria-label', `Dismiss announcement: ${n.title}`);
      close.appendChild(icon('i-close'));
      close.addEventListener('click', () => {
        dismiss(n.id);
        banner.remove();
        if (wrap.childElementCount === 0) wrap.remove();
        main.focus({ preventScroll: true });
      });
      banner.append(icon(n.level === 'important' ? 'i-alert' : 'i-spark'), text, close);
      wrap.append(banner);
    }
    main.prepend(wrap);
  }

  /* ======================================================================
     Session, user and sign out
     ====================================================================== */

  /** @type {Record<ShellError['code'], string>} */
  const ERROR_MESSAGES = {
    unauthorized: 'Your session ended. Sign in again to continue.',
    network: 'We couldn\'t reach M3taLearn. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
  };

  /** @param {ShellError['code']} code @returns {{ ok: false, error: ShellError }} */
  function fail(code) {
    return { ok: false, error: { code, message: ERROR_MESSAGES[code] } };
  }

  /** @param {unknown} v @returns {v is Record<string, unknown>} */
  const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

  /** @param {unknown} v @returns {Role} Anything that is not exactly "teacher" or "admin" is a student. */
  const toRole = (v) => (v === 'teacher' || v === 'admin' ? v : 'student');

  /** Demo only: who the mock sign-in said is signed in. @returns {{ name: string, role: Role } | null} */
  function readMockSession() {
    try {
      const raw = window.sessionStorage.getItem(SHARED.mockSessionKey);
      if (!raw) return null;
      const parsed = /** @type {unknown} */ (JSON.parse(raw));
      if (isRecord(parsed) && typeof parsed.name === 'string' && parsed.name.trim().length > 0) {
        return { name: parsed.name.slice(0, 80), role: toRole(parsed.role) };
      }
    } catch {
      /* corrupt or blocked storage: treat as signed out */
    }
    return null;
  }

  /**
   * @param {'GET' | 'POST'} method
   * @param {string} url
   * @returns {Promise<{ ok: true, data: unknown } | { ok: false, error: ShellError }>}
   */
  async function request(method, url) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), SHARED.requestTimeoutMs);
    try {
      /** @type {Record<string, string>} */
      const headers = { Accept: 'application/json' };
      const csrf = document.querySelector('meta[name="csrf-token"]');
      if (method !== 'GET' && csrf instanceof HTMLMetaElement && csrf.content) headers['X-CSRF-Token'] = csrf.content;
      const response = await fetch(url, { method, headers, credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
      if (response.status === 401 || response.status === 403) return fail('unauthorized');
      if (!response.ok) return fail('server');
      /** @type {unknown} */
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      return { ok: true, data: payload };
    } catch {
      return fail('network');
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** @returns {Promise<UserResult>} */
  async function loadUser() {
    if (SHARED.useMock) {
      const session = readMockSession();
      if (!session) return fail('unauthorized');
      applyRole(session.role);
      void showAnnouncements(session.role);
      return { ok: true, data: session };
    }
    const result = await request('GET', `${SHARED.apiBase}/me`);
    if (!result.ok) return result;
    if (isRecord(result.data) && typeof result.data.name === 'string' && result.data.name.trim().length > 0) {
      const role = toRole(result.data.role);
      applyRole(role);
      void showAnnouncements(role);
      return { ok: true, data: { name: result.data.name.slice(0, 80), role } };
    }
    return fail('server');
  }

  /** @returns {Promise<VoidResult>} */
  async function signOut() {
    if (SHARED.useMock) {
      try {
        window.sessionStorage.removeItem(SHARED.mockSessionKey);
      } catch {
        /* nothing to clear */
      }
      return { ok: true };
    }
    const result = await request('POST', `${SHARED.authBase}/logout`);
    return result.ok ? { ok: true } : result;
  }

  function redirectToLogin() {
    window.location.replace(SHARED.loginUrl);
  }

  /** @param {string} name */
  function initials(name) {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    const letters = parts.length > 1 ? `${parts[0]?.charAt(0) ?? ''}${parts[parts.length - 1]?.charAt(0) ?? ''}` : (parts[0] ?? '?').slice(0, 2);
    return letters.toUpperCase();
  }

  /** @param {string} name */
  function setUser(name) {
    required('user-name').textContent = name;
    required('user-avatar').textContent = initials(name);
  }

  function refreshDate() {
    required('today-label').textContent = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  }

  /* ======================================================================
     Sidebar, topbar, drawer
     ====================================================================== */

  /** @param {Role} role @returns {string} */
  const homeFor = (role) => (role === 'admin' ? SHARED.adminUrl : role === 'teacher' ? SHARED.teacherUrl : SHARED.dashboardUrl);

  /** @param {Role} role @returns {readonly NavItem[]} */
  const navFor = (role) => (role === 'admin' ? ADMIN_NAV : role === 'teacher' ? TEACHER_NAV : NAV);

  /** @param {HTMLElement} nav @param {string} current */
  function renderNav(nav, current) {
    nav.replaceChildren();
    for (const item of navFor(currentRole)) {
      const link = document.createElement('a');
      link.className = 'nav__item';
      link.href = item.href;
      if (item.id === current) link.setAttribute('aria-current', 'page');
      link.append(icon(item.icon), h('span', undefined, item.label));
      nav.appendChild(link);
    }
  }

  /**
   * Called once the server has said who is signed in: shows the right sidebar, home link and role label.
   * @param {Role} role
   */
  function applyRole(role) {
    if (role === currentRole && document.getElementById('nav')?.childElementCount) {
      const label = document.getElementById('user-role');
      if (label) label.textContent = ROLE_LABEL[role];
      return;
    }
    currentRole = role;
    const nav = document.getElementById('nav');
    if (nav instanceof HTMLElement) renderNav(nav, currentSection);
    const brand = document.getElementById('brand-link');
    if (brand instanceof HTMLAnchorElement) brand.href = homeFor(role);
    const label = document.getElementById('user-role');
    if (label) label.textContent = ROLE_LABEL[role];
  }

  /** @param {HTMLElement} side @param {string} current */
  function buildSidebar(side, current) {
    side.replaceChildren();

    const top = h('div', 'side__top');
    const brand = document.createElement('a');
    brand.className = 'brand';
    brand.id = 'brand-link';
    brand.href = homeFor(currentRole);
    brand.setAttribute('aria-label', 'M3TA DEVS, home');
    const mark = icon('m3-mark');
    mark.setAttribute('class', 'brand__mark');
    const word = h('span', 'brand__word', 'M3TA');
    word.appendChild(h('small', undefined, 'DEVS'));
    brand.append(mark, word);
    const close = iconButton('icon-btn side__close', 'Close menu');
    close.id = 'side-close';
    close.appendChild(icon('i-close'));
    top.append(brand, close);

    const nav = h('nav', 'nav');
    nav.id = 'nav';
    nav.setAttribute('aria-label', 'Sections');
    renderNav(nav, current);

    const tour = document.createElement('a');
    tour.className = 'side__tour';
    tour.href = SHARED.onboardingUrl;
    tour.append(icon('i-refresh'), h('span', undefined, 'Replay welcome tour'));

    side.append(top, nav, h('p', 'side__note', 'More sections unlock as new modules ship.'), tour);
  }

  /** @param {HTMLElement} topbar */
  function buildTopbar(topbar) {
    topbar.replaceChildren();

    const menu = iconButton('icon-btn menu-btn', 'Open menu');
    menu.id = 'menu-btn';
    menu.setAttribute('aria-expanded', 'false');
    menu.setAttribute('aria-controls', 'side');
    menu.appendChild(icon('i-menu'));

    const date = h('p', 'topbar__date');
    date.id = 'today-label';

    const avatar = h('span', 'user__avatar');
    avatar.id = 'user-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    const meta = h('span', 'user__meta');
    const name = h('strong', undefined, 'Student');
    name.id = 'user-name';
    const roleLabel = h('small', undefined, ROLE_LABEL[currentRole]);
    roleLabel.id = 'user-role';
    meta.append(name, roleLabel);
    const signOutBtn = document.createElement('button');
    signOutBtn.type = 'button';
    signOutBtn.className = 'btn btn--ghost btn--sm';
    signOutBtn.id = 'sign-out';
    signOutBtn.append(icon('i-logout'), h('span', undefined, 'Sign out'));
    const user = h('div', 'user');
    user.append(avatar, meta, signOutBtn);

    topbar.append(menu, date, user);
  }

  /** @type {HTMLElement | null} */
  let sideEl = null;
  /** @type {HTMLElement | null} */
  let scrimEl = null;
  /** @type {HTMLElement | null} */
  let menuEl = null;
  const compact = window.matchMedia('(max-width: 899px)');

  /** @param {boolean} open */
  function setDrawer(open) {
    if (!sideEl || !scrimEl || !menuEl) return;
    sideEl.classList.toggle('is-open', open);
    scrimEl.hidden = !open;
    menuEl.setAttribute('aria-expanded', String(open));
    sideEl.toggleAttribute('inert', compact.matches && !open);
    document.body.style.overflow = compact.matches && open ? 'hidden' : '';
  }

  /** @param {boolean} [returnFocus] */
  function closeDrawer(returnFocus = true) {
    if (!sideEl || !sideEl.classList.contains('is-open')) return;
    setDrawer(false);
    if (returnFocus) menuEl?.focus();
  }

  function initDrawer() {
    const side = sideEl;
    const scrim = scrimEl;
    const menu = menuEl;
    if (!side || !scrim || !menu) return;
    setDrawer(false);
    menu.addEventListener('click', () => {
      setDrawer(true);
      const first = side.querySelector('.nav__item');
      if (first instanceof HTMLElement) first.focus();
    });
    required('side-close').addEventListener('click', () => closeDrawer());
    scrim.addEventListener('click', () => closeDrawer());
    compact.addEventListener('change', () => setDrawer(false));
    document.addEventListener('keydown', (event) => {
      if (!side.classList.contains('is-open')) return;
      if (event.key === 'Escape') closeDrawer();
      if (event.key === 'Tab') {
        const focusables = Array.from(side.querySelectorAll('a[href], button:not([disabled])')).filter((n) => n instanceof HTMLElement);
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) return;
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    });
  }

  function initSignOut() {
    const btn = required('sign-out');
    if (!(btn instanceof HTMLButtonElement)) return;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const result = await signOut();
      if (!result.ok && result.error.code !== 'unauthorized') {
        btn.disabled = false;
        toast('We couldn\'t sign you out. Try again.');
        return;
      }
      redirectToLogin();
    });
  }

  let mounted = false;

  /** @param {MountOptions} options */
  function mount(options) {
    if (mounted) return;
    mounted = true;
    installSprite();
    currentSection = options.current;
    currentRole = readMockSession()?.role ?? 'student';
    sideEl = required('side');
    scrimEl = required('scrim');
    buildSidebar(sideEl, options.current);
    buildTopbar(required('topbar'));
    menuEl = required('menu-btn');
    initDrawer();
    initSignOut();
    refreshDate();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshDate();
    });
  }

  Reflect.set(window, 'M3Shell', {
    mount,
    setUser,
    loadUser,
    showAnnouncements,
    toast,
    redirectToLogin,
    dom: { h, icon },
  });
})();
