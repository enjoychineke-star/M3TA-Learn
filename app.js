// @ts-check
/**
 * M3taLearn — authentication flow.
 *
 * Routes (hash based):  #/onboarding → #/login → #/forgot | #/2fa → #/success
 *
 * Security notes
 *  - Passwords are never stored or logged. "Remember me" only remembers the email address.
 *  - Session lives in an httpOnly, SameSite cookie set by the server; this script never sees a token.
 *  - 2FA codes are verified server-side. The browser only holds an opaque challenge id, in memory.
 *  - All text from the user or server is written with textContent, never innerHTML.
 *  - Client-side lockouts are UX only; the server must enforce rate limits.
 *
 * Going live: set useMock to false in config.js. Endpoint contract is documented above `postJson`.
 */
(() => {
  'use strict';

  /* ======================================================================
     Types
     ====================================================================== */

  /**
   * @typedef {'onboarding' | 'login' | 'forgot' | '2fa' | 'success'} Route
   * @typedef {'google' | 'apple' | 'microsoft' | 'github'} OAuthProvider
   * @typedef {{ id: string, name: string, email: string, role: 'student' | 'teacher' | 'admin' }} User
   * @typedef {{ status: 'authenticated', user: User }} Authenticated
   * @typedef {{ status: 'two_factor_required', challengeId: string, expiresInSec: number }} TwoFactorRequired
   * @typedef {Authenticated | TwoFactorRequired} LoginResponse
   * @typedef {'invalid_credentials' | 'invalid_code' | 'rate_limited' | 'challenge_expired' | 'validation' | 'network' | 'server'} ErrorCode
   * @typedef {{ code: ErrorCode, message: string, retryAfterSec?: number }} ApiError
   * @typedef {{ challengeId: string, email: string, expiresAt: number }} Challenge
   * @typedef {{ email: string, password: string, remember: boolean }} LoginInput
   * @typedef {{ challengeId: string, code: string, kind: 'totp' | 'backup', trustDevice: boolean }} VerifyInput
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => { stop: () => void }, buildLogoScene: (container: HTMLElement, opts?: { compact?: boolean }) => HTMLElement, buildOnboardingScenes: (container: HTMLElement) => HTMLElement[] }} SceneApi
   * @typedef {{ apiBase: string, dashboardUrl: string, teacherUrl: string, adminUrl: string, useMock: boolean, requestTimeoutMs: number, otpLength: number, maxPasswordLength: number, storageKeys: { onboardingSeen: string, rememberedEmail: string } }} AppConfig
   */

  /**
   * @template T
   * @typedef {{ ok: true, data: T } | { ok: false, error: ApiError }} Result
   */

  /* ======================================================================
     Config
     ====================================================================== */

  /** @type {Readonly<AppConfig>} */
  /** @typedef {{ useMock: boolean, authBase: string, dashboardUrl: string, teacherUrl: string, adminUrl: string, mockSessionKey: string, requestTimeoutMs: number }} SharedConfig */
  /** @type {SharedConfig | undefined} */
  const maybeShared = /** @type {SharedConfig | undefined} */ (Reflect.get(window, 'M3Config'));
  if (!maybeShared) throw new Error('config.js must load before app.js');
  /** @type {SharedConfig} */
  const SHARED = maybeShared;

  const CONFIG = Object.freeze({
    apiBase: SHARED.authBase,
    dashboardUrl: SHARED.dashboardUrl,
    teacherUrl: SHARED.teacherUrl,
    adminUrl: SHARED.adminUrl,
    useMock: SHARED.useMock,
    requestTimeoutMs: SHARED.requestTimeoutMs,
    otpLength: 6,
    maxPasswordLength: 128,
    storageKeys: Object.freeze({
      onboardingSeen: 'm3ta.onboarding.seen',
      rememberedEmail: 'm3ta.auth.email',
    }),
  });

  /** Where a signed-in person lands, by role. Anything unknown is a student. @param {unknown} role @returns {string} */
  function homeForRole(role) {
    if (role === 'admin') return CONFIG.adminUrl;
    if (role === 'teacher') return CONFIG.teacherUrl;
    return CONFIG.dashboardUrl;
  }

  /** @type {readonly Route[]} */
  const ROUTES = ['onboarding', 'login', 'forgot', '2fa', 'success'];
  /** @type {readonly OAuthProvider[]} */
  const PROVIDERS = ['google', 'apple', 'microsoft', 'github'];

  /** @type {Record<ErrorCode, string>} */
  const ERROR_MESSAGES = {
    invalid_credentials: 'That email and password don\'t match. Check them and try again.',
    invalid_code: 'That code didn\'t work. Check your authenticator app and try again.',
    rate_limited: 'Too many attempts. Wait a moment before trying again.',
    challenge_expired: 'Your sign-in timed out. Sign in again to get a new code prompt.',
    validation: 'Some of the details you entered look wrong. Check them and try again.',
    network: 'Can\'t reach M3taLearn. Check your connection and try again.',
    server: 'Something went wrong on our side. Try again in a moment.',
  };

  /* ======================================================================
     DOM helpers (typed, throw early if the markup drifts)
     ====================================================================== */

  /**
   * @param {string} selector
   * @param {ParentNode} [root]
   * @returns {HTMLElement}
   */
  function $el(selector, root = document) {
    const node = root.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error(`Missing element: ${selector}`);
    return node;
  }

  /**
   * @param {string} selector
   * @param {ParentNode} [root]
   * @returns {HTMLInputElement}
   */
  function $input(selector, root = document) {
    const node = root.querySelector(selector);
    if (!(node instanceof HTMLInputElement)) throw new Error(`Missing input: ${selector}`);
    return node;
  }

  /**
   * @param {string} selector
   * @param {ParentNode} [root]
   * @returns {HTMLButtonElement}
   */
  function $button(selector, root = document) {
    const node = root.querySelector(selector);
    if (!(node instanceof HTMLButtonElement)) throw new Error(`Missing button: ${selector}`);
    return node;
  }

  /**
   * @param {string} selector
   * @param {ParentNode} [root]
   * @returns {HTMLFormElement}
   */
  function $form(selector, root = document) {
    const node = root.querySelector(selector);
    if (!(node instanceof HTMLFormElement)) throw new Error(`Missing form: ${selector}`);
    return node;
  }

  /**
   * @param {string} selector
   * @param {ParentNode} [root]
   * @returns {HTMLElement[]}
   */
  function $$(selector, root = document) {
    return Array.from(root.querySelectorAll(selector)).filter((n) => n instanceof HTMLElement);
  }

  const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** @param {number} ms */
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /* ======================================================================
     Storage (never throws: private mode / blocked storage)
     ====================================================================== */

  const store = {
    /** @param {string} key @returns {string | null} */
    get(key) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    /** @param {string} key @param {string} value */
    set(key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        /* storage unavailable — the app still works without it */
      }
    },
    /** @param {string} key */
    remove(key) {
      try {
        window.localStorage.removeItem(key);
      } catch {
        /* storage unavailable */
      }
    },
  };

  /** Demo-only stand-in for the server session, so dashboard.html can tell who signed in. */
  const mockSession = {
    key: SHARED.mockSessionKey,
    /** @param {User} user */
    save(user) {
      try {
        window.sessionStorage.setItem(this.key, JSON.stringify(user));
      } catch {
        /* storage unavailable — dashboard will send you back to sign in */
      }
    },
    /** Where this signed-in person lands. @returns {string} */
    home() {
      try {
        const raw = window.sessionStorage.getItem(this.key);
        const parsed = raw ? /** @type {unknown} */ (JSON.parse(raw)) : null;
        return homeForRole(isRecord(parsed) ? parsed.role : undefined);
      } catch {
        return CONFIG.dashboardUrl;
      }
    },
    /** @returns {boolean} */
    exists() {
      try {
        return window.sessionStorage.getItem(this.key) !== null;
      } catch {
        return false;
      }
    },
  };

  /* ======================================================================
     Validation
     ====================================================================== */

  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  /** @param {string} raw @returns {string | null} error message */
  function validateEmail(raw) {
    const value = raw.trim();
    if (!value) return 'Enter your email address.';
    if (value.length > 254 || !EMAIL_PATTERN.test(value)) return 'Enter a valid email, like you@school.edu.';
    return null;
  }

  /** @param {string} raw @returns {string | null} */
  function validatePassword(raw) {
    if (!raw) return 'Enter your password.';
    if (raw.length > CONFIG.maxPasswordLength) return `Passwords can be up to ${CONFIG.maxPasswordLength} characters.`;
    return null;
  }

  /** @param {unknown} value @returns {value is OAuthProvider} */
  function isProvider(value) {
    return typeof value === 'string' && PROVIDERS.some((p) => p === value);
  }

  /** @param {string | null} value @returns {Route | null} */
  function toRoute(value) {
    const found = ROUTES.find((r) => r === value);
    return found ?? null;
  }

  /** @param {string} email */
  function maskEmail(email) {
    const [name = '', domain = ''] = email.split('@');
    if (name.length <= 2) return `${name.charAt(0)}•@${domain}`;
    return `${name.charAt(0)}${'•'.repeat(Math.min(name.length - 2, 6))}${name.charAt(name.length - 1)}@${domain}`;
  }

  /* ======================================================================
     Response validation (never trust the wire)
     ====================================================================== */

  /** @param {unknown} value @returns {value is Record<string, unknown>} */
  function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /** @param {unknown} value @returns {User} */
  function parseUser(value) {
    if (!isRecord(value)) throw new TypeError('user');
    const { id, name, email, role } = value;
    if (typeof id !== 'string' || typeof name !== 'string' || typeof email !== 'string') throw new TypeError('user fields');
    if (role !== undefined && role !== 'student' && role !== 'teacher' && role !== 'admin') throw new TypeError('user role');
    return { id, name, email, role: role === 'teacher' || role === 'admin' ? role : 'student' };
  }

  /** @param {unknown} value @returns {LoginResponse} */
  function parseLoginResponse(value) {
    if (!isRecord(value)) throw new TypeError('response');
    if (value.status === 'authenticated') return { status: 'authenticated', user: parseUser(value.user) };
    if (
      value.status === 'two_factor_required' &&
      typeof value.challengeId === 'string' &&
      value.challengeId.length > 0 &&
      typeof value.expiresInSec === 'number' &&
      Number.isFinite(value.expiresInSec)
    ) {
      return { status: 'two_factor_required', challengeId: value.challengeId, expiresInSec: value.expiresInSec };
    }
    throw new TypeError('status');
  }

  /**
   * @param {ErrorCode} code
   * @param {number} [retryAfterSec]
   * @param {string} [message]
   * @returns {{ ok: false, error: ApiError }}
   */
  function fail(code, retryAfterSec, message) {
    /** @type {ApiError} */
    const error = { code, message: message ?? ERROR_MESSAGES[code] };
    if (retryAfterSec !== undefined) error.retryAfterSec = retryAfterSec;
    return { ok: false, error };
  }

  /* ======================================================================
     Transport — real HTTP
     Endpoint contract (JSON in / JSON out, cookies via credentials: same-origin):
       POST   {apiBase}/login           { email, password, remember }
                → 200 { status:'authenticated', user } | { status:'two_factor_required', challengeId, expiresInSec }
                → 401 invalid credentials · 429 rate limited (Retry-After header)
       POST   {apiBase}/2fa/verify      { challengeId, code, kind:'totp'|'backup', trustDevice }
                → 200 { status:'authenticated', user } · 401 wrong code · 410 challenge expired
       POST   {apiBase}/password/forgot { email }          → always 202 (never reveals whether the email exists)
       GET    {apiBase}/oauth/{provider}/start             → 302 to the provider (server handles state + PKCE)
     ====================================================================== */

  /**
   * @param {string} path
   * @param {Record<string, unknown>} body
   * @param {ErrorCode} unauthorizedCode what a 401/403 means for this endpoint
   * @returns {Promise<Result<unknown>>}
   */
  async function postJson(path, body, unauthorizedCode) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs);
    try {
      /** @type {Record<string, string>} */
      const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
      const csrf = document.querySelector('meta[name="csrf-token"]');
      if (csrf instanceof HTMLMetaElement && csrf.content) headers['X-CSRF-Token'] = csrf.content;

      const response = await fetch(`${CONFIG.apiBase}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });

      /** @type {unknown} */
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (response.ok) return { ok: true, data: payload };

      if (response.status === 429) {
        const retry = Number.parseInt(response.headers.get('Retry-After') ?? '', 10);
        return fail('rate_limited', Number.isFinite(retry) && retry > 0 ? retry : 30);
      }
      if (response.status === 401 || response.status === 403) return fail(unauthorizedCode);
      if (response.status === 410) return fail('challenge_expired');
      if (response.status === 400 || response.status === 422) return fail('validation');
      return fail('server');
    } catch {
      return fail('network');
    } finally {
      window.clearTimeout(timer);
    }
  }

  /* ======================================================================
     Transport — in-browser mock (demo only; never ships behind useMock:false)
     ====================================================================== */

  const MOCK = Object.freeze({ password: 'M3taLearn!23', code: '123456', backup: 'M3TABACK' });

  const mockServer = (() => {
    /** @type {Map<string, { email: string, expiresAt: number, attempts: number }>} */
    const challenges = new Map();
    /** @type {Map<string, { count: number, lockedUntil: number }>} */
    const failures = new Map();
    const LOCK_AFTER = 5;
    const LOCK_SECONDS = 30;

    /** @param {string} email @returns {User} */
    const userFor = (email) => {
      const local = email.split('@')[0] ?? 'student';
      const name = local.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()).slice(0, 24) || 'Student';
      // Demo only: the server decides who is a teacher or an admin. Here, emails that start with "teacher" or "admin" are.
      const prefix = local.toLowerCase();
      const role = prefix.startsWith('admin') ? 'admin' : prefix.startsWith('teacher') ? 'teacher' : 'student';
      return { id: `usr_${local.toLowerCase()}`, name, email, role };
    };

    return {
      /** @param {LoginInput} input @returns {Promise<Result<unknown>>} */
      async login(input) {
        await sleep(650 + Math.random() * 300);
        const key = input.email.trim().toLowerCase();
        const record = failures.get(key) ?? { count: 0, lockedUntil: 0 };
        const remaining = Math.ceil((record.lockedUntil - Date.now()) / 1000);
        if (remaining > 0) return fail('rate_limited', remaining);

        if (input.password !== MOCK.password) {
          record.count += 1;
          if (record.count >= LOCK_AFTER) {
            record.count = 0;
            record.lockedUntil = Date.now() + LOCK_SECONDS * 1000;
          }
          failures.set(key, record);
          return fail('invalid_credentials');
        }
        failures.delete(key);
        const challengeId = `chal_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
        challenges.set(challengeId, { email: key, expiresAt: Date.now() + 5 * 60 * 1000, attempts: 0 });
        return { ok: true, data: { status: 'two_factor_required', challengeId, expiresInSec: 300 } };
      },

      /** @param {VerifyInput} input @returns {Promise<Result<unknown>>} */
      async verify(input) {
        await sleep(550 + Math.random() * 250);
        const challenge = challenges.get(input.challengeId);
        if (!challenge || challenge.expiresAt < Date.now()) {
          challenges.delete(input.challengeId);
          return fail('challenge_expired');
        }
        const expected = input.kind === 'totp' ? MOCK.code : MOCK.backup;
        const given = input.code.replace(/[\s-]/g, '').toUpperCase();
        if (given !== expected) {
          challenge.attempts += 1;
          if (challenge.attempts >= 5) {
            challenges.delete(input.challengeId);
            return fail('challenge_expired', undefined, 'Too many incorrect codes. Sign in again to continue.');
          }
          return fail('invalid_code');
        }
        challenges.delete(input.challengeId);
        return { ok: true, data: { status: 'authenticated', user: userFor(challenge.email) } };
      },

      /** @returns {Promise<Result<unknown>>} */
      async forgot() {
        await sleep(700);
        return { ok: true, data: { accepted: true } };
      },

      /** @param {OAuthProvider} provider @returns {Promise<Result<unknown>>} */
      async oauth(provider) {
        await sleep(1100);
        const label = provider.charAt(0).toUpperCase() + provider.slice(1);
        return { ok: true, data: { status: 'authenticated', user: { id: `usr_${provider}`, name: `${label} user`, email: `student@${provider}.example` } } };
      },
    };
  })();

  /* ======================================================================
     AuthApi — what the UI talks to
     ====================================================================== */

  const AuthApi = {
    /** @param {LoginInput} input @returns {Promise<Result<LoginResponse>>} */
    async login(input) {
      const raw = CONFIG.useMock
        ? await mockServer.login(input)
        : await postJson('/login', { email: input.email.trim(), password: input.password, remember: input.remember }, 'invalid_credentials');
      if (!raw.ok) return raw;
      try {
        return { ok: true, data: parseLoginResponse(raw.data) };
      } catch {
        return fail('server');
      }
    },

    /** @param {VerifyInput} input @returns {Promise<Result<User>>} */
    async verifyTwoFactor(input) {
      const raw = CONFIG.useMock
        ? await mockServer.verify(input)
        : await postJson('/2fa/verify', { ...input }, 'invalid_code');
      if (!raw.ok) return raw;
      try {
        const parsed = parseLoginResponse(raw.data);
        return parsed.status === 'authenticated' ? { ok: true, data: parsed.user } : fail('server');
      } catch {
        return fail('server');
      }
    },

    /** @param {string} email @returns {Promise<Result<true>>} */
    async requestPasswordReset(email) {
      const raw = CONFIG.useMock ? await mockServer.forgot() : await postJson('/password/forgot', { email: email.trim() }, 'validation');
      return raw.ok ? { ok: true, data: true } : raw;
    },

    /**
     * Real mode navigates away to the provider (the server owns state + PKCE).
     * @param {OAuthProvider} provider
     * @returns {Promise<Result<User | null>>} null means "redirecting"
     */
    async startOAuth(provider) {
      if (!CONFIG.useMock) {
        window.location.assign(`${CONFIG.apiBase}/oauth/${provider}/start`);
        return { ok: true, data: null };
      }
      const raw = await mockServer.oauth(provider);
      if (!raw.ok) return raw;
      try {
        const parsed = parseLoginResponse(raw.data);
        return parsed.status === 'authenticated' ? { ok: true, data: parsed.user } : fail('server');
      } catch {
        return fail('server');
      }
    },
  };

  /* ======================================================================
     UI utilities
     ====================================================================== */

  /**
   * @param {HTMLElement} alertEl
   * @param {string | null} message
   */
  function setAlert(alertEl, message) {
    alertEl.textContent = message ?? '';
    alertEl.hidden = !message;
  }

  /**
   * @param {HTMLInputElement} input
   * @param {string | null} message
   */
  function setFieldError(input, message) {
    const errorEl = document.getElementById(`${input.id}-error`);
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (errorEl) {
      errorEl.textContent = message ?? '';
      errorEl.hidden = !message;
    }
  }

  /**
   * @param {HTMLButtonElement} button
   * @param {boolean} loading
   */
  function setLoading(button, loading) {
    button.classList.toggle('is-loading', loading);
    button.setAttribute('aria-busy', String(loading));
    button.disabled = loading;
  }

  /**
   * Counts down on a button label and re-enables it at zero.
   * @param {HTMLButtonElement} button
   * @param {HTMLElement} labelEl
   * @param {string} idleLabel
   * @param {number} seconds
   * @param {(secondsLeft: number) => string} format
   * @param {() => void} [onDone] runs when the countdown ends or is cancelled
   * @returns {() => void} cancel
   */
  function startCooldown(button, labelEl, idleLabel, seconds, format, onDone) {
    let left = Math.max(1, Math.ceil(seconds));
    button.disabled = true;
    labelEl.textContent = format(left);
    const finish = () => {
      window.clearInterval(timer);
      labelEl.textContent = idleLabel;
      button.disabled = false;
      onDone?.();
    };
    const timer = window.setInterval(() => {
      left -= 1;
      if (left <= 0) finish();
      else labelEl.textContent = format(left);
    }, 1000);
    return finish;
  }

  /**
   * @param {string} message
   */
  function toast(message) {
    const host = $el('#toasts');
    const item = document.createElement('div');
    item.className = 'toast';
    item.setAttribute('role', 'status');
    item.textContent = message;
    host.appendChild(item);
    window.setTimeout(() => item.remove(), 4200);
  }

  /** @param {HTMLElement} el */
  function shake(el) {
    if (reducedMotion()) return;
    el.classList.remove('is-shaking');
    void el.offsetWidth; // restart the animation
    el.classList.add('is-shaking');
  }

  /* ======================================================================
     App state + router
     ====================================================================== */

  /** @type {{ challenge: Challenge | null, user: User | null, notice: string | null, route: Route | null }} */
  const state = { challenge: null, user: null, notice: null, route: null };

  /** @type {SceneApi | undefined} */
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));

  const views = {
    onboarding: $el('#view-onboarding'),
    auth: $el('#view-auth'),
  };
  /** @type {Record<Exclude<Route, 'onboarding'>, HTMLElement>} */
  const panels = {
    login: $el('#panel-login'),
    forgot: $el('#panel-forgot'),
    '2fa': $el('#panel-2fa'),
    success: $el('#panel-success'),
  };
  /** @type {Record<Route, string>} */
  const TITLES = {
    onboarding: 'Welcome to M3taLearn',
    login: 'Sign in · M3taLearn',
    forgot: 'Reset password · M3taLearn',
    '2fa': 'Two-factor authentication · M3taLearn',
    success: 'Signed in · M3taLearn',
  };

  let renderToken = 0;

  /** @returns {boolean} */
  const hasSeenOnboarding = () => store.get(CONFIG.storageKeys.onboardingSeen) === '1';

  /**
   * Routes that need prior state fall back to login.
   * @param {Route | null} requested
   * @returns {Route}
   */
  function resolveRoute(requested) {
    if (requested === null) return hasSeenOnboarding() ? 'login' : 'onboarding';
    if (requested === '2fa') {
      const challenge = state.challenge;
      if (!challenge || challenge.expiresAt < Date.now()) {
        state.challenge = null;
        return 'login';
      }
    }
    if (requested === 'success' && !state.user) return 'login';
    return requested;
  }

  /**
   * @param {Route} route
   * @param {{ replace?: boolean }} [options]
   */
  function navigate(route, options = {}) {
    const target = `#/${route}`;
    if (options.replace) {
      history.replaceState(null, '', target);
      void render(route);
    } else if (location.hash === target) {
      void render(route);
    } else {
      location.hash = target; // triggers hashchange → render
    }
  }

  /**
   * @param {HTMLElement} el
   * @param {Keyframe[]} keyframes
   * @param {number} duration
   * @returns {Promise<void>}
   */
  async function animate(el, keyframes, duration) {
    if (reducedMotion() || typeof el.animate !== 'function') return;
    try {
      await el.animate(keyframes, { duration, easing: 'cubic-bezier(0.22, 0.9, 0.24, 1)', fill: 'both' }).finished;
    } catch {
      /* animation cancelled by a newer navigation */
    }
  }

  /** @param {HTMLElement} el */
  function clearAnimations(el) {
    el.getAnimations().forEach((a) => a.cancel());
  }

  /** @param {Route} route */
  async function render(route) {
    const token = ++renderToken;
    const previous = state.route;
    state.route = route;
    document.title = TITLES[route];
    document.body.dataset.route = route;

    const targetView = route === 'onboarding' ? views.onboarding : views.auth;
    const otherView = route === 'onboarding' ? views.auth : views.onboarding;

    // View change (onboarding ⇄ auth): flip the old one away, bring the new one in.
    if (targetView.hidden) {
      if (!otherView.hidden) {
        await animate(otherView, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'perspective(1400px) rotateY(-14deg) translateZ(-120px)' }], 320);
        if (token !== renderToken) return;
        otherView.hidden = true;
        clearAnimations(otherView);
      }
      targetView.hidden = false;
      if (route === 'onboarding') onboarding.reset();
      void animate(targetView, [{ opacity: 0, transform: 'perspective(1400px) rotateY(14deg) translateZ(-120px)' }, { opacity: 1, transform: 'none' }], 650).then(() => clearAnimations(targetView));
    }

    if (route === 'onboarding') return;

    // Panel change inside the auth card.
    /** @type {Exclude<Route, 'onboarding'>} */
    const name = route;
    const next = panels[name];
    const visible = Object.values(panels).find((p) => !p.hidden && p !== next);
    if (visible) {
      await animate(visible, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'rotateY(12deg) translateZ(-50px)' }], 180);
      if (token !== renderToken) return;
      visible.hidden = true;
      clearAnimations(visible);
    }
    next.hidden = false;
    void animate(next, [{ opacity: 0, transform: 'rotateY(-14deg) translateZ(-60px) translateY(8px)' }, { opacity: 1, transform: 'none' }], 520).then(() => clearAnimations(next));

    if (previous !== route) panelHooks[name]?.();
    const heading = next.querySelector('h1[tabindex], h2[tabindex]');
    if (heading instanceof HTMLElement && !document.body.classList.contains('is-booting')) heading.focus({ preventScroll: true });
  }

  /* ======================================================================
     Onboarding
     ====================================================================== */

  const onboarding = (() => {
    const slides = $$('.ob-slide', views.onboarding);
    const dotsHost = $el('#ob-dots');
    const backBtn = $button('#ob-back');
    const nextBtn = $button('#ob-next');
    const nextLabel = $el('#ob-next-label');
    const stage = $el('#ob-stage');
    /** @type {HTMLElement[]} */
    let scenes = [];
    /** @type {HTMLButtonElement[]} */
    const dots = [];
    let index = 0;

    slides.forEach((slide, i) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'dot';
      dot.setAttribute('aria-label', `Go to slide ${i + 1}: ${slide.dataset.title ?? ''}`);
      dot.addEventListener('click', () => goTo(i));
      dotsHost.appendChild(dot);
      dots.push(dot);
    });

    /** @param {number} target */
    function goTo(target) {
      index = Math.min(Math.max(target, 0), slides.length - 1);
      slides.forEach((slide, i) => slide.classList.toggle('is-active', i === index));
      scenes.forEach((scene, i) => {
        scene.dataset.state = i === index ? 'active' : i < index ? 'prev' : 'next';
      });
      dots.forEach((dot, i) => {
        if (i === index) dot.setAttribute('aria-current', 'true');
        else dot.removeAttribute('aria-current');
      });
      backBtn.setAttribute('aria-hidden', String(index === 0));
      backBtn.tabIndex = index === 0 ? -1 : 0;
      nextLabel.textContent = index === slides.length - 1 ? 'Get started' : 'Next';
    }

    function finish() {
      store.set(CONFIG.storageKeys.onboardingSeen, '1');
      // Someone replaying the tour from inside the app is already signed in: take them back, not to login.
      if (CONFIG.useMock && mockSession.exists()) {
        window.location.assign(mockSession.home());
        return;
      }
      navigate('login');
    }

    nextBtn.addEventListener('click', () => (index === slides.length - 1 ? finish() : goTo(index + 1)));
    backBtn.addEventListener('click', () => goTo(index - 1));
    $button('#ob-skip').addEventListener('click', finish);

    document.addEventListener('keydown', (event) => {
      if (state.route !== 'onboarding' || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof HTMLElement && event.target.closest('button, a, input')) {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      }
      if (event.key === 'ArrowRight') goTo(index + 1);
      if (event.key === 'ArrowLeft') goTo(index - 1);
    });

    // Swipe on the 3D stage
    let startX = 0;
    let startY = 0;
    stage.addEventListener('pointerdown', (event) => {
      startX = event.clientX;
      startY = event.clientY;
    });
    stage.addEventListener('pointerup', (event) => {
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) goTo(index + (dx < 0 ? 1 : -1));
    });

    return {
      /** @param {HTMLElement[]} sceneEls */
      attach(sceneEls) {
        scenes = sceneEls;
        goTo(index);
      },
      reset() {
        goTo(0);
      },
    };
  })();

  /* ======================================================================
     Login panel
     ====================================================================== */

  const loginPanel = (() => {
    const form = $form('#login-form');
    const email = $input('#login-email');
    const password = $input('#login-password');
    const remember = $input('#login-remember');
    const toggle = $button('#login-toggle');
    const caps = $el('#login-caps');
    const submit = $button('#login-submit');
    const submitLabel = $el('.btn__label', submit);
    const alertEl = $el('#login-alert');
    const socials = $$('[data-provider]', panels.login).filter((n) => n instanceof HTMLButtonElement);
    /** @type {(() => void) | null} */
    let cancelCooldown = null;
    let cooling = false;

    const remembered = store.get(CONFIG.storageKeys.rememberedEmail);
    if (remembered) {
      email.value = remembered;
      remember.checked = true;
    }

    /** @param {boolean} busy @param {HTMLButtonElement | null} [active] */
    function lock(busy, active = null) {
      socials.forEach((btn) => {
        if (btn instanceof HTMLButtonElement) {
          btn.disabled = busy;
          if (btn === active) btn.classList.toggle('is-loading', busy);
          else btn.classList.remove('is-loading');
        }
      });
      email.readOnly = busy;
      password.readOnly = busy;
    }

    /** @param {number} seconds */
    function applyCooldown(seconds) {
      cancelCooldown?.();
      cooling = true;
      cancelCooldown = startCooldown(submit, submitLabel, 'Sign in', seconds, (n) => `Try again in ${n}s`, () => {
        cooling = false;
      });
    }

    toggle.addEventListener('click', () => {
      const showing = password.type === 'text';
      password.type = showing ? 'password' : 'text';
      toggle.setAttribute('aria-pressed', String(!showing));
      toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      const use = toggle.querySelector('use');
      use?.setAttribute('href', showing ? '#i-eye' : '#i-eye-off');
      password.focus();
    });

    /** @param {KeyboardEvent} event */
    const checkCaps = (event) => {
      caps.hidden = !event.getModifierState('CapsLock');
    };
    password.addEventListener('keydown', checkCaps);
    password.addEventListener('keyup', checkCaps);
    password.addEventListener('blur', () => (caps.hidden = true));

    email.addEventListener('input', () => email.getAttribute('aria-invalid') === 'true' && setFieldError(email, null));
    password.addEventListener('input', () => password.getAttribute('aria-invalid') === 'true' && setFieldError(password, null));

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      setAlert(alertEl, null);

      const emailError = validateEmail(email.value);
      const passwordError = validatePassword(password.value);
      setFieldError(email, emailError);
      setFieldError(password, passwordError);
      if (emailError || passwordError) {
        (emailError ? email : password).focus();
        shake(form);
        return;
      }

      setLoading(submit, true);
      lock(true);
      const result = await AuthApi.login({ email: email.value.trim(), password: password.value, remember: remember.checked });
      setLoading(submit, false);
      lock(false);

      if (!result.ok) {
        setAlert(alertEl, result.error.message);
        if (result.error.code === 'rate_limited') applyCooldown(result.error.retryAfterSec ?? 30);
        if (result.error.code === 'invalid_credentials') {
          password.value = '';
          password.focus();
        }
        shake(form);
        return;
      }

      if (remember.checked) store.set(CONFIG.storageKeys.rememberedEmail, email.value.trim());
      else store.remove(CONFIG.storageKeys.rememberedEmail);
      password.value = '';

      if (result.data.status === 'two_factor_required') {
        state.challenge = {
          challengeId: result.data.challengeId,
          email: email.value.trim(),
          expiresAt: Date.now() + result.data.expiresInSec * 1000,
        };
        navigate('2fa');
      } else {
        completeSignIn(result.data.user);
      }
    });

    for (const btn of socials) {
      if (!(btn instanceof HTMLButtonElement)) continue;
      btn.addEventListener('click', async () => {
        const provider = btn.dataset.provider;
        if (!isProvider(provider) || btn.disabled) return;
        setAlert(alertEl, null);
        lock(true, btn);
        submit.disabled = true;
        const result = await AuthApi.startOAuth(provider);
        if (result.ok && result.data === null) return; // browser is leaving for the provider
        lock(false);
        submit.disabled = cooling;
        if (!result.ok) {
          setAlert(alertEl, result.error.message);
        } else if (result.data) {
          completeSignIn(result.data);
        }
      });
    }

    return {
      onShow() {
        state.user = null;
        state.challenge = null;
        setAlert(alertEl, state.notice);
        state.notice = null;
        const demo = $el('#demo-hint');
        if (CONFIG.useMock) {
          demo.hidden = false;
          demo.textContent = `Demo mode — any email, password ${MOCK.password}, then code ${MOCK.code}.`;
        } else {
          demo.hidden = true;
        }
      },
    };
  })();

  /** @param {User} user */
  function completeSignIn(user) {
    // Demo only: the real session is an httpOnly cookie set by the server.
    if (CONFIG.useMock) mockSession.save(user);
    state.user = user;
    state.challenge = null;
    navigate('success');
  }

  /* ======================================================================
     Forgot password panel
     ====================================================================== */

  const forgotPanel = (() => {
    const requestBox = $el('#forgot-request');
    const doneBox = $el('#forgot-done');
    const form = $form('#forgot-form');
    const email = $input('#forgot-email');
    const submit = $button('#forgot-submit');
    const alertEl = $el('#forgot-alert');
    const sentTo = $el('#forgot-sent-to');
    const resend = $button('#forgot-resend');
    const resendLabel = $el('#forgot-resend-label');
    /** @type {(() => void) | null} */
    let cancelCooldown = null;

    email.addEventListener('input', () => email.getAttribute('aria-invalid') === 'true' && setFieldError(email, null));

    /** @param {string} address @param {HTMLButtonElement} button */
    async function send(address, button) {
      setAlert(alertEl, null);
      setLoading(button, true);
      const result = await AuthApi.requestPasswordReset(address);
      setLoading(button, false);
      if (!result.ok) {
        setAlert(alertEl, result.error.message);
        if (result.error.code === 'rate_limited') toast(`Wait ${result.error.retryAfterSec ?? 30} seconds before asking again.`);
        return false;
      }
      return true;
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const error = validateEmail(email.value);
      setFieldError(email, error);
      if (error) {
        email.focus();
        shake(form);
        return;
      }
      const address = email.value.trim();
      if (await send(address, submit)) {
        sentTo.textContent = address;
        requestBox.hidden = true;
        doneBox.hidden = false;
        cancelCooldown?.();
        cancelCooldown = startCooldown(resend, resendLabel, 'Send it again', 30, (n) => `Send it again in ${n}s`);
        $el('#forgot-done-title').focus();
      }
    });

    resend.addEventListener('click', async () => {
      if (await send(sentTo.textContent ?? '', resend)) {
        toast('Reset link sent again.');
        cancelCooldown?.();
        cancelCooldown = startCooldown(resend, resendLabel, 'Send it again', 30, (n) => `Send it again in ${n}s`);
      }
    });

    return {
      onShow() {
        cancelCooldown?.();
        requestBox.hidden = false;
        doneBox.hidden = true;
        setAlert(alertEl, null);
        setFieldError(email, null);
        const typed = $input('#login-email').value.trim();
        if (!email.value && typed) email.value = typed;
      },
    };
  })();

  /* ======================================================================
     Two-factor panel
     ====================================================================== */

  const twoFactorPanel = (() => {
    const form = $form('#tfa-form');
    const digits = /** @type {HTMLInputElement[]} */ ($$('.otp__digit', form).filter((n) => n instanceof HTMLInputElement));
    const otp = $el('.otp', form);
    const totpBox = $el('#tfa-totp');
    const backupBox = $el('#tfa-backup');
    const backupInput = $input('#tfa-backup-input');
    const switchBtn = $button('#tfa-switch');
    const trust = $input('#tfa-trust');
    const submit = $button('#tfa-submit');
    const alertEl = $el('#tfa-alert');
    const emailEl = $el('#tfa-email');
    const sub = $el('#tfa-sub');
    let mode = /** @type {'totp' | 'backup'} */ ('totp');
    let busy = false;

    const readCode = () => (mode === 'totp' ? digits.map((d) => d.value).join('') : backupInput.value.trim());

    function clearDigits() {
      digits.forEach((d) => {
        d.value = '';
        d.classList.remove('is-filled');
      });
    }

    /** @param {number} start @param {string} value */
    function fillFrom(start, value) {
      const chars = value.replace(/\D/g, '').slice(0, CONFIG.otpLength - start);
      chars.split('').forEach((char, offset) => {
        const target = digits[start + offset];
        if (target) {
          target.value = char;
          target.classList.add('is-filled');
        }
      });
      const focusAt = Math.min(start + chars.length, digits.length - 1);
      digits[focusAt]?.focus();
    }

    /** @param {'totp' | 'backup'} next */
    function setMode(next) {
      mode = next;
      totpBox.hidden = next !== 'totp';
      backupBox.hidden = next !== 'backup';
      switchBtn.textContent = next === 'totp' ? 'Use a backup code instead' : 'Use your authenticator app instead';
      const lead = sub.firstChild;
      if (lead) {
        lead.textContent =
          next === 'totp'
            ? 'Enter the 6-digit code from your authenticator app to finish signing in as '
            : 'Enter one of your saved backup codes to finish signing in as ';
      }
      setAlert(alertEl, null);
      otp.classList.remove('has-error');
      (next === 'totp' ? digits[0] : backupInput)?.focus();
    }

    async function verify() {
      if (busy) return;
      const challenge = state.challenge;
      if (!challenge || challenge.expiresAt < Date.now()) {
        state.challenge = null;
        state.notice = ERROR_MESSAGES.challenge_expired;
        navigate('login');
        return;
      }
      const code = readCode();
      const complete = mode === 'totp' ? code.length === CONFIG.otpLength : code.replace(/[\s-]/g, '').length >= 8;
      if (!complete) {
        setAlert(alertEl, mode === 'totp' ? `Enter all ${CONFIG.otpLength} digits.` : 'Enter your 8-character backup code.');
        (mode === 'totp' ? digits[code.length] ?? digits[0] : backupInput)?.focus();
        return;
      }

      busy = true;
      setAlert(alertEl, null);
      otp.classList.remove('has-error');
      setLoading(submit, true);
      digits.forEach((d) => (d.readOnly = true));
      const result = await AuthApi.verifyTwoFactor({ challengeId: challenge.challengeId, code, kind: mode, trustDevice: trust.checked });
      setLoading(submit, false);
      digits.forEach((d) => (d.readOnly = false));
      busy = false;

      if (result.ok) {
        completeSignIn(result.data);
        return;
      }
      if (result.error.code === 'challenge_expired') {
        state.challenge = null;
        state.notice = result.error.message;
        navigate('login');
        return;
      }
      setAlert(alertEl, result.error.message);
      shake(mode === 'totp' ? otp : backupBox);
      if (mode === 'totp') {
        otp.classList.add('has-error');
        clearDigits();
        digits[0]?.focus();
      } else {
        backupInput.select();
      }
    }

    digits.forEach((input, i) => {
      input.addEventListener('focus', () => input.select());
      input.addEventListener('input', () => {
        otp.classList.remove('has-error');
        const cleaned = input.value.replace(/\D/g, '');
        if (!cleaned) {
          input.value = '';
          input.classList.remove('is-filled');
          return;
        }
        if (cleaned.length > 1) {
          // Autofill / SMS suggestion delivering the whole code into one box
          input.value = '';
          fillFrom(i === 0 ? 0 : i, cleaned);
        } else {
          input.value = cleaned;
          input.classList.add('is-filled');
          digits[i + 1]?.focus();
        }
        if (digits.every((d) => d.value)) void verify();
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Backspace') {
          if (input.value) {
            input.value = '';
            input.classList.remove('is-filled');
          } else if (i > 0) {
            const prev = digits[i - 1];
            if (prev) {
              prev.value = '';
              prev.classList.remove('is-filled');
              prev.focus();
            }
          }
          event.preventDefault();
        } else if (event.key === 'ArrowLeft') {
          digits[i - 1]?.focus();
          event.preventDefault();
        } else if (event.key === 'ArrowRight') {
          digits[i + 1]?.focus();
          event.preventDefault();
        }
      });
      input.addEventListener('paste', (event) => {
        const text = event.clipboardData?.getData('text') ?? '';
        const cleaned = text.replace(/\D/g, '');
        if (!cleaned) return;
        event.preventDefault();
        fillFrom(0, cleaned);
        if (digits.every((d) => d.value)) void verify();
      });
    });

    backupInput.addEventListener('input', () => setAlert(alertEl, null));
    switchBtn.addEventListener('click', () => setMode(mode === 'totp' ? 'backup' : 'totp'));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void verify();
    });
    $el('#tfa-back').addEventListener('click', () => {
      state.challenge = null;
    });

    return {
      onShow() {
        clearDigits();
        backupInput.value = '';
        trust.checked = false;
        busy = false;
        setMode('totp');
        emailEl.textContent = state.challenge ? maskEmail(state.challenge.email) : '';
        window.setTimeout(() => digits[0]?.focus(), 60);
      },
    };
  })();

  /* ======================================================================
     Success panel
     ====================================================================== */

  const successPanel = (() => {
    const nameEl = $el('#success-name');
    const cont = $button('#success-continue');
    /** @type {number} */
    let redirectTimer = 0;

    const goToDashboard = () => {
      window.clearTimeout(redirectTimer);
      window.location.assign(homeForRole(state.user?.role));
    };
    cont.addEventListener('click', goToDashboard);

    return {
      onShow() {
        const user = state.user;
        nameEl.textContent = user ? user.name : 'student';
        if (user) window.dispatchEvent(new CustomEvent('m3ta:authenticated', { detail: user }));
        window.clearTimeout(redirectTimer);
        redirectTimer = window.setTimeout(goToDashboard, 1800);
      },
    };
  })();

  /** @type {Record<Exclude<Route, 'onboarding'>, (() => void) | undefined>} */
  const panelHooks = {
    login: loginPanel.onShow,
    forgot: forgotPanel.onShow,
    '2fa': twoFactorPanel.onShow,
    success: successPanel.onShow,
  };

  /* ======================================================================
     Boot
     ====================================================================== */

  /** Reads ?error= after an OAuth round trip, then cleans the URL. Only known codes are shown. */
  function consumeOAuthError() {
    const params = new URLSearchParams(location.search);
    const code = params.get('error');
    if (!code) return;
    if (code === 'oauth_denied') state.notice = 'Sign-in was cancelled. Choose a provider or use your email.';
    else if (code === 'oauth_failed') state.notice = 'We couldn\'t sign you in with that provider. Try again or use your email.';
    history.replaceState(null, '', `${location.pathname}${location.hash}`);
  }

  function bootScenes() {
    if (!Scene) return;
    Scene.initParallax();
    const canvas = $el('#bg-canvas');
    if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    onboarding.attach(Scene.buildOnboardingScenes($el('#ob-scenes')));
    Scene.buildLogoScene($el('#brand-scene'));
    Scene.buildLogoScene($el('#mobile-logo'), { compact: true });
  }

  function boot() {
    bootScenes();

    $button('#replay-intro').addEventListener('click', () => {
      store.remove(CONFIG.storageKeys.onboardingSeen);
      navigate('onboarding');
    });

    consumeOAuthError();

    const start = async () => {
      await render(resolveRoute(toRoute(location.hash.replace(/^#\/?/, '') || null)));
      document.body.classList.remove('is-booting');
      if (state.route && state.route !== 'onboarding') {
        const heading = panels[state.route]?.querySelector('h1[tabindex], h2[tabindex]');
        if (heading instanceof HTMLElement) heading.focus({ preventScroll: true });
      }
    };
    void start();

    window.addEventListener('hashchange', () => {
      const requested = toRoute(location.hash.replace(/^#\/?/, '') || null);
      const resolved = resolveRoute(requested);
      if (resolved !== requested) history.replaceState(null, '', `#/${resolved}`);
      void render(resolved);
    });
  }

  boot();
})();
