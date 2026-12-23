// @ts-check
/**
 * M3taLearn — demo "server" for the admin dashboard.
 *
 * DEMO-ONLY CODE. When useMock is false in config.js, delete the <script> tag for this file from admin.html.
 * The real server must do everything this file does, and one thing it cannot show: check on EVERY request that the
 * signed-in account really is an admin (403 otherwise), and write an audit entry for every change and every export.
 *
 * What it does:
 *   - Builds a repeatable platform: 12 schools, 52 teachers, 1,640 students (1,480 in schools, 160 independent),
 *     paid subscriptions and 12 months of revenue. The same people appear every time.
 *   - Lists are searched, filtered, sorted and paged here (20 per page), as the real server must. A page never
 *     receives all 1,640 students at once.
 *   - Admins can suspend and re-activate a school, teacher or student, publish and withdraw announcements, and
 *     build reports. Every one of those is written to the audit log.
 *   - Money is whole cents (USD). Revenue is only counted for subscriptions that are "active".
 *
 * Changes live in sessionStorage under m3ta.admin.mock.v1.
 *
 * Exposes `window.M3AdminMock`. Every function returns a Promise and throws an Error with a `.code`
 * (unauthorized, forbidden, notfound, invalid) the way the real API would answer.
 */
(() => {
  'use strict';

  /**
   * @typedef {'free' | 'pro' | 'school' | 'campus'} Plan
   * @typedef {'active' | 'trial' | 'suspended'} AccountStatus
   * @typedef {'active' | 'trialing' | 'past_due' | 'canceled'} SubStatus
   * @typedef {'schools' | 'teachers' | 'students' | 'subscriptions'} Kind
   * @typedef {{ id: string, name: string, city: string, country: string, plan: Plan, status: AccountStatus, seats: number, teachers: number, students: number, avgScore: number, createdAt: string }} School
   * @typedef {{ id: string, name: string, schoolId: string, classes: number, students: number, lastActiveDays: number, status: AccountStatus, createdAt: string }} Teacher
   * @typedef {{ id: string, name: string, schoolId: string | null, grade: string, average: number | null, lastActiveDays: number, plan: Plan, status: AccountStatus, createdAt: string }} Student
   * @typedef {{ id: string, subscriber: string, type: 'school' | 'student', plan: Plan, seats: number, amountCents: number, status: SubStatus, renewsAt: string | null, startedAt: string }} Subscription
   * @typedef {{ q: string, status: string, filter: string, sort: string, dir: string, page: number }} Query
   * @typedef {'everyone' | 'teachers' | 'students' | 'school'} Audience
   * @typedef {{ id: string, title: string, body: string, audience: Audience, audienceLabel: string, level: 'info' | 'important', status: 'live' | 'withdrawn', createdAt: string, createdBy: string, reach: number }} Announcement
   * @typedef {{ id: string, at: string, actor: string, action: string }} AuditEntry
   * @typedef {{ announcements: Announcement[], audit: AuditEntry[], status: Record<string, AccountStatus> }} Store
   * @typedef {{ id: string, name: string, role: string }} Session
   * @typedef {Error & { code: string }} CodedError
   */

  const STORAGE_KEY = 'm3ta.admin.mock.v1';
  const PAGE_SIZE = 20;
  const DAY = 86_400_000;
  const NOW = Date.now();
  const MAX_REPORT_ROWS = 5000;

  /** @type {Readonly<Record<Plan, string>>} */
  const PLAN_LABEL = Object.freeze({ free: 'Free', pro: 'Student Pro', school: 'School', campus: 'Campus' });
  /** Price per seat per month, in cents. */
  /** @type {Readonly<Record<Plan, number>>} */
  const PRICE = Object.freeze({ free: 0, pro: 800, school: 400, campus: 300 });

  const sleep = (/** @type {number} */ ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  /** @param {string} code @returns {CodedError} */
  function problem(code) {
    return Object.assign(new Error(code), { code });
  }

  /* ======================================================================
     Repeatable "randomness"
     ====================================================================== */

  /** @param {number} seed @returns {() => number} a function that returns numbers in [0, 1) */
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** @param {number} daysAgo @returns {string} */
  const isoDaysAgo = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();

  /** @param {number} n @param {number} width @returns {string} */
  const pad = (n, width) => String(n).padStart(width, '0');

  /* ======================================================================
     The platform
     ====================================================================== */

  const FIRST = Object.freeze([
    'Amara', 'Tunde', 'Chiamaka', 'Ibrahim', 'Zainab', 'Emeka', 'Ngozi', 'Seyi', 'Fatima', 'Kelechi', 'Ayo', 'Blessing',
    'Daniel', 'Halima', 'Yusuf', 'Ifeoma', 'Tobi', 'Rukky', 'Chinedu', 'Hauwa', 'Segun', 'Mariam', 'Femi', 'Joy',
    'Kunle', 'Adaeze', 'Musa', 'Nneka', 'Bola', 'Sade', 'Obinna', 'Aisha', 'Dayo', 'Uche', 'Lola', 'Tayo', 'Gift', 'Sani', 'Ada', 'Kemi',
  ]);
  const LAST = Object.freeze([
    'Okoye', 'Bello', 'Eze', 'Musa', 'Yusuf', 'Nwosu', 'Adeyemi', 'Balogun', 'Abdullahi', 'Obi', 'Williams', 'Udoh',
    'Afolabi', 'Sani', 'Lawal', 'Chukwu', 'Ogunleye', 'Salami', 'Okonkwo', 'Garba', 'Adebayo', 'Bakare', 'Coker', 'Ekpo',
    'Ibe', 'Danjuma', 'Okafor', 'Akande', 'Nnamdi', 'Fashola', 'Olawale', 'Umar', 'Igwe', 'Adamu', 'Oyelaran', 'Mbah', 'Taiwo', 'Ojo', 'Anene', 'Idris',
  ]);

  /** @param {number} i @returns {string} A different name for each of the first 1,600 values of i. */
  function personName(i) {
    return `${FIRST[(i * 7) % FIRST.length]} ${LAST[(i * 13 + Math.floor(i / FIRST.length)) % LAST.length]}`;
  }

  /**
   * [name, city, country, plan, status, teachers, students, daysSinceJoined]
   * @type {ReadonlyArray<readonly [string, string, string, Plan, AccountStatus, number, number, number]>}
   */
  const SCHOOL_TABLE = Object.freeze([
    ['Greenfield Academy', 'Lagos', 'Nigeria', 'campus', 'active', 9, 280, 400],
    ['Royal Heights College', 'Abuja', 'Nigeria', 'school', 'active', 7, 210, 340],
    ['Unity Secondary School', 'Ibadan', 'Nigeria', 'school', 'active', 5, 150, 300],
    ['Bright Future International', 'Port Harcourt', 'Nigeria', 'campus', 'active', 8, 240, 260],
    ['St. Andrews Grammar', 'Enugu', 'Nigeria', 'school', 'active', 4, 110, 210],
    ['Hillcrest Academy', 'Kano', 'Nigeria', 'school', 'trial', 3, 80, 12],
    ['Lakeside High School', 'Accra', 'Ghana', 'school', 'active', 4, 120, 180],
    ['Savannah Prep', 'Kaduna', 'Nigeria', 'free', 'active', 2, 40, 120],
    ['Kings Court College', 'Lagos', 'Nigeria', 'school', 'active', 5, 130, 90],
    ['Pearl Model School', 'Benin City', 'Nigeria', 'school', 'suspended', 2, 60, 150],
    ['Zenith Science School', 'Abeokuta', 'Nigeria', 'free', 'trial', 1, 25, 20],
    ['Horizon Day School', 'Jos', 'Nigeria', 'free', 'active', 2, 35, 60],
  ]);

  const INDEPENDENT_STUDENTS = 160;
  const GRADES = Object.freeze(['Year 7', 'Year 8', 'Year 9', 'Year 10', 'Year 11', 'Year 12']);

  /** @type {School[]} */
  const schools = [];
  /** @type {Teacher[]} */
  const teachers = [];
  /** @type {Student[]} */
  const students = [];
  /** @type {Subscription[]} */
  const subscriptions = [];

  (function build() {
    let teacherIndex = 0;
    let studentIndex = 0;
    SCHOOL_TABLE.forEach((row, s) => {
      const [name, city, country, plan, status, teacherCount, studentCount, joined] = row;
      const random = rng(1000 + s);
      const id = `sch_${pad(s + 1, 3)}`;
      const seats = plan === 'free' ? studentCount : Math.ceil((studentCount * 1.15) / 10) * 10;
      schools.push({ id, name, city, country, plan, status, seats, teachers: teacherCount, students: studentCount, avgScore: Math.round(58 + random() * 24), createdAt: isoDaysAgo(joined) });

      for (let t = 0; t < teacherCount; t += 1) {
        const r = rng(5000 + teacherIndex);
        teachers.push({
          id: `tch_${pad(teacherIndex + 1, 4)}`,
          name: `${['Mr.', 'Mrs.', 'Ms.', 'Dr.'][teacherIndex % 4]} ${LAST[(teacherIndex * 11 + 3) % LAST.length]}`,
          schoolId: id,
          classes: 1 + Math.floor(r() * 4),
          students: Math.round((studentCount / teacherCount) * (0.8 + r() * 0.4)),
          lastActiveDays: Math.floor(r() * r() * 20),
          status: status === 'suspended' ? 'suspended' : teacherIndex === 17 ? 'suspended' : 'active',
          createdAt: isoDaysAgo(Math.max(1, joined - Math.floor(r() * Math.min(joined, 14)))),
        });
        teacherIndex += 1;
      }
      for (let k = 0; k < studentCount; k += 1) {
        const r = rng(9000 + studentIndex);
        students.push({
          id: `stu_${pad(studentIndex + 1, 4)}`,
          name: personName(studentIndex),
          schoolId: id,
          grade: GRADES[Math.floor(r() * GRADES.length)],
          average: studentIndex % 23 === 0 ? null : Math.round(38 + r() * 58),
          lastActiveDays: Math.floor(r() * r() * 45),
          plan,
          status: status === 'suspended' ? 'suspended' : studentIndex % 97 === 5 ? 'suspended' : 'active',
          createdAt: isoDaysAgo(Math.max(1, joined - Math.floor(r() * Math.min(joined, 30)))),
        });
        studentIndex += 1;
      }

      if (plan !== 'free') {
        /** @type {SubStatus} */
        const subStatus = status === 'trial' ? 'trialing' : status === 'suspended' ? 'past_due' : 'active';
        subscriptions.push({
          id: `sub_${pad(subscriptions.length + 1, 4)}`,
          subscriber: name,
          type: 'school',
          plan,
          seats,
          amountCents: seats * PRICE[plan],
          status: subStatus,
          renewsAt: new Date(NOW + (3 + s * 2) * DAY).toISOString(),
          startedAt: isoDaysAgo(joined),
        });
      }
    });

    for (let k = 0; k < INDEPENDENT_STUDENTS; k += 1) {
      const r = rng(20000 + k);
      const idx = studentIndex + k;
      const paying = k < 38;
      const joined = 5 + Math.floor(r() * 300);
      students.push({
        id: `stu_${pad(idx + 1, 4)}`,
        name: personName(idx),
        schoolId: null,
        grade: GRADES[Math.floor(r() * GRADES.length)],
        average: idx % 23 === 0 ? null : Math.round(40 + r() * 56),
        lastActiveDays: Math.floor(r() * r() * 60),
        plan: paying ? 'pro' : 'free',
        status: 'active',
        createdAt: isoDaysAgo(joined),
      });
      if (paying) {
        /** @type {SubStatus} */
        const status = k % 13 === 0 ? 'canceled' : k % 11 === 0 ? 'past_due' : k % 9 === 0 ? 'trialing' : 'active';
        subscriptions.push({
          id: `sub_${pad(subscriptions.length + 1, 4)}`,
          subscriber: personName(idx),
          type: 'student',
          plan: 'pro',
          seats: 1,
          amountCents: PRICE.pro,
          status,
          renewsAt: status === 'canceled' ? null : new Date(NOW + (1 + (k % 28)) * DAY).toISOString(),
          startedAt: isoDaysAgo(joined),
        });
      }
    }
  })();

  /** @param {string} id @returns {School | undefined} */
  const schoolById = (id) => schools.find((s) => s.id === id);

  /* ======================================================================
     Session + storage
     ====================================================================== */

  const sessionKey = /** @type {{ mockSessionKey?: string } | undefined} */ (Reflect.get(window, 'M3Config'))?.mockSessionKey ?? 'm3ta.mock.session';

  /** @returns {Session} Only a signed-in admin passes. */
  function requireAdmin() {
    /** @type {unknown} */
    let parsed = null;
    try {
      const raw = window.sessionStorage.getItem(sessionKey);
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    if (typeof parsed !== 'object' || parsed === null) throw problem('unauthorized');
    const s = /** @type {Record<string, unknown>} */ (parsed);
    if (typeof s.id !== 'string' || typeof s.name !== 'string') throw problem('unauthorized');
    if (s.role !== 'admin') throw problem('forbidden');
    return { id: s.id, name: s.name, role: s.role };
  }

  /** @returns {Store} */
  function readStore() {
    try {
      const raw = window.sessionStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = /** @type {Partial<Store>} */ (JSON.parse(raw));
        if (Array.isArray(parsed.announcements) && Array.isArray(parsed.audit) && typeof parsed.status === 'object' && parsed.status !== null) {
          return /** @type {Store} */ (parsed);
        }
      }
    } catch {
      /* start fresh */
    }
    return seedStore();
  }

  /** @param {Store} store */
  function writeStore(store) {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      /* storage blocked: changes last until reload */
    }
  }

  /** @returns {Store} */
  function seedStore() {
    /** @type {Store} */
    const store = {
      status: {},
      announcements: [
        {
          id: 'ann_0002', title: 'Mock exam week starts Monday', body: 'Revision quizzes are open all weekend. Teachers can see which topics each class should focus on in the Teacher dashboard.',
          audience: 'everyone', audienceLabel: 'Everyone', level: 'info', status: 'live', createdAt: isoDaysAgo(2), createdBy: 'Admin Nwachukwu', reach: 0,
        },
        {
          id: 'ann_0001', title: 'Planned maintenance on Sunday 02:00–03:00', body: 'M3taLearn will be read-only for about an hour while we upgrade our servers. Quizzes in progress will be saved.',
          audience: 'everyone', audienceLabel: 'Everyone', level: 'important', status: 'withdrawn', createdAt: isoDaysAgo(19), createdBy: 'Admin Nwachukwu', reach: 0,
        },
      ],
      audit: [
        { id: 'aud_0003', at: isoDaysAgo(2), actor: 'Admin Nwachukwu', action: 'Published announcement “Mock exam week starts Monday”' },
        { id: 'aud_0002', at: isoDaysAgo(12), actor: 'Admin Nwachukwu', action: 'Started a 14-day trial for Hillcrest Academy' },
        { id: 'aud_0001', at: isoDaysAgo(26), actor: 'Admin Nwachukwu', action: 'Suspended Pearl Model School (payment overdue)' },
      ],
    };
    for (const a of store.announcements) a.reach = reachOf(a.audience, null);
    return store;
  }

  /** @param {Store} store @param {Session} who @param {string} action */
  function record(store, who, action) {
    const nextNumber = store.audit.reduce((max, e) => Math.max(max, Number.parseInt(e.id.slice(4), 10) || 0), 0) + 1;
    store.audit.unshift({ id: `aud_${pad(nextNumber, 4)}`, at: new Date().toISOString(), actor: who.name, action });
    store.audit.length = Math.min(store.audit.length, 50);
  }

  /** @param {Store} store @param {string} id @param {AccountStatus} base @returns {AccountStatus} */
  const statusOf = (store, id, base) => store.status[id] ?? base;

  /* ======================================================================
     Lists: search, filter, sort, page
     ====================================================================== */

  /** @param {unknown} v @returns {Query} A query the server would accept; anything odd falls back to the default. */
  function cleanQuery(v) {
    const raw = typeof v === 'object' && v !== null ? /** @type {Record<string, unknown>} */ (v) : {};
    const text = (/** @type {unknown} */ x, /** @type {number} */ max) => (typeof x === 'string' ? x.trim().slice(0, max) : '');
    const page = typeof raw.page === 'number' && Number.isInteger(raw.page) && raw.page >= 1 && raw.page <= 10000 ? raw.page : 1;
    return { q: text(raw.q, 80), status: text(raw.status, 20), filter: text(raw.filter, 40), sort: text(raw.sort, 20), dir: raw.dir === 'desc' ? 'desc' : 'asc', page };
  }

  /**
   * @template T
   * @param {T[]} rows @param {Record<string, (row: T) => string | number>} keys @param {string} sort @param {string} dir @param {string} fallback
   * @returns {T[]}
   */
  function sorted(rows, keys, sort, dir, fallback) {
    const pick = keys[sort] ?? keys[fallback];
    if (!pick) return rows;
    const sign = dir === 'desc' ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = pick(a);
      const y = pick(b);
      const diff = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return diff * sign;
    });
  }

  /** @template T @param {T[]} rows @param {number} page @returns {{ items: T[], total: number, page: number, pageSize: number }} */
  function paged(rows, page) {
    const last = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    const at = Math.min(page, last);
    return { items: rows.slice((at - 1) * PAGE_SIZE, at * PAGE_SIZE), total: rows.length, page: at, pageSize: PAGE_SIZE };
  }

  /** @param {string} haystack @param {string} q */
  const has = (haystack, q) => haystack.toLowerCase().includes(q.toLowerCase());

  /** @param {Store} store @returns {Array<School & { status: AccountStatus }>} */
  const liveSchools = (store) => schools.map((s) => ({ ...s, status: statusOf(store, s.id, s.status) }));
  /** @param {Store} store @returns {Array<Teacher & { status: AccountStatus }>} */
  const liveTeachers = (store) => teachers.map((t) => ({ ...t, status: statusOf(store, t.id, t.status) }));
  /** @param {Store} store @returns {Array<Student & { status: AccountStatus }>} */
  const liveStudents = (store) => students.map((s) => ({ ...s, status: statusOf(store, s.id, s.status) }));

  /** @param {string | null} schoolId @returns {string | null} */
  const schoolName = (schoolId) => (schoolId === null ? null : (schoolById(schoolId)?.name ?? null));

  /** @param {Query} q @param {string | null} schoolId @returns {boolean} Does the school filter ("", "none" or a school id) allow this row? */
  const schoolMatches = (q, schoolId) => q.filter === '' || (q.filter === 'none' ? schoolId === null : schoolId === q.filter);

  /** @param {unknown} query */
  async function listSchools(query) {
    requireAdmin();
    await sleep(160);
    const q = cleanQuery(query);
    const store = readStore();
    let rows = liveSchools(store);
    if (q.status) rows = rows.filter((s) => s.status === q.status);
    if (q.filter) rows = rows.filter((s) => s.plan === q.filter);
    if (q.q) rows = rows.filter((s) => has(`${s.name} ${s.city}`, q.q));
    rows = sorted(rows, { name: (s) => s.name, plan: (s) => PRICE[s.plan], students: (s) => s.students, teachers: (s) => s.teachers, status: (s) => s.status, joined: (s) => s.createdAt }, q.sort, q.dir, 'name');
    return paged(rows, q.page);
  }

  /** @param {unknown} query */
  async function listTeachers(query) {
    requireAdmin();
    await sleep(160);
    const q = cleanQuery(query);
    const store = readStore();
    let rows = liveTeachers(store).filter((t) => schoolMatches(q, t.schoolId));
    if (q.status) rows = rows.filter((t) => t.status === q.status);
    if (q.q) rows = rows.filter((t) => has(`${t.name} ${schoolName(t.schoolId) ?? ''}`, q.q));
    rows = sorted(rows, { name: (t) => t.name, school: (t) => schoolName(t.schoolId) ?? '', classes: (t) => t.classes, students: (t) => t.students, active: (t) => t.lastActiveDays, status: (t) => t.status }, q.sort, q.dir, 'name');
    const out = paged(rows, q.page);
    return { ...out, items: out.items.map((t) => ({ id: t.id, name: t.name, school: schoolName(t.schoolId) ?? 'Unknown', schoolId: t.schoolId, classes: t.classes, students: t.students, lastActiveDays: t.lastActiveDays, status: t.status })) };
  }

  /** @param {unknown} query */
  async function listStudents(query) {
    requireAdmin();
    await sleep(160);
    const q = cleanQuery(query);
    const store = readStore();
    let rows = liveStudents(store).filter((s) => schoolMatches(q, s.schoolId));
    if (q.status) rows = rows.filter((s) => s.status === q.status);
    if (q.q) rows = rows.filter((s) => has(`${s.name} ${schoolName(s.schoolId) ?? 'independent'}`, q.q));
    rows = sorted(rows, { name: (s) => s.name, school: (s) => schoolName(s.schoolId) ?? '~', average: (s) => s.average ?? -1, active: (s) => s.lastActiveDays, status: (s) => s.status }, q.sort, q.dir, 'name');
    const out = paged(rows, q.page);
    return { ...out, items: out.items.map((s) => ({ id: s.id, name: s.name, school: schoolName(s.schoolId), grade: s.grade, average: s.average, lastActiveDays: s.lastActiveDays, plan: s.plan, status: s.status })) };
  }

  /** @param {unknown} query */
  async function listSubscriptions(query) {
    requireAdmin();
    await sleep(160);
    const q = cleanQuery(query);
    let rows = [...subscriptions];
    if (q.status) rows = rows.filter((s) => s.status === q.status);
    if (q.filter) rows = rows.filter((s) => s.plan === q.filter);
    if (q.q) rows = rows.filter((s) => has(s.subscriber, q.q));
    rows = sorted(rows, { subscriber: (s) => s.subscriber, plan: (s) => PRICE[s.plan], amount: (s) => s.amountCents, status: (s) => s.status, renews: (s) => s.renewsAt ?? '9999' }, q.sort, q.dir, 'subscriber');
    return paged(rows, q.page);
  }

  /** @returns {Promise<{ schools: Array<{ id: string, name: string }> }>} Every school, for filters and for choosing who an announcement goes to. */
  async function schoolOptions() {
    requireAdmin();
    await sleep(80);
    return { schools: schools.map((s) => ({ id: s.id, name: s.name })) };
  }

  /* ======================================================================
     Changing a person or school
     ====================================================================== */

  /** @param {unknown} kind @param {unknown} id @param {unknown} status */
  async function setStatus(kind, id, status) {
    const who = requireAdmin();
    await sleep(180);
    if (status !== 'active' && status !== 'suspended') throw problem('invalid');
    if (typeof id !== 'string') throw problem('invalid');
    const store = readStore();
    /** @type {string | undefined} */
    let label;
    if (kind === 'schools') label = schoolById(id)?.name;
    else if (kind === 'teachers') label = teachers.find((t) => t.id === id)?.name;
    else if (kind === 'students') label = students.find((s) => s.id === id)?.name;
    else throw problem('invalid');
    if (label === undefined) throw problem('notfound');
    store.status[id] = status;
    record(store, who, `${status === 'suspended' ? 'Suspended' : 'Re-activated'} ${kind === 'schools' ? 'school' : kind === 'teachers' ? 'teacher' : 'student'} ${label}`);
    writeStore(store);
    return { id, status };
  }

  /* ======================================================================
     Overview + revenue
     ====================================================================== */

  /** @returns {number} Monthly recurring revenue in cents: only subscriptions that are active. */
  const mrr = () => subscriptions.filter((s) => s.status === 'active').reduce((sum, s) => sum + s.amountCents, 0);

  async function overview() {
    requireAdmin();
    await sleep(140);
    const store = readStore();
    const sc = liveSchools(store);
    const tc = liveTeachers(store);
    const st = liveStudents(store);
    return {
      currency: 'USD',
      schools: { total: sc.length, active: sc.filter((s) => s.status === 'active').length },
      teachers: { total: tc.length, active: tc.filter((t) => t.status === 'active').length },
      students: { total: st.length, activeThisWeek: st.filter((s) => s.status === 'active' && s.lastActiveDays <= 6).length },
      mrrCents: mrr(),
    };
  }

  const MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
  /** Revenue 11 months ago up to this month, as a share of this month. */
  const GROWTH = Object.freeze([0.34, 0.39, 0.44, 0.5, 0.55, 0.6, 0.67, 0.73, 0.8, 0.87, 0.94, 1]);

  /** @returns {Array<{ month: string, label: string, amountCents: number }>} */
  function monthlyRevenue() {
    const now = new Date(NOW);
    const current = mrr();
    const random = rng(777);
    return GROWTH.map((share, i) => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (GROWTH.length - 1 - i), 1));
      const noise = i === GROWTH.length - 1 ? 1 : 0.98 + random() * 0.04;
      return {
        month: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1, 2)}`,
        label: `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`,
        amountCents: Math.round((current * share * noise) / 100) * 100,
      };
    });
  }

  async function revenue() {
    requireAdmin();
    await sleep(180);
    const months = monthlyRevenue();
    const active = subscriptions.filter((s) => s.status === 'active');
    /** @type {Plan[]} */
    const order = ['campus', 'school', 'pro'];
    const byPlan = order.map((plan) => {
      const rows = active.filter((s) => s.plan === plan);
      return { plan, label: PLAN_LABEL[plan], amountCents: rows.reduce((sum, s) => sum + s.amountCents, 0), subscribers: rows.length };
    });
    const pastDue = subscriptions.filter((s) => s.status === 'past_due');
    const canceled = subscriptions.filter((s) => s.status === 'canceled').length;
    const customers = active.length + pastDue.length + canceled;
    const current = mrr();
    const previous = months[months.length - 2]?.amountCents ?? current;
    return {
      currency: 'USD',
      months,
      byPlan,
      mrrCents: current,
      arrCents: current * 12,
      arpuCents: active.length === 0 ? 0 : Math.round(current / active.length),
      growthPct: previous === 0 ? 0 : Math.round(((current - previous) / previous) * 1000) / 10,
      churnPct: customers === 0 ? 0 : Math.round((canceled / customers) * 1000) / 10,
      pastDueCount: pastDue.length,
      atRiskCents: pastDue.reduce((sum, s) => sum + s.amountCents, 0),
    };
  }

  /* ======================================================================
     Reports
     ====================================================================== */

  /** @type {Readonly<Record<string, number>>} */
  const RANGE_DAYS = Object.freeze({ '30d': 30, '90d': 90, '12m': 365, all: 36500 });

  /** @param {string} iso @returns {string} */
  const dateOnly = (iso) => iso.slice(0, 10);

  /** @param {unknown} type @param {unknown} range */
  async function report(type, range) {
    const who = requireAdmin();
    await sleep(260);
    if (typeof range !== 'string' || !(range in RANGE_DAYS)) throw problem('invalid');
    const since = NOW - (RANGE_DAYS[range] ?? 0) * DAY;
    const store = readStore();
    /** @type {string} */
    let title;
    /** @type {string[]} */
    let columns;
    /** @type {Array<Array<string | number>>} */
    let rows;
    switch (type) {
      case 'schools':
        title = 'Schools';
        columns = ['School', 'City', 'Country', 'Plan', 'Status', 'Seats', 'Teachers', 'Students', 'Average score', 'Joined'];
        rows = liveSchools(store).filter((s) => Date.parse(s.createdAt) >= since).map((s) => [s.name, s.city, s.country, PLAN_LABEL[s.plan], s.status, s.seats, s.teachers, s.students, s.avgScore, dateOnly(s.createdAt)]);
        break;
      case 'teachers':
        title = 'Teachers';
        columns = ['Teacher', 'School', 'Classes', 'Students', 'Days since active', 'Status', 'Joined'];
        rows = liveTeachers(store).filter((t) => Date.parse(t.createdAt) >= since).map((t) => [t.name, schoolName(t.schoolId) ?? '', t.classes, t.students, t.lastActiveDays, t.status, dateOnly(t.createdAt)]);
        break;
      case 'students':
        title = 'Students';
        columns = ['Student', 'School', 'Grade', 'Average score', 'Days since active', 'Plan', 'Status', 'Joined'];
        rows = liveStudents(store).filter((s) => Date.parse(s.createdAt) >= since).map((s) => [s.name, schoolName(s.schoolId) ?? 'Independent', s.grade, s.average ?? '', s.lastActiveDays, PLAN_LABEL[s.plan], s.status, dateOnly(s.createdAt)]);
        break;
      case 'subscriptions':
        title = 'Subscriptions';
        columns = ['Subscriber', 'Type', 'Plan', 'Seats', 'Monthly amount (USD)', 'Status', 'Renews', 'Started'];
        rows = subscriptions.filter((s) => Date.parse(s.startedAt) >= since).map((s) => [s.subscriber, s.type, PLAN_LABEL[s.plan], s.seats, (s.amountCents / 100).toFixed(2), s.status, s.renewsAt === null ? '' : dateOnly(s.renewsAt), dateOnly(s.startedAt)]);
        break;
      case 'revenue':
        title = 'Revenue';
        columns = ['Month', 'Revenue (USD)'];
        rows = monthlyRevenue().filter((m) => Date.parse(`${m.month}-28`) >= since).map((m) => [m.label, (m.amountCents / 100).toFixed(2)]);
        break;
      default:
        throw problem('invalid');
    }
    if (rows.length > MAX_REPORT_ROWS) rows = rows.slice(0, MAX_REPORT_ROWS);
    record(store, who, `Built the ${title.toLowerCase()} report (${range === 'all' ? 'all time' : `last ${range}`})`);
    writeStore(store);
    return { title, columns, rows, generatedAt: new Date().toISOString() };
  }

  /* ======================================================================
     Announcements and the audit log
     ====================================================================== */

  /** @param {Audience} audience @param {string | null} schoolId @returns {number} How many people would see it. */
  function reachOf(audience, schoolId) {
    if (audience === 'teachers') return teachers.length;
    if (audience === 'students') return students.length;
    if (audience === 'school') return teachers.filter((t) => t.schoolId === schoolId).length + students.filter((s) => s.schoolId === schoolId).length;
    return teachers.length + students.length;
  }

  async function listAnnouncements() {
    requireAdmin();
    await sleep(120);
    const store = readStore();
    for (const a of store.announcements) if (a.reach === 0) a.reach = reachOf(a.audience, null);
    return { announcements: store.announcements };
  }

  /** @param {unknown} input */
  async function publishAnnouncement(input) {
    const who = requireAdmin();
    await sleep(220);
    const o = typeof input === 'object' && input !== null ? /** @type {Record<string, unknown>} */ (input) : {};
    const title = typeof o.title === 'string' ? o.title.trim() : '';
    const body = typeof o.body === 'string' ? o.body.trim() : '';
    if (title.length < 3 || title.length > 80 || body.length < 10 || body.length > 600) throw problem('invalid');
    const audience = o.audience;
    if (audience !== 'everyone' && audience !== 'teachers' && audience !== 'students' && audience !== 'school') throw problem('invalid');
    if (o.level !== 'info' && o.level !== 'important') throw problem('invalid');
    /** @type {string | null} */
    let schoolId = null;
    let audienceLabel = audience === 'everyone' ? 'Everyone' : audience === 'teachers' ? 'All teachers' : 'All students';
    if (audience === 'school') {
      const school = typeof o.schoolId === 'string' ? schoolById(o.schoolId) : undefined;
      if (!school) throw problem('invalid');
      schoolId = school.id;
      audienceLabel = school.name;
    }
    const store = readStore();
    const next = store.announcements.reduce((max, a) => Math.max(max, Number.parseInt(a.id.slice(4), 10) || 0), 0) + 1;
    /** @type {Announcement} */
    const made = { id: `ann_${pad(next, 4)}`, title, body, audience, audienceLabel, level: o.level, status: 'live', createdAt: new Date().toISOString(), createdBy: who.name, reach: reachOf(audience, schoolId) };
    store.announcements.unshift(made);
    record(store, who, `Published announcement “${title}” to ${audienceLabel}`);
    writeStore(store);
    return made;
  }

  /** @param {unknown} id */
  async function withdrawAnnouncement(id) {
    const who = requireAdmin();
    await sleep(160);
    if (typeof id !== 'string') throw problem('invalid');
    const store = readStore();
    const found = store.announcements.find((a) => a.id === id);
    if (!found) throw problem('notfound');
    found.status = 'withdrawn';
    record(store, who, `Withdrew announcement “${found.title}”`);
    writeStore(store);
    return found;
  }

  async function auditLog() {
    requireAdmin();
    await sleep(100);
    return { entries: readStore().audit.slice(0, 12) };
  }

  Reflect.set(window, 'M3AdminMock', Object.freeze({ overview, listSchools, listTeachers, listStudents, listSubscriptions, schoolOptions, setStatus, revenue, report, listAnnouncements, publishAnnouncement, withdrawAnnouncement, auditLog }));
})();
