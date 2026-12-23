// @ts-check
/**
 * M3taLearn — Quizzes with adaptive evaluation.
 *
 * The student picks a topic and answers five questions that get harder when they answer correctly and
 * easier when they don't. When the last answer is in, the SERVER evaluates the quiz and changes the
 * student's confidence automatically. This page only displays the outcome. There is no slider and no
 * client-side score, because anything the browser can set, a student can fake.
 *
 * Going live: set useMock to false in config.js and delete the evaluation-mock.js script tag from
 * quiz.html (and dashboard.html, planner.html). The contract is documented above `request`:
 *   GET  {apiBase}/quizzes/topics
 *   POST {apiBase}/quizzes                         { topicId }
 *   POST {apiBase}/quizzes/{quizId}/answer         { questionId, optionId, ms }
 *
 * Needs (loaded first): config.js, scene.js, shell.js, math.js. Demo only: evaluation-mock.js.
 */
(() => {
  'use strict';

  /* ======================================================================
     Types
     ====================================================================== */

  /**
   * @typedef {{ id: string, name: string, subject: string, subjectScore: number }} Topic
   * @typedef {{ percent: number, delta: number, deltaLabel: string }} ConfidenceNow
   * @typedef {{ confidence: ConfidenceNow, topics: Topic[] }} Overview
   * @typedef {1 | 2 | 3} Difficulty
   * @typedef {{ id: string, number: number, difficulty: Difficulty, prompt: string, options: { id: string, text: string }[] }} Question
   * @typedef {{ prompt: string, difficulty: Difficulty, correct: boolean, yourAnswer: string, correctAnswer: string, explanation: string }} ReviewItem
   * @typedef {{
   *   confidence: { before: number, after: number },
   *   subject: { name: string, before: number, after: number },
   *   reasons: string[]
   * }} Evaluation
   * @typedef {{ correct: number, total: number, topic: string, review: ReviewItem[], evaluation: Evaluation }} QuizResult
   * @typedef {{ correct: boolean, correctOptionId: string, explanation: string, next: Question | null, result: QuizResult | null }} AnswerOutcome
   * @typedef {{ quizId: string, total: number, question: Question }} QuizStart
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
   * @typedef {{ render: (tex: string, options?: { display?: boolean, alt?: string }) => HTMLElement, inline: (text: string) => DocumentFragment }} MathApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => unknown }} SceneApi
   * @typedef {{
   *   overview: () => Promise<unknown>,
   *   start: (topicId: string) => Promise<unknown>,
   *   answer: (quizId: string, questionId: string, optionId: string, ms: number) => Promise<unknown>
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
  const mathApi = /** @type {MathApi | undefined} */ (Reflect.get(window, 'M3Math'));
  if (!shared || !shell || !mathApi) throw new Error('config.js, shell.js and math.js must load before quiz.js');
  const Shell = shell;
  const MathView = mathApi;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const Mock = /** @type {MockApi | undefined} */ (Reflect.get(window, 'M3EvalMock'));
  const { h, icon } = Shell.dom;

  const CONFIG = Object.freeze({
    useMock: shared.useMock,
    apiBase: shared.apiBase,
    tutorUrl: shared.tutorUrl,
    requestTimeoutMs: shared.requestTimeoutMs,
  });

  const LEVELS = Object.freeze({ 1: 'Easy', 2: 'Medium', 3: 'Hard' });

  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  /** @param {string} selector @returns {HTMLFormElement} */
  function $form(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLFormElement)) throw new Error(`Not a form: ${selector}`);
    return node;
  }

  /** @param {string} selector @returns {HTMLAnchorElement} */
  function $link(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLAnchorElement)) throw new Error(`Not a link: ${selector}`);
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

  /** @param {unknown} v @param {string} what @param {number} max @returns {unknown[]} */
  function list(v, what, max) {
    if (!Array.isArray(v) || v.length > max) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @returns {boolean} */
  function bool(v, what) {
    if (typeof v !== 'boolean') throw new TypeError(what);
    return v;
  }

  /** @param {unknown} v @param {string} what @returns {Difficulty} */
  function difficulty(v, what) {
    const n = int(v, what, 1, 3);
    return n === 1 ? 1 : n === 2 ? 2 : 3;
  }

  /** @param {unknown} raw @returns {ConfidenceNow} */
  function parseConfidence(raw) {
    const r = rec(raw, 'confidence');
    const label = typeof r.deltaLabel === 'string' && r.deltaLabel.trim().length > 0 ? r.deltaLabel.slice(0, 40) : 'since last week';
    return { percent: int(r.percent, 'percent', 0, 100), delta: int(r.delta, 'delta', -100, 100), deltaLabel: label };
  }

  /** @param {unknown} raw @returns {Overview} */
  function parseOverview(raw) {
    const r = rec(raw, 'overview');
    const topics = list(r.topics, 'topics', 20).map((item) => {
      const t = rec(item, 'topic');
      return { id: str(t.id, 'id', 64), name: str(t.name, 'name', 60), subject: str(t.subject, 'subject', 60), subjectScore: int(t.subjectScore, 'subjectScore', 0, 100) };
    });
    if (topics.length === 0) throw new TypeError('topics');
    return { confidence: parseConfidence(r.confidence), topics };
  }

  /** @param {unknown} raw @returns {Question} */
  function parseQuestion(raw) {
    const r = rec(raw, 'question');
    const options = list(r.options, 'options', 6).map((item) => {
      const o = rec(item, 'option');
      return { id: str(o.id, 'id', 8), text: str(o.text, 'text', 200) };
    });
    if (options.length < 2 || new Set(options.map((o) => o.id)).size !== options.length) throw new TypeError('options');
    return { id: str(r.id, 'id', 64), number: int(r.number, 'number', 1, 50), difficulty: difficulty(r.difficulty, 'difficulty'), prompt: str(r.prompt, 'prompt', 600), options };
  }

  /** @param {unknown} raw @returns {QuizStart} */
  function parseStart(raw) {
    const r = rec(raw, 'quiz');
    return { quizId: str(r.quizId, 'quizId', 64), total: int(r.total, 'total', 1, 50), question: parseQuestion(r.question) };
  }

  /** @param {unknown} raw @returns {QuizResult} */
  function parseResult(raw) {
    const r = rec(raw, 'result');
    const ev = rec(r.evaluation, 'evaluation');
    const conf = rec(ev.confidence, 'evaluation.confidence');
    const subject = rec(ev.subject, 'evaluation.subject');
    const review = list(r.review, 'review', 50).map((item) => {
      const x = rec(item, 'review item');
      return {
        prompt: str(x.prompt, 'prompt', 600),
        difficulty: difficulty(x.difficulty, 'difficulty'),
        correct: bool(x.correct, 'correct'),
        yourAnswer: str(x.yourAnswer, 'yourAnswer', 200),
        correctAnswer: str(x.correctAnswer, 'correctAnswer', 200),
        explanation: str(x.explanation, 'explanation', 2000),
      };
    });
    return {
      correct: int(r.correct, 'correct', 0, 50),
      total: int(r.total, 'total', 1, 50),
      topic: str(r.topic, 'topic', 60),
      review,
      evaluation: {
        confidence: { before: int(conf.before, 'before', 0, 100), after: int(conf.after, 'after', 0, 100) },
        subject: { name: str(subject.name, 'name', 60), before: int(subject.before, 'before', 0, 100), after: int(subject.after, 'after', 0, 100) },
        reasons: list(ev.reasons, 'reasons', 8).map((reason) => str(reason, 'reason', 400)),
      },
    };
  }

  /** @param {unknown} raw @returns {AnswerOutcome} */
  function parseOutcome(raw) {
    const r = rec(raw, 'outcome');
    const next = r.next === null ? null : parseQuestion(r.next);
    const result = r.result === null ? null : parseResult(r.result);
    if ((next === null) === (result === null)) throw new TypeError('a quiz either continues or ends');
    return {
      correct: bool(r.correct, 'correct'),
      correctOptionId: str(r.correctOptionId, 'correctOptionId', 8),
      explanation: str(r.explanation, 'explanation', 2000),
      next,
      result,
    };
  }

  /* ======================================================================
     Transport
     ====================================================================== */

  /** @type {Record<ErrorCode, string>} */
  const ERROR_MESSAGES = {
    unauthorized: 'Your session ended. Sign in again to continue.',
    network: 'I couldn\'t reach the quiz service. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
    rate: 'You\'re going quickly. Wait a few seconds and try again.',
  };

  /** @param {ErrorCode} code @returns {{ ok: false, error: ApiError }} */
  function fail(code) {
    return { ok: false, error: { code, message: ERROR_MESSAGES[code] } };
  }

  /**
   * Real transport (JSON over HTTPS, cookie session, CSRF header on writes).
   *
   *   GET  {apiBase}/quizzes/topics
   *          200 → { confidence: { percent: 0-100, delta: int, deltaLabel?: "after your last quiz" },
   *                  topics: [{ id, name, subject, subjectScore: 0-100 }] }
   *   POST {apiBase}/quizzes   { "topicId": "<id>" }
   *          200 → { quizId, total, question: Question }
   *   POST {apiBase}/quizzes/{quizId}/answer   { "questionId", "optionId", "ms": <milliseconds spent on the question> }
   *          200 → { correct, correctOptionId, explanation, next: Question | null, result: QuizResult | null }
   *                Exactly one of next / result is non-null. The server decides the next question's difficulty and,
   *                after the last answer, evaluates the quiz and changes the student's confidence and subject
   *                averages. Question = { id, number, difficulty: 1|2|3, prompt, options: [{ id, text }] } (never the answer).
   *                QuizResult = { correct, total, topic, review: [{ prompt, difficulty, correct, yourAnswer, correctAnswer, explanation }],
   *                               evaluation: { confidence: { before, after }, subject: { name, before, after }, reasons: string[] } }
   *   401/403 not signed in · 429 slow down · other non-2xx → server error
   *
   * Text fields use the same light markup as the tutor: **bold**, `code`, $math$.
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
      if (!response.ok) return fail('server');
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

  /** @template T @param {Result<unknown>} result @param {(raw: unknown) => T} parse @returns {Result<T>} */
  function parsed(result, parse) {
    if (!result.ok) return result;
    try {
      return { ok: true, data: parse(result.data) };
    } catch {
      return fail('server');
    }
  }

  const QuizApi = {
    /** @returns {Promise<Result<Overview>>} */
    async overview() {
      if (CONFIG.useMock && !Mock) return fail('server');
      const raw = CONFIG.useMock && Mock ? await viaMock(() => Mock.overview()) : await request('GET', '/quizzes/topics');
      return parsed(raw, parseOverview);
    },
    /** @param {string} topicId @returns {Promise<Result<QuizStart>>} */
    async start(topicId) {
      if (CONFIG.useMock && !Mock) return fail('server');
      const raw = CONFIG.useMock && Mock ? await viaMock(() => Mock.start(topicId)) : await request('POST', '/quizzes', { topicId });
      return parsed(raw, parseStart);
    },
    /** @param {string} quizId @param {string} questionId @param {string} optionId @param {number} ms @returns {Promise<Result<AnswerOutcome>>} */
    async answer(quizId, questionId, optionId, ms) {
      if (CONFIG.useMock && !Mock) return fail('server');
      const raw = CONFIG.useMock && Mock
        ? await viaMock(() => Mock.answer(quizId, questionId, optionId, ms))
        : await request('POST', `/quizzes/${encodeURIComponent(quizId)}/answer`, { questionId, optionId, ms });
      return parsed(raw, parseOutcome);
    },
  };

  /* ======================================================================
     State
     ====================================================================== */

  /** @type {Overview | null} */
  let overview = null;
  /** @type {{ quizId: string, total: number, topic: Topic, question: Question, shownAt: number, pending: AnswerOutcome | null } | null} */
  let quiz = null;
  let busy = false;
  /** What "Try again" should redo. @type {'overview' | 'start' | 'answer'} */
  let failedAt = 'overview';

  /* ======================================================================
     Views
     ====================================================================== */

  const statusEl = $el('#status');
  const views = {
    loading: $el('#loading'),
    error: $el('#error'),
    hub: $form('#hub'),
    ask: $form('#ask'),
    results: $el('#results'),
  };

  /** @param {keyof typeof views} name */
  function show(name) {
    for (const [key, node] of Object.entries(views)) node.hidden = key !== name;
  }

  /** @param {string} message */
  function showError(message) {
    $el('#error-text').textContent = message;
    show('error');
  }

  /** Animates a whole-number readout. @param {HTMLElement} node @param {number} from @param {number} to @param {string} suffix */
  function countTo(node, from, to, suffix) {
    if (reducedMotion() || from === to) {
      node.textContent = `${to}${suffix}`;
      return;
    }
    const started = performance.now();
    const duration = 900;
    /** @param {number} now */
    const frame = (now) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = 1 - (1 - t) ** 3;
      node.textContent = `${Math.round(from + (to - from) * eased)}${suffix}`;
      if (t < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /** @param {number} delta @returns {string} */
  const signed = (delta) => (delta > 0 ? `+${delta}` : delta < 0 ? `−${Math.abs(delta)}` : '0');

  /* ----------------------------- Hub ----------------------------- */

  /** @param {string} wanted topic id or name from the URL @returns {Topic | undefined} */
  function topicFromUrl(wanted) {
    const key = wanted.trim().toLowerCase();
    return overview?.topics.find((t) => t.id.toLowerCase() === key || t.name.toLowerCase() === key);
  }

  function renderHub() {
    if (!overview) return;
    const data = overview;
    const wanted = new URL(window.location.href).searchParams.get('topic');
    const weakest = data.topics.reduce((low, t) => (t.subjectScore < low.subjectScore ? t : low), data.topics[0] ?? data.topics[0]);
    const initial = (wanted ? topicFromUrl(wanted) : undefined) ?? weakest;

    const topics = $el('#topics');
    topics.replaceChildren();
    for (const t of data.topics) {
      const label = h('label', 'topic');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'topic';
      input.value = t.id;
      input.checked = t.id === initial?.id;
      const body = h('span', 'topic__body');
      body.append(h('span', 'topic__name', t.name), h('span', 'topic__meta', `${t.subject} · average ${t.subjectScore}%`));
      if (t.id === weakest?.id) body.append(h('span', 'tag tag--focus', 'Weakest subject'));
      label.append(input, body);
      topics.append(label);
    }

    const conf = data.confidence;
    $el('#conf-now').textContent = String(conf.percent);
    $el('#conf-meter').style.setProperty('width', `${conf.percent}%`);
    const delta = $el('#conf-delta');
    delta.replaceChildren();
    if (conf.delta === 0) {
      delta.textContent = `No change ${conf.deltaLabel}`;
    } else {
      delta.append(h('span', conf.delta > 0 ? 'up' : 'down', `${signed(conf.delta)}%`), document.createTextNode(` ${conf.deltaLabel}`));
    }
    show('hub');
  }

  /** @returns {Topic | null} */
  function selectedTopic() {
    const checked = $el('#topics').querySelector('input:checked');
    if (!(checked instanceof HTMLInputElement)) return null;
    return overview?.topics.find((t) => t.id === checked.value) ?? null;
  }

  async function loadHub() {
    show('loading');
    statusEl.textContent = '';
    const result = await QuizApi.overview();
    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      failedAt = 'overview';
      showError(result.error.message);
      return;
    }
    overview = result.data;
    quiz = null;
    renderHub();
    $el('#quiz-title').focus({ preventScroll: true });
  }

  /** @param {Topic} topic */
  async function startQuiz(topic) {
    if (busy) return;
    busy = true;
    $button('#start').disabled = true;
    statusEl.textContent = 'Preparing your questions…';
    const result = await QuizApi.start(topic.id);
    busy = false;
    $button('#start').disabled = false;
    statusEl.textContent = '';
    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      failedAt = 'start';
      showError(result.error.message);
      return;
    }
    quiz = { quizId: result.data.quizId, total: result.data.total, topic, question: result.data.question, shownAt: performance.now(), pending: null };
    renderQuestion(result.data.question);
  }

  /* ----------------------------- Question ----------------------------- */

  const optionsEl = $el('#options');
  const checkBtn = $button('#check');
  const nextBtn = $button('#next');
  const feedbackEl = $el('#feedback');

  /** @param {Question} q */
  function renderQuestion(q) {
    if (!quiz) return;
    quiz.question = q;
    quiz.pending = null;
    quiz.shownAt = performance.now();

    $el('#ask-title').textContent = `Question ${q.number} of ${quiz.total}`;
    $el('#ask-level').textContent = LEVELS[q.difficulty];
    $el('#ask-level').dataset.level = String(q.difficulty);
    $el('#ask-progress').style.setProperty('width', `${Math.round(((q.number - 1) / quiz.total) * 100)}%`);
    $el('#ask-topic').textContent = `${quiz.topic.name} · ${quiz.topic.subject}`;
    $el('#ask-prompt').replaceChildren(MathView.inline(q.prompt));

    optionsEl.replaceChildren(optionsEl.querySelector('legend') ?? h('legend', 'sr-only', 'Choose one answer'));
    q.options.forEach((option, index) => {
      const label = h('label', 'option');
      label.dataset.id = option.id;
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'answer';
      input.value = option.id;
      input.addEventListener('change', () => {
        checkBtn.disabled = false;
      });
      const key = h('span', 'option__key', String(index + 1));
      key.setAttribute('aria-hidden', 'true');
      const text = h('span', 'option__text');
      text.append(MathView.inline(option.text));
      label.append(input, key, text);
      optionsEl.append(label);
    });

    feedbackEl.hidden = true;
    feedbackEl.replaceChildren();
    checkBtn.hidden = false;
    checkBtn.disabled = true;
    nextBtn.hidden = true;
    $el('.ask__keys').hidden = false;
    show('ask');
    $el('#ask-title').focus({ preventScroll: true });
  }

  /** @returns {string | null} */
  function chosenOptionId() {
    const checked = optionsEl.querySelector('input:checked');
    return checked instanceof HTMLInputElement ? checked.value : null;
  }

  /** @param {string} chosenId @param {AnswerOutcome} outcome */
  function revealAnswer(chosenId, outcome) {
    for (const label of optionsEl.querySelectorAll('label.option')) {
      if (!(label instanceof HTMLElement)) continue;
      const input = label.querySelector('input');
      if (input instanceof HTMLInputElement) input.disabled = true;
      const id = label.dataset.id;
      if (id === outcome.correctOptionId) {
        label.classList.add('option--correct');
        const badge = h('span', 'option__badge');
        badge.append(icon('i-check'), h('span', undefined, 'Correct answer'));
        label.append(badge);
      } else if (id === chosenId) {
        label.classList.add('option--wrong');
        const badge = h('span', 'option__badge');
        badge.append(icon('i-close'), h('span', undefined, 'Your answer'));
        label.append(badge);
      }
    }
    feedbackEl.hidden = false;
    feedbackEl.classList.toggle('feedback--ok', outcome.correct);
    feedbackEl.classList.toggle('feedback--no', !outcome.correct);
    const why = h('p', 'feedback__why');
    why.append(MathView.inline(outcome.explanation));
    feedbackEl.replaceChildren(h('p', 'feedback__verdict', outcome.correct ? 'Correct.' : 'Not quite.'), why);
    checkBtn.hidden = true;
    nextBtn.hidden = false;
    $el('.ask__keys').hidden = true;
    $el('#next-label').textContent = outcome.result ? 'See my results' : 'Next question';
    nextBtn.focus();
  }

  async function checkAnswer() {
    if (!quiz || busy) return;
    const chosen = chosenOptionId();
    if (!chosen) return;
    busy = true;
    checkBtn.disabled = true;
    const spent = Math.round(performance.now() - quiz.shownAt);
    const result = await QuizApi.answer(quiz.quizId, quiz.question.id, chosen, spent);
    busy = false;
    if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      checkBtn.disabled = false;
      failedAt = 'answer';
      Shell.toast(result.error.message);
      return;
    }
    quiz.pending = result.data;
    revealAnswer(chosen, result.data);
  }

  function goNext() {
    if (!quiz || !quiz.pending) return;
    const outcome = quiz.pending;
    if (outcome.next) renderQuestion(outcome.next);
    else if (outcome.result) renderResults(outcome.result);
  }

  /* ----------------------------- Results ----------------------------- */

  /** @param {QuizResult} r */
  function renderResults(r) {
    const { before, after } = r.evaluation.confidence;
    const delta = after - before;
    $el('#results-topic').textContent = r.topic;
    $el('#results-title').textContent = `You scored ${r.correct} of ${r.total}`;
    $el('#score-right').textContent = String(r.correct);
    $el('#score-total').textContent = String(r.total);

    const pill = $el('#evo-delta');
    pill.textContent = delta === 0 ? 'No change' : `${signed(delta)} points`;
    pill.dataset.trend = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
    $el('#evo-before').textContent = `${before}%`;
    countTo($el('#evo-after'), before, after, '%');
    $el('#track-before').style.setProperty('width', `${before}%`);
    $el('#track-after').style.setProperty('width', '0%');
    requestAnimationFrame(() => requestAnimationFrame(() => $el('#track-after').style.setProperty('width', `${after}%`)));

    const reasons = $el('#evo-reasons');
    reasons.replaceChildren();
    for (const reason of r.evaluation.reasons) {
      const li = h('li');
      li.append(icon('i-spark'), h('span', undefined, reason));
      reasons.append(li);
    }

    const review = $el('#review');
    review.replaceChildren();
    r.review.forEach((item, index) => {
      const details = document.createElement('details');
      details.className = item.correct ? 'rv rv--ok' : 'rv rv--no';
      const summary = document.createElement('summary');
      summary.append(icon(item.correct ? 'i-check' : 'i-close'), h('span', 'rv__label', `Question ${index + 1}: ${item.correct ? 'correct' : 'missed'}`), h('span', 'level', LEVELS[item.difficulty]));
      const body = h('div', 'rv__body');
      const prompt = h('p', 'rv__prompt');
      prompt.append(MathView.inline(item.prompt));
      const yours = h('p', 'rv__line');
      yours.append(h('span', 'rv__k', 'Your answer'), MathView.inline(item.yourAnswer));
      const right = h('p', 'rv__line');
      right.append(h('span', 'rv__k', 'Correct answer'), MathView.inline(item.correctAnswer));
      const why = h('p', 'rv__why');
      why.append(MathView.inline(item.explanation));
      body.append(prompt, yours, right, why);
      details.append(summary, body);
      review.append(details);
    });

    const tutor = $link('#to-tutor');
    const missed = r.correct < r.total;
    tutor.hidden = !missed;
    tutor.href = `${CONFIG.tutorUrl}?topic=${encodeURIComponent(r.topic)}`;
    $el('#to-tutor-label').textContent = `Review ${r.topic} with the AI Tutor`;

    show('results');
    $el('#results-title').focus({ preventScroll: false });
  }

  /* ======================================================================
     Wiring
     ====================================================================== */

  function initKeys() {
    document.addEventListener('keydown', (event) => {
      if (views.ask.hidden || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest('details')) return;
      const index = Number(event.key) - 1;
      if (!Number.isInteger(index) || index < 0 || index > 8) return;
      const input = optionsEl.querySelectorAll('input')[index];
      if (!(input instanceof HTMLInputElement) || input.disabled) return;
      input.checked = true;
      input.focus();
      checkBtn.disabled = false;
    });
  }

  async function start() {
    const user = await Shell.loadUser();
    if (!user.ok) {
      if (user.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      failedAt = 'overview';
      showError(user.error.message);
      return;
    }
    Shell.setUser(user.data.name);
    await loadHub();
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'quizzes' });

    $form('#hub').addEventListener('submit', (event) => {
      event.preventDefault();
      const topic = selectedTopic();
      if (topic) void startQuiz(topic);
    });
    $form('#ask').addEventListener('submit', (event) => {
      event.preventDefault();
      void checkAnswer();
    });
    nextBtn.addEventListener('click', goNext);
    $button('#again').addEventListener('click', () => void loadHub());
    $button('#retry').addEventListener('click', () => {
      if (failedAt === 'start') {
        const topic = selectedTopic();
        if (topic) {
          show('hub');
          void startQuiz(topic);
          return;
        }
      }
      void (overview ? loadHub() : start());
    });
    initKeys();
    document.body.classList.remove('is-booting');
    void start();
  }

  boot();
})();
