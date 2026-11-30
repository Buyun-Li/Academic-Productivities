// Dialogs: settings, Overleaf clone, reviewer-comment import, rewrite, diffs.
import { h, get, post, put, dialog, toast, enc, wordDiff, renderDiff } from './ui.js';

// ---------------- Settings ----------------
export async function openSettings(app, startTab = 'general') {
  const [settings, env, dict, rules] = await Promise.all([
    get('/api/settings'), get('/api/environment').catch(() => ({})), get('/api/dictionary'), get('/api/style-rules'),
  ]);
  let grammarRules = null;
  const changes = {};
  const disabled = new Set(settings.disabledRules || []); // Harper rule names and "LT:" LanguageTool rule ids
  const set = (k, v) => { changes[k] = v; };

  return dialog('Settings', (close) => {
    const tabs = ['general', 'overleaf', 'checker', 'rewrite'];
    const labels = { general: 'General', overleaf: 'Overleaf', checker: 'Writing checker', rewrite: 'Rewrite (AI)' };
    const sections = {};
    const tabBar = h('div.tabs', tabs.map((t) => h('button', { 'data-tab': t, onclick: () => show(t) }, labels[t])));
    const show = (t) => {
      for (const k of tabs) sections[k].classList.toggle('hidden', k !== t);
      tabBar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
      if (t === 'checker' && !grammarRules) loadGrammarRules();
    };
    const status = (ok, yes, no) => h('span', { class: ok ? 'ok' : 'no', style: { color: ok ? 'var(--ok)' : 'var(--warn)' } }, ok ? `✓ ${yes}` : `• ${no}`);

    // General
    const mainSelect = app.project ? h('select', { onchange: (e) => app.setMainFile(e.target.value) },
      app.texFiles().map((f) => h('option', { value: f, selected: f === app.mainFile }, f))) : null;
    sections.general = h('div.stack',
      h('div.card.small', h('div.stack',
        h('b', 'This computer'),
        h('div', status(env.tex, `LaTeX: ${env.tex || ''}`, 'LaTeX not found: install MiKTeX (miktex.org) or set the folder below')),
        h('div', status(env.latexmk, 'latexmk works', 'latexmk unavailable (fine: Folio runs the steps itself)')),
        h('div', status(env.git, `Git: ${env.git || ''}`, 'Git not found: install Git for Windows (git-scm.com) to sync with Overleaf')),
        h('div', status(env.synctex, 'SyncTeX found (PDF ↔ source jumping)', 'SyncTeX not found')))),
      mainSelect ? h('label.field', 'Main file of this project', mainSelect, h('span.hint', 'The file Folio compiles.')) : null,
      h('div.grid2',
        h('label.field', 'LaTeX engine',
          h('select', { onchange: (e) => set('engine', e.target.value) },
            ['pdflatex', 'xelatex', 'lualatex'].map((x) => h('option', { value: x, selected: settings.engine === x }, x)))),
        h('label.field', 'How to compile',
          h('select', { onchange: (e) => set('compileMethod', e.target.value) },
            h('option', { value: 'auto', selected: settings.compileMethod !== 'direct' }, 'Automatic (latexmk if it works)'),
            h('option', { value: 'direct', selected: settings.compileMethod === 'direct' }, 'Run LaTeX + BibTeX directly')))),
      h('label.field', 'TeX programs folder (optional)',
        h('input', { type: 'text', value: settings.texBinDir, placeholder: 'Leave empty if LaTeX already works from a terminal', onchange: (e) => set('texBinDir', e.target.value.trim()) }),
        h('span.hint', 'MiKTeX usually installs to C:\\Users\\<you>\\AppData\\Local\\Programs\\MiKTeX\\miktex\\bin\\x64')),
      h('label.field', 'Projects folder',
        h('input', { type: 'text', value: settings.workspaceDir, onchange: (e) => set('workspaceDir', e.target.value.trim()) }),
        h('span.hint', 'Where Folio keeps your local copies of projects.')),
      h('div.grid2',
        h('label.field', 'Editor font size',
          h('input', { type: 'number', min: 10, max: 28, value: settings.fontSize, onchange: (e) => set('fontSize', Number(e.target.value) || 14) })),
        h('label.check', { style: { marginTop: '22px' } },
          h('input', { type: 'checkbox', checked: settings.vimMode, onchange: (e) => set('vimMode', e.target.checked) }), 'Vim key bindings')),
      h('p.small.muted', { style: { margin: 0 } }, `Settings, your dictionary and style rules are stored in ${settings.appDir}.`));

    // Overleaf
    const tokenInput = h('input', { type: 'password', placeholder: settings.hasOverleafToken ? '•••••••• (saved; paste a new one to replace)' : 'Paste your Overleaf Git token', autocomplete: 'off' });
    sections.overleaf = h('div.stack',
      h('div.note', h('b', 'How syncing works. '),
        'Folio keeps a copy of each Overleaf project on this computer. "Sync" saves your edits, brings in your coauthors\' edits from Overleaf, and sends yours back, using Overleaf\'s Git feature (included with Overleaf premium). Coauthors keep using overleaf.com as usual.'),
      h('label.field', 'Overleaf Git authentication token', tokenInput,
        h('span.hint', 'On overleaf.com: click your account (top right) → Account Settings → Git Integration → "Generate token". Copy it and paste it here. It is stored only on this computer.')),
      settings.hasOverleafToken ? h('button.btn.sm.danger', { style: { alignSelf: 'flex-start' }, onclick: async () => { await put('/api/settings', { overleafToken: '' }); toast('Token removed.'); close(); } }, 'Remove saved token') : null,
      h('div.grid2',
        h('label.field', 'Your name (for sync history)', h('input', { type: 'text', value: settings.gitUserName, onchange: (e) => set('gitUserName', e.target.value.trim()) })),
        h('label.field', 'Your email (for sync history)', h('input', { type: 'text', value: settings.gitUserEmail, onchange: (e) => set('gitUserEmail', e.target.value.trim()) }))));
    tokenInput.addEventListener('change', () => { if (tokenInput.value.trim()) set('overleafToken', tokenInput.value.trim()); });

    // Writing checker
    const dictArea = h('textarea', { rows: 8, value: dict.join('\n') });
    const rulesArea = h('textarea', { rows: 12, value: rules.text, spellcheck: false });
    const rulesError = h('div.note.error.hidden');
    const ruleList = h('div.rule-list', h('span.muted.small', 'Loading…'));
    async function loadGrammarRules() {
      grammarRules = await get('/api/grammar-rules');
      ruleList.textContent = '';
      for (const r of grammarRules) {
        ruleList.append(h('label.check', { title: r.description.replace(/<[^>]+>/g, '') },
          h('input', { type: 'checkbox', checked: r.enabled, onchange: (e) => { if (e.target.checked) disabled.delete(r.name); else disabled.add(r.name); set('disabledRules', [...disabled]); } }),
          r.name.replace(/([a-z])([A-Z])/g, '$1 $2')));
      }
    }
    // LanguageTool: install / status / options
    const ltBox = h('div.card.small.stack');
    const ltOff = [...disabled].filter((r) => r.startsWith('LT:'));
    const ltOffList = ltOff.length ? h('div.field', h('b.small', 'LanguageTool checks you turned off'), h('div.rule-list', ltOff.map((r) => h('label.check',
      h('input', { type: 'checkbox', checked: false, onchange: (e) => { if (e.target.checked) disabled.delete(r); else disabled.add(r); set('disabledRules', [...disabled]); } }),
      r.slice(3).replace(/_/g, ' ').toLowerCase())))) : null;
    async function renderLT() {
      if (!document.body.contains(ltBox) && ltBox.dataset.drawn) return; // dialog closed
      ltBox.dataset.drawn = '1';
      let st;
      try { st = await get('/api/languagetool'); } catch { return; }
      const pct = st.progress?.total ? Math.round((st.progress.received / st.progress.total) * 100) : null;
      const rows = [h('b', 'LanguageTool (stronger grammar and style)')];
      if (st.phase === 'installing') {
        rows.push(h('div.row', h('span.spinner'), st.message || 'Installing…'),
          h('div.progress', h('div', { style: { width: `${pct ?? 5}%` } })),
          st.progress ? h('span.muted', `${(st.progress.received / 1e6).toFixed(0)} of ${st.progress.total ? (st.progress.total / 1e6).toFixed(0) : '?'} MB. You can keep working; Folio finishes this in the background.`) : null);
      } else if (st.phase === 'starting') {
        rows.push(h('div.row', h('span.spinner'), 'Starting LanguageTool (a few seconds)…'));
      } else if (st.phase === 'running') {
        rows.push(status(true, `LanguageTool ${st.version || ''} is running on this computer.`, ''));
      } else if (st.installed && !st.enabled) {
        rows.push(h('span.muted', 'Installed, but turned off.'));
      } else if (!st.installed) {
        rows.push(
          h('span', 'Catches many errors the basic checker misses, such as "The results is", "It\'s performance" or "This are". It runs on this computer like everything else: nothing is sent anywhere.'),
          h('span.muted', 'One-time download of about 300 MB (LanguageTool, plus Java if your computer does not have it). Installed into Folio\'s own folder; nothing else on your PC changes.'),
          h('button.btn.primary.sm', { style: { alignSelf: 'flex-start' }, onclick: async () => { await post('/api/languagetool/install'); renderLT(); } }, 'Install LanguageTool'));
      }
      if (st.phase === 'error') rows.push(h('div.note.error', st.message), st.installed ? null : h('button.btn.sm', { style: { alignSelf: 'flex-start' }, onclick: async () => { await post('/api/languagetool/install'); renderLT(); } }, 'Try again'));
      ltBox.replaceChildren(...rows.filter(Boolean));
      if (['installing', 'starting'].includes(st.phase)) setTimeout(renderLT, 1000);
    }
    renderLT();

    // Vale: install / packages / rules
    const valeBox = h('div.card.small.stack');
    const valeRules = { ...(settings.valeRules || {}) };
    const valePkgs = new Set(settings.valePackages || []);
    const valeRuleList = h('div.rule-list', { style: { maxHeight: '260px' } }, h('span.muted.small', 'Loading…'));
    const valeFilter = h('input', { type: 'text', placeholder: 'Filter rules, e.g. passive, cliché, hedge', oninput: () => drawValeRules() });
    let allValeRules = null;
    function drawValeRules() {
      if (!allValeRules) return;
      const q = valeFilter.value.trim().toLowerCase();
      const groups = { proselint: 'proselint (usage advice)', 'write-good': 'write-good (wordiness)', 'ai-tells': 'ai-tells (AI-style phrasing)' };
      valeRuleList.replaceChildren(...Object.entries(groups).flatMap(([pkg, title]) => {
        const rules = allValeRules.filter((r) => r.package === pkg && (!q || `${r.name} ${r.message}`.toLowerCase().includes(q)));
        if (!rules.length) return [];
        return [h('div.section-title', title), ...rules.map((r) => h('label.check', { title: r.message },
          h('input', { type: 'checkbox', checked: r.enabled, onchange: (e) => { r.enabled = e.target.checked; valeRules[r.name] = e.target.checked; set('valeRules', valeRules); } }),
          h('span', r.name.split('.')[1].replace(/([a-z])([A-Z])/g, '$1 $2'), h('span.muted', ` — ${r.message.slice(0, 80)}`))))];
      }));
    }
    async function renderVale() {
      if (!document.body.contains(valeBox) && valeBox.dataset.drawn) return;
      valeBox.dataset.drawn = '1';
      let st;
      try { st = await get('/api/vale'); } catch { return; }
      const rows = [h('b', 'Vale (style rules: clichés, wordiness, redundancy, AI-style phrasing)')];
      if (st.phase === 'installing') {
        const pct = st.progress?.total ? Math.round((st.progress.received / st.progress.total) * 100) : null;
        rows.push(h('div.row', h('span.spinner'), st.message || 'Installing…'), h('div.progress', h('div', { style: { width: `${pct ?? 5}%` } })));
      } else if (st.installed) {
        rows.push(status(true, `Vale ${st.version || ''} is ready, with the proselint, write-good and ai-tells rule packages.`, ''));
      } else {
        rows.push(
          h('span', 'Adds hundreds of style checks from well-known style guides: clichés ("at the end of the day"), redundancy, misused words, "et. al" → "et al.", and phrasing typical of AI-generated text. It also checks rewrite suggestions for AI-sounding words.'),
          h('span.muted', 'One small download (about 15 MB) from Vale\'s official GitHub page. Runs on this computer only.'),
          h('button.btn.primary.sm', { style: { alignSelf: 'flex-start' }, onclick: async () => { await post('/api/vale/install'); renderVale(); } }, 'Install Vale'));
      }
      if (st.phase === 'error') rows.push(h('div.note.error', st.message));
      valeBox.replaceChildren(...rows);
      if (st.phase === 'installing') setTimeout(renderVale, 1000);
    }
    renderVale();
    get('/api/vale/rules').then((r) => { allValeRules = r; drawValeRules(); }).catch(() => {});
    const valeOptions = h('div.stack',
      h('div.grid2',
        h('label.check', h('input', { type: 'checkbox', checked: settings.valeEnabled, onchange: (e) => set('valeEnabled', e.target.checked) }), 'Use Vale when installed'),
        h('label.check', { title: 'Rewrite suggestions are always checked for AI-style phrasing. This also checks your own text.' },
          h('input', { type: 'checkbox', checked: settings.valeAiTellsInDocument, onchange: (e) => set('valeAiTellsInDocument', e.target.checked) }), 'Also flag AI-style phrasing in my text')),
      h('div.row', { style: { gap: '16px' } }, h('span.small', 'Rule packages:'),
        ...['proselint', 'write-good'].map((pkg) => h('label.check', h('input', { type: 'checkbox', checked: valePkgs.has(pkg), onchange: (e) => { if (e.target.checked) valePkgs.add(pkg); else valePkgs.delete(pkg); set('valePackages', [...valePkgs]); } }), pkg))),
      h('details', h('summary.small', { style: { cursor: 'pointer' } }, 'Choose individual Vale rules (passive voice, adverbs and a few others start turned off)'),
        h('div.stack', { style: { marginTop: '8px' } }, valeFilter, valeRuleList)));

    sections.checker = h('div.stack',
      h('div.note', 'Everything is checked on this computer; nothing is sent anywhere. Spelling and basic grammar come from Harper; LanguageTool (below) adds stronger grammar and style checks. Red = spelling, blue = grammar, purple dotted = style.'),
      ltBox,
      h('div.grid2',
        h('label.check', h('input', { type: 'checkbox', checked: settings.languageToolEnabled, onchange: (e) => set('languageToolEnabled', e.target.checked) }), 'Use LanguageTool when installed'),
        h('label.check', { title: 'Adds suggestions about wordiness, redundancy and tone. Turn off if it is too chatty.' },
          h('input', { type: 'checkbox', checked: settings.languageToolPicky, onchange: (e) => set('languageToolPicky', e.target.checked) }), 'Extra style suggestions (picky mode)')),
      ltOffList,
      valeBox,
      valeOptions,
      h('div.grid2',
        h('label.check', h('input', { type: 'checkbox', checked: settings.checkerEnabled, onchange: (e) => set('checkerEnabled', e.target.checked) }), 'Check my writing as I type'),
        h('label.field', 'English variety',
          h('select', { onchange: (e) => set('dialect', e.target.value) },
            ['American', 'British', 'Canadian', 'Australian', 'Indian'].map((d) => h('option', { value: d, selected: settings.dialect === d }, d))))),
      h('label.field', 'Personal dictionary', dictArea, h('span.hint', 'One word per line. These are never marked as misspelled. Tip: use "Add to dictionary" on an underlined word.')),
      h('label.field', 'Your style rules', rulesArea,
        h('span.hint', h('span', 'A list of rules. Each has a "pattern" (a ', h('a', { href: 'https://regexone.com', target: '_blank' }, 'regular expression'), '), a "message", and optionally a "replacement". Example: '),
          h('code', '{ "pattern": "\\\\bleverage\\\\b", "flags": "gi", "message": "Prefer \\"use\\".", "replacement": "use" }'))),
      rulesError,
      h('div.field', h('b.small', 'Basic grammar checks (Harper)'), ruleList));

    // Rewrite
    const ollama = env.ollama || {};
    sections.rewrite = h('div.stack',
      h('div.note', 'Select text in the editor and press ', h('kbd', 'Alt'), '+', h('kbd', 'R'), ' (or the Rewrite button) to get a suggested rewrite. Folio uses a language model running on this computer through Ollama, so your text stays private.'),
      h('div.card.small', ollama.running
        ? h('div', status(true, `Ollama is running. Installed models: ${ollama.models.join(', ') || 'none yet'}`))
        : h('div.stack', status(false, '', 'Ollama is not running.'),
          h('ol', { style: { margin: '0', paddingLeft: '18px' } },
            h('li', 'Install Ollama from ', h('a', { href: 'https://ollama.com/download', target: '_blank' }, 'ollama.com/download'), '.'),
            h('li', 'Open PowerShell and run ', h('code', `ollama pull ${settings.ollamaModel}`), ' (a one-time download of a few GB).'),
            h('li', 'Ollama then runs in the background whenever your PC is on.')))),
      h('div.grid2',
        h('label.field', 'Model', h('input', { type: 'text', value: settings.ollamaModel, onchange: (e) => set('ollamaModel', e.target.value.trim()) }),
          h('span.hint', 'llama3.1:8b or qwen2.5:7b run on most laptops; qwen2.5:14b or gemma3:12b write noticeably better with 16 GB+ of memory.')),
        h('label.field', 'Ollama address', h('input', { type: 'text', value: settings.ollamaUrl, onchange: (e) => set('ollamaUrl', e.target.value.trim()) }))));

    const save = async () => {
      try {
        if (Object.keys(changes).length) await put('/api/settings', changes);
        if (dictArea.value.split('\n').map((s) => s.trim()).filter(Boolean).join('\n') !== dict.join('\n')) {
          await put('/api/dictionary', { words: dictArea.value.split('\n') });
        }
        if (rulesArea.value !== rules.text) await put('/api/style-rules', { text: rulesArea.value });
        close(true);
        await app.reloadSettings();
        toast('Settings saved.', 'ok');
      } catch (e) {
        rulesError.textContent = e.message;
        rulesError.classList.remove('hidden');
        show('checker');
      }
    };
    setTimeout(() => show(startTab), 0);
    return {
      body: [tabBar, ...tabs.map((t) => sections[t])],
      footer: [h('button.btn', { onclick: () => close() }, 'Cancel'), h('button.btn.primary', { onclick: save }, 'Save')],
    };
  }, { wide: true });
}

// ---------------- Open from Overleaf ----------------
export function openCloneDialog(app, hasToken) {
  return dialog('Open a project from Overleaf', (close) => {
    const url = h('input', { type: 'text', placeholder: 'https://www.overleaf.com/project/…' });
    const name = h('input', { type: 'text', placeholder: 'e.g. jmlr-2026-revision' });
    const token = h('input', { type: 'password', placeholder: 'Paste your Overleaf Git token', autocomplete: 'off' });
    const error = h('div.note.error.hidden');
    const go = h('button.btn.primary', 'Download project');
    go.onclick = async () => {
      error.classList.add('hidden');
      go.disabled = true;
      go.textContent = 'Downloading…';
      try {
        if (!hasToken && token.value.trim()) await put('/api/settings', { overleafToken: token.value.trim() });
        const r = await post('/api/projects/clone', { url: url.value, name: name.value });
        close(r.name);
      } catch (e) {
        error.textContent = e.message;
        error.classList.remove('hidden');
        go.disabled = false;
        go.textContent = 'Download project';
      }
    };
    return {
      body: [
        h('label.field', 'Overleaf project address', url, h('span.hint', 'Open the project on overleaf.com and copy the address from the browser bar.')),
        h('label.field', 'Folder name on this computer (optional)', name),
        hasToken ? null : h('label.field', 'Overleaf Git token (one-time setup)', token,
          h('span.hint', 'On overleaf.com: Account Settings → Git Integration → Generate token. Saved on this computer for next time.')),
        error,
      ],
      footer: [h('button.btn', { onclick: () => close() }, 'Cancel'), go],
    };
  });
}

// ---------------- Import reviewer comments ----------------
export function openImportComments(app) {
  const reviews = app.reviews;
  const existingTargets = app.texFiles().map((f) => ({ project: app.project, file: f }));
  const current = reviews?.response;
  return dialog('Add reviewer comments to the response letter', (close) => {
    const reviewer = h('input', { type: 'text', value: suggestReviewer(reviews), style: { width: '110px' } });
    const raw = h('textarea', { rows: 9, placeholder: 'Paste the reviewer\'s comments here (from the decision email or the journal website).', style: { fontFamily: 'var(--sans)' } });
    const list = h('div.stack');
    const target = h('select',
      current ? h('option', { value: `${current.project}\u0001${current.file}` }, `${current.file}${current.project !== app.project ? ` (in ${current.project})` : ''}`) : null,
      existingTargets.filter((t) => !current || t.file !== current.file || t.project !== current.project)
        .map((t) => h('option', { value: `${t.project}\u0001${t.file}` }, t.file)),
      h('option', { value: 'new', selected: !current }, 'New file: response.tex'));
    let items = [];
    const renderList = () => {
      list.textContent = '';
      const prefix = /\d$/.test(reviewer.value) ? `${reviewer.value}.` : reviewer.value;
      items.forEach((item, k) => {
        const ta = h('textarea', { rows: 2, value: item.text, oninput: (e) => { item.text = e.target.value; } });
        const num = h('input', { type: 'number', min: 0, value: item.n, title: 'Comment number', style: { width: '58px', padding: '4px 6px' }, onchange: (e) => { item.n = Math.max(0, Number(e.target.value) || 0); renderList(); } });
        list.append(h('div.split-item',
          h('div.stack', { style: { gap: '4px', alignItems: 'center' } }, h('span.rv-id', `${prefix}${item.n}`), num), ta,
          h('div.stack', { style: { gap: '2px' } },
            k > 0 ? h('button.btn.sm.ghost', { title: 'Merge with the previous comment', onclick: () => { items[k - 1].text += ` ${item.text}`; items.splice(k, 1); renderList(); } }, '⤒') : null,
            h('button.btn.sm.ghost', { title: 'Remove', onclick: () => { items.splice(k, 1); renderList(); } }, '✕'))));
      });
      const ids = items.map((i) => i.n);
      const dup = ids.find((n, i) => ids.indexOf(n) !== i);
      add.disabled = !items.length || dup !== undefined;
      if (dup !== undefined) list.append(h('div.note.warn.small', `Two comments are numbered ${dup}. Give each a different number.`));
      add.textContent = items.length ? `Add ${items.length} comment${items.length === 1 ? '' : 's'}` : 'Add comments';
    };
    reviewer.addEventListener('input', renderList);
    const split = h('button.btn', { onclick: async () => { items = (await post('/api/reviews/split', { text: raw.value })).comments; renderList(); } }, 'Split into comments');
    const add = h('button.btn.primary', { disabled: true }, 'Add comments');
    add.onclick = async () => {
      let t;
      if (target.value === 'new') t = { project: app.project, file: 'response.tex' };
      else { const [project, file] = target.value.split('\u0001'); t = { project, file }; }
      try {
        const r = await post(`/api/projects/${enc(app.project)}/reviews/add`, { reviewer: reviewer.value, comments: items, target: t });
        close(r);
      } catch (e) { toast(e.message, 'error'); }
    };
    return {
      body: [
        h('div.note.small', 'Folio splits the text into numbered comments and adds each one to your response letter with a tag like ', h('code', '%@R1.3'),
          '. Put the same tag in the manuscript where you made the change (Reviews panel → "Tag here") and the two are linked: Ctrl+click a tag to jump between them.'),
        h('div.row', h('label.field', { style: { flex: 'none' } }, 'Reviewer', reviewer), h('label.field.grow', 'Response letter', target)),
        raw, h('div.row', split, h('span.small.muted', 'Check the split below; you can edit, merge or remove comments.')), list,
      ],
      footer: [h('button.btn', { onclick: () => close() }, 'Cancel'), add],
    };
  }, { wide: true });
}

function suggestReviewer(reviews) {
  if (!reviews?.comments?.length) return 'R1';
  const nums = reviews.comments.map((c) => Number((c.id.match(/^R(\d+)/) || [])[1] || 0));
  return `R${Math.max(0, ...nums) + 1}`;
}

// ---------------- Rewrite ----------------
export async function openRewrite(app) {
  const sel = app.editor.selection();
  if (!sel.text.trim()) { toast('Select the text you want to rewrite first.'); return; }
  const labels = await get('/api/rewrite/modes').catch(() => ({}));
  const key = app.editor.file;
  const project = key && key.includes('::') ? key.split('::')[0] : app.project;
  const docText = app.editor.text(key) || '';
  const CONTEXT_NAMES = { title: 'title', abstract: 'abstract', section: 'section heading', before: 'text before', after: 'text after' };

  await dialog('Rewrite selection', (close) => {
    const status = h('div');
    const custom = h('input', { type: 'text', placeholder: 'Optional extra instruction, e.g. "two sentences at most" (press Enter to use it alone)', onkeydown: (e) => { if (e.key === 'Enter') run('custom'); } });
    let last = null; // { mode, result }
    const accept = h('button.btn.primary', { disabled: true }, 'Replace selection');
    const another = h('button.btn', { disabled: true, title: 'Ask for a different wording of the same kind', onclick: () => run(last.mode, { another: true }) }, 'Try another version');
    const copy = h('button.btn', { disabled: true, onclick: () => { navigator.clipboard?.writeText(last.result.suggestion); toast('Copied.'); } }, 'Copy');
    const buttons = Object.entries(labels).map(([m, label]) => h('button.btn.sm', { 'data-mode': m, onclick: () => run(m) }, label));

    let timer;
    async function run(mode, extra = {}) {
      if (mode === 'custom' && !custom.value.trim()) { custom.focus(); return; }
      buttons.forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
      const started = Date.now();
      const tick = h('span', '0 s');
      clearInterval(timer);
      timer = setInterval(() => { tick.textContent = `${Math.round((Date.now() - started) / 1000)} s`; }, 1000);
      status.replaceChildren(h('div.row.muted', h('span.spinner'), 'Rewriting on this computer… ', tick,
        h('span.small', ' (the first run loads the model and can take a minute)')));
      [accept, another, copy].forEach((b) => { b.disabled = true; });
      try {
        const result = await post('/api/rewrite', {
          text: sel.text, mode, instruction: custom.value, docText, from: sel.from, to: sel.to, project, ...extra,
        });
        last = { mode, result };
        showResult(result);
        [accept, another, copy].forEach((b) => { b.disabled = false; });
      } catch (e) {
        status.replaceChildren(h('div.note.warn', e.message));
      } finally {
        clearInterval(timer);
      }
    }

    function showResult(r) {
      // Suggestion with word-level changes, and AI-style phrases marked.
      const checks = [];
      if (r.latexIssues.length) {
        checks.push(h('div.check.bad', h('b', '⚠ LaTeX changed. '), r.latexIssues.join(' · ')));
      } else {
        checks.push(h('div.check.good', '✓ Citations, references, labels and math unchanged.'));
      }
      if (r.aiPhrases.length) {
        const unique = [...new Set(r.aiPhrases.map((p) => p.match.trim()))];
        checks.push(h('div.check.bad', h('b', '⚠ AI-style phrasing added: '),
          unique.map((w) => h('mark.ai', { title: r.aiPhrases.find((p) => p.match.trim() === w).message }, w)).flatMap((x, i) => (i ? [' ', x] : [x]))));
      } else {
        checks.push(h('div.check.good', '✓ No AI-style phrasing added.'));
      }
      const fixable = r.latexIssues.length || r.aiPhrases.length;
      status.replaceChildren(
        h('div.compare',
          h('div', h('h3', 'Your text'), sel.text),
          h('div.wdiff', h('h3', `Suggestion · ${r.model}`), renderDiff(wordDiff(sel.text, r.suggestion)))),
        h('div.checks', ...checks,
          fixable ? h('button.btn.sm', {
            onclick: () => run(last.mode, { avoid: [...new Set(r.aiPhrases.map((p) => p.match.trim()))].slice(0, 20), keep: r.keep }),
          }, 'Try again, fixing these') : null),
        h('div.small.muted', r.context.length
          ? `The model also saw the paper's ${r.context.map((c) => CONTEXT_NAMES[c] || c).join(', ')} (only your selection is rewritten).`
          : 'No surrounding context was found; only the selection was sent to the model.'));
    }

    accept.onclick = () => {
      const text = last.result.suggestion;
      if (app.editor.file !== key || !app.editor.replace(sel.from, sel.to, text, sel.text)) {
        navigator.clipboard?.writeText(text);
        toast('The text changed meanwhile, so the suggestion was copied to the clipboard instead.');
      }
      clearInterval(timer);
      close(true);
    };
    return {
      body: [
        h('div.mode-buttons', buttons),
        custom,
        status.childNodes.length ? status : (status.append(h('p.small.muted', { style: { margin: 0 } }, 'Pick a kind of rewrite. Suggestions are checked for changed LaTeX and for AI-style phrasing before you accept them.')), status),
      ],
      footer: [copy, another, h('button.btn', { onclick: () => { clearInterval(timer); close(); } }, 'Cancel'), accept],
    };
  }, { wide: true });
}

// ---------------- Diff viewer ----------------
export async function openDiff(app, hash, title) {
  const { diff } = await get(`/api/projects/${enc(app.project)}/git/diff${hash ? `?hash=${hash}` : ''}`);
  return dialog(title, (close) => ({
    body: diff.trim() ? renderGitWordDiff(diff) : h('p.muted', 'No changes.'),
    footer: h('button.btn', { onclick: () => close() }, 'Close'),
  }), { wide: true });
}

function renderGitWordDiff(text) {
  const out = h('div.diff');
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git')) { out.append(h('div.file', line.replace(/^diff --git a\/(.*) b\/.*$/, '$1'))); continue; }
    if (/^(index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(line)) continue;
    if (line.startsWith('@@')) { out.append(h('div.hunk', line.replace(/^@@ -(\d+).*?\+(\d+).*@@.*/, '… line $2 …'))); continue; }
    const row = h('div');
    const re = /\[-([\s\S]*?)-\]|\{\+([\s\S]*?)\+\}/g;
    let last = 0;
    let m;
    while ((m = re.exec(line))) {
      row.append(line.slice(last, m.index));
      row.append(m[1] !== undefined ? h('del', m[1]) : h('ins', m[2]));
      last = re.lastIndex;
    }
    row.append(line.slice(last) || '\u200b');
    out.append(row);
  }
  return out;
}
