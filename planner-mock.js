// @ts-check
/**
 * M3taLearn — demo study-plan generator ("the brain in the browser").
 *
 * DEMO-ONLY CODE. When useMock is false in config.js, delete the <script> tag for this file from
 * planner.html: the real generator lives behind your API and returns the same plan shape (see planner.js).
 *
 * It is not an AI. It is a small rule-based planner that behaves like one for the planning flow:
 *   - it weights topics by how weak the subject is (the same scores the dashboard shows),
 *   - it never puts the same topic on two days in a row when it can avoid it,
 *   - every session is questions plus revision (plus a short learning block in long sessions),
 *   - it only schedules days that are still ahead of the student, and rolls to next week on a late Sunday.
 *
 * Exposes `window.M3PlannerMock`:
 *   current()                        → Promise<plan | null>
 *   generate(constraints, variation) → Promise<plan>
 *   setDone(sessionId, done)         → Promise<void>   (rejects for an unknown session)
 */
(() => {
  'use strict';

  /**
   * @typedef {{ days: number[], startTime: string, sessionMinutes: number }} Constraints
   * @typedef {{ kind: 'learn', minutes: number } | { kind: 'questions', count: number, minutes: number } | { kind: 'revision', minutes: number }} Task
   * @typedef {{ id: string, start: string, end: string, topic: string, subject: string, priority: 'high' | 'normal', tasks: Task[], done: boolean }} Session
   * @typedef {{ date: string, label: string, sessions: Session[] }} Day
   * @typedef {{ id: string, weekStart: string, generatedAt: string, summary: string, reasons: string[], constraints: Constraints, days: Day[] }} Plan
   * @typedef {{ name: string, subject: string }} Topic
   */

  const STORAGE_KEY = 'm3ta.planner.mock.v1';
  const SESSION_KEY = 'm3ta.mock.session';
  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  /** Averages used when no quiz has been taken yet (the same ones the dashboard starts with). */
  /** @type {Readonly<Record<string, number>>} */
  const DEFAULT_SCORES = Object.freeze({ Calculus: 66, Algebra: 92 });

  /**
   * The student's current subject averages. Quizzes change them automatically (see evaluation-mock.js), so the
   * planner reads them fresh on every generation. In production the planner service reads the same data.
   * @returns {Record<string, number>}
   */
  function subjectScores() {
    /** @type {Record<string, number>} */
    const scores = { ...DEFAULT_SCORES };
    const evalMock = /** @type {{ snapshot?: () => { subjects: { name: string, score: number }[] } } | undefined} */ (Reflect.get(window, 'M3EvalMock'));
    if (!evalMock || typeof evalMock.snapshot !== 'function') return scores;
    try {
      for (const subject of evalMock.snapshot().subjects) {
        if (typeof subject.name === 'string' && typeof subject.score === 'number' && subject.name in scores) scores[subject.name] = subject.score;
      }
    } catch {
      /* fall back to the defaults */
    }
    return scores;
  }

  /** @type {readonly Topic[]} */
  const TOPICS = Object.freeze([
    { name: 'Integration', subject: 'Calculus' },
    { name: 'Differential Equation', subject: 'Calculus' },
    { name: 'Chain Rule', subject: 'Calculus' },
    { name: 'Matrices', subject: 'Algebra' },
  ]);

  /** @type {Readonly<Record<number, readonly Task[]>>} */
  const SESSION_SHAPES = Object.freeze({
    45: [{ kind: 'questions', count: 8, minutes: 25 }, { kind: 'revision', minutes: 20 }],
    60: [{ kind: 'questions', count: 10, minutes: 30 }, { kind: 'revision', minutes: 30 }],
    90: [{ kind: 'learn', minutes: 20 }, { kind: 'questions', count: 15, minutes: 40 }, { kind: 'revision', minutes: 30 }],
  });

  /** @param {number} ms @returns {Promise<void>} */
  const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  /** @param {number} n @returns {string} */
  const pad = (n) => String(n).padStart(2, '0');

  /** Local calendar day as YYYY-MM-DD. @param {Date} d @returns {string} */
  const toIso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  /** @param {Date} d @param {number} days @returns {Date} */
  function addDays(d, days) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 12);
  }

  /** Monday of the week containing `d`. @param {Date} d @returns {Date} */
  function mondayOf(d) {
    const offset = (d.getDay() + 6) % 7;
    return addDays(d, -offset);
  }

  /** @param {string} time HH:MM @returns {number} minutes after midnight */
  function toMinutes(time) {
    const [h = '0', m = '0'] = time.split(':');
    return Number(h) * 60 + Number(m);
  }

  /** @param {number} minutes @returns {string} */
  const fromMinutes = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

  /* ======================================================================
     Planning
     ====================================================================== */

  /**
   * Largest-remainder split of `total` sessions across topics, every topic getting at least one
   * when there are enough sessions to go round.
   * @param {number} total @param {number[]} weights @returns {number[]}
   */
  function allocate(total, weights) {
    const sum = weights.reduce((a, b) => a + b, 0);
    const raw = weights.map((w) => (w / sum) * total);
    const counts = raw.map((r) => Math.floor(r));
    const left = total - counts.reduce((a, b) => a + b, 0);
    const order = raw
      .map((r, i) => ({ i, frac: r - Math.floor(r) }))
      .sort((a, b) => b.frac - a.frac || (weights[b.i] ?? 0) - (weights[a.i] ?? 0));
    for (let k = 0; k < left; k++) {
      const target = order[k % order.length];
      if (target) counts[target.i] = (counts[target.i] ?? 0) + 1;
    }
    if (total >= weights.length) {
      for (let i = 0; i < counts.length; i++) {
        if ((counts[i] ?? 0) > 0) continue;
        let biggest = 0;
        for (let j = 1; j < counts.length; j++) if ((counts[j] ?? 0) >= (counts[biggest] ?? 0)) biggest = j;
        counts[biggest] = (counts[biggest] ?? 0) - 1;
        counts[i] = 1;
      }
    }
    return counts;
  }

  /**
   * Orders the sessions so a topic never repeats back to back unless nothing else is left.
   * Ties go to the topic listed first.
   * @param {number[]} counts @returns {number[]}
   */
  function sequence(counts) {
    const remaining = [...counts];
    const total = remaining.reduce((a, b) => a + b, 0);
    /** @type {number[]} */
    const out = [];
    let previous = -1;
    for (let n = 0; n < total; n++) {
      let best = -1;
      const othersLeft = remaining.some((r, j) => j !== previous && r > 0);
      for (let i = 0; i < remaining.length; i++) {
        const left = remaining[i] ?? 0;
        if (left === 0 || (i === previous && othersLeft)) continue;
        const bestLeft = best === -1 ? -1 : (remaining[best] ?? 0);
        if (best === -1 || left > bestLeft) best = i;
      }
      out.push(best);
      remaining[best] = (remaining[best] ?? 0) - 1;
      previous = best;
    }
    return out;
  }

  /** @param {number} n @param {string} one @param {string} many @returns {string} */
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /**
   * @param {Constraints} constraints
   * @param {number} variation
   * @param {Date} now
   * @returns {Plan}
   */
  function buildPlan(constraints, variation, now) {
    const sessionMinutes = constraints.sessionMinutes in SESSION_SHAPES ? constraints.sessionMinutes : 60;
    const shape = SESSION_SHAPES[sessionMinutes] ?? SESSION_SHAPES[60] ?? [];
    const startMinutes = toMinutes(constraints.startTime);
    const today = toIso(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();

    /** @param {Date} weekStart @returns {{ date: string, weekday: number }[]} study slots still ahead */
    const slotsIn = (weekStart) => {
      /** @type {{ date: string, weekday: number }[]} */
      const slots = [];
      for (let i = 0; i < 7; i++) {
        const date = toIso(addDays(weekStart, i));
        const weekday = i + 1;
        if (!constraints.days.includes(weekday)) continue;
        if (date < today) continue;
        if (date === today && nowMinutes >= startMinutes) continue;
        slots.push({ date, weekday });
      }
      return slots;
    };

    let weekStart = mondayOf(now);
    let slots = slotsIn(weekStart);
    if (slots.length === 0) {
      weekStart = addDays(weekStart, 7);
      slots = slotsIn(weekStart);
    }

    // "Regenerate" rotates which equally weak topic is served first, so the week comes out different.
    const shift = ((variation % TOPICS.length) + TOPICS.length) % TOPICS.length;
    const topics = [...TOPICS.slice(shift), ...TOPICS.slice(0, shift)];
    const scores = subjectScores();
    const planned_subjects = [...new Set(TOPICS.map((t) => t.subject))];
    const ranked = [...planned_subjects].sort((a, b) => (scores[a] ?? 70) - (scores[b] ?? 70));
    const weakestSubject = ranked[0] ?? 'Calculus';
    const strongestSubject = ranked[ranked.length - 1] ?? 'Algebra';
    const weights = topics.map((t) => Math.max(5, 100 - (scores[t.subject] ?? 70)));
    const counts = allocate(slots.length, weights);
    const order = sequence(counts);

    /** @type {Map<string, Session>} */
    const byDate = new Map();
    slots.forEach((slot, index) => {
      const topic = topics[order[index] ?? 0] ?? topics[0];
      if (!topic) return;
      const weakest = topic.subject === weakestSubject;
      byDate.set(slot.date, {
        id: `s-${slot.date}`,
        start: fromMinutes(startMinutes),
        end: fromMinutes(startMinutes + sessionMinutes),
        topic: topic.name,
        subject: topic.subject,
        priority: weakest ? 'high' : 'normal',
        tasks: shape.map((task) => ({ ...task })),
        done: false,
      });
    });

    /** @type {Day[]} */
    const days = DAY_NAMES.map((label, i) => {
      const date = toIso(addDays(weekStart, i));
      const session = byDate.get(date);
      return { date, label, sessions: session ? [session] : [] };
    });

    const planned = days.flatMap((d) => d.sessions);
    const weakSessions = planned.filter((s) => s.priority === 'high').length;
    const revision = shape.find((t) => t.kind === 'revision')?.minutes ?? 0;
    const backToBack = planned.some((s, i) => i > 0 && planned[i - 1]?.topic === s.topic);
    const restDays = days.filter((d) => d.sessions.length === 0).length;
    const strongSessions = planned.length - weakSessions;

    /** @type {string[]} */
    const reasons = [];
    reasons.push(`${weakestSubject} is your weakest subject (${scores[weakestSubject] ?? 0}%), so it gets ${weakSessions} of your ${plural(planned.length, 'session', 'sessions')}.`);
    if (strongSessions > 0) reasons.push(`${strongestSubject} is your strongest (${scores[strongestSubject] ?? 0}%), so ${plural(strongSessions, 'session keeps', 'sessions keep')} it sharp without taking time from ${weakestSubject}.`);
    reasons.push(`Each session ends with ${revision} minutes of revision. Reviewing on the same day is what makes a topic stick.`);
    if (!backToBack && planned.length > 1) reasons.push('No topic appears on two days in a row, so you get a day to forget a little and recall it harder.');
    if (restDays > 0) reasons.push(`${plural(restDays, 'day is', 'days are')} left free for rest or catching up.`);

    const summary = planned.length === 0
      ? 'There are no study days left in this week for the times you picked.'
      : `${plural(planned.length, 'session', 'sessions')} of ${sessionMinutes} minutes, starting at ${constraints.startTime}.`;

    const idBytes = new Uint8Array(8);
    window.crypto.getRandomValues(idBytes);
    return {
      id: Array.from(idBytes, (b) => b.toString(16).padStart(2, '0')).join(''),
      weekStart: toIso(weekStart),
      generatedAt: now.toISOString(),
      summary,
      reasons,
      constraints: { days: [...constraints.days], startTime: constraints.startTime, sessionMinutes },
      days,
    };
  }

  /* ======================================================================
     "Server" storage: the demo keeps the student's plan in this tab
     ====================================================================== */

  /** @returns {string} */
  function userId() {
    try {
      const raw = JSON.parse(window.sessionStorage.getItem(SESSION_KEY) ?? 'null');
      if (typeof raw === 'object' && raw !== null && typeof raw.id === 'string') return raw.id;
    } catch {
      /* no readable session */
    }
    return '';
  }

  /** @returns {Plan | null} */
  function load() {
    try {
      const raw = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? 'null');
      if (typeof raw === 'object' && raw !== null && raw.user === userId() && typeof raw.plan === 'object' && raw.plan !== null) {
        return /** @type {Plan} */ (raw.plan);
      }
    } catch {
      /* corrupt or blocked storage: behave as if no plan exists */
    }
    return null;
  }

  /** @param {Plan} plan */
  function save(plan) {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ user: userId(), plan }));
    } catch {
      /* storage unavailable: the plan lives until the page closes */
    }
  }

  /** @returns {Promise<Plan | null>} */
  async function current() {
    await sleep(450);
    const plan = load();
    if (!plan) return null;
    // A plan for a week that has already finished is history, not a plan.
    return plan.weekStart >= toIso(mondayOf(new Date())) ? plan : null;
  }

  /** @param {Constraints} constraints @param {number} variation @returns {Promise<Plan>} */
  async function generate(constraints, variation) {
    await sleep(1700);
    const plan = buildPlan(constraints, variation, new Date());
    save(plan);
    return plan;
  }

  /** @param {string} sessionId @param {boolean} done @returns {Promise<void>} */
  async function setDone(sessionId, done) {
    await sleep(200);
    const plan = load();
    const session = plan?.days.flatMap((d) => d.sessions).find((s) => s.id === sessionId);
    if (!plan || !session) throw new Error('Unknown session');
    session.done = done;
    save(plan);
  }

  Reflect.set(window, 'M3PlannerMock', { current, generate, setDone });
})();
