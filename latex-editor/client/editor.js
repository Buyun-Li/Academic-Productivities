// The LaTeX editor (CodeMirror 6): syntax highlighting, the writing checker, autocomplete,
// and clickable reviewer tags (%@R1.2).
import { basicSetup } from 'codemirror';
import { EditorView, keymap, Decoration, ViewPlugin, MatchDecorator, hoverTooltip } from '@codemirror/view';
import { EditorState, Compartment, Prec, StateEffect } from '@codemirror/state';
import { StreamLanguage, indentUnit } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { linter } from '@codemirror/lint';
import { autocompletion, snippetCompletion, completeFromList } from '@codemirror/autocomplete';
import { indentWithTab } from '@codemirror/commands';
import { vim } from '@replit/codemirror-vim';
import { post } from './ui.js';

// A reviewer tag: @ID inside a LaTeX comment, e.g. %@R1.2 or "% fixed, see @R1.2".
export const TAG_SOURCE = '(?<=(?:^|[^\\\\])%[^\\n]*?)(?<![\\w.@])@([A-Za-z]{1,4}\\d+(?:[.\\-]\\d+)*[a-z]?)(?![\\w-]|\\.\\w)';

const COMMANDS = [
  'section', 'subsection', 'subsubsection', 'paragraph', 'chapter', 'part', 'textbf', 'textit', 'emph', 'underline',
  'texttt', 'textsc', 'textsf', 'mathbf', 'mathrm', 'mathcal', 'mathbb', 'mathsf', 'boldsymbol', 'operatorname',
  'frac', 'dfrac', 'tfrac', 'sqrt', 'sum', 'prod', 'int', 'iint', 'oint', 'lim', 'liminf', 'limsup', 'sup', 'inf', 'max', 'min',
  'argmin', 'argmax', 'log', 'exp', 'nabla', 'partial', 'infty', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon',
  'zeta', 'eta', 'theta', 'vartheta', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'rho', 'sigma', 'tau', 'phi', 'varphi',
  'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda', 'Sigma', 'Phi', 'Psi', 'Omega', 'leq', 'geq', 'neq', 'approx',
  'equiv', 'sim', 'propto', 'in', 'notin', 'subset', 'subseteq', 'cup', 'cap', 'setminus', 'times', 'cdot', 'cdots', 'ldots',
  'vdots', 'ddots', 'to', 'rightarrow', 'Rightarrow', 'Leftrightarrow', 'mapsto', 'forall', 'exists', 'langle', 'rangle',
  'left', 'right', 'big', 'Big', 'bigg', 'norm', 'abs', 'hat', 'bar', 'tilde', 'widetilde', 'widehat', 'overline', 'dot',
  'mathbb', 'top', 'quad', 'qquad', 'text', 'label', 'ref', 'eqref', 'cref', 'Cref', 'autoref', 'pageref', 'cite', 'citep',
  'citet', 'footnote', 'item', 'includegraphics', 'caption', 'centering', 'input', 'include', 'usepackage', 'newcommand',
  'renewcommand', 'url', 'href', 'hline', 'toprule', 'midrule', 'bottomrule', 'multicolumn', 'vspace', 'hspace', 'noindent',
  'newpage', 'clearpage', 'maketitle', 'tableofcontents', 'bibliography', 'bibliographystyle', 'printbibliography',
  'appendix', 'title', 'author', 'date', 'thanks', 'today', 'textcolor', 'todo', 'mathop', 'limits', 'displaystyle',
];
const ENVIRONMENTS = [
  'equation', 'equation*', 'align', 'align*', 'gather', 'multline', 'split', 'cases', 'figure', 'figure*', 'table', 'table*',
  'tabular', 'itemize', 'enumerate', 'description', 'theorem', 'lemma', 'proposition', 'corollary', 'definition', 'remark',
  'assumption', 'example', 'proof', 'abstract', 'center', 'minipage', 'algorithm', 'algorithmic', 'pmatrix', 'bmatrix',
  'matrix', 'array', 'quote', 'verbatim', 'subfigure', 'frame', 'columns',
];

/**
 * hooks: {
 *   onChange(file), onSave(), onCompile(), onForwardSearch(), onRewrite(),
 *   onTagClick(id, file), tagInfo(id) -> {preview, ...} | null, getKeys() -> {labels, cites, tags},
 *   onDiagnostics(file, list), addWord(word), disableRule(rule)
 * }
 */
const recheckEffect = StateEffect.define();

export function createEditor(parent, hooks) {
  const vimMode = new Compartment();
  const fontSize = new Compartment();
  const states = new Map(); // file -> EditorState (keeps undo history per file)
  let currentFile = null;
  let view;

  // ----- Writing checker -----
  const checker = linter(async (v) => {
    const file = currentFile;
    const text = v.state.doc.toString();
    let results = [];
    try { results = await post('/api/check', { text }); } catch { return []; }
    if (v.state.doc.toString() !== text) return []; // edited while checking; a new check is coming
    const diagnostics = results.map((d) => {
      const actions = d.suggestions.slice(0, 4).map((s) => ({
        name: s.label.length > 30 ? `${s.label.slice(0, 28)}…` : (s.label || '(remove)'),
        apply: (vw) => vw.dispatch({ changes: { from: s.from, to: s.to, insert: s.insert } }),
      }));
      if (d.source === 'spelling' && d.word) {
        actions.push({ name: 'Add to dictionary', markClass: 'secondary', apply: () => hooks.addWord(d.word) });
      }
      // Any built-in check can be turned off (your own style rules are edited in Settings instead).
      if (d.source !== 'spelling' && d.rule && !d.rule.startsWith('style:')) {
        actions.push({ name: 'Turn off this check', markClass: 'secondary', apply: () => hooks.disableRule(d.rule) });
      }
      return {
        from: d.from, to: d.to, severity: d.severity, message: d.message,
        source: d.engine || (d.source === 'style' ? 'your style rules' : d.source), actions,
      };
    });
    hooks.onDiagnostics?.(file, results);
    return diagnostics;
  }, { delay: 700, needsRefresh: (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(recheckEffect))) });

  // ----- Reviewer tags: highlight, hover, Ctrl+click -----
  const tagMatcher = new MatchDecorator({
    regexp: new RegExp(TAG_SOURCE, 'g'),
    decoration: (m) => Decoration.mark({ class: 'cm-review-tag', attributes: { 'data-tag': m[1], title: `Reviewer comment ${m[1]} (Ctrl+click to jump)` } }),
  });
  const tagHighlighter = ViewPlugin.fromClass(class {
    constructor(v) { this.decorations = tagMatcher.createDeco(v); }
    update(u) { this.decorations = tagMatcher.updateDeco(u, this.decorations); }
  }, { decorations: (v) => v.decorations });

  const tagTooltip = hoverTooltip((v, pos) => {
    const line = v.state.doc.lineAt(pos);
    const re = new RegExp(TAG_SOURCE, 'g');
    let m;
    while ((m = re.exec(line.text))) {
      const from = line.from + m.index;
      const to = from + m[0].length;
      if (pos >= from && pos <= to) {
        const info = hooks.tagInfo?.(m[1], currentFile);
        return {
          pos: from, end: to, above: true,
          create: () => {
            const dom = document.createElement('div');
            dom.className = 'cm-tag-tip';
            const title = document.createElement('b');
            title.textContent = `Comment ${m[1]}`;
            const body = document.createElement('div');
            body.textContent = info?.text || 'Not found in the response letter.';
            const hint = document.createElement('div');
            hint.className = 'muted';
            hint.textContent = info?.hint || 'Ctrl+click the tag to jump.';
            dom.append(title, body, hint);
            return { dom };
          },
        };
      }
    }
    return null;
  });

  const tagClicks = EditorView.domEventHandlers({
    mousedown(e) {
      if (!(e.ctrlKey || e.metaKey)) return false;
      const el = e.target.closest?.('.cm-review-tag');
      if (!el) return false;
      e.preventDefault();
      hooks.onTagClick?.(el.dataset.tag, currentFile);
      return true;
    },
  });

  // ----- Autocomplete -----
  const cmdOptions = COMMANDS.map((c) => ({ label: `\\${c}`, type: 'keyword' }));
  const envOptions = ENVIRONMENTS.map((env) => snippetCompletion(`\\begin{${env}}\n\t\${}\n\\end{${env}}`, { label: `\\begin{${env}}`, type: 'class' }));
  function latexCompletions(ctx) {
    const keys = hooks.getKeys?.() || { labels: [], cites: [], tags: [] };
    const before = ctx.state.sliceDoc(Math.max(0, ctx.pos - 200), ctx.pos);
    let m = before.match(/\\(?:[cC]ref|ref|eqref|autoref|pageref|vref|nameref)\{([^}]*)$/);
    if (m) {
      const word = m[1].split(',').pop();
      return { from: ctx.pos - word.length, options: keys.labels.map((l) => ({ label: l.key, detail: l.file, type: 'variable' })), validFor: /^[^},]*$/ };
    }
    m = before.match(/\\(?:cite\w*|[pP]arencite|[tT]extcite|autocite|nocite|footcite)\*?(?:\[[^\]]*\]){0,2}\{([^}]*)$/);
    if (m) {
      const word = m[1].split(',').pop().trimStart();
      return { from: ctx.pos - word.length, options: keys.cites.map((c) => ({ label: c.key, info: c.info, detail: c.info?.slice(0, 40), type: 'text' })), validFor: /^[^},\s]*$/ };
    }
    m = before.match(/\\begin\{([^}]*)$/);
    if (m) return { from: ctx.pos - m[1].length - 7, options: envOptions };
    m = before.match(/%\s*@(\w[\w.\-]*)?$/);
    if (m && keys.tags.length) {
      const word = m[1] || '';
      return { from: ctx.pos - word.length, options: keys.tags.map((t) => ({ label: t.id, info: t.preview, type: 'constant' })) };
    }
    m = before.match(/\\[A-Za-z]*$/);
    if (m && (m[0].length > 1 || ctx.explicit)) return completeFromList(cmdOptions)(ctx);
    return null;
  }

  const keys = Prec.high(keymap.of([
    { key: 'Mod-s', preventDefault: true, run: () => { hooks.onSave?.(); return true; } },
    { key: 'Mod-Enter', preventDefault: true, run: () => { hooks.onCompile?.(); return true; } },
    { key: 'Alt-j', preventDefault: true, run: () => { hooks.onForwardSearch?.(); return true; } },
    { key: 'Alt-r', preventDefault: true, run: () => { hooks.onRewrite?.(); return true; } },
    { key: 'Mod-b', run: (v) => wrapSelection(v, '\\textbf{', '}') },
    { key: 'Mod-i', run: (v) => wrapSelection(v, '\\emph{', '}') },
    { key: 'Mod-/', run: toggleComment },
    indentWithTab,
  ]));

  const fontTheme = (px) => EditorView.theme({ '&': { fontSize: `${px}px` } });

  const extensions = () => [
    vimMode.of([]),
    basicSetup,
    StreamLanguage.define(stex),
    indentUnit.of('  '),
    EditorView.lineWrapping,
    fontSize.of(fontTheme(14)),
    keys,
    checker,
    tagHighlighter,
    tagTooltip,
    tagClicks,
    autocompletion({ override: [latexCompletions], activateOnTyping: true, icons: false }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && currentFile) hooks.onChange?.(currentFile);
    }),
  ];

  let settings = { vimMode: false, fontSize: 14 };
  const configure = (state) => state.update({
    effects: [
      vimMode.reconfigure(settings.vimMode ? vim() : []),
      fontSize.reconfigure(fontTheme(settings.fontSize || 14)),
    ],
  }).state;

  view = new EditorView({ parent, state: EditorState.create({ doc: '', extensions: extensions() }) });

  return {
    view,
    get file() { return currentFile; },
    has: (file) => states.has(file),
    open(file, content) {
      if (currentFile && states.has(currentFile)) states.set(currentFile, view.state);
      if (!states.has(file)) states.set(file, configure(EditorState.create({ doc: content, extensions: extensions() })));
      currentFile = file;
      view.setState(configure(states.get(file)));
      view.focus();
    },
    close(file) {
      states.delete(file);
      if (currentFile === file) currentFile = null;
    },
    rename(from, to) {
      if (states.has(from)) { states.set(to, states.get(from)); states.delete(from); }
      if (currentFile === from) currentFile = to;
    },
    text(file) {
      if (file === currentFile) return view.state.doc.toString();
      return states.get(file)?.doc.toString();
    },
    /** Replace a file's content (e.g. after a sync) keeping it undoable. */
    replaceContent(file, content) {
      if (file === currentFile) {
        if (view.state.doc.toString() !== content) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } });
      } else if (states.has(file)) {
        const st = states.get(file);
        states.set(file, st.update({ changes: { from: 0, to: st.doc.length, insert: content } }).state);
      }
    },
    goTo(line, column = 0, select = false) {
      const doc = view.state.doc;
      const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
      const pos = Math.min(l.from + column, l.to);
      view.dispatch({
        selection: select ? { anchor: l.from, head: l.to } : { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: 'center' }),
      });
      view.focus();
    },
    cursorLine() {
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      return { line: line.number, column: head - line.from + 1 };
    },
    selection() {
      const { from, to } = view.state.selection.main;
      return { from, to, text: view.state.sliceDoc(from, to) };
    },
    replace(from, to, insert, expected) {
      if (expected !== undefined && view.state.sliceDoc(from, to) !== expected) return false;
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from, head: from + insert.length } });
      view.focus();
      return true;
    },
    /** Add a %@tag at the end of the cursor's line (keeps the line's text intact). */
    insertTag(id) {
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      const re = new RegExp(TAG_SOURCE, 'g');
      let m;
      while ((m = re.exec(line.text))) if (m[1] === id) return false;
      const hasComment = /(^|[^\\])%/.test(line.text);
      const insert = hasComment ? ` @${id}` : `${line.text.trim() ? ' ' : ''}%@${id}`;
      view.dispatch({ changes: { from: line.to, insert } });
      view.focus();
      return true;
    },
    setSettings(next) {
      settings = { ...settings, ...next };
      view.dispatch({ effects: [vimMode.reconfigure(settings.vimMode ? vim() : []), fontSize.reconfigure(fontTheme(settings.fontSize || 14))] });
      for (const [f, st] of states) if (f !== currentFile) states.set(f, configure(st));
    },
    recheck() { view.dispatch({ effects: recheckEffect.of(null) }); },
    focus() { view.focus(); },
  };
}

function wrapSelection(view, before, after) {
  const changes = view.state.changeByRange((range) => ({
    changes: [{ from: range.from, insert: before }, { from: range.to, insert: after }],
    range: range.empty
      ? { anchor: range.from + before.length } : { anchor: range.from + before.length, head: range.to + before.length },
  }));
  view.dispatch(view.state.update(changes, { scrollIntoView: true }));
  return true;
}

function toggleComment(view) {
  const { state } = view;
  const lines = new Set();
  for (const r of state.selection.ranges) {
    for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) lines.add(l);
  }
  const ls = [...lines].map((n) => state.doc.line(n));
  const allCommented = ls.every((l) => /^\s*%/.test(l.text) || !l.text.trim());
  const changes = ls.filter((l) => l.text.trim()).map((l) => {
    if (allCommented) {
      const m = l.text.match(/^(\s*)% ?/);
      return { from: l.from + m[1].length, to: l.from + m[0].length, insert: '' };
    }
    return { from: l.from, insert: '% ' };
  });
  view.dispatch({ changes });
  return true;
}
