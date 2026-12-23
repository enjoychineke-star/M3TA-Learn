// @ts-check
/**
 * M3taLearn — safe math renderer.
 *
 * Turns a small LaTeX subset into DOM nodes. It never uses innerHTML or eval, never throws, and
 * rejects anything it doesn't recognise by showing the raw text instead, so a tutor reply can't
 * inject markup through a formula.
 *
 * Supported: \frac{}{}  \sqrt{}  \text{}  ^ _  {}  matrices (bmatrix, pmatrix, matrix with & and \\)
 *            \left \right (ignored)  \int \sum \cdot \times \pm \to \Rightarrow \le \ge \neq \approx
 *            \sin \cos \tan \ln \log \lim \exp \det  \pi \theta \alpha \beta \lambda \Delta \infty
 *            spacing: \, \; \: \! \quad \qquad
 *
 * Exposes `window.M3Math`: render(tex, { display?, alt? }) → HTMLElement, speak(tex) → string,
 *   inline(text) → DocumentFragment  (a line of text with **bold**, `code` and $math$ in it).
 */
(() => {
  'use strict';

  /**
   * @typedef {{ t: 'cmd', v: string }
   *   | { t: 'char', v: string }
   *   | { t: 'raw', v: string }
   *   | { t: 'begin', v: string }
   *   | { t: 'end', v: string }
   *   | { t: 'open' } | { t: 'close' } | { t: 'sup' } | { t: 'sub' } | { t: 'amp' } | { t: 'nl' }} Token
   * @typedef {'operand' | 'bin' | 'open' | 'func' | 'other'} Kind
   * @typedef {{ node: HTMLElement, kind: Kind }} Atom
   * @typedef {{ display?: boolean, alt?: string }} RenderOptions
   */

  const MAX_LENGTH = 600;
  const MAX_DEPTH = 12;

  /** @type {Record<string, string>} */
  const SYMBOLS = {
    cdot: '·', times: '×', div: '÷', pm: '±', int: '∫', sum: '∑', infty: '∞',
    pi: 'π', theta: 'θ', alpha: 'α', beta: 'β', lambda: 'λ', delta: 'δ', Delta: 'Δ',
    to: '→', rightarrow: '→', Rightarrow: '⇒', Leftrightarrow: '⇔',
    le: '≤', leq: '≤', ge: '≥', geq: '≥', neq: '≠', ne: '≠', approx: '≈',
    ldots: '…', dots: '…', degree: '°',
  };
  const BINARY = new Set(['cdot', 'times', 'div', 'pm', 'to', 'rightarrow', 'Rightarrow', 'Leftrightarrow', 'le', 'leq', 'ge', 'geq', 'neq', 'ne', 'approx']);
  const BIG_OPERATORS = new Set(['int', 'sum']);
  const GREEK = new Set(['pi', 'theta', 'alpha', 'beta', 'lambda', 'delta', 'Delta', 'infty']);
  const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'ln', 'log', 'lim', 'exp', 'max', 'min', 'det']);
  /** @type {Record<string, string>} */
  const SPACES = { ',': 'thin', ';': 'med', ':': 'med', '!': 'neg', ' ': 'med', quad: 'quad', qquad: 'qquad' };
  /** @type {Record<string, 'b' | 'p' | 'n'>} */
  const MATRICES = { bmatrix: 'b', pmatrix: 'p', matrix: 'n' };

  /* ======================================================================
     Tokenizer
     ====================================================================== */

  /**
   * Reads the raw text of a {...} group starting at index `from` (which must point at '{').
   * @param {string} source @param {number} from @returns {{ text: string, next: number }}
   */
  function readBraced(source, from) {
    let i = from;
    while (i < source.length && /\s/.test(source.charAt(i))) i += 1;
    if (source.charAt(i) !== '{') throw new Error('expected {');
    let depth = 0;
    let k = i;
    for (; k < source.length; k += 1) {
      const c = source.charAt(k);
      if (c === '{') depth += 1;
      else if (c === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) throw new Error('unbalanced braces');
    return { text: source.slice(i + 1, k), next: k + 1 };
  }

  /** @param {string} tex @returns {Token[]} */
  function tokenize(tex) {
    /** @type {Token[]} */
    const tokens = [];
    let i = 0;
    while (i < tex.length) {
      const ch = tex.charAt(i);
      if (/\s/.test(ch)) {
        i += 1;
      } else if (ch === '\\') {
        const next = tex.charAt(i + 1);
        if (next === '\\') {
          tokens.push({ t: 'nl' });
          i += 2;
        } else if (/[a-zA-Z]/.test(next)) {
          let j = i + 1;
          while (j < tex.length && /[a-zA-Z]/.test(tex.charAt(j))) j += 1;
          const name = tex.slice(i + 1, j);
          i = j;
          if (name === 'text' || name === 'begin' || name === 'end') {
            const group = readBraced(tex, i);
            i = group.next;
            if (name === 'text') tokens.push({ t: 'raw', v: group.text });
            else if (name === 'begin') tokens.push({ t: 'begin', v: group.text });
            else tokens.push({ t: 'end', v: group.text });
          } else {
            tokens.push({ t: 'cmd', v: name });
          }
        } else if (next) {
          tokens.push({ t: 'cmd', v: next });
          i += 2;
        } else {
          i += 1;
        }
      } else if (ch === '{') {
        tokens.push({ t: 'open' });
        i += 1;
      } else if (ch === '}') {
        tokens.push({ t: 'close' });
        i += 1;
      } else if (ch === '^') {
        tokens.push({ t: 'sup' });
        i += 1;
      } else if (ch === '_') {
        tokens.push({ t: 'sub' });
        i += 1;
      } else if (ch === '&') {
        tokens.push({ t: 'amp' });
        i += 1;
      } else {
        tokens.push({ t: 'char', v: ch });
        i += 1;
      }
    }
    return tokens;
  }

  /* ======================================================================
     Parser → DOM
     ====================================================================== */

  /**
   * @param {string} tag @param {string} className @param {string} [text]
   * @returns {HTMLElement}
   */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** @param {Token[]} tokens @returns {HTMLElement[]} */
  function parse(tokens) {
    let pos = 0;
    let depth = 0;

    /** @returns {Token | undefined} */
    const peek = () => tokens[pos];

    /** @param {string} char @returns {Atom} */
    function charAtom(char) {
      if (/[a-zA-Z]/.test(char)) return { node: el('span', 'mi', char), kind: 'operand' };
      if (/[0-9.]/.test(char)) return { node: el('span', 'mn', char), kind: 'operand' };
      if (char === '+' || char === '=' || char === '<' || char === '>') return { node: el('span', 'mo mbin', char), kind: 'bin' };
      if (char === '-') return { node: el('span', 'mo mbin', '−'), kind: 'bin' };
      if (char === '\'') return { node: el('span', 'mprime', '′'), kind: 'operand' };
      if (char === '(' || char === '[') return { node: el('span', 'mo', char), kind: 'open' };
      if (char === ')' || char === ']') return { node: el('span', 'mo', char), kind: 'operand' };
      if (char === ',') return { node: el('span', 'mo mcomma', char), kind: 'other' };
      return { node: el('span', 'mo', char), kind: 'other' };
    }

    /** @returns {HTMLElement[]} */
    function parseSequence(/** @type {(t: Token) => boolean} */ stop) {
      depth += 1;
      if (depth > MAX_DEPTH) throw new Error('too deeply nested');
      /** @type {HTMLElement[]} */
      const out = [];
      /** @type {Kind | 'start'} */
      let prev = 'start';
      while (pos < tokens.length) {
        const token = tokens[pos];
        if (!token || stop(token)) break;
        const item = parseScripted();
        if (item.kind === 'bin' && (prev === 'start' || prev === 'bin' || prev === 'open')) {
          item.node.classList.remove('mbin');
          item.node.classList.add('mun');
        }
        out.push(item.node);
        prev = item.kind;
      }
      depth -= 1;
      return out;
    }

    /** @returns {Atom} an atom plus any ^ and _ that follow it */
    function parseScripted() {
      const base = parseAtom();
      /** @type {HTMLElement[] | null} */
      let sup = null;
      /** @type {HTMLElement[] | null} */
      let sub = null;
      for (;;) {
        const next = peek();
        if (next?.t === 'sup') {
          pos += 1;
          sup = parseArgument();
        } else if (next?.t === 'sub') {
          pos += 1;
          sub = parseArgument();
        } else {
          break;
        }
      }
      if (!sup && !sub) return base;

      const wrap = el('span', 'mscripted');
      wrap.appendChild(base.node);
      if (sup && sub) {
        const stack = el('span', 'mscripts');
        const top = el('span', 'mscripts__sup');
        top.append(...sup);
        const bottom = el('span', 'mscripts__sub');
        bottom.append(...sub);
        stack.append(top, bottom);
        wrap.appendChild(stack);
      } else if (sup) {
        const node = el('sup', 'msup');
        node.append(...sup);
        wrap.appendChild(node);
      } else if (sub) {
        const node = el('sub', 'msub');
        node.append(...sub);
        wrap.appendChild(node);
      }
      return { node: wrap, kind: 'operand' };
    }

    /** One {group} or a single atom, as used after ^ _ \frac \sqrt. @returns {HTMLElement[]} */
    function parseArgument() {
      const next = peek();
      if (!next) throw new Error('missing argument');
      if (next.t === 'open') {
        pos += 1;
        const nodes = parseSequence((t) => t.t === 'close');
        if (peek()?.t !== 'close') throw new Error('unclosed group');
        pos += 1;
        return nodes;
      }
      if (next.t === 'close' || next.t === 'amp' || next.t === 'nl' || next.t === 'end') throw new Error('bad argument');
      return [parseAtom().node];
    }

    /** @returns {Atom} */
    function parseAtom() {
      const token = tokens[pos];
      if (!token) throw new Error('unexpected end');
      pos += 1;

      switch (token.t) {
        case 'char':
          return charAtom(token.v);
        case 'raw':
          return { node: el('span', 'mtext', token.v), kind: 'operand' };
        case 'open': {
          pos -= 1;
          const group = el('span', 'mgroup');
          group.append(...parseArgument());
          return { node: group, kind: 'operand' };
        }
        case 'begin':
          return parseMatrix(token.v);
        case 'cmd':
          return parseCommand(token.v);
        case 'sup':
        case 'sub': {
          // A script with no base, like {}^2: give it an empty base.
          pos -= 1;
          return { node: el('span', 'mempty'), kind: 'other' };
        }
        default:
          throw new Error(`unexpected ${token.t}`);
      }
    }

    /** @param {string} name @returns {Atom} */
    function parseCommand(name) {
      if (name === 'frac') {
        const numerator = parseArgument();
        const denominator = parseArgument();
        const frac = el('span', 'mfrac');
        const top = el('span', 'mfrac__num');
        top.append(...numerator);
        const bottom = el('span', 'mfrac__den');
        bottom.append(...denominator);
        frac.append(top, bottom);
        return { node: frac, kind: 'operand' };
      }
      if (name === 'sqrt') {
        const body = parseArgument();
        const root = el('span', 'msqrt');
        const inner = el('span', 'msqrt__body');
        inner.append(...body);
        root.append(el('span', 'msqrt__sign', '√'), inner);
        return { node: root, kind: 'operand' };
      }
      if (name === 'left' || name === 'right') return { node: el('span', 'mempty'), kind: 'other' };

      const spaceKind = SPACES[name];
      if (spaceKind) return { node: el('span', `msp msp--${spaceKind}`), kind: 'other' };

      if (FUNCTIONS.has(name)) return { node: el('span', 'mfn', name), kind: 'func' };

      const symbol = SYMBOLS[name];
      if (symbol) {
        if (BIG_OPERATORS.has(name)) return { node: el('span', 'mop mop--big', symbol), kind: 'operand' };
        if (BINARY.has(name)) return { node: el('span', 'mo mbin', symbol), kind: 'bin' };
        return { node: el('span', GREEK.has(name) ? 'mgreek' : 'mo', symbol), kind: 'operand' };
      }
      throw new Error(`unsupported command \\${name}`);
    }

    /** @param {string} environment @returns {Atom} */
    function parseMatrix(environment) {
      const style = MATRICES[environment];
      if (!style) throw new Error(`unsupported environment ${environment}`);
      /** @type {HTMLElement[][][]} */
      const rows = [[]];
      for (;;) {
        const cell = parseSequence((t) => t.t === 'amp' || t.t === 'nl' || t.t === 'end');
        const row = rows[rows.length - 1];
        if (!row) throw new Error('matrix state');
        row.push(cell);
        const token = tokens[pos];
        if (!token) throw new Error('unterminated matrix');
        pos += 1;
        if (token.t === 'amp') continue;
        if (token.t === 'nl') {
          rows.push([]);
          continue;
        }
        if (token.t === 'end') {
          if (token.v !== environment) throw new Error('mismatched \\end');
          break;
        }
      }
      // A trailing \\ leaves one empty row behind.
      const last = rows[rows.length - 1];
      if (last && last.length === 1 && last[0]?.length === 0 && rows.length > 1) rows.pop();

      const columns = Math.max(...rows.map((r) => r.length));
      if (columns > 6 || rows.length > 6) throw new Error('matrix too large');
      const grid = el('span', `mmatrix mmatrix--${style}`);
      grid.style.setProperty('--cols', String(columns));
      for (const row of rows) {
        for (let c = 0; c < columns; c += 1) {
          const cell = el('span', 'mcell');
          cell.append(...(row[c] ?? []));
          grid.appendChild(cell);
        }
      }
      return { node: grid, kind: 'operand' };
    }

    const nodes = parseSequence(() => false);
    if (pos < tokens.length) throw new Error('trailing tokens');
    return nodes;
  }

  /* ======================================================================
     Spoken form (aria-label)
     ====================================================================== */

  /** A readable approximation for screen readers when the block carries no `alt`. @param {string} tex */
  function speak(tex) {
    let s = tex;
    for (let i = 0; i < 4; i += 1) {
      s = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '($1) over ($2)');
    }
    s = s
      .replace(/\\begin\{[a-z]*matrix\}/g, ' matrix, ')
      .replace(/\\end\{[a-z]*matrix\}/g, ' end matrix ')
      .replace(/\\\\/g, ' next row, ')
      .replace(/&/g, ', ')
      .replace(/\\int/g, ' integral of ')
      .replace(/\\sum/g, ' sum ')
      .replace(/\\sqrt\{([^{}]*)\}/g, ' square root of $1 ')
      .replace(/\\(cdot|times)/g, ' times ')
      .replace(/\\Rightarrow/g, ' implies ')
      .replace(/\\(to|rightarrow)/g, ' goes to ')
      .replace(/\\(le|leq)/g, ' is at most ')
      .replace(/\\(ge|geq)/g, ' is at least ')
      .replace(/\\(neq|ne)/g, ' is not equal to ')
      .replace(/\\text\{([^{}]*)\}/g, ' $1 ')
      .replace(/\^\{([^{}]*)\}/g, ' to the power $1 ')
      .replace(/\^(\S)/g, ' to the power $1 ')
      .replace(/_\{([^{}]*)\}/g, ' sub $1 ')
      .replace(/_(\S)/g, ' sub $1 ')
      .replace(/'/g, ' prime')
      .replace(/=/g, ' equals ')
      .replace(/\+/g, ' plus ')
      .replace(/-/g, ' minus ')
      .replace(/\\[,;:!]/g, ' ')
      .replace(/\\(left|right|quad|qquad)/g, ' ')
      .replace(/\\([a-zA-Z]+)/g, ' $1 ')
      .replace(/[{}]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return s;
  }

  /* ======================================================================
     Public API
     ====================================================================== */

  /**
   * @param {string} tex
   * @param {RenderOptions} [options]
   * @returns {HTMLElement}
   */
  function render(tex, options = {}) {
    const root = el('span', options.display ? 'math math--display' : 'math');
    root.setAttribute('role', 'math');
    root.setAttribute('aria-label', options.alt ?? speak(tex));
    try {
      if (tex.length > MAX_LENGTH) throw new Error('formula too long');
      const body = el('span', 'math__body');
      body.setAttribute('aria-hidden', 'true');
      body.append(...parse(tokenize(tex)));
      root.appendChild(body);
    } catch {
      root.classList.add('math--raw');
      root.replaceChildren(document.createTextNode(tex));
    }
    return root;
  }

  /**
   * A line of text with **bold**, `code` and $math$ inside it, built from DOM nodes (never innerHTML).
   * @param {string} text
   * @returns {DocumentFragment}
   */
  function inline(text) {
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const match of text.matchAll(/\*\*([^*]+)\*\*|\$([^$]+)\$|`([^`]+)`/g)) {
      const at = match.index ?? 0;
      if (at > last) frag.append(text.slice(last, at));
      if (match[1] !== undefined) frag.append(el('strong', '', match[1]));
      else if (match[2] !== undefined) frag.append(render(match[2]));
      else if (match[3] !== undefined) frag.append(el('code', '', match[3]));
      last = at + match[0].length;
    }
    if (last < text.length) frag.append(text.slice(last));
    return frag;
  }

  Reflect.set(window, 'M3Math', { render, speak, inline });
})();
