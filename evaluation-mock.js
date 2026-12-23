// @ts-check
/**
 * M3taLearn — demo evaluation "server" (quiz bank + adaptive evaluator).
 *
 * DEMO-ONLY CODE. When useMock is false in config.js, delete the <script> tag for this file from
 * dashboard.html, planner.html and quiz.html: the real thing lives behind your API (see quiz.js).
 *
 * Why this is a "server": a student's confidence must never be computed or edited in the browser, or
 * anyone could give themselves 100%. In the demo this file plays the server's part. The pages only send
 * answers and show what comes back.
 *
 * How the evaluation works (the real service should keep the same rules, or improve on them):
 *   - A quiz starts at medium difficulty and adapts: a correct answer makes the next question harder,
 *     a miss makes it easier.
 *   - Every answer is compared with what the student's current confidence predicted. Beating the
 *     prediction raises confidence, missing it lowers it. Hard questions weigh more.
 *   - A correct answer on a medium or hard question in under 1.5 seconds counts for half: it is almost
 *     certainly a guess.
 *   - One quiz moves confidence by at most 12 points, so a single bad day can't undo real progress.
 *   - The subject's average blends in the quiz result (75% old, 25% new).
 *
 * Exposes `window.M3EvalMock`:
 *   snapshot()                              → { confidence, subjects }       (sync; the dashboard and planner read it)
 *   overview()                              → Promise<{ confidence, topics }>
 *   start(topicId)                          → Promise<{ quizId, total, question }>
 *   answer(quizId, questionId, optionId, ms)→ Promise<{ correct, correctOptionId, explanation, next, result }>
 *   inspectBank()                           → the raw question bank (tests only)
 */
(() => {
  'use strict';

  /**
   * @typedef {'chain-rule' | 'integration' | 'differential-equations' | 'matrices'} TopicId
   * @typedef {1 | 2 | 3} Difficulty
   * @typedef {{ id: TopicId, name: string, subject: string }} Topic
   * @typedef {{ id: string, topic: TopicId, d: Difficulty, prompt: string, options: [string, string, string, string], explain: string }} BankQuestion
   * @typedef {{ id: string, number: number, difficulty: Difficulty, prompt: string, options: { id: string, text: string }[] }} QuestionOut
   * @typedef {{ qid: string, d: Difficulty, correct: boolean, ms: number, chosen: number }} Answered
   * @typedef {{ id: string, topicId: TopicId, d: Difficulty, asked: string[], answers: Answered[], current: { qid: string, order: number[] } | null }} QuizSession
   * @typedef {{ at: string, topic: string, subject: string, correct: number, total: number, before: number, after: number }} HistoryEntry
   * @typedef {{ user: string, confidence: number, lastDelta: number, deltaLabel: string, subjects: { name: string, score: number }[], history: HistoryEntry[], quiz: QuizSession | null }} Store
   */

  const STORAGE_KEY = 'm3ta.eval.mock.v1';
  const SESSION_KEY = 'm3ta.mock.session';
  const QUIZ_LENGTH = 5;
  const GUESS_MS = 1500;
  const MAX_SWING = 12;
  const LABELS = 'abcd';

  /** @type {readonly Topic[]} */
  const TOPICS = Object.freeze([
    { id: 'chain-rule', name: 'Chain Rule', subject: 'Calculus' },
    { id: 'integration', name: 'Integration', subject: 'Calculus' },
    { id: 'differential-equations', name: 'Differential Equations', subject: 'Calculus' },
    { id: 'matrices', name: 'Matrices', subject: 'Algebra' },
  ]);

  const R = String.raw;

  /** The correct answer is always options[0]; the server shuffles before sending. @type {readonly BankQuestion[]} */
  const BANK = Object.freeze([
    /* ---------------- Chain Rule ---------------- */
    { id: 'cr-1a', topic: 'chain-rule', d: 1, prompt: R`Differentiate $y = (x + 2)^3$.`,
      options: [R`$3(x + 2)^2$`, R`$(x + 2)^2$`, R`$3(x + 2)$`, R`$3x^2$`],
      explain: R`The outside is $u^3$, with derivative $3u^2$. The inside $x + 2$ has derivative $1$, so the answer is $3(x + 2)^2 \cdot 1$.` },
    { id: 'cr-1b', topic: 'chain-rule', d: 1, prompt: R`Differentiate $y = (5x)^2$.`,
      options: [R`$50x$`, R`$10x$`, R`$25x$`, R`$10x^2$`],
      explain: R`The outside $u^2$ gives $2u = 10x$. The inside $5x$ has derivative $5$. Multiply: $10x \cdot 5 = 50x$.` },
    { id: 'cr-2a', topic: 'chain-rule', d: 2, prompt: R`Differentiate $y = \sin(3x)$.`,
      options: [R`$3\cos(3x)$`, R`$\cos(3x)$`, R`$-3\cos(3x)$`, R`$3\sin(3x)$`],
      explain: R`The outside $\sin$ becomes $\cos$, keeping $3x$ inside. The inside has derivative $3$. So $\cos(3x) \cdot 3$.` },
    { id: 'cr-2b', topic: 'chain-rule', d: 2, prompt: R`Differentiate $y = (2x^2 + 1)^4$.`,
      options: [R`$16x(2x^2 + 1)^3$`, R`$4(2x^2 + 1)^3$`, R`$8x(2x^2 + 1)^3$`, R`$16x(2x^2 + 1)^4$`],
      explain: R`The outside $u^4$ gives $4u^3$. The inside $2x^2 + 1$ has derivative $4x$. Multiply: $4(2x^2 + 1)^3 \cdot 4x = 16x(2x^2 + 1)^3$.` },
    { id: 'cr-3a', topic: 'chain-rule', d: 3, prompt: R`What is the derivative of $y = \sqrt{x^2 + 9}$ at $x = 4$?`,
      options: [R`$\frac{4}{5}$`, R`$\frac{8}{5}$`, R`$\frac{4}{25}$`, R`$\frac{2}{5}$`],
      explain: R`Write $y = (x^2 + 9)^{1/2}$. Then $y' = \frac{1}{2}(x^2 + 9)^{-1/2} \cdot 2x = \frac{x}{\sqrt{x^2 + 9}}$. At $x = 4$ that is $\frac{4}{5}$.` },
    { id: 'cr-3b', topic: 'chain-rule', d: 3, prompt: R`Differentiate $y = e^{\sin x}$.`,
      options: [R`$e^{\sin x}\cos x$`, R`$e^{\sin x}$`, R`$e^{\cos x}\cos x$`, R`$e^{\sin x}\sin x$`],
      explain: R`The outside $e^u$ stays $e^u$. The inside $\sin x$ has derivative $\cos x$. So $e^{\sin x} \cdot \cos x$.` },

    /* ---------------- Integration ---------------- */
    { id: 'in-1a', topic: 'integration', d: 1, prompt: R`Find $\int 3x^2\,dx$.`,
      options: [R`$x^3 + C$`, R`$6x + C$`, R`$3x^3 + C$`, R`$\frac{x^3}{3} + C$`],
      explain: R`Raise the power by one and divide by it: $\frac{3x^3}{3} = x^3$. Differentiating $x^3$ gives back $3x^2$.` },
    { id: 'in-1b', topic: 'integration', d: 1, prompt: R`Find $\int (2x + 1)\,dx$.`,
      options: [R`$x^2 + x + C$`, R`$2x^2 + x + C$`, R`$x^2 + C$`, R`$2 + C$`],
      explain: R`Integrate each term: $\int 2x\,dx = x^2$ and $\int 1\,dx = x$.` },
    { id: 'in-2a', topic: 'integration', d: 2, prompt: R`Find the definite integral of $x$ from $0$ to $2$.`,
      options: [R`$2$`, R`$4$`, R`$1$`, R`$\frac{1}{2}$`],
      explain: R`An antiderivative is $\frac{x^2}{2}$. At $2$ it is $2$, at $0$ it is $0$, so the area is $2$.` },
    { id: 'in-2b', topic: 'integration', d: 2, prompt: R`Find $\int \cos x\,dx$.`,
      options: [R`$\sin x + C$`, R`$-\sin x + C$`, R`$\cos x + C$`, R`$-\cos x + C$`],
      explain: R`The derivative of $\sin x$ is $\cos x$, so $\sin x$ is the antiderivative.` },
    { id: 'in-3a', topic: 'integration', d: 3, prompt: R`Find the definite integral of $3x^2 + 2x$ from $0$ to $1$.`,
      options: [R`$2$`, R`$3$`, R`$5$`, R`$1$`],
      explain: R`An antiderivative is $x^3 + x^2$. At $1$ it is $2$, at $0$ it is $0$, so the answer is $2$.` },
    { id: 'in-3b', topic: 'integration', d: 3, prompt: R`Find $\int 2x\,e^{x^2}\,dx$.`,
      options: [R`$e^{x^2} + C$`, R`$2e^{x^2} + C$`, R`$x^2 e^{x^2} + C$`, R`$\frac{e^{x^2}}{2} + C$`],
      explain: R`Let $u = x^2$, so $du = 2x\,dx$. The integral becomes $\int e^u\,du = e^u + C = e^{x^2} + C$.` },

    /* ---------------- Differential Equations ---------------- */
    { id: 'de-1a', topic: 'differential-equations', d: 1, prompt: R`Solve $\frac{dy}{dx} = 3$ with $y(0) = 1$.`,
      options: [R`$y = 3x + 1$`, R`$y = 3x$`, R`$y = x + 3$`, R`$y = 3x - 1$`],
      explain: R`Integrate: $y = 3x + C$. At $x = 0$, $y = 1$, so $C = 1$.` },
    { id: 'de-1b', topic: 'differential-equations', d: 1, prompt: R`What is the general solution of $\frac{dy}{dx} = 2x$?`,
      options: [R`$y = x^2 + C$`, R`$y = 2x^2 + C$`, R`$y = 2 + C$`, R`$y = x + C$`],
      explain: R`Integrate both sides: $\int 2x\,dx = x^2$, plus the constant $C$.` },
    { id: 'de-2a', topic: 'differential-equations', d: 2, prompt: R`Solve $\frac{dy}{dx} = y$ with $y(0) = 2$.`,
      options: [R`$y = 2e^x$`, R`$y = e^{2x}$`, R`$y = 2 + e^x$`, R`$y = e^x + 1$`],
      explain: R`A function equal to its own derivative is $Ce^x$. At $x = 0$, $Ce^0 = C = 2$, so $y = 2e^x$.` },
    { id: 'de-2b', topic: 'differential-equations', d: 2, prompt: R`What is the general solution of $\frac{dy}{dx} = -2y$?`,
      options: [R`$y = Ce^{-2x}$`, R`$y = Ce^{2x}$`, R`$y = -2x + C$`, R`$y = Cx^{-2}$`],
      explain: R`The rate is proportional to $y$ with constant $-2$, so $y = Ce^{-2x}$. Check: its derivative is $-2Ce^{-2x} = -2y$.` },
    { id: 'de-3a', topic: 'differential-equations', d: 3, prompt: R`Solve $\frac{dy}{dx} = \frac{x}{y}$ with $y(0) = 3$ and $y > 0$.`,
      options: [R`$y = \sqrt{x^2 + 9}$`, R`$y = x + 3$`, R`$y = \sqrt{x^2 + 3}$`, R`$y = \sqrt{x^2 - 9}$`],
      explain: R`Separate: $y\,dy = x\,dx$. Integrate: $\frac{y^2}{2} = \frac{x^2}{2} + C$, so $y^2 = x^2 + C'$. At $x = 0$, $y^2 = 9$, so $y = \sqrt{x^2 + 9}$.` },
    { id: 'de-3b', topic: 'differential-equations', d: 3, prompt: R`Which function satisfies $y'' + y = 0$?`,
      options: [R`$y = \sin x$`, R`$y = e^x$`, R`$y = x^2$`, R`$y = e^{-x}$`],
      explain: R`For $y = \sin x$, $y'' = -\sin x$, so $y'' + y = 0$. For $e^x$ the sum is $2e^x$, and for $x^2$ it is $2 + x^2$.` },

    /* ---------------- Matrices ---------------- */
    { id: 'mx-1a', topic: 'matrices', d: 1, prompt: R`Find the determinant of $\begin{pmatrix}2&1\\3&4\end{pmatrix}$.`,
      options: [R`$5$`, R`$11$`, R`$-5$`, R`$10$`],
      explain: R`For a 2 by 2 matrix the determinant is $ad - bc = 2 \cdot 4 - 1 \cdot 3 = 5$.` },
    { id: 'mx-1b', topic: 'matrices', d: 1, prompt: R`The trace of a square matrix is the sum of its diagonal. What is the trace of $\begin{pmatrix}3&1\\5&7\end{pmatrix}$?`,
      options: [R`$10$`, R`$8$`, R`$21$`, R`$12$`],
      explain: R`The diagonal entries are $3$ and $7$, and $3 + 7 = 10$.` },
    { id: 'mx-2a', topic: 'matrices', d: 2, prompt: R`Find the determinant of $\begin{pmatrix}3&2\\1&5\end{pmatrix}$.`,
      options: [R`$13$`, R`$17$`, R`$15$`, R`$7$`],
      explain: R`$ad - bc = 3 \cdot 5 - 2 \cdot 1 = 15 - 2 = 13$.` },
    { id: 'mx-2b', topic: 'matrices', d: 2, prompt: R`Multiply $\begin{pmatrix}1&2\\0&1\end{pmatrix}$ by the column $\begin{pmatrix}3\\4\end{pmatrix}$. What is the result, top entry first?`,
      options: ['(11, 4)', '(3, 8)', '(7, 4)', '(11, 5)'],
      explain: R`Top entry: $1 \cdot 3 + 2 \cdot 4 = 11$. Bottom entry: $0 \cdot 3 + 1 \cdot 4 = 4$.` },
    { id: 'mx-3a', topic: 'matrices', d: 3, prompt: R`For which value of $k$ is $\begin{pmatrix}2&k\\1&3\end{pmatrix}$ not invertible?`,
      options: [R`$6$`, R`$3$`, R`$2$`, R`$-6$`],
      explain: R`A matrix has no inverse when its determinant is $0$. Here $2 \cdot 3 - k \cdot 1 = 6 - k$, which is $0$ when $k = 6$.` },
    { id: 'mx-3b', topic: 'matrices', d: 3, prompt: R`$A$ is a 2 by 2 matrix with $\det A = 4$. What is $\det(3A)$?`,
      options: [R`$36$`, R`$12$`, R`$108$`, R`$24$`],
      explain: R`Multiplying a 2 by 2 matrix by $3$ multiplies each of the two rows by $3$, so the determinant is multiplied by $3^2 = 9$. That gives $9 \cdot 4 = 36$.` },
  ]);

  /* ======================================================================
     Small helpers
     ====================================================================== */

  /** @param {number} ms @returns {Promise<void>} */
  const sleep = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  /** @param {number} n @param {number} lo @param {number} hi @returns {number} */
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

  /** @param {number} n @param {string} one @param {string} many @returns {string} */
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /** Uniform random integer in [0, n). @param {number} n @returns {number} */
  function randomInt(n) {
    const buffer = new Uint32Array(1);
    window.crypto.getRandomValues(buffer);
    return (buffer[0] ?? 0) % n;
  }

  /** @template T @param {T[]} items @returns {T[]} */
  function shuffled(items) {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      const a = copy[i];
      const b = copy[j];
      if (a !== undefined && b !== undefined) {
        copy[i] = b;
        copy[j] = a;
      }
    }
    return copy;
  }

  /** @param {string} id @returns {BankQuestion} */
  function bankQuestion(id) {
    const found = BANK.find((q) => q.id === id);
    if (!found) throw new Error('Unknown question');
    return found;
  }

  /** @param {string} id @returns {Topic} */
  function topicById(id) {
    const found = TOPICS.find((t) => t.id === id);
    if (!found) throw new Error('Unknown topic');
    return found;
  }

  /* ======================================================================
     Storage (the demo keeps the student's evaluation state in this tab)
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

  /** @returns {Store} */
  function freshStore() {
    return {
      user: userId(),
      confidence: 82,
      lastDelta: 6,
      deltaLabel: 'since last week',
      subjects: [
        { name: 'Algebra', score: 92 },
        { name: 'Calculus', score: 66 },
        { name: 'Statistics', score: 74 },
        { name: 'Geometry', score: 88 },
      ],
      history: [],
      quiz: null,
    };
  }

  /** @returns {Store} */
  function load() {
    try {
      const raw = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? 'null');
      if (typeof raw === 'object' && raw !== null && raw.user === userId() && typeof raw.confidence === 'number' && Array.isArray(raw.subjects) && Array.isArray(raw.history)) {
        return /** @type {Store} */ (raw);
      }
    } catch {
      /* corrupt or blocked storage: start from the baseline */
    }
    return freshStore();
  }

  /** @param {Store} store */
  function save(store) {
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      /* storage unavailable: the numbers last until the page closes */
    }
  }

  /* ======================================================================
     Adaptive quiz
     ====================================================================== */

  /**
   * The unused question closest to the wanted difficulty (random among equals).
   * @param {TopicId} topicId @param {Difficulty} wanted @param {string[]} asked @returns {BankQuestion}
   */
  function pick(topicId, wanted, asked) {
    const pool = BANK.filter((q) => q.topic === topicId && !asked.includes(q.id));
    if (pool.length === 0) throw new Error('Out of questions');
    const nearest = Math.min(...pool.map((q) => Math.abs(q.d - wanted)));
    const choices = pool.filter((q) => Math.abs(q.d - wanted) === nearest);
    const chosen = choices[randomInt(choices.length)];
    if (!chosen) throw new Error('Out of questions');
    return chosen;
  }

  /** Puts the next question in front of the student: picks it and shuffles its options. @param {QuizSession} quiz @returns {QuestionOut} */
  function present(quiz) {
    const q = pick(quiz.topicId, quiz.d, quiz.asked);
    quiz.asked.push(q.id);
    const order = shuffled([0, 1, 2, 3]);
    quiz.current = { qid: q.id, order };
    return {
      id: q.id,
      number: quiz.answers.length + 1,
      difficulty: q.d,
      prompt: q.prompt,
      options: order.map((original, i) => ({ id: LABELS.charAt(i), text: q.options[/** @type {0 | 1 | 2 | 3} */ (original)] })),
    };
  }

  /* ======================================================================
     The evaluator
     ====================================================================== */

  /**
   * @param {Store} store @param {QuizSession} quiz
   * @returns {{ confidence: { before: number, after: number }, subject: { name: string, before: number, after: number }, reasons: string[] }}
   */
  function evaluate(store, quiz) {
    const topic = topicById(quiz.topicId);
    const before = store.confidence;
    let delta = 0;
    let guessed = 0;
    for (const a of quiz.answers) {
      const expected = clamp(0.3 + 0.6 * (before / 100) - 0.18 * (a.d - 2), 0.1, 0.95);
      const isGuess = a.correct && a.d >= 2 && a.ms < GUESS_MS;
      if (isGuess) guessed += 1;
      const credit = a.correct ? (isGuess ? 0.5 : 1) : 0;
      delta += 3.2 * (credit - expected) * (0.8 + 0.2 * a.d);
    }
    const capped = Math.abs(delta) > MAX_SWING;
    const after = clamp(Math.round(before + clamp(delta, -MAX_SWING, MAX_SWING)), 5, 98);

    const total = quiz.answers.length;
    const right = quiz.answers.filter((a) => a.correct).length;
    const hardRight = quiz.answers.filter((a) => a.correct && a.d === 3).length;
    const easyMisses = quiz.answers.filter((a) => !a.correct && a.d === 1).length;
    const weightedRight = quiz.answers.reduce((sum, a) => sum + (a.correct ? a.d : 0), 0);
    const weightedTotal = quiz.answers.reduce((sum, a) => sum + a.d, 0);
    const quizPercent = weightedTotal === 0 ? 0 : (weightedRight / weightedTotal) * 100;

    const subjectRow = store.subjects.find((s) => s.name === topic.subject);
    const subjectBefore = subjectRow ? subjectRow.score : 70;
    const subjectAfter = clamp(Math.round(subjectBefore * 0.75 + quizPercent * 0.25), 0, 100);

    /** @type {string[]} */
    const reasons = [];
    reasons.push(`You answered ${right} of ${total} correctly${hardRight > 0 ? `, including ${plural(hardRight, 'hard question', 'hard questions')}` : ''}.`);
    if (after > before) reasons.push(`That beat what ${before}% confidence predicted, and hard questions count for more, so confidence goes up from ${before}% to ${after}%.`);
    else if (after < before) reasons.push(`That fell short of what ${before}% confidence predicted, so confidence goes down from ${before}% to ${after}%.${easyMisses > 0 ? ` Misses on easier questions weigh the most.` : ''}`);
    else reasons.push(`That matched what ${before}% confidence predicted, so it stays at ${before}%.`);
    if (guessed > 0) reasons.push(`${plural(guessed, 'correct answer was', 'correct answers were')} given in under 1.5 seconds on harder questions, so ${guessed === 1 ? 'it' : 'they'} counted for half. Take a moment to work each one through.`);
    if (capped) reasons.push(`One quiz can move confidence by at most ${MAX_SWING} points, so a single day can't undo your progress.`);
    reasons.push(`Your ${topic.subject} average moves from ${subjectBefore}% to ${subjectAfter}%.`);

    store.confidence = after;
    store.lastDelta = after - before;
    store.deltaLabel = 'after your last quiz';
    if (subjectRow) subjectRow.score = subjectAfter;
    else store.subjects.push({ name: topic.subject, score: subjectAfter });
    store.history.push({ at: new Date().toISOString(), topic: topic.name, subject: topic.subject, correct: right, total, before, after });
    if (store.history.length > 20) store.history.splice(0, store.history.length - 20);

    return { confidence: { before, after }, subject: { name: topic.subject, before: subjectBefore, after: subjectAfter }, reasons };
  }

  /* ======================================================================
     Public API
     ====================================================================== */

  function snapshot() {
    const store = load();
    return {
      confidence: { percent: store.confidence, delta: store.lastDelta, deltaLabel: store.deltaLabel },
      subjects: store.subjects.map((s) => ({ name: s.name, score: s.score })),
    };
  }

  async function overview() {
    await sleep(450);
    const store = load();
    return {
      confidence: { percent: store.confidence, delta: store.lastDelta, deltaLabel: store.deltaLabel },
      topics: TOPICS.map((t) => ({ id: t.id, name: t.name, subject: t.subject, subjectScore: store.subjects.find((s) => s.name === t.subject)?.score ?? 70 })),
    };
  }

  /** @param {string} topicId */
  async function start(topicId) {
    await sleep(500);
    const topic = TOPICS.find((t) => t.id === topicId);
    if (!topic) throw new Error('Unknown topic');
    const store = load();
    const idBytes = new Uint8Array(8);
    window.crypto.getRandomValues(idBytes);
    /** @type {QuizSession} */
    const quiz = { id: Array.from(idBytes, (b) => b.toString(16).padStart(2, '0')).join(''), topicId: topic.id, d: 2, asked: [], answers: [], current: null };
    const question = present(quiz);
    store.quiz = quiz;
    save(store);
    return { quizId: quiz.id, total: QUIZ_LENGTH, question };
  }

  /**
   * @param {string} quizId @param {string} questionId @param {string} optionId @param {number} ms
   */
  async function answer(quizId, questionId, optionId, ms) {
    await sleep(350);
    const store = load();
    const quiz = store.quiz;
    if (!quiz || quiz.id !== quizId || !quiz.current || quiz.current.qid !== questionId) throw new Error('No such question');
    const shown = LABELS.indexOf(optionId);
    if (optionId.length !== 1 || shown < 0) throw new Error('No such option');
    const q = bankQuestion(questionId);
    const chosen = quiz.current.order[shown] ?? -1;
    const correct = chosen === 0;
    const correctOptionId = LABELS.charAt(quiz.current.order.indexOf(0));
    quiz.answers.push({ qid: q.id, d: q.d, correct, ms: clamp(Math.round(Number.isFinite(ms) ? ms : 0), 0, 600000), chosen });
    quiz.current = null;

    if (quiz.answers.length < QUIZ_LENGTH) {
      quiz.d = /** @type {Difficulty} */ (correct ? Math.min(3, q.d + 1) : Math.max(1, q.d - 1));
      const next = present(quiz);
      save(store);
      return { correct, correctOptionId, explanation: q.explain, next, result: null };
    }

    const evaluation = evaluate(store, quiz);
    const review = quiz.answers.map((a) => {
      const bq = bankQuestion(a.qid);
      return {
        prompt: bq.prompt,
        difficulty: a.d,
        correct: a.correct,
        yourAnswer: bq.options[/** @type {0 | 1 | 2 | 3} */ (Math.max(0, a.chosen))],
        correctAnswer: bq.options[0],
        explanation: bq.explain,
      };
    });
    const result = {
      correct: quiz.answers.filter((a) => a.correct).length,
      total: quiz.answers.length,
      topic: topicById(quiz.topicId).name,
      review,
      evaluation,
    };
    store.quiz = null;
    save(store);
    return { correct, correctOptionId, explanation: q.explain, next: null, result };
  }

  /** Tests only: the raw bank, including answers. */
  function inspectBank() {
    return BANK.map((q) => ({ ...q, options: [...q.options] }));
  }

  Reflect.set(window, 'M3EvalMock', { snapshot, overview, start, answer, inspectBank });
})();
