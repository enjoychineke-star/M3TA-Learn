// @ts-check
/**
 * M3taLearn — AI Tutor.
 *
 * A conversation where the tutor changes HOW it explains, not just what it says:
 *   "Explain Chain Rule"       → formula-first explanation
 *   "I don't understand."      → a different angle, then worked numbers, then a diagnosis
 *   "Explain like I'm five."   → plain words, a story, no jargon
 *
 * Replies are structured blocks (text, math, steps, callout), never HTML, and arrive as a
 * newline-delimited JSON stream so the answer builds up on screen. Every event, block and stored
 * message is validated before it touches the DOM. Formulas are drawn by math.js.
 *
 * Going live: set useMock to false in config.js and delete the tutor-mock.js script tag from
 * tutor.html. The contract is documented above `streamReal`:
 *   POST {apiBase}/tutor/messages  { conversationId, message }  →  application/x-ndjson
 *
 * Needs (loaded first): config.js, scene.js, shell.js, math.js. Demo only: tutor-mock.js.
 */
(() => {
  'use strict';

  /* ======================================================================
     Types
     ====================================================================== */

  /**
   * @typedef {{ type: 'text', text: string }} TextBlock
   * @typedef {{ type: 'math', tex: string, alt?: string }} MathBlock
   * @typedef {{ type: 'steps', title: string, items: string[] }} StepsBlock
   * @typedef {{ type: 'callout', label: string, text: string }} CalloutBlock
   * @typedef {TextBlock | MathBlock | StepsBlock | CalloutBlock} Block
   *
   * @typedef {'standard' | 'angle' | 'worked' | 'recipe' | 'eli5' | 'diagnose' | 'practice' | 'symbols' | 'idea' | 'info'} ApproachKind
   * @typedef {{ kind: ApproachKind, label: string }} Approach
   * @typedef {{ label: string, prompt: string }} FollowUp
   *
   * @typedef {'unauthorized' | 'network' | 'server' | 'rate' | 'quota'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   *
   * @typedef {{ type: 'start', approach: Approach }
   *   | { type: 'block', block: Block }
   *   | { type: 'followups', items: FollowUp[] }
   *   | { type: 'done' }} StreamEvent
   * @typedef {StreamEvent | { type: 'error', code: ErrorCode }} WireEvent
   *
   * @typedef {{ id: string, role: 'user', text: string }} UserMessage
   * @typedef {'streaming' | 'done' | 'stopped' | 'error'} TutorState
   * @typedef {{ id: string, role: 'tutor', approach: Approach | null, blocks: Block[], followUps: FollowUp[], state: TutorState, errorMessage: string }} TutorMessage
   * @typedef {UserMessage | TutorMessage} ChatMessage
   *
   * @typedef {{ useMock: boolean, apiBase: string, mockSessionKey: string, requestTimeoutMs: number }} SharedConfig
   * @typedef {{
   *   mount: (o: { current: string }) => void,
   *   loadUser: () => Promise<{ ok: true, data: { name: string } } | { ok: false, error: { code: string, message: string } }>,
   *   setUser: (name: string) => void,
   *   toast: (message: string) => void,
   *   redirectToLogin: () => void,
   *   dom: {
   *     h: (tag: string, className?: string, text?: string) => HTMLElement,
   *     icon: (id: string) => SVGSVGElement
   *   }
   * }} ShellApi
   * @typedef {{ render: (tex: string, options?: { display?: boolean, alt?: string }) => HTMLElement, inline: (text: string) => DocumentFragment }} MathApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => unknown, buildLogoScene: (container: HTMLElement, opts?: { compact?: boolean }) => unknown }} SceneApi
   * @typedef {{ stream: (request: { conversationId: string, message: string }, signal: AbortSignal) => AsyncGenerator<unknown, void, undefined> }} MockApi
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
  if (!shared || !shell || !mathApi) throw new Error('config.js, shell.js and math.js must load before tutor.js');
  const Shell = shell;
  const MathView = mathApi;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const Mock = /** @type {MockApi | undefined} */ (Reflect.get(window, 'M3TutorMock'));

  const CONFIG = Object.freeze({
    ...shared,
    streamIdleMs: 30000,
    maxMessageChars: 2000,
    maxStoredMessages: 60,
    maxStreamBuffer: 256 * 1024,
    storageKey: 'm3ta.tutor.v1',
    mockStateKey: 'm3ta.tutor.mock.v1',
  });

  const { h, icon } = Shell.dom;

  /** @param {string} selector @param {ParentNode} [root] @returns {HTMLElement} */
  function $el(selector, root = document) {
    const node = root.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error(`Missing element: ${selector}`);
    return node;
  }

  /** @param {string} selector @returns {HTMLButtonElement} */
  function $button(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLButtonElement)) throw new Error(`Not a button: ${selector}`);
    return node;
  }

  /** @param {string} selector @param {ParentNode} root @returns {HTMLElement[]} */
  function $$(selector, root) {
    return Array.from(root.querySelectorAll(selector)).filter((n) => n instanceof HTMLElement);
  }

  /** What the starter chips on the empty screen send. */
  const STARTERS = Object.freeze([
    'Explain Chain Rule',
    'Explain Chain Rule like I\'m five',
    'Give me a Chain Rule practice problem',
  ]);

  const APPROACH_ICONS = /** @type {Record<ApproachKind, string>} */ ({
    standard: 'i-tutor',
    angle: 'i-spark',
    worked: 'i-analytics',
    recipe: 'i-list',
    eli5: 'i-star',
    diagnose: 'i-quiz',
    practice: 'i-quiz',
    symbols: 'i-sigma',
    idea: 'i-bulb',
    info: 'i-alert',
  });

  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  /** @param {unknown} v @param {string} what @param {number} max @returns {unknown[]} */
  function list(v, what, max) {
    if (!Array.isArray(v) || v.length > max) throw new TypeError(what);
    return v;
  }

  /** @param {unknown} raw @returns {Block} */
  function parseBlock(raw) {
    const r = rec(raw, 'block');
    switch (r.type) {
      case 'text':
        return { type: 'text', text: str(r.text, 'text', 4000) };
      case 'math': {
        const tex = str(r.tex, 'tex', 600);
        return typeof r.alt === 'string' && r.alt.trim().length > 0 ? { type: 'math', tex, alt: r.alt.slice(0, 300) } : { type: 'math', tex };
      }
      case 'steps': {
        const items = list(r.items, 'items', 12).map((item) => str(item, 'item', 1000));
        if (items.length === 0) throw new TypeError('items');
        const title = typeof r.title === 'string' ? r.title.slice(0, 80) : '';
        return { type: 'steps', title, items };
      }
      case 'callout':
        return { type: 'callout', label: str(r.label, 'label', 60), text: str(r.text, 'text', 2000) };
      default:
        throw new TypeError('block type');
    }
  }

  /** @type {readonly ApproachKind[]} */
  const APPROACH_KINDS = ['standard', 'angle', 'worked', 'recipe', 'eli5', 'diagnose', 'practice', 'symbols', 'idea', 'info'];

  /** @param {unknown} raw @returns {Approach} */
  function parseApproach(raw) {
    const r = rec(raw, 'approach');
    const kind = APPROACH_KINDS.find((k) => k === r.kind) ?? 'standard';
    return { kind, label: str(r.label, 'label', 60) };
  }

  /** @param {unknown} raw @returns {FollowUp[]} */
  function parseFollowUps(raw) {
    return list(raw, 'followups', 6).map((item) => {
      const r = rec(item, 'followup');
      return { label: str(r.label, 'label', 80), prompt: str(r.prompt, 'prompt', CONFIG.maxMessageChars) };
    });
  }

  /** @type {readonly ErrorCode[]} */
  const ERROR_CODES = ['unauthorized', 'network', 'server', 'rate', 'quota'];

  /** @param {unknown} raw @returns {WireEvent} */
  function parseEvent(raw) {
    const r = rec(raw, 'event');
    switch (r.type) {
      case 'start':
        return { type: 'start', approach: parseApproach(r.approach) };
      case 'block':
        return { type: 'block', block: parseBlock(r.block) };
      case 'followups':
        return { type: 'followups', items: parseFollowUps(r.items) };
      case 'done':
        return { type: 'done' };
      case 'error':
        return { type: 'error', code: ERROR_CODES.find((c) => c === r.code) ?? 'server' };
      default:
        throw new TypeError('event type');
    }
  }

  /** @param {unknown} raw @returns {ChatMessage[]} */
  function parseStoredMessages(raw) {
    const out = /** @type {ChatMessage[]} */ ([]);
    for (const item of list(raw, 'messages', CONFIG.maxStoredMessages)) {
      const r = rec(item, 'message');
      const id = str(r.id, 'id', 64);
      if (r.role === 'user') {
        out.push({ id, role: 'user', text: str(r.text, 'text', CONFIG.maxMessageChars) });
      } else if (r.role === 'tutor') {
        const state = r.state === 'error' ? 'error' : r.state === 'done' ? 'done' : 'stopped';
        out.push({
          id,
          role: 'tutor',
          approach: r.approach === null || r.approach === undefined ? null : parseApproach(r.approach),
          blocks: list(r.blocks, 'blocks', 40).map(parseBlock),
          followUps: parseFollowUps(r.followUps ?? []),
          state,
          errorMessage: typeof r.errorMessage === 'string' ? r.errorMessage.slice(0, 300) : '',
        });
      } else {
        throw new TypeError('role');
      }
    }
    return out;
  }

  /* ======================================================================
     Transport
     ====================================================================== */

  /** @type {Record<ErrorCode, string>} */
  const ERROR_MESSAGES = {
    unauthorized: 'Your session ended. Sign in again to continue.',
    network: 'I couldn\'t reach the tutor. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
    rate: 'You\'re sending messages quickly. Wait a few seconds and try again.',
    quota: 'The tutor has reached its limit for today. It starts again at midnight UTC.',
  };

  /** @param {ErrorCode} code @returns {{ ok: false, error: ApiError }} */
  function fail(code) {
    return { ok: false, error: { code, message: ERROR_MESSAGES[code] } };
  }

  /**
   * A 429 is either "slow down" (try again in a moment) or "today's allowance is used up" (do not keep retrying).
   * The server says which in the error body.
   * @param {Response} response @returns {Promise<boolean>}
   */
  async function isQuota(response) {
    try {
      const body = /** @type {unknown} */ (await response.json());
      const error = typeof body === 'object' && body !== null ? Reflect.get(body, 'error') : null;
      return typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'quota_exceeded';
    } catch {
      return false;
    }
  }

  /** @type {Result<null>} */
  const OK = { ok: true, data: null };

  /**
   * Real transport.
   *
   * POST {apiBase}/tutor/messages
   *   body      { "conversationId": "<32 hex, scoped to the signed-in user by the server>", "message": "<≤2000 chars>" }
   *   200       Content-Type: application/x-ndjson — one JSON object per line:
   *               {"type":"start","approach":{"kind":"standard|angle|worked|recipe|eli5|diagnose|practice|symbols|idea|info","label":"…"}}
   *               {"type":"block","block":{"type":"text","text":"…"}}   (also math {tex, alt?} / steps {title, items} / callout {label, text})
   *               {"type":"followups","items":[{"label":"…","prompt":"…"}]}
   *               {"type":"done"}
   *             or {"type":"error","code":"server|rate|unauthorized"} at any point
   *   401 / 403 not signed in · 429 slow down (error.code "rate_limited") or today's allowance used ("quota_exceeded") · other non-2xx → server error
   *
   * The server owns conversation memory (that is how "I don't understand" knows what to re-explain).
   *
   * @param {string} conversationId
   * @param {string} message
   * @param {AbortSignal} signal
   * @param {(event: StreamEvent) => void} onEvent
   * @returns {Promise<Result<null>>}
   */
  async function streamReal(conversationId, message, signal, onEvent) {
    const controller = new AbortController();
    let timer = 0;
    const arm = (/** @type {number} */ ms) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => controller.abort(), ms);
    };
    const forward = () => controller.abort();
    signal.addEventListener('abort', forward, { once: true });

    /** @type {{ failure: ErrorCode | null, finished: boolean }} */
    const state = { failure: null, finished: false };

    /** @param {string} line */
    const handleLine = (line) => {
      const event = parseEvent(/** @type {unknown} */ (JSON.parse(line)));
      if (event.type === 'error') {
        state.failure = event.code;
        return;
      }
      if (event.type === 'done') state.finished = true;
      onEvent(event);
    };

    try {
      /** @type {Record<string, string>} */
      const headers = { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' };
      const csrf = document.querySelector('meta[name="csrf-token"]');
      if (csrf instanceof HTMLMetaElement && csrf.content) headers['X-CSRF-Token'] = csrf.content;

      arm(CONFIG.requestTimeoutMs);
      const response = await fetch(`${CONFIG.apiBase}/tutor/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ conversationId, message }),
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) return fail('unauthorized');
      if (response.status === 429) return fail(await isQuota(response) ? 'quota' : 'rate');
      if (!response.ok || !response.body) return fail('server');

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        arm(CONFIG.streamIdleMs);
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.length > CONFIG.maxStreamBuffer) return fail('server');
        for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) handleLine(line);
          if (state.failure) return fail(state.failure);
        }
      }
      const rest = (buffer + decoder.decode()).trim();
      if (rest) handleLine(rest);
      if (state.failure) return fail(state.failure);
      return state.finished ? OK : fail('server');
    } catch (error) {
      if (signal.aborted) return OK; // the student pressed Stop
      return error instanceof SyntaxError || error instanceof TypeError ? fail('server') : fail('network');
    } finally {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', forward);
    }
  }

  /**
   * Demo transport: tutor-mock.js produces the events, and they go through the same validators the
   * real stream uses, so a malformed demo reply fails the same way a malformed server reply would.
   *
   * @param {string} conversationId
   * @param {string} message
   * @param {AbortSignal} signal
   * @param {(event: StreamEvent) => void} onEvent
   * @returns {Promise<Result<null>>}
   */
  async function streamMock(conversationId, message, signal, onEvent) {
    if (!Mock) return fail('server');
    try {
      for await (const raw of Mock.stream({ conversationId, message }, signal)) {
        const event = parseEvent(raw);
        if (event.type === 'error') return fail(event.code);
        onEvent(event);
      }
      return OK;
    } catch {
      return signal.aborted ? OK : fail('server');
    }
  }

  const TutorApi = {
    /**
     * @param {string} conversationId
     * @param {string} message
     * @param {AbortSignal} signal
     * @param {(event: StreamEvent) => void} onEvent
     * @returns {Promise<Result<null>>}
     */
    send(conversationId, message, signal, onEvent) {
      return CONFIG.useMock ? streamMock(conversationId, message, signal, onEvent) : streamReal(conversationId, message, signal, onEvent);
    },
  };

  /* ======================================================================
     State + persistence (sessionStorage, per tab, tied to the signed-in name)
     ====================================================================== */

  /** @type {ChatMessage[]} */
  let messages = [];
  let conversationId = '';
  let userName = '';
  let busy = false;
  /** @type {AbortController | null} */
  let active = null;
  let idCounter = 0;

  /** @returns {string} */
  function newConversationId() {
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** @returns {string} */
  function newMessageId() {
    idCounter += 1;
    return `m${Date.now().toString(36)}${idCounter.toString(36)}`;
  }

  function persist() {
    try {
      const saved = messages.slice(-CONFIG.maxStoredMessages);
      window.sessionStorage.setItem(CONFIG.storageKey, JSON.stringify({ v: 1, user: userName, conversationId, messages: saved }));
    } catch {
      /* storage full or blocked: the chat still works, it just won't survive a reload */
    }
  }

  function restore() {
    conversationId = newConversationId();
    messages = [];
    try {
      const parsed = /** @type {unknown} */ (JSON.parse(window.sessionStorage.getItem(CONFIG.storageKey) ?? 'null'));
      if (isRecord(parsed) && parsed.v === 1 && parsed.user === userName && typeof parsed.conversationId === 'string' && /^[0-9a-f]{32}$/.test(parsed.conversationId)) {
        messages = parseStoredMessages(parsed.messages);
        conversationId = parsed.conversationId;
      }
    } catch {
      messages = [];
    }
  }

  /* ======================================================================
     Rendering
     ====================================================================== */

  const thread = $el('#thread');
  const messagesEl = $el('#messages');
  const emptyEl = $el('#empty');
  const jumpBtn = $button('#jump');
  const formEl = $el('#composer');
  if (!(formEl instanceof HTMLFormElement)) throw new Error('#composer must be a form');
  const form = formEl;
  const inputEl = $el('#composer-input');
  if (!(inputEl instanceof HTMLTextAreaElement)) throw new Error('#composer-input must be a textarea');
  const input = inputEl;
  const sendBtn = $button('#send');
  const stopBtn = $button('#stop');
  const noticeEl = $el('#notice');

  /** @typedef {{ li: HTMLElement, body: HTMLElement, blocks: HTMLElement, tail: HTMLElement }} TutorView */
  /** @type {Map<string, TutorView>} */
  const views = new Map();

  let stick = true;

  const nearBottom = () => thread.scrollHeight - thread.scrollTop - thread.clientHeight < 140;

  /** @param {boolean} [force] */
  function scrollToEnd(force = false) {
    if (force) stick = true;
    if (stick) thread.scrollTop = thread.scrollHeight;
    syncJump();
  }

  function syncJump() {
    jumpBtn.hidden = nearBottom() || messages.length === 0;
  }

  function syncEmpty() {
    emptyEl.hidden = messages.length > 0;
  }

  /** @param {Block} block @returns {HTMLElement} */
  function renderBlock(block) {
    switch (block.type) {
      case 'text': {
        const p = h('p', 'blk-text');
        p.append(MathView.inline(block.text));
        return p;
      }
      case 'math': {
        const box = h('div', 'blk-math');
        box.append(MathView.render(block.tex, block.alt === undefined ? { display: true } : { display: true, alt: block.alt }));
        return box;
      }
      case 'steps': {
        const wrap = h('div');
        if (block.title) wrap.append(h('p', 'blk-steps__title', block.title));
        const ol = h('ol', 'blk-steps');
        for (const item of block.items) {
          const li = h('li');
          li.append(MathView.inline(item));
          ol.append(li);
        }
        wrap.append(ol);
        return wrap;
      }
      case 'callout': {
        const box = h('aside', 'blk-callout');
        const text = h('div');
        const p = h('p');
        p.append(MathView.inline(block.text));
        text.append(h('span', 'blk-callout__label', block.label), p);
        box.append(icon('i-bulb'), text);
        return box;
      }
    }
  }

  /** @param {Approach} approach @returns {HTMLElement} */
  function renderApproach(approach) {
    const pill = h('p', 'approach');
    pill.append(icon(APPROACH_ICONS[approach.kind]), h('span', undefined, approach.label));
    return pill;
  }

  /** @param {UserMessage} msg @returns {HTMLElement} */
  function renderUser(msg) {
    const li = h('li', 'msg msg--user');
    li.dataset.id = msg.id;
    const bubble = h('div', 'msg__bubble');
    bubble.append(h('span', 'sr-only', 'You said: '), document.createTextNode(msg.text));
    li.append(bubble);
    return li;
  }

  /** @returns {SVGSVGElement} */
  function tutorMark() {
    const ns = 'http://www.w3.org/2000/svg';
    const mark = document.createElementNS(ns, 'svg');
    mark.setAttribute('viewBox', '0 0 100 67');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#m3-mark');
    mark.append(use);
    return mark;
  }

  /** @param {TutorMessage} msg @returns {TutorView} */
  function renderTutor(msg) {
    const li = h('li', 'msg msg--tutor');
    li.dataset.id = msg.id;
    const avatar = h('div', 'msg__avatar');
    avatar.setAttribute('aria-hidden', 'true');
    avatar.append(tutorMark());

    const body = h('div', 'msg__body');
    body.append(h('span', 'sr-only', 'Tutor: '));
    const blocks = h('div', 'blocks');
    const tail = h('div', 'msg__tail');
    body.append(blocks, tail);
    li.append(avatar, body);

    /** @type {TutorView} */
    const view = { li, body, blocks, tail };
    views.set(msg.id, view);
    applyApproach(msg, view);
    for (const block of msg.blocks) blocks.append(renderBlock(block));
    return view;
  }

  /** @param {TutorMessage} msg @param {TutorView} view */
  function applyApproach(msg, view) {
    if (!msg.approach) return;
    view.body.querySelector('.approach')?.remove();
    view.body.prepend(renderApproach(msg.approach));
    view.li.classList.toggle('msg--eli5', msg.approach.kind === 'eli5');
    view.li.dataset.approach = msg.approach.kind;
  }

  /** @param {TutorMessage} msg @param {TutorView} view @param {boolean} offerFollowUps */
  function renderTail(msg, view, offerFollowUps) {
    view.tail.replaceChildren();
    view.li.classList.toggle('msg--error', msg.state === 'error');
    if (msg.state === 'streaming') {
      const dots = h('div', 'typing');
      dots.setAttribute('role', 'status');
      dots.setAttribute('aria-label', 'Tutor is typing');
      dots.append(h('span'), h('span'), h('span'));
      view.tail.append(dots);
      return;
    }
    if (msg.state === 'stopped') {
      view.tail.append(h('p', 'msg__stopped', msg.blocks.length ? 'Stopped. Ask again whenever you\'re ready.' : 'Stopped before I could answer.'));
      return;
    }
    if (msg.state === 'error') {
      view.tail.append(h('p', 'blk-text', msg.errorMessage || ERROR_MESSAGES.server));
      const retry = h('button', 'btn btn--secondary btn--sm', 'Try again');
      retry.setAttribute('type', 'button');
      retry.addEventListener('click', () => retryFrom(msg.id));
      const actions = h('div', 'msg__actions');
      actions.append(retry);
      view.tail.append(actions);
      return;
    }
    if (offerFollowUps && msg.followUps.length) {
      const group = h('div', 'chips');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', 'Suggested replies');
      for (const followUp of msg.followUps) {
        const btn = h('button', 'chip', followUp.label);
        btn.setAttribute('type', 'button');
        btn.addEventListener('click', () => {
          void send(followUp.prompt);
          input.focus();
        });
        group.append(btn);
      }
      view.tail.append(group);
    }
  }

  function renderAll() {
    views.clear();
    messagesEl.replaceChildren();
    const lastTutor = [...messages].reverse().find((m) => m.role === 'tutor');
    for (const msg of messages) {
      if (msg.role === 'user') {
        messagesEl.append(renderUser(msg));
      } else {
        const view = renderTutor(msg);
        renderTail(msg, view, msg === lastTutor);
        messagesEl.append(view.li);
      }
    }
    syncEmpty();
    scrollToEnd(true);
  }

  function renderStarters() {
    const ul = $el('#starters');
    ul.replaceChildren();
    for (const text of STARTERS) {
      const li = h('li');
      const btn = h('button', 'chip', text);
      btn.setAttribute('type', 'button');
      btn.addEventListener('click', () => {
        void send(text);
        input.focus();
      });
      li.append(btn);
      ul.append(li);
    }
  }

  /* ======================================================================
     Conversation flow
     ====================================================================== */

  /** @param {boolean} on */
  function setBusy(on) {
    busy = on;
    stopBtn.hidden = !on;
    sendBtn.hidden = on;
    syncSendState();
    for (const btn of $$('.chip', emptyEl)) btn.toggleAttribute('disabled', on);
    for (const btn of $$('.chip', messagesEl)) btn.toggleAttribute('disabled', on);
  }

  function syncSendState() {
    sendBtn.disabled = busy || input.value.trim().length === 0;
  }

  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
  }

  function clearFollowUps() {
    for (const msg of messages) {
      if (msg.role !== 'tutor' || msg.followUps.length === 0) continue;
      msg.followUps = [];
      views.get(msg.id)?.tail.querySelector('.chips')?.remove();
    }
  }

  /** @param {string} text */
  async function send(text) {
    const clean = text.trim();
    if (busy || !clean || clean.length > CONFIG.maxMessageChars || !userName) return;

    clearFollowUps();
    /** @type {UserMessage} */
    const userMsg = { id: newMessageId(), role: 'user', text: clean };
    /** @type {TutorMessage} */
    const tutorMsg = { id: newMessageId(), role: 'tutor', approach: null, blocks: [], followUps: [], state: 'streaming', errorMessage: '' };
    messages.push(userMsg, tutorMsg);

    messagesEl.append(renderUser(userMsg));
    const view = renderTutor(tutorMsg);
    renderTail(tutorMsg, view, false);
    messagesEl.append(view.li);
    syncEmpty();
    scrollToEnd(true);

    input.value = '';
    autosize();
    const controller = new AbortController();
    active = controller;
    setBusy(true);

    const result = await TutorApi.send(conversationId, clean, controller.signal, (event) => {
      if (event.type === 'start') {
        tutorMsg.approach = event.approach;
        applyApproach(tutorMsg, view);
      } else if (event.type === 'block') {
        tutorMsg.blocks.push(event.block);
        view.blocks.append(renderBlock(event.block));
      } else if (event.type === 'followups') {
        tutorMsg.followUps = event.items;
      }
      scrollToEnd();
    });

    const stopped = controller.signal.aborted;
    if (active === controller) active = null;
    if (stopped) {
      tutorMsg.state = 'stopped';
    } else if (!result.ok) {
      if (result.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      tutorMsg.state = 'error';
      tutorMsg.errorMessage = result.error.message;
    } else if (tutorMsg.blocks.length === 0) {
      tutorMsg.state = 'error';
      tutorMsg.errorMessage = ERROR_MESSAGES.server;
    } else {
      tutorMsg.state = 'done';
    }

    // "New chat" while an answer was streaming already reset the view; don't repaint a dead message.
    if (!views.has(tutorMsg.id)) return;
    setBusy(false);
    renderTail(tutorMsg, view, true);
    persist();
    scrollToEnd();
  }

  /** Drop a failed answer and its question, then ask again. @param {string} tutorId */
  function retryFrom(tutorId) {
    if (busy) return;
    const at = messages.findIndex((m) => m.id === tutorId);
    const question = at > 0 ? messages[at - 1] : undefined;
    if (!question || question.role !== 'user') return;
    messages.splice(at - 1, 2);
    messagesEl.querySelector(`[data-id="${question.id}"]`)?.remove();
    messagesEl.querySelector(`[data-id="${tutorId}"]`)?.remove();
    views.delete(tutorId);
    void send(question.text);
  }

  function stop() {
    active?.abort();
  }

  function resetConversation() {
    active?.abort();
    active = null;
    messages = [];
    conversationId = newConversationId();
    try {
      window.sessionStorage.removeItem(CONFIG.mockStateKey);
    } catch {
      /* nothing to clear */
    }
    persist();
    setBusy(false);
    renderAll();
  }

  function newChat() {
    resetConversation();
    input.focus();
    Shell.toast('Started a new chat.');
  }

  /**
   * Deep link from the dashboard: tutor.html?topic=Integration opens a fresh chat and asks for it.
   * The topic is user-controllable (it is in the URL), so it is cut down to plain words and sent as an
   * ordinary message; it is never rendered as markup. The parameter is removed so a reload doesn't re-ask.
   * `&mode=practice` asks for a practice problem instead of an explanation.
   * @returns {string | null}
   */
  function takeTopicFromUrl() {
    const url = new URL(window.location.href);
    const raw = url.searchParams.get('topic');
    const practice = url.searchParams.get('mode') === 'practice';
    url.searchParams.delete('mode');
    if (raw === null) return null;
    url.searchParams.delete('topic');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    const topic = raw.replace(/[^\p{L}\p{N} '&,./()-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (topic.length === 0) return null;
    return practice ? `Give me a ${topic} practice problem` : `Explain ${topic}`;
  }

  /* ======================================================================
     Composer + page wiring
     ====================================================================== */

  function initComposer() {
    input.addEventListener('input', () => {
      autosize();
      syncSendState();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (!sendBtn.disabled) form.requestSubmit();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && busy) stop();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void send(input.value);
    });
    stopBtn.addEventListener('click', stop);
    $button('#new-chat').addEventListener('click', newChat);
    thread.addEventListener('scroll', () => {
      stick = nearBottom();
      syncJump();
    }, { passive: true });
    jumpBtn.addEventListener('click', () => {
      stick = true;
      thread.scrollTo({ top: thread.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
    });
  }

  /** @param {string} message */
  function showNotice(message) {
    $el('#notice-text').textContent = message;
    noticeEl.hidden = false;
  }

  async function start() {
    noticeEl.hidden = true;
    const user = await Shell.loadUser();
    if (!user.ok) {
      if (user.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      showNotice(user.error.message);
      return;
    }
    userName = user.data.name;
    Shell.setUser(userName);
    restore();
    renderAll();
    syncSendState();
    $el('#tutor-title').focus({ preventScroll: true });

    const opening = takeTopicFromUrl();
    if (opening) {
      resetConversation();
      await send(opening);
    }
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
      Scene.buildLogoScene($el('#empty-scene'), { compact: true });
    }
    Shell.mount({ current: 'ai-tutor' });
    if (CONFIG.useMock) {
      $el('#foot').textContent = 'Demo tutor: scripted explanations for Chain Rule, Integration, Differential Equations and Matrices. Enter to send · Shift+Enter for a new line · Esc to stop.';
    }
    renderStarters();
    initComposer();
    $button('#notice-retry').addEventListener('click', () => void start());
    document.body.classList.remove('is-booting');
    void start();
  }

  boot();
})();
