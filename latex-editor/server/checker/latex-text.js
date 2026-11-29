// Turn a LaTeX source into "prose only" text of exactly the same length.
// Everything that is not prose (commands, math, comments, citation keys, the preamble...)
// is replaced with spaces (newlines are kept), so a position in the masked text is the
// same position in the original file. The `masked` array marks which characters were hidden.

const MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'gather', 'gather*',
  'multline', 'multline*', 'flalign', 'flalign*', 'eqnarray', 'eqnarray*', 'math', 'displaymath',
  'split', 'subequations*',
]);

const SKIP_ENVS = new Set([
  'verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'comment', 'tikzpicture', 'pgfpicture',
  'filecontents', 'filecontents*', 'algorithmic', 'thebibliography', 'axis', 'forest',
]);

// Environments whose \begin takes {spec} arguments that are not prose.
const ENV_SPEC_ARGS = {
  tabular: 1, 'tabular*': 2, tabularx: 2, tabulary: 2, array: 1, longtable: 1, minipage: 1,
  wrapfigure: 2, wraptable: 2, subfigure: 1, multicols: 1, list: 2, thebibliography: 1,
};

// Commands whose arguments are never prose: mask the command and all its arguments.
const NON_PROSE_COMMANDS = new Set([
  'cite', 'citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'citeyearpar', 'citenum',
  'parencite', 'textcite', 'autocite', 'autocites', 'footcite', 'smartcite', 'nocite', 'Cite', 'Citep', 'Citet',
  'ref', 'eqref', 'autoref', 'cref', 'Cref', 'crefrange', 'pageref', 'nameref', 'vref', 'label',
  'url', 'include', 'input', 'includeonly', 'includegraphics', 'includepdf', 'usepackage', 'RequirePackage',
  'documentclass', 'bibliography', 'bibliographystyle', 'addbibresource', 'printbibliography',
  'newcommand', 'renewcommand', 'providecommand', 'DeclareMathOperator', 'newenvironment', 'renewenvironment',
  'def', 'let', 'setlength', 'addtolength', 'setcounter', 'addtocounter', 'vspace', 'hspace', 'vskip', 'hskip',
  'color', 'definecolor', 'pagecolor', 'hypersetup', 'graphicspath', 'pagestyle', 'thispagestyle',
  'numberwithin', 'pagenumbering', 'linespread', 'geometry', 'newgeometry', 'input', 'subfile',
  'lstinputlisting', 'inputminted', 'mintinline', 'verb', 'DeclareGraphicsExtensions', 'bibitem',
  'setstretch', 'fontsize', 'rule', 'raisebox', 'resizebox', 'scalebox', 'newtheorem', 'theoremstyle',
  'crefname', 'Crefname', 'newcolumntype', 'multicolumn', 'multirow', 'cline', 'cmidrule', 'SI', 'si', 'num',
  'qty', 'unit', 'ensuremath', 'hyperref', 'hyperlink', 'hypertarget', 'tikz', 'usetikzlibrary', 'pgfplotsset',
]);

// Commands where only the first argument is non-prose (the rest is prose).
const FIRST_ARG_ONLY = new Set(['href', 'textcolor', 'colorbox', 'fcolorbox', 'hyperref']);

const isLetter = (c) => /[A-Za-z@]/.test(c);

export function maskLatex(src) {
  const n = src.length;
  const masked = new Uint8Array(n);
  const hide = (from, to) => {
    for (let k = Math.max(0, from); k < Math.min(n, to); k++) masked[k] = 1;
  };

  // Only check the document body when there is one.
  let bodyStart = 0;
  let bodyEnd = n;
  const begin = src.match(/^[^%\n]*?\\begin\s*\{document\}/m);
  if (begin) {
    bodyStart = begin.index + begin[0].length;
    hide(0, bodyStart);
  }
  const endIdx = src.search(/\\end\s*\{document\}/);
  if (endIdx >= 0) { bodyEnd = endIdx; hide(endIdx, n); }

  // Find the matching close brace/bracket starting at an opener; returns index after closer.
  const matchGroup = (pos, open, close) => {
    let depth = 0;
    for (let k = pos; k < n; k++) {
      const c = src[k];
      if (c === '\\') { k++; continue; }
      if (c === '%' ) { const e = src.indexOf('\n', k); if (e < 0) return n; k = e; continue; }
      if (c === open) depth++;
      else if (c === close) { depth--; if (depth === 0) return k + 1; }
    }
    return n;
  };
  const skipSpaces = (pos) => { let k = pos; while (k < n && (src[k] === ' ' || src[k] === '\t' || src[k] === '*')) k++; return k; };
  // Skip [optional] and {required} args after a command; returns end index and the arg spans.
  const readArgs = (pos, maxRequired = Infinity) => {
    let k = pos;
    const args = [];
    let required = 0;
    for (;;) {
      const j = skipSpaces(k);
      if (src[j] === '[') { const e = matchGroup(j, '[', ']'); args.push([j, e, 'opt']); k = e; continue; }
      if (src[j] === '{' && required < maxRequired) { const e = matchGroup(j, '{', '}'); args.push([j, e, 'req']); k = e; required++; continue; }
      break;
    }
    return { end: k, args };
  };
  const findEnd = (pos, env) => {
    const re = new RegExp(`\\\\end\\s*\\{${env.replace(/[*]/g, '\\*')}\\}`, 'g');
    re.lastIndex = pos;
    const m = re.exec(src);
    return m ? m.index + m[0].length : n;
  };

  let i = bodyStart;
  while (i < bodyEnd) {
    const c = src[i];
    if (c === '%') {
      const e = src.indexOf('\n', i);
      const stop = e < 0 ? n : e;
      hide(i, stop); i = stop; continue;
    }
    if (c === '$') {
      const dbl = src[i + 1] === '$';
      const closer = dbl ? '$$' : '$';
      let k = i + (dbl ? 2 : 1);
      while (k < n && !(src.startsWith(closer, k) && src[k - 1] !== '\\')) k++;
      const stop = Math.min(n, k + closer.length);
      hide(i, stop); i = stop; continue;
    }
    if (c === '\\') {
      const next = src[i + 1] ?? '';
      if (next === '(' || next === '[') {
        const closer = next === '(' ? '\\)' : '\\]';
        const e = src.indexOf(closer, i + 2);
        const stop = e < 0 ? n : e + 2;
        hide(i, stop); i = stop; continue;
      }
      if (!isLetter(next)) {
        // \\ line break, \, spacing, accents: hide. Escaped specials (\% \& \$ \# \_): keep the character.
        if ('%&$#_{}'.includes(next) && next !== '') { hide(i, i + 1); i += 2; continue; }
        hide(i, i + 2);
        i += 2;
        if (next === '\\') { const { end } = readArgs(i, 0); hide(i, end); i = end; } // \\[2pt]
        continue;
      }
      let k = i + 1;
      while (k < n && isLetter(src[k])) k++;
      const name = src.slice(i + 1, k);
      if (name === 'begin' || name === 'end') {
        const j = skipSpaces(k);
        if (src[j] === '{') {
          const e = matchGroup(j, '{', '}');
          const env = src.slice(j + 1, e - 1).trim();
          if (name === 'begin' && (MATH_ENVS.has(env) || SKIP_ENVS.has(env))) {
            const stop = findEnd(e, env);
            hide(i, stop); i = stop; continue;
          }
          let stop = e;
          if (name === 'begin') {
            const { end } = readArgs(e, ENV_SPEC_ARGS[env] ?? 0);
            stop = end;
          }
          hide(i, stop); i = stop; continue;
        }
      }
      if (NON_PROSE_COMMANDS.has(name)) {
        const { end } = readArgs(k);
        hide(i, end); i = end; continue;
      }
      if (FIRST_ARG_ONLY.has(name)) {
        const { args } = readArgs(k, 1);
        const stop = args.length ? args[args.length - 1][1] : k;
        hide(i, stop); i = stop; continue;
      }
      // Any other command: hide its name (and an optional [arg] right after it); its {text} stays prose.
      hide(i, k);
      i = k;
      continue;
    }
    if ('{}~&#^_'.includes(c)) { hide(i, i + 1); i++; continue; }
    if ((c === '`' && src[i + 1] === '`') || (c === "'" && src[i + 1] === "'")) { hide(i, i + 2); i += 2; continue; }
    i++;
  }

  const out = new Array(n);
  for (let k = 0; k < n; k++) {
    const ch = src[k];
    out[k] = masked[k] && ch !== '\n' && ch !== '\r' ? ' ' : ch;
  }
  return { text: out.join(''), masked };
}

/** True if any character in [from, to) was hidden (non-prose). */
export function touchesMasked(masked, from, to) {
  for (let k = from; k < to; k++) if (masked[k]) return true;
  return false;
}

/** Line number (1-based) for an offset. */
export function lineOf(text, offset) {
  let line = 1;
  for (let k = 0; k < offset && k < text.length; k++) if (text.charCodeAt(k) === 10) line++;
  return line;
}
