// @ts-check
/**
 * M3taLearn — student dashboard.
 *
 * Data comes from one call, GET {apiBase}/dashboard/overview. Everything on screen is derived
 * from that payload (weakest/strongest subject, focus summary, weekly totals), so the numbers
 * always agree with each other.
 *
 * Going live: set useMock to false in config.js. Endpoint contract is documented above `request`.
 * Needs (loaded first): config.js, scene.js, shell.js.
 */
(() => {
  'use strict';

  /* ======================================================================
     Types
     ====================================================================== */

  /**
   * @typedef {{ id: string, topic: string, subject: string, minutes: number, done: boolean }} FocusItem
   * @typedef {{ name: string, score: number }} SubjectScore
   * @typedef {{ date: string, minutes: number }} DayMinutes
   * @typedef {{
   *   student: { name: string },
   *   streak: { days: number, deltaWeek: number },
   *   studyToday: { minutes: number, deltaMinutes: number },
   *   predictedGpa: { value: number, scale: number, delta: number },
   *   confidence: { percent: number, delta: number, deltaLabel: string },
   *   focus: FocusItem[],
   *   subjects: SubjectScore[],
   *   weekly: DayMinutes[]
   * }} Overview
   * @typedef {'unauthorized' | 'network' | 'server'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   * @typedef {{ id: string, name: string, email: string }} MockUser
   * @typedef {{ useMock: boolean, apiBase: string, authBase: string, loginUrl: string, dashboardUrl: string, tutorUrl: string, onboardingUrl: string, plannerUrl: string, mockSessionKey: string, requestTimeoutMs: number }} SharedConfig
   * @typedef {{ mount: (o: { current: string }) => void, setUser: (name: string) => void, showAnnouncements: (role: 'student') => Promise<void>, toast: (message: string) => void, redirectToLogin: () => void }} ShellApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => { stop: () => void }, buildLogoScene: (container: HTMLElement, opts?: { compact?: boolean }) => HTMLElement, createCube: (o: { w: number, h: number, d: number, className?: string, label?: string }) => HTMLElement }} SceneApi
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */

  /* ======================================================================
     Config
     ====================================================================== */

  /** @type {SharedConfig} */
  const SHARED = /** @type {SharedConfig} */ (Reflect.get(window, 'M3Config'));
  /** @type {ShellApi} */
  const Shell = /** @type {ShellApi} */ (Reflect.get(window, 'M3Shell'));
  if (!SHARED || !Shell) throw new Error('config.js, scene.js and shell.js must load before dashboard.js');

  const CONFIG = Object.freeze({
    apiBase: SHARED.apiBase,
    useMock: SHARED.useMock,
    requestTimeoutMs: SHARED.requestTimeoutMs,
    mockSessionKey: SHARED.mockSessionKey,
    staleAfterMs: 5 * 60 * 1000,
  });

  /** The browser's time zone as a query string, so the server counts "today", the streak and the week on this student's own calendar. */
  const tzQuery = (() => {
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return zone ? `?tz=${encodeURIComponent(zone)}` : '';
    } catch {
      return '';
    }
  })();

  /** Where "Ask the tutor" goes: the tutor opens a fresh chat and explains this topic. @param {string} topic */
  const tutorHref = (topic) => `${SHARED.tutorUrl}?topic=${encodeURIComponent(topic)}`;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const RING_LENGTH = 163.36; // 2π × r(26)

  /* ======================================================================
     DOM helpers
     ====================================================================== */

  /** @param {string} selector @param {ParentNode} [root] @returns {HTMLElement} */
  function $el(selector, root = document) {
    const node = root.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error(`Missing element: ${selector}`);
    return node;
  }

  /** @param {string} selector @param {ParentNode} [root] @returns {HTMLButtonElement} */
  function $button(selector, root = document) {
    const node = root.querySelector(selector);
    if (!(node instanceof HTMLButtonElement)) throw new Error(`Missing button: ${selector}`);
    return node;
  }

  /** @param {string} selector @param {ParentNode} [root] @returns {HTMLElement[]} */
  function $$(selector, root = document) {
    return Array.from(root.querySelectorAll(selector)).filter((n) => n instanceof HTMLElement);
  }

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

  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** @param {number} ms */
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** @type {SceneApi | undefined} */
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));

  /* ======================================================================
     Formatting
     ====================================================================== */

  /** @param {number} minutes e.g. 204 → "3h 24m" */
  function formatDuration(minutes) {
    const total = Math.max(0, Math.round(minutes));
    const hours = Math.floor(total / 60);
    const mins = total % 60;
    return hours === 0 ? `${mins}m` : `${hours}h ${String(mins).padStart(2, '0')}m`;
  }

  /** @param {number} value @param {number} [digits] */
  function signed(value, digits = 0) {
    const abs = Math.abs(value).toFixed(digits);
    return `${value < 0 ? '−' : '+'}${abs}`;
  }

  /** @param {string} name */
  function firstName(name) {
    return name.trim().split(/\s+/)[0] || 'there';
  }

  /** @param {Date} date @returns {string} */
  function greetingFor(date) {
    const hour = date.getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 18) return 'Good afternoon';
    return 'Good evening';
  }

  /** @param {string} iso "YYYY-MM-DD" → local Date at noon (avoids timezone day shifts) */
  function parseIsoDay(iso) {
    const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
    return new Date(y, m - 1, d, 12);
  }

  /** @param {Date} date */
  function toIsoDay(date) {
    /** @param {number} n */
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  /* ======================================================================
     Validation — never trust the wire
     ====================================================================== */

  /** @param {unknown} v @returns {v is Record<string, unknown>} */
  const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

  /** @param {unknown} v @param {string} what @param {number} [min] @param {number} [max] @returns {number} */
  function num(v, what, min = -Infinity, max = Infinity) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @returns {string} */
  function str(v, what) {
    if (typeof v !== 'string' || v.length === 0 || v.length > 200) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @returns {Record<string, unknown>} */
  function rec(v, what) {
    if (!isRecord(v)) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @returns {unknown[]} */
  function list(v, what) {
    if (!Array.isArray(v)) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} raw @returns {Overview} */
  function parseOverview(raw) {
    const root = rec(raw, 'overview');
    const streak = rec(root.streak, 'streak');
    const study = rec(root.studyToday, 'studyToday');
    const gpa = rec(root.predictedGpa, 'predictedGpa');
    const confidence = rec(root.confidence, 'confidence');

    const weekly = list(root.weekly, 'weekly').map((entry) => {
      const day = rec(entry, 'weekly[]');
      const date = str(day.date, 'weekly.date');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new TypeError('weekly.date format');
      return { date, minutes: num(day.minutes, 'weekly.minutes', 0, 1440) };
    });
    if (weekly.length !== 7) throw new TypeError('weekly length');

    const subjects = list(root.subjects, 'subjects').map((entry) => {
      const s = rec(entry, 'subjects[]');
      return { name: str(s.name, 'subject.name'), score: num(s.score, 'subject.score', 0, 100) };
    });

    const focus = list(root.focus, 'focus').map((entry) => {
      const f = rec(entry, 'focus[]');
      if (typeof f.done !== 'boolean') throw new TypeError('focus.done');
      return {
        id: str(f.id, 'focus.id'),
        topic: str(f.topic, 'focus.topic'),
        subject: str(f.subject, 'focus.subject'),
        minutes: num(f.minutes, 'focus.minutes', 0, 600),
        done: f.done,
      };
    });

    return {
      student: { name: str(rec(root.student, 'student').name, 'student.name') },
      streak: { days: num(streak.days, 'streak.days', 0), deltaWeek: num(streak.deltaWeek, 'streak.deltaWeek') },
      studyToday: { minutes: num(study.minutes, 'study.minutes', 0, 1440), deltaMinutes: num(study.deltaMinutes, 'study.delta') },
      predictedGpa: {
        value: num(gpa.value, 'gpa.value', 0),
        scale: num(gpa.scale, 'gpa.scale', 1),
        delta: num(gpa.delta, 'gpa.delta'),
      },
      confidence: {
        percent: num(confidence.percent, 'confidence.percent', 0, 100),
        delta: num(confidence.delta, 'confidence.delta'),
        deltaLabel: typeof confidence.deltaLabel === 'string' && confidence.deltaLabel.trim().length > 0 ? confidence.deltaLabel.slice(0, 40) : 'since last week',
      },
      focus,
      subjects,
      weekly,
      assessment: root.assessment && typeof root.assessment === 'object' ? root.assessment : null,
    };
  }

  /* ======================================================================
     Transport — real HTTP
     Endpoint contract (JSON, cookies via credentials: same-origin):
       GET  {apiBase}/dashboard/overview?tz=<IANA zone>      (the zone is the browser's; the server falls back to UTC)
              → 200 Overview (shape: see parseOverview)
                  deltas: streak vs last week · study time vs yesterday · GPA vs last month · confidence vs last week
                  weekly: exactly 7 entries, oldest first, last = today
              → 401 not signed in
       POST {apiBase}/dashboard/focus/{id}?tz=<zone>   { done: boolean }   → 204
       POST {apiBase}/auth/logout                                → 204
     ====================================================================== */

  /**
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {Record<string, unknown>} [body]
   * @returns {Promise<Result<unknown>>}
   */
  async function request(method, path, body) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
    try {
      /** @type {Record<string, string>} */
      const headers = { Accept: 'application/json' };
      if (body) headers['Content-Type'] = 'application/json';
      const csrf = document.querySelector('meta[name="csrf-token"]');
      if (method !== 'GET' && csrf instanceof HTMLMetaElement && csrf.content) headers['X-CSRF-Token'] = csrf.content;

      const response = await fetch(`${CONFIG.apiBase}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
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

  /** @type {Record<ErrorCode, string>} */
  const ERROR_MESSAGES = {
    unauthorized: 'Your session ended. Sign in again to continue.',
    network: 'We couldn\'t reach M3taLearn. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
  };

  /** @param {ErrorCode} code @returns {{ ok: false, error: ApiError }} */
  function fail(code) {
    return { ok: false, error: { code, message: ERROR_MESSAGES[code] } };
  }

  /* ======================================================================
     Transport — in-browser mock (demo only)
     ====================================================================== */

  const mock = (() => {
    /** @type {Set<string>} */
    const done = new Set();

    /** @returns {MockUser | null} */
    function session() {
      try {
        const raw = window.sessionStorage.getItem(CONFIG.mockSessionKey);
        if (!raw) return null;
        const parsed = /** @type {unknown} */ (JSON.parse(raw));
        if (isRecord(parsed) && typeof parsed.id === 'string' && typeof parsed.name === 'string' && typeof parsed.email === 'string') {
          return { id: parsed.id, name: parsed.name, email: parsed.email };
        }
      } catch {
        /* corrupt or blocked storage → treat as signed out */
      }
      return null;
    }

    return {
      session,
      /** @returns {Promise<Result<unknown>>} */
      async overview() {
        await sleep(700);
        const user = session();
        if (!user) return fail('unauthorized');

        const today = new Date();
        const minutes = [128, 95, 160, 142, 176, 118, 204];
        const weekly = minutes.map((value, i) => {
          const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (6 - i), 12);
          return { date: toIsoDay(day), minutes: value };
        });
        // Demo only: quizzes (evaluation-mock.js) change confidence and subject averages. Live, the API returns them.
        const evalMock = /** @type {{ snapshot?: () => { confidence: { percent: number, delta: number, deltaLabel: string }, subjects: { name: string, score: number }[] } } | undefined} */ (Reflect.get(window, 'M3EvalMock'));
        const snap = evalMock && typeof evalMock.snapshot === 'function' ? evalMock.snapshot() : null;
        /** Same estimate the Analytics forecast starts from. Live, the API returns it. @param {{ confidence: { percent: number }, subjects: { score: number }[] }} s */
        const predictedGpa = (s) => {
          const avg = s.subjects.reduce((sum, x) => sum + x.score, 0) / Math.max(1, s.subjects.length);
          return Math.round(Math.min(5, Math.max(0, 4.78 + 0.012 * (avg - 80) + 0.008 * (s.confidence.percent - 82))) * 100) / 100;
        };
        const focusBase = [
          { id: 'integration', topic: 'Integration', subject: 'Calculus', minutes: 30 },
          { id: 'differential-equation', topic: 'Differential Equation', subject: 'Calculus', minutes: 45 },
          { id: 'matrices', topic: 'Matrices', subject: 'Algebra', minutes: 30 },
        ];
        return {
          ok: true,
          data: {
            student: { name: user.name },
            streak: { days: 52, deltaWeek: 4 },
            studyToday: { minutes: minutes[6], deltaMinutes: 72 },
            predictedGpa: { value: snap ? predictedGpa(snap) : 4.78, scale: 5, delta: 0.12 },
            confidence: snap ? snap.confidence : { percent: 82, delta: 6, deltaLabel: 'since last week' },
            focus: focusBase.map((f) => ({ ...f, done: done.has(f.id) })),
            subjects: snap ? snap.subjects : [
              { name: 'Algebra', score: 92 },
              { name: 'Calculus', score: 66 },
              { name: 'Statistics', score: 74 },
              { name: 'Geometry', score: 88 },
            ],
            weekly,
          },
        };
      },
      /** @param {string} id @param {boolean} value @returns {Promise<Result<null>>} */
      async setFocusDone(id, value) {
        await sleep(250);
        if (value) done.add(id);
        else done.delete(id);
        return { ok: true, data: null };
      },
    };
  })();

  /* ======================================================================
     DashboardApi — what the UI talks to
     ====================================================================== */

  const DashboardApi = {
    /** @returns {Promise<Result<Overview>>} */
    async getOverview() {
      const raw = CONFIG.useMock ? await mock.overview() : await request('GET', `/dashboard/overview${tzQuery}`);
      if (!raw.ok) return raw;
      try {
        return { ok: true, data: parseOverview(raw.data) };
      } catch {
        return fail('server');
      }
    },
    /** @param {string} id @param {boolean} done @returns {Promise<Result<null>>} */
    async setFocusDone(id, done) {
      if (CONFIG.useMock) return mock.setFocusDone(id, done);
      const res = await request('POST', `/dashboard/focus/${encodeURIComponent(id)}${tzQuery}`, { done });
      return res.ok ? { ok: true, data: null } : res;
    },
  };

  /* ======================================================================
     UI utilities
     ====================================================================== */

  const toast = (/** @type {string} */ message) => Shell.toast(message);
  const redirectToLogin = () => Shell.redirectToLogin();

  /**
   * @param {HTMLElement} el
   * @param {number} to
   * @param {(v: number) => string} format
   * @param {boolean} animate
   */
  function countUp(el, to, format, animate) {
    if (!animate || reducedMotion()) {
      el.textContent = format(to);
      return;
    }
    const duration = 1100;
    const start = performance.now();
    /** @param {number} now */
    const step = (now) => {
      const t = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = format(to * eased);
      if (t < 1) requestAnimationFrame(step);
      else el.textContent = format(to);
    };
    requestAnimationFrame(step);
  }

  /**
   * "+4 days from last week" with the signed number emphasised.
   * @param {HTMLElement} el
   * @param {number} value
   * @param {string} signedText
   * @param {string} rest
   */
  function setDelta(el, value, signedText, rest) {
    el.replaceChildren();
    if (value === 0) {
      el.textContent = `No change ${rest}`;
      return;
    }
    el.appendChild(h('span', value > 0 ? 'up' : 'down', signedText));
    el.appendChild(document.createTextNode(` ${rest}`));
  }

  /* ======================================================================
     Renderers
     ====================================================================== */

  /** @param {Overview['subjects']} subjects */
  function extremes(subjects) {
    const sorted = [...subjects].sort((a, b) => b.score - a.score);
    return { sorted, strongest: sorted[0], weakest: sorted[sorted.length - 1] };
  }

  /** @param {Overview} data */
  function renderGreeting(data) {
    const now = new Date();
    $el('#hello-title').textContent = `${greetingFor(now)}, ${firstName(data.student.name)}`;
    Shell.setUser(data.student.name);
    // The dashboard loads its own data instead of calling loadUser(), so it asks for the admin announcements itself.
    void Shell.showAnnouncements('student');

    const remaining = data.focus.filter((f) => !f.done).length;
    const days = data.streak.days;
    let sub = `You're on a ${days}-day streak.`;
    if (data.focus.length > 0 && remaining === 0) sub = `Everything planned for today is done. Your ${days}-day streak is safe.`;
    else if (remaining > 0) sub += ` ${remaining} ${remaining === 1 ? 'topic' : 'topics'} left for today.`;
    $el('#hello-sub').textContent = sub;
    document.title = `${greetingFor(now)}, ${firstName(data.student.name)} · M3taLearn`;

    // Render Diagnostic Assessment Calibration Banner
    const asmBanner = document.getElementById('asm-banner');
    if (asmBanner) {
      asmBanner.hidden = false;
      const rawAsm = /** @type {any} */ (data).assessment;
      if (rawAsm && rawAsm.completed) {
        const career = rawAsm.careerInterest || 'STEM & Arts Excellence';
        const grade = rawAsm.gradeLevel || 'Secondary';
        const diffCount = rawAsm.difficultTopics ? rawAsm.difficultTopics.length : 0;
        const titleEl = document.getElementById('asm-banner-title');
        const descEl = document.getElementById('asm-banner-desc');
        const badgeEl = document.getElementById('asm-badge');
        const btnTextEl = document.getElementById('asm-banner-btn-text');

        if (badgeEl) badgeEl.textContent = `${grade} · ${career}`;
        if (titleEl) titleEl.textContent = `Calibrated for ${career}`;
        if (descEl) descEl.textContent = `Dashboard primed with ${diffCount} priority focus topic${diffCount === 1 ? '' : 's'}. Preferred study window: ${rawAsm.preferredStudyPeriod || 'evening'} (${rawAsm.studyDurationMinutes || 60}m).`;
        if (btnTextEl) btnTextEl.textContent = 'Update Assessment ✎';
      } else {
        const titleEl = document.getElementById('asm-banner-title');
        const descEl = document.getElementById('asm-banner-desc');
        const btnTextEl = document.getElementById('asm-banner-btn-text');
        if (titleEl) titleEl.textContent = 'Personalize Your M3taLearn Journey';
        if (descEl) descEl.textContent = 'Complete your diagnostic assessment to seed Today\'s Focus with your weak topics and calibrate your study schedule.';
        if (btnTextEl) btnTextEl.textContent = 'Start Assessment →';
      }
    }
  }

  /** @param {Overview} data @param {boolean} animate */
  function renderStats(data, animate) {
    countUp($el('[data-count="streak"]'), data.streak.days, (v) => String(Math.round(v)), animate);
    countUp($el('[data-count="time"]'), data.studyToday.minutes, (v) => formatDuration(v), animate);
    countUp($el('[data-count="gpa"]'), data.predictedGpa.value, (v) => v.toFixed(2), animate);
    countUp($el('[data-count="confidence"]'), data.confidence.percent, (v) => String(Math.round(v)), animate);
    $el('#gpa-scale').textContent = `/ ${data.predictedGpa.scale.toFixed(1)}`;

    setDelta($el('#streak-delta'), data.streak.deltaWeek, `${signed(data.streak.deltaWeek)} ${Math.abs(data.streak.deltaWeek) === 1 ? 'day' : 'days'}`, 'from last week');
    setDelta($el('#time-delta'), data.studyToday.deltaMinutes, `${data.studyToday.deltaMinutes < 0 ? '−' : '+'}${formatDuration(Math.abs(data.studyToday.deltaMinutes))}`, 'from yesterday');
    setDelta($el('#gpa-delta'), data.predictedGpa.delta, signed(data.predictedGpa.delta, 2), 'since last month');
    setDelta($el('#confidence-delta'), data.confidence.delta, `${signed(data.confidence.delta)}%`, data.confidence.deltaLabel);

    const ring = document.getElementById('confidence-ring');
    if (!(ring instanceof SVGElement)) throw new Error('Missing element: #confidence-ring');
    const offset = RING_LENGTH * (1 - data.confidence.percent / 100);
    if (animate) requestAnimationFrame(() => requestAnimationFrame(() => ring.style.setProperty('stroke-dashoffset', String(offset))));
    else ring.style.setProperty('stroke-dashoffset', String(offset));
  }

  /** @param {Overview} data */
  function renderFocusSummary(data) {
    const total = data.focus.reduce((sum, f) => sum + f.minutes, 0);
    const doneMinutes = data.focus.filter((f) => f.done).reduce((sum, f) => sum + f.minutes, 0);
    const doneCount = data.focus.filter((f) => f.done).length;
    const { weakest } = extremes(data.subjects);

    $el('#focus-count').textContent = data.focus.length ? `${doneCount} of ${data.focus.length} done` : '';
    $el('#focus-bar').style.width = total ? `${Math.round((doneMinutes / total) * 100)}%` : '0%';

    let sub = data.focus.length ? `${formatDuration(total)} planned` : 'Nothing planned yet';
    const targeting = weakest ? data.focus.filter((f) => f.subject === weakest.name).length : 0;
    if (weakest && targeting > 0) sub += `. ${targeting} of ${data.focus.length} ${data.focus.length === 1 ? 'topic targets' : 'topics target'} ${weakest.name}, your weakest subject.`;
    $el('#focus-sub').textContent = sub;
  }

  /** @param {Overview} data */
  function renderFocus(data) {
    const listEl = $el('#focus-list');
    listEl.replaceChildren();
    if (data.focus.length === 0) {
      listEl.appendChild(h('li', 'empty', 'No topics planned for today. Add some in your study plan.'));
    }
    for (const item of data.focus) {
      const li = h('li', 'focus-item');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'focus-item__btn';
      btn.setAttribute('aria-pressed', String(item.done));

      const check = h('span', 'focus-item__check');
      check.appendChild(icon('i-check'));
      const text = h('span');
      text.appendChild(h('span', 'focus-item__name', item.topic));
      text.appendChild(h('span', 'focus-item__subject', item.subject));
      btn.append(check, text, h('span', 'focus-item__time', formatDuration(item.minutes)));
      btn.setAttribute('aria-label', `${item.topic}, ${item.subject}, ${formatDuration(item.minutes)}. Mark as ${item.done ? 'not done' : 'done'}`);

      btn.addEventListener('click', async () => {
        const next = btn.getAttribute('aria-pressed') !== 'true';
        item.done = next;
        btn.setAttribute('aria-pressed', String(next));
        btn.setAttribute('aria-label', `${item.topic}, ${item.subject}, ${formatDuration(item.minutes)}. Mark as ${next ? 'not done' : 'done'}`);
        btn.disabled = true;
        renderFocusSummary(data);
        renderGreeting(data);
        const result = await DashboardApi.setFocusDone(item.id, next);
        btn.disabled = false;
        if (!result.ok) {
          item.done = !next;
          btn.setAttribute('aria-pressed', String(!next));
          renderFocusSummary(data);
          renderGreeting(data);
          if (result.error.code === 'unauthorized') redirectToLogin();
          else toast('We couldn\'t save that. Try again.');
        }
      });
      const ask = document.createElement('a');
      ask.className = 'focus-item__ask';
      ask.href = tutorHref(item.topic);
      ask.setAttribute('aria-label', `Ask the AI Tutor to explain ${item.topic}`);
      ask.append(icon('i-tutor'), h('span', undefined, 'Ask tutor'));
      li.append(btn, ask);
      listEl.appendChild(li);
    }
    renderFocusSummary(data);
  }

  /** @param {Overview} data @param {boolean} animate */
  function renderSubjects(data, animate) {
    const host = $el('#subject-bars');
    host.replaceChildren();
    const { sorted, strongest, weakest } = extremes(data.subjects);
    /** @type {HTMLElement[]} */
    const fills = [];
    for (const subject of sorted) {
      const li = h('li', 'bar-row');
      const top = h('div', 'bar-row__top');
      top.appendChild(h('span', 'bar-row__name', subject.name));
      if (sorted.length > 1 && subject === strongest) {
        const chip = h('span', 'chip chip--strong');
        chip.append(icon('i-trend-up'), document.createTextNode('Strongest'));
        top.appendChild(chip);
      } else if (sorted.length > 1 && subject === weakest) {
        const chip = h('span', 'chip chip--weak');
        chip.append(icon('i-trend-down'), document.createTextNode('Weakest'));
        top.appendChild(chip);
      }
      top.appendChild(h('span', 'bar-row__score', `${Math.round(subject.score)}%`));
      const track = h('div', 'bar-row__track');
      track.setAttribute('aria-hidden', 'true');
      const fill = h('span');
      track.appendChild(fill);
      li.append(top, track);
      host.appendChild(li);
      fills.push(fill);
      fill.dataset.width = `${subject.score}%`;
    }
    const apply = () => fills.forEach((f) => f.style.setProperty('width', f.dataset.width ?? '0%'));
    if (animate) requestAnimationFrame(() => requestAnimationFrame(apply));
    else apply();
  }

  /** @param {Overview} data @param {boolean} animate */
  function renderExtremes(data, animate) {
    const { strongest, weakest, sorted } = extremes(data.subjects);
    /**
     * @param {'weak' | 'strong'} kind
     * @param {SubjectScore | undefined} subject
     */
    const fillCard = (kind, subject) => {
      if (!subject) return;
      $el(`#${kind}-name`).textContent = subject.name;
      const meter = $el(`#${kind}-meter`);
      const apply = () => meter.style.setProperty('width', `${subject.score}%`);
      if (animate) requestAnimationFrame(() => requestAnimationFrame(apply));
      else apply();
    };
    fillCard('weak', weakest);
    fillCard('strong', strongest);
    if (!strongest || !weakest) return;

    const gap = Math.round(strongest.score - weakest.score);
    const targeting = data.focus.filter((f) => f.subject === weakest.name && !f.done).length;
    let weakMeta = `${Math.round(weakest.score)}% average quiz score`;
    if (sorted.length > 1) weakMeta += `, ${gap} ${gap === 1 ? 'point' : 'points'} behind ${strongest.name}`;
    weakMeta += '.';
    if (targeting > 0) weakMeta += ` ${targeting} of today's ${targeting === 1 ? 'topic is' : 'topics are'} aimed at it.`;
    $el('#weak-meta').textContent = weakMeta;
    const practiceTopic = data.focus.find((f) => f.subject === weakest.name && !f.done)?.topic ?? weakest.name;
    const cta = $el('#weak-cta');
    if (!(cta instanceof HTMLAnchorElement)) throw new Error('#weak-cta must be a link');
    cta.href = tutorHref(practiceTopic);
    $el('#weak-cta-label').textContent = `Strengthen ${weakest.name} with the AI Tutor`;
    $el('#strong-meta').textContent = `${Math.round(strongest.score)}% average quiz score. Your best subject, so a short weekly quiz keeps it sharp.`;
  }

  /* ---------- Weekly chart: 3D columns ---------- */

  /** @type {Overview | null} */
  let current = null;
  const tip = $el('#tip');

  /** @param {DayMinutes} day */
  function dayLabel(day) {
    return new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).format(parseIsoDay(day.date));
  }

  /** @param {number} x @param {number} y @param {DayMinutes} day */
  function showTip(x, y, day) {
    tip.replaceChildren(h('span', 'tip__value', formatDuration(day.minutes)), h('span', 'tip__label', dayLabel(day)));
    tip.hidden = false;
    const rect = tip.getBoundingClientRect();
    const left = Math.min(Math.max(8, x - rect.width / 2), window.innerWidth - rect.width - 8);
    const top = y - rect.height - 14 < 8 ? y + 18 : y - rect.height - 14;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  const hideTip = () => {
    tip.hidden = true;
  };

  /** @param {boolean} animate */
  function renderWeeklyChart(animate) {
    if (!current) return;
    const wrap = $el('#chart-wrap');
    const stage = $el('#chart3d');
    const available = wrap.clientWidth;
    if (available === 0) return; // hidden (table view) — rendered again when shown

    const days = current.weekly;
    const width = Math.min(Math.max(available - 72, 260), 600);
    const height = 190;
    const maxMinutes = Math.max(...days.map((d) => d.minutes), 1);
    const maxScale = Math.max(240, Math.ceil(maxMinutes / 60) * 60);
    const colWidth = width / days.length;
    const barWidth = Math.min(24, Math.floor(colWidth * 0.52));

    stage.replaceChildren();
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    if (animate) delete stage.dataset.static;
    else stage.dataset.static = 'true';

    // Back wall with hairline hour gridlines
    const wall = h('div', 'c3-wall');
    wall.setAttribute('aria-hidden', 'true');
    for (let hour = 0; hour <= maxScale / 60; hour += 1) {
      const line = h('div', 'c3-line');
      line.style.bottom = `${(hour * 60 / maxScale) * height}px`;
      if (hour > 0) line.appendChild(h('span', undefined, `${hour}h`));
      wall.appendChild(line);
    }
    stage.appendChild(wall);

    // Floor plate
    if (Scene) {
      const plate = h('div', 'c3-plate');
      plate.style.left = '-8px';
      plate.setAttribute('aria-hidden', 'true');
      plate.appendChild(Scene.createCube({ w: width + 16, h: 12, d: 70, className: 'cube--plate' }));
      stage.appendChild(plate);
    }

    days.forEach((day, i) => {
      const isToday = i === days.length - 1;
      const cx = (i + 0.5) * colWidth;
      const barHeight = Math.max(3, (day.minutes / maxScale) * height);

      if (Scene) {
        const bar = h('div', 'c3-bar');
        bar.style.setProperty('--i', String(i));
        bar.style.left = `${cx - barWidth / 2}px`;
        bar.style.width = `${barWidth}px`;
        bar.style.height = `${barHeight}px`;
        bar.setAttribute('aria-hidden', 'true');
        bar.appendChild(Scene.createCube({ w: barWidth, h: barHeight, d: barWidth, className: isToday ? 'cube--accent' : 'cube--slate' }));
        stage.appendChild(bar);
      }

      if (isToday) {
        const value = h('div', 'c3-value', formatDuration(day.minutes));
        value.style.left = `${cx}px`;
        value.style.bottom = `${barHeight + 14}px`;
        value.style.transform = `translateX(-50%) translateZ(${barWidth / 2 + 4}px)`;
        value.setAttribute('aria-hidden', 'true');
        stage.appendChild(value);
      }

      const label = h('div', isToday ? 'c3-day is-today' : 'c3-day');
      label.style.left = `${i * colWidth}px`;
      label.style.width = `${colWidth}px`;
      label.style.transform = 'translateZ(36px)';
      label.setAttribute('aria-hidden', 'true');
      label.appendChild(h('b', undefined, new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(parseIsoDay(day.date))));
      label.appendChild(document.createTextNode(String(parseIsoDay(day.date).getDate())));
      stage.appendChild(label);

      // Hit target: the full column, in front of the bar
      const hit = document.createElement('button');
      hit.type = 'button';
      hit.className = 'c3-hit';
      hit.style.left = `${i * colWidth}px`;
      hit.style.width = `${colWidth}px`;
      hit.style.height = `${height}px`;
      hit.style.transform = `translateZ(${barWidth / 2 + 6}px)`;
      hit.setAttribute('aria-label', `${dayLabel(day)}: ${formatDuration(day.minutes)}`);
      hit.addEventListener('pointermove', (event) => showTip(event.clientX, event.clientY, day));
      hit.addEventListener('pointerleave', hideTip);
      hit.addEventListener('focus', () => {
        const r = hit.getBoundingClientRect();
        showTip(r.left + r.width / 2, r.top + r.height * 0.35, day);
      });
      hit.addEventListener('blur', hideTip);
      stage.appendChild(hit);
    });
  }

  /** @param {Overview} data @param {boolean} animate */
  function renderWeekly(data, animate) {
    const total = data.weekly.reduce((sum, d) => sum + d.minutes, 0);
    $el('#weekly-sub').textContent = `${formatDuration(total)} in total, ${formatDuration(total / data.weekly.length)} a day on average`;

    const rows = $el('#weekly-rows');
    rows.replaceChildren();
    for (const day of data.weekly) {
      const tr = document.createElement('tr');
      tr.append(h('td', undefined, dayLabel(day)), h('td', undefined, formatDuration(day.minutes)));
      rows.appendChild(tr);
    }
    renderWeeklyChart(animate);
  }

  /** @param {Overview} data @param {boolean} animate */
  function renderAll(data, animate) {
    current = data;
    renderGreeting(data);
    renderStats(data, animate);
    renderFocus(data);
    renderSubjects(data, animate);
    renderExtremes(data, animate);
    renderWeekly(data, animate);
  }

  /* ======================================================================
     Interaction: chart view toggle, tilt, drawer, sign out
     ====================================================================== */

  function initChartToggle() {
    const buttons = $$('.seg button');
    const chartWrap = $el('#chart-wrap');
    const tableWrap = $el('#table-wrap');
    for (const btn of buttons) {
      btn.addEventListener('click', () => {
        const view = btn.dataset.view === 'table' ? 'table' : 'chart';
        buttons.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        chartWrap.hidden = view === 'table';
        tableWrap.hidden = view === 'chart';
        hideTip();
        if (view === 'chart') renderWeeklyChart(false);
      });
    }
    let lastWidth = 0;
    let timer = 0;
    new ResizeObserver(() => {
      const width = chartWrap.clientWidth;
      if (Math.abs(width - lastWidth) < 8) return;
      lastWidth = width;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => renderWeeklyChart(false), 120);
    }).observe(chartWrap);
  }

  function initTilt() {
    if (reducedMotion() || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    for (const card of $$('.tilt')) {
      card.addEventListener('pointermove', (event) => {
        const r = card.getBoundingClientRect();
        const px = (event.clientX - r.left) / r.width - 0.5;
        const py = (event.clientY - r.top) / r.height - 0.5;
        card.classList.add('is-tilting');
        card.style.setProperty('--ry', `${(px * 9).toFixed(2)}deg`);
        card.style.setProperty('--rx', `${(-py * 9).toFixed(2)}deg`);
        card.style.setProperty('--mx', `${event.clientX - r.left}px`);
        card.style.setProperty('--my', `${event.clientY - r.top}px`);
      });
      card.addEventListener('pointerleave', () => {
        card.classList.remove('is-tilting');
        card.style.setProperty('--ry', '0deg');
        card.style.setProperty('--rx', '0deg');
      });
    }
  }

  /* ======================================================================
     Boot
     ====================================================================== */

  const loadingEl = $el('#loading');
  const errorEl = $el('#error');
  const dashEl = $el('#dash');
  let loadedAt = 0;
  let loading = false;

  /** @param {'loading' | 'error' | 'ready'} view */
  function show(view) {
    loadingEl.hidden = view !== 'loading';
    errorEl.hidden = view !== 'error';
    dashEl.hidden = view !== 'ready';
    loadingEl.setAttribute('aria-busy', String(view === 'loading'));
  }

  /** @param {{ silent: boolean }} options */
  async function load({ silent }) {
    if (loading) return;
    loading = true;
    if (!silent) show('loading');
    const result = await DashboardApi.getOverview();
    loading = false;

    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        redirectToLogin();
        return;
      }
      if (silent && current) return; // keep the last good render
      $el('#error-text').textContent = result.error.message;
      show('error');
      return;
    }

    loadedAt = Date.now();
    const firstPaint = !silent || !current;
    show('ready');
    renderAll(result.data, firstPaint);
    if (firstPaint) {
      // Stagger the one entrance sequence
      $$('.hello, .focus, .tile, .subjects, .weekly, .extreme, .quote-card').forEach((el, i) => el.style.setProperty('--i', String(i)));
      document.body.classList.add('is-ready');
      $el('#hello-title').focus({ preventScroll: true });
    }
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
      Scene.buildLogoScene($el('#hello-scene'), { compact: true });
    }
    Shell.mount({ current: 'dashboard' });
    initTilt();
    initChartToggle();
    $button('#retry').addEventListener('click', () => void load({ silent: false }));

    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !current) return;
      renderGreeting(current);
      if (Date.now() - loadedAt > CONFIG.staleAfterMs) void load({ silent: true });
    });

    document.body.classList.remove('is-booting');
    void load({ silent: false });
  }

  boot();
})();
