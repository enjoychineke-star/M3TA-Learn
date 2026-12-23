// @ts-check
/**
 * M3taLearn — Teacher dashboard.
 *
 * A teacher creates a class and shares its join code. Students join (classes.html). The teacher sees the
 * class average, the weak topic and the strong topic, a topic breakdown, and a student list.
 * The server works out every number and decides who may see what. This page only draws them.
 *
 * Needs (loaded first): config.js, scene.js, shell.js, classes-api.js. Demo only: classes-mock.js.
 */
(() => {
  'use strict';

  /**
   * @typedef {'unauthorized' | 'forbidden' | 'network' | 'server' | 'rate' | 'notfound' | 'conflict' | 'invalid'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   * @typedef {{ id: string, name: string, subject: string, studentCount: number }} ClassSummary
   * @typedef {{ name: string, average: number, belowCount: number }} TopicHeadline
   * @typedef {{ name: string, average: number, belowCount: number, attempted: number }} TopicRow
   * @typedef {'on_track' | 'attention' | 'inactive'} Status
   * @typedef {{ id: string, name: string, average: number | null, weakestTopic: string | null, trend: 'up' | 'down' | 'flat', lastActiveDays: number | null, status: Status, reason: string | null }} StudentRow
   * @typedef {{ id: string, name: string, subject: string, code: string, createdAt: string, summary: { studentCount: number, minForStats: number, classAverage: number | null, weakTopic: TopicHeadline | null, strongTopic: TopicHeadline | null }, topics: TopicRow[], students: StudentRow[] }} ClassDetail
   * @typedef {{ id: string, name: string, subject: string, code: string }} CreatedClass
   * @typedef {'name' | 'average' | 'weak' | 'active' | 'status'} SortKey
   *
   * @typedef {{ useMock: boolean, classesUrl: string, requestTimeoutMs: number }} SharedConfig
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
   *   teacher: {
   *     list: () => Promise<Result<ClassSummary[]>>,
   *     detail: (id: string) => Promise<Result<ClassDetail>>,
   *     create: (name: string, subject: string) => Promise<Result<CreatedClass>>,
   *     newCode: (id: string) => Promise<Result<{ code: string }>>,
   *     addSample: (id: string) => Promise<Result<unknown>>
   *   },
   *   isDemo: boolean
   * }} ClassApiShape
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */

  const shared = /** @type {SharedConfig | undefined} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {ShellApi | undefined} */ (Reflect.get(window, 'M3Shell'));
  const api = /** @type {ClassApiShape | undefined} */ (Reflect.get(window, 'M3ClassApi'));
  if (!shared || !shell || !api) throw new Error('config.js, shell.js and classes-api.js must load before teacher.js');
  const Shell = shell;
  const Api = api;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const { h, icon } = Shell.dom;
  const CLASSES_URL = shared.classesUrl;
  const SELECTED_KEY = 'm3ta.teacher.class';
  const NEEDS_HELP_BELOW = 60;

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

  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ======================================================================
     State + views
     ====================================================================== */

  /** @type {ClassSummary[]} */
  let classes = [];
  /** @type {ClassDetail | null} */
  let detail = null;
  /** @type {{ key: SortKey, dir: 1 | -1 }} */
  let sort = { key: 'status', dir: 1 };
  let attentionOnly = false;
  let busy = false;

  const views = { loading: $el('#loading'), error: $el('#error'), blocked: $el('#blocked'), content: $el('#content') };

  /** @param {keyof typeof views} name */
  function show(name) {
    for (const [key, node] of Object.entries(views)) node.hidden = key !== name;
    $el('#new-toggle').hidden = name !== 'content';
  }

  /** @param {string} message */
  function showError(message) {
    $el('#error-text').textContent = message;
    show('error');
  }

  /** @param {number} n @param {string} one @param {string} many @returns {string} */
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  /** @param {number | null} days @returns {string} */
  function lastActive(days) {
    if (days === null) return 'Never';
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return `${days} days ago`;
  }

  /* ======================================================================
     Class tabs
     ====================================================================== */

  function renderTabs() {
    const wrap = $el('#tabs-wrap');
    const tabs = $el('#tabs');
    tabs.replaceChildren();
    wrap.hidden = classes.length === 0;
    for (const c of classes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tab';
      btn.setAttribute('aria-pressed', String(detail?.id === c.id));
      btn.dataset.id = c.id;
      btn.append(h('span', 'tab__name', c.name), h('span', 'tab__count', count(c.studentCount, 'student', 'students')));
      btn.addEventListener('click', () => void selectClass(c.id));
      tabs.append(btn);
    }
  }

  /** @param {string} id */
  function remember(id) {
    try {
      window.sessionStorage.setItem(SELECTED_KEY, id);
    } catch {
      /* not remembered, no harm */
    }
  }

  /** @returns {string | null} */
  function remembered() {
    try {
      return window.sessionStorage.getItem(SELECTED_KEY);
    } catch {
      return null;
    }
  }

  /** @param {string} id @param {{ focus?: boolean }} [options] */
  async function selectClass(id, options = {}) {
    if (busy) return;
    busy = true;
    $el('#status').textContent = 'Loading class…';
    const result = await Api.teacher.detail(id);
    busy = false;
    $el('#status').textContent = '';
    if (!result.ok) return fatal(result.error);
    detail = result.data;
    remember(id);
    // The list's student count goes stale once students join, so refresh it from the detail we just loaded.
    classes = classes.map((c) => (c.id === id ? { ...c, studentCount: result.data.summary.studentCount } : c));
    renderTabs();
    renderClass(result.data);
    void loadAssignments(id);
    if (options.focus) $el('#class-name-heading').focus({ preventScroll: false });
  }

  /** @param {ApiError} error */
  function fatal(error) {
    if (error.code === 'unauthorized') {
      Shell.redirectToLogin();
      return;
    }
    if (error.code === 'forbidden') {
      show('blocked');
      return;
    }
    showError(error.message);
  }

  /* ======================================================================
     One class
     ====================================================================== */

  /** @param {ClassDetail} d */
  function renderClass(d) {
    $el('#no-classes').hidden = true;
    $el('#class-view').hidden = false;
    $el('#class-name-heading').textContent = d.name;
    $el('#class-meta').textContent = `${d.subject} · ${count(d.summary.studentCount, 'student', 'students')}`;
    $el('#join-code').textContent = d.code;
    resetNewCode();
    renderHeads(d);
    renderTopics(d);
    renderStudents(d);
  }

  /** @param {ClassDetail} d */
  function renderHeads(d) {
    const s = d.summary;
    const wait = $el('#heads-wait');
    const ready = s.classAverage !== null;
    $el('#head-avg').textContent = ready ? `${s.classAverage}%` : '—';
    $el('#head-avg-note').textContent = ready ? `across ${count(s.studentCount, 'student', 'students')}` : '';
    $el('#head-weak').textContent = s.weakTopic ? s.weakTopic.name : '—';
    $el('#head-weak-note').textContent = s.weakTopic ? `${s.weakTopic.average}% average · ${count(s.weakTopic.belowCount, 'student is', 'students are')} below ${NEEDS_HELP_BELOW}%` : '';
    $el('#head-strong').textContent = s.strongTopic ? s.strongTopic.name : '—';
    $el('#head-strong-note').textContent = s.strongTopic ? `${s.strongTopic.average}% average` : '';
    wait.hidden = ready;
    if (!ready) {
      wait.textContent = `Class results appear once ${s.minForStats} students have joined (${s.studentCount} so far). This keeps one student's score from standing in for the whole class.`;
    }
  }

  /** @param {ClassDetail} d */
  function renderTopics(d) {
    const card = $el('#topics-card');
    const host = $el('#topics');
    host.replaceChildren();
    card.hidden = d.topics.length === 0;
    const ordered = [...d.topics].sort((a, b) => a.average - b.average || a.name.localeCompare(b.name));
    ordered.forEach((t, index) => {
      const li = document.createElement('li');
      li.className = 'topic';
      li.setAttribute('aria-label', `${t.name}: ${t.average}% average, ${count(t.belowCount, 'student', 'students')} below ${NEEDS_HELP_BELOW}%`);
      const name = h('span', 'topic__name', t.name);
      if (index === 0 && ordered.length > 1) name.append(h('span', 'tag tag--weak', 'Weakest'));
      if (index === ordered.length - 1 && ordered.length > 1) name.append(h('span', 'tag tag--strong', 'Strongest'));
      const track = h('span', 'meter');
      track.setAttribute('aria-hidden', 'true');
      const fill = h('span', index === 0 && ordered.length > 1 ? 'meter__fill meter__fill--weak' : 'meter__fill');
      track.append(fill);
      li.append(name, track, h('span', 'topic__avg', `${t.average}%`), h('span', 'topic__below', t.belowCount === 0 ? 'none below 60%' : `${t.belowCount} below 60%`));
      host.append(li);
      if (reducedMotion()) fill.style.setProperty('width', `${t.average}%`);
      else requestAnimationFrame(() => requestAnimationFrame(() => fill.style.setProperty('width', `${t.average}%`)));
    });
  }

  /* ----------------------------- Students ----------------------------- */

  /** @type {{ key: SortKey, label: string }[]} */
  const COLUMNS = [
    { key: 'name', label: 'Student' },
    { key: 'average', label: 'Average' },
    { key: 'weak', label: 'Needs help with' },
    { key: 'active', label: 'Last active' },
    { key: 'status', label: 'Status' },
  ];
  /** @type {Record<Status, number>} */
  const STATUS_RANK = { attention: 0, inactive: 1, on_track: 2 };
  /** @type {Record<Status, string>} */
  const STATUS_TEXT = { attention: 'Needs attention', inactive: 'Inactive', on_track: 'On track' };
  /** @type {Record<StudentRow['trend'], string>} */
  const TREND_TEXT = { up: 'rising', down: 'falling', flat: 'steady' };

  /** @param {StudentRow} a @param {StudentRow} b @returns {number} */
  function compare(a, b) {
    /** @param {number | null} x @param {number | null} y */
    const nullsLast = (x, y) => (x === null ? (y === null ? 0 : 1) : y === null ? -1 : x - y);
    switch (sort.key) {
      case 'name': return a.name.localeCompare(b.name) * sort.dir;
      case 'average': return nullsLast(a.average, b.average) * sort.dir;
      case 'weak': return (a.weakestTopic ?? '~').localeCompare(b.weakestTopic ?? '~') * sort.dir;
      case 'active': return nullsLast(a.lastActiveDays, b.lastActiveDays) * sort.dir;
      default: return ((STATUS_RANK[a.status] - STATUS_RANK[b.status]) || nullsLast(a.average, b.average)) * sort.dir;
    }
  }

  function renderHead() {
    const row = $el('#students-head');
    row.replaceChildren();
    for (const col of COLUMNS) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.setAttribute('aria-sort', sort.key === col.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sortbtn';
      btn.append(h('span', undefined, col.label));
      if (sort.key === col.key) btn.append(icon(sort.dir === 1 ? 'i-up' : 'i-down'));
      btn.addEventListener('click', () => {
        sort = sort.key === col.key ? { key: col.key, dir: sort.dir === 1 ? -1 : 1 } : { key: col.key, dir: 1 };
        if (detail) renderStudents(detail);
        const again = Array.from($el('#students-head').querySelectorAll('button')).find((b) => b.textContent?.trim() === col.label);
        again?.focus();
      });
      th.append(btn);
      row.append(th);
    }
  }

  /** @param {ClassDetail} d */
  function renderStudents(d) {
    const needing = d.students.filter((s) => s.status !== 'on_track').length;
    $el('#students-sub').textContent = d.students.length === 0
      ? 'Nobody has joined yet'
      : `${count(d.students.length, 'student', 'students')}${needing > 0 ? ` · ${needing} ${needing === 1 ? 'needs' : 'need'} attention` : ' · everyone is on track'}`;

    const wrap = $el('#attention-wrap');
    wrap.hidden = needing === 0;
    if (needing === 0) attentionOnly = false;
    $input('#attention-only').checked = attentionOnly;
    $el('#attention-label').textContent = `Needs attention only (${needing})`;

    const empty = $el('#students-empty');
    const tableWrap = $el('#table-wrap');
    empty.hidden = d.students.length > 0;
    tableWrap.hidden = d.students.length === 0;
    if (d.students.length === 0) {
      $el('#students-empty-text').textContent = `No students yet. Share the code ${d.code} and they will appear here as they join.`;
      $el('#add-sample').hidden = !Api.isDemo;
      return;
    }

    renderHead();
    const body = $el('#students-body');
    body.replaceChildren();
    const rows = d.students.filter((s) => !attentionOnly || s.status !== 'on_track').sort(compare);
    for (const s of rows) {
      const tr = document.createElement('tr');
      tr.className = `row row--${s.status}`;
      const name = document.createElement('th');
      name.scope = 'row';
      name.textContent = s.name;

      const avg = document.createElement('td');
      if (s.average === null) {
        avg.textContent = 'No quizzes yet';
      } else {
        const trend = h('span', `trend trend--${s.trend}`);
        trend.append(icon(`i-${s.trend}`), h('span', 'sr-only', TREND_TEXT[s.trend]));
        avg.append(h('strong', 'avg', `${s.average}%`), trend);
      }

      const weak = document.createElement('td');
      weak.textContent = s.weakestTopic ?? '—';

      const active = document.createElement('td');
      active.textContent = lastActive(s.lastActiveDays);

      const status = document.createElement('td');
      const chip = h('span', `chip chip--${s.status}`);
      chip.append(icon(s.status === 'on_track' ? 'i-check' : 'i-alert'), h('span', undefined, STATUS_TEXT[s.status]));
      status.append(chip);
      if (s.reason) status.append(h('span', 'reason', s.reason));

      tr.append(name, avg, weak, active, status);
      body.append(tr);
    }
  }

  /** @param {string} classId */
  async function loadAssignments(classId) {
    const listWrap = document.querySelector('#assignments-items');
    const emptyMsg = document.querySelector('#assignments-empty');
    if (!listWrap || !emptyMsg) return;
    if (!Reflect.has(Api.teacher, 'listAssignments')) return;
    const res = await Api.teacher.listAssignments(classId);
    if (!res.ok || !res.data?.assignments?.length) {
      listWrap.hidden = true;
      emptyMsg.hidden = false;
      return;
    }
    emptyMsg.hidden = true;
    listWrap.replaceChildren();
    listWrap.hidden = false;
    for (const a of res.data.assignments) {
      const li = h('li', 'assignment-item');
      li.style.cssText = 'padding:0.75rem;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:8px;display:flex;justify-content:space-between;align-items:center;';
      const left = h('div');
      const title = h('strong', '', a.title);
      title.style.display = 'block';
      const meta = h('span', '', `Topic: ${a.topicId} · Due: ${new Date(a.dueDate).toLocaleDateString()}`);
      meta.style.cssText = 'font-size:0.8rem;color:#94a3b8;';
      left.appendChild(title);
      left.appendChild(meta);
      li.appendChild(left);
      listWrap.appendChild(li);
    }
  }

  /* ======================================================================
     Join code actions
     ====================================================================== */

  /** @param {string} text @param {string} done */
  async function copyText(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      Shell.toast(done);
    } catch {
      // Clipboard access can be blocked (some browsers, some pages): select the code so Ctrl+C works.
      const code = $el('#join-code');
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      Shell.toast('Copying is blocked here. The code is selected: press Ctrl+C.');
    }
  }

  /** @returns {string} */
  function inviteLink() {
    const url = new URL(CLASSES_URL, window.location.href);
    url.search = '';
    url.hash = '';
    if (detail) url.searchParams.set('code', detail.code);
    return url.toString();
  }

  /** "New code" asks twice, because it stops the old code working. */
  let confirmTimer = 0;
  function resetNewCode() {
    window.clearTimeout(confirmTimer);
    $el('#new-code-label').textContent = 'New code';
    $button('#new-code').removeAttribute('data-confirm');
  }

  async function newCode() {
    if (!detail || busy) return;
    const btn = $button('#new-code');
    if (btn.dataset.confirm !== 'yes') {
      btn.dataset.confirm = 'yes';
      $el('#new-code-label').textContent = 'Confirm: old code stops working';
      confirmTimer = window.setTimeout(resetNewCode, 6000);
      return;
    }
    resetNewCode();
    busy = true;
    btn.disabled = true;
    const result = await Api.teacher.newCode(detail.id);
    busy = false;
    btn.disabled = false;
    if (!result.ok) {
      if (result.error.code === 'unauthorized') Shell.redirectToLogin();
      else Shell.toast(result.error.message);
      return;
    }
    detail = { ...detail, code: result.data.code };
    $el('#join-code').textContent = result.data.code;
    Shell.toast('New code ready. The old one no longer works.');
  }

  /* ======================================================================
     Create a class
     ====================================================================== */

  /** @param {boolean} open */
  function setCreateOpen(open) {
    $el('#create').hidden = !open;
    $el('#new-toggle').setAttribute('aria-expanded', String(open));
    if (open) $input('#class-name').focus();
  }

  /** @param {string} id @param {string} message */
  function setFieldError(id, message) {
    const input = $input(`#${id}`);
    $el(`#${id}-error`).textContent = message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  async function submitCreate() {
    if (busy) return;
    const name = $input('#class-name').value.trim();
    const subject = $input('#class-subject').value.trim();
    setFieldError('class-name', name.length < 2 ? 'Give the class a name of at least 2 characters.' : name.length > 60 ? 'Keep the name to 60 characters or fewer.' : '');
    setFieldError('class-subject', subject.length < 2 ? 'Enter the subject, for example Mathematics.' : subject.length > 40 ? 'Keep the subject to 40 characters or fewer.' : '');
    if (name.length < 2 || name.length > 60) return void $input('#class-name').focus();
    if (subject.length < 2 || subject.length > 40) return void $input('#class-subject').focus();

    busy = true;
    const submit = $button('#create-submit');
    submit.disabled = true;
    $el('#status').textContent = 'Creating your class…';
    const result = await Api.teacher.create(name, subject);
    busy = false;
    submit.disabled = false;
    $el('#status').textContent = '';
    if (!result.ok) {
      if (result.error.code === 'unauthorized') Shell.redirectToLogin();
      else if (result.error.code === 'forbidden') show('blocked');
      else Shell.toast(result.error.message);
      return;
    }
    $form('#create').reset();
    setCreateOpen(false);
    $el('#new-toggle').focus();
    const list = await Api.teacher.list();
    if (list.ok) classes = list.data;
    await selectClass(result.data.id, { focus: true });
    Shell.toast(`Class created. Share the code ${result.data.code} with your students.`);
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
    if (user.data.role !== 'teacher') {
      $el('#status').textContent = '';
      show('blocked');
      return;
    }
    const list = await Api.teacher.list();
    $el('#status').textContent = '';
    if (!list.ok) return fatal(list.error);
    classes = list.data;
    show('content');
    renderTabs();
    const first = classes.find((c) => c.id === remembered()) ?? classes[0];
    if (!first) {
      $el('#class-view').hidden = true;
      $el('#no-classes').hidden = false;
      return;
    }
    await selectClass(first.id);
    $el('#teacher-title').focus({ preventScroll: true });
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'teacher' });

    $button('#retry').addEventListener('click', () => void load());
    $button('#new-toggle').addEventListener('click', () => setCreateOpen($el('#create').hidden));
    $button('#empty-create').addEventListener('click', () => setCreateOpen(true));
    $button('#create-cancel').addEventListener('click', () => {
      setCreateOpen(false);
      $form('#create').reset();
      setFieldError('class-name', '');
      setFieldError('class-subject', '');
      $el('#new-toggle').focus();
    });
    $form('#create').addEventListener('submit', (event) => {
      event.preventDefault();
      void submitCreate();
    });
    $form('#create').addEventListener('keydown', (event) => {
      if (event.key === 'Escape') $button('#create-cancel').click();
    });
    $button('#copy-code').addEventListener('click', () => void copyText(detail?.code ?? '', 'Join code copied.'));
    $button('#copy-link').addEventListener('click', () => void copyText(inviteLink(), 'Invite link copied.'));
    $button('#new-code').addEventListener('click', () => void newCode());
    $button('#new-code').addEventListener('blur', () => window.setTimeout(resetNewCode, 150));
    $input('#attention-only').addEventListener('change', (event) => {
      attentionOnly = event.target instanceof HTMLInputElement && event.target.checked;
      if (detail) renderStudents(detail);
    });
    $button('#add-sample').addEventListener('click', () => {
      if (!detail) return;
      const id = detail.id;
      void Api.teacher.addSample(id).then(async (result) => {
        if (!result.ok) {
          Shell.toast(result.error.message);
          return;
        }
        await selectClass(id);
        Shell.toast('Sample students added.');
      });
    });

    // Phase 2: Bulk CSV Roster Ingestion & Class Assignments
    const modalCsv = /** @type {HTMLDialogElement | null} */ (document.querySelector('#modal-import-csv'));
    const modalAssign = /** @type {HTMLDialogElement | null} */ (document.querySelector('#modal-assignment'));

    const btnImportCsv = document.querySelector('#btn-import-csv');
    if (btnImportCsv && modalCsv) {
      btnImportCsv.addEventListener('click', () => modalCsv.showModal());
    }
    const btnCancelCsv = document.querySelector('#btn-cancel-csv');
    if (btnCancelCsv && modalCsv) {
      btnCancelCsv.addEventListener('click', () => modalCsv.close());
    }
    const formCsv = document.querySelector('#form-import-csv');
    if (formCsv && modalCsv) {
      formCsv.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!detail) return;
        const csvArea = /** @type {HTMLTextAreaElement | null} */ (document.querySelector('#csv-text'));
        if (!csvArea || !csvArea.value.trim()) return;
        const res = await Api.teacher.importRosterCsv(detail.id, csvArea.value.trim());
        modalCsv.close();
        if (res.ok) {
          Shell.toast(`Imported ${res.data.importedCount} new students (${res.data.existingCount} already enrolled).`);
          csvArea.value = '';
          await selectClass(detail.id);
        } else {
          Shell.toast(res.error.message || 'Failed to import roster');
        }
      });
    }

    const btnNewAssign = document.querySelector('#btn-new-assignment');
    if (btnNewAssign && modalAssign) {
      btnNewAssign.addEventListener('click', () => modalAssign.showModal());
    }
    const btnCancelAssign = document.querySelector('#btn-cancel-assignment');
    if (btnCancelAssign && modalAssign) {
      btnCancelAssign.addEventListener('click', () => modalAssign.close());
    }
    const formAssign = document.querySelector('#form-assignment');
    if (formAssign && modalAssign) {
      formAssign.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!detail) return;
        const titleInput = /** @type {HTMLInputElement | null} */ (document.querySelector('#assign-title'));
        const topicInput = /** @type {HTMLInputElement | null} */ (document.querySelector('#assign-topic'));
        const dueInput = /** @type {HTMLInputElement | null} */ (document.querySelector('#assign-due'));
        const instrInput = /** @type {HTMLTextAreaElement | null} */ (document.querySelector('#assign-instructions'));
        if (!titleInput || !topicInput || !dueInput) return;
        const res = await Api.teacher.createAssignment(detail.id, {
          title: titleInput.value.trim(),
          topicId: topicInput.value.trim(),
          dueDate: new Date(dueInput.value).toISOString(),
          instructions: instrInput?.value.trim() || undefined,
        });
        modalAssign.close();
        if (res.ok) {
          Shell.toast('Assignment created successfully.');
          formAssign.reset();
          await loadAssignments(detail.id);
        } else {
          Shell.toast(res.error.message || 'Failed to create assignment');
        }
      });
    }

    document.body.classList.remove('is-booting');
    void load();
  }

  boot();
})();
