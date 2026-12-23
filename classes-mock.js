// @ts-check
/**
 * M3taLearn — demo "server" for classes (teacher dashboard + student join).
 *
 * DEMO-ONLY CODE. When useMock is false in config.js, delete the <script> tag for this file from
 * teacher.html and classes.html. The real server must do everything this file does, and one thing it
 * cannot show: check on EVERY request that the signed-in person is allowed (a teacher may only read
 * their own classes; a student may only see their own memberships). Never trust the browser for that.
 *
 * What it does:
 *   - Teachers create classes; the server makes a random join code (8 characters, no look-alikes).
 *   - Students preview a code (see the class and what the teacher will see), join, and can leave.
 *   - A class's results come from its members' quiz scores: class average, weakest and strongest topic,
 *     a topic breakdown and a student list. Results need at least 3 students.
 *   - A sample class ("Year 12 Mathematics", code MATH-4K7Q) opens for every teacher the first time they
 *     look, with 24 sample students: class average 72%, weak topic Probability, strong topic Algebra.
 *   - The one real student (you, if you join) shows up with your own quiz scores from the quiz module.
 *
 * Data lives in sessionStorage under m3ta.classes.mock.v1.
 *
 * Exposes `window.M3ClassMock`. Every function returns a Promise and throws an Error with a `.code`
 * (unauthorized, forbidden, notfound, conflict, invalid, rate) the way the real API would answer.
 */
(() => {
  'use strict';

  /**
   * @typedef {{ id: string, name: string, subject: string, code: string, teacherId: string, teacherName: string, createdAt: string }} ClassRecord
   * @typedef {{ classId: string, studentId: string, name: string, joinedAt: string, demo: boolean }} Member
   * @typedef {{ classes: ClassRecord[], members: Member[], sampled: string[], misses: { count: number, since: number } }} Store
   * @typedef {{ id: string, name: string, role: 'student' | 'teacher' }} Session
   * @typedef {Error & { code: string }} CodedError
   * @typedef {{ average: number | null, topics: Record<string, number>, lastActiveDays: number, trend: 'up' | 'down' | 'flat' }} Performance
   */

  const STORAGE_KEY = 'm3ta.classes.mock.v1';
  /** No 0, 1, I, L or O, so a code read out loud or copied by hand is not misread. */
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const CODE_LENGTH = 8;
  const MIN_FOR_STATS = 3;
  const ATTENTION_BELOW = 55;
  const INACTIVE_DAYS = 7;
  const WEAK_BELOW = 60;
  const MAX_MISSES = 5;
  const MISS_WINDOW_MS = 60_000;

  const TOPICS = Object.freeze(['Algebra', 'Geometry', 'Trigonometry', 'Calculus', 'Statistics', 'Probability']);
  /** What the sample students average in each topic, before each student's own skill is added. */
  /** @type {Readonly<Record<string, number>>} */
  const BASE = Object.freeze({ Algebra: 85, Geometry: 77, Trigonometry: 74, Calculus: 71, Statistics: 67, Probability: 58 });

  const SAMPLE_NAMES = Object.freeze([
    'Amara Okoye', 'Tunde Bello', 'Chiamaka Eze', 'Ibrahim Musa', 'Zainab Yusuf', 'Emeka Nwosu',
    'Ngozi Adeyemi', 'Seyi Balogun', 'Fatima Abdullahi', 'Kelechi Obi', 'Ayo Williams', 'Blessing Udoh',
    'Daniel Afolabi', 'Halima Sani', 'Yusuf Lawal', 'Ifeoma Chukwu', 'Tobi Ogunleye', 'Rukky Salami',
    'Chinedu Okonkwo', 'Hauwa Garba', 'Segun Adebayo', 'Mariam Bakare', 'Femi Coker', 'Joy Ekpo',
  ]);
  /** Sample students who are struggling (positions in SAMPLE_NAMES) and who have gone quiet. */
  const STRUGGLING = Object.freeze([5, 13, 20]);
  const QUIET = Object.freeze(/** @type {Record<number, number>} */ ({ 8: 9, 17: 12 }));

  const sleep = (/** @type {number} */ ms) => new Promise((resolve) => window.setTimeout(resolve, ms));
  /** @param {number} n @param {number} lo @param {number} hi */
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

  /** @param {string} code @returns {CodedError} */
  function problem(code) {
    return Object.assign(new Error(code), { code });
  }

  /* ======================================================================
     Repeatable "randomness" for the sample students
     ====================================================================== */

  /** @param {string} text @returns {number} */
  function hash(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i += 1) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** @param {string} key @returns {number} a repeatable number in [0, 1) */
  function noise(key) {
    let t = (hash(key) + 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** @param {number[]} values */
  const mean = (values) => values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length);

  /** Each sample student's skill and per-topic wobble, centred so the whole sample class lands on BASE. */
  const SAMPLE = (() => {
    const rawSkill = SAMPLE_NAMES.map((n, i) => (noise(`${n}:skill`) - 0.5) * 24 - (STRUGGLING.includes(i) ? 22 : 0));
    const skillMean = mean(rawSkill);
    /** @type {Record<string, number>} */
    const topicMean = {};
    for (const t of TOPICS) topicMean[t] = mean(SAMPLE_NAMES.map((n) => (noise(`${n}:${t}`) - 0.5) * 16));
    return { skill: rawSkill.map((s) => s - skillMean), topicMean };
  })();

  /** @param {string} name @returns {Performance} */
  function sampleStudent(name) {
    const index = SAMPLE_NAMES.indexOf(name);
    const skill = index >= 0 ? (SAMPLE.skill[index] ?? 0) : 0;
    /** @type {Record<string, number>} */
    const topics = {};
    for (const t of TOPICS) {
      const wobble = (noise(`${name}:${t}`) - 0.5) * 16 - (SAMPLE.topicMean[t] ?? 0);
      topics[t] = Math.round(clamp((BASE[t] ?? 70) + skill + wobble, 5, 99));
    }
    const average = Math.round(mean(Object.values(topics)));
    const quiet = QUIET[index];
    const lastActiveDays = quiet ?? Math.floor(noise(`${name}:active`) ** 2.2 * 7);
    const roll = noise(`${name}:trend`);
    /** @type {'up' | 'down' | 'flat'} */
    const trend = STRUGGLING.includes(index) ? 'down' : roll > 0.6 ? 'up' : roll < 0.22 ? 'down' : 'flat';
    return { average, topics, lastActiveDays, trend };
  }

  /** The real demo student: their scores come from the quiz module, so quizzes move the class numbers. @returns {Performance} */
  function realStudent() {
    /** @type {Record<string, number>} */
    const topics = {};
    const mock = /** @type {{ snapshot?: () => { subjects: { name: string, score: number }[] } } | undefined} */ (Reflect.get(window, 'M3EvalMock'));
    try {
      for (const s of mock?.snapshot?.().subjects ?? []) if (TOPICS.includes(s.name)) topics[s.name] = s.score;
    } catch {
      /* no quiz data: the student has no scores yet */
    }
    const values = Object.values(topics);
    return { average: values.length ? Math.round(mean(values)) : null, topics, lastActiveDays: 0, trend: 'flat' };
  }

  /* ======================================================================
     Storage
     ====================================================================== */

  /** @returns {Store} */
  function emptyStore() {
    return { classes: [], members: [], sampled: [], misses: { count: 0, since: 0 } };
  }

  /** @param {unknown} v @returns {v is Record<string, unknown>} */
  const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

  /** @returns {Store} */
  function load() {
    try {
      const raw = window.sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return emptyStore();
      const parsed = /** @type {unknown} */ (JSON.parse(raw));
      if (!isRecord(parsed) || !Array.isArray(parsed.classes) || !Array.isArray(parsed.members) || !Array.isArray(parsed.sampled)) return emptyStore();
      const store = emptyStore();
      for (const c of parsed.classes) {
        if (isRecord(c) && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.subject === 'string' && typeof c.code === 'string' && typeof c.teacherId === 'string' && typeof c.teacherName === 'string' && typeof c.createdAt === 'string') {
          store.classes.push({ id: c.id, name: c.name, subject: c.subject, code: c.code, teacherId: c.teacherId, teacherName: c.teacherName, createdAt: c.createdAt });
        }
      }
      for (const m of parsed.members) {
        if (isRecord(m) && typeof m.classId === 'string' && typeof m.studentId === 'string' && typeof m.name === 'string' && typeof m.joinedAt === 'string') {
          store.members.push({ classId: m.classId, studentId: m.studentId, name: m.name, joinedAt: m.joinedAt, demo: m.demo === true });
        }
      }
      store.sampled = parsed.sampled.filter((x) => typeof x === 'string');
      if (isRecord(parsed.misses) && typeof parsed.misses.count === 'number' && typeof parsed.misses.since === 'number') {
        store.misses = { count: parsed.misses.count, since: parsed.misses.since };
      }
      return store;
    } catch {
      return emptyStore();
    }
  }

  /** @param {Store} store */
  function save(store) {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      /* storage unavailable: nothing survives a reload, which is fine for a demo */
    }
  }

  /** Who is signed in, as the demo sign-in recorded it. @returns {Session} */
  function session() {
    const key = /** @type {{ mockSessionKey?: string } | undefined} */ (Reflect.get(window, 'M3Config'))?.mockSessionKey ?? 'm3ta.mock.session';
    try {
      const raw = window.sessionStorage.getItem(key);
      const parsed = raw ? /** @type {unknown} */ (JSON.parse(raw)) : null;
      if (isRecord(parsed) && typeof parsed.id === 'string' && typeof parsed.name === 'string') {
        return { id: parsed.id, name: parsed.name, role: parsed.role === 'teacher' ? 'teacher' : 'student' };
      }
    } catch {
      /* treated as signed out */
    }
    throw problem('unauthorized');
  }

  /** @returns {Session} */
  function teacher() {
    const s = session();
    if (s.role !== 'teacher') throw problem('forbidden');
    return s;
  }

  /** @returns {Session} */
  function student() {
    const s = session();
    if (s.role !== 'student') throw problem('forbidden');
    return s;
  }

  /* ======================================================================
     Codes
     ====================================================================== */

  /** A new random code like "K7MQ-4XPT". @param {Store} store @returns {string} */
  function newCode(store) {
    for (;;) {
      const bytes = new Uint8Array(CODE_LENGTH);
      window.crypto.getRandomValues(bytes);
      const chars = Array.from(bytes, (b) => ALPHABET.charAt(b % ALPHABET.length));
      const code = `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
      if (!store.classes.some((c) => c.code === code)) return code;
    }
  }

  /** @param {unknown} value @returns {string | null} the code as stored, or null if it cannot be a code */
  function normaliseCode(value) {
    if (typeof value !== 'string') return null;
    const compact = value.toUpperCase().replace(/[\s-]/g, '');
    if (compact.length !== CODE_LENGTH || ![...compact].every((ch) => ALPHABET.includes(ch))) return null;
    return `${compact.slice(0, 4)}-${compact.slice(4)}`;
  }

  /** Counts wrong guesses so codes cannot be brute-forced. @param {Store} store */
  function throttle(store) {
    const now = Date.now();
    if (now - store.misses.since > MISS_WINDOW_MS) store.misses = { count: 0, since: now };
    if (store.misses.count >= MAX_MISSES) throw problem('rate');
  }

  /** @param {Store} store @param {unknown} rawCode @returns {ClassRecord} */
  function findByCode(store, rawCode) {
    throttle(store);
    const code = normaliseCode(rawCode);
    const found = code ? store.classes.find((c) => c.code === code) : undefined;
    if (!found) {
      store.misses.count += 1;
      save(store);
      // The same answer for "not a code" and "no such class", so guesses reveal nothing.
      throw problem('notfound');
    }
    return found;
  }

  /* ======================================================================
     Class results
     ====================================================================== */

  /** @param {Member} member @returns {Performance} */
  const performanceOf = (member) => (member.demo ? sampleStudent(member.name) : realStudent());

  /** @param {Store} store @param {string} classId */
  const membersOf = (store, classId) => store.members.filter((m) => m.classId === classId);

  /**
   * @param {Store} store
   * @param {ClassRecord} cls
   */
  function analyse(store, cls) {
    const members = membersOf(store, cls.id);
    const rows = members.map((m) => ({ member: m, perf: performanceOf(m) }));

    const topics = TOPICS.map((name) => {
      const scores = rows.map((r) => r.perf.topics[name]).filter((v) => typeof v === 'number');
      return { name, average: scores.length ? Math.round(mean(scores)) : null, belowCount: scores.filter((s) => s < WEAK_BELOW).length, attempted: scores.length };
    }).filter((t) => t.attempted > 0);
    const ranked = [...topics].sort((a, b) => (a.average ?? 0) - (b.average ?? 0) || a.name.localeCompare(b.name));

    const enough = members.length >= MIN_FOR_STATS;
    const averages = rows.map((r) => r.perf.average).filter((v) => typeof v === 'number');
    const weak = ranked[0];
    const strong = ranked[ranked.length - 1];
    const strip = (/** @type {typeof weak} */ t) => (t && enough ? { name: t.name, average: t.average ?? 0, belowCount: t.belowCount } : null);

    const students = rows.map(({ member, perf }) => {
      const entries = Object.entries(perf.topics).sort((a, b) => a[1] - b[1]);
      /** @type {'on_track' | 'attention' | 'inactive'} */
      let status = 'on_track';
      /** @type {string | null} */
      let reason = null;
      if (perf.lastActiveDays >= INACTIVE_DAYS) {
        status = 'inactive';
        reason = `No activity for ${perf.lastActiveDays} days`;
      } else if (perf.average !== null && perf.average < ATTENTION_BELOW) {
        status = 'attention';
        reason = `Average below ${ATTENTION_BELOW}%`;
      }
      return {
        id: member.studentId,
        name: member.name,
        average: perf.average,
        weakestTopic: entries[0]?.[0] ?? null,
        trend: perf.trend,
        lastActiveDays: perf.lastActiveDays,
        status,
        reason,
      };
    });

    return {
      id: cls.id,
      name: cls.name,
      subject: cls.subject,
      code: cls.code,
      createdAt: cls.createdAt,
      summary: {
        studentCount: members.length,
        minForStats: MIN_FOR_STATS,
        classAverage: enough && averages.length ? Math.round(mean(averages)) : null,
        weakTopic: strip(weak),
        strongTopic: strip(strong),
      },
      topics: enough ? topics : [],
      students,
    };
  }

  /* ======================================================================
     Teacher side
     ====================================================================== */

  /** The first time a teacher looks, they get the sample class so the dashboard is not empty. @param {Store} store @param {Session} who */
  function ensureSample(store, who) {
    if (store.sampled.includes(who.id) || store.classes.some((c) => c.teacherId === who.id)) return;
    const cls = { id: `cls_${who.id}_sample`, name: 'Year 12 Mathematics', subject: 'Mathematics', code: 'MATH-4K7Q', teacherId: who.id, teacherName: who.name, createdAt: new Date().toISOString() };
    if (store.classes.some((c) => c.code === cls.code)) cls.code = newCode(store);
    store.classes.push(cls);
    for (const name of SAMPLE_NAMES) store.members.push({ classId: cls.id, studentId: `demo_${hash(name)}`, name, joinedAt: cls.createdAt, demo: true });
    store.sampled.push(who.id);
    save(store);
  }

  /** @returns {Promise<unknown>} */
  async function teacherClasses() {
    await sleep(400);
    const who = teacher();
    const store = load();
    ensureSample(store, who);
    return {
      classes: store.classes.filter((c) => c.teacherId === who.id).map((c) => ({ id: c.id, name: c.name, subject: c.subject, studentCount: membersOf(store, c.id).length })),
    };
  }

  /** @param {string} id @returns {ClassRecord} */
  function ownedClass(id, /** @type {Store} */ store = load()) {
    const who = teacher();
    const cls = store.classes.find((c) => c.id === id);
    // Someone else's class looks exactly like a class that does not exist.
    if (!cls || cls.teacherId !== who.id) throw problem('notfound');
    return cls;
  }

  /** @param {string} id @returns {Promise<unknown>} */
  async function teacherClass(id) {
    await sleep(450);
    const store = load();
    return analyse(store, ownedClass(id, store));
  }

  /** @param {{ name: unknown, subject: unknown }} input @returns {Promise<unknown>} */
  async function createClass(input) {
    await sleep(500);
    const who = teacher();
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
    if (name.length < 2 || name.length > 60 || subject.length < 2 || subject.length > 40) throw problem('invalid');
    const store = load();
    if (store.classes.filter((c) => c.teacherId === who.id).length >= 20) throw problem('invalid');
    const cls = { id: `cls_${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`, name, subject, code: newCode(store), teacherId: who.id, teacherName: who.name, createdAt: new Date().toISOString() };
    store.classes.push(cls);
    store.sampled.push(who.id);
    save(store);
    return { id: cls.id, name: cls.name, subject: cls.subject, code: cls.code };
  }

  /** Replaces a leaked code. Students already in the class stay in it. @param {string} id @returns {Promise<unknown>} */
  async function regenerateCode(id) {
    await sleep(400);
    const store = load();
    const cls = ownedClass(id, store);
    cls.code = newCode(store);
    save(store);
    return { code: cls.code };
  }

  /** Demo only (not in the real API): fills a class with sample students so the dashboard has something to show. @param {string} id @returns {Promise<unknown>} */
  async function addSampleStudents(id) {
    await sleep(300);
    const store = load();
    const cls = ownedClass(id, store);
    const have = new Set(membersOf(store, cls.id).map((m) => m.name));
    for (const name of SAMPLE_NAMES.slice(0, 18)) {
      if (!have.has(name)) store.members.push({ classId: cls.id, studentId: `demo_${hash(name)}`, name, joinedAt: new Date().toISOString(), demo: true });
    }
    save(store);
    return { added: true };
  }

  /* ======================================================================
     Student side
     ====================================================================== */

  /** @returns {Promise<unknown>} */
  async function studentClasses() {
    await sleep(350);
    const who = student();
    const store = load();
    const mine = store.members.filter((m) => m.studentId === who.id && !m.demo);
    return {
      classes: mine.flatMap((m) => {
        const cls = store.classes.find((c) => c.id === m.classId);
        return cls ? [{ id: cls.id, name: cls.name, subject: cls.subject, teacherName: cls.teacherName, joinedAt: m.joinedAt }] : [];
      }),
    };
  }

  /** What the student sees before joining. @param {string} code @returns {Promise<unknown>} */
  async function preview(code) {
    await sleep(500);
    student();
    const store = load();
    const cls = findByCode(store, code);
    return { name: cls.name, subject: cls.subject, teacherName: cls.teacherName, studentCount: membersOf(store, cls.id).length };
  }

  /** @param {string} code @returns {Promise<unknown>} */
  async function join(code) {
    await sleep(550);
    const who = student();
    const store = load();
    const cls = findByCode(store, code);
    if (store.members.some((m) => m.classId === cls.id && m.studentId === who.id)) throw problem('conflict');
    const joinedAt = new Date().toISOString();
    store.members.push({ classId: cls.id, studentId: who.id, name: who.name, joinedAt, demo: false });
    save(store);
    return { id: cls.id, name: cls.name, subject: cls.subject, teacherName: cls.teacherName, joinedAt };
  }

  /** @param {string} classId @returns {Promise<unknown>} */
  async function leave(classId) {
    await sleep(350);
    const who = student();
    const store = load();
    const before = store.members.length;
    store.members = store.members.filter((m) => !(m.classId === classId && m.studentId === who.id && !m.demo));
    if (store.members.length === before) throw problem('notfound');
    save(store);
    return { left: true };
  }

  Reflect.set(window, 'M3ClassMock', { teacherClasses, teacherClass, createClass, regenerateCode, addSampleStudents, studentClasses, preview, join, leave });
})();
