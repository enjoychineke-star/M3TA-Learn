// @ts-check
/**
 * M3taLearn — demo tutor ("the brain in the browser").
 *
 * DEMO-ONLY CODE. When useMock is false in config.js, delete the <script> tag for this file from
 * tutor.html: the real tutor lives behind your API and speaks the same stream (see tutor.js).
 *
 * It is not an AI. It is a small rule-based tutor that behaves like one for the learning flow:
 *   - it remembers which explanation styles it already used for the current topic,
 *   - "I don't understand" always moves to a NEW style (angle → numbers → five-year-old → diagnose),
 *   - "Explain like I'm five" switches to a plain-words story,
 *   - it can quiz the student on fresh random numbers and grade the typed answer.
 *
 * Topics: Chain Rule, Integration, Differential Equations, Matrices (today's focus on the dashboard).
 * Replies are structured blocks (text, math, steps, callout), never HTML.
 *
 * Exposes `window.M3TutorMock.stream(request, signal)`: an async generator of
 *   { type:'start', approach } · { type:'block', block } · { type:'followups', items } · { type:'done' }
 */
(() => {
  'use strict';

  /**
   * @typedef {{ type: 'text', text: string }
   *   | { type: 'math', tex: string, alt?: string }
   *   | { type: 'steps', title: string, items: string[] }
   *   | { type: 'callout', label: string, text: string }} Block
   * @typedef {'standard' | 'angle' | 'worked' | 'recipe' | 'eli5' | 'diagnose' | 'practice' | 'symbols' | 'idea' | 'info'} ApproachKind
   * @typedef {{ label: string, prompt: string }} FollowUp
   * @typedef {{ kind: ApproachKind, label: string, blocks: Block[], followUps: FollowUp[] }} Reply
   * @typedef {'chain-rule' | 'integration' | 'differential-equations' | 'matrices'} TopicId
   * @typedef {{ verdict: 'correct' | 'close' | 'wrong', message: string }} Grade
   * @typedef {{ prompt: Block[], hint: string, reveal: Block[], grade: (answer: string) => Grade }} Question
   *
   * @typedef {{ a: number, b: number, n: number }} ChainParams
   * @typedef {{ k: number, n: number }} IntegrationParams
   * @typedef {{ k: number, y0: number }} DeParams
   * @typedef {{ m: number[] }} MatrixParams  m = [a, b, c, d, e, f, g, h]
   * @typedef {{ topic: 'chain-rule', p: ChainParams }
   *   | { topic: 'integration', p: IntegrationParams }
   *   | { topic: 'differential-equations', p: DeParams }
   *   | { topic: 'matrices', p: MatrixParams }} Pending
   *
   * @typedef {{ topic: TopicId | null, used: Record<TopicId, ApproachKind[]>, pending: Pending | null, solved: number }} State
   * @typedef {{ conversationId: string, message: string }} TutorRequest
   * @typedef {{ type: 'start', approach: { kind: ApproachKind, label: string } }
   *   | { type: 'block', block: Block }
   *   | { type: 'followups', items: FollowUp[] }
   *   | { type: 'done' }} MockEvent
   *
   * @typedef {{ kind: 'explain', topic: TopicId } | { kind: 'confused', topic: TopicId | null } | { kind: 'eli5', topic: TopicId | null }
   *   | { kind: 'example', topic: TopicId | null } | { kind: 'recipe', topic: TopicId | null } | { kind: 'angle', topic: TopicId | null }
   *   | { kind: 'symbols', topic: TopicId | null } | { kind: 'idea', topic: TopicId | null } | { kind: 'practice', topic: TopicId | null }
   *   | { kind: 'hint' } | { kind: 'reveal' } | { kind: 'answer' } | { kind: 'understood' }
   *   | { kind: 'greeting' } | { kind: 'menu' } | { kind: 'unknown' }} Intent
   */

  /** @type {readonly TopicId[]} */
  const TOPICS = ['chain-rule', 'integration', 'differential-equations', 'matrices'];
  /** @type {Record<TopicId, string>} */
  const TOPIC_NAMES = {
    'chain-rule': 'Chain Rule',
    integration: 'Integration',
    'differential-equations': 'Differential Equations',
    matrices: 'Matrices',
  };
  /** The order of explanation styles used when a student says they still don't get it. */
  /** @type {readonly ApproachKind[]} */
  const CONFUSION_ORDER = ['angle', 'worked', 'eli5'];
  /** @type {readonly ApproachKind[]} */
  const TRACKED = ['standard', 'angle', 'worked', 'recipe', 'eli5', 'symbols', 'idea'];

  /* ======================================================================
     Small helpers
     ====================================================================== */

  /** @param {string} text @returns {Block} */
  const T = (text) => ({ type: 'text', text });
  /** @param {string} tex @param {string} [alt] @returns {Block} */
  const M = (tex, alt) => (alt ? { type: 'math', tex, alt } : { type: 'math', tex });
  /** @param {string} title @param {string[]} items @returns {Block} */
  const S = (title, items) => ({ type: 'steps', title, items });
  /** @param {string} label @param {string} text @returns {Block} */
  const C = (label, text) => ({ type: 'callout', label, text });

  /** @param {number} min @param {number} max */
  const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
  /** @template T @param {readonly T[]} items @returns {T} */
  function pick(items) {
    const item = items[randInt(0, items.length - 1)];
    if (item === undefined) throw new Error('pick from empty list');
    return item;
  }
  /** Coefficient without a redundant 1. @param {number} c */
  const coef = (c) => (c === 1 ? '' : String(c));
  /** @param {number} n */
  const sign = (n) => (n < 0 ? '-' : '+');
  /** @param {number} a @param {number} b the linear expression ax ± b */
  const lin = (a, b) => `${coef(a)}x ${sign(b)} ${Math.abs(b)}`;
  /** @param {string} base @param {number} e */
  const pw = (base, e) => (e === 1 ? base : `${base}^{${e}}`);

  /** @type {Record<string, FollowUp>} */
  const F = {
    example: { label: 'Show a simple example', prompt: 'Show me a simple example' },
    recipe: { label: 'Step-by-step breakdown', prompt: 'Give me a step-by-step breakdown' },
    numbers: { label: 'Try it with numbers', prompt: 'Show me with real numbers' },
    eli5: { label: 'Explain like I\'m five', prompt: 'Explain like I\'m five' },
    quiz: { label: 'Quiz me', prompt: 'Quiz me' },
    another: { label: 'Another example', prompt: 'Show me another example' },
    hint: { label: 'Give me a hint', prompt: 'Give me a hint' },
    answer: { label: 'Show the answer', prompt: 'Show me the answer' },
    anotherQuestion: { label: 'Another question', prompt: 'Give me another question' },
    differently: { label: 'Explain it another way', prompt: 'Explain it another way' },
    elsewhere: { label: 'Try a different topic', prompt: 'Let\'s try a different topic' },
    idea: { label: 'The big idea', prompt: 'I don\'t get the idea behind it' },
    symbols: { label: 'The symbols', prompt: 'The symbols confuse me' },
    doing: { label: 'Doing one myself', prompt: 'I can\'t do one myself' },
  };

  /** @returns {FollowUp[]} */
  const topicChips = () => TOPICS.map((id) => ({ label: TOPIC_NAMES[id], prompt: `Explain ${TOPIC_NAMES[id]}` }));

  /* ======================================================================
     Answer normalising (graders)
     ====================================================================== */

  /** Makes "6(2x + 1)²", "6*(2x+1)^2" and "6 (2x+1)^{2}" the same string. @param {string} raw */
  function canon(raw) {
    return raw
      .toLowerCase()
      .replace(/[−–—]/g, '-')
      .replace(/²/g, '^2')
      .replace(/³/g, '^3')
      .replace(/⁴/g, '^4')
      .replace(/⁵/g, '^5')
      .replace(/\\cdot|\\times|[*·×]/g, '')
      .replace(/\s+/g, '')
      .replace(/^(?:dy\/dx|y'|y′|f'\(x\)|f′\(x\)|y\(x\)|f\(x\)|y)=/, '')
      .replace(/[(){}]/g, '');
  }

  /** @param {number[]} coefficients highest power first @returns {string} like 12x^2+12x+3 */
  function polynomial(coefficients) {
    return coefficients
      .map((value, i) => {
        const degree = coefficients.length - 1 - i;
        const body = `${Math.abs(value)}${degree === 0 ? '' : degree === 1 ? 'x' : `x^${degree}`}`;
        return i === 0 ? `${value < 0 ? '-' : ''}${body}` : `${value < 0 ? '-' : '+'}${body}`;
      })
      .join('');
  }

  /* ======================================================================
     Topic: Chain Rule
     ====================================================================== */

  /** @returns {ChainParams} */
  function newChainParams() {
    const b = randInt(-4, 5);
    return { a: randInt(2, 5), b: b === 0 ? 1 : b, n: randInt(2, 4) };
  }

  /** @param {ChainParams} p */
  function chainWorkedBlocks(p) {
    const inner = lin(p.a, p.b);
    const c = p.n * p.a;
    const e = p.n - 1;
    return [
      M(`y = (${inner})^{${p.n}}`),
      S('Step by step', [
        `**Spot the inside.** Let $u = ${inner}$, so $y = u^{${p.n}}$.`,
        `**Differentiate the outside.** $\\frac{dy}{du} = ${p.n}${pw('u', e)}$.`,
        `**Differentiate the inside.** $\\frac{du}{dx} = ${p.a}$.`,
        `**Multiply, then put $u$ back.** $\\frac{dy}{dx} = ${p.n}${pw('u', e)} \\cdot ${p.a} = ${c}${pw(`(${inner})`, e)}$.`,
      ]),
      C('Watch out', `The derivative of the inside (${p.a} here) is the piece people forget to multiply by.`),
    ];
  }

  /** @param {ChainParams} p @returns {Question} */
  function chainQuestion(p) {
    const inner = lin(p.a, p.b);
    const c = p.n * p.a;
    const e = p.n - 1;
    const normalizedInner = `${coef(p.a)}x${sign(p.b)}${Math.abs(p.b)}`;
    /** @type {number[]} */
    let expanded = [];
    if (e === 1) expanded = [c * p.a, c * p.b];
    else if (e === 2) expanded = [c * p.a * p.a, 2 * c * p.a * p.b, c * p.b * p.b];
    else if (e === 3) expanded = [c * p.a ** 3, 3 * c * p.a * p.a * p.b, 3 * c * p.a * p.b * p.b, c * p.b ** 3];
    const accepted = new Set([
      `${c}${normalizedInner}^${e}`,
      `${normalizedInner}^${e}${c}`,
      ...(e === 1 ? [`${c}${normalizedInner}`, `${normalizedInner}${c}`] : []),
      ...(expanded.length ? [polynomial(expanded)] : []),
    ]);
    const outerOnly = new Set([`${p.n}${normalizedInner}^${e}`, ...(e === 1 ? [`${p.n}${normalizedInner}`] : [])]);

    return {
      prompt: [
        T('Here\'s one for you. Take your time.'),
        M(`y = (${inner})^{${p.n}}`),
        T('Find $\\frac{dy}{dx}$. Type your answer below, like 5(2x+3)^4. Ask for a hint any time.'),
      ],
      hint: `The outside is $u^{${p.n}}$ and the inside is $${inner}$. Differentiate the outside first, then multiply by the derivative of the inside, which is ${p.a}.`,
      reveal: [T('Here\'s the full solution.'), ...chainWorkedBlocks(p), T(`So the answer is $\\frac{dy}{dx} = ${c}${pw(`(${inner})`, e)}$.`)],
      grade(answer) {
        const given = canon(answer);
        if (accepted.has(given)) return { verdict: 'correct', message: `**Correct.** You differentiated the outside, then multiplied by the derivative of the inside (${p.a}).` };
        if (outerOnly.has(given)) {
          return { verdict: 'close', message: `**Close.** The outside is right: $${p.n}${pw('u', e)}$. Now multiply by the derivative of the inside, which is ${p.a}.` };
        }
        if (given.includes('u') && !given.includes('x')) {
          return { verdict: 'close', message: `**Nearly.** Put $u$ back as $${inner}$ so the answer is in terms of $x$.` };
        }
        return { verdict: 'wrong', message: 'Not quite. The Chain Rule is: derivative of the outside (inside left alone), times the derivative of the inside.' };
      },
    };
  }

  /* ======================================================================
     Topic: Integration
     ====================================================================== */

  /** @returns {IntegrationParams} */
  const newIntegrationParams = () => ({ k: randInt(2, 5), n: randInt(2, 4) });

  /** @returns {{ p: number, q: number }} */
  const newIntegrationWorked = () => ({ p: pick([3, 6, 9]), q: pick([2, 4, 6, 8]) });

  /** @param {{ p: number, q: number }} w */
  function integrationWorkedBlocks(w) {
    const first = w.p / 3;
    const second = w.q / 2;
    return [
      M(`\\int (${w.p}x^{2} + ${w.q}x)\\,dx`),
      S('Step by step', [
        '**Split it up.** Integrate each term on its own.',
        `**First term.** $\\int ${w.p}x^{2}\\,dx$: raise the power from 2 to 3, then divide by 3. That gives $${coef(first)}x^{3}$.`,
        `**Second term.** $\\int ${w.q}x\\,dx$: raise the power from 1 to 2, then divide by 2. That gives $${coef(second)}x^{2}$.`,
        `**Add the constant.** $${coef(first)}x^{3} + ${coef(second)}x^{2} + C$.`,
      ]),
      C('Check', `Differentiate your answer. You should get back $${w.p}x^{2} + ${w.q}x$.`),
    ];
  }

  /** @param {IntegrationParams} p @returns {Question} */
  function integrationQuestion(p) {
    const c = p.k * (p.n + 1);
    const answer = `${p.k}x^{${p.n + 1}} + C`;
    return {
      prompt: [
        T('Here\'s one for you. Take your time.'),
        M(`\\int ${c}x^{${p.n}}\\,dx`),
        T('Type your answer below, like 4x^3 + C. Ask for a hint any time.'),
      ],
      hint: `Add one to the power: $x^{${p.n}}$ becomes $x^{${p.n + 1}}$. Then divide by the new power, ${p.n + 1}.`,
      reveal: [
        T('Here\'s the full solution.'),
        S('Step by step', [
          `**Raise the power.** $x^{${p.n}}$ becomes $x^{${p.n + 1}}$.`,
          `**Divide by the new power.** $${c} \\div ${p.n + 1} = ${p.k}$.`,
          '**Add the constant.** Every antiderivative gets a $+C$.',
        ]),
        M(answer),
      ],
      grade(raw) {
        const given = canon(raw);
        const parsed = /^(\d+)x\^(\d+)(\+c)?$/.exec(given);
        if (!parsed) return { verdict: 'wrong', message: 'I couldn\'t read that. Try a form like 4x^3 + C.' };
        const k = Number(parsed[1]);
        const power = Number(parsed[2]);
        const hasC = parsed[3] !== undefined;
        if (power === p.n + 1 && k === p.k) {
          return hasC
            ? { verdict: 'correct', message: `**Correct.** You raised the power to ${p.n + 1}, divided by ${p.n + 1}, and kept the $+C$.` }
            : { verdict: 'close', message: '**So close.** That is the right antiderivative. An indefinite integral also needs $+C$.' };
        }
        if (power === p.n - 1) return { verdict: 'wrong', message: 'That looks like differentiating. For integration you **add** one to the power.' };
        if (power === p.n + 1 && k === c) return { verdict: 'close', message: `**Nearly.** The power is right. Now divide the coefficient by the new power: $${c} \\div ${p.n + 1}$.` };
        if (power !== p.n + 1) return { verdict: 'wrong', message: `Not quite. $x^{${p.n}}$ should become $x^{${p.n + 1}}$: add one to the power.` };
        return { verdict: 'wrong', message: `Check the division: dividing ${c} by ${p.n + 1} should give you the coefficient.` };
      },
    };
  }

  /* ======================================================================
     Topic: Differential equations
     ====================================================================== */

  /** @returns {DeParams} */
  const newDeParams = () => ({ k: randInt(2, 5), y0: randInt(2, 9) });

  /** @param {DeParams} p */
  function deWorkedBlocks(p) {
    return [
      M(`\\frac{dy}{dx} = ${p.k}y, \\quad y(0) = ${p.y0}`),
      S('Step by step', [
        `**Separate the variables.** $\\frac{dy}{y} = ${p.k}\\,dx$.`,
        `**Integrate both sides.** $\\ln|y| = ${p.k}x + C$.`,
        `**Solve for $y$.** Exponentiate: $y = Be^{${p.k}x}$, where $B = e^{C}$ is just a new constant.`,
        `**Use the starting value.** $y(0) = ${p.y0}$ gives $B = ${p.y0}$, so $y = ${p.y0}e^{${p.k}x}$.`,
      ]),
      C('Check', `Differentiate: $\\frac{dy}{dx} = ${p.k * p.y0}e^{${p.k}x} = ${p.k}y$, which matches the equation.`),
    ];
  }

  /** @param {DeParams} p @returns {Question} */
  function deQuestion(p) {
    return {
      prompt: [
        T('Here\'s one for you. Take your time.'),
        M(`\\frac{dy}{dx} = ${p.k}y, \\quad y(0) = ${p.y0}`),
        T('Find $y$. Type your answer below, like y = 3e^(4x). Ask for a hint any time.'),
      ],
      hint: `The solution to $\\frac{dy}{dx} = ky$ is $y = Be^{kx}$. Here $k = ${p.k}$. Then use $y(0) = ${p.y0}$: at $x = 0$, $e^{0} = 1$, so $B$ is the starting value.`,
      reveal: [T('Here\'s the full solution.'), ...deWorkedBlocks(p)],
      grade(raw) {
        const given = canon(raw);
        const full = /^(\d+)e\^(\d+)x$/.exec(given);
        if (full) {
          const front = Number(full[1]);
          const rate = Number(full[2]);
          if (front === p.y0 && rate === p.k) return { verdict: 'correct', message: `**Correct.** The rate ${p.k} goes in the exponent and the starting value ${p.y0} goes in front.` };
          if (front === p.k && rate === p.y0) return { verdict: 'close', message: '**Nearly.** It looks like the rate and the starting value are swapped. The rate goes in the exponent.' };
          if (rate === p.k) return { verdict: 'close', message: `**Close.** The exponent is right. At $x = 0$ the answer must equal ${p.y0}, so what number goes in front?` };
          return { verdict: 'wrong', message: `Not quite. The exponent should use the rate from the equation, $k = ${p.k}$.` };
        }
        if (new RegExp(`^[a-z]?e\\^${p.k}x$`).test(given)) {
          return { verdict: 'close', message: `**Close.** The exponent is right. The starting value $y(0) = ${p.y0}$ tells you the number in front.` };
        }
        return { verdict: 'wrong', message: 'I couldn\'t match that. The answer has the form (number) e^(number x), like 3e^(4x).' };
      },
    };
  }

  /* ======================================================================
     Topic: Matrices
     ====================================================================== */

  /** @returns {MatrixParams} m = [a, b, c, d, e, f, g, h] for A = [[a,b],[c,d]], B = [[e,f],[g,h]] */
  function newMatrixParams() {
    for (;;) {
      const m = Array.from({ length: 8 }, () => randInt(0, 4));
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = m;
      if (a + b > 0 && c + d > 0 && e + f > 0 && g + h > 0 && c * e + d * g !== a * e + b * g) return { m };
    }
  }

  /** @param {number[]} m */
  function matrixProduct(m) {
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0] = m;
    return { a, b, c, d, e, f, g, h, p: a * e + b * g, q: a * f + b * h, r: c * e + d * g, s: c * f + d * h };
  }

  /** @param {MatrixParams} params */
  function matrixWorkedBlocks(params) {
    const x = matrixProduct(params.m);
    return [
      M(`AB = \\begin{bmatrix} ${x.a} & ${x.b} \\\\ ${x.c} & ${x.d} \\end{bmatrix}\\begin{bmatrix} ${x.e} & ${x.f} \\\\ ${x.g} & ${x.h} \\end{bmatrix}`),
      S('Step by step', [
        `**Top-left.** Row 1 of $A$ with column 1 of $B$: $${x.a} \\cdot ${x.e} + ${x.b} \\cdot ${x.g} = ${x.p}$.`,
        `**Top-right.** Row 1 of $A$ with column 2 of $B$: $${x.a} \\cdot ${x.f} + ${x.b} \\cdot ${x.h} = ${x.q}$.`,
        `**Bottom-left.** Row 2 of $A$ with column 1 of $B$: $${x.c} \\cdot ${x.e} + ${x.d} \\cdot ${x.g} = ${x.r}$.`,
        `**Bottom-right.** Row 2 of $A$ with column 2 of $B$: $${x.c} \\cdot ${x.f} + ${x.d} \\cdot ${x.h} = ${x.s}$.`,
      ]),
      M(`AB = \\begin{bmatrix} ${x.p} & ${x.q} \\\\ ${x.r} & ${x.s} \\end{bmatrix}`),
    ];
  }

  /** @param {MatrixParams} params @returns {Question} */
  function matrixQuestion(params) {
    const x = matrixProduct(params.m);
    return {
      prompt: [
        T('Here\'s one for you. Take your time.'),
        M(`A = \\begin{bmatrix} ${x.a} & ${x.b} \\\\ ${x.c} & ${x.d} \\end{bmatrix}, \\quad B = \\begin{bmatrix} ${x.e} & ${x.f} \\\\ ${x.g} & ${x.h} \\end{bmatrix}`),
        T('What is the **bottom row** of $AB$? Type two numbers separated by a comma. Ask for a hint any time.'),
      ],
      hint: `The bottom-left entry is row 2 of $A$ with column 1 of $B$: $${x.c} \\cdot ${x.e} + ${x.d} \\cdot ${x.g}$. The bottom-right uses column 2 of $B$.`,
      reveal: [T('Here\'s the full solution.'), ...matrixWorkedBlocks(params)],
      grade(raw) {
        const numbers = (raw.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
        if (numbers.length !== 2) return { verdict: 'wrong', message: 'I need two numbers: the left and right entries of the bottom row, like 7, 19.' };
        const [first, second] = numbers;
        if (first === x.r && second === x.s) return { verdict: 'correct', message: '**Correct.** Each entry was a row of $A$ matched with a column of $B$, multiplied in pairs and added.' };
        if (first === x.p && second === x.q) return { verdict: 'close', message: '**Close.** That\'s the **top** row. I asked for the bottom row, so start from row 2 of $A$.' };
        if (first === x.s && second === x.r) return { verdict: 'close', message: '**Right numbers, wrong order.** The left entry comes from column 1 of $B$.' };
        return { verdict: 'wrong', message: `Not quite. Try the bottom-left first: $${x.c} \\cdot ${x.e} + ${x.d} \\cdot ${x.g}$.` };
      },
    };
  }

  /* ======================================================================
     Topic content
     ====================================================================== */

  /**
   * @param {ApproachKind} kind @param {string} label @param {Block[]} blocks @param {FollowUp[]} followUps
   * @returns {Reply}
   */
  const reply = (kind, label, blocks, followUps) => ({ kind, label, blocks, followUps });

  /** @type {Record<TopicId, { standard: () => Reply, angle: () => Reply, eli5: () => Reply, recipe: () => Reply, symbols: () => Reply, idea: () => Reply }>} */
  const CONTENT = {
    'chain-rule': {
      standard: () =>
        reply('standard', 'Standard explanation', [
          T('The **Chain Rule** is how you differentiate a function that sits inside another function, like $\\sin(x^{2})$ or $(3x + 1)^{5}$.'),
          T('If $y = f(g(x))$, then'),
          M('\\frac{dy}{dx} = f\'(g(x)) \\cdot g\'(x)', 'dy by dx equals f prime of g of x, times g prime of x'),
          T('In words: take the derivative of the **outer** function (leave the inside alone), then multiply by the derivative of the **inner** function.'),
          T('Would you like a simple example or a step-by-step breakdown?'),
        ], [F.example, F.recipe].filter(isFollowUp)),
      angle: () =>
        reply('angle', 'A different angle: speed', [
          T('No problem, that\'s on the explanation, not you. Let\'s drop the symbols for a moment and think about **speed**.'),
          T('A bike travels 4 times as fast as you walk. A car travels 2 times as fast as the bike. How many times faster is the car than you walking?'),
          M('2 \\times 4 = 8', '2 times 4 equals 8'),
          T('You multiplied the speed-ups. That is the whole Chain Rule: when $y$ depends on $u$, and $u$ depends on $x$, the rates of change **multiply**.'),
          M('\\frac{dy}{dx} = \\frac{dy}{du} \\cdot \\frac{du}{dx}'),
          C('Remember', 'Rates of change along a chain multiply.'),
          T('Does the speed idea help, or should I try something else?'),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
      eli5: () =>
        reply('eli5', 'Like you\'re five', [
          T('Okay, no big words this time!'),
          T('Picture two magic machines in a row. **Machine 1** makes things 3 times bigger. **Machine 2** makes things 2 times bigger.'),
          T('Drop a tiny grape into Machine 1. Out comes a grape 3 times bigger. Now drop that big grape into Machine 2. Out comes a grape that is 2 times bigger again.'),
          T('So how much bigger did your grape get, from start to finish? 3 × 2 = 6. Six times bigger!'),
          C('The big idea', 'When one thing changes a second thing, and the second thing changes a third, you multiply how much each one changes it.'),
          T('That\'s the Chain Rule. When you\'re ready, the grown-up version is $\\frac{dy}{dx} = \\frac{dy}{du} \\cdot \\frac{du}{dx}$.'),
        ], [F.numbers, F.quiz].filter(isFollowUp)),
      recipe: () =>
        reply('recipe', 'Step-by-step recipe', [
          T('Here is the recipe you can follow every time.'),
          S('The Chain Rule recipe', [
            '**Find the inside.** Which part sits inside another function? Call it $u$.',
            '**Differentiate the outside** as if $u$ were a plain variable. Leave $u$ alone.',
            '**Differentiate the inside** with respect to $x$.',
            '**Multiply the two results.**',
            '**Put $u$ back** so the answer is in terms of $x$.',
          ]),
          T('Want to see the recipe used on real numbers?'),
        ], [F.numbers, F.quiz].filter(isFollowUp)),
      symbols: () =>
        reply('symbols', 'Symbol decoder', [
          T('Let\'s decode the notation.'),
          S('What the symbols mean', [
            '$\\frac{dy}{dx}$ reads "how fast $y$ changes when $x$ changes a tiny bit". It is one idea (a rate), written like a fraction.',
            '$f\'(x)$ is another way to write "the derivative of $f$".',
            '$g(x)$ is the **inner** function. $f(\\ldots)$ is the **outer** function that receives it.',
            'In $\\frac{dy}{du} \\cdot \\frac{du}{dx}$ the $du$ parts look like they cancel. That is a handy way to remember the rule.',
          ]),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
      idea: () =>
        reply('idea', 'Why it matters', [
          T('Real formulas are built in layers. Air temperature depends on altitude, and altitude depends on time during a climb.'),
          T('The Chain Rule lets you combine the two rates to find how fast the temperature changes with **time**, without re-deriving everything from scratch.'),
          C('The big idea', 'It is how you find the rate of change of a layered process, one layer at a time.'),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
    },

    integration: {
      standard: () =>
        reply('standard', 'Standard explanation', [
          T('**Integration** is the reverse of differentiation. It adds up tiny pieces to rebuild a function from its rate of change, or to find the area under a curve.'),
          T('The most useful rule is the power rule:'),
          M('\\int x^{n}\\,dx = \\frac{x^{n+1}}{n+1} + C \\quad (n \\neq -1)', 'The integral of x to the n, dx, equals x to the n plus 1 over n plus 1, plus C'),
          T('In words: **add one to the power, then divide by the new power.** The $+C$ is there because constants vanish when you differentiate, so every antiderivative could have had one.'),
          T('Would you like a simple example or a step-by-step breakdown?'),
        ], [F.example, F.recipe].filter(isFollowUp)),
      angle: () =>
        reply('angle', 'A different angle: odometer', [
          T('No problem. Let\'s think about a car\'s speedometer and odometer.'),
          T('**Differentiating** the distance travelled gives you the speed. **Integrating** goes the other way: from the speed readings, you rebuild the distance by adding up speed × tiny slices of time.'),
          M('\\text{distance} = \\int v(t)\\,dt'),
          C('Remember', 'Differentiation measures change. Integration accumulates it.'),
          T('Does that help, or should I try something else?'),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
      eli5: () =>
        reply('eli5', 'Like you\'re five', [
          T('Okay, no big words this time!'),
          T('Picture a bathtub with a tap. Sometimes the tap runs fast, sometimes slow.'),
          T('If you ask "how fast is the water rising right now?", that\'s **differentiating**. If you ask "after all that running, how much water is in the tub?", that\'s **integrating**. You add up every little splash.'),
          C('The big idea', 'Integrating means adding up lots of tiny bits to get the total.'),
          T('That squiggly sign $\\int$ is just a long, stretched S, for "sum".'),
        ], [F.numbers, F.quiz].filter(isFollowUp)),
      recipe: () =>
        reply('recipe', 'Step-by-step recipe', [
          T('Here is the recipe you can follow every time.'),
          S('The integration recipe', [
            '**Split** the expression into separate terms.',
            'For each term $ax^{n}$, **add one to the power**: it becomes $x^{n+1}$.',
            '**Divide by the new power**: $\\frac{a}{n+1}x^{n+1}$.',
            '**Add one $+C$** at the very end.',
            '**Check** by differentiating. You should get the original back.',
          ]),
          T('Want to see the recipe used on real numbers?'),
        ], [F.numbers, F.quiz].filter(isFollowUp)),
      symbols: () =>
        reply('symbols', 'Symbol decoder', [
          T('Let\'s decode the notation.'),
          S('What the symbols mean', [
            '$\\int$ is a stretched S for "sum". It says "add up all the little pieces".',
            '$dx$ says what the pieces are slices of: tiny steps along $x$.',
            '$C$ is the **constant of integration**, the unknown number that disappears when you differentiate.',
            '$x^{n+1}$ is the new power: the old power plus one.',
          ]),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
      idea: () =>
        reply('idea', 'Why it matters', [
          T('Whenever you know **how fast** something is changing and want the **total**, you integrate.'),
          T('Speed gives distance. Water flow gives volume. Power gives energy used.'),
          C('The big idea', 'Integration turns a rate into a running total.'),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
    },

    'differential-equations': {
      standard: () =>
        reply('standard', 'Standard explanation', [
          T('A **differential equation** links a function to its own derivative. Solving one means finding the function.'),
          T('The most famous one says a quantity grows at a rate proportional to its current size:'),
          M('\\frac{dy}{dx} = ky \\;\\Rightarrow\\; y = Ce^{kx}', 'dy by dx equals k y, which implies y equals C e to the k x'),
          T('In words: the bigger $y$ is, the faster it grows, so the solution is an exponential. The constant $C$ is fixed by the starting value, $y(0)$.'),
          T('Would you like a simple example or a step-by-step breakdown?'),
        ], [F.example, F.recipe].filter(isFollowUp)),
      angle: () =>
        reply('angle', 'A different angle: savings', [
          T('No problem. Let\'s think about a savings account that pays interest.'),
          T('The more money you have, the more interest you earn, and that interest then earns interest too. "The growth rate is proportional to the amount" is exactly $\\frac{dy}{dx} = ky$.'),
          C('Where it shows up', 'Savings, populations, cooling coffee and radioactive decay all follow equations like this.'),
          T('The equation is the **rule**. Solving it gives you the amount at any time. Does that help, or should I try something else?'),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
      eli5: () =>
        reply('eli5', 'Like you\'re five', [
          T('Okay, no big words this time!'),
          T('Imagine a magic jar of jellybeans. Every minute the jar makes new jellybeans, and the more beans already inside, the more new ones appear. A few beans, a few new ones. Lots of beans, tons of new ones!'),
          T('A **differential equation** is just the jar\'s rule: "new beans depend on how many are already there". **Solving** it means working out how many beans are in the jar at any time.'),
          C('The big idea', 'The rule tells you how things change. Solving it tells you where they end up.'),
        ], [F.numbers, F.quiz].filter(isFollowUp)),
      recipe: () =>
        reply('recipe', 'Step-by-step recipe', [
          T('Here is the recipe for the most common kind, a separable equation.'),
          S('The separable-equation recipe', [
            '**Separate.** Get every $y$ on one side and every $x$ on the other.',
            '**Integrate both sides.** Add a single $+C$.',
            '**Solve for $y$.**',
            '**Use the starting value** to find the constant.',
          ]),
          T('Want to see the recipe used on real numbers?'),
        ], [F.numbers, F.quiz].filter(isFollowUp)),
      symbols: () =>
        reply('symbols', 'Symbol decoder', [
          T('Let\'s decode the notation.'),
          S('What the symbols mean', [
            '$\\frac{dy}{dx}$ is the rate of change of $y$ as $x$ changes.',
            '$y(0) = 5$ is the **initial condition**: the value of $y$ when $x = 0$.',
            '$e^{kx}$ is an exponential: it grows fast when $k$ is positive and shrinks when $k$ is negative.',
            '$C$ is a constant that the initial condition pins down.',
          ]),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
      idea: () =>
        reply('idea', 'Why it matters', [
          T('Whenever the **rate of change depends on the current amount**, you have a differential equation.'),
          T('Bank interest, population growth, a cooling cup of tea and radioactive decay all work this way.'),
          C('The big idea', 'It describes how a system changes. Solving it predicts the future.'),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
    },

    matrices: {
      standard: () =>
        reply('standard', 'Standard explanation', [
          T('A **matrix** is a rectangular grid of numbers. You can add them, scale them and multiply them.'),
          M('A = \\begin{bmatrix} 1 & 2 \\\\ 3 & 4 \\end{bmatrix}'),
          T('To multiply two matrices, each entry of the answer is a **row of the first** matched with a **column of the second**: multiply the pairs, then add.'),
          M('(AB)_{ij} = \\sum_{k} A_{ik}\\, B_{kj}', 'The i j entry of A B is the sum over k of A i k times B k j'),
          T('The sizes have to fit: an $m \\times n$ matrix can multiply an $n \\times p$ matrix.'),
          T('Would you like a simple example or a step-by-step breakdown?'),
        ], [F.example, F.recipe].filter(isFollowUp)),
      angle: () =>
        reply('angle', 'A different angle: moving points', [
          T('No problem. Let\'s think of a matrix as a **machine that moves points**.'),
          T('Feed it a point and a new point comes out. This matrix turns the point $(1, 0)$ into $(0, 1)$, which is a quarter turn:'),
          M('\\begin{bmatrix} 0 & -1 \\\\ 1 & 0 \\end{bmatrix}\\begin{bmatrix} 1 \\\\ 0 \\end{bmatrix} = \\begin{bmatrix} 0 \\\\ 1 \\end{bmatrix}'),
          T('Multiplying two matrices means doing one move **after** the other, which is why the order matters.'),
          C('Remember', '$AB$ means "do $B$ first, then $A$".'),
          T('Does that help, or should I try something else?'),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
      eli5: () =>
        reply('eli5', 'Like you\'re five', [
          T('Okay, no big words this time!'),
          T('Imagine a smoothie shop with a recipe table. Each row is a smoothie, each column is a fruit, and each number says how many scoops go in.'),
          T('Today\'s orders: 2 strawberry smoothies and 3 banana smoothies. To find out how many scoops of **each fruit** you need, you multiply every smoothie\'s order by its recipe and add it all up. Doing that for the whole table at once is **matrix multiplication**.'),
          C('The big idea', 'A matrix is a table of numbers. Multiplying matrices combines two tables into one answer.'),
        ], [F.numbers, F.quiz].filter(isFollowUp)),
      recipe: () =>
        reply('recipe', 'Step-by-step recipe', [
          T('Here is the recipe you can follow every time.'),
          S('The matrix multiplication recipe', [
            '**Check the sizes.** The first matrix\'s columns must equal the second matrix\'s rows.',
            '**Pick an entry** of the answer: row $i$, column $j$.',
            '**Walk across row $i$** of the first matrix and **down column $j$** of the second, multiplying pairs.',
            '**Add the products.** That sum is the entry.',
            '**Repeat** for every entry.',
          ]),
          T('Want to see the recipe used on real numbers?'),
        ], [F.numbers, F.quiz].filter(isFollowUp)),
      symbols: () =>
        reply('symbols', 'Symbol decoder', [
          T('Let\'s decode the notation.'),
          S('What the symbols mean', [
            '$A_{ij}$ is the entry in **row $i$, column $j$** of $A$.',
            '$AB$ means the matrix product. Order matters: $AB$ is usually not the same as $BA$.',
            '$\\sum_{k}$ means "add up the terms for every value of $k$".',
            'A $2 \\times 3$ matrix has 2 rows and 3 columns.',
          ]),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
      idea: () =>
        reply('idea', 'Why it matters', [
          T('Matrices bundle many numbers so you can handle them in one move.'),
          T('A game rotates a whole 3D shape by multiplying every point by one matrix. A shop uses one to turn orders into ingredient totals.'),
          C('The big idea', 'A matrix packs a whole transformation or a whole table of relationships into one object.'),
        ], [F.numbers, F.eli5].filter(isFollowUp)),
    },
  };

  /** @param {FollowUp | undefined} item @returns {item is FollowUp} */
  function isFollowUp(item) {
    return item !== undefined;
  }

  /** @param {TopicId} topic @returns {Reply} */
  function workedReply(topic) {
    /** @type {Block[]} */
    let blocks;
    if (topic === 'chain-rule') blocks = [T('Let\'s differentiate this one together.'), ...chainWorkedBlocks(newChainParams())];
    else if (topic === 'integration') blocks = [T('Let\'s integrate this one together.'), ...integrationWorkedBlocks(newIntegrationWorked())];
    else if (topic === 'differential-equations') blocks = [T('Let\'s solve this one together.'), ...deWorkedBlocks(newDeParams())];
    else blocks = [T('Let\'s multiply these two together.'), ...matrixWorkedBlocks(newMatrixParams())];
    return reply('worked', 'Worked example', blocks, [F.another, F.quiz].filter(isFollowUp));
  }

  /** @param {TopicId} topic @returns {Pending} */
  function newPending(topic) {
    if (topic === 'chain-rule') return { topic, p: newChainParams() };
    if (topic === 'integration') return { topic, p: newIntegrationParams() };
    if (topic === 'differential-equations') return { topic, p: newDeParams() };
    return { topic, p: newMatrixParams() };
  }

  /** @param {Pending} pending @returns {Question} */
  function questionFor(pending) {
    switch (pending.topic) {
      case 'chain-rule':
        return chainQuestion(pending.p);
      case 'integration':
        return integrationQuestion(pending.p);
      case 'differential-equations':
        return deQuestion(pending.p);
      default:
        return matrixQuestion(pending.p);
    }
  }

  /* ======================================================================
     Conversation state (kept per conversation id; survives a page reload)
     ====================================================================== */

  const STORE_KEY = 'm3ta.tutor.mock.v1';
  /** @type {Map<string, State>} */
  const sessions = new Map();

  /** @returns {State} */
  const freshState = () => ({
    topic: null,
    used: { 'chain-rule': [], integration: [], 'differential-equations': [], matrices: [] },
    pending: null,
    solved: 0,
  });

  /** @param {unknown} v @returns {v is Record<string, unknown>} */
  const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  /** @param {unknown} v @returns {v is TopicId} */
  const isTopic = (v) => typeof v === 'string' && TOPICS.some((t) => t === v);
  /** @param {unknown} v @returns {v is number[]} */
  const isNumbers = (v) => Array.isArray(v) && v.every((n) => typeof n === 'number' && Number.isFinite(n));

  /** @param {unknown} raw @returns {Pending | null} */
  function parsePending(raw) {
    if (!isRecord(raw) || !isTopic(raw.topic) || !isRecord(raw.p)) return null;
    const p = raw.p;
    const finite = (/** @type {unknown} */ n) => typeof n === 'number' && Number.isFinite(n);
    if (raw.topic === 'chain-rule' && finite(p.a) && finite(p.b) && finite(p.n)) return { topic: 'chain-rule', p: { a: Number(p.a), b: Number(p.b), n: Number(p.n) } };
    if (raw.topic === 'integration' && finite(p.k) && finite(p.n)) return { topic: 'integration', p: { k: Number(p.k), n: Number(p.n) } };
    if (raw.topic === 'differential-equations' && finite(p.k) && finite(p.y0)) return { topic: 'differential-equations', p: { k: Number(p.k), y0: Number(p.y0) } };
    if (raw.topic === 'matrices' && isNumbers(p.m) && p.m.length === 8) return { topic: 'matrices', p: { m: p.m } };
    return null;
  }

  /** @param {unknown} raw @returns {State | null} */
  function parseState(raw) {
    if (!isRecord(raw) || !isRecord(raw.used)) return null;
    const state = freshState();
    state.topic = isTopic(raw.topic) ? raw.topic : null;
    for (const topic of TOPICS) {
      const list = raw.used[topic];
      if (Array.isArray(list)) state.used[topic] = TRACKED.filter((kind) => list.includes(kind));
    }
    state.pending = parsePending(raw.pending);
    state.solved = typeof raw.solved === 'number' && Number.isFinite(raw.solved) ? raw.solved : 0;
    return state;
  }

  /** @param {string} id @returns {State} */
  function loadState(id) {
    const cached = sessions.get(id);
    if (cached) return cached;
    let state = freshState();
    try {
      const raw = window.sessionStorage.getItem(STORE_KEY);
      const parsed = raw ? /** @type {unknown} */ (JSON.parse(raw)) : null;
      if (isRecord(parsed) && isRecord(parsed[id])) state = parseState(parsed[id]) ?? state;
    } catch {
      /* storage blocked or corrupt: start fresh */
    }
    sessions.set(id, state);
    return state;
  }

  /** @param {string} id @param {State} state */
  function saveState(id, state) {
    try {
      const raw = window.sessionStorage.getItem(STORE_KEY);
      const parsed = raw ? /** @type {unknown} */ (JSON.parse(raw)) : {};
      /** @type {Record<string, unknown>} */
      const all = isRecord(parsed) ? parsed : {};
      all[id] = state;
      const keys = Object.keys(all);
      for (const old of keys.slice(0, Math.max(0, keys.length - 5))) delete all[old];
      window.sessionStorage.setItem(STORE_KEY, JSON.stringify(all));
    } catch {
      /* storage blocked: the demo still works for this page view */
    }
  }

  /* ======================================================================
     Understanding the student
     ====================================================================== */

  /** @param {string} text */
  function normalize(text) {
    return text
      .toLowerCase()
      .replace(/[’‘]/g, '\'')
      .replace(/[“”]/g, '"')
      .replace(/\s+/g, ' ')
      .replace(/[.!?]+$/, '')
      .trim();
  }

  const RX = {
    eli5: /like (i'?m|i am|im) (5|five|a kid|a child|a baby)|\beli5\b|in (plain|simple) (words|english|terms)|simpler (words|terms)|for (a )?(kid|child|beginner)s?|baby steps/,
    symbols: /\b(symbols?|notation|squiggl\w*)\b/,
    idea: /idea (behind|of)|what('?s| is) (it|this) (for|used for)|why (does|do|is) (it|this) matter|real[- ]world|where (is|do) (it|we|you) use/,
    practice: /\bquiz\b|practi[sc]e|test me|(give|ask) me (a |another |one )?(more )?(problem|question|exercise)s?|another (one|question|problem)|can'?t do one|do one (myself|on my own)|try (one|it) (myself|on my own)/,
    confused: /(don'?t|do not|dont|didn'?t|can'?t|cannot)\s+(really\s+|quite\s+)?(understand|get (it|this|that)|follow)|\bconfus|i'?m lost|\blost\b|makes? no sense|doesn'?t make sense|too (hard|complicated|difficult)|what do you mean|^huh|^what$|unclear|still stuck|no idea/,
    recipe: /step[- ]by[- ]step|break(ing)? (it )?down|breakdown|walk me through|recipe/,
    example: /example|show me (one|with|how)|with (real )?numbers|\bworked\b|try one/,
    angle: /analogy|another way|different(ly| way| angle| explanation)|explain (it )?(differently|again)|everyday|real[- ]life|say it (another|differently)/,
    understood: /\b(i (get|understand|see) (it|now|this|that)|got it|makes sense|that (helps|makes sense)|clear now|thank(s| you)|thx|perfect|awesome)\b|^(oh )?(ok|okay|i see)$/,
    menu: /(different|another|other|new) topic|something else|what else/,
    explain: /\b(explain|teach|tell me about|what is|what's|help me with|go over)\b/,
    greeting: /^(hi|hello|hey|yo|good (morning|afternoon|evening))\b/,
    hint: /\bhint\b/,
    reveal: /((show|give|tell) me (the )?(answer|solution))|\bgive up\b|i don'?t know|\breveal\b|the answer\b/,
    chain: /chain\s*rule/,
    integration: /integrat|integral|antiderivative|∫/,
    de: /differential|\bodes?\b|separable/,
    matrices: /matri(x|ces)/,
  };

  /** @param {string} t @returns {TopicId | null} */
  function detectTopic(t) {
    if (RX.chain.test(t)) return 'chain-rule';
    if (RX.integration.test(t)) return 'integration';
    if (RX.de.test(t)) return 'differential-equations';
    if (RX.matrices.test(t)) return 'matrices';
    return null;
  }

  /** @param {string} t */
  function looksLikeAnswer(t) {
    return t.length <= 60 && /\d/.test(t) && !/[a-z]{6,}/.test(t.replace(/exp|sin|cos/g, ''));
  }

  /** @param {string} text @param {State} state @returns {Intent} */
  function classify(text, state) {
    const t = normalize(text);
    const topic = detectTopic(t);
    const current = topic ?? state.topic;

    if (state.pending) {
      if (RX.hint.test(t)) return { kind: 'hint' };
      if (RX.reveal.test(t)) return { kind: 'reveal' };
    }
    if (RX.eli5.test(t)) return { kind: 'eli5', topic: current };
    if (RX.symbols.test(t)) return { kind: 'symbols', topic: current };
    if (RX.idea.test(t)) return { kind: 'idea', topic: current };
    if (RX.practice.test(t)) return { kind: 'practice', topic: current };
    if (RX.confused.test(t)) return { kind: 'confused', topic: current };
    if (RX.recipe.test(t)) return { kind: 'recipe', topic: current };
    if (RX.example.test(t)) return { kind: 'example', topic: current };
    if (RX.angle.test(t)) return { kind: 'angle', topic: current };
    if (state.pending && looksLikeAnswer(t)) return { kind: 'answer' };
    if (RX.menu.test(t)) return { kind: 'menu' };
    if (topic) return { kind: 'explain', topic };
    if (RX.understood.test(t)) return { kind: 'understood' };
    if (RX.explain.test(t) && state.topic) return { kind: 'explain', topic: state.topic };
    if (RX.greeting.test(t)) return { kind: 'greeting' };
    return { kind: 'unknown' };
  }

  /* ======================================================================
     Deciding what to say
     ====================================================================== */

  /** @param {State} state @param {TopicId} topic @param {ApproachKind} kind */
  function markUsed(state, topic, kind) {
    if (TRACKED.includes(kind) && !state.used[topic].includes(kind)) state.used[topic].push(kind);
  }

  /** The next explanation style this student has not seen yet, or 'diagnose'. @param {State} state @param {TopicId} topic @returns {ApproachKind} */
  function nextApproach(state, topic) {
    return CONFUSION_ORDER.find((kind) => !state.used[topic].includes(kind)) ?? 'diagnose';
  }

  /** @returns {Reply} */
  function menuReply(/** @type {string} */ intro) {
    return reply('info', 'Pick a topic', [T(intro)], topicChips());
  }

  /** @param {TopicId} topic @returns {Reply} */
  function diagnoseReply(topic) {
    return reply('diagnose', 'Finding the sticking point', [
      T(`We've tried a few different ways on ${TOPIC_NAMES[topic]}, so let's find exactly where it gets fuzzy.`),
      T('Which of these sounds closest to you?'),
      S('Where does it go wrong?', [
        'I don\'t get the **idea**: what is it for?',
        'I get the idea, but the **symbols** confuse me.',
        'I understand it, but I **can\'t do one** on my own.',
      ]),
      T('Pick one, and I\'ll zoom in on that part.'),
    ], [F.idea, F.symbols, F.doing].filter(isFollowUp));
  }

  /**
   * @param {State} state @param {TopicId} topic @param {ApproachKind} kind
   * @returns {Reply}
   */
  function explainWith(state, topic, kind) {
    const content = CONTENT[topic];
    /** @type {Reply} */
    let result;
    switch (kind) {
      case 'standard':
        result = content.standard();
        break;
      case 'angle':
        result = content.angle();
        break;
      case 'worked':
        result = workedReply(topic);
        break;
      case 'recipe':
        result = content.recipe();
        break;
      case 'eli5': {
        result = content.eli5();
        if (state.used[topic].includes('eli5')) {
          result.blocks.unshift(T('Here\'s the five-year-old version again. If it still isn\'t landing, tell me which part feels fuzzy.'));
        }
        break;
      }
      case 'symbols':
        result = content.symbols();
        break;
      case 'idea':
        result = content.idea();
        break;
      default:
        result = diagnoseReply(topic);
    }
    markUsed(state, topic, result.kind);
    state.topic = topic;
    return result;
  }

  /** @param {State} state @param {TopicId} topic @returns {Reply} */
  function startPractice(state, topic) {
    state.topic = topic;
    state.pending = newPending(topic);
    return reply('practice', 'Practice', questionFor(state.pending).prompt, [F.hint, F.answer].filter(isFollowUp));
  }

  /** @param {Intent} intent @param {State} state @param {string} message the raw student message (graded when an answer is pending) @returns {Reply} */
  function respond(intent, state, message) {
    switch (intent.kind) {
      case 'explain': {
        const topic = intent.topic;
        if (state.used[topic].includes('standard')) return explainWith(state, topic, nextApproach(state, topic));
        return explainWith(state, topic, 'standard');
      }
      case 'confused': {
        if (!intent.topic) return menuReply('No problem. Which topic is giving you trouble? Pick one and I\'ll explain it from the start.');
        return explainWith(state, intent.topic, state.used[intent.topic].length === 0 ? 'angle' : nextApproach(state, intent.topic));
      }
      case 'angle': {
        if (!intent.topic) return menuReply('Happy to explain it another way. Which topic?');
        return explainWith(state, intent.topic, nextApproach(state, intent.topic));
      }
      case 'eli5':
      case 'example':
      case 'recipe':
      case 'symbols':
      case 'idea': {
        if (!intent.topic) return menuReply('Sure! Which topic would you like me to explain?');
        const kind = intent.kind === 'example' ? 'worked' : intent.kind;
        return explainWith(state, intent.topic, kind);
      }
      case 'practice': {
        if (!intent.topic) return menuReply('Happy to quiz you. Which topic should I test?');
        return startPractice(state, intent.topic);
      }
      case 'hint': {
        if (!state.pending) return menuReply('Which topic?');
        return reply('practice', 'Hint', [T(questionFor(state.pending).hint)], [F.answer].filter(isFollowUp));
      }
      case 'reveal': {
        if (!state.pending) return menuReply('Which topic?');
        const question = questionFor(state.pending);
        const topic = state.pending.topic;
        state.pending = null;
        const another = { label: 'Explain it another way', prompt: `Explain ${TOPIC_NAMES[topic]} another way` };
        return reply('practice', 'Full solution', question.reveal, [F.anotherQuestion, another].filter(isFollowUp));
      }
      case 'answer': {
        if (!state.pending) return menuReply('Which topic?');
        const question = questionFor(state.pending);
        const topic = state.pending.topic;
        return gradeReply(state, question, topic, message);
      }
      case 'understood': {
        if (!state.topic) return menuReply('Great! What would you like to learn next?');
        return reply('info', 'Nice', [T('Love that. Let\'s make it stick with one quick question.')], [F.quiz, F.elsewhere].filter(isFollowUp));
      }
      case 'greeting':
        return menuReply('Hi! I\'m your AI tutor. Tell me what you\'re stuck on. If an explanation doesn\'t click, say so and I\'ll try a different way.');
      case 'menu':
        return menuReply('Sure! Which topic next?');
      default:
        return menuReply('I\'m the demo tutor, so I only know four topics: Chain Rule, Integration, Differential Equations and Matrices. Pick one below. A connected tutor can answer any question.');
    }
  }

  /** @param {State} state @param {Question} question @param {TopicId} topic @param {string} message @returns {Reply} */
  function gradeReply(state, question, topic, message) {
    const pending = state.pending;
    if (!pending) return menuReply('Which topic?');
    const grade = question.grade(message);
    if (grade.verdict === 'correct') {
      state.pending = null;
      state.solved += 1;
      return reply('practice', 'Checking your answer', [T(grade.message)], [F.anotherQuestion, F.elsewhere].filter(isFollowUp));
    }
    const blocks = [T(grade.message)];
    if (grade.verdict === 'wrong') blocks.push(T('Want a hint, or should I show the answer?'));
    return reply('practice', 'Checking your answer', blocks, [F.hint, F.answer, { label: 'Explain it another way', prompt: `Explain ${TOPIC_NAMES[topic]} another way` }]);
  }

  /* ======================================================================
     Streaming (typing pauses, one block at a time)
     ====================================================================== */

  /**
   * @param {number} ms @param {AbortSignal} signal
   * @returns {Promise<void>}
   */
  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      const timer = window.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** How long a block "takes to type". @param {Block} block */
  function pace(block) {
    switch (block.type) {
      case 'text':
        return Math.min(1300, 380 + block.text.length * 6);
      case 'math':
        return 650;
      case 'steps':
        return Math.min(1500, 500 + block.items.length * 160);
      default:
        return 480;
    }
  }

  /**
   * @param {TutorRequest} request
   * @param {AbortSignal} signal
   * @returns {AsyncGenerator<MockEvent, void, undefined>}
   */
  async function* stream(request, signal) {
    const state = loadState(request.conversationId);
    const intent = classify(request.message, state);
    const result = respond(intent, state, request.message);
    saveState(request.conversationId, state);

    await sleep(600 + Math.random() * 400, signal);
    yield { type: 'start', approach: { kind: result.kind, label: result.label } };
    for (const block of result.blocks) {
      await sleep(pace(block), signal);
      yield { type: 'block', block };
    }
    await sleep(260, signal);
    yield { type: 'followups', items: result.followUps };
    yield { type: 'done' };
  }

  Reflect.set(window, 'M3TutorMock', { stream });
})();
