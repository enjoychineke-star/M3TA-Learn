// @ts-check
/**
 * M3taLearn — 3D scene toolkit.
 * Dependency-free: CSS 3D transforms for objects, a 2D canvas for the particle field.
 * Everything here builds DOM from static strings only (no user input reaches innerHTML).
 *
 * Exposes `window.M3Scene`:
 *   initParallax()                      pointer-driven --px / --py CSS variables
 *   initBackground(canvas)              perspective particle field
 *   buildLogoScene(container, opts)     extruded M3 logo with orbit rings
 *   buildOnboardingScenes(container)    four scenes, returns their root elements
 *   createCube(options)                 six-faced box, sized via CSS variables
 *   createExtruded(shape, options)      layered pseudo-3D extrusion of an SVG shape
 */
(function () {
  'use strict';

  /**
   * @typedef {{ viewBox: string, strokeWidth: number, markup: string, solid: boolean }} Shape
   * @typedef {{ layers?: number, depth?: number, className?: string }} ExtrudeOptions
   * @typedef {{ w: number, h: number, d: number, className?: string, label?: string }} CubeOptions
   * @typedef {{ x: number, y: number }} Pointer
   */

  const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** Shared, smoothed pointer position in the range -1..1. */
  /** @type {Pointer} */
  const pointer = { x: 0, y: 0 };

  /** @type {Shape} */
  const LOGO = {
    viewBox: '0 0 100 67',
    strokeWidth: 8,
    solid: false,
    markup: '<path d="M7 58V9l23 24L53 9v49M66 9h27L77 29h8l9 10v10l-8 9H66"/>',
  };

  /** @type {Shape} */
  const STAR = {
    viewBox: '0 0 100 100',
    strokeWidth: 5,
    solid: true,
    markup: '<path d="M50 8 61 38 93 40 68 60 77 92 50 74 23 92 32 60 7 40 39 38Z"/>',
  };

  let uid = 0;

  /**
   * Builds a pseudo-3D extrusion by stacking copies of an SVG shape along the Z axis.
   * Back layers are dark, front layer carries a metallic gradient.
   * @param {Shape} shape
   * @param {ExtrudeOptions} [options]
   * @returns {HTMLDivElement}
   */
  function createExtruded(shape, options = {}) {
    const layers = options.layers ?? 18;
    const depth = options.depth ?? 46;
    const id = `xl-metal-${++uid}`;

    const root = document.createElement('div');
    root.className = `xl ${shape.solid ? 'xl--solid' : ''} ${options.className ?? ''}`.trim();

    const glow = document.createElement('div');
    glow.className = 'xl__glow';
    root.appendChild(glow);

    for (let i = 0; i < layers; i += 1) {
      const t = i / (layers - 1); // 0 = back, 1 = front
      const isFront = i === layers - 1;
      const layer = document.createElement('div');
      layer.className = isFront ? 'xl__layer xl__layer--front' : 'xl__layer';
      layer.style.transform = `translateZ(${((t - 0.5) * depth).toFixed(2)}px)`;
      layer.style.setProperty('--c', `hsl(222 ${12 + 10 * t}% ${9 + 46 * Math.pow(t, 1.7)}%)`);

      const paint = isFront ? `stroke="url(#${id})" ${shape.solid ? `fill="url(#${id})"` : 'fill="none"'}` : shape.solid ? '' : 'fill="none"';
      const defs = isFront
        ? `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0.7" y2="1">
             <stop offset="0" stop-color="#ffffff"/><stop offset="0.42" stop-color="#cfd7e6"/>
             <stop offset="0.58" stop-color="#8f9bb2"/><stop offset="1" stop-color="#dfe5f0"/>
           </linearGradient></defs>`
        : '';
      layer.innerHTML =
        `<svg viewBox="${shape.viewBox}" ${paint} stroke-width="${shape.strokeWidth}" ` +
        `stroke-linejoin="miter" stroke-miterlimit="6" stroke-linecap="butt" aria-hidden="true" focusable="false">${defs}${shape.markup}</svg>`;
      root.appendChild(layer);
    }
    return root;
  }

  /**
   * Six-faced box. Size is driven by CSS variables so it can be restyled in CSS.
   * @param {CubeOptions} options
   * @returns {HTMLDivElement}
   */
  function createCube(options) {
    const cube = document.createElement('div');
    cube.className = `cube ${options.className ?? ''}`.trim();
    cube.style.setProperty('--w', `${options.w}px`);
    cube.style.setProperty('--h', `${options.h}px`);
    cube.style.setProperty('--d', `${options.d}px`);
    for (const face of ['front', 'back', 'right', 'left', 'top', 'bottom']) {
      const el = document.createElement('div');
      el.className = `cube__face cube__face--${face}`;
      if (face === 'front' && options.label) {
        const label = document.createElement('span');
        label.className = 'cube__label';
        label.textContent = options.label;
        el.appendChild(label);
      }
      cube.appendChild(el);
    }
    return cube;
  }

  /**
   * @param {string} html Static markup only.
   * @returns {HTMLDivElement}
   */
  function fragment(html) {
    const el = document.createElement('div');
    el.innerHTML = html;
    return el;
  }

  /**
   * A cube that floats and spins, placed in 3D space.
   * @param {number} size
   * @param {{ x: number, y: number, z: number }} pos
   * @param {{ className?: string, delay?: number, spin?: number }} [opts]
   * @returns {HTMLDivElement}
   */
  function createDecoCube(size, pos, opts = {}) {
    const deco = document.createElement('div');
    deco.className = 'deco';
    deco.style.setProperty('--x', `${pos.x}px`);
    deco.style.setProperty('--y', `${pos.y}px`);
    deco.style.setProperty('--z', `${pos.z}px`);
    const bob = document.createElement('div');
    bob.className = 'deco__bob';
    bob.style.setProperty('--d', `${opts.delay ?? 0}s`);
    const spin = document.createElement('div');
    spin.className = 'deco__spin';
    spin.style.setProperty('--t', `${opts.spin ?? 16}s`);
    spin.appendChild(createCube({ w: size, h: size, d: size, className: opts.className }));
    bob.appendChild(spin);
    deco.appendChild(bob);
    return deco;
  }

  /**
   * @param {string} modifier
   * @returns {HTMLDivElement}
   */
  function createOrbit(modifier) {
    const orbit = document.createElement('div');
    orbit.className = `orbit ${modifier}`;
    orbit.innerHTML = '<div class="orbit__ring"><i></i></div>';
    return orbit;
  }

  /**
   * Hero scene used on the welcome slide and the auth side panel.
   * @param {HTMLElement} container
   * @param {{ compact?: boolean }} [opts]
   * @returns {HTMLElement}
   */
  function buildLogoScene(container, opts = {}) {
    const scene = document.createElement('div');
    scene.className = 'scene';
    scene.dataset.scene = 'logo';

    if (opts.compact) {
      scene.appendChild(createOrbit('orbit--1 orbit--small'));
      const float = document.createElement('div');
      float.className = 'float';
      float.appendChild(createExtruded(LOGO, { layers: 12, depth: 30, className: 'xl--small' }));
      scene.appendChild(float);
    } else {
      scene.appendChild(createOrbit('orbit--1'));
      scene.appendChild(createOrbit('orbit--2'));
      const float = document.createElement('div');
      float.className = 'float';
      float.appendChild(createExtruded(LOGO));
      scene.appendChild(float);
      scene.appendChild(createDecoCube(26, { x: -250, y: -120, z: 60 }, { className: 'cube--accent', delay: 0, spin: 18 }));
      scene.appendChild(createDecoCube(18, { x: 240, y: 110, z: 90 }, { className: 'cube--metal', delay: -2, spin: 14 }));
      scene.appendChild(createDecoCube(14, { x: 190, y: -170, z: -40 }, { className: 'cube--teal', delay: -4, spin: 20 }));
      scene.appendChild(createDecoCube(20, { x: -200, y: 170, z: -60 }, { className: 'cube--metal', delay: -1, spin: 22 }));
    }
    container.appendChild(scene);
    return scene;
  }

  /** @returns {HTMLElement} */
  function buildWelcomeScene() {
    const scene = document.createElement('div');
    scene.className = 'scene';
    scene.dataset.scene = 'welcome';
    scene.appendChild(createOrbit('orbit--1'));
    scene.appendChild(createOrbit('orbit--2'));
    const float = document.createElement('div');
    float.className = 'float';
    float.appendChild(createExtruded(LOGO));
    scene.appendChild(float);
    scene.appendChild(createDecoCube(26, { x: -230, y: -130, z: 60 }, { className: 'cube--accent', spin: 18 }));
    scene.appendChild(createDecoCube(18, { x: 230, y: 120, z: 90 }, { className: 'cube--metal', delay: -2, spin: 14 }));
    scene.appendChild(createDecoCube(14, { x: 180, y: -170, z: -40 }, { className: 'cube--teal', delay: -4, spin: 20 }));
    return scene;
  }

  /** @returns {HTMLElement} */
  function buildTutorScene() {
    const scene = document.createElement('div');
    scene.className = 'scene';
    scene.dataset.scene = 'tutor';
    const deck = fragment(`
      <div class="deck">
        <div class="gcard gcard--1">
          <div class="gcard__head">Today's focus <span class="gcard__chip">3 topics</span></div>
          <div class="gcard__row"><span>Integration</span><b>30m</b></div>
          <div class="gcard__row"><span>Differential equations</span><b>45m</b></div>
          <div class="gcard__row"><span>Matrices</span><b>30m</b></div>
        </div>
        <div class="gcard gcard--2">
          <div class="gcard__user"><span class="gcard__avatar">C</span> Explain the Chain Rule</div>
        </div>
        <div class="gcard gcard--3">
          <div class="gcard__head">AI Tutor <span class="gcard__chip">Powered by AI</span></div>
          <div>The Chain Rule finds the derivative of a function inside another function.</div>
          <div class="gcard__formula">dy/dx = f′(g(x)) · g′(x)<span class="gcard__caret"></span></div>
          <div class="gcard__tags"><span>Step by step</span><span>Explain like I'm five</span></div>
        </div>
      </div>`).firstElementChild;
    if (deck) scene.appendChild(deck);
    scene.appendChild(createDecoCube(20, { x: 230, y: -150, z: 120 }, { className: 'cube--accent', spin: 16 }));
    scene.appendChild(createDecoCube(14, { x: -230, y: 150, z: 80 }, { className: 'cube--teal', delay: -3, spin: 20 }));
    return scene;
  }

  /** @returns {HTMLElement} */
  function buildAnalyticsScene() {
    const scene = document.createElement('div');
    scene.className = 'scene';
    scene.dataset.scene = 'analytics';

    const chart = document.createElement('div');
    chart.className = 'chart';

    const plate = document.createElement('div');
    plate.className = 'chart__plate';
    plate.appendChild(createCube({ w: 400, h: 20, d: 250, className: 'cube--plate' }));
    chart.appendChild(plate);

    const heights = [70, 112, 88, 142, 118, 170, 146];
    heights.forEach((h, i) => {
      const bar = document.createElement('div');
      bar.className = 'bar';
      bar.style.setProperty('--i', String(i));
      bar.style.left = `${26 + i * 52}px`;
      bar.style.width = '30px';
      bar.style.height = `${h}px`;
      bar.appendChild(createCube({ w: 30, h, d: 30, className: i === 5 ? 'cube--teal' : 'cube--accent' }));
      chart.appendChild(bar);
    });

    const gpa = fragment('<div class="pin"><span>Predicted GPA</span><b>4.78</b></div>').firstElementChild;
    if (gpa instanceof HTMLElement) {
      gpa.style.left = '-40px';
      gpa.style.top = '-30px';
      gpa.style.transform = 'translateZ(120px)';
      chart.appendChild(gpa);
    }

    const ring = fragment(`
      <div class="pin pin--ring">
        <svg viewBox="0 0 108 108" aria-hidden="true" focusable="false">
          <circle cx="54" cy="54" r="46" fill="none" stroke="#2b313c" stroke-width="7"/>
          <circle cx="54" cy="54" r="46" fill="none" stroke="#4fd1c5" stroke-width="7" stroke-linecap="round" stroke-dasharray="225.4 289"/>
        </svg>
        <b>78%</b>
      </div>`).firstElementChild;
    if (ring instanceof HTMLElement) {
      ring.style.right = '-70px';
      ring.style.top = '-80px';
      ring.style.transform = 'translateZ(150px)';
      chart.appendChild(ring);
    }

    scene.appendChild(chart);
    return scene;
  }

  /** @returns {HTMLElement} */
  function buildRankScene() {
    const scene = document.createElement('div');
    scene.className = 'scene';
    scene.dataset.scene = 'rank';

    const podium = document.createElement('div');
    podium.className = 'podium';

    /** @type {{ label: string, h: number, left: number, cls: string }[]} */
    const steps = [
      { label: '2', h: 120, left: 0, cls: 'cube--metal' },
      { label: '1', h: 170, left: 115, cls: 'cube--accent' },
      { label: '3', h: 84, left: 230, cls: 'cube--teal' },
    ];
    for (const step of steps) {
      const cube = createCube({ w: 100, h: step.h, d: 100, className: step.cls, label: step.label });
      cube.style.left = `${step.left}px`;
      podium.appendChild(cube);
    }

    const coinWrap = document.createElement('div');
    coinWrap.className = 'podium__coin';
    coinWrap.appendChild(createExtruded(STAR, { layers: 10, depth: 14, className: 'xl--star' }));
    podium.appendChild(coinWrap);

    const xp = fragment('<div class="pin"><span>Top 3 this week</span><b>1,240 XP</b></div>').firstElementChild;
    if (xp instanceof HTMLElement) {
      xp.style.left = '-60px';
      xp.style.top = '10px';
      xp.style.transform = 'translateZ(110px)';
      podium.appendChild(xp);
    }

    scene.appendChild(podium);
    scene.appendChild(createDecoCube(16, { x: 240, y: -140, z: 100 }, { className: 'cube--accent', spin: 17 }));
    scene.appendChild(createDecoCube(22, { x: -290, y: 90, z: 40 }, { className: 'cube--metal', delay: -2, spin: 23 }));
    return scene;
  }

  /**
   * @param {HTMLElement} container
   * @returns {HTMLElement[]}
   */
  function buildOnboardingScenes(container) {
    const scenes = [buildWelcomeScene(), buildTutorScene(), buildAnalyticsScene(), buildRankScene()];
    scenes.forEach((scene) => {
      scene.dataset.state = 'next';
      container.appendChild(scene);
    });
    return scenes;
  }

  /**
   * Smoothly maps the pointer to --px / --py (-1..1) on <html>.
   * Idle frames are skipped, so the loop only runs while the pointer is settling.
   */
  function initParallax() {
    if (prefersReducedMotion()) return;
    const root = document.documentElement;
    let targetX = 0;
    let targetY = 0;
    let raf = 0;

    const tick = () => {
      pointer.x += (targetX - pointer.x) * 0.08;
      pointer.y += (targetY - pointer.y) * 0.08;
      root.style.setProperty('--px', pointer.x.toFixed(4));
      root.style.setProperty('--py', pointer.y.toFixed(4));
      const settled = Math.abs(targetX - pointer.x) < 0.001 && Math.abs(targetY - pointer.y) < 0.001;
      raf = settled ? 0 : requestAnimationFrame(tick);
    };

    window.addEventListener(
      'pointermove',
      (event) => {
        if (event.pointerType === 'touch') return;
        targetX = (event.clientX / window.innerWidth - 0.5) * 2;
        targetY = (event.clientY / window.innerHeight - 0.5) * 2;
        if (!raf) raf = requestAnimationFrame(tick);
      },
      { passive: true },
    );
  }

  /**
   * Slowly rotating 3D point cloud with perspective projection and proximity lines.
   * @param {HTMLCanvasElement} canvas
   * @returns {{ stop: () => void }}
   */
  function initBackground(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return { stop() {} };

    /** @type {{ x: number, y: number, z: number, r: number }[]} */
    let points = [];
    let width = 0;
    let height = 0;
    let raf = 0;
    let running = false;
    const FOCAL = 900;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.max(36, Math.min(96, Math.round((width * height) / 20000)));
      points = Array.from({ length: count }, () => ({
        x: Math.random() * 2 - 1,
        y: Math.random() * 2 - 1,
        z: Math.random() * 2 - 1,
        r: 0.7 + Math.random() * 1.3,
      }));
    };

    /** @param {number} time */
    const draw = (time) => {
      ctx.clearRect(0, 0, width, height);
      const spread = Math.min(Math.max(width, height) * 0.62, 720);
      const yaw = time * 0.00004 + pointer.x * 0.35;
      const pitch = 0.25 + pointer.y * 0.18;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const cosP = Math.cos(pitch);
      const sinP = Math.sin(pitch);
      const cx = width / 2;
      const cy = height / 2;

      /** @type {{ sx: number, sy: number, depth: number, r: number, wx: number, wy: number, wz: number }[]} */
      const projected = points.map((p) => {
        const x1 = p.x * cosY - p.z * sinY;
        const z1 = p.x * sinY + p.z * cosY;
        const y2 = p.y * cosP - z1 * sinP;
        const z2 = p.y * sinP + z1 * cosP;
        const scale = FOCAL / (FOCAL + z2 * spread);
        return {
          sx: cx + x1 * spread * scale,
          sy: cy + y2 * spread * scale,
          depth: (z2 + 1) / 2, // 0 near .. 1 far
          r: p.r * scale,
          wx: x1,
          wy: y2,
          wz: z2,
        };
      });

      ctx.lineWidth = 1;
      for (let i = 0; i < projected.length; i += 1) {
        const a = projected[i];
        for (let j = i + 1; j < projected.length; j += 1) {
          const b = projected[j];
          const dx = a.wx - b.wx;
          const dy = a.wy - b.wy;
          const dz = a.wz - b.wz;
          const dist = dx * dx + dy * dy + dz * dz;
          if (dist < 0.1) {
            const alpha = (1 - dist / 0.1) * 0.22 * (1 - (a.depth + b.depth) / 2 * 0.7);
            ctx.strokeStyle = `rgba(108,140,255,${alpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.sx, a.sy);
            ctx.lineTo(b.sx, b.sy);
            ctx.stroke();
          }
        }
      }
      for (const p of projected) {
        ctx.fillStyle = `rgba(167,176,192,${(0.15 + 0.6 * (1 - p.depth)).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.sx, p.sy, Math.max(p.r, 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    };

    /** @param {number} time */
    const loop = (time) => {
      draw(time);
      raf = running ? requestAnimationFrame(loop) : 0;
    };

    const start = () => {
      if (running || prefersReducedMotion()) return;
      running = true;
      raf = requestAnimationFrame(loop);
    };
    const stop = () => {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };

    let resizeFrame = 0;
    window.addEventListener('resize', () => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        resize();
        if (!running) draw(performance.now());
      });
    });
    document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));

    resize();
    draw(0);
    start();
    return { stop };
  }

  Reflect.set(window, 'M3Scene', {
    initParallax,
    initBackground,
    buildLogoScene,
    buildOnboardingScenes,
    createCube,
    createExtruded,
    shapes: { logo: LOGO, star: STAR },
  });
})();
