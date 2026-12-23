// @ts-check
/**
 * M3taLearn — classes API client, shared by teacher.js (teachers) and classes.js (students).
 *
 * Everything that comes back from the server is validated here before a page sees it, and every call
 * returns { ok, data } or { ok: false, error } so pages never deal with exceptions.
 *
 * Going live: set useMock to false in config.js and delete the classes-mock.js script tag from
 * teacher.html and classes.html. The server must check the signed-in person on EVERY request:
 * a teacher may only read their own classes, a student may only see their own memberships, and a
 * wrong role or someone else's class must answer exactly like a class that does not exist.
 *
 * Teacher endpoints (teacher accounts only; 403 for anyone else):
 *   GET  {apiBase}/teacher/classes
 *          200 → { classes: [{ id, name, subject, studentCount }] }
 *   POST {apiBase}/teacher/classes            { name: string(2-60), subject: string(2-40) }
 *          200 → { id, name, subject, code }          code is random, 8 characters from an alphabet with no look-alikes
 *          422 → invalid input
 *   GET  {apiBase}/teacher/classes/{id}
 *          200 → { id, name, subject, code, createdAt,
 *                  summary: { studentCount, minForStats: 3, classAverage: 0-100 | null,
 *                             weakTopic: { name, average, belowCount } | null, strongTopic: { name, average, belowCount } | null },
 *                  topics: [{ name, average, belowCount, attempted }],          // [] until minForStats students have joined
 *                  students: [{ id, name, average: 0-100 | null, weakestTopic: string | null, trend: "up"|"down"|"flat",
 *                               lastActiveDays: int | null, status: "on_track"|"attention"|"inactive", reason: string | null }] }
 *          404 → not found, or not yours
 *   POST {apiBase}/teacher/classes/{id}/code
 *          200 → { code }       the old code stops working; students already in the class stay
 *
 * Student endpoints (student accounts only):
 *   GET    {apiBase}/classes                                      200 → { classes: [{ id, name, subject, teacherName, joinedAt }] }
 *   POST   {apiBase}/classes/preview   { code }                   200 → { name, subject, teacherName, studentCount }
 *   POST   {apiBase}/classes/join      { code }                   200 → { id, name, subject, teacherName, joinedAt }
 *   DELETE {apiBase}/classes/{id}                                 200 → leave the class
 *          404 → unknown code (the same answer for "not a code" and "no such class")  409 → already in it
 *          429 → too many wrong codes: the server must rate-limit guesses per account and per IP
 *
 * Class results are always computed by the server from the members' real quiz history.
 *
 * Needs (loaded first): config.js. Demo only: classes-mock.js.
 */
(() => {
  'use strict';

  /**
   * @typedef {'unauthorized' | 'forbidden' | 'network' | 'server' | 'rate' | 'notfound' | 'conflict' | 'invalid'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   * @typedef {{ id: string, name: string, subject: string, studentCount: number }} ClassSummary
   * @typedef {{ name: string, average: number, belowCount: number }} TopicHeadline
   * @typedef {{ name: string, average: number, belowCount: number, attempted: number }} TopicRow
   * @typedef {'up' | 'down' | 'flat'} Trend
   * @typedef {'on_track' | 'attention' | 'inactive'} Status
   * @typedef {{ id: string, name: string, average: number | null, weakestTopic: string | null, trend: Trend, lastActiveDays: number | null, status: Status, reason: string | null }} StudentRow
   * @typedef {{ studentCount: number, minForStats: number, classAverage: number | null, weakTopic: TopicHeadline | null, strongTopic: TopicHeadline | null }} ClassHeadline
   * @typedef {{ id: string, name: string, subject: string, code: string, createdAt: string, summary: ClassHeadline, topics: TopicRow[], students: StudentRow[] }} ClassDetail
   * @typedef {{ id: string, name: string, subject: string, code: string }} CreatedClass
   * @typedef {{ id: string, name: string, subject: string, teacherName: string, joinedAt: string }} JoinedClass
   * @typedef {{ name: string, subject: string, teacherName: string, studentCount: number }} ClassPreview
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */

  const shared = /** @type {{ useMock: boolean, apiBase: string, requestTimeoutMs: number } | undefined} */ (Reflect.get(window, 'M3Config'));
  if (!shared) throw new Error('config.js must load before classes-api.js');
  const CONFIG = Object.freeze({ useMock: shared.useMock, apiBase: shared.apiBase, requestTimeoutMs: shared.requestTimeoutMs });

  /** @type {Record<string, (...args: never[]) => Promise<unknown>> | undefined} */
  const Mock = /** @type {Record<string, (...args: never[]) => Promise<unknown>> | undefined} */ (Reflect.get(window, 'M3ClassMock'));

  /* ======================================================================
     Validation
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

  /** @param {unknown} v @param {string} what @returns {string} an ISO timestamp */
  function when(v, what) {
    const text = str(v, what, 40);
    if (Number.isNaN(Date.parse(text))) throw new TypeError(what);
    return text;
  }

  /** @param {unknown} v @param {string} what @returns {string} a join code as shown to people */
  function code(v, what) {
    const text = str(v, what, 12);
    if (!/^[A-Z0-9-]{8,12}$/.test(text)) throw new TypeError(what);
    return text;
  }

  /** @param {unknown} v @returns {Trend} */
  function trendOf(v) {
    if (v === 'up' || v === 'down' || v === 'flat') return v;
    throw new TypeError('trend');
  }

  /** @param {unknown} v @returns {Status} */
  function statusOf(v) {
    if (v === 'on_track' || v === 'attention' || v === 'inactive') return v;
    throw new TypeError('status');
  }

  /** @param {unknown} raw @returns {TopicHeadline | null} */
  function headline(raw) {
    if (raw === null) return null;
    const t = rec(raw, 'topic');
    return { name: str(t.name, 'name', 60), average: int(t.average, 'average', 0, 100), belowCount: int(t.belowCount, 'belowCount', 0, 100000) };
  }

  /** @param {unknown} raw @returns {ClassSummary[]} */
  function parseList(raw) {
    return list(rec(raw, 'classes').classes, 'classes', 100).map((item) => {
      const c = rec(item, 'class');
      return { id: str(c.id, 'id', 64), name: str(c.name, 'name', 60), subject: str(c.subject, 'subject', 40), studentCount: int(c.studentCount, 'studentCount', 0, 100000) };
    });
  }

  /** @param {unknown} raw @returns {ClassDetail} */
  function parseDetail(raw) {
    const r = rec(raw, 'class');
    const s = rec(r.summary, 'summary');
    const average = s.classAverage === null ? null : int(s.classAverage, 'classAverage', 0, 100);
    const students = list(r.students, 'students', 2000).map((item) => {
      const x = rec(item, 'student');
      return {
        id: str(x.id, 'id', 64),
        name: str(x.name, 'name', 80),
        average: x.average === null ? null : int(x.average, 'average', 0, 100),
        weakestTopic: x.weakestTopic === null ? null : str(x.weakestTopic, 'weakestTopic', 60),
        trend: trendOf(x.trend),
        lastActiveDays: x.lastActiveDays === null ? null : int(x.lastActiveDays, 'lastActiveDays', 0, 3650),
        status: statusOf(x.status),
        reason: x.reason === null ? null : str(x.reason, 'reason', 120),
      };
    });
    return {
      id: str(r.id, 'id', 64),
      name: str(r.name, 'name', 60),
      subject: str(r.subject, 'subject', 40),
      code: code(r.code, 'code'),
      createdAt: when(r.createdAt, 'createdAt'),
      summary: {
        studentCount: int(s.studentCount, 'studentCount', 0, 100000),
        minForStats: int(s.minForStats, 'minForStats', 1, 100),
        classAverage: average,
        weakTopic: headline(s.weakTopic),
        strongTopic: headline(s.strongTopic),
      },
      topics: list(r.topics, 'topics', 40).map((item) => {
        const t = rec(item, 'topic');
        return { name: str(t.name, 'name', 60), average: int(t.average, 'average', 0, 100), belowCount: int(t.belowCount, 'belowCount', 0, 100000), attempted: int(t.attempted, 'attempted', 0, 100000) };
      }),
      students,
    };
  }

  /** @param {unknown} raw @returns {CreatedClass} */
  function parseCreated(raw) {
    const r = rec(raw, 'class');
    return { id: str(r.id, 'id', 64), name: str(r.name, 'name', 60), subject: str(r.subject, 'subject', 40), code: code(r.code, 'code') };
  }

  /** @param {unknown} raw @returns {{ code: string }} */
  function parseCode(raw) {
    return { code: code(rec(raw, 'code').code, 'code') };
  }

  /** @param {unknown} raw @returns {JoinedClass} */
  function parseJoined(raw) {
    const r = rec(raw, 'class');
    return { id: str(r.id, 'id', 64), name: str(r.name, 'name', 60), subject: str(r.subject, 'subject', 40), teacherName: str(r.teacherName, 'teacherName', 80), joinedAt: when(r.joinedAt, 'joinedAt') };
  }

  /** @param {unknown} raw @returns {JoinedClass[]} */
  function parseJoinedList(raw) {
    return list(rec(raw, 'classes').classes, 'classes', 100).map(parseJoined);
  }

  /** @param {unknown} raw @returns {ClassPreview} */
  function parsePreview(raw) {
    const r = rec(raw, 'preview');
    return { name: str(r.name, 'name', 60), subject: str(r.subject, 'subject', 40), teacherName: str(r.teacherName, 'teacherName', 80), studentCount: int(r.studentCount, 'studentCount', 0, 100000) };
  }

  /** @param {unknown} raw @returns {{ ok: true }} */
  function parseDone(raw) {
    rec(raw, 'result');
    return { ok: true };
  }

  /* ======================================================================
     Transport
     ====================================================================== */

  /** @type {Record<ErrorCode, string>} */
  const MESSAGES = {
    unauthorized: 'Your session ended. Sign in again to continue.',
    forbidden: 'This area is not available for your account.',
    network: 'I couldn\'t reach the class service. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
    rate: 'Too many attempts. Wait a minute and try again.',
    notfound: 'We couldn\'t find that. Check it and try again.',
    conflict: 'You are already in that class.',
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
   * @param {'GET' | 'POST' | 'DELETE'} method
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

  const ClassApi = Object.freeze({
    teacher: Object.freeze({
      /** @returns {Promise<Result<ClassSummary[]>>} */
      async list() {
        return parsed(CONFIG.useMock ? await viaMock('teacherClasses', []) : await request('GET', '/teacher/classes'), parseList);
      },
      /** @param {string} id @returns {Promise<Result<ClassDetail>>} */
      async detail(id) {
        return parsed(CONFIG.useMock ? await viaMock('teacherClass', [id]) : await request('GET', `/teacher/classes/${seg(id)}`), parseDetail);
      },
      /** @param {string} name @param {string} subject @returns {Promise<Result<CreatedClass>>} */
      async create(name, subject) {
        return parsed(CONFIG.useMock ? await viaMock('createClass', [{ name, subject }]) : await request('POST', '/teacher/classes', { name, subject }), parseCreated);
      },
      /** @param {string} id @returns {Promise<Result<{ code: string }>>} */
      async newCode(id) {
        return parsed(CONFIG.useMock ? await viaMock('regenerateCode', [id]) : await request('POST', `/teacher/classes/${seg(id)}/code`), parseCode);
      },
      /** Demo only. @param {string} id @returns {Promise<Result<unknown>>} */
      async addSample(id) {
        return CONFIG.useMock ? viaMock('addSampleStudents', [id]) : fail('server');
      },
      /** Phase 2: Bulk Student CSV Import. @param {string} classId @param {string} csv @returns {Promise<Result<any>>} */
      async importRosterCsv(classId, csv) {
        return request('POST', `/classes/${seg(classId)}/students/import-csv`, { csv });
      },
      /** Phase 2: Create Classroom Assignment. @param {string} classId @param {{ topicId: string, title: string, instructions?: string, dueDate: string }} assignment @returns {Promise<Result<any>>} */
      async createAssignment(classId, assignment) {
        return request('POST', `/classes/${seg(classId)}/assignments`, assignment);
      },
      /** Phase 2: List Class Assignments. @param {string} classId @returns {Promise<Result<{ assignments: any[] }>>} */
      async listAssignments(classId) {
        return request('GET', `/classes/${seg(classId)}/assignments`);
      },
    }),
    student: Object.freeze({
      /** @returns {Promise<Result<JoinedClass[]>>} */
      async list() {
        return parsed(CONFIG.useMock ? await viaMock('studentClasses', []) : await request('GET', '/classes'), parseJoinedList);
      },
      /** @param {string} joinCode @returns {Promise<Result<ClassPreview>>} */
      async preview(joinCode) {
        return parsed(CONFIG.useMock ? await viaMock('preview', [joinCode]) : await request('POST', '/classes/preview', { code: joinCode }), parsePreview);
      },
      /** @param {string} joinCode @returns {Promise<Result<JoinedClass>>} */
      async join(joinCode) {
        return parsed(CONFIG.useMock ? await viaMock('join', [joinCode]) : await request('POST', '/classes/join', { code: joinCode }), parseJoined);
      },
      /** @param {string} id @returns {Promise<Result<{ ok: true }>>} */
      async leave(id) {
        return parsed(CONFIG.useMock ? await viaMock('leave', [id]) : await request('DELETE', `/classes/${seg(id)}`), parseDone);
      },
    }),
    /** True when the demo server (with its extra "add sample students" helper) is in use. */
    isDemo: CONFIG.useMock && Mock !== undefined,
  });

  Reflect.set(window, 'M3ClassApi', ClassApi);
})();
