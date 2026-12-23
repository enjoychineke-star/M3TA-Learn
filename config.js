// @ts-check
/**
 * M3taLearn — settings shared by every module. Loaded first on every page.
 *
 * Going live:
 *   1. Set useMock to false. The demo servers built into app.js, dashboard.js and tutor.js switch off,
 *      and every page talks to your API instead.
 *   2. Point apiBase / authBase at your API if it doesn't live under /api.
 *   3. Delete the tutor-mock.js script tag from tutor.html (it is demo-only code).
 */
(() => {
  'use strict';

  const config = Object.freeze({
    /** true = in-browser demo data. false = real HTTP calls to apiBase / authBase. */
    useMock: true,
    apiBase: '/api',
    authBase: '/api/auth',
    loginUrl: 'index.html#/login',
    dashboardUrl: 'dashboard.html',
    tutorUrl: 'tutor.html',
    onboardingUrl: 'index.html#/onboarding',
    plannerUrl: 'planner.html',
    quizUrl: 'quiz.html',
    analyticsUrl: 'analytics.html',
    notesUrl: 'notes.html',
    flashcardsUrl: 'flashcards.html',
    subscriptionsUrl: 'subscriptions.html',
    universitiesUrl: 'universities.html',
    /** Students join a class here. Teachers manage their classes at teacherUrl (teacher accounts only). */
    classesUrl: 'classes.html',
    teacherUrl: 'teacher.html',
    /** Platform admins manage schools, people, billing and announcements here (admin accounts only). */
    adminUrl: 'admin.html',
    /** Sidebar sections that haven't shipped yet open module.html?m=<section>. */
    moduleUrl: 'module.html',
    /** Demo only: where the mock sign-in remembers who signed in. Real sessions are httpOnly cookies. */
    mockSessionKey: 'm3ta.mock.session',
    requestTimeoutMs: 15000,
  });

  Reflect.set(window, 'M3Config', config);
})();
