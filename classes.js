// @ts-check
/**
 * M3taLearn — My classes (student side).
 *
 * A student enters the code their teacher gave them, sees which class it is and exactly what the teacher
 * will be able to see, and then joins. They can leave at any time.
 * The server validates the code, enforces limits on guessing, and decides who may see what.
 *
 * Needs (loaded first): config.js, scene.js, shell.js, classes-api.js. Demo only: classes-mock.js.
 */
(() => {
  'use strict';

  /**
   * @typedef {'unauthorized' | 'forbidden' | 'network' | 'server' | 'rate' | 'notfound' | 'conflict' | 'invalid'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   * @typedef {{ id: string, name: string, subject: string, teacherName: string, joinedAt: string }} JoinedClass
   * @typedef {{ name: string, subject: string, teacherName: string, studentCount: number }} ClassPreview
   *
   * @typedef {{
   *   mount: (o: { current: string }) => void,
   *   loadUser: () => Promise<{ ok: true, data: { name: string, role: 'student' | 'teacher' } } | { ok: false, error: { code: string, message: string } }>,
   *   setUser: (name: string) => void,
   *   toast: (message: string) => void,
   *   redirectToLogin: () => void,
   *   dom: { h: (tag: string, className?: string, text?: string) => HTMLElement, icon: (id: string) => SVGSVGElement }
   * }} ShellApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => unknown }} SceneApi
   * @typedef {{
   *   student: {
   *     list: () => Promise<Result<JoinedClass[]>>,
   *     preview: (code: string) => Promise<Result<ClassPreview>>,
   *     join: (code: string) => Promise<Result<JoinedClass>>,
   *     leave: (id: string) => Promise<Result<{ ok: true }>>
   *   }
   * }} ClassApiShape
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */

  const shell = /** @type {ShellApi | undefined} */ (Reflect.get(window, 'M3Shell'));
  const api = /** @type {ClassApiShape | undefined} */ (Reflect.get(window, 'M3ClassApi'));
  if (!shell || !api) throw new Error('shell.js and classes-api.js must load before classes.js');
  const Shell = shell;
  const Api = api;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const { h } = Shell.dom;

  /** Same alphabet the server uses: no 0, 1, I, L or O. */
  const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const CODE_LENGTH = 8;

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

  /** @param {string} selector @returns {HTMLInputElement} */
  function $input(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLInputElement)) throw new Error(`Not an input: ${selector}`);
    return node;
  }

  /** @param {string} selector @returns {HTMLFormElement} */
  function $form(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLFormElement)) throw new Error(`Not a form: ${selector}`);
    return node;
  }

  const views = { loading: $el('#loading'), error: $el('#error'), blocked: $el('#blocked'), content: $el('#content') };

  /** @param {keyof typeof views} name */
  function show(name) {
    for (const [key, node] of Object.entries(views)) node.hidden = key !== name;
  }

  /** @param {string} message */
  function showError(message) {
    $el('#error-text').textContent = message;
    show('error');
  }

  /** @param {ApiError} error */
  function fatal(error) {
    if (error.code === 'unauthorized') Shell.redirectToLogin();
    else if (error.code === 'forbidden') show('blocked');
    else showError(error.message);
  }

  /* ======================================================================
     Code entry
     ====================================================================== */

  /** @param {string} text @returns {string} the code's letters and numbers, upper case, nothing else */
  const compact = (text) => text.toUpperCase().replace(/[\s-]/g, '');

  /** @param {string} message */
  function setCodeError(message) {
    const input = $input('#code');
    $el('#code-error').textContent = message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  /** The code that was previewed. Joining uses this, not whatever is in the box now. @type {string | null} */
  let previewed = null;
  let busy = false;

  function hidePreview() {
    previewed = null;
    $el('#preview').hidden = true;
  }

  async function findClass() {
    if (busy) return;
    const letters = compact($input('#code').value);
    if (letters.length !== CODE_LENGTH || ![...letters].every((ch) => ALPHABET.includes(ch))) {
      hidePreview();
      setCodeError(`A class code has ${CODE_LENGTH} letters and numbers, like K7MQ-4XPT.`);
      $input('#code').focus();
      return;
    }
    setCodeError('');
    busy = true;
    $button('#find').disabled = true;
    $el('#status').textContent = 'Looking for that class…';
    const result = await Api.student.preview(letters);
    busy = false;
    $button('#find').disabled = false;
    $el('#status').textContent = '';
    if (!result.ok) {
      hidePreview();
      if (result.error.code === 'unauthorized' || result.error.code === 'forbidden') return fatal(result.error);
      setCodeError(result.error.code === 'notfound' ? 'We couldn\'t find a class with that code. Check it with your teacher.' : result.error.message);
      $input('#code').focus();
      return;
    }
    previewed = letters;
    $el('#preview-title').textContent = result.data.name;
    $el('#preview-meta').textContent = `${result.data.subject} · taught by ${result.data.teacherName} · ${result.data.studentCount} ${result.data.studentCount === 1 ? 'student' : 'students'} so far`;
    $el('#preview').hidden = false;
    $el('#preview').focus({ preventScroll: false });
  }

  async function joinClass() {
    if (busy || !previewed) return;
    busy = true;
    const btn = $button('#confirm-join');
    btn.disabled = true;
    $el('#confirm-join-label').textContent = 'Joining…';
    const result = await Api.student.join(previewed);
    busy = false;
    btn.disabled = false;
    $el('#confirm-join-label').textContent = 'Join class';
    if (!result.ok) {
      if (result.error.code === 'unauthorized' || result.error.code === 'forbidden') return fatal(result.error);
      Shell.toast(result.error.message);
      if (result.error.code === 'conflict') hidePreview();
      return;
    }
    hidePreview();
    $form('#join').reset();
    setCodeError('');
    await loadJoined();
    Shell.toast(`You joined ${result.data.name}.`);
    $el('#joined-title').scrollIntoView({ block: 'nearest' });
  }

  /* ======================================================================
     Your classes
     ====================================================================== */

  const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

  /** @param {JoinedClass[]} items */
  function renderJoined(items) {
    const list = $el('#joined');
    list.replaceChildren();
    $el('#joined-empty').hidden = items.length > 0;
    for (const c of items) {
      const li = document.createElement('li');
      li.className = 'joined__item';
      const info = h('div', 'joined__info');
      info.append(h('strong', undefined, c.name), h('span', 'joined__meta', `${c.subject} · ${c.teacherName} · joined ${dateFmt.format(new Date(c.joinedAt))}`));

      const leave = document.createElement('button');
      leave.type = 'button';
      leave.className = 'btn btn--ghost btn--sm';
      leave.append(h('span', 'btn__label', 'Leave class'));
      leave.setAttribute('aria-label', `Leave ${c.name}`);
      /** @type {number} */
      let timer = 0;
      const reset = () => {
        window.clearTimeout(timer);
        leave.dataset.confirm = '';
        leave.replaceChildren(h('span', 'btn__label', 'Leave class'));
      };
      leave.addEventListener('click', () => {
        if (leave.dataset.confirm !== 'yes') {
          leave.dataset.confirm = 'yes';
          leave.replaceChildren(h('span', 'btn__label', 'Confirm: leave'));
          timer = window.setTimeout(reset, 6000);
          return;
        }
        reset();
        void leaveClass(c, leave);
      });
      leave.addEventListener('blur', () => window.setTimeout(reset, 150));
      li.append(info, leave);
      list.append(li);
    }
  }

  /** @param {JoinedClass} c @param {HTMLButtonElement} button */
  async function leaveClass(c, button) {
    if (busy) return;
    busy = true;
    button.disabled = true;
    const result = await Api.student.leave(c.id);
    busy = false;
    if (!result.ok) {
      button.disabled = false;
      if (result.error.code === 'unauthorized' || result.error.code === 'forbidden') return fatal(result.error);
      Shell.toast(result.error.message);
      return;
    }
    await loadJoined();
    Shell.toast(`You left ${c.name}. Your teacher no longer sees your results.`);
    $el('#classes-title').focus({ preventScroll: true });
  }

  async function loadJoined() {
    const result = await Api.student.list();
    if (!result.ok) return fatal(result.error);
    renderJoined(result.data);
  }

  /* ======================================================================
     Page flow
     ====================================================================== */

  async function load() {
    show('loading');
    $el('#status').textContent = 'Loading your classes…';
    const user = await Shell.loadUser();
    if (!user.ok) {
      $el('#status').textContent = '';
      if (user.error.code === 'unauthorized') Shell.redirectToLogin();
      else showError(user.error.message);
      return;
    }
    Shell.setUser(user.data.name);
    if (user.data.role !== 'student') {
      $el('#status').textContent = '';
      show('blocked');
      return;
    }
    const result = await Api.student.list();
    $el('#status').textContent = '';
    if (!result.ok) return fatal(result.error);
    show('content');
    renderJoined(result.data);

    // An invite link carries the code: put it in the box, take it out of the address bar, and let the student press Find.
    const url = new URL(window.location.href);
    const invited = url.searchParams.get('code');
    if (invited !== null) {
      const cleaned = compact(invited).slice(0, 12);
      $input('#code').value = cleaned.length > 4 ? `${cleaned.slice(0, 4)}-${cleaned.slice(4)}` : cleaned;
      url.searchParams.delete('code');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      $input('#code').focus();
      return;
    }
    $el('#classes-title').focus({ preventScroll: true });
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'classes' });

    $button('#retry').addEventListener('click', () => void load());
    $form('#join').addEventListener('submit', (event) => {
      event.preventDefault();
      void findClass();
    });
    $input('#code').addEventListener('input', () => {
      setCodeError('');
      // Any edit means the previewed class is no longer the one in the box.
      if (previewed !== null && compact($input('#code').value) !== previewed) hidePreview();
    });
    $button('#confirm-join').addEventListener('click', () => void joinClass());
    $button('#cancel-join').addEventListener('click', () => {
      hidePreview();
      $input('#code').focus();
    });

    document.body.classList.remove('is-booting');
    void load();
  }

  boot();
})();
