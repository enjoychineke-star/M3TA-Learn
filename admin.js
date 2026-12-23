// @ts-check
/**
 * M3taLearn — Admin dashboard.
 *
 * One page, seven tabs: Schools, Teachers, Students, Subscriptions, Revenue, Reports and Announcements, with a
 * summary strip on top and a log of recent admin activity underneath.
 *
 * The server decides who is an admin and checks it on every request; this page only shows a "blocked" message to
 * anyone else. Lists are searched, filtered, sorted and paged by the server, 20 rows at a time.
 * Everything from the API is validated in admin-api.js, and nothing from it is ever put into the page as HTML.
 *
 * Needs (loaded first): config.js, scene.js, shell.js, admin-api.js, csv.js. Demo only: admin-mock.js.
 */
(() => {
  'use strict';

  /**
   * @typedef {'unauthorized' | 'forbidden' | 'network' | 'server' | 'rate' | 'notfound' | 'conflict' | 'invalid'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   * @typedef {'free' | 'pro' | 'school' | 'campus'} Plan
   * @typedef {'active' | 'trial' | 'suspended'} AccountStatus
   * @typedef {'active' | 'trialing' | 'past_due' | 'canceled'} SubStatus
   * @typedef {{ q: string, status: string, filter: string, sort: string, dir: 'asc' | 'desc', page: number }} Query
   * @typedef {{ currency: string, schools: { total: number, active: number }, teachers: { total: number, active: number }, students: { total: number, activeThisWeek: number }, mrrCents: number }} Overview
   * @typedef {{ id: string, name: string, city: string, country: string, plan: Plan, status: AccountStatus, seats: number, teachers: number, students: number, avgScore: number | null, createdAt: string }} SchoolRow
   * @typedef {{ id: string, name: string, school: string, schoolId: string, classes: number, students: number, lastActiveDays: number, status: AccountStatus }} TeacherRow
   * @typedef {{ id: string, name: string, school: string | null, grade: string, average: number | null, lastActiveDays: number, plan: Plan, status: AccountStatus }} StudentRow
   * @typedef {{ id: string, subscriber: string, type: 'school' | 'student', plan: Plan, seats: number, amountCents: number, status: SubStatus, renewsAt: string | null }} SubscriptionRow
   * @typedef {{ currency: string, months: Array<{ month: string, label: string, amountCents: number }>, byPlan: Array<{ plan: Plan, label: string, amountCents: number, subscribers: number }>, mrrCents: number, arrCents: number, arpuCents: number, growthPct: number, churnPct: number, pastDueCount: number, atRiskCents: number }} Revenue
   * @typedef {'schools' | 'teachers' | 'students' | 'subscriptions' | 'revenue'} ReportType
   * @typedef {'30d' | '90d' | '12m' | 'all'} ReportRange
   * @typedef {{ title: string, columns: string[], rows: Array<Array<string | number>>, generatedAt: string }} Report
   * @typedef {'everyone' | 'teachers' | 'students' | 'school'} Audience
   * @typedef {{ id: string, title: string, body: string, audience: Audience, audienceLabel: string, level: 'info' | 'important', status: 'live' | 'withdrawn', createdAt: string, createdBy: string, reach: number }} Announcement
   * @typedef {{ title: string, body: string, audience: Audience, schoolId?: string, level: 'info' | 'important' }} AnnouncementInput
   * @typedef {{ id: string, at: string, actor: string, action: string }} AuditEntry
   * @typedef {{ id: string, name: string }} SchoolOption
   * @typedef {'schools' | 'teachers' | 'students'} PeopleKind
   * @typedef {'schools' | 'teachers' | 'students' | 'subscriptions' | 'revenue' | 'reports' | 'announcements'} TabId
   *
   * @typedef {{
   *   mount: (o: { current: string }) => void,
   *   loadUser: () => Promise<{ ok: true, data: { name: string, role: 'student' | 'teacher' | 'admin' } } | { ok: false, error: { code: string, message: string } }>,
   *   setUser: (name: string) => void,
   *   toast: (message: string) => void,
   *   redirectToLogin: () => void,
   *   dom: { h: (tag: string, className?: string, text?: string) => HTMLElement, icon: (id: string) => SVGSVGElement }
   * }} ShellApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => unknown }} SceneApi
   * @typedef {{ toCsv: (columns: string[], rows: Array<Array<string | number>>) => string }} CsvApi
   * @typedef {{ teacherUrl: string, dashboardUrl: string }} UrlConfig
   * @typedef {{
   *   overview: () => Promise<Result<Overview>>,
   *   schools: (q: Query) => Promise<Result<Page<SchoolRow>>>,
   *   teachers: (q: Query) => Promise<Result<Page<TeacherRow>>>,
   *   students: (q: Query) => Promise<Result<Page<StudentRow>>>,
   *   subscriptions: (q: Query) => Promise<Result<Page<SubscriptionRow>>>,
   *   schoolOptions: () => Promise<Result<SchoolOption[]>>,
   *   setStatus: (kind: PeopleKind, id: string, status: 'active' | 'suspended') => Promise<Result<{ id: string, status: 'active' | 'suspended' }>>,
   *   revenue: () => Promise<Result<Revenue>>,
   *   report: (type: ReportType, range: ReportRange) => Promise<Result<Report>>,
   *   announcements: { list: () => Promise<Result<Announcement[]>>, publish: (i: AnnouncementInput) => Promise<Result<Announcement>>, withdraw: (id: string) => Promise<Result<Announcement>> },
   *   audit: () => Promise<Result<AuditEntry[]>>
   * }} AdminApiShape
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */
  /**
   * @template T
   * @typedef {{ items: T[], total: number, page: number, pageSize: number }} Page
   */

  const shell = /** @type {ShellApi | undefined} */ (Reflect.get(window, 'M3Shell'));
  const api = /** @type {AdminApiShape | undefined} */ (Reflect.get(window, 'M3AdminApi'));
  const csvApi = /** @type {CsvApi | undefined} */ (Reflect.get(window, 'M3Csv'));
  if (!shell || !api || !csvApi) throw new Error('shell.js, admin-api.js and csv.js must load before admin.js');
  const Shell = shell;
  const Api = api;
  const Csv = csvApi;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const urls = /** @type {UrlConfig} */ (Reflect.get(window, 'M3Config'));
  const { h, icon } = Shell.dom;

  /* ======================================================================
     Small helpers
     ====================================================================== */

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

  /** @param {string} selector @returns {HTMLSelectElement} */
  function $select(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLSelectElement)) throw new Error(`Not a select: ${selector}`);
    return node;
  }

  /** @param {string} selector @returns {HTMLTextAreaElement} */
  function $area(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLTextAreaElement)) throw new Error(`Not a textarea: ${selector}`);
    return node;
  }

  /** @param {string} selector @returns {HTMLFormElement} */
  function $form(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLFormElement)) throw new Error(`Not a form: ${selector}`);
    return node;
  }

  /** @param {string} tag @param {string} [className] @returns {HTMLElement} */
  function make(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  /** A button that holds an optional icon and a label. @param {string} className @param {string} label @param {string} [iconId] @returns {HTMLButtonElement} */
  function button(className, label, iconId) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = className;
    if (iconId) node.append(icon(iconId));
    node.append(h('span', 'btn__label', label));
    return node;
  }

  let currency = 'USD';
  const countFmt = new Intl.NumberFormat();
  const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const dateTimeFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  /** @param {number} cents @param {boolean} [exact] @returns {string} */
  function money(cents, exact = false) {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: exact ? 2 : 0 }).format(cents / 100);
  }

  /** @param {number} days @returns {string} */
  function ago(days) {
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return `${days} days ago`;
  }

  /** @param {string} iso @returns {string} */
  const shortDate = (iso) => dateFmt.format(new Date(iso));

  /* ======================================================================
     Page states
     ====================================================================== */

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

  /** @param {ApiError} error @returns {boolean} true if the page was replaced (sign-in or blocked), so the caller should stop */
  function takesOver(error) {
    if (error.code === 'unauthorized') {
      Shell.redirectToLogin();
      return true;
    }
    if (error.code === 'forbidden') {
      show('blocked');
      return true;
    }
    return false;
  }

  /* ======================================================================
     Summary strip + activity log
     ====================================================================== */

  /** @param {Overview} o */
  function renderOverview(o) {
    currency = o.currency;
    $el('#kpi-schools-value').textContent = countFmt.format(o.schools.total);
    $el('#kpi-schools-note').textContent = `${countFmt.format(o.schools.active)} active`;
    $el('#kpi-teachers-value').textContent = countFmt.format(o.teachers.total);
    $el('#kpi-teachers-note').textContent = `${countFmt.format(o.teachers.active)} active`;
    $el('#kpi-students-value').textContent = countFmt.format(o.students.total);
    $el('#kpi-students-note').textContent = `${countFmt.format(o.students.activeThisWeek)} active this week`;
    $el('#kpi-mrr-value').textContent = money(o.mrrCents);
    $el('#kpi-mrr-note').textContent = 'per month, from paid plans';
  }

  async function refreshOverview() {
    const result = await Api.overview();
    if (result.ok) renderOverview(result.data);
    else if (!takesOver(result.error)) Shell.toast(result.error.message);
  }

  /** @param {AuditEntry[]} entries */
  function renderActivity(entries) {
    const list = $el('#activity');
    list.replaceChildren();
    if (entries.length === 0) {
      list.append(h('li', undefined, 'Nothing yet.'));
      return;
    }
    for (const e of entries) {
      const li = document.createElement('li');
      const time = document.createElement('time');
      time.dateTime = e.at;
      time.textContent = dateTimeFmt.format(new Date(e.at));
      const text = h('span', 'log__text');
      text.append(h('span', 'log__actor', e.actor), document.createTextNode(` ${e.action}`));
      li.append(time, text);
      list.append(li);
    }
  }

  async function refreshActivity() {
    const result = await Api.audit();
    if (result.ok) renderActivity(result.data);
    else takesOver(result.error);
  }

  /** Called after any change: the numbers on top and the log move. */
  function afterChange() {
    void refreshOverview();
    void refreshActivity();
  }

  /* ======================================================================
     Chips
     ====================================================================== */

  /** @type {Readonly<Record<string, [string, string]>>} value → [label, icon] */
  const STATUS_CHIP = Object.freeze({
    active: ['Active', 'i-check'],
    trial: ['Trial', 'i-clock'],
    trialing: ['Trial', 'i-clock'],
    suspended: ['Suspended', 'i-pause'],
    past_due: ['Past due', 'i-alert'],
    canceled: ['Canceled', 'i-cross'],
  });

  /** @param {string} status @returns {HTMLElement} */
  function statusChip(status) {
    const [label, iconId] = STATUS_CHIP[status] ?? [status, 'i-check'];
    const chip = h('span', `chip chip--${status}`);
    chip.append(icon(iconId ?? 'i-check'), document.createTextNode(label ?? status));
    return chip;
  }

  /** @type {Readonly<Record<Plan, string>>} */
  const PLAN_LABEL = Object.freeze({ free: 'Free', pro: 'Student Pro', school: 'School', campus: 'Campus' });

  /** @param {Plan} plan @returns {HTMLElement} */
  const planChip = (plan) => h('span', 'chip chip--plain', PLAN_LABEL[plan]);

  /* ======================================================================
     School choices (used to filter people and to aim an announcement)
     ====================================================================== */

  /** @type {Promise<SchoolOption[]> | null} */
  let schoolOptionsPromise = null;

  /** @returns {Promise<SchoolOption[]>} Empty if the list could not be loaded; filters then show only "All". */
  function schoolOptions() {
    if (!schoolOptionsPromise) {
      schoolOptionsPromise = Api.schoolOptions().then((result) => {
        if (result.ok) return result.data;
        if (!takesOver(result.error)) Shell.toast(result.error.message);
        schoolOptionsPromise = null;
        return [];
      });
    }
    return schoolOptionsPromise;
  }

  /* ======================================================================
     Lists (Schools, Teachers, Students, Subscriptions)
     ====================================================================== */

  /**
   * @template {{ id: string }} T
   * @typedef {{
   *   key: string,
   *   label: string,
   *   sort?: string,
   *   first?: boolean,
   *   className?: string,
   *   cell: (row: T) => Node | string
   * }} Column
   */

  /**
   * @template {{ id: string }} T
   * @typedef {{
   *   id: string,
   *   noun: string,
   *   searchLabel: string,
   *   searchPlaceholder: string,
   *   statuses: Array<[string, string]>,
   *   filterLabel: string,
   *   filterOptions: () => Promise<Array<[string, string]>>,
   *   defaultSort: string,
   *   columns: Array<Column<T>>,
   *   fetch: (q: Query) => Promise<Result<Page<T>>>,
   *   person?: { kind: PeopleKind, status: (row: T) => AccountStatus, name: (row: T) => string }
   * }} ListOptions
   */

  /**
   * Builds one list tab. The first time the tab is shown it loads; after that `reload()` refreshes the current page.
   * @template {{ id: string }} T
   * @param {ListOptions<T>} o
   * @returns {{ show: () => void, reload: () => Promise<void> }}
   */
  function createList(o) {
    const panel = $el(`#panel-${o.id}`);
    /** @type {Query} */
    const query = { q: '', status: '', filter: '', sort: o.defaultSort, dir: 'asc', page: 1 };
    let loaded = false;
    let token = 0;
    let busy = false;
    /** @type {Map<string, HTMLElement>} */
    const sortHeaders = new Map();

    // Toolbar
    const searchField = h('div', 'field field--search');
    const searchId = `${o.id}-q`;
    const searchLabel = h('label', 'sr-only', o.searchLabel);
    searchLabel.setAttribute('for', searchId);
    const search = document.createElement('input');
    search.type = 'search';
    search.id = searchId;
    search.maxLength = 80;
    search.autocomplete = 'off';
    search.placeholder = o.searchPlaceholder;
    searchField.append(searchLabel, icon('i-search'), search);

    const statusId = `${o.id}-status`;
    const statusField = h('div', 'field');
    const statusLabel = h('label', undefined, 'Status');
    statusLabel.setAttribute('for', statusId);
    const statusSelect = document.createElement('select');
    statusSelect.id = statusId;
    statusSelect.append(new Option('All statuses', ''));
    for (const [value, label] of o.statuses) statusSelect.append(new Option(label, value));
    statusField.append(statusLabel, statusSelect);

    const filterId = `${o.id}-filter`;
    const filterField = h('div', 'field');
    const filterLabel = h('label', undefined, o.filterLabel);
    filterLabel.setAttribute('for', filterId);
    const filterSelect = document.createElement('select');
    filterSelect.id = filterId;
    filterField.append(filterLabel, filterSelect);

    const count = h('p', 'count');
    count.setAttribute('role', 'status');
    count.setAttribute('aria-live', 'polite');
    const toolbar = h('div', 'toolbar');
    toolbar.append(searchField, statusField, filterField, count);

    // Table
    const wrap = h('div', 'table-wrap');
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', `${o.noun[0]?.toUpperCase() ?? ''}${o.noun.slice(1)} table`);
    wrap.tabIndex = 0;
    const table = document.createElement('table');
    table.className = 'grid';
    const caption = h('caption', 'sr-only', `${o.noun}`);
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const col of o.columns) {
      const th = document.createElement('th');
      th.scope = 'col';
      if (col.className) th.className = col.className;
      const sortKey = col.sort;
      if (sortKey) {
        th.setAttribute('aria-sort', 'none');
        const btn = button('sortbtn', col.label);
        btn.addEventListener('click', () => {
          if (query.sort === sortKey) query.dir = query.dir === 'asc' ? 'desc' : 'asc';
          else {
            query.sort = sortKey;
            query.dir = 'asc';
          }
          query.page = 1;
          paintSort();
          void load();
          btn.focus();
        });
        th.append(btn);
        sortHeaders.set(sortKey, th);
      } else {
        th.textContent = col.label;
      }
      headRow.append(th);
    }
    if (o.person) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.append(h('span', 'sr-only', 'Actions'));
      headRow.append(th);
    }
    thead.append(headRow);
    const tbody = document.createElement('tbody');
    table.append(caption, thead, tbody);
    wrap.append(table);

    const emptyBox = h('div', 'empty');
    const emptyText = h('span');
    const clear = button('btn btn--secondary btn--sm', 'Clear search and filters');
    clear.hidden = true;
    emptyBox.append(emptyText, document.createTextNode(' '), clear);
    emptyBox.hidden = true;

    const notice = h('div', 'notice notice--inline');
    notice.setAttribute('role', 'alert');
    const noticeText = h('p');
    const retry = button('btn btn--secondary btn--sm', 'Try again');
    notice.append(icon('i-alert'), noticeText, retry);
    notice.hidden = true;

    const pager = h('nav', 'pager');
    pager.setAttribute('aria-label', `${o.noun} pages`);
    const prev = button('btn btn--secondary btn--sm', 'Previous');
    const pageText = h('p', 'pager__text');
    const next = button('btn btn--secondary btn--sm', 'Next');
    pager.append(prev, pageText, next);

    const card = h('section', 'acard');
    card.append(toolbar, notice, wrap, emptyBox, pager);
    panel.append(card);

    function paintSort() {
      for (const [key, th] of sortHeaders) {
        const on = key === query.sort;
        th.setAttribute('aria-sort', on ? (query.dir === 'asc' ? 'ascending' : 'descending') : 'none');
        th.querySelector('.ico')?.remove();
        if (on) th.querySelector('.sortbtn')?.append(icon(query.dir === 'asc' ? 'i-up' : 'i-down'));
      }
    }

    const filtersActive = () => query.q !== '' || query.status !== '' || query.filter !== '';

    /** @param {Page<T>} page */
    function render(page) {
      tbody.replaceChildren();
      const pages = Math.max(1, Math.ceil(page.total / page.pageSize));
      query.page = page.page;
      emptyBox.hidden = page.items.length > 0;
      wrap.hidden = page.items.length === 0;
      if (page.items.length === 0) {
        emptyText.textContent = filtersActive() ? `No ${o.noun} match that search.` : `There are no ${o.noun} yet.`;
        clear.hidden = !filtersActive();
      }
      const first = (page.page - 1) * page.pageSize + 1;
      count.textContent = page.total === 0 ? `0 ${o.noun}` : `${countFmt.format(first)}–${countFmt.format(first + page.items.length - 1)} of ${countFmt.format(page.total)} ${o.noun}`;
      pageText.textContent = `Page ${countFmt.format(page.page)} of ${countFmt.format(pages)}`;
      prev.disabled = page.page <= 1;
      next.disabled = page.page >= pages;
      pager.hidden = pages <= 1;

      for (const row of page.items) {
        const tr = document.createElement('tr');
        const state = o.person?.status(row);
        if (state === 'suspended') tr.className = 'is-suspended';
        for (const col of o.columns) {
          const cell = document.createElement(col.first ? 'th' : 'td');
          if (cell instanceof HTMLTableCellElement && col.first) cell.scope = 'row';
          if (col.className) cell.className = col.className;
          cell.append(col.cell(row));
          tr.append(cell);
        }
        if (o.person) {
          const td = document.createElement('td');
          td.className = 'act';
          td.append(personAction(row));
          tr.append(td);
        }
        tbody.append(tr);
      }
    }

    /** @param {T} row @returns {HTMLButtonElement} Suspend / Re-activate, with a second click to confirm. */
    function personAction(row) {
      const person = o.person;
      if (!person) throw new Error('personAction needs person');
      const suspended = person.status(row) === 'suspended';
      const base = suspended ? 'Re-activate' : 'Suspend';
      const btn = button('btn btn--ghost btn--sm rowbtn', base);
      btn.setAttribute('aria-label', `${base} ${person.name(row)}`);
      /** @type {number} */
      let timer = 0;
      const reset = () => {
        window.clearTimeout(timer);
        btn.dataset.confirm = '';
        btn.replaceChildren(h('span', 'btn__label', base));
      };
      btn.addEventListener('click', () => {
        if (btn.dataset.confirm !== 'yes') {
          btn.dataset.confirm = 'yes';
          btn.replaceChildren(h('span', 'btn__label', 'Confirm'));
          timer = window.setTimeout(reset, 6000);
          return;
        }
        reset();
        void change(row, suspended ? 'active' : 'suspended');
      });
      btn.addEventListener('blur', () => window.setTimeout(reset, 150));
      return btn;
    }

    /** @param {T} row @param {'active' | 'suspended'} status */
    async function change(row, status) {
      const person = o.person;
      if (!person || busy) return;
      busy = true;
      const result = await Api.setStatus(person.kind, row.id, status);
      busy = false;
      if (!result.ok) {
        if (!takesOver(result.error)) Shell.toast(result.error.message);
        return;
      }
      Shell.toast(`${person.name(row)} ${status === 'suspended' ? 'suspended' : 're-activated'}.`);
      await load();
      afterChange();
    }

    async function load() {
      const mine = ++token;
      notice.hidden = true;
      wrap.setAttribute('aria-busy', 'true');
      const result = await o.fetch({ ...query });
      if (mine !== token) return;
      wrap.removeAttribute('aria-busy');
      if (!result.ok) {
        if (takesOver(result.error)) return;
        noticeText.textContent = result.error.message;
        notice.hidden = false;
        return;
      }
      render(result.data);
    }

    /** @param {Array<[string, string]>} options */
    function fillFilter(options) {
      filterSelect.replaceChildren();
      for (const [value, label] of options) filterSelect.append(new Option(label, value));
      filterSelect.value = query.filter;
    }

    /** @type {number} */
    let searchTimer = 0;
    search.addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        query.q = search.value.trim();
        query.page = 1;
        void load();
      }, 300);
    });
    statusSelect.addEventListener('change', () => {
      query.status = statusSelect.value;
      query.page = 1;
      void load();
    });
    filterSelect.addEventListener('change', () => {
      query.filter = filterSelect.value;
      query.page = 1;
      void load();
    });
    clear.addEventListener('click', () => {
      query.q = '';
      query.status = '';
      query.filter = '';
      query.page = 1;
      search.value = '';
      statusSelect.value = '';
      filterSelect.value = '';
      void load();
      search.focus();
    });
    prev.addEventListener('click', () => {
      query.page = Math.max(1, query.page - 1);
      void load();
    });
    next.addEventListener('click', () => {
      query.page += 1;
      void load();
    });
    retry.addEventListener('click', () => void load());

    paintSort();
    return {
      show() {
        if (loaded) return;
        loaded = true;
        void o.filterOptions().then(fillFilter);
        void load();
      },
      async reload() {
        if (loaded) await load();
      },
    };
  }

  /** @returns {Promise<Array<[string, string]>>} */
  const noFilter = () => Promise.resolve(/** @type {Array<[string, string]>} */ ([['', 'All']]));

  /** @param {boolean} independent @returns {() => Promise<Array<[string, string]>>} */
  const schoolFilter = (independent) => async () => {
    const options = await schoolOptions();
    /** @type {Array<[string, string]>} */
    const out = [['', 'All schools']];
    if (independent) out.push(['none', 'Independent (no school)']);
    for (const s of options) out.push([s.id, s.name]);
    return out;
  };

  /** @param {string} text @param {string} [sub] @returns {Node} */
  function withSub(text, sub) {
    const box = document.createDocumentFragment();
    box.append(document.createTextNode(text));
    if (sub) box.append(h('span', 'sub', sub));
    return box;
  }

  /** @param {number | null} score @returns {string} */
  const scoreText = (score) => (score === null ? '—' : `${score}%`);

  const schoolsList = createList(/** @type {ListOptions<SchoolRow>} */ ({
    id: 'schools',
    noun: 'schools',
    searchLabel: 'Search schools',
    searchPlaceholder: 'Search by school or city',
    statuses: [['active', 'Active'], ['trial', 'Trial'], ['suspended', 'Suspended']],
    filterLabel: 'Plan',
    filterOptions: () => Promise.resolve(/** @type {Array<[string, string]>} */ ([['', 'All plans'], ['free', 'Free'], ['school', 'School'], ['campus', 'Campus']])),
    defaultSort: 'name',
    fetch: (q) => Api.schools(q),
    person: { kind: 'schools', status: (r) => r.status, name: (r) => r.name },
    columns: [
      { key: 'name', label: 'School', sort: 'name', first: true, cell: (r) => withSub(r.name, `${r.city}, ${r.country}`) },
      { key: 'plan', label: 'Plan', sort: 'plan', cell: (r) => planChip(r.plan) },
      { key: 'students', label: 'Students', sort: 'students', className: 'num', cell: (r) => countFmt.format(r.students) },
      { key: 'teachers', label: 'Teachers', sort: 'teachers', className: 'num', cell: (r) => countFmt.format(r.teachers) },
      { key: 'avg', label: 'Avg score', className: 'num', cell: (r) => scoreText(r.avgScore) },
      { key: 'joined', label: 'Joined', sort: 'joined', className: 'nowrap', cell: (r) => shortDate(r.createdAt) },
      { key: 'status', label: 'Status', sort: 'status', cell: (r) => statusChip(r.status) },
    ],
  }));

  const teachersList = createList(/** @type {ListOptions<TeacherRow>} */ ({
    id: 'teachers',
    noun: 'teachers',
    searchLabel: 'Search teachers',
    searchPlaceholder: 'Search by name or school',
    statuses: [['active', 'Active'], ['suspended', 'Suspended']],
    filterLabel: 'School',
    filterOptions: schoolFilter(false),
    defaultSort: 'name',
    fetch: (q) => Api.teachers(q),
    person: { kind: 'teachers', status: (r) => r.status, name: (r) => r.name },
    columns: [
      { key: 'name', label: 'Teacher', sort: 'name', first: true, cell: (r) => r.name },
      { key: 'school', label: 'School', sort: 'school', cell: (r) => r.school },
      { key: 'classes', label: 'Classes', sort: 'classes', className: 'num', cell: (r) => String(r.classes) },
      { key: 'students', label: 'Students', sort: 'students', className: 'num', cell: (r) => countFmt.format(r.students) },
      { key: 'active', label: 'Last active', sort: 'active', className: 'nowrap', cell: (r) => ago(r.lastActiveDays) },
      { key: 'status', label: 'Status', sort: 'status', cell: (r) => statusChip(r.status) },
    ],
  }));

  const studentsList = createList(/** @type {ListOptions<StudentRow>} */ ({
    id: 'students',
    noun: 'students',
    searchLabel: 'Search students',
    searchPlaceholder: 'Search by name or school',
    statuses: [['active', 'Active'], ['suspended', 'Suspended']],
    filterLabel: 'School',
    filterOptions: schoolFilter(true),
    defaultSort: 'name',
    fetch: (q) => Api.students(q),
    person: { kind: 'students', status: (r) => r.status, name: (r) => r.name },
    columns: [
      { key: 'name', label: 'Student', sort: 'name', first: true, cell: (r) => r.name },
      { key: 'school', label: 'School', sort: 'school', cell: (r) => r.school ?? 'Independent' },
      { key: 'grade', label: 'Grade', cell: (r) => r.grade },
      { key: 'average', label: 'Average', sort: 'average', className: 'num', cell: (r) => scoreText(r.average) },
      { key: 'active', label: 'Last active', sort: 'active', className: 'nowrap', cell: (r) => ago(r.lastActiveDays) },
      { key: 'plan', label: 'Plan', cell: (r) => planChip(r.plan) },
      { key: 'status', label: 'Status', sort: 'status', cell: (r) => statusChip(r.status) },
    ],
  }));

  const subscriptionsList = createList(/** @type {ListOptions<SubscriptionRow>} */ ({
    id: 'subscriptions',
    noun: 'subscriptions',
    searchLabel: 'Search subscriptions',
    searchPlaceholder: 'Search by school or student',
    statuses: [['active', 'Active'], ['trialing', 'Trial'], ['past_due', 'Past due'], ['canceled', 'Canceled']],
    filterLabel: 'Plan',
    filterOptions: () => Promise.resolve(/** @type {Array<[string, string]>} */ ([['', 'All plans'], ['pro', 'Student Pro'], ['school', 'School'], ['campus', 'Campus']])),
    defaultSort: 'subscriber',
    fetch: (q) => Api.subscriptions(q),
    columns: [
      { key: 'subscriber', label: 'Subscriber', sort: 'subscriber', first: true, cell: (r) => withSub(r.subscriber, r.type === 'school' ? 'School' : 'Student') },
      { key: 'plan', label: 'Plan', sort: 'plan', cell: (r) => planChip(r.plan) },
      { key: 'seats', label: 'Seats', className: 'num', cell: (r) => countFmt.format(r.seats) },
      { key: 'amount', label: 'Per month', sort: 'amount', className: 'num', cell: (r) => money(r.amountCents, true) },
      { key: 'status', label: 'Status', sort: 'status', cell: (r) => statusChip(r.status) },
      { key: 'renews', label: 'Renews', sort: 'renews', className: 'nowrap', cell: (r) => (r.renewsAt === null ? 'Ended' : shortDate(r.renewsAt)) },
    ],
  }));

  /* ======================================================================
     Revenue
     ====================================================================== */

  let revenueLoaded = false;

  /** @param {string} title @param {string} value @param {string} note @param {boolean} [warn] @returns {HTMLElement} */
  function stat(title, value, note, warn = false) {
    const box = h('article', warn ? 'stat stat--warn' : 'stat');
    box.append(h('h3', undefined, title), h('p', 'stat__value', value), h('p', 'stat__note', note));
    return box;
  }

  /** @param {Revenue} r */
  function renderRevenue(r) {
    currency = r.currency;
    const stats = $el('#revenue-stats');
    stats.replaceChildren(
      stat('Monthly revenue', money(r.mrrCents), 'MRR'),
      stat('Yearly run rate', money(r.arrCents), 'MRR × 12'),
      stat('Per customer', money(r.arpuCents), 'average per paying customer'),
      stat('Growth', `${r.growthPct >= 0 ? '+' : ''}${r.growthPct}%`, 'vs last month'),
      stat('Churn', `${r.churnPct}%`, 'of customers have canceled'),
      stat('At risk', money(r.atRiskCents), `${countFmt.format(r.pastDueCount)} past due`, r.pastDueCount > 0),
    );

    const max = Math.max(1, ...r.months.map((m) => m.amountCents));
    const bars = $el('#bars');
    bars.replaceChildren();
    const rows = $el('#months-table');
    rows.replaceChildren();
    for (const m of r.months) {
      const li = document.createElement('li');
      li.className = 'bar';
      li.tabIndex = 0;
      const text = `${m.label}: ${money(m.amountCents)}`;
      li.dataset.tip = text;
      li.setAttribute('aria-label', text);
      li.style.setProperty('--h', `${Math.max(2, (m.amountCents / max) * 86).toFixed(1)}%`);
      li.append(h('span', 'bar__fill'), h('span', 'bar__label', m.label));
      bars.append(li);

      const tr = document.createElement('tr');
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = m.label;
      tr.append(th, h('td', 'num', money(m.amountCents)));
      rows.append(tr);
    }

    const plans = $el('#plans');
    plans.replaceChildren();
    const total = r.byPlan.reduce((sum, p) => sum + p.amountCents, 0);
    for (const p of r.byPlan) {
      const li = h('li', 'plan');
      const top = h('div', 'plan__row');
      top.append(h('span', 'plan__name', p.label), h('span', 'plan__amount', money(p.amountCents)));
      const meter = h('span', 'meter');
      const fill = h('span', 'meter__fill');
      fill.style.setProperty('--w', `${total === 0 ? 0 : ((p.amountCents / total) * 100).toFixed(1)}%`);
      meter.append(fill);
      const share = total === 0 ? 0 : Math.round((p.amountCents / total) * 100);
      li.append(top, meter, h('span', 'plan__sub', `${countFmt.format(p.subscribers)} ${p.subscribers === 1 ? 'subscription' : 'subscriptions'} · ${share}% of revenue`));
      plans.append(li);
    }
  }

  async function loadRevenue() {
    $el('#revenue-error').hidden = true;
    const result = await Api.revenue();
    if (!result.ok) {
      if (takesOver(result.error)) return;
      revenueLoaded = false;
      $el('#revenue-error-text').textContent = result.error.message;
      $el('#revenue-error').hidden = false;
      return;
    }
    revenueLoaded = true;
    renderRevenue(result.data);
    $el('#revenue-body').hidden = false;
  }

  /* ======================================================================
     Reports
     ====================================================================== */

  const PREVIEW_ROWS = 8;
  /** @type {{ type: ReportType, range: ReportRange, report: Report } | null} */
  let builtReport = null;
  let reportBusy = false;

  /** @param {string} value @returns {ReportType} */
  function reportType(value) {
    if (value === 'schools' || value === 'teachers' || value === 'students' || value === 'subscriptions' || value === 'revenue') return value;
    return 'schools';
  }

  /** @param {string} value @returns {ReportRange} */
  function reportRange(value) {
    if (value === '30d' || value === '90d' || value === '12m' || value === 'all') return value;
    return 'all';
  }

  /** @param {string} message */
  function reportError(message) {
    $el('#report-error-text').textContent = message;
    $el('#report-error').hidden = message === '';
  }

  function clearReport() {
    builtReport = null;
    $el('#report-result').hidden = true;
    reportError('');
  }

  /** @param {Report} r @param {ReportRange} range */
  function renderReport(r, range) {
    $el('#report-result-title').textContent = r.title;
    $el('#report-caption').textContent = `${r.title} report preview`;
    const rangeText = range === 'all' ? 'all time' : range === '12m' ? 'the last 12 months' : `the last ${range === '30d' ? '30' : '90'} days`;
    $el('#report-meta').textContent = `${countFmt.format(r.rows.length)} ${r.rows.length === 1 ? 'row' : 'rows'} · ${rangeText} · built ${dateTimeFmt.format(new Date(r.generatedAt))}`;
    const head = $el('#report-table').querySelector('thead');
    const body = $el('#report-table').querySelector('tbody');
    if (!head || !body) return;
    head.replaceChildren();
    body.replaceChildren();
    const headRow = document.createElement('tr');
    for (const column of r.columns) {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = column;
      headRow.append(th);
    }
    head.append(headRow);
    for (const row of r.rows.slice(0, PREVIEW_ROWS)) {
      const tr = document.createElement('tr');
      row.forEach((value, i) => {
        const td = document.createElement(i === 0 ? 'th' : 'td');
        if (td instanceof HTMLTableCellElement && i === 0) td.scope = 'row';
        td.textContent = String(value);
        tr.append(td);
      });
      body.append(tr);
    }
    $el('#report-more').textContent = r.rows.length === 0
      ? 'No rows in that period. Try a longer one.'
      : r.rows.length > PREVIEW_ROWS
        ? `Showing the first ${PREVIEW_ROWS} of ${countFmt.format(r.rows.length)} rows. The download has all of them.`
        : 'This is every row. The download has the same.';
    $button('#report-download').disabled = r.rows.length === 0;
    $el('#report-result').hidden = false;
  }

  async function buildReport() {
    if (reportBusy) return;
    const type = reportType($select('#report-type').value);
    const range = reportRange($select('#report-range').value);
    reportBusy = true;
    clearReport();
    const submit = $button('#report-build');
    submit.disabled = true;
    $el('#report-build-label').textContent = 'Building…';
    const result = await Api.report(type, range);
    reportBusy = false;
    submit.disabled = false;
    $el('#report-build-label').textContent = 'Build report';
    if (!result.ok) {
      if (!takesOver(result.error)) reportError(result.error.message);
      return;
    }
    builtReport = { type, range, report: result.data };
    renderReport(result.data, range);
    void refreshActivity();
    $el('#report-result-title').scrollIntoView({ block: 'nearest' });
  }

  function downloadReport() {
    if (!builtReport || builtReport.report.rows.length === 0) return;
    const { type, range, report } = builtReport;
    const blob = new Blob([Csv.toCsv(report.columns, report.rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `m3ta-${type}-${range}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    Shell.toast('Report downloaded.');
  }

  /* ======================================================================
     Announcements
     ====================================================================== */

  let announcementsLoaded = false;
  let announcementBusy = false;
  const TITLE_MIN = 3;
  const TITLE_MAX = 80;
  const BODY_MIN = 10;
  const BODY_MAX = 600;

  /** @param {string} fieldSelector @param {string} errorSelector @param {string} message */
  function fieldError(fieldSelector, errorSelector, message) {
    const field = $el(fieldSelector);
    $el(errorSelector).textContent = message;
    if (message) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  }

  /** @param {Announcement} a @returns {HTMLElement} */
  function announcementCard(a) {
    const li = h('li', `ann ann--${a.level}${a.status === 'withdrawn' ? ' ann--withdrawn' : ''}`);
    const top = h('div', 'ann__top');
    top.append(h('h3', 'ann__title', a.title));
    const chips = h('div');
    const level = h('span', `chip chip--${a.level}`);
    level.append(icon(a.level === 'important' ? 'i-alert' : 'i-spark'), document.createTextNode(a.level === 'important' ? 'Important' : 'Information'));
    const state = h('span', `chip chip--${a.status === 'live' ? 'active' : 'suspended'}`);
    state.append(icon(a.status === 'live' ? 'i-check' : 'i-pause'), document.createTextNode(a.status === 'live' ? 'Live' : 'Withdrawn'));
    chips.append(level, document.createTextNode(' '), state);
    top.append(chips);

    const meta = h('div', 'ann__meta');
    meta.append(
      h('span', undefined, `To: ${a.audienceLabel}`),
      h('span', undefined, `${countFmt.format(a.reach)} people`),
      h('span', undefined, `Published ${shortDate(a.createdAt)} by ${a.createdBy}`),
    );
    li.append(top, h('p', 'ann__body', a.body), meta);

    if (a.status === 'live') {
      const withdraw = button('btn btn--ghost btn--sm rowbtn', 'Withdraw');
      withdraw.setAttribute('aria-label', `Withdraw ${a.title}`);
      /** @type {number} */
      let timer = 0;
      const reset = () => {
        window.clearTimeout(timer);
        withdraw.dataset.confirm = '';
        withdraw.replaceChildren(h('span', 'btn__label', 'Withdraw'));
      };
      withdraw.addEventListener('click', () => {
        if (withdraw.dataset.confirm !== 'yes') {
          withdraw.dataset.confirm = 'yes';
          withdraw.replaceChildren(h('span', 'btn__label', 'Confirm'));
          timer = window.setTimeout(reset, 6000);
          return;
        }
        reset();
        void withdrawAnnouncement(a, withdraw);
      });
      withdraw.addEventListener('blur', () => window.setTimeout(reset, 150));
      const actions = h('div');
      actions.append(withdraw);
      li.append(actions);
    }
    return li;
  }

  /** @param {Announcement[]} items */
  function renderAnnouncements(items) {
    const list = $el('#ann-list');
    list.replaceChildren(...items.map(announcementCard));
    $el('#ann-empty').hidden = items.length > 0;
    const live = items.filter((a) => a.status === 'live').length;
    $el('#ann-sub').textContent = items.length === 0 ? '' : `${live} live, ${items.length - live} withdrawn`;
  }

  async function loadAnnouncements() {
    $el('#ann-error').hidden = true;
    const result = await Api.announcements.list();
    if (!result.ok) {
      if (takesOver(result.error)) return;
      announcementsLoaded = false;
      $el('#ann-error-text').textContent = result.error.message;
      $el('#ann-error').hidden = false;
      return;
    }
    announcementsLoaded = true;
    renderAnnouncements(result.data);
  }

  /** @param {Announcement} a @param {HTMLButtonElement} btn */
  async function withdrawAnnouncement(a, btn) {
    if (announcementBusy) return;
    announcementBusy = true;
    btn.disabled = true;
    const result = await Api.announcements.withdraw(a.id);
    announcementBusy = false;
    if (!result.ok) {
      btn.disabled = false;
      if (!takesOver(result.error)) Shell.toast(result.error.message);
      return;
    }
    Shell.toast('Announcement withdrawn. People stop seeing it.');
    await loadAnnouncements();
    void refreshActivity();
  }

  async function publishAnnouncement() {
    if (announcementBusy) return;
    const title = $input('#ann-title').value.trim();
    const body = $area('#ann-body').value.trim();
    const audienceRaw = $select('#ann-audience').value;
    /** @type {Audience} */
    const audience = audienceRaw === 'teachers' || audienceRaw === 'students' || audienceRaw === 'school' ? audienceRaw : 'everyone';
    const schoolId = $select('#ann-school').value;
    const level = document.querySelector('input[name="level"]:checked');
    const importance = level instanceof HTMLInputElement && level.value === 'important' ? 'important' : 'info';

    const titleProblem = title.length < TITLE_MIN ? `Give it a title of at least ${TITLE_MIN} characters.` : title.length > TITLE_MAX ? `Keep the title to ${TITLE_MAX} characters.` : '';
    const bodyProblem = body.length < BODY_MIN ? `Write at least ${BODY_MIN} characters so people know what to do.` : body.length > BODY_MAX ? `Keep the message to ${BODY_MAX} characters.` : '';
    const schoolProblem = audience === 'school' && schoolId === '' ? 'Choose which school should see it.' : '';
    fieldError('#ann-title', '#ann-title-error', titleProblem);
    fieldError('#ann-body', '#ann-body-error', bodyProblem);
    fieldError('#ann-school', '#ann-school-error', schoolProblem);
    if (titleProblem) return void $input('#ann-title').focus();
    if (bodyProblem) return void $area('#ann-body').focus();
    if (schoolProblem) return void $select('#ann-school').focus();

    announcementBusy = true;
    const submit = $button('#ann-submit');
    submit.disabled = true;
    $el('#ann-submit-label').textContent = 'Publishing…';
    /** @type {AnnouncementInput} */
    const input = audience === 'school' ? { title, body, audience, schoolId, level: importance } : { title, body, audience, level: importance };
    const result = await Api.announcements.publish(input);
    announcementBusy = false;
    submit.disabled = false;
    $el('#ann-submit-label').textContent = 'Publish announcement';
    if (!result.ok) {
      if (!takesOver(result.error)) Shell.toast(result.error.message);
      return;
    }
    $form('#ann-form').reset();
    $el('#ann-count').textContent = '0';
    $el('#ann-school-wrap').hidden = true;
    Shell.toast(`Published to ${result.data.audienceLabel}.`);
    await loadAnnouncements();
    void refreshActivity();
  }

  async function initAnnouncementForm() {
    const select = $select('#ann-school');
    const options = await schoolOptions();
    for (const s of options) select.append(new Option(s.name, s.id));
  }

  /* ======================================================================
     Tabs
     ====================================================================== */

  /** @type {readonly TabId[]} */
  const TABS = Object.freeze(['schools', 'teachers', 'students', 'subscriptions', 'revenue', 'reports', 'announcements']);

  /** @param {string} value @returns {TabId | null} */
  function tabFrom(value) {
    return TABS.find((t) => t === value) ?? null;
  }

  /** @type {TabId} */
  let activeTab = 'schools';

  /** @param {TabId} id @param {boolean} [focus] */
  function selectTab(id, focus = false) {
    activeTab = id;
    for (const t of TABS) {
      const tab = $button(`#tab-${t}`);
      const on = t === id;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      $el(`#panel-${t}`).hidden = !on;
      if (on && focus) tab.focus();
    }
    try {
      window.history.replaceState(null, '', `#${id}`);
    } catch {
      /* address bar not editable here: the tab still works */
    }
    switch (id) {
      case 'schools': schoolsList.show(); break;
      case 'teachers': teachersList.show(); break;
      case 'students': studentsList.show(); break;
      case 'subscriptions': subscriptionsList.show(); break;
      case 'revenue': if (!revenueLoaded) void loadRevenue(); break;
      case 'reports': break;
      case 'announcements':
        if (!announcementsLoaded) {
          void loadAnnouncements();
          void initAnnouncementForm();
        }
        break;
    }
  }

  /** @param {KeyboardEvent} event */
  function onTabKey(event) {
    const at = TABS.indexOf(activeTab);
    let to = at;
    if (event.key === 'ArrowRight') to = (at + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') to = (at - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') to = 0;
    else if (event.key === 'End') to = TABS.length - 1;
    else return;
    event.preventDefault();
    const target = TABS[to];
    if (target) selectTab(target, true);
  }

  /* ======================================================================
     Page flow
     ====================================================================== */

  async function load() {
    show('loading');
    $el('#status').textContent = 'Loading the admin dashboard…';
    const user = await Shell.loadUser();
    if (!user.ok) {
      $el('#status').textContent = '';
      if (user.error.code === 'unauthorized') Shell.redirectToLogin();
      else showError(user.error.message);
      return;
    }
    Shell.setUser(user.data.name);
    if (user.data.role !== 'admin') {
      $el('#status').textContent = '';
      const home = $el('#blocked-home');
      if (home instanceof HTMLAnchorElement) home.href = user.data.role === 'teacher' ? urls.teacherUrl : urls.dashboardUrl;
      show('blocked');
      return;
    }
    const [overview, audit] = await Promise.all([Api.overview(), Api.audit()]);
    $el('#status').textContent = '';
    if (!overview.ok) {
      if (!takesOver(overview.error)) showError(overview.error.message);
      return;
    }
    renderOverview(overview.data);
    if (audit.ok) renderActivity(audit.data);
    show('content');
    selectTab(tabFrom(window.location.hash.slice(1)) ?? 'schools');
    $el('#admin-title').focus({ preventScroll: true });
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = $el('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'admin' });

    $button('#retry').addEventListener('click', () => void load());
    $button('#revenue-retry').addEventListener('click', () => void loadRevenue());
    $button('#ann-retry').addEventListener('click', () => void loadAnnouncements());

    for (const t of TABS) {
      $button(`#tab-${t}`).addEventListener('click', () => selectTab(t));
    }
    $el('#tabs').addEventListener('keydown', onTabKey);
    window.addEventListener('hashchange', () => {
      const wanted = tabFrom(window.location.hash.slice(1));
      if (wanted && wanted !== activeTab) selectTab(wanted);
    });

    // Reports
    $form('#report-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void buildReport();
    });
    $select('#report-type').addEventListener('change', clearReport);
    $select('#report-range').addEventListener('change', clearReport);
    $button('#report-download').addEventListener('click', downloadReport);

    // Announcements
    $form('#ann-form').addEventListener('submit', (event) => {
      event.preventDefault();
      void publishAnnouncement();
    });
    $area('#ann-body').addEventListener('input', () => {
      $el('#ann-count').textContent = String($area('#ann-body').value.length);
      fieldError('#ann-body', '#ann-body-error', '');
    });
    $input('#ann-title').addEventListener('input', () => fieldError('#ann-title', '#ann-title-error', ''));
    $select('#ann-school').addEventListener('change', () => fieldError('#ann-school', '#ann-school-error', ''));
    $select('#ann-audience').addEventListener('change', () => {
      const school = $select('#ann-audience').value === 'school';
      $el('#ann-school-wrap').hidden = !school;
      if (school) void schoolOptions();
    });

    document.body.classList.remove('is-booting');
    void load();
  }

  boot();
})();
