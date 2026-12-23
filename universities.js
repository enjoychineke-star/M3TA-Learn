// @ts-check
/**
 * M3taLearn — University & Campus Portal UI (Phase 6).
 * Covers Faculties, Departments, Matric Enrollment, NUC Accreditation Analytics,
 * Faculty Courseware Repositories, and LTI 1.3 LMS Interoperability.
 */
(() => {
  'use strict';

  const shared = /** @type {any} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {any} */ (Reflect.get(window, 'M3Shell'));
  if (!shared || !shell) throw new Error('config.js and shell.js must load before universities.js');

  const CONFIG = shared;
  const Shell = shell;
  const Scene = /** @type {any} */ (Reflect.get(window, 'M3Scene'));
  const { h } = Shell.dom;

  const mockState = {
    faculties: [
      { id: '22222222-3333-4444-5555-666666666666', name: 'Faculty of Science', code: 'SCI', deanName: 'Prof. Adebayo', departmentCount: 2 },
      { id: '22222222-3333-4444-5555-777777777777', name: 'Faculty of Engineering', code: 'ENG', deanName: 'Prof. Okonkwo', departmentCount: 1 },
    ],
    departments: [
      { id: '33333333-4444-5555-6666-777777777777', facultyId: '22222222-3333-4444-5555-666666666666', facultyName: 'Faculty of Science', name: 'Computer Science', code: 'CSC', levelRange: '100L-400L', studentCount: 340, lecturerCount: 14 },
      { id: '44444444-5555-6666-7777-888888888888', facultyId: '22222222-3333-4444-5555-777777777777', facultyName: 'Faculty of Engineering', name: 'Electrical Engineering', code: 'EEE', levelRange: '100L-500L', studentCount: 215, lecturerCount: 6 },
    ],
    repositories: [
      {
        id: '99999999-aaaa-bbbb-cccc-dddddddddddd',
        courseCode: 'CSC 301',
        title: 'Data Structures & Algorithms',
        academicLevel: '300L',
        authorName: 'Prof. Chukwu',
        resources: [
          { id: 'res-1', resourceType: 'lecture_note', title: 'Lecture 01: Dijkstra & Bellman-Ford', downloadsCount: 128, semester: 'Harmattan' },
          { id: 'res-2', resourceType: 'past_exam', title: '2024/2025 Harmattan Past Questions', downloadsCount: 245, semester: 'Harmattan' },
        ],
      },
    ],
    ltiPlatforms: [
      { id: '66666666-7777-8888-9999-aaaaaaaaaaaa', platformType: 'canvas', issuer: 'https://canvas.university.edu', clientId: 'canvas-m3ta-01', deploymentId: 'deploy-2026-fall', status: 'active' },
    ],
  };

  /** @param {string} selector */
  function $el(selector) {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error(`Missing element: ${selector}`);
    return node;
  }

  /** @returns {string} */
  function currentUniId() {
    const inp = document.getElementById('uni-id-input');
    return inp instanceof HTMLInputElement ? inp.value.trim() : '11111111-2222-3333-4444-555555555555';
  }

  /** @param {string} msg @param {boolean} [isError] */
  function notify(msg, isError = false) {
    const box = $el('#uni-notice');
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
    if (!res.ok) return { ok: false, error: (await res.text()) || `HTTP ${res.status}` };
    return { ok: true, data: await res.json() };
  }

  function switchTab(name) {
    for (const btn of document.querySelectorAll('.tab')) {
      btn.setAttribute('aria-selected', String(btn.getAttribute('data-tab') === name));
    }
    for (const panel of document.querySelectorAll('.panel')) {
      if (panel instanceof HTMLElement) panel.hidden = panel.id !== `panel-${name}`;
    }
  }

  function renderStructure(faculties, departments) {
    const facSelect = document.getElementById('dept-faculty');
    const deptSelect = document.getElementById('enr-dept');
    if (facSelect instanceof HTMLSelectElement) {
      facSelect.replaceChildren(...faculties.map((f) => {
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.textContent = `${f.code} — ${f.name}`;
        return opt;
      }));
    }
    if (deptSelect instanceof HTMLSelectElement) {
      deptSelect.replaceChildren(...departments.map((d) => {
        const opt = document.createElement('option');
        opt.value = d.id;
        opt.textContent = `${d.code} — ${d.name}`;
        return opt;
      }));
    }

    const facList = $el('#list-faculties');
    facList.replaceChildren();
    for (const f of faculties) {
      const li = h('li', 'item-row');
      const left = h('div');
      left.append(h('strong', undefined, f.name), h('small', undefined, f.deanName ? `Dean: ${f.deanName}` : 'Dean unassigned'));
      li.append(left, h('span', 'mono-tag', `${f.code} (${f.departmentCount} depts)`));
      facList.append(li);
    }

    const deptList = $el('#list-departments');
    deptList.replaceChildren();
    for (const d of departments) {
      const li = h('li', 'item-row');
      const left = h('div');
      left.append(h('strong', undefined, d.name), h('small', undefined, `${d.facultyName} · ${d.levelRange}`));
      li.append(left, h('span', 'mono-tag', `${d.code} · ${d.studentCount} students`));
      deptList.append(li);
    }
  }

  function renderAccreditation(report) {
    $el('#acc-uni-name').textContent = report.universityName;
    const pill = $el('#acc-status-pill');
    pill.className = `status-pill status-pill--${report.institutionalStatus}`;
    pill.textContent = `${report.institutionalStatus.replace(/_/g, ' ')} (${report.overallReadinessScore}%)`;

    $el('#acc-kpis').replaceChildren(
      accKpi('Faculties', String(report.totalFaculties)),
      accKpi('Departments', String(report.totalDepartments)),
      accKpi('Students Enrolled', String(report.totalUniversityStudents)),
      accKpi('Readiness Score', `${report.overallReadinessScore}%`),
    );

    const tbody = $el('#acc-tbody');
    tbody.replaceChildren();
    for (const d of report.departments) {
      const tr = document.createElement('tr');
      const pillTd = document.createElement('td');
      pillTd.append(h('span', `status-pill status-pill--${d.accreditationStatus}`, d.accreditationStatus.replace(/_/g, ' ')));
      tr.append(
        h('td', undefined, d.departmentCode),
        h('td', undefined, d.departmentName),
        h('td', undefined, d.facultyName),
        h('td', undefined, String(d.totalStudents)),
        h('td', undefined, `${d.totalFacultyStaff} (${d.studentFacultyRatio})`),
        h('td', undefined, d.averageCompetencyScore !== null ? `${d.averageCompetencyScore}%` : '—'),
        h('td', undefined, `${d.creditPassRatePercent}%`),
        pillTd,
      );
      tbody.append(tr);
    }

    const recs = $el('#acc-recs');
    recs.replaceChildren(...(report.recommendations || []).map((r) => h('li', undefined, r)));
  }

  function accKpi(label, value) {
    const d = h('div', 'acc-kpi');
    d.append(h('span', undefined, label), h('strong', undefined, value));
    return d;
  }

  function renderCourseware(repos) {
    const select = document.getElementById('res-repo');
    if (select instanceof HTMLSelectElement) {
      select.replaceChildren(...repos.map((r) => {
        const opt = document.createElement('option');
        opt.value = r.id;
        opt.textContent = `${r.courseCode} — ${r.title}`;
        return opt;
      }));
    }

    const grid = $el('#repo-grid');
    grid.replaceChildren();
    for (const r of repos) {
      const card = h('article', 'repo-card');
      card.append(
        h('span', 'mono-tag', `${r.courseCode} · ${r.academicLevel}`),
        h('strong', undefined, r.title),
        h('small', undefined, `Lead: ${r.authorName}`),
      );
      const list = h('ul', 'repo-res-list');
      for (const res of r.resources || []) {
        const li = h('li', 'repo-res-item');
        li.append(h('span', undefined, res.title));
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn--secondary btn--sm';
        btn.textContent = `Download (${res.downloadsCount})`;
        btn.addEventListener('click', () => void downloadResource(res));
        li.append(btn);
        list.append(li);
      }
      card.append(list);
      grid.append(card);
    }
  }

  async function downloadResource(res) {
    if (CONFIG.useMock) {
      res.downloadsCount += 1;
      notify(`Downloaded "${res.title}" (${res.downloadsCount} total downloads).`);
      renderCourseware(mockState.repositories);
      return;
    }
    const resp = await api('POST', `/courseware/resources/${encodeURIComponent(res.id)}/download`);
    if (resp.ok) {
      notify(`Download recorded (${resp.data.downloadsCount} total).`);
      await loadCampus();
    }
  }

  function renderLti(platforms) {
    const list = $el('#list-lti');
    list.replaceChildren();
    for (const p of platforms) {
      const li = h('li', 'item-row');
      const left = h('div');
      left.append(h('strong', undefined, `${p.platformType.toUpperCase()} — ${p.issuer}`), h('small', undefined, `Client: ${p.clientId} · Deploy: ${p.deploymentId}`));
      li.append(left, h('span', 'mono-tag', p.status));
      list.append(li);
    }
  }

  async function loadCampus() {
    const uniId = currentUniId();
    if (CONFIG.useMock) {
      renderStructure(mockState.faculties, mockState.departments);
      renderAccreditation({
        universityName: 'University of Lagos (Demo Campus)',
        totalFaculties: mockState.faculties.length,
        totalDepartments: mockState.departments.length,
        totalUniversityStudents: 555,
        overallReadinessScore: 81,
        institutionalStatus: 'accredited_ready',
        departments: [
          { departmentCode: 'CSC', departmentName: 'Computer Science', facultyName: 'Faculty of Science', totalStudents: 340, totalFacultyStaff: 14, studentFacultyRatio: '24:1', averageCompetencyScore: 79, creditPassRatePercent: 86, accreditationStatus: 'accredited_ready' },
          { departmentCode: 'EEE', departmentName: 'Electrical Engineering', facultyName: 'Faculty of Engineering', totalStudents: 215, totalFacultyStaff: 6, studentFacultyRatio: '36:1', averageCompetencyScore: 63, creditPassRatePercent: 64, accreditationStatus: 'provisional' },
        ],
        recommendations: ['EEE: Increase formative tutorial sessions to lift credit pass rate from 64% to >=70% for full NUC readiness.'],
      });
      renderCourseware(mockState.repositories);
      renderLti(mockState.ltiPlatforms);
      return;
    }

    const [facRes, deptRes, accRes, cwRes, ltiRes] = await Promise.all([
      api('GET', `/universities/${uniId}/faculties`),
      api('GET', `/universities/${uniId}/departments`),
      api('GET', `/universities/${uniId}/accreditation`),
      api('GET', `/courseware?institutionId=${encodeURIComponent(uniId)}`),
      api('GET', `/integrations/lti/platforms?institutionId=${encodeURIComponent(uniId)}`),
    ]);

    if (facRes.ok && deptRes.ok) renderStructure(facRes.data.faculties || [], deptRes.data.departments || []);
    if (accRes.ok) renderAccreditation(accRes.data);
    if (cwRes.ok) {
      const repos = cwRes.data.repositories || [];
      const detailed = await Promise.all(repos.map(async (r) => {
        const d = await api('GET', `/courseware/${r.id}`);
        return d.ok ? { ...r, resources: d.data.resources } : r;
      }));
      renderCourseware(detailed);
    }
    if (ltiRes.ok) renderLti(ltiRes.data.platforms || []);
  }

  function wireForms() {
    document.getElementById('form-faculty')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = /** @type {HTMLInputElement} */ ($el('#fac-name')).value.trim();
      const code = /** @type {HTMLInputElement} */ ($el('#fac-code')).value.trim().toUpperCase();
      const deanName = /** @type {HTMLInputElement} */ ($el('#fac-dean')).value.trim();
      if (CONFIG.useMock) {
        mockState.faculties.push({ id: crypto.randomUUID(), name, code, deanName, departmentCount: 0 });
        notify(`Faculty ${code} created.`);
        return loadCampus();
      }
      const res = await api('POST', `/universities/${currentUniId()}/faculties`, { name, code, deanName });
      if (!res.ok) return notify(res.error, true);
      notify(`Faculty ${code} created.`);
      return loadCampus();
    });

    document.getElementById('form-department')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const facultyId = /** @type {HTMLSelectElement} */ ($el('#dept-faculty')).value;
      const name = /** @type {HTMLInputElement} */ ($el('#dept-name')).value.trim();
      const code = /** @type {HTMLInputElement} */ ($el('#dept-code')).value.trim().toUpperCase();
      const levelRange = /** @type {HTMLInputElement} */ ($el('#dept-levels')).value.trim();
      if (CONFIG.useMock) {
        const fac = mockState.faculties.find((f) => f.id === facultyId);
        if (fac) fac.departmentCount += 1;
        mockState.departments.push({ id: crypto.randomUUID(), facultyId, facultyName: fac?.name || 'Faculty', name, code, levelRange, studentCount: 0, lecturerCount: 0 });
        notify(`Department ${code} added.`);
        return loadCampus();
      }
      const res = await api('POST', `/universities/${currentUniId()}/departments`, { facultyId, name, code, levelRange });
      if (!res.ok) return notify(res.error, true);
      notify(`Department ${code} added.`);
      return loadCampus();
    });

    document.getElementById('form-enroll')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const deptId = /** @type {HTMLSelectElement} */ ($el('#enr-dept')).value;
      const email = /** @type {HTMLInputElement} */ ($el('#enr-email')).value.trim();
      const name = /** @type {HTMLInputElement} */ ($el('#enr-name')).value.trim();
      const role = /** @type {HTMLSelectElement} */ ($el('#enr-role')).value;
      const academicLevel = /** @type {HTMLInputElement} */ ($el('#enr-level')).value.trim();
      const matricNumber = /** @type {HTMLInputElement} */ ($el('#enr-matric')).value.trim();
      if (CONFIG.useMock) {
        const d = mockState.departments.find((x) => x.id === deptId);
        if (d) d.studentCount += role === 'student' ? 1 : 0;
        notify(`Enrolled ${email} (${role}) into ${d?.code || 'department'}.`);
        return loadCampus();
      }
      const res = await api('POST', `/universities/${currentUniId()}/departments/${deptId}/members`, { email, name, role, academicLevel, matricNumber });
      if (!res.ok) return notify(res.error, true);
      notify(`Enrolled ${email} into department.`);
      return loadCampus();
    });

    document.getElementById('form-repo')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const courseCode = /** @type {HTMLInputElement} */ ($el('#repo-code')).value.trim().toUpperCase();
      const title = /** @type {HTMLInputElement} */ ($el('#repo-title')).value.trim();
      const academicLevel = /** @type {HTMLInputElement} */ ($el('#repo-level')).value.trim();
      const description = /** @type {HTMLInputElement} */ ($el('#repo-desc')).value.trim();
      if (CONFIG.useMock) {
        mockState.repositories.push({ id: crypto.randomUUID(), courseCode, title, academicLevel, authorName: 'Faculty Lead', resources: [] });
        notify(`Created courseware repository ${courseCode}.`);
        return loadCampus();
      }
      const res = await api('POST', '/courseware', { institutionId: currentUniId(), courseCode, title, academicLevel, description });
      if (!res.ok) return notify(res.error, true);
      notify(`Created courseware repository ${courseCode}.`);
      return loadCampus();
    });

    document.getElementById('form-resource')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const repoId = /** @type {HTMLSelectElement} */ ($el('#res-repo')).value;
      const resourceType = /** @type {HTMLSelectElement} */ ($el('#res-type')).value;
      const title = /** @type {HTMLInputElement} */ ($el('#res-title')).value.trim();
      const fileUrl = /** @type {HTMLInputElement} */ ($el('#res-url')).value.trim();
      if (CONFIG.useMock) {
        const repo = mockState.repositories.find((r) => r.id === repoId);
        if (repo) repo.resources.push({ id: crypto.randomUUID(), resourceType, title, downloadsCount: 0, semester: 'Harmattan' });
        notify(`Published "${title}".`);
        return loadCampus();
      }
      const res = await api('POST', `/courseware/${repoId}/resources`, { resourceType, title, fileUrl });
      if (!res.ok) return notify(res.error, true);
      notify(`Published "${title}".`);
      return loadCampus();
    });

    document.getElementById('form-lti')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const platformType = /** @type {HTMLSelectElement} */ ($el('#lti-type')).value;
      const issuer = /** @type {HTMLInputElement} */ ($el('#lti-issuer')).value.trim();
      const clientId = /** @type {HTMLInputElement} */ ($el('#lti-client')).value.trim();
      const deploymentId = /** @type {HTMLInputElement} */ ($el('#lti-deploy')).value.trim();
      if (CONFIG.useMock) {
        mockState.ltiPlatforms.push({ id: crypto.randomUUID(), platformType, issuer, clientId, deploymentId, status: 'active' });
        notify(`Registered LTI 1.3 platform (${platformType}).`);
        return loadCampus();
      }
      const res = await api('POST', '/integrations/lti/platforms', {
        institutionId: currentUniId(),
        platformType,
        issuer,
        clientId,
        deploymentId,
        authLoginUrl: `${issuer}/api/lti/authorize`,
        authTokenUrl: `${issuer}/login/oauth2/token`,
        jwksUrl: `${issuer}/api/lti/jwks`,
      });
      if (!res.ok) return notify(res.error, true);
      notify(`Registered LTI 1.3 platform (${platformType}).`);
      return loadCampus();
    });

    document.getElementById('form-ags')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const courseCode = /** @type {HTMLInputElement} */ ($el('#ags-course')).value.trim();
      const assignmentId = /** @type {HTMLInputElement} */ ($el('#ags-assign')).value.trim();
      const scoreGiven = Number(/** @type {HTMLInputElement} */ ($el('#ags-score')).value || 0);
      if (CONFIG.useMock) {
        notify(`AGS Grade Passback 200 OK: ${courseCode} / ${assignmentId} -> ${scoreGiven}/100 synced to Canvas.`);
        return;
      }
      const platformId = mockState.ltiPlatforms[0]?.id;
      if (!platformId) return notify('Register an LTI platform first.', true);
      const res = await api('POST', '/integrations/lti/grades', {
        platformId,
        userId: '88888888-9999-aaaa-bbbb-cccccccccccc',
        courseCode,
        assignmentId,
        scoreGiven,
        scoreMaximum: 100,
      });
      if (!res.ok) return notify(res.error, true);
      notify(`AGS Grade Passback ${res.data.agsEndpointStatus}: ${res.data.percentage}% synced.`);
    });
  }

  async function boot() {
    if (Scene) {
      Scene.initParallax();
      const canvas = document.querySelector('#bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: 'universities' });

    for (const btn of document.querySelectorAll('.tab')) {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab') || 'structure'));
    }
    $el('#btn-load-uni').addEventListener('click', () => void loadCampus());
    wireForms();

    const user = await Shell.loadUser();
    if (user.ok) Shell.setUser(user.data.name, user.data.role);

    document.body.classList.remove('is-booting');
    await loadCampus();
  }

  void boot();
})();
