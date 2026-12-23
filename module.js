// @ts-check
/**
 * M3taLearn — placeholder for sidebar sections that ship in a later module.
 *
 * Every sidebar item opens a real page: module.html?m=<section>. Each page says what is coming and
 * links to what already works (dashboard, AI Tutor). The section id comes from the URL, so it is
 * checked against a fixed list; an unknown id sends the student to the dashboard.
 *
 * Needs (loaded first): config.js, scene.js, shell.js.
 */
(() => {
  'use strict';

  /**
   * @typedef {{ label: string, topic: string, practice?: boolean }} Ask
   * @typedef {{ title: string, icon: string, summary: string, points: string[], tour?: boolean, ask?: Ask }} Section
   * @typedef {{ dashboardUrl: string, tutorUrl: string, onboardingUrl: string }} SharedConfig
   * @typedef {{
   *   mount: (o: { current: string }) => void,
   *   loadUser: () => Promise<{ ok: true, data: { name: string } } | { ok: false, error: { code: string, message: string } }>,
   *   setUser: (name: string) => void,
   *   redirectToLogin: () => void,
   *   dom: { h: (tag: string, className?: string, text?: string) => HTMLElement, icon: (id: string) => SVGSVGElement }
   * }} ShellApi
   * @typedef {{ initParallax: () => void, initBackground: (canvas: HTMLCanvasElement) => unknown }} SceneApi
   */

  /** @type {Readonly<Record<string, Section>>} */
  const SECTIONS = Object.freeze({
    notes: {
      title: 'Notes',
      icon: 'i-notes',
      summary: 'Keep your notes next to your lessons and turn them into practice.',
      points: ['Notes saved from any AI Tutor explanation', 'Search across every topic', 'One tap to turn a note into flashcards'],
    },
    flashcards: {
      title: 'Flashcards',
      icon: 'i-cards',
      summary: 'Spaced-repetition cards that show you things just before you would forget them.',
      points: ['Cards made from your notes and quiz mistakes', 'A daily review sized to your available time', 'Progress per topic'],
      ask: { label: 'Practise Matrices now', topic: 'Matrices', practice: true },
    },
    community: {
      title: 'Community',
      icon: 'i-community',
      summary: 'Study with classmates, ask questions and share what worked.',
      points: ['Study groups for your courses', 'Questions answered by peers and the AI Tutor', 'Friendly streak challenges'],
    },
    settings: {
      title: 'Settings',
      icon: 'i-settings',
      summary: 'Your profile, notifications and study preferences.',
      points: ['Profile, school and course details', 'Notification and reminder times', 'Two-factor authentication and connected accounts'],
      tour: true,
    },
  });

  const shared = /** @type {SharedConfig | undefined} */ (Reflect.get(window, 'M3Config'));
  const shell = /** @type {ShellApi | undefined} */ (Reflect.get(window, 'M3Shell'));
  if (!shared || !shell) throw new Error('config.js and shell.js must load before module.js');
  const Shell = shell;
  const Scene = /** @type {SceneApi | undefined} */ (Reflect.get(window, 'M3Scene'));
  const { h, icon } = Shell.dom;

  /** @param {string} id @returns {HTMLElement} */
  function byId(id) {
    const node = document.getElementById(id);
    if (!(node instanceof HTMLElement)) throw new Error(`Missing element: #${id}`);
    return node;
  }

  /** @returns {{ id: string, section: Section } | null} */
  function readSection() {
    const id = new URL(window.location.href).searchParams.get('m') ?? '';
    const section = Object.hasOwn(SECTIONS, id) ? SECTIONS[id] : undefined;
    return section ? { id, section } : null;
  }

  async function start() {
    const user = await Shell.loadUser();
    if (!user.ok) {
      Shell.redirectToLogin();
      return;
    }
    Shell.setUser(user.data.name);
    byId('module-title').focus({ preventScroll: true });
  }

  function boot() {
    const found = readSection();
    if (!found) {
      window.location.replace(shared?.dashboardUrl ?? 'dashboard.html');
      return;
    }
    const { id, section } = found;

    if (Scene) {
      Scene.initParallax();
      const canvas = byId('bg-canvas');
      if (canvas instanceof HTMLCanvasElement) Scene.initBackground(canvas);
    }
    Shell.mount({ current: id });

    document.title = `${section.title} · M3taLearn`;
    byId('module-title').textContent = section.title;
    byId('module-summary').textContent = section.summary;
    byId('module-icon').append(icon(section.icon));
    const list = byId('module-points');
    for (const point of section.points) {
      const li = h('li');
      li.append(icon('i-check'), h('span', undefined, point));
      list.append(li);
    }
    byId('to-dashboard').setAttribute('href', shared?.dashboardUrl ?? 'dashboard.html');
    byId('to-tutor').setAttribute('href', shared?.tutorUrl ?? 'tutor.html');
    const tour = byId('to-tour');
    tour.setAttribute('href', shared?.onboardingUrl ?? 'index.html#/onboarding');
    tour.hidden = !section.tour;
    const askLink = byId('to-ask');
    if (section.ask) {
      const base = shared?.tutorUrl ?? 'tutor.html';
      const mode = section.ask.practice ? '&mode=practice' : '';
      askLink.setAttribute('href', `${base}?topic=${encodeURIComponent(section.ask.topic)}${mode}`);
      byId('to-ask-label').textContent = section.ask.label;
    } else {
      askLink.hidden = true;
    }

    document.body.classList.remove('is-booting');
    void start();
  }

  boot();
})();
