// @ts-check
/**
 * M3taLearn — admin API client, used by admin.js.
 *
 * Everything that comes back from the server is validated here before the page sees it, and every call returns
 * { ok, data } or { ok: false, error }, so the page never deals with exceptions.
 *
 * Going live: set useMock to false in config.js and delete the admin-mock.js script tag from admin.html.
 * The server must check on EVERY request that the signed-in account is an admin (403 for anyone else), page and
 * filter lists itself (a page never carries every student), and write an audit entry for every change and export.
 *
 * Endpoints (admin accounts only):
 *   GET  {apiBase}/admin/overview
 *          200 → { currency, schools: { total, active }, teachers: { total, active }, students: { total, activeThisWeek }, mrrCents }
 *   GET  {apiBase}/admin/{schools|teachers|students|subscriptions}?q=&status=&filter=&sort=&dir=asc|desc&page=1
 *          200 → { items: [...], total, page, pageSize }      20 per page. `filter` is the plan for schools and
 *                subscriptions, and "", "none" (independent students) or a school id for teachers and students.
 *          schools:       { id, name, city, country, plan, status, seats, teachers, students, avgScore | null, createdAt }
 *          teachers:      { id, name, school, schoolId, classes, students, lastActiveDays, status }
 *          students:      { id, name, school | null, grade, average | null, lastActiveDays, plan, status }
 *          subscriptions: { id, subscriber, type: "school"|"student", plan, seats, amountCents, status, renewsAt | null }
 *   GET  {apiBase}/admin/school-options                  200 → { schools: [{ id, name }] }
 *   POST {apiBase}/admin/{schools|teachers|students}/{id}/status    { status: "active"|"suspended" }    200 → { id, status }
 *   GET  {apiBase}/admin/revenue
 *          200 → { currency, months: [{ month: "2026-11", label, amountCents }] (12), byPlan: [{ plan, label, amountCents, subscribers }],
 *                  mrrCents, arrCents, arpuCents, growthPct, churnPct, pastDueCount, atRiskCents }
 *   GET  {apiBase}/admin/reports/{schools|teachers|students|subscriptions|revenue}?range=30d|90d|12m|all
 *          200 → { title, columns: string[], rows: (string|number)[][] (at most 5000), generatedAt }
 *   GET  {apiBase}/admin/announcements                   200 → { announcements: [...] }
 *   POST {apiBase}/admin/announcements    { title: 3-80, body: 10-600, audience: "everyone"|"teachers"|"students"|"school", schoolId?, level: "info"|"important" }
 *          200 → the announcement { id, title, body, audience, audienceLabel, level, status: "live"|"withdrawn", createdAt, createdBy, reach }
 *   POST {apiBase}/admin/announcements/{id}/withdraw     200 → the announcement
 *   GET  {apiBase}/admin/audit                           200 → { entries: [{ id, at, actor, action }] }
 *
 * Needs (loaded first): config.js. Demo only: admin-mock.js.
 */
(() => {
  'use strict';

  /**
   * @typedef {'unauthorized' | 'forbidden' | 'network' | 'server' | 'rate' | 'notfound' | 'conflict' | 'invalid'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   * @typedef {'free' | 'pro' | 'school' | 'campus'} Plan
   * @typedef {'active' | 'trial' | 'suspended'} AccountStatus
   * @typedef {'active' | 'trialing' | 'past_due' | 'canceled'} SubStatus
   * @typedef {'schools' | 'teachers' | 'students' | 'subscriptions'} Kind
   * @typedef {{ q: string, status: string, filter: string, sort: string, dir: 'asc' | 'desc', page: number }} Query
   * @typedef {{ currency: string, schools: { total: number, active: number }, teachers: { total: number, active: number }, students: { total: number, activeThisWeek: number }, mrrCents: number }} Overview
   * @typedef {{ id: string, name: string, city: string, country: string, plan: Plan, status: AccountStatus, seats: number, teachers: number, students: number, avgScore: number | null, createdAt: string }} SchoolRow
   * @typedef {{ id: string, name: string, school: string, schoolId: string, classes: number, students: number, lastActiveDays: number, status: AccountStatus }} TeacherRow
   * @typedef {{ id: string, name: string, school: string | null, grade: string, average: number | null, lastActiveDays: number, plan: Plan, status: AccountStatus }} StudentRow
   * @typedef {{ id: string, subscriber: string, type: 'school' | 'student', plan: Plan, seats: number, amountCents: number, status: SubStatus, renewsAt: string | null }} SubscriptionRow
   * @typedef {{ month: string, label: string, amountCents: number }} MonthRevenue
   * @typedef {{ plan: Plan, label: string, amountCents: number, subscribers: number }} PlanRevenue
   * @typedef {{ currency: string, months: MonthRevenue[], byPlan: PlanRevenue[], mrrCents: number, arrCents: number, arpuCents: number, growthPct: number, churnPct: number, pastDueCount: number, atRiskCents: number }} Revenue
   * @typedef {'schools' | 'teachers' | 'students' | 'subscriptions' | 'revenue'} ReportType
   * @typedef {'30d' | '90d' | '12m' | 'all'} ReportRange
   * @typedef {{ title: string, columns: string[], rows: Array<Array<string | number>>, generatedAt: string }} Report
   * @typedef {'everyone' | 'teachers' | 'students' | 'school'} Audience
   * @typedef {{ id: string, title: string, body: string, audience: Audience, audienceLabel: string, level: 'info' | 'important', status: 'live' | 'withdrawn', createdAt: string, createdBy: string, reach: number }} Announcement
   * @typedef {{ title: string, body: string, audience: Audience, schoolId?: string, level: 'info' | 'important' }} AnnouncementInput
   * @typedef {{ id: string, at: string, actor: string, action: string }} AuditEntry
   * @typedef {{ id: string, name: string }} SchoolOption
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */

  /**
   * @template T
   * @typedef {{ items: T[], total: number, page: number, pageSize: number }} Page
   */

  const shared = /** @type {{ useMock: boolean, apiBase: string, requestTimeoutMs: number } | undefined} */ (Reflect.get(window, 'M3Config'));
  if (!shared) throw new Error('config.js must load before admin-api.js');
  const CONFIG = Object.freeze({ useMock: shared.useMock, apiBase: shared.apiBase, requestTimeoutMs: shared.requestTimeoutMs });

  /** @type {Record<string, (...args: never[]) => Promise<unknown>> | undefined} */
  const Mock = /** @type {Record<string, (...args: never[]) => Promise<unknown>> | undefined} */ (Reflect.get(window, 'M3AdminMock'));

  /* ======================================================================
     Validation
     ====================================================================== */

  const BIG = 1_000_000_000_000;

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

  /** @param {unknown} v @param {string} what @param {number} max @returns {unknown[]} */
  function list(v, what, max) {
    if (!Array.isArray(v) || v.length > max) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @returns {string} an ISO timestamp */
  function when(v, what) {
    const text = str(v, what, 40);
    if (Number.isNaN(Date.parse(text))) throw new TypeError(what);
    return text;
  }

  /** @param {unknown} v @returns {Plan} */
  function planOf(v) {
    if (v === 'free' || v === 'pro' || v === 'school' || v === 'campus') return v;
    throw new TypeError('plan');
  }

  /** @param {unknown} v @returns {AccountStatus} */
  function accountStatus(v) {
    if (v === 'active' || v === 'trial' || v === 'suspended') return v;
    throw new TypeError('status');
  }

  /** @param {unknown} v @returns {SubStatus} */
  function subStatus(v) {
    if (v === 'active' || v === 'trialing' || v === 'past_due' || v === 'canceled') return v;
    throw new TypeError('status');
  }

  /** @param {unknown} v @returns {Audience} */
  function audienceOf(v) {
    if (v === 'everyone' || v === 'teachers' || v === 'students' || v === 'school') return v;
    throw new TypeError('audience');
  }

  /**
   * @template T
   * @param {unknown} raw @param {(item: unknown) => T} parseItem @returns {Page<T>}
   */
  function pageOf(raw, parseItem) {
    const r = rec(raw, 'page');
    return {
      items: list(r.items, 'items', 100).map(parseItem),
      total: int(r.total, 'total', 0, 10_000_000),
      page: int(r.page, 'page', 1, 100000),
      pageSize: int(r.pageSize, 'pageSize', 1, 100),
    };
  }

  /** @param {unknown} raw @returns {Overview} */
  function parseOverview(raw) {
    const r = rec(raw, 'overview');
    const s = rec(r.schools, 'schools');
    const t = rec(r.teachers, 'teachers');
    const p = rec(r.students, 'students');
    return {
      currency: str(r.currency, 'currency', 3),
      schools: { total: int(s.total, 'total', 0, 1e7), active: int(s.active, 'active', 0, 1e7) },
      teachers: { total: int(t.total, 'total', 0, 1e7), active: int(t.active, 'active', 0, 1e7) },
      students: { total: int(p.total, 'total', 0, 1e8), activeThisWeek: int(p.activeThisWeek, 'activeThisWeek', 0, 1e8) },
      mrrCents: int(r.mrrCents, 'mrrCents', 0, BIG),
    };
  }

  /** @param {unknown} item @returns {SchoolRow} */
  function parseSchool(item) {
    const r = rec(item, 'school');
    return {
      id: str(r.id, 'id', 64), name: str(r.name, 'name', 120), city: str(r.city, 'city', 80), country: str(r.country, 'country', 80),
      plan: planOf(r.plan), status: accountStatus(r.status), seats: int(r.seats, 'seats', 0, 1e7), teachers: int(r.teachers, 'teachers', 0, 1e7),
      students: int(r.students, 'students', 0, 1e8), avgScore: r.avgScore === null ? null : int(r.avgScore, 'avgScore', 0, 100), createdAt: when(r.createdAt, 'createdAt'),
    };
  }

  /** @param {unknown} item @returns {TeacherRow} */
  function parseTeacher(item) {
    const r = rec(item, 'teacher');
    return {
      id: str(r.id, 'id', 64), name: str(r.name, 'name', 80), school: str(r.school, 'school', 120), schoolId: str(r.schoolId, 'schoolId', 64),
      classes: int(r.classes, 'classes', 0, 10000), students: int(r.students, 'students', 0, 1e6), lastActiveDays: int(r.lastActiveDays, 'lastActiveDays', 0, 36500), status: accountStatus(r.status),
    };
  }

  /** @param {unknown} item @returns {StudentRow} */
  function parseStudent(item) {
    const r = rec(item, 'student');
    return {
      id: str(r.id, 'id', 64), name: str(r.name, 'name', 80), school: r.school === null ? null : str(r.school, 'school', 120), grade: str(r.grade, 'grade', 40),
      average: r.average === null ? null : int(r.average, 'average', 0, 100), lastActiveDays: int(r.lastActiveDays, 'lastActiveDays', 0, 36500), plan: planOf(r.plan), status: accountStatus(r.status),
    };
  }

  /** @param {unknown} item @returns {SubscriptionRow} */
  function parseSubscription(item) {
    const r = rec(item, 'subscription');
    const type = r.type;
    if (type !== 'school' && type !== 'student') throw new TypeError('type');
    return {
      id: str(r.id, 'id', 64), subscriber: str(r.subscriber, 'subscriber', 120), type, plan: planOf(r.plan), seats: int(r.seats, 'seats', 0, 1e7),
      amountCents: int(r.amountCents, 'amountCents', 0, BIG), status: subStatus(r.status), renewsAt: r.renewsAt === null ? null : when(r.renewsAt, 'renewsAt'),
    };
  }

  /** @param {unknown} raw @returns {Revenue} */
  function parseRevenue(raw) {
    const r = rec(raw, 'revenue');
    return {
      currency: str(r.currency, 'currency', 3),
      months: list(r.months, 'months', 36).map((item) => {
        const m = rec(item, 'month');
        return { month: str(m.month, 'month', 7), label: str(m.label, 'label', 12), amountCents: int(m.amountCents, 'amountCents', 0, BIG) };
      }),
      byPlan: list(r.byPlan, 'byPlan', 10).map((item) => {
        const p = rec(item, 'plan');
        return { plan: planOf(p.plan), label: str(p.label, 'label', 40), amountCents: int(p.amountCents, 'amountCents', 0, BIG), subscribers: int(p.subscribers, 'subscribers', 0, 1e8) };
      }),
      mrrCents: int(r.mrrCents, 'mrrCents', 0, BIG),
      arrCents: int(r.arrCents, 'arrCents', 0, BIG),
      arpuCents: int(r.arpuCents, 'arpuCents', 0, BIG),
      growthPct: num(r.growthPct, 'growthPct', -100, 100000),
      churnPct: num(r.churnPct, 'churnPct', 0, 100),
      pastDueCount: int(r.pastDueCount, 'pastDueCount', 0, 1e8),
      atRiskCents: int(r.atRiskCents, 'atRiskCents', 0, BIG),
    };
  }

  /** @param {unknown} raw @returns {Report} */
  function parseReport(raw) {
    const r = rec(raw, 'report');
    const columns = list(r.columns, 'columns', 40).map((c) => str(c, 'column', 80));
    const rows = list(r.rows, 'rows', 5000).map((row) => {
      const cells = list(row, 'row', 40);
      if (cells.length !== columns.length) throw new TypeError('row width');
      return cells.map((cell) => {
        if (typeof cell === 'number' && Number.isFinite(cell)) return cell;
        if (typeof cell === 'string' && cell.length <= 400) return cell;
        throw new TypeError('cell');
      });
    });
    return { title: str(r.title, 'title', 80), columns, rows, generatedAt: when(r.generatedAt, 'generatedAt') };
  }

  /** @param {unknown} raw @returns {Announcement} */
  function parseAnnouncement(raw) {
    const r = rec(raw, 'announcement');
    const level = r.level;
    if (level !== 'info' && level !== 'important') throw new TypeError('level');
    const status = r.status;
    if (status !== 'live' && status !== 'withdrawn') throw new TypeError('status');
    return {
      id: str(r.id, 'id', 64), title: str(r.title, 'title', 80), body: str(r.body, 'body', 600), audience: audienceOf(r.audience), audienceLabel: str(r.audienceLabel, 'audienceLabel', 120),
      level, status, createdAt: when(r.createdAt, 'createdAt'), createdBy: str(r.createdBy, 'createdBy', 80), reach: int(r.reach, 'reach', 0, 1e8),
    };
  }

  /* ======================================================================
     Transport
     ====================================================================== */

  /** @type {Record<ErrorCode, string>} */
  const MESSAGES = {
    unauthorized: 'Your session ended. Sign in again to continue.',
    forbidden: 'This area is not available for your account.',
    network: 'I couldn\'t reach the admin service. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
    rate: 'Too many requests. Wait a minute and try again.',
    notfound: 'That no longer exists. Refresh the list and try again.',
    conflict: 'That changed while you were looking. Refresh and try again.',
    invalid: 'Some of that didn\'t look right. Check it and try again.',
  };

  /** @param {ErrorCode} codeName @returns {{ ok: false, error: ApiError }} */
  function fail(codeName) {
    return { ok: false, error: { code: codeName, message: MESSAGES[codeName] } };
  }

  /** @param {number} status @returns {ErrorCode} */
  function codeForStatus(status) {
    if (status === 401) return 'unauthorized';
    if (status === 403) return 'forbidden';
    if (status === 404) return 'notfound';
    if (status === 409) return 'conflict';
    if (status === 400 || status === 422) return 'invalid';
    if (status === 429) return 'rate';
    return 'server';
  }

  /**
   * @param {'GET' | 'POST'} method @param {string} path @param {unknown} [body]
   * @returns {Promise<Result<unknown>>}
   */
  async function request(method, path, body) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
    try {
      /** @type {Record<string, string>} */
      const headers = { Accept: 'application/json' };
      if (method !== 'GET') {
        const csrf = document.querySelector('meta[name="csrf-token"]');
        if (csrf instanceof HTMLMetaElement && csrf.content) headers['X-CSRF-Token'] = csrf.content;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
      }
      const response = await fetch(`${CONFIG.apiBase}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) return fail(codeForStatus(response.status));
      /** @type {unknown} */
      let payload = {};
      if (response.status !== 204) {
        try {
          payload = await response.json();
        } catch {
          return fail('server');
        }
      }
      return { ok: true, data: payload };
    } catch {
      return fail('network');
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** The demo server answers by returning data or throwing an Error with a `code`. @param {string} fn @param {unknown[]} args @returns {Promise<Result<unknown>>} */
  async function viaMock(fn, args) {
    const run = Mock?.[fn];
    if (!run) return fail('server');
    try {
      return { ok: true, data: await /** @type {(...a: unknown[]) => Promise<unknown>} */ (run)(...args) };
    } catch (error) {
      const name = error instanceof Error ? /** @type {{ code?: unknown }} */ (error).code : undefined;
      const known = /** @type {ErrorCode[]} */ (['unauthorized', 'forbidden', 'notfound', 'conflict', 'invalid', 'rate']);
      const match = known.find((k) => k === name);
      return fail(match ?? 'server');
    }
  }

  /**
   * @template T
   * @param {Result<unknown>} result @param {(raw: unknown) => T} parse @returns {Result<T>}
   */
  function parsed(result, parse) {
    if (!result.ok) return result;
    try {
      return { ok: true, data: parse(result.data) };
    } catch {
      return fail('server');
    }
  }

  /** @param {string} id @returns {string} */
  const seg = (id) => encodeURIComponent(id);

  /** @param {Query} q @returns {string} */
  function queryString(q) {
    const params = new URLSearchParams();
    if (q.q) params.set('q', q.q);
    if (q.status) params.set('status', q.status);
    if (q.filter) params.set('filter', q.filter);
    if (q.sort) params.set('sort', q.sort);
    params.set('dir', q.dir);
    params.set('page', String(q.page));
    return params.toString();
  }

  /** @type {Readonly<Record<Kind, string>>} */
  const MOCK_LIST = Object.freeze({ schools: 'listSchools', teachers: 'listTeachers', students: 'listStudents', subscriptions: 'listSubscriptions' });

  const AdminApi = Object.freeze({
    /** @returns {Promise<Result<Overview>>} */
    async overview() {
      return parsed(CONFIG.useMock ? await viaMock('overview', []) : await request('GET', '/admin/overview'), parseOverview);
    },
    /** @param {Query} q @returns {Promise<Result<Page<SchoolRow>>>} */
    async schools(q) {
      return parsed(CONFIG.useMock ? await viaMock(MOCK_LIST.schools, [q]) : await request('GET', `/admin/schools?${queryString(q)}`), (raw) => pageOf(raw, parseSchool));
    },
    /** @param {Query} q @returns {Promise<Result<Page<TeacherRow>>>} */
    async teachers(q) {
      return parsed(CONFIG.useMock ? await viaMock(MOCK_LIST.teachers, [q]) : await request('GET', `/admin/teachers?${queryString(q)}`), (raw) => pageOf(raw, parseTeacher));
    },
    /** @param {Query} q @returns {Promise<Result<Page<StudentRow>>>} */
    async students(q) {
      return parsed(CONFIG.useMock ? await viaMock(MOCK_LIST.students, [q]) : await request('GET', `/admin/students?${queryString(q)}`), (raw) => pageOf(raw, parseStudent));
    },
    /** @param {Query} q @returns {Promise<Result<Page<SubscriptionRow>>>} */
    async subscriptions(q) {
      return parsed(CONFIG.useMock ? await viaMock(MOCK_LIST.subscriptions, [q]) : await request('GET', `/admin/subscriptions?${queryString(q)}`), (raw) => pageOf(raw, parseSubscription));
    },
    /** @returns {Promise<Result<SchoolOption[]>>} */
    async schoolOptions() {
      /** @param {unknown} raw @returns {SchoolOption[]} */
      const parse = (raw) => list(rec(raw, 'options').schools, 'schools', 1000).map((item) => {
        const o = rec(item, 'school');
        return { id: str(o.id, 'id', 64), name: str(o.name, 'name', 120) };
      });
      return parsed(CONFIG.useMock ? await viaMock('schoolOptions', []) : await request('GET', '/admin/school-options'), parse);
    },
    /**
     * @param {'schools' | 'teachers' | 'students'} kind @param {string} id @param {'active' | 'suspended'} status
     * @returns {Promise<Result<{ id: string, status: 'active' | 'suspended' }>>}
     */
    async setStatus(kind, id, status) {
      return parsed(CONFIG.useMock ? await viaMock('setStatus', [kind, id, status]) : await request('POST', `/admin/${kind}/${seg(id)}/status`, { status }), (raw) => {
        const r = rec(raw, 'result');
        const next = r.status;
        if (next !== 'active' && next !== 'suspended') throw new TypeError('status');
        return { id: str(r.id, 'id', 64), status: next };
      });
    },
    /** @returns {Promise<Result<Revenue>>} */
    async revenue() {
      return parsed(CONFIG.useMock ? await viaMock('revenue', []) : await request('GET', '/admin/revenue'), parseRevenue);
    },
    /** @param {ReportType} type @param {ReportRange} range @returns {Promise<Result<Report>>} */
    async report(type, range) {
      return parsed(CONFIG.useMock ? await viaMock('report', [type, range]) : await request('GET', `/admin/reports/${seg(type)}?range=${seg(range)}`), parseReport);
    },
    announcements: Object.freeze({
      /** @returns {Promise<Result<Announcement[]>>} */
      async list() {
        return parsed(CONFIG.useMock ? await viaMock('listAnnouncements', []) : await request('GET', '/admin/announcements'), (raw) => list(rec(raw, 'announcements').announcements, 'announcements', 500).map(parseAnnouncement));
      },
      /** @param {AnnouncementInput} input @returns {Promise<Result<Announcement>>} */
      async publish(input) {
        return parsed(CONFIG.useMock ? await viaMock('publishAnnouncement', [input]) : await request('POST', '/admin/announcements', input), parseAnnouncement);
      },
      /** @param {string} id @returns {Promise<Result<Announcement>>} */
      async withdraw(id) {
        return parsed(CONFIG.useMock ? await viaMock('withdrawAnnouncement', [id]) : await request('POST', `/admin/announcements/${seg(id)}/withdraw`), parseAnnouncement);
      },
    }),
    /** @returns {Promise<Result<AuditEntry[]>>} */
    async audit() {
      return parsed(CONFIG.useMock ? await viaMock('auditLog', []) : await request('GET', '/admin/audit'), (raw) => list(rec(raw, 'audit').entries, 'entries', 100).map((item) => {
        const e = rec(item, 'entry');
        return { id: str(e.id, 'id', 64), at: when(e.at, 'at'), actor: str(e.actor, 'actor', 80), action: str(e.action, 'action', 300) };
      }));
    },
  });

  Reflect.set(window, 'M3AdminApi', AdminApi);
})();
