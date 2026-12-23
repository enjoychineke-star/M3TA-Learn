// @ts-check
/**
 * M3taLearn — Analytics.
 *
 * Shows the student how they study and how they are doing: a year of activity as a heatmap, weekly and
 * monthly performance, subject comparison, time spent, weak concepts, confidence growth and a GPA forecast.
 * The server calculates every number (and the forecast). This page only draws them.
 *
 * Going live: set useMock to false in config.js and delete the evaluation-mock.js and analytics-mock.js
 * script tags from analytics.html. The contract is documented above `request`.
 *
 * Needs (loaded first): config.js, scene.js, shell.js. Demo only: evaluation-mock.js, analytics-mock.js.
 */
(() => {
  'use strict';

  /* ======================================================================
     Types
     ====================================================================== */

  /**
   * @typedef {{ date: string, minutes: number }} HeatDay
   * @typedef {{ weekStart: string, minutes: number, avgScore: number, quizzes: number, current: boolean }} Week
   * @typedef {{ month: string, minutes: number, avgScore: number, current: boolean }} Month
   * @typedef {{ name: string, score: number, previous: number, minutes: number }} Subject
   * @typedef {'up' | 'down' | 'flat'} Trend
   * @typedef {{ concept: string, subject: string, quizTopic: string | null, accuracy: number, attempts: number, trend: Trend }} WeakConcept
   * @typedef {{ weekStart: string, confidence: number }} GrowthPoint
   * @typedef {{ weekStart: string, gpa: number, low: number, high: number, forecast: boolean }} ForecastPoint
   * @typedef {{ scale: number, current: number, projected: number, low: number, high: number, horizonWeeks: number, series: ForecastPoint[], basis: string[] }} Prediction
   * @typedef {{ heatmap: HeatDay[], weeks: Week[], months: Month[], subjects: Subject[], weakConcepts: WeakConcept[], growth: GrowthPoint[], prediction: Prediction }} Analytics
   *
   * @typedef {'leading' | 'competitive' | 'lagging'} BenchmarkStatus
   * @typedef {{ subject: string, studentScore: number, nationalAverage: number, cohortAverage: number, delta: number, status: BenchmarkStatus }} SubjectBenchmark
   * @typedef {{ studentAverage: number, nationalAverage: number, cohortAverage: number, nationalPercentile: number, cohortPercentile: number, subjects: SubjectBenchmark[], rankSummary: string }} NationalBenchmark
   * @typedef {'low' | 'moderate' | 'high' | 'critical'} RiskLevel
   * @typedef {{ riskLevel: RiskLevel, overallRiskScore: number, daysInactive: number, predictedWaecGrade: string, riskFactors: string[], interventions: string[] }} EarlyWarningReport
   * @typedef {{ topicId: string, topicName: string, subject: string, nationalMasteryPercent: number, difficultyTier: string, systemicGap: boolean, pedagogicalRecommendation: string }} HeatmapTopicNode
   * @typedef {{ nationalAverageMastery: number, executiveSummary: string, topicHeatmap: HeatmapTopicNode[] }} MacroHeatmap
   *
   * @typedef {'unauthorized' | 'network' | 'server' | 'rate'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   *
   * @typedef {{ useMock: boolean, apiBase: string, tutorUrl: string, quizUrl: string, requestTimeoutMs: number }} SharedConfig
   * @typedef {{
   *   mount: (o: { current: string }) => void,
   *   loadUser: () => Promise<{ ok: true, data: { name: string, role?: string } } | { ok: false, error: { code: string, message: string } }>,
   *   setUser: (name: string, role?: string) => void,
   *   redirectToLogin: () => void,
   *   dom: { h: (tag: string, className?: string, text?: string) => HTMLElement, icon: (id: string) => SVGSVGElement }
   * }} ShellApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => unknown }} SceneApi
   * @typedef {{
   *   analytics: () => Promise<unknown>,
   *   benchmarks?: () => Promise<unknown>,
   *   earlyWarning?: () => Promise<unknown>,
   *   macroHeatmap?: () => Promise<unknown>
   * }} MockApi
   * @typedef {{ label: string, value: number, low?: number, high?: number, forecast?: boolean, detail?: string }} ChartPoint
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
  if (!shared || !shell) throw new Error('config.js and shell.js must load before analytics.js');
  const Shell = shell;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  /** @type {MockApi | undefined} */
  const Mock = /** @type {MockApi | undefined} */ (Reflect.get(window, 'M3AnalyticsMock'));
  const { h, icon } = Shell.dom;

  const CONFIG = Object.freeze({
    useMock: shared.useMock,
    apiBase: shared.apiBase,
    tutorUrl: shared.tutorUrl,
    quizUrl: shared.quizUrl,
    requestTimeoutMs: shared.requestTimeoutMs,
  });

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

  /* ======================================================================
     Validation (everything off the wire passes through here)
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

  /** @param {unknown} v @param {string} what @param {number} min @param {number} max @returns {number} */
  function num(v, what, min, max) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @returns {boolean} */
  function bool(v, what) {
    if (typeof v !== 'boolean') throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @param {number} max @returns {unknown[]} */
  function list(v, what, max) {
    if (!Array.isArray(v) || v.length > max) throw new TypeError(what);
    return v;
  }

  /** A calendar day, YYYY-MM-DD, that really exists. @param {unknown} v @param {string} what @returns {string} */
  function day(v, what) {
    const text = str(v, what, 10);
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!m) throw new TypeError(what);
    const probe = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (probe.getMonth() !== Number(m[2]) - 1) throw new TypeError(what);
    return text;
  }

  /** @param {unknown} v @param {string} what @returns {Trend} */
  function trend(v, what) {
    if (v === 'up' || v === 'down' || v === 'flat') return v;
    throw new TypeError(what);
  }

  /** @param {unknown} raw @returns {Analytics} */
  function parseAnalytics(raw) {
    const root = rec(raw, 'analytics');
    const heatmap = list(rec(root.heatmap, 'heatmap').days, 'heatmap.days', 400).map((item) => {
      const d = rec(item, 'heatmap day');
      return { date: day(d.date, 'date'), minutes: int(d.minutes, 'minutes', 0, 1440) };
    });
    const weeks = list(root.weeks, 'weeks', 16).map((item) => {
      const w = rec(item, 'week');
      return { weekStart: day(w.weekStart, 'weekStart'), minutes: int(w.minutes, 'minutes', 0, 10080), avgScore: int(w.avgScore, 'avgScore', 0, 100), quizzes: int(w.quizzes, 'quizzes', 0, 500), current: bool(w.current, 'current') };
    });
    const months = list(root.months, 'months', 24).map((item) => {
      const m = rec(item, 'month');
      const key = str(m.month, 'month', 7);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) throw new TypeError('month');
      return { month: key, minutes: int(m.minutes, 'minutes', 0, 44640), avgScore: int(m.avgScore, 'avgScore', 0, 100), current: bool(m.current, 'current') };
    });
    const subjects = list(root.subjects, 'subjects', 16).map((item) => {
      const s = rec(item, 'subject');
      return { name: str(s.name, 'name', 60), score: int(s.score, 'score', 0, 100), previous: int(s.previous, 'previous', 0, 100), minutes: int(s.minutes, 'minutes', 0, 44640) };
    });
    const weakConcepts = list(root.weakConcepts, 'weakConcepts', 20).map((item) => {
      const c = rec(item, 'concept');
      return {
        concept: str(c.concept, 'concept', 80),
        subject: str(c.subject, 'subject', 60),
        quizTopic: c.quizTopic === null ? null : str(c.quizTopic, 'quizTopic', 60),
        accuracy: int(c.accuracy, 'accuracy', 0, 100),
        attempts: int(c.attempts, 'attempts', 0, 1_000_000),
        trend: trend(c.trend, 'trend'),
      };
    });
    const growth = list(root.growth, 'growth', 60).map((item) => {
      const g = rec(item, 'growth point');
      return { weekStart: day(g.weekStart, 'weekStart'), confidence: int(g.confidence, 'confidence', 0, 100) };
    });
    const p = rec(root.prediction, 'prediction');
    const scale = num(p.scale, 'scale', 1, 10);
    const series = list(p.series, 'series', 80).map((item) => {
      const f = rec(item, 'forecast point');
      const low = num(f.low, 'low', 0, scale);
      const high = num(f.high, 'high', 0, scale);
      if (low > high) throw new TypeError('range');
      return { weekStart: day(f.weekStart, 'weekStart'), gpa: num(f.gpa, 'gpa', 0, scale), low, high, forecast: bool(f.forecast, 'forecast') };
    });
    return {
      heatmap,
      weeks,
      months,
      subjects,
      weakConcepts,
      growth,
      prediction: {
        scale,
        current: num(p.current, 'current', 0, scale),
        projected: num(p.projected, 'projected', 0, scale),
        low: num(p.low, 'low', 0, scale),
        high: num(p.high, 'high', 0, scale),
        horizonWeeks: int(p.horizonWeeks, 'horizonWeeks', 1, 52),
        series,
        basis: list(p.basis, 'basis', 8).map((line) => str(line, 'basis', 400)),
      },
    };
  }

  /* ======================================================================
     Transport
     ====================================================================== */

  /** @type {Record<ErrorCode, string>} */
  const ERROR_MESSAGES = {
    unauthorized: 'Your session ended. Sign in again to continue.',
    network: 'I couldn\'t reach the analytics service. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
    rate: 'You\'re going quickly. Wait a few seconds and try again.',
  };

  /** @param {ErrorCode} code @returns {{ ok: false, error: ApiError }} */
  function fail(code) {
    return { ok: false, error: { code, message: ERROR_MESSAGES[code] } };
  }

  /** The browser's time zone, so weeks, months and "today" follow this student's own calendar. */
  const tzQuery = (() => {
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return zone ? `?tz=${encodeURIComponent(zone)}` : '';
    } catch {
      return '';
    }
  })();

  /**
   * Real transport (JSON over HTTPS, cookie session).
   *
   *   GET {apiBase}/analytics?tz=<IANA zone>     (the zone is the browser's; the server falls back to UTC)
   *     200 → {
   *       heatmap:  { days: [{ date: "YYYY-MM-DD", minutes: 0-1440 }] },   // oldest first, ends today, whole weeks back to a Monday
   *       weeks:    [{ weekStart, minutes, avgScore: 0-100, quizzes, current: bool }],   // last 8 weeks, oldest first
   *       months:   [{ month: "YYYY-MM", minutes, avgScore, current }],                  // last 6 months
   *       subjects: [{ name, score, previous, minutes }],                // score now, score a month ago, minutes in the last 30 days
   *       weakConcepts: [{ concept, subject, quizTopic: string | null, accuracy: 0-100, attempts, trend: "up"|"down"|"flat" }],
   *       growth:   [{ weekStart, confidence: 0-100 }],                  // weekly, oldest first, ends with today's confidence
   *       prediction: { scale: 5, current, projected, low, high, horizonWeeks,
   *                     series: [{ weekStart, gpa, low, high, forecast: bool }],   // actual weeks, then forecast weeks
   *                     basis: ["plain-language reasons"] }
   *     }
   *   401/403 not signed in · 429 slow down · other non-2xx → server error
   *
   * The server owns the forecast. Never compute it in the browser.
   *
   * @returns {Promise<Result<unknown>>}
   */
  async function request() {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
    try {
      const response = await fetch(`${CONFIG.apiBase}/analytics${tzQuery}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) return fail('unauthorized');
      if (response.status === 429) return fail('rate');
      if (!response.ok) return fail('server');
      return { ok: true, data: /** @type {unknown} */ (await response.json()) };
    } catch (error) {
      return error instanceof SyntaxError ? fail('server') : fail('network');
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** @returns {Promise<Result<Analytics>>} */
  async function loadAnalytics() {
    /** @type {Result<unknown>} */
    let raw;
    if (CONFIG.useMock) {
      if (!Mock) return fail('server');
      try {
        raw = { ok: true, data: await Mock.analytics() };
      } catch {
        raw = fail('server');
      }
    } else {
      raw = await request();
    }
    if (!raw.ok) return raw;
    try {
      return { ok: true, data: parseAnalytics(raw.data) };
    } catch {
      return fail('server');
    }
  }

  /* ======================================================================
     Formatting + small helpers
     ====================================================================== */

  /** @param {string} text YYYY-MM-DD @returns {Date} */
  function parseDay(text) {
    const [y, m, d] = text.split('-').map(Number);
    return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, 12);
  }

  const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const shortFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
  const monthFmt = new Intl.DateTimeFormat(undefined, { month: 'short' });
  const monthLongFmt = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });

  /** @param {number} minutes @returns {string} */
  function duration(minutes) {
    const m = Math.round(minutes);
    if (m < 60) return `${m}m`;
    const hours = Math.floor(m / 60);
    const rest = m % 60;
    return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
  }

  /** @param {number} minutes @returns {string} */
  const hoursText = (minutes) => `${Math.round(minutes / 6) / 10}h`;

  /** @param {number} n @returns {string} */
  const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');

  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /**
   * A change with an arrow icon and a sign, so it never relies on colour alone.
   * @param {HTMLElement} host @param {number} value @param {string} text what to show after the arrow
   * @param {string} rest
   */
  function setDelta(host, value, text, rest) {
    host.replaceChildren();
    const kind = value > 0 ? 'up' : value < 0 ? 'down' : 'flat';
    const chip = h('span', `delta delta--${kind}`);
    chip.append(icon(`i-${kind}`), h('span', undefined, text));
    host.append(chip, document.createTextNode(` ${rest}`));
  }

  /**
   * A table people can read instead of the chart (screen readers, copy and paste).
   * @param {string} caption @param {string[]} headers @param {string[][]} rows @returns {HTMLElement}
   */
  function tableView(caption, headers, rows) {
    const details = document.createElement('details');
    details.className = 'table-view';
    details.append(h('summary', undefined, 'View as a table'));
    const table = document.createElement('table');
    table.append(h('caption', 'sr-only', caption));
    const head = document.createElement('tr');
    for (const text of headers) head.append(h('th', undefined, text));
    const thead = document.createElement('thead');
    thead.append(head);
    const tbody = document.createElement('tbody');
    for (const row of rows) {
      const tr = document.createElement('tr');
      row.forEach((cell, i) => {
        const td = document.createElement(i === 0 ? 'th' : 'td');
        td.textContent = cell;
        if (i === 0) td.setAttribute('scope', 'row');
        tr.append(td);
      });
      tbody.append(tr);
    }
    table.append(thead, tbody);
    details.append(table);
    return details;
  }

  /** @param {HTMLElement} host @param {string} text */
  function emptyNote(host, text) {
    host.replaceChildren(h('p', 'empty', text));
  }

  /* ======================================================================
     Headline numbers
     ====================================================================== */

  /** @param {Analytics} data */
  function renderStats(data) {
    const days = data.heatmap;
    const sum = (/** @type {HeatDay[]} */ list) => list.reduce((total, d) => total + d.minutes, 0);
    const last30 = days.slice(-30);
    const before30 = days.slice(-60, -30);
    $el('#stat-time').textContent = hoursText(sum(last30));
    const timeDelta = $el('#stat-time-delta');
    if (before30.length === 30 && sum(before30) > 0) {
      const pct = Math.round(((sum(last30) - sum(before30)) / sum(before30)) * 100);
      setDelta(timeDelta, pct, `${signed(pct)}%`, 'vs the 30 days before');
    } else {
      timeDelta.textContent = '';
    }

    const active = last30.filter((d) => d.minutes > 0).length;
    $el('#stat-days').textContent = String(active);
    const activeBefore = before30.filter((d) => d.minutes > 0).length;
    const daysDelta = $el('#stat-days-delta');
    if (before30.length === 30) setDelta(daysDelta, active - activeBefore, signed(active - activeBefore), 'vs the 30 days before');
    else daysDelta.textContent = '';

    const weeks = data.weeks;
    const latest = weeks[weeks.length - 1];
    const earlier = weeks[weeks.length - 5];
    $el('#stat-score').textContent = latest ? `${latest.avgScore}%` : '—';
    const scoreDelta = $el('#stat-score-delta');
    if (latest && earlier) setDelta(scoreDelta, latest.avgScore - earlier.avgScore, `${signed(latest.avgScore - earlier.avgScore)} points`, 'vs 4 weeks ago');
    else scoreDelta.textContent = '';

    const growth = data.growth;
    const first = growth[0];
    const last = growth[growth.length - 1];
    const growthText = $el('#stat-growth');
    const growthDelta = $el('#stat-growth-delta');
    if (first && last && growth.length > 1) {
      const change = last.confidence - first.confidence;
      growthText.textContent = signed(change);
      setDelta(growthDelta, change, `now ${last.confidence}%`, `from ${first.confidence}%`);
    } else {
      growthText.textContent = '—';
      growthDelta.textContent = '';
    }
  }

  /* ======================================================================
     1. Heatmap
     ====================================================================== */

  /** @param {number} minutes @returns {0 | 1 | 2 | 3 | 4} */
  function level(minutes) {
    if (minutes <= 0) return 0;
    if (minutes < 30) return 1;
    if (minutes < 90) return 2;
    if (minutes < 150) return 3;
    return 4;
  }

  /** @type {HTMLElement[][]} rows (Monday first) of cells (oldest week first) */
  let heatCells = [];
  let heatRow = 0;
  let heatCol = 0;

  /** @param {HeatDay[]} days @returns {{ current: number, longest: number }} */
  function streaks(days) {
    let longest = 0;
    let run = 0;
    for (const d of days) {
      run = d.minutes > 0 ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    return { current: run, longest };
  }

  /** @param {HTMLElement} cell */
  function showHeatTip(cell) {
    const tip = $el('#heat-tip');
    const box = $el('#heat').getBoundingClientRect();
    const at = cell.getBoundingClientRect();
    tip.replaceChildren(h('strong', undefined, cell.dataset.when ?? ''), document.createTextNode(` ${cell.dataset.what ?? ''}`));
    tip.hidden = false;
    const left = Math.min(Math.max(at.left - box.left + at.width / 2, 90), Math.max(90, box.width - 90));
    tip.style.setProperty('left', `${left}px`);
    tip.style.setProperty('top', `${at.top - box.top - 8}px`);
  }

  function hideHeatTip() {
    $el('#heat-tip').hidden = true;
  }

  /** @param {number} row @param {number} col */
  function focusHeat(row, col) {
    const rowCells = heatCells[row];
    const cell = rowCells?.[col];
    if (!cell) return;
    const old = heatCells[heatRow]?.[heatCol];
    if (old) old.tabIndex = -1;
    heatRow = row;
    heatCol = col;
    cell.tabIndex = 0;
    cell.focus({ preventScroll: false });
  }

  let heatColumns = 53;

  /** Grows the cells so the year fills the card on wide screens. On narrow screens it keeps them readable and scrolls. @param {number} columns */
  function sizeHeatmap(columns) {
    heatColumns = columns;
    const room = $el('#heat').clientWidth - 38 - 8;
    const fit = Math.floor((room - (columns - 1) * 3) / columns);
    const size = window.innerWidth <= 640 ? 12 : Math.min(20, Math.max(12, fit));
    $el('#main').style.setProperty('--cell', `${size}px`);
  }

  /** @param {Analytics} data */
  function renderHeatmap(data) {
    const days = data.heatmap;
    const grid = $el('#heat-grid');
    const months = $el('#heat-months');
    grid.replaceChildren();
    months.replaceChildren();
    hideHeatTip();
    heatCells = [];

    const first = days[0];
    if (!first) {
      $el('#heat-summary').textContent = 'No study activity yet. Your first session will show up here.';
      return;
    }
    // Rows are weekdays (Monday first). The first day is a Monday, so a day's row is its index modulo 7.
    const offset = (parseDay(first.date).getDay() + 6) % 7;
    const slots = /** @type {(HeatDay | null)[]} */ ([...Array(offset).fill(null), ...days]);
    const columns = Math.ceil(slots.length / 7);
    const rowNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

    for (let r = 0; r < 7; r += 1) {
      const row = h('div', 'heat__row');
      row.setAttribute('role', 'row');
      /** @type {HTMLElement[]} */
      const rowCells = [];
      for (let c = 0; c < columns; c += 1) {
        const slot = slots[c * 7 + r] ?? null;
        const cell = h('div', 'cell');
        if (slot) {
          const date = parseDay(slot.date);
          const when = dayFmt.format(date);
          const what = slot.minutes === 0 ? 'no study' : `${duration(slot.minutes)} studied`;
          cell.setAttribute('role', 'gridcell');
          cell.setAttribute('aria-label', `${when}: ${what}`);
          cell.dataset.level = String(level(slot.minutes));
          cell.dataset.date = slot.date;
          cell.dataset.when = when;
          cell.dataset.what = what;
          cell.tabIndex = -1;
          cell.addEventListener('mouseenter', () => showHeatTip(cell));
          cell.addEventListener('mouseleave', hideHeatTip);
          cell.addEventListener('focus', () => showHeatTip(cell));
          cell.addEventListener('blur', hideHeatTip);
          cell.addEventListener('click', () => focusHeat(r, c));
        } else {
          cell.setAttribute('role', 'presentation');
          cell.classList.add('cell--empty');
          cell.setAttribute('aria-hidden', 'true');
        }
        rowCells.push(cell);
        row.append(cell);
      }
      row.setAttribute('aria-label', rowNames[r] ?? '');
      heatCells.push(rowCells);
      grid.append(row);
    }

    // Start the roving focus on today (the last real cell).
    const lastIndex = slots.length - 1;
    heatRow = lastIndex % 7;
    heatCol = Math.floor(lastIndex / 7);
    const start = heatCells[heatRow]?.[heatCol];
    if (start) start.tabIndex = 0;

    // Month labels sit above the first week of each month.
    months.style.setProperty('grid-template-columns', `repeat(${columns}, var(--cell))`);
    let lastLabelColumn = -10;
    for (let c = 0; c < columns; c += 1) {
      const monday = slots[c * 7] ?? slots[c * 7 + 1];
      if (!monday) continue;
      const date = parseDay(monday.date);
      const startsMonth = date.getDate() <= 7;
      if (!startsMonth || c - lastLabelColumn < 3 || c > columns - 2) continue;
      const label = h('span', undefined, monthFmt.format(date));
      label.style.setProperty('grid-column', String(c + 1));
      months.append(label);
      lastLabelColumn = c;
    }

    const total = days.reduce((sum, d) => sum + d.minutes, 0);
    const active = days.filter((d) => d.minutes > 0).length;
    const { current, longest } = streaks(days);
    $el('#heat-summary').textContent = `${Math.round(total / 60)} hours across ${active} days. Current streak ${current} ${current === 1 ? 'day' : 'days'}, longest ${longest}.`;

    sizeHeatmap(columns);
    const scroller = $el('#heat-scroll');
    scroller.scrollLeft = scroller.scrollWidth;
  }

  /** @param {KeyboardEvent} event */
  function onHeatKey(event) {
    const moves = /** @type {Record<string, [number, number]>} */ ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] });
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      const row = Math.min(6, Math.max(0, heatRow + move[0]));
      let col = heatCol + move[1];
      // Skip over empty slots at the ends of the year.
      const target = heatCells[row]?.[col];
      if (!target || target.classList.contains('cell--empty')) col = heatCol;
      focusHeat(row, col);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const rowCells = heatCells[heatRow] ?? [];
      const real = rowCells.map((c, i) => (c.classList.contains('cell--empty') ? -1 : i)).filter((i) => i >= 0);
      const target = event.key === 'Home' ? real[0] : real[real.length - 1];
      if (target !== undefined) focusHeat(heatRow, target);
    } else if (event.key === 'Escape') {
      hideHeatTip();
    }
  }

  /* ======================================================================
     2 + 3. Performance bars (weekly and monthly share one renderer)
     ====================================================================== */

  /**
   * @param {HTMLElement} host
   * @param {{ label: string, sub: string, value: number, current: boolean, aria: string }[]} items
   * @param {string} caption
   * @param {string[][]} rows table rows for the table view
   */
  function renderBars(host, items, caption, rows) {
    host.replaceChildren();
    if (items.length === 0) {
      emptyNote(host, 'Take a quiz and your performance will show up here.');
      return;
    }
    const list = document.createElement('ol');
    list.className = 'bars';
    for (const item of items) {
      const li = document.createElement('li');
      li.className = item.current ? 'bar bar--current' : 'bar';
      li.setAttribute('aria-label', item.aria);
      const value = h('span', 'bar__value', `${item.value}%`);
      const track = h('span', 'bar__track');
      track.setAttribute('aria-hidden', 'true');
      const fill = h('span', 'bar__fill');
      track.append(fill);
      li.append(value, track, h('span', 'bar__label', item.label), h('span', 'bar__sub', item.sub));
      list.append(li);
      const target = Math.max(2, Math.min(100, item.value));
      if (reducedMotion()) fill.style.setProperty('height', `${target}%`);
      else requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty('height', `${target}%`)));
    }
    host.append(list, tableView(caption, ['Period', 'Average score', 'Study time', 'Quizzes'], rows));
  }

  /** @param {Analytics} data */
  function renderWeekly(data) {
    renderBars(
      $el('#weekly'),
      data.weeks.map((w) => ({
        label: w.current ? 'This week' : shortFmt.format(parseDay(w.weekStart)),
        sub: duration(w.minutes),
        value: w.avgScore,
        current: w.current,
        aria: `Week of ${shortFmt.format(parseDay(w.weekStart))}${w.current ? ' (so far)' : ''}: ${w.avgScore}% average, ${w.quizzes} ${w.quizzes === 1 ? 'quiz' : 'quizzes'}, ${duration(w.minutes)} studied`,
      })),
      'Weekly performance',
      data.weeks.map((w) => [`Week of ${shortFmt.format(parseDay(w.weekStart))}${w.current ? ' (so far)' : ''}`, `${w.avgScore}%`, duration(w.minutes), String(w.quizzes)]),
    );
  }

  /** @param {Analytics} data */
  function renderMonthly(data) {
    renderBars(
      $el('#monthly'),
      data.months.map((m) => {
        const date = parseDay(`${m.month}-01`);
        return {
          label: monthFmt.format(date),
          sub: hoursText(m.minutes),
          value: m.avgScore,
          current: m.current,
          aria: `${monthLongFmt.format(date)}${m.current ? ' (so far)' : ''}: ${m.avgScore}% average, ${duration(m.minutes)} studied`,
        };
      }),
      'Monthly performance',
      data.months.map((m) => [`${monthLongFmt.format(parseDay(`${m.month}-01`))}${m.current ? ' (so far)' : ''}`, `${m.avgScore}%`, duration(m.minutes), '—']),
    );
  }

  /* ======================================================================
     4. Subject comparison
     ====================================================================== */

  /** @param {Analytics} data */
  function renderSubjects(data) {
    const host = $el('#subjects');
    host.replaceChildren();
    if (data.subjects.length === 0) {
      emptyNote(host, 'Your subjects will appear here after your first quiz.');
      return;
    }
    const sorted = [...data.subjects].sort((a, b) => b.score - a.score);
    const list = document.createElement('ul');
    list.className = 'subjects';
    for (const s of sorted) {
      const change = s.score - s.previous;
      const li = document.createElement('li');
      li.className = 'subject';
      li.setAttribute('aria-label', `${s.name}: ${s.score}% now, ${s.previous}% a month ago`);
      const bars = h('span', 'subject__bars');
      bars.setAttribute('aria-hidden', 'true');
      for (const [kind, value] of /** @type {const} */ ([['now', s.score], ['before', s.previous]])) {
        const track = h('span', 'meter');
        const fill = h('span', `meter__fill meter__fill--${kind}`);
        track.append(fill);
        bars.append(track);
        if (reducedMotion()) fill.style.setProperty('width', `${value}%`);
        else requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty('width', `${value}%`)));
      }
      const delta = h('span', 'subject__delta');
      setDelta(delta, change, `${signed(change)}`, '');
      const nums = h('span', 'subject__nums');
      nums.append(h('strong', undefined, `${s.score}%`), h('small', undefined, `was ${s.previous}%`));
      li.append(h('span', 'subject__name', s.name), bars, nums, delta);
      list.append(li);
    }
    host.append(list, tableView('Subject comparison', ['Subject', 'Now', 'A month ago', 'Change'], sorted.map((s) => [s.name, `${s.score}%`, `${s.previous}%`, signed(s.score - s.previous)])));
  }

  /* ======================================================================
     5. Time spent
     ====================================================================== */

  /** @param {Analytics} data */
  function renderTime(data) {
    const host = $el('#time');
    host.replaceChildren();
    const last30 = data.heatmap.slice(-30);
    const total = last30.reduce((sum, d) => sum + d.minutes, 0);
    $el('#time-sub').textContent = `${duration(total)} in the last 30 days, about ${duration(total / Math.max(1, last30.length))} a day`;

    const subjectTotal = data.subjects.reduce((sum, s) => sum + s.minutes, 0);
    const byTime = [...data.subjects].sort((a, b) => b.minutes - a.minutes);
    const list = document.createElement('ul');
    list.className = 'timelist';
    for (const s of byTime) {
      const share = subjectTotal > 0 ? Math.round((s.minutes / subjectTotal) * 100) : 0;
      const li = document.createElement('li');
      li.className = 'timerow';
      li.setAttribute('aria-label', `${s.name}: ${duration(s.minutes)}, ${share}% of your study time`);
      const track = h('span', 'meter');
      track.setAttribute('aria-hidden', 'true');
      const fill = h('span', 'meter__fill meter__fill--now');
      track.append(fill);
      li.append(h('span', 'timerow__name', s.name), track, h('span', 'timerow__value', `${duration(s.minutes)} · ${share}%`));
      list.append(li);
      if (reducedMotion()) fill.style.setProperty('width', `${share}%`);
      else requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty('width', `${share}%`)));
    }

    // Which weekdays you study most, from the last twelve weeks.
    const recent = data.heatmap.slice(-84);
    const totals = Array(7).fill(0);
    const counts = Array(7).fill(0);
    for (const d of recent) {
      const row = (parseDay(d.date).getDay() + 6) % 7;
      totals[row] += d.minutes;
      counts[row] += 1;
    }
    const averages = totals.map((t, i) => (counts[i] > 0 ? t / counts[i] : 0));
    const best = Math.max(...averages, 1);
    const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const longNames = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
    const topIndex = averages.indexOf(Math.max(...averages));

    const week = h('div', 'weekday');
    const weekTitle = h('h3', 'weekday__title', total > 0 ? `You study most on ${longNames[topIndex] ?? ''}` : 'Your weekly rhythm');
    const columns = document.createElement('ol');
    columns.className = 'weekday__cols';
    averages.forEach((avg, i) => {
      const li = document.createElement('li');
      li.className = i === topIndex ? 'wd wd--top' : 'wd';
      li.setAttribute('aria-label', `${longNames[i] ?? ''}: about ${duration(avg)} on average`);
      const track = h('span', 'wd__track');
      track.setAttribute('aria-hidden', 'true');
      const fill = h('span', 'wd__fill');
      track.append(fill);
      li.append(track, h('span', 'wd__name', names[i] ?? ''), h('span', 'wd__value', duration(avg)));
      columns.append(li);
      const target = Math.max(3, Math.round((avg / best) * 100));
      if (reducedMotion()) fill.style.setProperty('height', `${target}%`);
      else requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty('height', `${target}%`)));
    });
    week.append(weekTitle, columns);

    host.append(list, week, tableView('Time spent by subject', ['Subject', 'Time (30 days)', 'Share'], byTime.map((s) => [s.name, duration(s.minutes), `${subjectTotal > 0 ? Math.round((s.minutes / subjectTotal) * 100) : 0}%`])));
  }

  /* ======================================================================
     6. Weak concepts
     ====================================================================== */

  /** @type {Record<Trend, string>} */
  const TREND_TEXT = { up: 'Improving', down: 'Slipping', flat: 'Steady' };

  /** @param {Analytics} data */
  function renderWeak(data) {
    const host = $el('#weak');
    host.replaceChildren();
    const concepts = [...data.weakConcepts].sort((a, b) => a.accuracy - b.accuracy).slice(0, 5);
    if (concepts.length === 0) {
      host.append(h('li', 'empty', 'No weak concepts yet. Take a quiz and this list fills itself in.'));
      return;
    }
    concepts.forEach((c, index) => {
      const li = document.createElement('li');
      li.className = 'concept';
      const rank = h('span', 'concept__rank', String(index + 1));
      rank.setAttribute('aria-hidden', 'true');

      const main = h('div', 'concept__main');
      const title = h('div', 'concept__title');
      title.append(h('strong', undefined, c.concept), h('span', 'tag', c.subject));
      if (c.accuracy < 60) title.append(h('span', 'tag tag--focus', 'Needs work'));
      const track = h('span', 'meter');
      track.setAttribute('aria-hidden', 'true');
      const fill = h('span', 'meter__fill meter__fill--now');
      track.append(fill);
      main.append(title, track);
      if (reducedMotion()) fill.style.setProperty('width', `${c.accuracy}%`);
      else requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty('width', `${c.accuracy}%`)));

      const stats = h('div', 'concept__stats');
      stats.append(h('strong', undefined, `${c.accuracy}%`), h('small', undefined, `${c.attempts} questions`));
      const trendEl = h('span', `delta delta--${c.trend} concept__trend`);
      trendEl.append(icon(`i-${c.trend}`), h('span', undefined, TREND_TEXT[c.trend]));

      const actions = h('div', 'concept__actions');
      const explain = document.createElement('a');
      explain.className = 'btn btn--secondary btn--sm';
      explain.href = `${CONFIG.tutorUrl}?topic=${encodeURIComponent(c.concept)}`;
      explain.append(h('span', 'btn__label', 'Explain'));
      explain.setAttribute('aria-label', `Ask the AI Tutor to explain ${c.concept}`);
      actions.append(explain);
      if (c.quizTopic) {
        const quiz = document.createElement('a');
        quiz.className = 'btn btn--ghost btn--sm';
        quiz.href = `${CONFIG.quizUrl}?topic=${encodeURIComponent(c.quizTopic)}`;
        quiz.append(h('span', 'btn__label', 'Quiz'));
        quiz.setAttribute('aria-label', `Take a ${c.quizTopic} quiz`);
        actions.append(quiz);
      }
      li.append(rank, main, stats, trendEl, actions);
      host.append(li);
    });
  }

  /* ======================================================================
     7 + 8. Line charts (growth and prediction)
     ====================================================================== */

  const SVG_NS = 'http://www.w3.org/2000/svg';

  /**
   * @param {string} tag @param {Record<string, string | number>} attrs @param {Element} [parent]
   * @returns {SVGElement}
   */
  function svgEl(tag, attrs, parent) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    if (parent) parent.append(node);
    return node;
  }

  /**
   * @typedef {{
   *   points: ChartPoint[],
   *   min: number,
   *   max: number,
   *   ticks: number[],
   *   format: (n: number) => string,
   *   summary: string,
   *   endLabel: string,
   *   band: boolean
   * }} LineSpec
   */

  /**
   * Draws one line chart into `host`: recessive grid, direct label on the last point, a crosshair with a tooltip on
   * hover, and the arrow keys when the chart has focus. A forecast (dashed) continues from the last actual point and
   * can carry a likely-range band.
   * @param {HTMLElement} host @param {LineSpec} spec
   */
  function drawLine(host, spec) {
    host.replaceChildren();
    const n = spec.points.length;
    if (n < 2) {
      emptyNote(host, 'Not enough data yet. Keep studying and this chart will fill in.');
      return;
    }
    const width = Math.max(260, Math.floor(host.clientWidth));
    const height = width < 420 ? 210 : 240;
    const pad = { l: 40, r: 54, t: 14, b: 30 };
    const innerW = width - pad.l - pad.r;
    const innerH = height - pad.t - pad.b;
    const x = (/** @type {number} */ i) => pad.l + (innerW * i) / (n - 1);
    const span = spec.max - spec.min || 1;
    const y = (/** @type {number} */ v) => pad.t + innerH * (1 - (v - spec.min) / span);

    const svg = svgEl('svg', { class: 'chart__svg', width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true', focusable: 'false' });
    for (const t of spec.ticks) {
      svgEl('line', { class: 'chart__grid', x1: pad.l, x2: width - pad.r, y1: y(t), y2: y(t) }, svg);
      const label = svgEl('text', { class: 'chart__tick', x: pad.l - 8, y: y(t) + 4, 'text-anchor': 'end' }, svg);
      label.textContent = spec.format(t);
    }
    const labelAt = [0, Math.floor((n - 1) / 2), n - 1];
    for (const i of labelAt) {
      const point = spec.points[i];
      if (!point) continue;
      const anchor = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
      const label = svgEl('text', { class: 'chart__tick', x: x(i), y: height - 8, 'text-anchor': anchor }, svg);
      label.textContent = point.label;
    }

    const lastActual = (() => {
      let idx = 0;
      spec.points.forEach((p, i) => {
        if (!p.forecast) idx = i;
      });
      return idx;
    })();
    const hasForecast = spec.points.some((p) => p.forecast);

    if (spec.band && hasForecast) {
      const forecastPoints = spec.points.map((p, i) => ({ p, i })).filter(({ i }) => i >= lastActual);
      const upper = forecastPoints.map(({ p, i }) => `${x(i)},${y(p.high ?? p.value)}`);
      const lower = [...forecastPoints].reverse().map(({ p, i }) => `${x(i)},${y(p.low ?? p.value)}`);
      svgEl('polygon', { class: 'chart__band', points: [...upper, ...lower].join(' ') }, svg);
    }

    const actualPath = spec.points.slice(0, lastActual + 1).map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(p.value)}`).join(' ');
    svgEl('path', { class: 'chart__line', d: actualPath }, svg);
    if (hasForecast) {
      const forecastPath = spec.points.slice(lastActual).map((p, i) => `${i === 0 ? 'M' : 'L'}${x(lastActual + i)},${y(p.value)}`).join(' ');
      svgEl('path', { class: 'chart__line chart__line--forecast', d: forecastPath }, svg);
      svgEl('line', { class: 'chart__today', x1: x(lastActual), x2: x(lastActual), y1: pad.t, y2: height - pad.b }, svg);
    }

    const endIndex = n - 1;
    const endPoint = spec.points[endIndex];
    if (endPoint) {
      svgEl('circle', { class: hasForecast ? 'chart__dot chart__dot--forecast' : 'chart__dot', cx: x(endIndex), cy: y(endPoint.value), r: 5 }, svg);
      const text = svgEl('text', { class: 'chart__end', x: x(endIndex) + 10, y: y(endPoint.value) + 4 }, svg);
      text.textContent = spec.endLabel;
    }
    if (hasForecast) {
      const mark = spec.points[lastActual];
      if (mark) svgEl('circle', { class: 'chart__dot', cx: x(lastActual), cy: y(mark.value), r: 5 }, svg);
    }

    // Hover / keyboard layer
    const cross = svgEl('line', { class: 'chart__cross', x1: 0, x2: 0, y1: pad.t, y2: height - pad.b, visibility: 'hidden' }, svg);
    const focusDot = svgEl('circle', { class: 'chart__dot chart__dot--hover', r: 5, visibility: 'hidden' }, svg);
    const tip = h('div', 'tip tip--chart');
    tip.hidden = true;
    tip.setAttribute('role', 'tooltip');

    /** @param {number} index */
    const show = (index) => {
      const p = spec.points[index];
      if (!p) return;
      cross.setAttribute('x1', String(x(index)));
      cross.setAttribute('x2', String(x(index)));
      cross.setAttribute('visibility', 'visible');
      focusDot.setAttribute('cx', String(x(index)));
      focusDot.setAttribute('cy', String(y(p.value)));
      focusDot.setAttribute('visibility', 'visible');
      tip.replaceChildren(h('strong', undefined, p.label), document.createTextNode(` ${p.detail ?? spec.format(p.value)}`));
      tip.hidden = false;
      const left = Math.min(Math.max(x(index), 70), Math.max(70, width - 70));
      tip.style.setProperty('left', `${left}px`);
      tip.style.setProperty('top', `${y(p.value) - 12}px`);
      cursor = index;
    };
    const hide = () => {
      cross.setAttribute('visibility', 'hidden');
      focusDot.setAttribute('visibility', 'hidden');
      tip.hidden = true;
    };
    let cursor = endIndex;

    host.tabIndex = 0;
    host.setAttribute('role', 'group');
    host.setAttribute('aria-label', `${spec.summary} Use the left and right arrow keys to read each point, or open the table below.`);
    svg.addEventListener('pointermove', (event) => {
      const box = svg.getBoundingClientRect();
      const px = ((event.clientX - box.left) / box.width) * width;
      show(Math.min(n - 1, Math.max(0, Math.round(((px - pad.l) / innerW) * (n - 1)))));
    });
    svg.addEventListener('pointerleave', hide);
    host.onfocus = () => show(cursor);
    host.onblur = hide;
    host.onkeydown = (event) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        show(Math.min(n - 1, Math.max(0, cursor + (event.key === 'ArrowRight' ? 1 : -1))));
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        show(event.key === 'Home' ? 0 : n - 1);
      } else if (event.key === 'Escape') {
        hide();
      }
    };
    host.append(svg, tip);
  }

  /** @param {Analytics} data */
  function renderGrowth(data) {
    const host = $el('#growth-chart');
    const points = data.growth.map((g) => ({ label: shortFmt.format(parseDay(g.weekStart)), value: g.confidence, detail: `${g.confidence}% confidence` }));
    const values = points.map((p) => p.value);
    const min = values.length > 0 ? Math.max(0, Math.floor((Math.min(...values) - 5) / 10) * 10) : 0;
    const max = values.length > 0 ? Math.min(100, Math.ceil((Math.max(...values) + 5) / 10) * 10) : 100;
    const ticks = [];
    for (let t = min; t <= max; t += (max - min) > 40 ? 20 : 10) ticks.push(t);
    const first = points[0];
    const last = points[points.length - 1];
    drawLine(host, {
      points,
      min,
      max,
      ticks,
      format: (n) => `${n}%`,
      summary: first && last ? `Confidence over ${points.length} weeks: from ${first.value}% to ${last.value}%.` : 'Confidence over time.',
      endLabel: last ? `${last.value}%` : '',
      band: false,
    });
    const facts = $el('#growth-facts');
    facts.replaceChildren();
    if (data.growth.length > 1) {
      const steps = data.growth.slice(1).map((g, i) => ({ change: g.confidence - (data.growth[i]?.confidence ?? g.confidence), week: g.weekStart }));
      const best = steps.reduce((top, s) => (s.change > top.change ? s : top), steps[0] ?? { change: 0, week: data.growth[0]?.weekStart ?? '' });
      const upWeeks = steps.filter((s) => s.change > 0).length;
      const addFact = (/** @type {string} */ label, /** @type {string} */ value) => {
        const item = h('div', 'fact');
        item.append(h('dt', undefined, label), h('dd', undefined, value));
        facts.append(item);
      };
      addFact('Biggest weekly jump', `${signed(best.change)} points (week of ${shortFmt.format(parseDay(best.week))})`);
      addFact('Weeks it went up', `${upWeeks} of ${steps.length}`);
      addFact('Your confidence now', `${data.growth[data.growth.length - 1]?.confidence ?? 0}%`);
    }
    const table = $el('#growth-table');
    table.replaceChildren(data.growth.length > 0 ? tableView('Confidence by week', ['Week of', 'Confidence'], data.growth.map((g) => [shortFmt.format(parseDay(g.weekStart)), `${g.confidence}%`])) : document.createTextNode(''));
  }

  /** @param {Analytics} data */
  function renderPrediction(data) {
    const p = data.prediction;
    $el('#pred-sub').textContent = `Where your GPA is heading on a scale of ${p.scale.toFixed(1)}`;
    $el('#pred-now').textContent = p.current.toFixed(2);
    $el('#pred-future-label').textContent = `In ${p.horizonWeeks} weeks`;
    $el('#pred-future').textContent = p.projected.toFixed(2);
    $el('#pred-range').textContent = `likely ${p.low.toFixed(2)} to ${p.high.toFixed(2)}`;

    const points = p.series.map((s) => ({
      label: shortFmt.format(parseDay(s.weekStart)),
      value: s.gpa,
      low: s.low,
      high: s.high,
      forecast: s.forecast,
      detail: s.forecast ? `${s.gpa.toFixed(2)} forecast (likely ${s.low.toFixed(2)} to ${s.high.toFixed(2)})` : `${s.gpa.toFixed(2)} predicted GPA`,
    }));
    const lows = points.map((q) => q.low ?? q.value);
    const highs = points.map((q) => q.high ?? q.value);
    const rawMin = lows.length > 0 ? Math.min(...lows) : 0;
    const rawMax = highs.length > 0 ? Math.max(...highs) : p.scale;
    const step = rawMax - rawMin <= 0.25 ? 0.05 : 0.1;
    const min = Math.max(0, Math.floor((rawMin - 0.01) / step) * step);
    const max = Math.min(p.scale, Math.ceil((rawMax + 0.01) / step) * step);
    /** @type {number[]} */
    const ticks = [];
    for (let t = min; t <= max + 1e-9; t += step) ticks.push(Math.round(t * 100) / 100);
    drawLine($el('#pred-chart'), {
      points,
      min,
      max: max === min ? min + 0.1 : max,
      ticks,
      format: (n) => n.toFixed(2),
      summary: `Predicted GPA now ${p.current.toFixed(2)}, forecast ${p.projected.toFixed(2)} in ${p.horizonWeeks} weeks, likely between ${p.low.toFixed(2)} and ${p.high.toFixed(2)}.`,
      endLabel: p.projected.toFixed(2),
      band: true,
    });
    $el('#pred-table').replaceChildren(tableView('GPA forecast by week', ['Week of', 'GPA', 'Type', 'Likely range'], p.series.map((s) => [shortFmt.format(parseDay(s.weekStart)), s.gpa.toFixed(2), s.forecast ? 'Forecast' : 'Actual', s.forecast ? `${s.low.toFixed(2)} to ${s.high.toFixed(2)}` : '—'])));

    const basis = $el('#pred-basis');
    basis.replaceChildren();
    for (const line of p.basis) {
      const li = h('li');
      li.append(icon('i-spark'), h('span', undefined, line));
      basis.append(li);
    }
  }

  /* ======================================================================
     Page flow
     ====================================================================== */

  const views = { loading: $el('#loading'), error: $el('#error'), content: $el('#content') };

  /** @param {keyof typeof views} name */
  function show(name) {
    for (const [key, node] of Object.entries(views)) node.hidden = key !== name;
  }

  /** @type {Analytics | null} */
  let current = null;

  /** @param {Analytics} data */
  function renderAll(data) {
    renderStats(data);
    renderHeatmap(data);
    renderWeekly(data);
    renderMonthly(data);
    renderSubjects(data);
    renderTime(data);
    renderWeak(data);
    renderGrowth(data);
    renderPrediction(data);
  }

  async function load() {
    show('loading');
    $el('#status').textContent = 'Loading your analytics…';
    const user = await Shell.loadUser();
    if (!user.ok) {
      if (user.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      $el('#error-text').textContent = user.error.message;
      show('error');
      return;
    }
    Shell.setUser(user.data.name, user.data.role);
    const result = await loadAnalytics();
    $el('#status').textContent = '';
    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      $el('#error-text').textContent = result.error.message;
      show('error');
      return;
    }
    current = result.data;
    show('content');
    renderAll(result.data);
    void loadPhase4Insights();
    $el('#analytics-title').focus({ preventScroll: true });
  }

  /** @param {unknown} v @param {string} what @returns {BenchmarkStatus} */
  function benchmarkStatus(v, what) {
    if (v === 'leading' || v === 'competitive' || v === 'lagging') return v;
    throw new TypeError(what);
  }

  /** @param {unknown} v @param {string} what @returns {RiskLevel} */
  function riskLevelValue(v, what) {
    if (v === 'low' || v === 'moderate' || v === 'high' || v === 'critical') return v;
    throw new TypeError(what);
  }

  /** @param {unknown} raw @returns {NationalBenchmark} */
  function parseBenchmark(raw) {
    const root = rec(raw, 'benchmark');
    const subjects = list(root.subjects, 'benchmark.subjects', 24).map((item) => {
      const s = rec(item, 'benchmark subject');
      return {
        subject: str(s.subject, 'subject', 80),
        studentScore: int(s.studentScore, 'studentScore', 0, 100),
        nationalAverage: int(s.nationalAverage, 'nationalAverage', 0, 100),
        cohortAverage: int(s.cohortAverage, 'cohortAverage', 0, 100),
        delta: int(s.delta, 'delta', -100, 100),
        status: benchmarkStatus(s.status, 'status'),
      };
    });
    return {
      studentAverage: int(root.studentAverage, 'studentAverage', 0, 100),
      nationalAverage: int(root.nationalAverage, 'nationalAverage', 0, 100),
      cohortAverage: int(root.cohortAverage, 'cohortAverage', 0, 100),
      nationalPercentile: int(root.nationalPercentile, 'nationalPercentile', 0, 100),
      cohortPercentile: int(root.cohortPercentile, 'cohortPercentile', 0, 100),
      subjects,
      rankSummary: str(root.rankSummary, 'rankSummary', 400),
    };
  }

  /** @param {unknown} raw @returns {EarlyWarningReport} */
  function parseEarlyWarning(raw) {
    const root = rec(raw, 'earlyWarning');
    return {
      riskLevel: riskLevelValue(root.riskLevel, 'riskLevel'),
      overallRiskScore: int(root.overallRiskScore, 'overallRiskScore', 0, 100),
      daysInactive: int(root.daysInactive, 'daysInactive', 0, 3650),
      predictedWaecGrade: str(root.predictedWaecGrade, 'predictedWaecGrade', 10),
      riskFactors: list(root.riskFactors, 'riskFactors', 20).map((f) => str(f, 'riskFactor', 400)),
      interventions: list(root.interventions, 'interventions', 20).map((i) => str(i, 'intervention', 400)),
    };
  }

  /** @param {unknown} raw @returns {MacroHeatmap} */
  function parseMacroHeatmap(raw) {
    const root = rec(raw, 'macroHeatmap');
    const topicHeatmap = list(root.topicHeatmap, 'topicHeatmap', 100).map((item) => {
      const node = rec(item, 'heatmap topic');
      return {
        topicId: str(node.topicId, 'topicId', 80),
        topicName: str(node.topicName, 'topicName', 120),
        subject: str(node.subject, 'subject', 60),
        nationalMasteryPercent: int(node.nationalMasteryPercent, 'nationalMasteryPercent', 0, 100),
        difficultyTier: str(node.difficultyTier, 'difficultyTier', 40),
        systemicGap: bool(node.systemicGap, 'systemicGap'),
        pedagogicalRecommendation: str(node.pedagogicalRecommendation, 'pedagogicalRecommendation', 500),
      };
    });
    return {
      nationalAverageMastery: int(root.nationalAverageMastery, 'nationalAverageMastery', 0, 100),
      executiveSummary: str(root.executiveSummary, 'executiveSummary', 500),
      topicHeatmap,
    };
  }

  /** @param {string} endpoint @returns {Promise<unknown | null>} */
  async function fetchJson(endpoint) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
    try {
      const res = await fetch(`${CONFIG.apiBase}${endpoint}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return /** @type {unknown} */ (await res.json());
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function loadPhase4Insights() {
    const [benchRes, ewRes, macroRes] = await Promise.allSettled([
      CONFIG.useMock && Mock?.benchmarks ? Mock.benchmarks() : fetchJson(`/analytics/benchmarks${tzQuery}`),
      CONFIG.useMock && Mock?.earlyWarning ? Mock.earlyWarning() : fetchJson(`/analytics/early-warning${tzQuery}`),
      CONFIG.useMock && Mock?.macroHeatmap ? Mock.macroHeatmap() : fetchJson('/analytics/macro-heatmap'),
    ]);

    try {
      if (benchRes.status === 'fulfilled' && benchRes.value) {
        renderBenchmark(parseBenchmark(benchRes.value));
      } else {
        $el('#bench-pct-badge').textContent = '—';
        $el('#bench-metrics').replaceChildren();
        emptyNote($el('#bench-subjects'), 'Benchmark comparisons will appear once you have completed quizzes.');
      }
    } catch {
      $el('#bench-pct-badge').textContent = '—';
      $el('#bench-metrics').replaceChildren();
      emptyNote($el('#bench-subjects'), 'Unable to display benchmark comparison right now.');
    }

    try {
      if (ewRes.status === 'fulfilled' && ewRes.value) {
        renderEarlyWarning(parseEarlyWarning(ewRes.value));
      } else {
        $el('#ew-badge').className = 'ew-badge';
        $el('#ew-badge').textContent = 'unavailable';
        $el('#ew-metrics').replaceChildren();
        $el('#ew-interventions').replaceChildren();
        emptyNote($el('#ew-factors'), 'Early-warning signals will appear after your first assessment.');
      }
    } catch {
      $el('#ew-badge').className = 'ew-badge';
      $el('#ew-badge').textContent = 'unavailable';
      $el('#ew-metrics').replaceChildren();
      $el('#ew-interventions').replaceChildren();
      emptyNote($el('#ew-factors'), 'Unable to load early-warning assessment right now.');
    }

    try {
      if (macroRes.status === 'fulfilled' && macroRes.value) {
        renderMacroHeatmap(parseMacroHeatmap(macroRes.value));
      } else {
        $el('#macro-avg-badge').textContent = '—';
        emptyNote($el('#macro-grid'), 'Macro curriculum insights are currently unavailable.');
      }
    } catch {
      $el('#macro-avg-badge').textContent = '—';
      emptyNote($el('#macro-grid'), 'Unable to display macro curriculum heatmap right now.');
    }
  }

  /** @param {NationalBenchmark} bench */
  function renderBenchmark(bench) {
    $el('#bench-pct-badge').textContent = `${bench.nationalPercentile}th percentile`;
    $el('#bench-sub').textContent = bench.rankSummary;

    const metrics = $el('#bench-metrics');
    metrics.replaceChildren(
      metricBox('Your Average', `${bench.studentAverage}%`),
      metricBox('National Mean', `${bench.nationalAverage}%`),
      metricBox('School Cohort', `${bench.cohortAverage}%`),
    );

    const listEl = $el('#bench-subjects');
    listEl.replaceChildren();
    if (bench.subjects.length === 0) {
      emptyNote(listEl, 'Complete quizzes in any subject to compare against national baselines.');
      return;
    }
    for (const s of bench.subjects) {
      const li = h('li', 'p4-row');
      const left = h('span', undefined, s.subject);
      const right = h('div', 'p4-row__right');
      right.append(
        h('span', undefined, `${s.studentScore}% vs ${s.nationalAverage}%`),
        h('span', `p4-badge p4-badge--${s.status}`, `${s.status} (${signed(s.delta)}%)`),
      );
      li.append(left, right);
      listEl.append(li);
    }
  }

  /** @param {EarlyWarningReport} ew */
  function renderEarlyWarning(ew) {
    const badge = $el('#ew-badge');
    badge.className = `ew-badge ew-badge--${ew.riskLevel}`;
    badge.textContent = `${ew.riskLevel} risk (${ew.overallRiskScore}/100)`;

    const metrics = $el('#ew-metrics');
    metrics.replaceChildren(
      metricBox('Projected WAEC', ew.predictedWaecGrade),
      metricBox('Risk Score', `${ew.overallRiskScore}/100`),
      metricBox('Days Inactive', `${ew.daysInactive}d`),
    );

    const factorsEl = $el('#ew-factors');
    factorsEl.replaceChildren();
    if (ew.riskFactors.length === 0) {
      const li = h('li');
      li.append(icon('i-spark'), h('span', undefined, 'No failure risk factors triggered.'));
      factorsEl.append(li);
    } else {
      for (const f of ew.riskFactors) {
        const li = h('li');
        li.append(icon('i-alert'), h('span', undefined, f));
        factorsEl.append(li);
      }
    }

    const intEl = $el('#ew-interventions');
    intEl.replaceChildren();
    for (const item of ew.interventions) {
      const li = h('li');
      li.append(icon('i-spark'), h('span', undefined, item));
      intEl.append(li);
    }
  }

  /** @param {MacroHeatmap} macro */
  function renderMacroHeatmap(macro) {
    $el('#macro-avg-badge').textContent = `${macro.nationalAverageMastery}% national mastery`;
    $el('#macro-sub').textContent = macro.executiveSummary;

    const grid = $el('#macro-grid');
    grid.replaceChildren();
    if (macro.topicHeatmap.length === 0) {
      emptyNote(grid, 'No national topic mastery data available yet.');
      return;
    }
    for (const node of macro.topicHeatmap) {
      const card = h('article', node.systemicGap ? 'macro-node macro-node--gap' : 'macro-node');
      const head = h('div', 'macro-node__head');
      const titles = h('div');
      titles.append(
        h('div', 'macro-node__title', node.topicName),
        h('div', 'macro-node__sub', `${node.subject} · ${node.difficultyTier}`),
      );
      const badge = h(
        'span',
        node.systemicGap ? 'p4-badge p4-badge--lagging' : 'p4-badge p4-badge--leading',
        `${node.nationalMasteryPercent}%`,
      );
      head.append(titles, badge);
      card.append(head, h('p', 'macro-node__tip', node.pedagogicalRecommendation));
      grid.append(card);
    }
  }

  /** @param {string} label @param {string} value */
  function metricBox(label, value) {
    const box = h('div', 'p4-metric');
    box.append(h('span', 'p4-metric__label', label), h('span', 'p4-metric__val', value));
    return box;
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'analytics' });
    $button('#retry').addEventListener('click', () => void load());
    $el('#heat-grid').addEventListener('keydown', onHeatKey);

    // Charts are drawn at their real pixel width, so redraw them when the window changes size.
    let resizeTimer = 0;
    let lastWidth = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        if (!current) return;
        sizeHeatmap(heatColumns);
        renderGrowth(current);
        renderPrediction(current);
      }, 150);
    });
    document.body.classList.remove('is-booting');
    void load();
  }

  boot();
})();
