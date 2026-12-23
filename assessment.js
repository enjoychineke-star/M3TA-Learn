// @ts-check
/**
 * M3taLearn — Student Diagnostic Assessment Form & Dashboard Calibration.
 * Handles the baseline evaluation across Biodata, Academic History,
 * Best / Good / Difficult topic scoring, Career Interests, Study Habits,
 * Social/Cultural Context, and Goals.
 */
(() => {
  'use strict';

  const shared = /** @type {any} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {any} */ (Reflect.get(window, 'M3Shell'));
  const scene = /** @type {any} */ (Reflect.get(window, 'M3Scene'));

  if (!shared || !shell) {
    throw new Error('config.js and shell.js must load before assessment.js');
  }

  const CONFIG = shared;
  const Shell = shell;

  /** @type {Array<{ subject: string, topicId: string, topicName: string, rating: 'best' | 'good' | 'difficult' }>} */
  let currentTopicRatings = [
    { subject: 'Mathematics', topicId: 'math.ss2.quadratic', topicName: 'Quadratic Equations', rating: 'best' },
    { subject: 'Chemistry', topicId: 'chem.ss2.periodic', topicName: 'Periodic Trends', rating: 'best' },
    { subject: 'Biology', topicId: 'bio.ss2.cells', topicName: 'Cell Biology', rating: 'good' },
    { subject: 'Physics', topicId: 'phy.ss2.motion', topicName: 'Projectiles & Motion', rating: 'difficult' },
    { subject: 'Mathematics', topicId: 'math.ss2.surds', topicName: 'Surds & Indices', rating: 'difficult' },
  ];

  async function request(method, path, body) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), CONFIG.requestTimeoutMs ?? 15000);
    try {
      const headers = { Accept: 'application/json' };
      if (body) headers['Content-Type'] = 'application/json';
      const csrf = document.querySelector('meta[name="csrf-token"]');
      if (method !== 'GET' && csrf instanceof HTMLMetaElement && csrf.content) {
        headers['X-CSRF-Token'] = csrf.content;
      }

      const response = await fetch(`${CONFIG.apiBase}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        const text = await response.text();
        return { ok: false, error: text };
      }
      return { ok: true, data: await response.json() };
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      window.clearTimeout(timer);
    }
  }

  function renderTopicList(rating, containerId) {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = '';

    const list = currentTopicRatings.filter((t) => t.rating === rating);
    if (list.length === 0) {
      el.innerHTML = '<span class="field-help" style="padding: 0.5rem 0;">No topics added yet.</span>';
      return;
    }

    list.forEach((item, index) => {
      const itemEl = document.createElement('div');
      itemEl.className = 'topic-item';
      itemEl.innerHTML = `
        <div>
          <span class="topic-item__name">${escapeHtml(item.topicName)}</span>
          <span class="topic-item__subj">(${escapeHtml(item.subject)})</span>
        </div>
        <button type="button" class="topic-item__del" title="Remove topic" data-index="${index}" data-rating="${rating}">&times;</button>
      `;
      el.appendChild(itemEl);
    });

    el.querySelectorAll('.topic-item__del').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const tBtn = /** @type {HTMLElement} */ (e.currentTarget);
        const r = tBtn.dataset.rating;
        const subList = currentTopicRatings.filter((t) => t.rating === r);
        const idx = Number(tBtn.dataset.index);
        const targetItem = subList[idx];
        if (targetItem) {
          currentTopicRatings = currentTopicRatings.filter((t) => t !== targetItem);
          renderAllTopicColumns();
        }
      });
    });
  }

  function renderAllTopicColumns() {
    renderTopicList('best', 'topics-best');
    renderTopicList('good', 'topics-good');
    renderTopicList('difficult', 'topics-diff');
  }

  function setupTopicAdders() {
    const wire = (btnId, inputId, subjId, rating) => {
      const btn = document.getElementById(btnId);
      const input = /** @type {HTMLInputElement | null} */ (document.getElementById(inputId));
      const subj = /** @type {HTMLSelectElement | null} */ (document.getElementById(subjId));

      if (!btn || !input || !subj) return;
      btn.addEventListener('click', () => {
        const name = input.value.trim();
        if (!name) return;
        const topicId = `${subj.value.toLowerCase().slice(0, 4)}.${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
        currentTopicRatings.push({
          subject: subj.value,
          topicId,
          topicName: name,
          rating,
        });
        input.value = '';
        renderAllTopicColumns();
      });
    };

    wire('btn-add-best', 'add-best-name', 'add-best-subj', 'best');
    wire('btn-add-good', 'add-good-name', 'add-good-subj', 'good');
    wire('btn-add-diff', 'add-diff-name', 'add-diff-subj', 'difficult');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function loadExistingAssessment() {
    const res = await request('GET', '/assessment');
    if (res.ok && res.data && res.data.assessment) {
      const asm = res.data.assessment;
      const form = /** @type {HTMLFormElement} */ (document.getElementById('assessment-form'));
      if (!form) return;

      const setVal = (id, val) => {
        const el = form.elements.namedItem(id);
        if (el && val !== undefined && val !== null) {
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
            el.value = String(val);
          }
        }
      };

      setVal('studentName', asm.studentName);
      setVal('age', asm.age);
      setVal('religion', asm.religion);
      setVal('address', asm.address);
      setVal('gradeLevel', asm.gradeLevel);
      setVal('careerInterest', asm.careerInterest);
      setVal('studyDurationMinutes', asm.studyDurationMinutes);
      setVal('preferredStudyPeriod', asm.preferredStudyPeriod);
      setVal('familyValues', asm.familyValues);
      setVal('friendshipValues', asm.friendshipValues);
      setVal('hobbies', asm.hobbies);
      setVal('talents', asm.talents);
      setVal('homeChores', asm.homeChores);
      setVal('culturalBooks', asm.culturalBooks);
      setVal('goalsEvaluation', asm.goalsEvaluation);
      setVal('assessmentSummary', asm.assessmentSummary);
      setVal('planGoalSetting', asm.planGoalSetting);

      if (asm.bestSubjectsOrder && Array.isArray(asm.bestSubjectsOrder)) {
        setVal('bestSubjectsOrder', asm.bestSubjectsOrder.join(', '));
      }

      if (asm.topicRatings && asm.topicRatings.length > 0) {
        currentTopicRatings = asm.topicRatings;
        renderAllTopicColumns();
      }

      const statusMsg = document.getElementById('status-msg');
      if (statusMsg) {
        statusMsg.hidden = false;
        statusMsg.className = 'notice notice--info';
        statusMsg.textContent = 'Editing your completed diagnostic assessment. Changes will re-calibrate your dashboard focus queue.';
      }
    }
  }

  function setupFormSubmission() {
    const form = /** @type {HTMLFormElement | null} */ (document.getElementById('assessment-form'));
    if (!form) return;

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submitBtn = /** @type {HTMLButtonElement | null} */ (document.getElementById('btn-submit'));
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Calibrating Dashboard...';
      }

      const formData = new FormData(form);
      const bestSubjectsRaw = String(formData.get('bestSubjectsOrder') ?? '');
      const bestSubjectsOrder = bestSubjectsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const payload = {
        studentName: String(formData.get('studentName') ?? '').trim(),
        age: formData.get('age') ? Number(formData.get('age')) : undefined,
        religion: String(formData.get('religion') ?? '').trim() || undefined,
        address: String(formData.get('address') ?? '').trim() || undefined,
        gradeLevel: String(formData.get('gradeLevel') ?? 'SS 2'),
        pastResultsAvailable: formData.get('pastResultsAvailable') === 'true',
        bestSubjectsOrder,
        careerInterest: String(formData.get('careerInterest') ?? '').trim(),
        hasPersonalTimetable: formData.get('hasPersonalTimetable') === 'true',
        studyDurationMinutes: Number(formData.get('studyDurationMinutes') ?? 60),
        preferredStudyPeriod: String(formData.get('preferredStudyPeriod') ?? 'evening'),
        familyValues: String(formData.get('familyValues') ?? '').trim() || undefined,
        friendshipValues: String(formData.get('friendshipValues') ?? '').trim() || undefined,
        hobbies: String(formData.get('hobbies') ?? '').trim() || undefined,
        talents: String(formData.get('talents') ?? '').trim() || undefined,
        homeChores: String(formData.get('homeChores') ?? '').trim() || undefined,
        culturalBooks: String(formData.get('culturalBooks') ?? '').trim() || undefined,
        goalsEvaluation: String(formData.get('goalsEvaluation') ?? '').trim() || undefined,
        assessmentSummary: String(formData.get('assessmentSummary') ?? '').trim() || undefined,
        planGoalSetting: String(formData.get('planGoalSetting') ?? '').trim() || undefined,
        topicRatings: currentTopicRatings,
      };

      const res = await request('POST', '/assessment', payload);
      if (res.ok) {
        const statusMsg = document.getElementById('status-msg');
        if (statusMsg) {
          statusMsg.hidden = false;
          statusMsg.className = 'notice notice--success';
          statusMsg.textContent = 'Assessment saved! Your dashboard and study plan have been calibrated. Redirecting...';
        }
        window.setTimeout(() => {
          window.location.href = 'dashboard.html';
        }, 1200);
      } else {
        alert('Failed to save assessment: ' + (res.error ?? 'Please check your inputs'));
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Save Assessment & Prime Dashboard →';
        }
      }
    });
  }

  async function boot() {
    Shell.mount({ current: 'dashboard' });
    const userRes = await Shell.loadUser();
    if (!userRes.ok) {
      Shell.redirectToLogin();
      return;
    }
    Shell.setUser(userRes.data.name);

    if (scene && scene.initBackground) {
      const canvas = document.getElementById('bg-canvas');
      if (canvas instanceof HTMLCanvasElement) scene.initBackground(canvas);
    }

    renderAllTopicColumns();
    setupTopicAdders();
    setupFormSubmission();
    await loadExistingAssessment();

    document.body.classList.remove('is-booting');
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
