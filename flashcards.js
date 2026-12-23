// @ts-check
/**
 * M3taLearn — Flashcards (students).
 *
 * Works the way a notebook-based study tool does: the student picks one of their own notes, the server makes cards from that
 * note only, and every generated card shows the line of the note it came from. Cards are then studied with spaced repetition:
 * the student says how well they remembered, and the server decides when the card comes back. This page never sends a due
 * date or an interval, only the rating.
 *
 * Needs (loaded first): config.js, scene.js, shell.js, math.js, studykit.js.
 * Live only: decks live on the server, so in demo mode this page says so.
 */
(() => {
  'use strict';

  /**
   * @typedef {'again' | 'hard' | 'good' | 'easy'} Rating
   * @typedef {'ai' | 'basic' | 'you'} Origin
   * @typedef {{ id: string, title: string, noteId: string | null, noteTitle: string | null, total: number, due: number, fresh: number }} Deck
   * @typedef {{ id: string, front: string, back: string, quote: string | null, origin: Origin, reps: number, dueAt: string | null }} Card
   * @typedef {{ id: string, front: string, back: string, quote: string | null, state: 'new' | 'due' }} StudyCard
   * @typedef {{ deck: Deck | null, created: number, dropped: number, duplicates: number, mode: 'ai' | 'basic' }} Generated
   * @typedef {{ id: string, title: string }} NoteOption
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
   * @typedef {{ inline: (text: string) => DocumentFragment }} MathApi
   * @typedef {{ ok: true, data: unknown } | { ok: false, error: ApiError }} Reply
   * @typedef {{
   *   request: (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs?: number) => Promise<Reply>,
   *   fail: (code: 'server') => { ok: false, error: ApiError },
   *   rec: (raw: unknown, what: string) => Record<string, unknown>,
   *   str: (raw: unknown, what: string) => string,
   *   strOrNull: (raw: unknown, what: string) => string | null,
   *   num: (raw: unknown, what: string) => number,
   *   list: (raw: unknown, what: string) => unknown[],
   *   $el: (selector: string) => HTMLElement,
   *   $button: (selector: string) => HTMLButtonElement,
   *   $input: (selector: string) => HTMLInputElement,
   *   $textarea: (selector: string) => HTMLTextAreaElement,
   *   $select: (selector: string) => HTMLSelectElement,
   *   when: (iso: string) => string,
   *   plural: (n: number, one: string, many: string) => string
   * }} StudyApi
   */

  const shared = /** @type {SharedConfig | undefined} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {ShellApi | undefined} */ (Reflect.get(window, 'M3Shell'));
  const study = /** @type {StudyApi | undefined} */ (Reflect.get(window, 'M3Study'));
  if (!shared || !shell || !study) throw new Error('config.js, shell.js and studykit.js must load before flashcards.js');
  const CONFIG = shared;
  const Shell = shell;
  const Kit = study;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const MathView = /** @type {MathApi | undefined} */ (Reflect.get(window, 'M3Math'));
  const { h } = Shell.dom;
  const { $el, $button, $input, $textarea, $select } = Kit;

  const RATINGS = /** @type {readonly Rating[]} */ (['again', 'hard', 'good', 'easy']);
  const ORIGINS = /** @type {readonly Origin[]} */ (['ai', 'basic', 'you']);
  const ORIGIN_LABEL = /** @type {Readonly<Record<Origin, string>>} */ ({ ai: 'Made by AI', basic: 'Basic mode', you: 'Written by you' });
  /** Making cards with a model can take a while. */
  const GENERATE_TIMEOUT_MS = 70_000;

  /** @type {{ notes: NoteOption[], openDeck: { deck: Deck, cards: Card[] } | null, banner: string }} */
  const state = { notes: [], openDeck: null, banner: '' };

  /**
   * @typedef {{ deckId: string, queue: StudyCard[], index: number, tally: Record<Rating, number>, revealed: boolean, sending: boolean }} Session
   */
  /** @type {Session | null} */
  let session = null;
  /** True while a request that changes things is in flight, so a double tap cannot send two. */
  let busy = false;

  /* ======================================================================
     Small helpers
     ====================================================================== */

  /** @param {string} text */
  function say(text) {
    $el('#status').textContent = text;
  }

  /** @param {ApiError} error */
  function showError(error) {
    $el('#error-text').textContent = error.message;
    $el('#error').hidden = false;
  }

  function clearError() {
    $el('#error').hidden = true;
  }

  /** @param {string} title @param {string} text */
  function block(title, text) {
    $el('#blocked-title').textContent = title;
    $el('#blocked-text').textContent = text;
    $el('#blocked').hidden = false;
  }

  /** Text with $maths$ and **bold**, built from DOM nodes (never innerHTML). @param {HTMLElement} node @param {string} text */
  function setRich(node, text) {
    if (MathView) node.replaceChildren(MathView.inline(text));
    else node.textContent = text;
  }

  /** @param {string} label @param {string} className @returns {HTMLButtonElement} */
  function button(label, className) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = className;
    node.append(h('span', 'btn__label', label));
    return node;
  }

  /** @param {HTMLButtonElement} node @param {string} label */
  function setLabel(node, label) {
    const span = node.querySelector('.btn__label');
    if (span) span.textContent = label;
  }

  /**
   * A button that needs two presses within a few seconds, so one slip does not delete anything.
   * @param {HTMLButtonElement} node @param {string} idle @param {() => void} action
   */
  function twoStep(node, idle, action) {
    /** @type {number | undefined} */
    let timer;
    const reset = () => {
      window.clearTimeout(timer);
      node.removeAttribute('data-armed');
      setLabel(node, idle);
    };
    node.addEventListener('click', () => {
      if (node.getAttribute('data-armed') === 'yes') {
        reset();
        action();
        return;
      }
      node.setAttribute('data-armed', 'yes');
      setLabel(node, 'Press again to confirm');
      timer = window.setTimeout(reset, 4000);
    });
  }

  /** @param {string} text @param {string} className @returns {HTMLElement} */
  function badge(text, className) {
    return h('span', `badge ${className}`, text);
  }

  /** @param {number} n @param {string} one @param {string} many */
  const count = (n, one, many) => Kit.plural(n, one, many);

  /* ======================================================================
     Reading what the server sends
     ====================================================================== */

  /** @param {unknown} raw @returns {Deck} */
  function parseDeck(raw) {
    const r = Kit.rec(raw, 'deck');
    return {
      id: Kit.str(r.id, 'id'), title: Kit.str(r.title, 'title'), noteId: Kit.strOrNull(r.noteId, 'noteId'), noteTitle: Kit.strOrNull(r.noteTitle, 'noteTitle'),
      total: Kit.num(r.total, 'total'), due: Kit.num(r.due, 'due'), fresh: Kit.num(r.fresh, 'fresh'),
    };
  }

  /** @param {unknown} raw @returns {Card} */
  function parseCard(raw) {
    const r = Kit.rec(raw, 'card');
    const origin = Kit.str(r.origin, 'origin');
    const found = ORIGINS.find((o) => o === origin);
    if (!found) throw new Error('bad origin');
    return {
      id: Kit.str(r.id, 'id'), front: Kit.str(r.front, 'front'), back: Kit.str(r.back, 'back'), quote: Kit.strOrNull(r.quote, 'quote'),
      origin: found, reps: Kit.num(r.reps, 'reps'), dueAt: Kit.strOrNull(r.dueAt, 'dueAt'),
    };
  }

  /** @param {unknown} raw @returns {StudyCard} */
  function parseStudyCard(raw) {
    const r = Kit.rec(raw, 'study card');
    const s = Kit.str(r.state, 'state');
    if (s !== 'new' && s !== 'due') throw new Error('bad state');
    return { id: Kit.str(r.id, 'id'), front: Kit.str(r.front, 'front'), back: Kit.str(r.back, 'back'), quote: Kit.strOrNull(r.quote, 'quote'), state: s };
  }

  /** @param {unknown} raw @returns {Generated} */
  function parseGenerated(raw) {
    const r = Kit.rec(raw, 'result');
    const mode = Kit.str(r.mode, 'mode');
    if (mode !== 'ai' && mode !== 'basic') throw new Error('bad mode');
    return {
      deck: r.deck === null ? null : parseDeck(r.deck), created: Kit.list(r.created, 'created').length,
      dropped: Kit.num(r.dropped, 'dropped'), duplicates: Kit.num(r.duplicates, 'duplicates'), mode,
    };
  }

  /** @template T @param {Reply} reply @param {(raw: unknown) => T} read @returns {{ ok: true, data: T } | { ok: false, error: ApiError }} */
  function readReply(reply, read) {
    if (!reply.ok) return reply;
    try {
      return { ok: true, data: read(reply.data) };
    } catch {
      return Kit.fail('server');
    }
  }

  /** @param {Generated} out */
  function describeGenerated(out) {
    /** @type {string[]} */
    const parts = [];
    if (out.created > 0) parts.push(`Made ${count(out.created, 'card', 'cards')} from your note.`);
    else parts.push('No new cards were made.');
    if (out.mode === 'basic') parts.push('This is basic mode: questions are built straight from your note\'s own sentences, and no AI was used.');
    else parts.push('Written by AI, and each card was checked against your note.');
    if (out.dropped > 0) parts.push(`${count(out.dropped, 'suggestion was', 'suggestions were')} thrown away because it did not match your note.`);
    if (out.duplicates > 0) parts.push(`${count(out.duplicates, 'question was', 'questions were')} already in the deck.`);
    if (out.created === 0 && out.dropped === 0 && out.duplicates === 0) parts.push('Try a longer note with full sentences, such as definitions.');
    return parts.join(' ');
  }

  /* ======================================================================
     Views and the address bar
     ====================================================================== */

  /** @param {'decks' | 'deck' | 'study'} name */
  function show(name) {
    for (const id of ['decks', 'deck', 'study']) $el(`#view-${id}`).hidden = id !== name;
    const heading = name === 'decks' ? $el('#fc-title') : name === 'deck' ? $el('#deck-heading') : $el('#study-heading');
    heading.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }

  /** @param {string} search */
  function navigate(search) {
    history.pushState(null, '', `flashcards.html${search}`);
    void route();
  }

  async function route() {
    clearError();
    const params = new URLSearchParams(window.location.search);
    const deckId = params.get('deck');
    if (!deckId) {
      session = null;
      await showDecks(params.get('note'));
      return;
    }
    const ok = await loadDeck(deckId);
    if (!ok) return;
    if (params.get('study') === '1') await startStudy(deckId);
    else showDeckView();
  }

  /* ======================================================================
     All decks, and making cards from a note
     ====================================================================== */

  /** @param {string | null} wantedNote */
  async function showDecks(wantedNote) {
    say('Loading your decks…');
    const [decks, notes] = await Promise.all([Kit.request('GET', '/flashcards/decks'), Kit.request('GET', '/notes')]);
    say('');
    const parsedDecks = readReply(decks, (raw) => {
      const r = Kit.rec(raw, 'decks');
      return { decks: Kit.list(r.decks, 'decks').map(parseDeck), limit: Kit.num(r.limit, 'limit') };
    });
    const parsedNotes = readReply(notes, (raw) =>
      Kit.list(Kit.rec(raw, 'notes').notes, 'notes').map((n) => {
        const r = Kit.rec(n, 'note');
        return { id: Kit.str(r.id, 'id'), title: Kit.str(r.title, 'title') };
      }),
    );
    if (!parsedDecks.ok) return showError(parsedDecks.error);
    if (!parsedNotes.ok) return showError(parsedNotes.error);
    state.notes = parsedNotes.data;
    renderMake(wantedNote);
    renderDecks(parsedDecks.data.decks, parsedDecks.data.limit);
    show('decks');
  }

  /** @param {string | null} wantedNote */
  function renderMake(wantedNote) {
    const select = $select('#make-note');
    select.replaceChildren();
    for (const note of state.notes) {
      const option = document.createElement('option');
      option.value = note.id;
      option.textContent = note.title;
      select.append(option);
    }
    if (wantedNote && state.notes.some((n) => n.id === wantedNote)) select.value = wantedNote;
    const none = state.notes.length === 0;
    $el('#make-empty').hidden = !none;
    select.disabled = none;
    $button('#make-go').disabled = none;
    $el('#make-error').textContent = '';
  }

  /** @param {Deck[]} decks @param {number} limit */
  function renderDecks(decks, limit) {
    const ul = $el('#decks');
    ul.replaceChildren();
    for (const deck of decks) {
      const li = document.createElement('li');
      li.className = 'deck';
      const info = h('div', 'deck__info');
      info.append(h('p', 'deck__title', deck.title));
      info.append(h('p', 'deck__meta', `${count(deck.total, 'card', 'cards')} · ${deck.noteId ? (deck.noteTitle ? `from your note “${deck.noteTitle}”` : 'its note was deleted') : 'made by hand'}`));
      const counts = h('div', 'deck__counts');
      counts.append(badge(`${count(deck.due, 'card', 'cards')} due`, ''), badge(`${String(deck.fresh)} new`, ''));
      info.append(counts);
      const actions = h('div', 'actions');
      const study = button(deck.due + deck.fresh > 0 ? 'Study' : 'Nothing due', 'btn btn--primary btn--sm');
      study.disabled = deck.due + deck.fresh === 0;
      study.addEventListener('click', () => navigate(`?deck=${encodeURIComponent(deck.id)}&study=1`));
      const open = button('Open', 'btn btn--secondary btn--sm');
      open.addEventListener('click', () => navigate(`?deck=${encodeURIComponent(deck.id)}`));
      actions.append(study, open);
      li.append(info, actions);
      ul.append(li);
    }
    $el('#decks-empty').hidden = decks.length > 0;
    $el('#decks-count').textContent = `${String(decks.length)} of ${String(limit)} decks`;
  }

  /** Asks the server for cards from a note, then opens the deck. */
  async function makeFromNote() {
    if (busy) return;
    const noteId = $select('#make-note').value;
    const err = $el('#make-error');
    err.textContent = '';
    if (!noteId) {
      err.textContent = 'Pick a note first.';
      return;
    }
    busy = true;
    $button('#make-go').disabled = true;
    say('Reading your note and making cards…');
    const result = readReply(
      await Kit.request('POST', '/flashcards/generate', { noteId, count: Number($select('#make-count').value), focus: $input('#make-focus').value.trim() }, GENERATE_TIMEOUT_MS),
      parseGenerated,
    );
    busy = false;
    $button('#make-go').disabled = false;
    say('');
    if (!result.ok) {
      err.textContent = result.error.message;
      return;
    }
    if (!result.data.deck) {
      err.textContent = describeGenerated(result.data);
      return;
    }
    state.banner = describeGenerated(result.data);
    navigate(`?deck=${encodeURIComponent(result.data.deck.id)}`);
  }

  async function createEmptyDeck() {
    if (busy) return;
    const input = $input('#deck-title');
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    busy = true;
    const result = readReply(await Kit.request('POST', '/flashcards/decks', { title }), parseDeck);
    busy = false;
    if (!result.ok) {
      showError(result.error);
      return;
    }
    input.value = '';
    navigate(`?deck=${encodeURIComponent(result.data.id)}`);
  }

  /* ======================================================================
     One deck
     ====================================================================== */

  /** @param {string} deckId @returns {Promise<boolean>} */
  async function loadDeck(deckId) {
    say('Opening deck…');
    const result = readReply(await Kit.request('GET', `/flashcards/decks/${encodeURIComponent(deckId)}`), (raw) => {
      const r = Kit.rec(raw, 'deck');
      return { deck: parseDeck(r.deck), cards: Kit.list(r.cards, 'cards').map(parseCard) };
    });
    say('');
    if (!result.ok) {
      if (result.error.code === 'rejected') {
        history.replaceState(null, '', 'flashcards.html');
        showError({ code: 'rejected', message: 'That deck no longer exists.' });
        await showDecks(null);
        $el('#error').hidden = false;
      } else showError(result.error);
      return false;
    }
    state.openDeck = result.data;
    return true;
  }

  /** @param {Card} card */
  function dueText(card) {
    if (card.dueAt === null) return 'New';
    return new Date(card.dueAt).getTime() <= Date.now() ? 'Due now' : `Due ${Kit.when(card.dueAt)}`;
  }

  function showDeckView() {
    const open = state.openDeck;
    if (!open) return;
    const { deck, cards } = open;
    $el('#deck-heading').textContent = deck.title;
    $el('#deck-meta').textContent = `${count(deck.total, 'card', 'cards')} · ${String(deck.due)} due · ${String(deck.fresh)} new${deck.noteTitle ? ` · from your note “${deck.noteTitle}”` : ''}`;
    $button('#deck-study').disabled = deck.due + deck.fresh === 0;
    $el('#deck-more').hidden = !(deck.noteId && deck.noteTitle);
    $el('#rename-form').hidden = true;
    const banner = $el('#deck-banner');
    banner.hidden = state.banner === '';
    banner.textContent = state.banner;
    state.banner = '';
    renderCards(cards);
    show('deck');
  }

  /** @param {Card[]} cards */
  function renderCards(cards) {
    const ul = $el('#cards');
    ul.replaceChildren();
    for (const card of cards) ul.append(cardItem(card));
    $el('#cards-empty').hidden = cards.length > 0;
  }

  /** @param {Card} card @returns {HTMLElement} */
  function cardItem(card) {
    const li = document.createElement('li');
    li.className = 'card';
    const row = h('div', 'card__row');
    const front = h('p', 'card__front');
    setRich(front, card.front);
    const tools = h('div', 'card__tools');
    const edit = button('Edit', 'btn btn--ghost btn--sm');
    edit.addEventListener('click', () => li.replaceWith(cardEditor(card)));
    const del = button('Delete', 'btn btn--ghost btn--sm');
    twoStep(del, 'Delete', () => void removeCard(card));
    tools.append(edit, del);
    row.append(front, tools);
    const back = h('p', 'card__back');
    setRich(back, card.back);
    const tags = h('div', 'card__tags');
    tags.append(badge(ORIGIN_LABEL[card.origin], `badge--${card.origin}`), badge(dueText(card), ''));
    li.append(row, back, tags);
    if (card.quote) li.append(h('blockquote', 'card__quote', card.quote));
    return li;
  }

  /** @param {Card} card @returns {HTMLElement} */
  function cardEditor(card) {
    const li = document.createElement('li');
    li.className = 'card';
    const form = document.createElement('form');
    form.className = 'card__edit';
    form.noValidate = true;
    const front = document.createElement('textarea');
    front.rows = 2;
    front.maxLength = 300;
    front.value = card.front;
    front.setAttribute('aria-label', 'Question');
    const back = document.createElement('textarea');
    back.rows = 2;
    back.maxLength = 600;
    back.value = card.back;
    back.setAttribute('aria-label', 'Answer');
    for (const t of [front, back]) {
      const wrap = h('div', 'field');
      wrap.append(t);
      form.append(wrap);
    }
    const error = h('p', 'field__error');
    error.setAttribute('role', 'alert');
    const actions = h('div', 'actions');
    const save = button('Save', 'btn btn--primary btn--sm');
    save.type = 'submit';
    const cancel = button('Cancel', 'btn btn--ghost btn--sm');
    cancel.addEventListener('click', () => form.closest('li')?.replaceWith(cardItem(card)));
    actions.append(save, cancel);
    form.append(error, actions);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void saveCard(card, front.value.trim(), back.value.trim(), error, li);
    });
    li.append(form);
    window.setTimeout(() => front.focus(), 0);
    return li;
  }

  /** @param {Card} card @param {string} front @param {string} back @param {HTMLElement} error @param {HTMLElement} li */
  async function saveCard(card, front, back, error, li) {
    if (busy) return;
    if (!front || !back) {
      error.textContent = 'Both the question and the answer need some text.';
      return;
    }
    busy = true;
    const result = readReply(await Kit.request('PUT', `/flashcards/cards/${encodeURIComponent(card.id)}`, { front, back }), parseCard);
    busy = false;
    if (!result.ok) {
      error.textContent = result.error.message;
      return;
    }
    const open = state.openDeck;
    if (open) open.cards = open.cards.map((c) => (c.id === card.id ? result.data : c));
    li.replaceWith(cardItem(result.data));
  }

  /** @param {Card} card */
  async function removeCard(card) {
    const open = state.openDeck;
    if (!open || busy) return;
    busy = true;
    const result = await Kit.request('DELETE', `/flashcards/cards/${encodeURIComponent(card.id)}`);
    busy = false;
    if (!result.ok) {
      showError(result.error);
      return;
    }
    await loadDeck(open.deck.id);
    showDeckView();
  }

  async function addCard() {
    const open = state.openDeck;
    if (!open || busy) return;
    const front = $textarea('#add-front');
    const back = $textarea('#add-back');
    const error = $el('#add-error');
    error.textContent = '';
    if (!front.value.trim() || !back.value.trim()) {
      error.textContent = 'Write both a question and an answer.';
      return;
    }
    busy = true;
    const result = readReply(await Kit.request('POST', `/flashcards/decks/${encodeURIComponent(open.deck.id)}/cards`, { front: front.value.trim(), back: back.value.trim() }), parseCard);
    busy = false;
    if (!result.ok) {
      error.textContent = result.error.message;
      return;
    }
    front.value = '';
    back.value = '';
    await loadDeck(open.deck.id);
    showDeckView();
    $textarea('#add-front').focus();
  }

  async function renameDeck() {
    const open = state.openDeck;
    if (!open || busy) return;
    const title = $input('#rename-title').value.trim();
    if (!title) return;
    busy = true;
    const result = await Kit.request('PUT', `/flashcards/decks/${encodeURIComponent(open.deck.id)}`, { title });
    busy = false;
    if (!result.ok) {
      showError(result.error);
      return;
    }
    await loadDeck(open.deck.id);
    showDeckView();
  }

  async function deleteDeck() {
    const open = state.openDeck;
    if (!open || busy) return;
    busy = true;
    const result = await Kit.request('DELETE', `/flashcards/decks/${encodeURIComponent(open.deck.id)}`);
    busy = false;
    if (!result.ok) {
      showError(result.error);
      return;
    }
    state.openDeck = null;
    navigate('');
  }

  async function makeMore() {
    const open = state.openDeck;
    if (!open || !open.deck.noteId || busy) return;
    busy = true;
    $button('#deck-more').disabled = true;
    say('Reading your note and making cards…');
    const result = readReply(await Kit.request('POST', '/flashcards/generate', { noteId: open.deck.noteId, count: 10, deckId: open.deck.id }, GENERATE_TIMEOUT_MS), parseGenerated);
    busy = false;
    $button('#deck-more').disabled = false;
    say('');
    if (!result.ok) {
      showError(result.error);
      return;
    }
    state.banner = describeGenerated(result.data);
    await loadDeck(open.deck.id);
    showDeckView();
  }

  /* ======================================================================
     Studying
     ====================================================================== */

  /** @param {string} deckId */
  async function fetchQueue(deckId) {
    return readReply(await Kit.request('GET', `/flashcards/decks/${encodeURIComponent(deckId)}/study?limit=20`), (raw) => {
      const r = Kit.rec(raw, 'study');
      return Kit.list(r.cards, 'cards').map(parseStudyCard);
    });
  }

  /** @param {string} deckId */
  async function startStudy(deckId) {
    say('Getting your cards…');
    const queue = await fetchQueue(deckId);
    say('');
    if (!queue.ok) {
      showError(queue.error);
      return;
    }
    session = { deckId, queue: queue.data, index: 0, tally: { again: 0, hard: 0, good: 0, easy: 0 }, revealed: false, sending: false };
    show('study');
    if (queue.data.length === 0) finishStudy(true);
    else showCard();
  }

  function showCard() {
    if (!session) return;
    const card = session.queue[session.index];
    if (!card) {
      finishStudy(false);
      return;
    }
    session.revealed = false;
    $el('#study-run').hidden = false;
    $el('#study-done').hidden = true;
    $el('#study-error').textContent = '';
    $el('#study-count').textContent = `Card ${String(session.index + 1)} of ${String(session.queue.length)} · ${card.state === 'new' ? 'new' : 'due for review'}`;
    const percent = Math.round((session.index / session.queue.length) * 100);
    const bar = $el('#study-bar');
    bar.setAttribute('aria-valuenow', String(percent));
    $el('#study-fill').style.width = `${String(percent)}%`;
    setRich($el('#flash-front'), card.front);
    $el('#flash-answer').hidden = true;
    $el('#rate').hidden = true;
    $button('#reveal').hidden = false;
    $el('#study-hint').hidden = false;
    $button('#reveal').focus();
  }

  function reveal() {
    if (!session || session.revealed) return;
    const card = session.queue[session.index];
    if (!card) return;
    session.revealed = true;
    setRich($el('#flash-back'), card.back);
    const quote = $el('#flash-quote');
    quote.hidden = card.quote === null;
    quote.textContent = card.quote ?? '';
    $el('#flash-answer').hidden = false;
    $button('#reveal').hidden = true;
    $el('#rate').hidden = false;
    $el('#study-hint').hidden = true;
    const good = document.querySelector('.rate__btn[data-rating="good"]');
    if (good instanceof HTMLButtonElement) good.focus();
  }

  /** @param {Rating} rating */
  async function rate(rating) {
    const current = session;
    if (!current || !current.revealed || current.sending) return;
    const card = current.queue[current.index];
    if (!card) return;
    current.sending = true;
    for (const b of document.querySelectorAll('.rate__btn')) if (b instanceof HTMLButtonElement) b.disabled = true;
    const result = await Kit.request('POST', `/flashcards/cards/${encodeURIComponent(card.id)}/review`, { rating });
    current.sending = false;
    for (const b of document.querySelectorAll('.rate__btn')) if (b instanceof HTMLButtonElement) b.disabled = false;
    // A 409 means this card was already answered (for example in another tab): move on without counting it twice.
    if (!result.ok && result.error.code !== 'conflict') {
      $el('#study-error').textContent = result.error.message;
      return;
    }
    if (result.ok) current.tally[rating] += 1;
    current.index += 1;
    showCard();
  }

  /** @param {boolean} nothing */
  function finishStudy(nothing) {
    if (!session) return;
    const t = session.tally;
    const answered = t.again + t.hard + t.good + t.easy;
    $el('#study-run').hidden = true;
    $el('#study-done').hidden = false;
    $el('#done-title').textContent = nothing ? 'Nothing to study right now' : 'Session finished';
    $el('#done-text').textContent = nothing
      ? 'No cards are due. Come back later, or add more cards to this deck.'
      : `You answered ${count(answered, 'card', 'cards')}.${t.again > 0 ? ' Cards you marked Again come back in 10 minutes.' : ''}`;
    const ul = $el('#done-tally');
    ul.replaceChildren();
    if (!nothing) {
      for (const r of RATINGS) ul.append(h('li', '', `${r[0]?.toUpperCase() ?? ''}${r.slice(1)}: ${String(t[r])}`));
    }
    $button('#done-more').hidden = false;
    $el('#study-heading').focus();
  }

  async function studyMore() {
    if (!session) return;
    await startStudy(session.deckId);
  }

  /** @param {KeyboardEvent} event */
  function onKey(event) {
    if (!session || $el('#view-study').hidden || $el('#study-run').hidden) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
    if (!session.revealed) {
      if (event.key === ' ' && !(target instanceof HTMLButtonElement)) {
        event.preventDefault();
        reveal();
      }
      return;
    }
    const index = ['1', '2', '3', '4'].indexOf(event.key);
    const rating = RATINGS[index];
    if (rating) {
      event.preventDefault();
      void rate(rating);
    }
  }

  /* ======================================================================
     Start
     ====================================================================== */

  async function start() {
    if (CONFIG.useMock) {
      block('Flashcards need the live server', 'Your notes and decks are kept on the server, so the demo has none to show. Connect the backend to use them.');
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
      block('Flashcards are for students', 'Teachers and admins don\'t study flashcards here.');
      return;
    }
    $el('#content').hidden = false;
    await route();
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'flashcards' });
    $el('#make-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void makeFromNote();
    });
    $el('#deck-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void createEmptyDeck();
    });
    $el('#add-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void addCard();
    });
    $el('#rename-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void renameDeck();
    });
    $button('#deck-back').addEventListener('click', () => navigate(''));
    $button('#deck-study').addEventListener('click', () => state.openDeck && navigate(`?deck=${encodeURIComponent(state.openDeck.deck.id)}&study=1`));
    $button('#deck-more').addEventListener('click', () => void makeMore());
    $button('#deck-rename').addEventListener('click', () => {
      const form = $el('#rename-form');
      form.hidden = false;
      const input = $input('#rename-title');
      input.value = state.openDeck ? state.openDeck.deck.title : '';
      input.focus();
    });
    $button('#rename-cancel').addEventListener('click', () => {
      $el('#rename-form').hidden = true;
    });
    twoStep($button('#deck-delete'), 'Delete deck', () => void deleteDeck());
    $button('#study-back').addEventListener('click', () => (state.openDeck ? navigate(`?deck=${encodeURIComponent(state.openDeck.deck.id)}`) : navigate('')));
    $button('#done-back').addEventListener('click', () => (state.openDeck ? navigate(`?deck=${encodeURIComponent(state.openDeck.deck.id)}`) : navigate('')));
    $button('#done-more').addEventListener('click', () => void studyMore());
    $button('#reveal').addEventListener('click', reveal);
    for (const b of document.querySelectorAll('.rate__btn')) {
      if (!(b instanceof HTMLButtonElement)) continue;
      const rating = RATINGS.find((r) => r === b.dataset.rating);
      if (rating) b.addEventListener('click', () => void rate(rating));
    }
    $button('#retry').addEventListener('click', () => void route());
    document.addEventListener('keydown', onKey);
    window.addEventListener('popstate', () => void route());
    document.body.classList.remove('is-booting');
    void start();
  }

  boot();
})();
