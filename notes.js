// @ts-check
/**
 * M3taLearn — Notes (students).
 *
 * Plain-text notes the student writes themselves: a list on the left, an editor on the right. A saved note can be turned into
 * flashcards (flashcards.html?note=<id>). Text is always put on the page as text, never as markup.
 *
 * Needs (loaded first): config.js, scene.js, shell.js, studykit.js.
 * Live only: notes live on the server, so in demo mode this page says so.
 */
(() => {
  'use strict';

  /**
   * @typedef {{ id: string, title: string, preview: string, chars: number, updatedAt: string }} Summary
   * @typedef {{ id: string, title: string, body: string, updatedAt: string }} Note
   * @typedef {{ code: string, message: string }} ApiError
   * @typedef {{ useMock: boolean }} SharedConfig
   * @typedef {{
   *   mount: (o: { current: string }) => void,
   *   loadUser: () => Promise<{ ok: true, data: { name: string, role: 'student' | 'teacher' | 'admin' } } | { ok: false, error: { code: string, message: string } }>,
   *   setUser: (name: string) => void,
   *   redirectToLogin: () => void,
   *   dom: { h: (tag: string, className?: string, text?: string) => HTMLElement }
   * }} ShellApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => unknown }} SceneApi
   * @typedef {{ ok: true, data: unknown } | { ok: false, error: ApiError }} Reply
   * @typedef {{
   *   request: (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs?: number) => Promise<Reply>,
   *   fail: (code: 'server') => { ok: false, error: ApiError },
   *   rec: (raw: unknown, what: string) => Record<string, unknown>,
   *   str: (raw: unknown, what: string) => string,
   *   num: (raw: unknown, what: string) => number,
   *   list: (raw: unknown, what: string) => unknown[],
   *   $el: (selector: string) => HTMLElement,
   *   $button: (selector: string) => HTMLButtonElement,
   *   $input: (selector: string) => HTMLInputElement,
   *   $textarea: (selector: string) => HTMLTextAreaElement,
   *   when: (iso: string) => string,
   *   plural: (n: number, one: string, many: string) => string
   * }} StudyApi
   */

  const shared = /** @type {SharedConfig | undefined} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {ShellApi | undefined} */ (Reflect.get(window, 'M3Shell'));
  const study = /** @type {StudyApi | undefined} */ (Reflect.get(window, 'M3Study'));
  if (!shared || !shell || !study) throw new Error('config.js, shell.js and studykit.js must load before notes.js');
  const CONFIG = shared;
  const Shell = shell;
  const Kit = study;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const { h } = Shell.dom;
  const { $el, $button, $input, $textarea } = Kit;

  /** Enough text for flashcards: the server asks for the same. */
  const MIN_FOR_CARDS = 80;

  /** @type {Summary[]} */
  let notes = [];
  /** The saved note being edited, or null for a new one. */
  /** @type {Note | null} */
  let open = null;
  let limit = 200;
  let busy = false;
  /** @type {number | undefined} */
  let armTimer;

  /** @param {string} text */
  function say(text) {
    $el('#status').textContent = text;
  }

  /** @param {string} text */
  function formError(text) {
    $el('#form-error').textContent = text;
    $input('#title').setAttribute('aria-invalid', 'false');
  }

  /** @param {ApiError} error */
  function showError(error) {
    $el('#error-text').textContent = error.message;
    $el('#error').hidden = false;
  }

  /** @param {string} title @param {string} text */
  function block(title, text) {
    $el('#blocked-title').textContent = title;
    $el('#blocked-text').textContent = text;
    $el('#blocked').hidden = false;
  }

  /* ---------- Reading what the server sends ---------- */

  /** @param {unknown} raw @returns {Summary} */
  function parseSummary(raw) {
    const r = Kit.rec(raw, 'note');
    return { id: Kit.str(r.id, 'id'), title: Kit.str(r.title, 'title'), preview: Kit.str(r.preview, 'preview'), chars: Kit.num(r.chars, 'chars'), updatedAt: Kit.str(r.updatedAt, 'updatedAt') };
  }

  /** @param {unknown} raw @returns {Note} */
  function parseNote(raw) {
    const r = Kit.rec(raw, 'note');
    return { id: Kit.str(r.id, 'id'), title: Kit.str(r.title, 'title'), body: Kit.str(r.body, 'body'), updatedAt: Kit.str(r.updatedAt, 'updatedAt') };
  }

  /* ---------- The editor ---------- */

  const dirty = () => {
    const title = $input('#title').value;
    const body = $textarea('#body').value;
    return open ? title !== open.title || body !== open.body : title !== '' || body !== '';
  };

  /** @param {string} message */
  function confirmDiscard(message) {
    return !dirty() || window.confirm(message);
  }

  function syncEditor() {
    const body = $textarea('#body').value;
    $el('#chars').textContent = body.length.toLocaleString();
    const saved = open !== null && !dirty();
    const make = $el('#make-cards');
    const enough = open !== null && open.body.length >= MIN_FOR_CARDS;
    make.hidden = !(open !== null && enough);
    if (open !== null && enough) make.setAttribute('href', `flashcards.html?note=${encodeURIComponent(open.id)}`);
    $el('#delete').hidden = open === null;
    $button('#save').disabled = busy;
    if (!saved) $el('#saved').textContent = '';
    $textarea('#body').setAttribute('aria-describedby', 'chars');
  }

  /** @param {Note | null} note */
  function fill(note) {
    open = note;
    $input('#title').value = note ? note.title : '';
    $textarea('#body').value = note ? note.body : '';
    formError('');
    $el('#saved').textContent = '';
    resetDelete();
    syncEditor();
    renderList();
  }

  function renderList() {
    const ul = $el('#notes');
    ul.replaceChildren();
    for (const item of notes) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'note-item';
      if (open && open.id === item.id) btn.setAttribute('aria-current', 'true');
      btn.append(h('span', 'note-item__title', item.title));
      if (item.preview) btn.append(h('span', 'note-item__preview', item.preview));
      btn.append(h('span', 'note-item__meta', `${Kit.plural(item.chars, 'character', 'characters')} · ${Kit.when(item.updatedAt)}`));
      btn.addEventListener('click', () => void openNote(item.id));
      li.append(btn);
      ul.append(li);
    }
    $el('#notes-empty').hidden = notes.length > 0;
    $el('#list-count').textContent = `${String(notes.length)} of ${String(limit)} notes`;
  }

  /* ---------- Talking to the server ---------- */

  async function loadList() {
    const result = await Kit.request('GET', '/notes');
    if (!result.ok) {
      showError(result.error);
      return false;
    }
    try {
      const body = Kit.rec(result.data, 'notes');
      notes = Kit.list(body.notes, 'notes').map(parseSummary);
      limit = Kit.num(body.limit, 'limit');
    } catch {
      showError(Kit.fail('server').error);
      return false;
    }
    return true;
  }

  /** @param {string} id */
  async function openNote(id) {
    if (open && open.id === id) return;
    if (!confirmDiscard('You have changes that are not saved. Discard them?')) return;
    say('Opening…');
    const result = await Kit.request('GET', `/notes/${encodeURIComponent(id)}`);
    say('');
    if (!result.ok) {
      showError(result.error);
      return;
    }
    try {
      fill(parseNote(result.data));
      history.replaceState(null, '', `notes.html?id=${encodeURIComponent(id)}`);
      $el('#error').hidden = true;
    } catch {
      showError(Kit.fail('server').error);
    }
  }

  async function save() {
    if (busy) return;
    const title = $input('#title').value.trim();
    const body = $textarea('#body').value;
    if (!title) {
      formError('Give your note a title.');
      $input('#title').setAttribute('aria-invalid', 'true');
      $input('#title').focus();
      return;
    }
    if (!body.trim()) {
      formError('Write something in the note first.');
      $textarea('#body').focus();
      return;
    }
    formError('');
    busy = true;
    syncEditor();
    const wasNew = open === null;
    const result = open ? await Kit.request('PUT', `/notes/${encodeURIComponent(open.id)}`, { title, body }) : await Kit.request('POST', '/notes', { title, body });
    busy = false;
    if (!result.ok) {
      formError(result.error.message);
      syncEditor();
      return;
    }
    let saved;
    try {
      saved = parseNote(result.data);
    } catch {
      formError(Kit.fail('server').error.message);
      syncEditor();
      return;
    }
    const summary = { id: saved.id, title: saved.title, preview: saved.body.replace(/\s+/g, ' ').slice(0, 140), chars: saved.body.length, updatedAt: saved.updatedAt };
    notes = [summary, ...notes.filter((n) => n.id !== saved.id)];
    fill(saved);
    $el('#saved').textContent = 'Saved.';
    say(wasNew ? 'Note created.' : 'Note saved.');
    if (wasNew) history.replaceState(null, '', `notes.html?id=${encodeURIComponent(saved.id)}`);
  }

  function resetDelete() {
    window.clearTimeout(armTimer);
    const del = $button('#delete');
    del.removeAttribute('data-armed');
    const label = del.querySelector('.btn__label');
    if (label) label.textContent = 'Delete';
  }

  /** The first press arms the button, the second (within a few seconds) deletes. */
  async function remove() {
    const target = open;
    if (!target || busy) return;
    const del = $button('#delete');
    if (del.getAttribute('data-armed') !== 'yes') {
      del.setAttribute('data-armed', 'yes');
      const label = del.querySelector('.btn__label');
      if (label) label.textContent = 'Press again to delete';
      armTimer = window.setTimeout(resetDelete, 4000);
      return;
    }
    resetDelete();
    busy = true;
    const result = await Kit.request('DELETE', `/notes/${encodeURIComponent(target.id)}`);
    busy = false;
    if (!result.ok) {
      formError(result.error.message);
      return;
    }
    notes = notes.filter((n) => n.id !== target.id);
    fill(null);
    history.replaceState(null, '', 'notes.html');
    say('Note deleted. Flashcard decks made from it are kept.');
  }

  function newNote() {
    if (!confirmDiscard('You have changes that are not saved. Discard them?')) return;
    fill(null);
    history.replaceState(null, '', 'notes.html');
    $input('#title').focus();
  }

  /* ---------- Start ---------- */

  async function start() {
    if (CONFIG.useMock) {
      block('Notes need the live server', 'Your notes are kept on the server, so the demo has none to show. Connect the backend to use them.');
      return;
    }
    const user = await Shell.loadUser();
    if (!user.ok) {
      if (user.error.code === 'unauthorized') {
        Shell.redirectToLogin();
        return;
      }
      showError({ code: 'server', message: user.error.message });
      return;
    }
    Shell.setUser(user.data.name);
    if (user.data.role !== 'student') {
      block('Notes are for students', 'Teachers and admins don\'t keep study notes here.');
      return;
    }
    say('Loading your notes…');
    const ok = await loadList();
    say('');
    $el('#content').hidden = false;
    if (!ok) return;
    $el('#error').hidden = true;
    fill(null);
    const wanted = new URLSearchParams(window.location.search).get('id');
    if (wanted) await openNote(wanted);
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'notes' });
    $el('#form').addEventListener('submit', (event) => {
      event.preventDefault();
      void save();
    });
    $textarea('#body').addEventListener('input', syncEditor);
    $input('#title').addEventListener('input', syncEditor);
    $button('#delete').addEventListener('click', () => void remove());
    $button('#new-note').addEventListener('click', newNote);
    $button('#retry').addEventListener('click', () => void start());
    window.addEventListener('beforeunload', (event) => {
      if (!$el('#content').hidden && dirty()) event.preventDefault();
    });
    document.body.classList.remove('is-booting');
    void start();
  }

  boot();
})();
