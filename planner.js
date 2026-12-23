// @ts-check
/**
 * M3taLearn — Study Planner.
 *
 * Instead of deciding by hand, the student says when they can study and the AI generates the week:
 *   Monday   8:00–9:00   Integration   10 Questions · 30 Minutes Revision
 *   Tuesday  8:00–9:00   Differential Equation   ...
 *
 * Every plan, session and task is validated before it touches the DOM, and rendered with textContent
 * (never innerHTML). Sessions can be ticked off, opened in the AI Tutor, or exported to a calendar (.ics).
 *
 * Going live: set useMock to false in config.js and delete the planner-mock.js script tag from
 * planner.html. The contract is documented above `request`:
 *   GET  {apiBase}/planner/current          → 200 plan | 404 no plan yet
 *   POST {apiBase}/planner/generate         { constraints, variation }  → 200 plan
 *   POST {apiBase}/planner/sessions/{id}    { done }                    → 204
 *
 * Needs (loaded first): config.js, scene.js, shell.js. Demo only: planner-mock.js.
 */
(() => {
  'use strict';

  /* ======================================================================
     Types
     ====================================================================== */

  /**
   * @typedef {{ kind: 'learn', minutes: number }
   *   | { kind: 'questions', count: number, minutes: number }
   *   | { kind: 'revision', minutes: number }} Task
   * @typedef {{ id: string, start: string, end: string, topic: string, subject: string, priority: 'high' | 'normal', tasks: Task[], done: boolean }} Session
   * @typedef {{ date: string, label: string, sessions: Session[] }} Day
   * @typedef {{ days: number[], startTime: string, sessionMinutes: number }} Constraints
   * @typedef {{ id: string, weekStart: string, generatedAt: string, summary: string, reasons: string[], constraints: Constraints, days: Day[] }} Plan
   *
   * @typedef {'unauthorized' | 'network' | 'server' | 'rate'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   *
   * @typedef {{ useMock: boolean, apiBase: string, tutorUrl: string, requestTimeoutMs: number }} SharedConfig
   * @typedef {{
   *   mount: (o: { current: string }) => void,
   *   loadUser: () => Promise<{ ok: true, data: { name: string } } | { ok: false, error: { code: string, message: string } }>,
   *   setUser: (name: string) => void,
   *   toast: (message: string) => void,
   *   redirectToLogin: () => void,
   *   dom: { h: (tag: string, className?: string, text?: string) => HTMLElement, icon: (id: string) => SVGSVGElement }
   * }} ShellApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => unknown }} SceneApi
   * @typedef {{
   *   current: () => Promise<unknown>,
   *   generate: (constraints: Constraints, variation: number) => Promise<unknown>,
   *   setDone: (sessionId: string, done: boolean) => Promise<void>
   * }} MockApi
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */

  /* ======================================================================
     Config + shared modules
     ====================================================================== */

  const shared = /** @type {SharedConfig | undefined} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {ShellApi | undefined} */ (Reflect.get(window, 'M3Shell'));
  if (!shared || !shell) throw new Error('config.js and shell.js must load before planner.js');
  const Shell = shell;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const Mock = /** @type {MockApi | undefined} */ (Reflect.get(window, 'M3PlannerMock'));
  const { h, icon } = Shell.dom;

  const CONFIG = Object.freeze({
    useMock: shared.useMock,
    apiBase: shared.apiBase,
    tutorUrl: shared.tutorUrl,
    requestTimeoutMs: shared.requestTimeoutMs,
    prefsKey: 'm3ta.planner.prefs.v1',
    variationKey: 'm3ta.planner.variation.v1',
  });

  const WEEKDAYS = Object.freeze([
    { n: 1, short: 'Mon', long: 'Monday' },
    { n: 2, short: 'Tue', long: 'Tuesday' },
    { n: 3, short: 'Wed', long: 'Wednesday' },
    { n: 4, short: 'Thu', long: 'Thursday' },
    { n: 5, short: 'Fri', long: 'Friday' },
    { n: 6, short: 'Sat', long: 'Saturday' },
    { n: 7, short: 'Sun', long: 'Sunday' },
  ]);

  /** First and last hour the planner will start a session. */
  const EARLIEST_HOUR = 5;
  const LATEST_HOUR = 21;
  const SESSION_LENGTHS = Object.freeze([45, 60, 90]);

  /** @type {Constraints} */
  const DEFAULT_PREFS = Object.freeze({ days: [1, 2, 3, 4, 5, 6], startTime: '08:00', sessionMinutes: 60 });

  /** @param {string} selector @returns {HTMLElement} */
  function $el(selector) {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error(`Missing element: ${selector}`);
    return node;
  }

  /** @param {string} selector @returns {HTMLButtonElement} */
  function $button(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLButtonElement)) throw new Error(`Not a button: ${selector}`);
    return node;
  }

  /** @param {string} selector @returns {HTMLSelectElement} */
  function $select(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLSelectElement)) throw new Error(`Not a select: ${selector}`);
    return node;
  }

  /* ======================================================================
     Validation (everything off the wire or out of storage passes through here)
     ====================================================================== */

  /** @param {unknown} v @returns {v is Record<string, unknown>} */
  const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

  /** @param {unknown} v @param {string} what @returns {Record<string, unknown>} */
  function rec(v, what) {
    if (!isRecord(v)) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @param {number} max @returns {string} */
  function str(v, what, max) {
    if (typeof v !== 'string' || v.trim().length === 0 || v.length > max) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @param {number} min @param {number} max @returns {number} */
  function int(v, what, min, max) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @param {number} max @returns {unknown[]} */
  function list(v, what, max) {
    if (!Array.isArray(v) || v.length > max) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @returns {string} HH:MM, 24-hour */
  function time(v, what) {
    const s = str(v, what, 5);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new TypeError(what);
    return s;
  }

  /** @param {unknown} v @param {string} what @returns {string} YYYY-MM-DD */
  function isoDay(v, what) {
    const s = str(v, what, 10);
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!match) throw new TypeError(what);
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
    if (d.getFullYear() !== Number(match[1]) || d.getMonth() !== Number(match[2]) - 1 || d.getDate() !== Number(match[3])) throw new TypeError(what);
    return s;
  }

  /** @param {string} hhmm @returns {number} */
  const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

  /** @param {unknown} raw @returns {Task} */
  function parseTask(raw) {
    const r = rec(raw, 'task');
    switch (r.kind) {
      case 'learn':
        return { kind: 'learn', minutes: int(r.minutes, 'minutes', 1, 240) };
      case 'questions':
        return { kind: 'questions', count: int(r.count, 'count', 1, 100), minutes: int(r.minutes, 'minutes', 1, 240) };
      case 'revision':
        return { kind: 'revision', minutes: int(r.minutes, 'minutes', 1, 240) };
      default:
        throw new TypeError('task kind');
    }
  }

  /** @param {unknown} raw @returns {Session} */
  function parseSession(raw) {
    const r = rec(raw, 'session');
    if (typeof r.done !== 'boolean') throw new TypeError('done');
    const start = time(r.start, 'start');
    const end = time(r.end, 'end');
    if (minutesOf(end) <= minutesOf(start)) throw new TypeError('session ends before it starts');
    const tasks = list(r.tasks, 'tasks', 6).map(parseTask);
    if (tasks.length === 0) throw new TypeError('tasks');
    return {
      id: str(r.id, 'id', 64),
      start,
      end,
      topic: str(r.topic, 'topic', 80),
      subject: str(r.subject, 'subject', 60),
      priority: r.priority === 'high' ? 'high' : 'normal',
      tasks,
      done: r.done,
    };
  }

  /** @param {unknown} raw @returns {Day} */
  function parseDay(raw) {
    const r = rec(raw, 'day');
    const sessions = list(r.sessions, 'sessions', 3).map(parseSession);
    const ordered = [...sessions].sort((a, b) => minutesOf(a.start) - minutesOf(b.start));
    for (let i = 1; i < ordered.length; i++) {
      const before = ordered[i - 1];
      const after = ordered[i];
      if (before && after && minutesOf(after.start) < minutesOf(before.end)) throw new TypeError('overlapping sessions');
    }
    return { date: isoDay(r.date, 'date'), label: str(r.label, 'label', 20), sessions: ordered };
  }

  /** @param {unknown} raw @returns {Constraints} */
  function parseConstraints(raw) {
    const r = rec(raw, 'constraints');
    const days = [...new Set(list(r.days, 'days', 7).map((d) => int(d, 'day', 1, 7)))].sort((a, b) => a - b);
    if (days.length === 0) throw new TypeError('days');
    const startTime = time(r.startTime, 'startTime');
    const sessionMinutes = int(r.sessionMinutes, 'sessionMinutes', 15, 240);
    return { days, startTime, sessionMinutes };
  }

  /** @param {unknown} raw @returns {Plan} */
  function parsePlan(raw) {
    const r = rec(raw, 'plan');
    const days = list(r.days, 'days', 7).map(parseDay);
    if (days.length !== 7) throw new TypeError('a plan covers seven days');
    const ids = days.flatMap((d) => d.sessions.map((s) => s.id));
    if (new Set(ids).size !== ids.length) throw new TypeError('duplicate session ids');
    return {
      id: str(r.id, 'id', 64),
      weekStart: isoDay(r.weekStart, 'weekStart'),
      generatedAt: str(r.generatedAt, 'generatedAt', 40),
      summary: typeof r.summary === 'string' ? r.summary.slice(0, 300) : '',
      reasons: list(r.reasons, 'reasons', 8).map((reason) => str(reason, 'reason', 400)),
      constraints: parseConstraints(r.constraints),
      days,
    };
  }

  /* ======================================================================
     Transport
     ====================================================================== */

  /** @type {Record<ErrorCode, string>} */
  const ERROR_MESSAGES = {
    unauthorized: 'Your session ended. Sign in again to continue.',
    network: 'I couldn\'t reach the planner. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
    rate: 'You\'re asking quickly. Wait a few seconds and try again.',
  };

  /** @param {ErrorCode} code @returns {{ ok: false, error: ApiError }} */
  function fail(code) {
    return { ok: false, error: { code, message: ERROR_MESSAGES[code] } };
  }

  /** The browser's time zone as a query string, so the server plans on this student's own calendar ("today", which week). */
  const tzQuery = (() => {
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return zone ? `?tz=${encodeURIComponent(zone)}` : '';
    } catch {
      return '';
    }
  })();

  /**
   * Real transport (JSON over HTTPS, cookie session, CSRF header on writes).
   *
   *   GET  {apiBase}/planner/current?tz=<IANA zone>      (the zone is the browser's; the server falls back to UTC)
   *          200 → Plan · 404 → no plan for this week yet
   *   POST {apiBase}/planner/generate?tz=<zone>   { "constraints": { "days": [1..7], "startTime": "HH:MM", "sessionMinutes": 45|60|90 }, "variation": <int> }
   *          200 → Plan. `variation` goes up by one every "Regenerate" so the server can offer a different arrangement.
   *   POST {apiBase}/planner/sessions/{id}   { "done": boolean }
   *          204 → saved
   *   401/403 not signed in · 429 slow down · other non-2xx → server error
   *
   * Plan = { id, weekStart: "YYYY-MM-DD" (a Monday), generatedAt: ISO timestamp, summary, reasons: string[], constraints,
   *          days: 7 × { date, label, sessions: [{ id, start: "HH:MM", end: "HH:MM", topic, subject, priority: "high"|"normal",
   *            tasks: [{ kind: "learn", minutes } | { kind: "questions", count, minutes } | { kind: "revision", minutes }], done }] } }
   *
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {unknown} [body]
   * @returns {Promise<Result<unknown>>}
   */
  async function request(method, path, body) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
    try {
      /** @type {Record<string, string>} */
      const headers = { Accept: 'application/json' };
      if (method === 'POST') {
        headers['Content-Type'] = 'application/json';
        const csrf = document.querySelector('meta[name="csrf-token"]');
        if (csrf instanceof HTMLMetaElement && csrf.content) headers['X-CSRF-Token'] = csrf.content;
      }
      const response = await fetch(`${CONFIG.apiBase}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) return fail('unauthorized');
      if (response.status === 429) return fail('rate');
      if (response.status === 404 && method === 'GET') return { ok: true, data: null };
      if (!response.ok) return fail('server');
      if (response.status === 204) return { ok: true, data: null };
      return { ok: true, data: /** @type {unknown} */ (await response.json()) };
    } catch (error) {
      return error instanceof SyntaxError ? fail('server') : fail('network');
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** @template T @param {() => Promise<T>} run @returns {Promise<Result<T>>} */
  async function viaMock(run) {
    try {
      return { ok: true, data: await run() };
    } catch {
      return fail('server');
    }
  }

  /** @param {unknown} raw @returns {Result<Plan | null>} */
  function toPlan(raw) {
    if (raw === null) return { ok: true, data: null };
    try {
      return { ok: true, data: parsePlan(raw) };
    } catch {
      return fail('server');
    }
  }

  const PlannerApi = {
    /** @returns {Promise<Result<Plan | null>>} */
    async current() {
      const result = CONFIG.useMock ? (Mock ? await viaMock(() => Mock.current()) : fail('server')) : await request('GET', `/planner/current${tzQuery}`);
      return result.ok ? toPlan(result.data) : result;
    },
    /** @param {Constraints} constraints @param {number} variation @returns {Promise<Result<Plan | null>>} */
    async generate(constraints, variation) {
      const result = CONFIG.useMock
        ? (Mock ? await viaMock(() => Mock.generate(constraints, variation)) : fail('server'))
        : await request('POST', `/planner/generate${tzQuery}`, { constraints, variation });
      if (!result.ok) return result;
      return result.data === null ? fail('server') : toPlan(result.data);
    },
    /** @param {string} sessionId @param {boolean} done @returns {Promise<Result<null>>} */
    async setDone(sessionId, done) {
      if (CONFIG.useMock) {
        if (!Mock) return fail('server');
        const mock = Mock;
        const result = await viaMock(() => mock.setDone(sessionId, done));
        return result.ok ? { ok: true, data: null } : result;
      }
      const result = await request('POST', `/planner/sessions/${encodeURIComponent(sessionId)}`, { done });
      return result.ok ? { ok: true, data: null } : result;
    },
  };

  /* ======================================================================
     State + preferences
     ====================================================================== */

  /** @type {Plan | null} */
  let plan = null;
  let busy = false;
  let variation = loadVariation();
  /** What the "Try again" button should redo. @type {'load' | 'generate'} */
  let failedWhile = 'load';

  /** @returns {Constraints} */
  function loadPrefs() {
    try {
      const parsed = parseConstraints(/** @type {unknown} */ (JSON.parse(window.sessionStorage.getItem(CONFIG.prefsKey) ?? 'null')));
      if (SESSION_LENGTHS.includes(parsed.sessionMinutes) && minutesOf(parsed.startTime) % 60 === 0) return parsed;
    } catch {
      /* nothing saved, or storage blocked: use the defaults */
    }
    return { ...DEFAULT_PREFS, days: [...DEFAULT_PREFS.days] };
  }

  /** @returns {number} how many plans this tab has generated, so "Regenerate" always differs from the plan on screen */
  function loadVariation() {
    try {
      const n = Number(window.sessionStorage.getItem(CONFIG.variationKey));
      if (Number.isInteger(n) && n >= 0 && n < 1000) return n;
    } catch {
      /* storage blocked: start from the first arrangement */
    }
    return 0;
  }

  /** @param {number} n */
  function saveVariation(n) {
    try {
      window.sessionStorage.setItem(CONFIG.variationKey, String(n));
    } catch {
      /* storage unavailable: the counter restarts next visit */
    }
  }

  /** @param {Constraints} prefs */
  function savePrefs(prefs) {
    try {
      window.sessionStorage.setItem(CONFIG.prefsKey, JSON.stringify(prefs));
    } catch {
      /* storage unavailable: the form simply starts from the defaults next time */
    }
  }

  /* ======================================================================
     Formatting
     ====================================================================== */

  /** 24-hour clock without a leading zero on the hour: 08:00 → 8:00. @param {string} hhmm @returns {string} */
  const clock = (hhmm) => `${Number(hhmm.slice(0, 2))}:${hhmm.slice(3, 5)}`;

  /** @param {string} iso @returns {Date} */
  function parseIso(iso) {
    return new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)), 12);
  }

  /** @param {Date} d @returns {string} */
  function toIso(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /** @param {string} iso @returns {string} */
  const shortDate = (iso) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(parseIso(iso));

  /** @param {Task} task @returns {string} */
  function taskLabel(task) {
    switch (task.kind) {
      case 'learn':
        return `${task.minutes} Minutes Learning`;
      case 'questions':
        return `${task.count} Questions`;
      case 'revision':
        return `${task.minutes} Minutes Revision`;
    }
  }

  /** @param {Task} task @returns {string} */
  function taskIcon(task) {
    return task.kind === 'learn' ? 'i-book' : task.kind === 'questions' ? 'i-target' : 'i-loop';
  }

  /** @param {Plan} p @returns {Session[]} */
  const allSessions = (p) => p.days.flatMap((d) => d.sessions);

  /* ======================================================================
     Rendering
     ====================================================================== */

  const statusEl = $el('#status');
  const loadingEl = $el('#loading');
  const errorEl = $el('#error');
  const emptyEl = $el('#empty');
  const boardEl = $el('#board');
  const daysEl = $el('#days');
  const generateBtn = $button('#generate');
  const downloadBtn = $button('#download');
  const prefsForm = $el('#prefs');
  const startSelect = $select('#start-time');
  const lengthSelect = $select('#session-length');
  const dayPicker = $el('#day-picker');
  const prefsError = $el('#prefs-error');

  /** @param {'loading' | 'error' | 'empty' | 'board'} view */
  function show(view) {
    loadingEl.hidden = view !== 'loading';
    errorEl.hidden = view !== 'error';
    emptyEl.hidden = view !== 'empty';
    boardEl.hidden = view !== 'board';
    boardEl.removeAttribute('aria-busy');
    downloadBtn.disabled = view !== 'board' || !plan || allSessions(plan).length === 0;
  }

  /** @param {Task} task @returns {HTMLElement} */
  function renderTask(task) {
    const li = h('li', 'task');
    li.append(icon(taskIcon(task)), h('span', 'task__label', taskLabel(task)));
    if (task.kind === 'questions') li.append(h('span', 'task__min', `${task.minutes} min`));
    return li;
  }

  /** @param {string} topic @param {boolean} practice @returns {string} */
  const tutorHref = (topic, practice) => `${CONFIG.tutorUrl}?topic=${encodeURIComponent(topic)}${practice ? '&mode=practice' : ''}`;

  /** @param {Session} session @returns {HTMLElement} */
  function renderSession(session) {
    const box = h('div', 'session');
    box.classList.toggle('session--done', session.done);
    box.dataset.id = session.id;

    const when = h('p', 'session__time');
    when.append(icon('i-clock'), h('span', undefined, `${clock(session.start)}–${clock(session.end)}`));

    const meta = h('p', 'session__meta');
    meta.append(h('span', 'tag', session.subject));
    if (session.priority === 'high') meta.append(h('span', 'tag tag--focus', 'Weakest subject'));

    const tasks = h('ul', 'tasks');
    for (const task of session.tasks) tasks.append(renderTask(task));

    const actions = h('div', 'session__actions');
    const toggle = document.createElement('button');
    toggle.className = 'btn btn--secondary btn--sm session__done';
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(session.done));
    toggle.append(icon('i-check'), h('span', undefined, session.done ? 'Done' : 'Mark done'));
    toggle.setAttribute('aria-label', `${session.topic}, ${clock(session.start)}. ${session.done ? 'Mark as not done' : 'Mark as done'}`);
    toggle.addEventListener('click', () => void toggleDone(session, toggle));

    const learn = h('a', 'btn btn--ghost btn--sm', 'Learn it');
    learn.setAttribute('href', tutorHref(session.topic, false));
    learn.setAttribute('aria-label', `Learn ${session.topic} with the AI Tutor`);
    const practise = h('a', 'btn btn--ghost btn--sm', 'Practise');
    practise.setAttribute('href', tutorHref(session.topic, true));
    practise.setAttribute('aria-label', `Practise ${session.topic} with the AI Tutor`);
    actions.append(toggle, learn, practise);

    box.append(when, h('h4', 'session__topic', session.topic), meta, tasks, actions);
    return box;
  }

  /** @param {Day} day @param {string} today @returns {HTMLElement} */
  function renderDay(day, today) {
    const li = h('li', 'day');
    const isToday = day.date === today;
    li.classList.toggle('day--today', isToday);
    li.classList.toggle('day--past', day.date < today);
    li.classList.toggle('day--rest', day.sessions.length === 0);
    if (isToday) li.setAttribute('aria-current', 'date');

    const head = h('header', 'day__head');
    head.append(h('h3', undefined, day.label), h('span', 'day__date', shortDate(day.date)));
    if (isToday) head.append(h('span', 'day__today', 'Today'));
    li.append(head);

    if (day.sessions.length === 0) {
      const rest = h('p', 'day__rest');
      rest.append(icon('i-moon'), h('span', undefined, day.date < today ? 'Nothing planned' : 'Rest day'));
      li.append(rest);
    } else {
      for (const session of day.sessions) li.append(renderSession(session));
    }
    return li;
  }

  /** @param {Plan} p */
  function renderProgress(p) {
    const sessions = allSessions(p);
    const done = sessions.filter((s) => s.done).length;
    $el('#progress-count').textContent = sessions.length === 0 ? 'Nothing planned' : `${done} of ${sessions.length} done`;
    $el('#progress-bar').style.setProperty('width', sessions.length === 0 ? '0%' : `${Math.round((done / sessions.length) * 100)}%`);
  }

  /** @param {Plan} p */
  function renderPlan(p) {
    const first = p.days[0];
    const last = p.days[6];
    $el('#week-sub').textContent = first && last ? `${shortDate(first.date)} to ${shortDate(last.date)}. ${p.summary}`.trim() : p.summary;
    const today = toIso(new Date());
    daysEl.replaceChildren(...p.days.map((day) => renderDay(day, today)));
    renderProgress(p);

    $el('#summary').textContent = p.summary;
    const reasons = $el('#reasons');
    reasons.replaceChildren();
    for (const reason of p.reasons) {
      const li = h('li');
      li.append(icon('i-spark'), h('span', undefined, reason));
      reasons.append(li);
    }
    show('board');
  }

  /** @param {string} message */
  function showError(message) {
    $el('#error-text').textContent = message;
    show('error');
  }

  /* ======================================================================
     Availability form
     ====================================================================== */

  function buildForm() {
    for (let hour = EARLIEST_HOUR; hour <= LATEST_HOUR; hour++) {
      const value = `${String(hour).padStart(2, '0')}:00`;
      const option = document.createElement('option');
      option.value = value;
      option.textContent = clock(value);
      startSelect.append(option);
    }
    for (const day of WEEKDAYS) {
      const btn = h('button', 'daypick__btn', day.short);
      btn.setAttribute('type', 'button');
      btn.setAttribute('aria-pressed', 'false');
      btn.setAttribute('aria-label', day.long);
      btn.dataset.day = String(day.n);
      btn.addEventListener('click', () => {
        btn.setAttribute('aria-pressed', String(btn.getAttribute('aria-pressed') !== 'true'));
        prefsError.hidden = true;
      });
      dayPicker.append(btn);
    }
  }

  /** @param {Constraints} prefs */
  function fillForm(prefs) {
    for (const btn of dayPicker.querySelectorAll('button')) {
      btn.setAttribute('aria-pressed', String(prefs.days.includes(Number(btn.dataset.day))));
    }
    startSelect.value = prefs.startTime;
    lengthSelect.value = String(prefs.sessionMinutes);
  }

  /** @returns {Constraints | null} null when the form is not valid (the reason is shown) */
  function readForm() {
    const days = Array.from(dayPicker.querySelectorAll('button'))
      .filter((btn) => btn.getAttribute('aria-pressed') === 'true')
      .map((btn) => Number(btn.dataset.day));
    if (days.length === 0) {
      prefsError.textContent = 'Choose at least one study day.';
      prefsError.hidden = false;
      return null;
    }
    const sessionMinutes = Number(lengthSelect.value);
    if (!SESSION_LENGTHS.includes(sessionMinutes) || !/^\d{2}:00$/.test(startSelect.value)) {
      prefsError.textContent = 'Pick a start time and session length from the lists.';
      prefsError.hidden = false;
      return null;
    }
    prefsError.hidden = true;
    return { days, startTime: startSelect.value, sessionMinutes };
  }

  /* ======================================================================
     Actions
     ====================================================================== */

  /** @param {boolean} on */
  function setBusy(on) {
    busy = on;
    generateBtn.disabled = on;
    generateBtn.classList.toggle('is-loading', on);
    for (const btn of dayPicker.querySelectorAll('button')) btn.toggleAttribute('disabled', on);
    startSelect.disabled = on;
    lengthSelect.disabled = on;
    downloadBtn.disabled = on || !plan || allSessions(plan).length === 0;
  }

  const GENERATING_STEPS = Object.freeze([
    'Checking your weakest subjects…',
    'Balancing topics across your days…',
    'Adding practice questions and revision…',
  ]);

  async function generate() {
    if (busy) return;
    const constraints = readForm();
    if (!constraints) return;
    savePrefs(constraints);

    setBusy(true);
    boardEl.setAttribute('aria-busy', 'true');
    loadingEl.hidden = false;
    errorEl.hidden = true;
    emptyEl.hidden = true;
    boardEl.hidden = true;

    let step = 0;
    statusEl.textContent = GENERATING_STEPS[0] ?? '';
    const ticker = window.setInterval(() => {
      step = Math.min(step + 1, GENERATING_STEPS.length - 1);
      statusEl.textContent = GENERATING_STEPS[step] ?? '';
    }, 600);

    const result = await PlannerApi.generate(constraints, variation);
    variation += 1;
    saveVariation(variation);
    window.clearInterval(ticker);
    statusEl.textContent = '';
    setBusy(false);

    failedWhile = 'generate';
    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      showError(result.error.message);
      return;
    }
    if (!result.data) {
      showError(ERROR_MESSAGES.server);
      return;
    }
    plan = result.data;
    failedWhile = 'load';
    renderPlan(plan);
    setGenerateLabel();
    Shell.toast(allSessions(plan).length === 0 ? 'No study days are left this week for those times.' : 'Your plan is ready.');
    $el('#week-title').focus({ preventScroll: false });
  }

  function setGenerateLabel() {
    $el('#generate-label').textContent = plan ? 'Regenerate my plan' : 'Generate my plan';
  }

  /** @param {Session} session @param {HTMLButtonElement} toggle */
  async function toggleDone(session, toggle) {
    const next = !session.done;
    session.done = next;
    toggle.disabled = true;
    applyDone(session, toggle);
    if (plan) renderProgress(plan);

    const result = await PlannerApi.setDone(session.id, next);
    toggle.disabled = false;
    if (result.ok) return;
    session.done = !next;
    applyDone(session, toggle);
    if (plan) renderProgress(plan);
    if (result.error.code === 'unauthorized') Shell.redirectToLogin();
    else Shell.toast('We couldn\'t save that. Try again.');
  }

  /** @param {Session} session @param {HTMLButtonElement} toggle */
  function applyDone(session, toggle) {
    toggle.setAttribute('aria-pressed', String(session.done));
    toggle.setAttribute('aria-label', `${session.topic}, ${clock(session.start)}. ${session.done ? 'Mark as not done' : 'Mark as done'}`);
    const label = toggle.querySelector('span');
    if (label) label.textContent = session.done ? 'Done' : 'Mark done';
    toggle.closest('.session')?.classList.toggle('session--done', session.done);
  }

  /* ======================================================================
     Calendar export (.ics, RFC 5545)
     ====================================================================== */

  /** @param {string} text @returns {string} */
  function icsText(text) {
    return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  }

  /** Folds a content line to 75 octets, never splitting a character. @param {string} line @returns {string} */
  function fold(line) {
    const encoder = new TextEncoder();
    /** @type {string[]} */
    const parts = [];
    let current = '';
    let bytes = 0;
    for (const ch of line) {
      const size = encoder.encode(ch).length;
      if (bytes + size > (parts.length === 0 ? 75 : 74)) {
        parts.push(current);
        current = '';
        bytes = 0;
      }
      current += ch;
      bytes += size;
    }
    parts.push(current);
    return parts.map((part, i) => (i === 0 ? part : ` ${part}`)).join('\r\n');
  }

  /** @param {string} isoDate @param {string} hhmm @returns {string} floating local time */
  const icsLocal = (isoDate, hhmm) => `${isoDate.replace(/-/g, '')}T${hhmm.slice(0, 2)}${hhmm.slice(3, 5)}00`;

  /** @param {Plan} p @returns {string} */
  function buildIcs(p) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    /** @type {string[]} */
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//M3taLearn//Study Planner//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    for (const day of p.days) {
      for (const s of day.sessions) {
        const description = s.tasks.map(taskLabel).join('\n');
        lines.push(
          'BEGIN:VEVENT',
          `UID:${s.id}-${p.id}@m3talearn`,
          `DTSTAMP:${stamp}`,
          `DTSTART:${icsLocal(day.date, s.start)}`,
          `DTEND:${icsLocal(day.date, s.end)}`,
          `SUMMARY:${icsText(`Study: ${s.topic}`)}`,
          `DESCRIPTION:${icsText(description)}`,
          `CATEGORIES:${icsText(s.subject)}`,
          'END:VEVENT',
        );
      }
    }
    lines.push('END:VCALENDAR');
    return `${lines.map(fold).join('\r\n')}\r\n`;
  }

  function downloadCalendar() {
    if (!plan || allSessions(plan).length === 0) return;
    const blob = new Blob([buildIcs(plan)], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `m3talearn-study-plan-${plan.weekStart}.ics`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    Shell.toast('Calendar file downloaded. Open it to add the sessions.');
  }

  /* ======================================================================
     Page wiring
     ====================================================================== */

  async function start() {
    errorEl.hidden = true;
    const user = await Shell.loadUser();
    if (!user.ok) {
      if (user.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      showError(user.error.message);
      return;
    }
    Shell.setUser(user.data.name);

    show('loading');
    boardEl.setAttribute('aria-busy', 'true');
    const result = await PlannerApi.current();
    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      showError(result.error.message);
      return;
    }
    plan = result.data;
    if (plan) {
      fillForm(plan.constraints);
      renderPlan(plan);
    } else {
      show('empty');
    }
    setGenerateLabel();
    $el('#planner-title').focus({ preventScroll: true });
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'study-plan' });
    buildForm();
    fillForm(loadPrefs());
    $el('#demo-note').hidden = !CONFIG.useMock;
    prefsForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void generate();
    });
    downloadBtn.addEventListener('click', downloadCalendar);
    $button('#retry').addEventListener('click', () => void (failedWhile === 'generate' ? generate() : start()));
    document.body.classList.remove('is-booting');
    void start();
  }

  boot();
})();
