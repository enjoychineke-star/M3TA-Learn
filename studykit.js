// @ts-check
/**
 * M3taLearn — shared helpers for the Notes and Flashcards pages.
 *
 * A small, checked API client (CSRF header, timeout, one error shape) and strict readers for whatever comes back, so a page
 * never uses a field from the network before it has been checked. Exposes `window.M3Study`.
 *
 * Needs (loaded first): config.js.
 */
(() => {
  'use strict';

  /**
   * @typedef {'unauthorized' | 'forbidden' | 'network' | 'server' | 'rate' | 'rejected' | 'conflict'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string }} ApiError
   * @typedef {{ useMock: boolean, apiBase: string, requestTimeoutMs: number }} SharedConfig
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */

  const shared = /** @type {SharedConfig | undefined} */ (Reflect.get(window, 'M3Config'));
  if (!shared) throw new Error('config.js must load before studykit.js');
  const CONFIG = shared;

  /** @param {unknown} v @returns {v is Record<string, unknown>} */
  const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

  /** @param {ErrorCode} code @param {string} [message] @returns {{ ok: false, error: ApiError }} */
  function fail(code, message) {
    const defaults = {
      unauthorized: 'Please sign in again.',
      forbidden: 'This is for student accounts.',
      network: 'We couldn\'t reach the server. Check your connection and try again.',
      server: 'Something went wrong on our side. Try again in a moment.',
      rate: 'That was a lot of requests. Wait a moment and try again.',
      rejected: 'That didn\'t work.',
      conflict: 'That can\'t be done right now.',
    };
    return { ok: false, error: { code, message: message || defaults[code] } };
  }

  /** @param {Response} response @returns {Promise<string>} */
  async function serverMessage(response) {
    try {
      const body = /** @type {unknown} */ (await response.json());
      if (isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string') return body.error.message.slice(0, 300);
    } catch {
      /* no readable body */
    }
    return '';
  }

  /**
   * @param {'GET' | 'POST' | 'PUT' | 'DELETE'} method
   * @param {string} path
   * @param {unknown} [body]
   * @param {number} [timeoutMs]
   * @returns {Promise<Result<unknown>>}
   */
  async function request(method, path, body, timeoutMs) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs ?? CONFIG.requestTimeoutMs);
    try {
      /** @type {Record<string, string>} */
      const headers = { Accept: 'application/json' };
      if (method !== 'GET') {
        const csrf = document.querySelector('meta[name="csrf-token"]');
        if (csrf instanceof HTMLMetaElement && csrf.content) headers['X-CSRF-Token'] = csrf.content;
      }
      // A body-less POST or PUT would be refused (JSON content type with nothing in it), so always send at least {}.
      const payload = method === 'POST' || method === 'PUT' ? (body === undefined ? {} : body) : undefined;
      if (payload !== undefined) headers['Content-Type'] = 'application/json';
      const response = await fetch(`${CONFIG.apiBase}${path}`, {
        method,
        headers,
        body: payload === undefined ? undefined : JSON.stringify(payload),
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (response.status === 401) return fail('unauthorized');
      if (response.status === 403) return fail('forbidden');
      if (response.status === 429) return fail('rate', await serverMessage(response));
      if (response.status === 409) return fail('conflict', await serverMessage(response));
      if (response.status >= 400 && response.status < 500) return fail('rejected', await serverMessage(response));
      if (!response.ok) return fail('server', response.status === 503 ? (await serverMessage(response)) || undefined : undefined);
      return { ok: true, data: /** @type {unknown} */ (await response.json()) };
    } catch (error) {
      return error instanceof SyntaxError ? fail('server') : fail('network');
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** @param {unknown} raw @param {string} what @returns {Record<string, unknown>} */
  function rec(raw, what) {
    if (!isRecord(raw)) throw new Error(`${what} is not an object`);
    return raw;
  }

  /** @param {unknown} raw @param {string} what @returns {string} */
  function str(raw, what) {
    if (typeof raw !== 'string') throw new Error(`${what} is not text`);
    return raw;
  }

  /** @param {unknown} raw @param {string} what @returns {string | null} */
  function strOrNull(raw, what) {
    return raw === null ? null : str(raw, what);
  }

  /** @param {unknown} raw @param {string} what @returns {number} */
  function num(raw, what) {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error(`${what} is not a number`);
    return raw;
  }

  /** @param {unknown} raw @param {string} what @returns {unknown[]} */
  function list(raw, what) {
    if (!Array.isArray(raw)) throw new Error(`${what} is not a list`);
    return raw;
  }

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

  /** @param {string} selector @returns {HTMLTextAreaElement} */
  function $textarea(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLTextAreaElement)) throw new Error(`Not a textarea: ${selector}`);
    return node;
  }

  /** @param {string} selector @returns {HTMLSelectElement} */
  function $select(selector) {
    const node = $el(selector);
    if (!(node instanceof HTMLSelectElement)) throw new Error(`Not a select: ${selector}`);
    return node;
  }

  /** @param {string} iso @returns {string} */
  function when(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
  }

  /** @param {number} n @param {string} one @param {string} many @returns {string} */
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

  Reflect.set(window, 'M3Study', { request, fail, rec, str, strOrNull, num, list, isRecord, $el, $button, $input, $textarea, $select, when, plural });
})();
