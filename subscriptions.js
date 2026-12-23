// @ts-check
/**
 * M3taLearn — Subscriptions & Payment Gateways UI (Phase 5).
 * Connects to /api/payments/plans, /api/subscriptions/me, /api/payments/checkout, and /api/payments/verify/:ref.
 */
(() => {
  'use strict';

  const shared = /** @type {any} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {any} */ (Reflect.get(window, 'M3Shell'));
  if (!shared || !shell) throw new Error('config.js and shell.js must load before subscriptions.js');

  const CONFIG = shared;
  const Shell = shell;
  const Scene = /** @type {any} */ (Reflect.get(window, 'M3Scene'));
  const { h } = Shell.dom;

  const MOCK_CATALOG = {
    free: { plan: 'free', label: 'Free Tier', amountCents: 0, currency: 'NGN', aiTutorDailyTokens: 5000, aiQuizGenerationsPerWeek: 3, essayEvaluationsPerWeek: 1, voiceTutoringEnabled: false, offlineDownloadsEnabled: false, macroAnalyticsEnabled: false, cohortManagementEnabled: false, customAssignmentsEnabled: false },
    pro: { plan: 'pro', label: 'Student Pro', amountCents: 350000, currency: 'NGN', aiTutorDailyTokens: 50000, aiQuizGenerationsPerWeek: 100, essayEvaluationsPerWeek: 50, voiceTutoringEnabled: true, offlineDownloadsEnabled: true, macroAnalyticsEnabled: true, cohortManagementEnabled: false, customAssignmentsEnabled: false },
    school: { plan: 'school', label: 'School Institution', amountCents: 200000, currency: 'NGN', aiTutorDailyTokens: 60000, aiQuizGenerationsPerWeek: 200, essayEvaluationsPerWeek: 100, voiceTutoringEnabled: true, offlineDownloadsEnabled: true, macroAnalyticsEnabled: true, cohortManagementEnabled: true, customAssignmentsEnabled: true },
    campus: { plan: 'campus', label: 'University Campus', amountCents: 150000, currency: 'NGN', aiTutorDailyTokens: 100000, aiQuizGenerationsPerWeek: 500, essayEvaluationsPerWeek: 250, voiceTutoringEnabled: true, offlineDownloadsEnabled: true, macroAnalyticsEnabled: true, cohortManagementEnabled: true, customAssignmentsEnabled: true },
  };

  let selectedProvider = 'paystack';
  let mockActivePlan = 'free';
  let activeCheckoutRef = '';

  /** @param {string} selector */
  function $el(selector) {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error(`Missing element: ${selector}`);
    return node;
  }

  /** @param {string} msg @param {boolean} [isError] */
  function showNotice(msg, isError = false) {
    const box = $el('#subs-notice');
    box.hidden = false;
    box.className = isError ? 'notice notice--error' : 'notice';
    box.textContent = msg;
  }

  /** @param {string} method @param {string} path @param {any} [body] */
  async function api(method, path, body) {
    const headers = { Accept: 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    const csrf = document.querySelector('meta[name="csrf-token"]');
    if (method !== 'GET' && csrf instanceof HTMLMetaElement && csrf.content) headers['X-CSRF-Token'] = csrf.content;
    const res = await fetch(`${CONFIG.apiBase}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!res.ok) {
      const text = await res.text();
      return { ok: false, error: text || `HTTP ${res.status}` };
    }
    return { ok: true, data: await res.json() };
  }

  /** @param {number} amountCents @param {string} currency */
  function formatMoney(amountCents, currency) {
    const major = amountCents / 100;
    return `${currency} ${major.toLocaleString()}`;
  }

  /** @param {any} sub */
  function renderCurrentSubscription(sub) {
    const ent = sub.entitlements || MOCK_CATALOG[sub.plan] || MOCK_CATALOG.free;
    $el('#cur-plan-name').textContent = ent.label || sub.plan;
    $el('#cur-plan-status').textContent = sub.status || 'active';

    const meta = sub.subscriberType === 'school'
      ? `Licensed via ${sub.schoolName || 'Institutional Membership'}`
      : sub.renewsAt
      ? `Active until ${new Date(sub.renewsAt).toLocaleDateString()}`
      : 'Default Free Entitlement Tier';
    $el('#cur-plan-meta').textContent = meta;

    const cancelBtn = $el('#btn-cancel-sub');
    cancelBtn.hidden = !(sub.plan !== 'free' && sub.subscriberType === 'student');

    const grid = $el('#cur-entitlements');
    grid.replaceChildren(
      entitlementBox('Daily AI Tutor Tokens', ent.aiTutorDailyTokens.toLocaleString()),
      entitlementBox('AI Quizzes / Week', String(ent.aiQuizGenerationsPerWeek)),
      entitlementBox('Essay Grading / Week', String(ent.essayEvaluationsPerWeek)),
      entitlementBox('Voice Tutoring', ent.voiceTutoringEnabled ? 'Enabled' : 'Upgrade to Pro'),
      entitlementBox('Offline Sync', ent.offlineDownloadsEnabled ? 'Enabled' : 'Locked'),
      entitlementBox('Macro Analytics', ent.macroAnalyticsEnabled ? 'Enabled' : 'Locked'),
    );
  }

  /** @param {string} label @param {string} value */
  function entitlementBox(label, value) {
    const box = h('div', 'ent-item');
    box.append(h('span', 'ent-item__label', label), h('span', 'ent-item__val', value));
    return box;
  }

  /** @param {Record<string, any>} catalog @param {string} currentPlan */
  function renderPlans(catalog, currentPlan) {
    const grid = $el('#plans-grid');
    grid.replaceChildren();

    for (const key of ['free', 'pro', 'school', 'campus']) {
      const p = catalog[key];
      if (!p) continue;
      const isCurrent = p.plan === currentPlan;
      const card = h('article', isCurrent ? 'plan-card plan-card--active' : 'plan-card');
      card.append(h('h3', 'plan-card__title', p.label));

      const price = h('div', 'plan-card__price');
      if (p.amountCents === 0) {
        price.textContent = 'Free';
      } else {
        price.append(
          document.createTextNode(formatMoney(p.amountCents, p.currency)),
          h('small', undefined, p.plan === 'school' || p.plan === 'campus' ? ' / seat / mo' : ' / mo'),
        );
      }
      card.append(price);

      const ul = h('ul', 'plan-card__features');
      const items = [
        `${p.aiTutorDailyTokens.toLocaleString()} AI tutor tokens/day`,
        `${p.aiQuizGenerationsPerWeek} AI quizzes/week`,
        p.voiceTutoringEnabled ? 'Voice Tutor + Audio Lessons' : 'Standard text AI tutor',
        p.offlineDownloadsEnabled ? 'Offline mobile downloads' : 'Online-only access',
        p.cohortManagementEnabled ? 'Institution cohorts & LMS LTI 1.3' : 'Individual study workspace',
      ];
      for (const text of items) ul.append(h('li', undefined, text));
      card.append(ul);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isCurrent ? 'btn btn--secondary' : 'btn btn--primary';
      btn.textContent = isCurrent ? 'Current Plan' : p.plan === 'free' ? 'Included' : `Subscribe via ${selectedProvider === 'paystack' ? 'Paystack' : 'Flutterwave'}`;
      btn.disabled = isCurrent || p.plan === 'free';
      btn.addEventListener('click', () => void startCheckout(p.plan));
      card.append(btn);

      grid.append(card);
    }
  }

  /** @param {string} plan */
  async function startCheckout(plan) {
    const seatsInput = document.getElementById('school-seats-input');
    const seats = seatsInput instanceof HTMLInputElement ? Math.max(1, Number(seatsInput.value) || 50) : 50;

    if (CONFIG.useMock) {
      activeCheckoutRef = `${selectedProvider === 'paystack' ? 'pstk' : 'flw'}_demo_${Date.now()}`;
      const p = MOCK_CATALOG[plan];
      const total = (plan === 'school' || plan === 'campus') ? p.amountCents * seats : p.amountCents;
      showCheckoutBox(activeCheckoutRef, `https://checkout.${selectedProvider}.com/${activeCheckoutRef}`, plan, formatMoney(total, 'NGN'));
      return;
    }

    const res = await api('POST', '/payments/checkout', {
      plan,
      provider: selectedProvider,
      seats: (plan === 'school' || plan === 'campus') ? seats : undefined,
    });
    if (!res.ok) {
      showNotice(`Could not initialize checkout: ${res.error}`, true);
      return;
    }
    const s = res.data;
    activeCheckoutRef = s.reference;
    showCheckoutBox(s.reference, s.authorizationUrl, s.plan, formatMoney(s.amountCents, s.currency));
  }

  /** @param {string} ref @param {string} url @param {string} plan @param {string} amountFormatted */
  function showCheckoutBox(ref, url, plan, amountFormatted) {
    const box = $el('#checkout-box');
    box.hidden = false;
    box.dataset.plan = plan;
    $el('#checkout-summary').textContent = `Reference ${ref} initialized for ${plan.toUpperCase()} (${amountFormatted}). Click below to verify settlement.`;
    const link = document.getElementById('checkout-link');
    if (link instanceof HTMLAnchorElement) link.href = url;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function verifyActiveCheckout() {
    if (!activeCheckoutRef) return;
    const box = $el('#checkout-box');
    const targetPlan = box.dataset.plan || 'pro';

    if (CONFIG.useMock) {
      mockActivePlan = targetPlan;
      box.hidden = true;
      showNotice(`Payment verified (${activeCheckoutRef}). ${MOCK_CATALOG[targetPlan].label} is now active!`);
      await load();
      return;
    }

    const res = await api('POST', `/payments/verify/${encodeURIComponent(activeCheckoutRef)}`);
    if (!res.ok) {
      showNotice(`Verification failed: ${res.error}`, true);
      return;
    }
    box.hidden = true;
    showNotice(`Payment verified! Plan ${res.data.plan.toUpperCase()} is now active.`);
    await load();
  }

  async function cancelSubscription() {
    if (CONFIG.useMock) {
      mockActivePlan = 'free';
      showNotice('Subscription canceled. Reverted to Free tier.');
      await load();
      return;
    }
    const res = await api('POST', '/subscriptions/cancel');
    if (!res.ok) {
      showNotice(`Cancel failed: ${res.error}`, true);
      return;
    }
    showNotice('Subscription canceled.');
    await load();
  }

  async function load() {
    const user = await Shell.loadUser();
    if (!user.ok) {
      if (user.error.code === 'unauthorized') Shell.redirectToLogin();
      return;
    }
    Shell.setUser(user.data.name, user.data.role);

    if (CONFIG.useMock) {
      renderCurrentSubscription({
        plan: mockActivePlan,
        status: 'active',
        subscriberType: mockActivePlan === 'free' ? 'free' : 'student',
        renewsAt: mockActivePlan === 'free' ? null : new Date(Date.now() + 30 * 86400000).toISOString(),
        entitlements: MOCK_CATALOG[mockActivePlan],
      });
      renderPlans(MOCK_CATALOG, mockActivePlan);
      return;
    }

    const [plansRes, subRes] = await Promise.all([api('GET', '/payments/plans'), api('GET', '/subscriptions/me')]);
    const catalog = plansRes.ok ? plansRes.data : MOCK_CATALOG;
    const sub = subRes.ok ? subRes.data : { plan: 'free', status: 'active', subscriberType: 'free', entitlements: catalog.free };
    renderCurrentSubscription(sub);
    renderPlans(catalog, sub.plan);
  }

  function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = document.querySelector('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'subscriptions' });

    for (const btn of document.querySelectorAll('.gw-btn')) {
      btn.addEventListener('click', () => {
        selectedProvider = btn.getAttribute('data-provider') || 'paystack';
        for (const b of document.querySelectorAll('.gw-btn')) {
          const active = b === btn;
          b.classList.toggle('is-selected', active);
          b.setAttribute('aria-checked', String(active));
        }
        void load();
      });
    }

    $el('#btn-verify-ref').addEventListener('click', () => void verifyActiveCheckout());
    $el('#btn-cancel-sub').addEventListener('click', () => void cancelSubscription());

    document.body.classList.remove('is-booting');
    void load();
  }

  boot();
})();
