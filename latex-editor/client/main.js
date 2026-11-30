// Folio: the app shell (projects screen + editor workspace).
import { h, get, post, put, del, enc, toast, prompt, confirm, debounce, timeAgo } from './ui.js';
import { createEditor } from './editor.js';
import { createPdfViewer } from './pdfviewer.js';
import { openSettings, openCloneDialog, openImportComments, openRewrite, openDiff } from './dialogs.js';

const root = document.getElementById('app');

// Files from another project (e.g. a response letter kept in its own Overleaf project) use "project::path" keys.
const keyOf = (project, path) => (project === app.project ? path : `${project}::${path}`);
const parseKey = (key) => {
  const i = key.indexOf('::');
  return i < 0 ? { project: app.project, path: key } : { project: key.slice(0, i), path: key.slice(i + 2) };
};
const fileUrl = (key) => { const { project, path } = parseKey(key); return `/api/projects/${enc(project)}/file?path=${enc(path)}`; };

const app = {
  settings: null,
  project: null,
  tree: [],
  mainFile: null,
  openFiles: [],
  activeFile: null,
  dirty: new Set(),
  savedText: new Map(),
  compileResult: null,
  compiling: false,
  syncing: false,
  gitStatus: null,
  reviews: null,
  keys: { labels: [], cites: [], tags: [] },
  writing: new Map(), // file -> checker results
  sidebarTab: 'files',
  selectedPath: null,
  editor: null,
  pdf: null,
  els: {},

  texFiles() {
    const out = [];
    const walk = (nodes) => nodes.forEach((n) => (n.type === 'dir' ? walk(n.children) : n.name.toLowerCase().endsWith('.tex') && out.push(n.path)));
    walk(this.tree);
    return out;
  },
  async reloadSettings() {
    this.settings = await get('/api/settings');
    this.editor?.setSettings({ vimMode: this.settings.vimMode, fontSize: this.settings.fontSize });
    this.editor?.recheck();
    if (!this.project) renderHome(); else updateCheckerEngine();
  },
  async setMainFile(file) {
    await put(`/api/projects/${enc(this.project)}/meta`, { mainFile: file });
    this.mainFile = file;
    renderSidebar();
    toast(`${file} is now the main file.`);
  },
};
window.folio = app; // handy for debugging from the browser console

// =====================================================================
// Projects screen
// =====================================================================
async function renderHome() {
  app.project = null;
  document.title = 'Folio';
  const [projects, env] = await Promise.all([get('/api/projects'), get('/api/environment').catch(() => ({}))]);
  const s = app.settings;
  const needs = [];
  if (!env.tex) needs.push(['LaTeX', 'Folio could not run LaTeX. If MiKTeX is installed, set its folder in Settings → General.']);
  if (!env.git) needs.push(['Git', 'Install Git for Windows (git-scm.com, default options) so Folio can sync with Overleaf, then restart Folio.']);
  if (!s.hasOverleafToken) needs.push(['Overleaf token', 'Add your Overleaf Git token in Settings → Overleaf (needed to download and sync projects).']);

  const list = projects.length
    ? h('div.project-list', projects.map((p) => h('button.project', { onclick: () => openProject(p.name) },
      h('div.grow', h('div.name', p.name), h('div.small.muted', `Edited ${timeAgo(p.modified)}`)),
      p.isOverleaf ? h('span.pill.overleaf', 'Synced with Overleaf') : h('span.pill', p.isGit ? 'Git' : 'Local only'))))
    : h('div.empty.card', h('p', 'No projects yet.'), h('p', 'Click ', h('b', 'Open from Overleaf'), ' and paste a project\'s address to get started.'));

  root.replaceChildren(h('div.home',
    h('header',
      h('img.logo', { src: '/favicon.svg', alt: '' }),
      h('h1', 'Folio'),
      h('div.actions',
        h('button.btn.primary', { onclick: cloneFlow }, 'Open from Overleaf'),
        h('button.btn', { onclick: newProjectFlow }, 'New project'),
        h('button.btn.icon', { title: 'Settings', onclick: () => openSettings(app) }, '⚙'))),
    needs.length ? h('div.card.setup',
      h('h2', 'Finish setting up'),
      h('ul', needs.map(([what, how]) => h('li', h('span.no', '•'), h('span', h('b', `${what}: `), how)))),
      h('div.row', { style: { marginTop: '10px' } }, h('button.btn.sm', { onclick: () => openSettings(app, s.hasOverleafToken ? 'general' : 'overleaf') }, 'Open settings'))) : null,
    list));
}

async function cloneFlow() {
  const name = await openCloneDialog(app, app.settings.hasOverleafToken);
  if (name) { await app.reloadSettings(); toast('Project downloaded.', 'ok'); openProject(name); }
}

async function newProjectFlow() {
  const name = await prompt('New project', 'Project name', '', { okLabel: 'Create', hint: 'Creates a local project with a main.tex. (To work on an existing Overleaf project, use "Open from Overleaf" instead.)' });
  if (!name) return;
  try { await post('/api/projects', { name }); openProject(name); } catch (e) { toast(e.message, 'error'); }
}

// =====================================================================
// Workspace
// =====================================================================
async function openProject(name) {
  app.project = name;
  app.openFiles = [];
  app.activeFile = null;
  app.dirty.clear();
  app.savedText.clear();
  app.compileResult = null;
  app.writing.clear();
  app.reviews = null;
  allTexFiles = null;
  document.title = `${name} · Folio`;
  buildWorkspace();
  await refreshProject();
  const last = loadPref(`open:${name}`);
  const files = (last && last.length ? last : [app.mainFile]).filter(Boolean);
  for (const f of files) await openFile(f, { quiet: true });
  refreshReviews();
  refreshKeys();
  refreshGitStatus();
  // Show the last PDF straight away if there is one, then compile in the background.
  app.pdfRoot = app.mainFile;
  app.pdf.setLabel(app.mainFile);
  app.pdf.load(`/api/projects/${enc(name)}/pdf?root=${enc(app.mainFile || '')}&t=${Date.now()}`);
  compileNow({ quiet: true });
}

function buildWorkspace() {
  const els = app.els = {};
  els.compileBtn = h('button.btn.primary', { title: 'Compile (Ctrl+S or Ctrl+Enter)', onclick: () => compileNow() }, '▶ Compile');
  els.syncBtn = h('button.btn', { title: 'Save, get coauthors\' changes from Overleaf, and send yours', onclick: syncNow }, '⇅ Sync');
  els.rewriteBtn = h('button.btn', { title: 'Rewrite the selected text (Alt+R)', onclick: () => openRewrite(app) }, '✎ Rewrite');
  els.sidebarBody = h('div.panel-body');
  els.tabs = h('div.tabs');
  els.fileTabs = h('div.file-tabs');
  els.editorHost = h('div#editor');
  els.editorEmpty = h('div.editor-empty', 'Open a file from the list on the left.');
  els.imageView = h('div.image-view.hidden');
  els.pdfPane = h('div.pdf-pane');
  els.status = {
    save: h('span'), compile: h('span'), writing: h('span'), engine: h('span.muted'), cursor: h('span'),
  };
  const sidebar = h('div.sidebar', els.tabs, els.sidebarBody);
  const editorPane = h('div.editor-pane', els.fileTabs, els.editorHost, els.editorEmpty, els.imageView);
  root.replaceChildren(h('div.workspace',
    h('div.topbar',
      h('button.btn.ghost', { title: 'All projects', onclick: leaveProject }, '‹ Projects'),
      h('div.sep'),
      h('span.title', app.project),
      h('div.sep'),
      els.compileBtn, els.syncBtn, els.rewriteBtn,
      h('span.grow'),
      h('button.btn.ghost.icon', { title: 'Keyboard shortcuts', onclick: showShortcuts }, '?'),
      h('button.btn.ghost.icon', { title: 'Settings', onclick: () => openSettings(app) }, '⚙')),
    h('div.main', sidebar, resizer(sidebar, 'left'), editorPane, resizer(els.pdfPane, 'right'), els.pdfPane),
    h('div.statusbar', els.status.save, els.status.compile, els.status.writing, els.status.engine, h('span.grow'), els.status.cursor)));

  const sw = loadPref('sidebarWidth'); if (sw) sidebar.style.width = `${sw}px`;
  const pw = loadPref('pdfWidth'); if (pw) els.pdfPane.style.width = `${pw}px`;

  app.editor = createEditor(els.editorHost, {
    onChange: (file) => markDirty(file),
    onSave: () => compileNow(),
    onCompile: () => compileNow(),
    onForwardSearch: forwardSearch,
    onRewrite: () => openRewrite(app),
    onTagClick: jumpToTag,
    tagInfo,
    getKeys: () => app.keys,
    onDiagnostics: (file, list) => { app.writing.set(file, list); updateWritingStatus(); if (app.sidebarTab === 'issues') renderSidebar(); },
    addWord: async (word) => { await post('/api/dictionary', { word }); toast(`"${word}" added to your dictionary.`, 'ok'); app.editor.recheck(); },
    disableRule: async (rule) => {
      const r = await post('/api/checker/disable-rule', { rule });
      toast(`Turned off "${r.label}". Turn it back on in Settings → Writing checker.`);
      app.editor.recheck();
    },
  });
  app.editor.setSettings({ vimMode: app.settings.vimMode, fontSize: app.settings.fontSize });
  app.editor.view.dom.addEventListener('keyup', updateCursor);
  app.editor.view.dom.addEventListener('mouseup', updateCursor);

  app.pdf = createPdfViewer(els.pdfPane, { onInverseSearch: inverseSearch });
  renderTabs();
  renderSidebar();
  updateEditorVisibility();
  updateCheckerEngine();
}

function leaveProject() {
  saveAll().finally(() => { app.editor = null; renderHome(); });
}

function resizer(target, side) {
  const el = h('div.resizer');
  el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = target.getBoundingClientRect().width;
    el.classList.add('dragging');
    const move = (ev) => {
      const dx = ev.clientX - startX;
      const w = Math.max(160, Math.min(window.innerWidth * 0.7, startW + (side === 'left' ? dx : -dx)));
      target.style.width = `${w}px`;
    };
    const up = () => {
      el.classList.remove('dragging');
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      savePref(side === 'left' ? 'sidebarWidth' : 'pdfWidth', Math.round(target.getBoundingClientRect().width));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  return el;
}

async function refreshProject() {
  const p = await get(`/api/projects/${enc(app.project)}`);
  app.tree = p.tree;
  app.mainFile = p.mainFile;
  if (app.sidebarTab === 'files') renderSidebar();
}

// ---------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------
const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|bmp)$/i;
const TEXT_EXT = /\.(tex|bib|cls|sty|bst|bbx|cbx|txt|md|ltx|def|cfg|csv|tsv|json|ya?ml|tikz|pgf|r|py|m|dat|latexmkrc|gitignore)$|^[^.]+$/i;

async function openFile(key, { line, column, quiet } = {}) {
  const { path } = parseKey(key);
  const name = path.split('/').pop();
  if (IMAGE_EXT.test(name) || /\.pdf$/i.test(name)) {
    const { project } = parseKey(key);
    const url = `/api/projects/${enc(project)}/raw?path=${enc(path)}`;
    if (/\.pdf$/i.test(name)) { window.open(url, '_blank'); return; }
    if (!app.openFiles.includes(key)) app.openFiles.push(key);
    app.activeFile = key;
    app.els.imageView.replaceChildren(h('img', { src: url, alt: name }));
    renderTabs();
    updateEditorVisibility();
    return;
  }
  if (!TEXT_EXT.test(name)) { if (!quiet) toast('Folio can only edit text files (.tex, .bib, …).'); return; }
  try {
    if (!app.editor.has(key)) {
      const r = await get(fileUrl(key));
      app.savedText.set(key, r.content);
      app.editor.open(key, r.content);
    } else {
      app.editor.open(key);
    }
  } catch (e) {
    if (!quiet) toast(e.message, 'error');
    return;
  }
  if (!app.openFiles.includes(key)) app.openFiles.push(key);
  app.activeFile = key;
  app.selectedPath = parseKey(key).project === app.project ? path : app.selectedPath;
  savePref(`open:${app.project}`, app.openFiles.filter((f) => !f.includes('::') && !IMAGE_EXT.test(f)));
  renderTabs();
  updateEditorVisibility();
  if (line) app.editor.goTo(line, column ? column - 1 : 0);
  updateWritingStatus();
  updateCursor();
  if (app.sidebarTab === 'files') renderSidebar();
}

function closeFile(key) {
  const finish = () => {
    app.openFiles = app.openFiles.filter((f) => f !== key);
    app.editor.close(key);
    app.dirty.delete(key);
    if (app.activeFile === key) {
      app.activeFile = null;
      const next = app.openFiles[app.openFiles.length - 1];
      if (next) openFile(next);
    }
    savePref(`open:${app.project}`, app.openFiles.filter((f) => !f.includes('::')));
    renderTabs();
    updateEditorVisibility();
  };
  if (app.dirty.has(key)) saveFile(key).then(finish); else finish();
}

function renderTabs() {
  const { fileTabs } = app.els;
  fileTabs.replaceChildren(...app.openFiles.map((key) => {
    const { project, path } = parseKey(key);
    const label = path.split('/').pop();
    return h(`div.file-tab${key === app.activeFile ? '.active' : ''}`, { title: project === app.project ? path : `${path} (project ${project})`, onclick: () => openFile(key) },
      project !== app.project ? h('span.pill', project) : null,
      label,
      app.dirty.has(key) ? h('span.dot', { title: 'Unsaved' }) : null,
      h('button.x', { title: 'Close', onclick: (e) => { e.stopPropagation(); closeFile(key); } }, '×'));
  }));
}

function updateEditorVisibility() {
  const key = app.activeFile;
  const isImage = key && IMAGE_EXT.test(key);
  app.els.editorHost.classList.toggle('hidden', !key || isImage);
  app.els.imageView.classList.toggle('hidden', !isImage);
  app.els.editorEmpty.classList.toggle('hidden', Boolean(key));
}

// ---------------------------------------------------------------------
// Saving (automatic, like Overleaf)
// ---------------------------------------------------------------------
const autosave = debounce(() => saveAll(), 1200);

function markDirty(key) {
  const text = app.editor.text(key);
  if (text === app.savedText.get(key)) app.dirty.delete(key); else app.dirty.add(key);
  renderTabs();
  setSaveStatus(app.dirty.size ? 'Unsaved changes…' : 'All changes saved');
  autosave();
}

async function saveFile(key) {
  const text = app.editor.text(key);
  if (text === undefined) return;
  try {
    await put(fileUrl(key), { content: text });
    app.savedText.set(key, text);
    if (app.editor.text(key) === text) app.dirty.delete(key);
  } catch (e) {
    toast(`Could not save ${parseKey(key).path}: ${e.message}`, 'error');
    throw e;
  }
}

async function saveAll() {
  autosave.cancel();
  const keys = [...app.dirty];
  if (!keys.length) return;
  setSaveStatus('Saving…');
  await Promise.allSettled(keys.map(saveFile));
  renderTabs();
  setSaveStatus(app.dirty.size ? 'Some changes not saved' : 'All changes saved');
  refreshReviewsSoon();
  refreshKeysSoon();
  refreshGitStatusSoon();
}

function setSaveStatus(text) { if (app.els.status) app.els.status.save.textContent = text; }

// ---------------------------------------------------------------------
// Compile + SyncTeX
// ---------------------------------------------------------------------
async function compileNow({ quiet = false } = {}) {
  if (!app.project || app.compiling) return;
  await saveAll();
  app.compiling = true;
  const btn = app.els.compileBtn;
  btn.disabled = true;
  btn.replaceChildren(h('span.spinner'), ' Compiling…');
  // The first compile of a document can take a while if MiKTeX downloads packages: say so.
  const slow = setTimeout(() => { if (app.compiling) btn.replaceChildren(h('span.spinner'), ' Compiling… (MiKTeX may be installing packages)'); }, 8000);
  // Compile the file you are looking at if it is a complete document; otherwise the main file.
  const active = app.activeFile && !app.activeFile.includes('::') && /\.tex$/i.test(app.activeFile) ? app.activeFile : undefined;
  try {
    const r = await post(`/api/projects/${enc(app.project)}/compile`, { file: active });
    app.compileResult = r;
    const errors = r.issues.filter((i) => i.level === 'error').length;
    const warnings = r.issues.filter((i) => i.level === 'warning').length;
    app.els.status.compile.replaceChildren(
      errors ? h('span.err', `${errors} error${errors === 1 ? '' : 's'}`) : h('span', r.pdf ? `Compiled ${r.target} in ${r.seconds}s` : 'No PDF'),
      warnings ? h('span.warn', ` · ${warnings} warning${warnings === 1 ? '' : 's'}`) : '');
    const firstError = r.issues.find((i) => i.level === 'error');
    const switched = r.target !== app.pdfRoot;
    app.pdfRoot = r.target;
    app.pdf.setLabel(r.target);
    if (r.pdf) {
      await app.pdf.load(`/api/projects/${enc(app.project)}/pdf?root=${enc(r.target)}&t=${r.pdfUpdated}`);
      app.pdf.markStale(null);
    } else if (switched && !r.hasOldPdf) {
      app.pdf.clear(`${r.target} did not compile${firstError ? `: ${firstError.message}` : '.'} See the Issues tab.`);
    } else {
      if (switched) await app.pdf.load(`/api/projects/${enc(app.project)}/pdf?root=${enc(r.target)}&t=${r.pdfUpdated}`);
      app.pdf.markStale(`Compile failed${firstError ? `: ${firstError.message}` : ''}. Showing the previous PDF. See the Issues tab.`);
    }
    if (r.installedPackages?.length) toast(`Installed LaTeX packages: ${r.installedPackages.join(', ')}.`, 'ok', 7000);
    if (errors && !quiet) {
      toast(firstError?.file ? `${errors} LaTeX error${errors === 1 ? '' : 's'}: ${firstError.message} (${firstError.file}${firstError.line ? `:${firstError.line}` : ''})`
        : `${errors} LaTeX error${errors === 1 ? '' : 's'}: ${firstError.message}`, 'error', 10000);
      if (!r.pdf) { app.sidebarTab = 'issues'; }
    }
    renderSidebarTabs();
    if (app.sidebarTab === 'issues') renderSidebar();
  } catch (e) {
    app.els.status.compile.replaceChildren(h('span.err', 'Compile failed'));
    if (!quiet || !/No \.tex/.test(e.message)) toast(e.message, 'error', 9000);
  } finally {
    clearTimeout(slow);
    app.compiling = false;
    btn.disabled = false;
    btn.replaceChildren('▶ Compile');
  }
}

async function forwardSearch() {
  const key = app.activeFile;
  if (!key || key.includes('::')) return;
  const { line, column } = app.editor.cursorLine();
  const r = await get(`/api/projects/${enc(app.project)}/synctex/forward?file=${enc(key)}&line=${line}&column=${column}&root=${enc(app.pdfRoot || '')}`).catch(() => null);
  if (r) app.pdf.showPosition(r.page, r.y, r.h || 12);
  else toast('Could not find this line in the PDF. Compile first; lines in the preamble or comments have no PDF position.');
}

async function inverseSearch(page, x, y) {
  const r = await get(`/api/projects/${enc(app.project)}/synctex/inverse?page=${page}&x=${x.toFixed(1)}&y=${y.toFixed(1)}&root=${enc(app.pdfRoot || '')}`).catch(() => null);
  if (r) await openFile(r.file, { line: r.line });
  else toast('Could not find the source for that spot.');
}

// ---------------------------------------------------------------------
// Overleaf sync
// ---------------------------------------------------------------------
async function syncNow() {
  if (app.syncing) return;
  const status = app.gitStatus;
  if (status && !status.isGit) {
    toast('This project is only on this computer. To sync, open it from Overleaf (Projects → Open from Overleaf).');
    return;
  }
  await saveAll();
  app.syncing = true;
  const btn = app.els.syncBtn;
  btn.disabled = true;
  btn.replaceChildren(h('span.spinner'), ' Syncing…');
  try {
    const r = await post(`/api/projects/${enc(app.project)}/git/sync`);
    if (r.ok) toast(r.message, 'ok');
    else toast(r.message, r.conflicts ? 'error' : 'info', 12000);
    await reloadAfterSync(r);
    if (r.conflicts?.length) await openFile(r.conflicts[0]);
  } catch (e) {
    toast(e.message, 'error', 9000);
  } finally {
    app.syncing = false;
    btn.disabled = false;
    refreshGitStatus();
  }
}

async function reloadAfterSync() {
  await refreshProject();
  for (const key of app.openFiles) {
    if (IMAGE_EXT.test(key) || app.dirty.has(key)) continue;
    try {
      const r = await get(fileUrl(key));
      if (r.content !== app.savedText.get(key)) {
        app.savedText.set(key, r.content);
        app.editor.replaceContent(key, r.content);
        app.dirty.delete(key);
      }
    } catch { /* file was deleted by a coauthor */ }
  }
  renderTabs();
  refreshReviews();
  refreshKeys();
}

async function refreshGitStatus() {
  if (!app.project) return;
  const s = await get(`/api/projects/${enc(app.project)}/git/status`).catch(() => null);
  app.gitStatus = s;
  const btn = app.els.syncBtn;
  if (!btn || app.syncing) return;
  const n = s?.changes?.length || 0;
  btn.replaceChildren('⇅ Sync', n ? h('span.badge', { title: `${n} file(s) changed since the last sync` }, String(n)) : '');
  btn.title = !s?.isGit ? 'This project is not linked to Overleaf'
    : s.merging ? 'Finish resolving conflicts, then sync again'
      : 'Save, get coauthors\' changes from Overleaf, and send yours';
  if (app.sidebarTab === 'history') renderSidebar();
}
const refreshGitStatusSoon = debounce(refreshGitStatus, 800);

// ---------------------------------------------------------------------
// Reviews (reviewer comment ↔ manuscript links)
// ---------------------------------------------------------------------
async function refreshReviews() {
  if (!app.project) return;
  try {
    app.reviews = await get(`/api/projects/${enc(app.project)}/reviews`);
    app.keys.tags = app.reviews.comments.map((c) => ({ id: c.id, preview: c.preview }));
  } catch { app.reviews = null; }
  renderSidebarTabs();
  if (app.sidebarTab === 'reviews') renderSidebar();
}
const refreshReviewsSoon = debounce(refreshReviews, 600);

async function refreshKeys() {
  if (!app.project) return;
  try {
    const k = await get(`/api/projects/${enc(app.project)}/keys`);
    app.keys.labels = k.labels;
    app.keys.cites = k.cites;
  } catch { /* ignore */ }
}
const refreshKeysSoon = debounce(refreshKeys, 1500);

function isResponseKey(key) {
  const r = app.reviews?.response;
  if (!r) return false;
  const { project, path } = parseKey(key);
  return r.project === project && r.file === path;
}

function tagInfo(id, key) {
  const c = app.reviews?.comments.find((x) => x.id === id);
  if (!c) return { text: 'This tag is not in the response letter yet.', hint: app.reviews?.response ? '' : 'Choose a response letter in the Reviews tab.' };
  if (isResponseKey(key)) {
    return {
      text: c.locations.length ? `Linked to ${c.locations.map((l) => `${l.file}:${l.line}`).join(', ')}` : 'Not linked to the manuscript yet.',
      hint: c.locations.length ? 'Ctrl+click to jump to the manuscript.' : 'Go to the changed text in the manuscript and use "Tag here" in the Reviews tab.',
    };
  }
  return { text: c.preview, hint: 'Ctrl+click to open the response letter.' };
}

const tagCycle = new Map();
async function jumpToTag(id, key) {
  if (!app.reviews) await refreshReviews();
  const c = app.reviews?.comments.find((x) => x.id === id);
  if (!c) { toast(`${id} is not in the response letter.`); return; }
  if (isResponseKey(key)) {
    if (!c.locations.length) { toast(`${id} is not linked to the manuscript yet.`); return; }
    const k = ((tagCycle.get(id) ?? -1) + 1) % c.locations.length; // repeated clicks visit each place
    tagCycle.set(id, k);
    const loc = c.locations[k];
    await openFile(keyOf(loc.project, loc.file), { line: loc.line });
    if (c.locations.length > 1) toast(`${id}: place ${k + 1} of ${c.locations.length} (Ctrl+click again for the next one)`);
  } else {
    await openFile(keyOf(c.response.project, c.response.file), { line: c.response.line });
  }
}

// ---------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------
function renderSidebarTabs() {
  const errors = app.compileResult?.issues.filter((i) => i.level === 'error').length || 0;
  const tabs = [['files', 'Files'], ['reviews', 'Reviews'], ['issues', 'Issues', errors], ['history', 'History']];
  app.els.tabs.replaceChildren(...tabs.map(([id, label, count]) => h(`button${app.sidebarTab === id ? '.active' : ''}`,
    { onclick: () => { app.sidebarTab = id; renderSidebar(); if (id === 'reviews') refreshReviews(); if (id === 'history') renderHistory(); } },
    label, count ? h('span.count', String(count)) : null)));
}

function renderSidebar() {
  if (!app.els.sidebarBody) return;
  renderSidebarTabs();
  const body = app.els.sidebarBody;
  if (app.sidebarTab === 'files') body.replaceChildren(...renderFiles());
  else if (app.sidebarTab === 'reviews') body.replaceChildren(...renderReviews());
  else if (app.sidebarTab === 'issues') body.replaceChildren(...renderIssues());
  else if (app.sidebarTab === 'history') renderHistory();
}

function renderFiles() {
  const sel = app.selectedPath;
  const selIsTex = sel && /\.tex$/i.test(sel);
  const actions = h('div.panel-actions',
    h('button.btn.sm', { onclick: () => newEntry('file') }, '+ File'),
    h('button.btn.sm', { onclick: () => newEntry('dir') }, '+ Folder'),
    h('button.btn.sm', { onclick: uploadFiles }, 'Upload'),
    sel ? h('button.btn.sm', { onclick: () => renameEntry(sel) }, 'Rename') : null,
    sel ? h('button.btn.sm.danger', { onclick: () => deleteEntry(sel) }, 'Delete') : null,
    selIsTex && sel !== app.mainFile ? h('button.btn.sm', { onclick: () => app.setMainFile(sel) }, 'Set as main') : null);
  const tree = (nodes) => h('ul.tree', nodes.map((n) => h('li',
    h(`div.tree-item${n.path === app.activeFile ? '.active' : ''}`, {
      onclick: () => {
        app.selectedPath = n.path;
        if (n.type === 'dir') { n.open = !n.open; renderSidebar(); } else openFile(n.path);
      },
    },
    h('span.ic', n.type === 'dir' ? (n.open ? '▾' : '▸') : fileIcon(n.name)),
    h('span', n.name),
    n.path === app.mainFile ? h('span.main-badge', 'main') : null),
    n.type === 'dir' && n.open ? tree(n.children) : null)));
  return [actions, tree(app.tree)];
}

function fileIcon(name) {
  if (/\.tex$/i.test(name)) return 'T';
  if (/\.bib$/i.test(name)) return 'B';
  if (IMAGE_EXT.test(name) || /\.pdf$/i.test(name)) return '▣';
  return '·';
}

async function newEntry(type) {
  const base = app.selectedPath && !/\.[^/]+$/.test(app.selectedPath.split('/').pop()) ? `${app.selectedPath}/` : (app.selectedPath?.includes('/') ? app.selectedPath.replace(/[^/]+$/, '') : '');
  const name = await prompt(type === 'dir' ? 'New folder' : 'New file', 'Name', base, { okLabel: 'Create', placeholder: type === 'dir' ? 'figures' : 'sections/intro.tex' });
  if (!name) return;
  try {
    await post(`/api/projects/${enc(app.project)}/entry`, { path: name, type });
    await refreshProject();
    if (type === 'file') openFile(name);
  } catch (e) { toast(e.message, 'error'); }
}

async function renameEntry(path) {
  const to = await prompt('Rename', 'New name (you can include a folder)', path, { okLabel: 'Rename' });
  if (!to || to === path) return;
  try {
    await saveAll();
    await post(`/api/projects/${enc(app.project)}/rename`, { from: path, to });
    app.editor.rename(path, to);
    app.openFiles = app.openFiles.map((f) => (f === path ? to : f));
    if (app.activeFile === path) app.activeFile = to;
    app.savedText.set(to, app.savedText.get(path));
    app.selectedPath = to;
    renderTabs();
    await refreshProject();
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteEntry(path) {
  if (!(await confirm('Delete', `Delete "${path}"? If the project syncs with Overleaf, it will be deleted there too at the next sync.`, 'Delete', true))) return;
  try {
    await del(`/api/projects/${enc(app.project)}/entry?path=${enc(path)}`);
    if (app.openFiles.includes(path)) closeFile(path);
    app.selectedPath = null;
    await refreshProject();
  } catch (e) { toast(e.message, 'error'); }
}

function uploadFiles() {
  const input = h('input', { type: 'file', multiple: true });
  input.onchange = async () => {
    const dir = app.selectedPath && !/\.[^/]+$/.test(app.selectedPath) ? `${app.selectedPath}/` : '';
    for (const file of input.files) {
      const res = await fetch(`/api/projects/${enc(app.project)}/upload?path=${enc(dir + file.name)}`, { method: 'POST', headers: { 'X-Folio': '1', 'Content-Type': 'application/octet-stream' }, body: file });
      if (!res.ok) toast(`Could not upload ${file.name}`, 'error');
    }
    toast(`Uploaded ${input.files.length} file(s).`, 'ok');
    refreshProject();
  };
  input.click();
}

let allTexFiles = null; // [{ project, file }] across all projects, for choosing a response letter
async function loadAllTexFiles() {
  allTexFiles = await get('/api/tex-files').catch(() => []);
  if (app.sidebarTab === 'reviews') renderSidebar();
}

function renderReviews() {
  const r = app.reviews;
  if (!allTexFiles) loadAllTexFiles();
  const choices = allTexFiles || app.texFiles().map((file) => ({ project: app.project, file }));
  const byProject = new Map();
  for (const c of choices) { if (!byProject.has(c.project)) byProject.set(c.project, []); byProject.get(c.project).push(c.file); }
  const sep = '\u0001';
  const isSel = (p, f) => r?.response?.project === p && r?.response?.file === f;
  const respSelect = h('select', {
    onchange: async (e) => {
      const [project, file] = e.target.value ? e.target.value.split(sep) : [];
      await put(`/api/projects/${enc(app.project)}/meta`, { response: project ? { project, file } : null });
      refreshReviews();
    },
  },
  h('option', { value: '' }, '— choose the response letter —'),
  [app.project, ...[...byProject.keys()].filter((p) => p !== app.project)].filter((p) => byProject.has(p)).map((p) => h('optgroup', { label: p === app.project ? 'This project' : `Project: ${p}` },
    byProject.get(p).map((f) => h('option', { value: `${p}${sep}${f}`, selected: isSel(p, f) }, f)))));

  const head = h('div.rv-head',
    h('label.field.small', 'Response letter', respSelect),
    r?.response ? h('div.rv-summary',
      h('span', h('b', r.summary.total), ' comments'),
      h('span', h('b', r.summary.linked), ' linked'),
      r.summary.todo ? h('span', { style: { color: 'var(--warn)' } }, h('b', r.summary.todo), ' still TODO') : null) : null,
    h('div.panel-actions', { style: { marginTop: '8px' } },
      h('button.btn.sm.primary', { onclick: async () => { const res = await openImportComments(app); if (res) { allTexFiles = null; await refreshProject(); await refreshReviews(); openFile(keyOf(res.project, res.file)); toast('Comments added to the response letter.', 'ok'); } } }, '+ Add reviewer comments'),
      r?.response ? h('button.btn.sm', { onclick: () => openFile(keyOf(r.response.project, r.response.file)) }, 'Open letter') : null));

  if (!r?.response) {
    return [head, h('div.note.small',
      h('p', { style: { marginTop: 0 } }, h('b', 'Link reviewer comments to your manuscript.')),
      h('p', '1. Click ', h('b', '+ Add reviewer comments'), ' and paste a reviewer\'s report. Folio numbers each comment (R1.1, R1.2, …) in a response letter.'),
      h('p', '2. In the manuscript, put the cursor on the text you changed and click ', h('b', 'Tag here'), ' next to the comment.'),
      h('p', { style: { marginBottom: 0 } }, '3. Ctrl+click any ', h('code', '%@R1.2'), ' tag to jump between the comment and the manuscript. The tags are LaTeX comments, so they never appear in the PDF.'))];
  }

  const activeIsManuscript = app.activeFile && !isResponseKey(app.activeFile) && /\.tex$/i.test(app.activeFile);
  const items = r.comments.map((c) => h(`div.rv-item.${c.locations.length ? 'linked' : 'unlinked'}`,
    h('div.rv-top',
      h('button.rv-id', { title: 'Open in the response letter', onclick: () => openFile(keyOf(c.response.project, c.response.file), { line: c.response.line }) }, c.id),
      c.todo ? h('span.rv-flag.todo', 'TODO') : h('span.rv-flag.ok', 'answered'),
      c.locations.length ? null : h('span.rv-flag.none', 'not linked'),
      h('span.grow'),
      activeIsManuscript ? h('button.btn.sm', {
        title: `Add %@${c.id} at the end of the cursor's line in ${parseKey(app.activeFile).path}`,
        onclick: () => {
          if (app.editor.insertTag(c.id)) { toast(`Tagged with ${c.id}.`, 'ok'); saveAll(); } else toast(`That line already has ${c.id}.`);
        },
      }, 'Tag here') : null),
    h('div.rv-preview', { title: c.preview, onclick: () => openFile(keyOf(c.response.project, c.response.file), { line: c.response.line }) }, c.preview || '(no text)'),
    c.locations.length ? h('ul.rv-locs', c.locations.map((l) => h('li', { onclick: () => openFile(keyOf(l.project, l.file), { line: l.line }) },
      h('span.where', `${l.file}:${l.line}`), h('span.ctx', l.context)))) : null));

  const orphans = r.orphans.length ? [h('div.section-title', 'Tags not in the response letter'),
    ...r.orphans.map((o) => h('div.issue', { onclick: () => openFile(keyOf(o.project, o.file), { line: o.line }) },
      h('span.rv-id', o.id), h('div', h('div.where', `${o.file}:${o.line}`), h('div', o.context))))] : [];
  return [head, ...(items.length ? items : [h('p.muted.small', 'No tagged comments in the response letter yet. Use "+ Add reviewer comments", or type %@R1.1 above a comment yourself.')]), ...orphans];
}

function renderIssues() {
  const r = app.compileResult;
  const out = [];
  if (!r) out.push(h('p.muted.small', 'Compile to see LaTeX errors and warnings.'));
  else {
    const groups = [['error', 'Errors'], ['warning', 'Warnings'], ['typesetting', 'Layout (overfull/underfull boxes)']];
    for (const [lvl, title] of groups) {
      const list = r.issues.filter((i) => i.level === lvl);
      if (!list.length) continue;
      out.push(h('div.section-title', `${title} (${list.length})`));
      out.push(...list.slice(0, 200).map((i) => h('div.issue', {
        title: i.context || '',
        onclick: () => { if (i.file) openFile(i.file, { line: i.line || 1 }); },
      }, h(`span.lvl.${lvl}`), h('div', h('div', i.message), h('div.where', i.file ? `${i.file}${i.line ? `:${i.line}` : ''}` : 'in a package or class file')))));
    }
    if (!r.issues.length) out.push(h('p.small', { style: { color: 'var(--ok)' } }, '✓ No LaTeX errors or warnings.'));
    out.push(h('button.btn.sm', { style: { marginTop: '8px' }, onclick: () => showLog(r) }, 'View full log'));
  }
  const w = app.activeFile ? app.writing.get(app.activeFile) : null;
  if (w?.length) {
    out.push(h('div.section-title', `Writing in ${parseKey(app.activeFile).path} (${w.length})`));
    out.push(...w.slice(0, 300).map((d) => {
      const line = app.editor.view.state.doc.lineAt(Math.min(d.from, app.editor.view.state.doc.length));
      const text = app.editor.view.state.sliceDoc(d.from, d.to);
      return h('div.issue', { onclick: () => { app.editor.goTo(line.number, d.from - line.from); app.editor.view.dispatch({ selection: { anchor: d.from, head: d.to } }); } },
        h(`span.lvl.${d.severity === 'error' ? 'error' : d.severity === 'warning' ? 'warning' : 'info'}`),
        h('div', h('div', h('b', `"${text}" `), d.message), h('div.where', `line ${line.number} · ${d.source}`)));
    }));
  }
  return out;
}

function showLog(r) {
  import('./ui.js').then(({ dialog }) => dialog('LaTeX log', (close) => ({
    body: h('pre', { style: { margin: 0, fontSize: '12px', whiteSpace: 'pre-wrap', fontFamily: 'var(--mono)' } }, r.log || r.output),
    footer: h('button.btn', { onclick: () => close() }, 'Close'),
  }), { wide: true }));
}

async function renderHistory() {
  const body = app.els.sidebarBody;
  if (app.sidebarTab !== 'history') return;
  const s = app.gitStatus;
  if (s && !s.isGit) { body.replaceChildren(h('p.muted.small', 'This project is not linked to Overleaf, so there is no sync history.')); return; }
  const commits = await get(`/api/projects/${enc(app.project)}/git/history`).catch(() => []);
  if (app.sidebarTab !== 'history') return;
  const n = s?.changes?.length || 0;
  body.replaceChildren(
    h('div.panel-actions',
      h('button.btn.sm', { disabled: !n, onclick: () => openDiff(app, null, 'Your changes since the last sync') }, n ? `See my ${n} unsynced change${n === 1 ? '' : 's'}` : 'No unsynced changes')),
    s?.merging ? h('div.note.warn.small', 'A sync found conflicting edits. Fix the files listed below (remove the <<<<<<< ======= >>>>>>> markers), then press Sync.',
      h('ul', s.conflicts.map((f) => h('li', h('a', { href: '#', onclick: (e) => { e.preventDefault(); openFile(f); } }, f))))) : null,
    h('div.section-title', 'History (newest first)'),
    ...commits.map((c) => h('div.commit', { onclick: () => openDiff(app, c.hash, `${c.subject} · ${c.author}`) },
      h('div.subj', c.subject),
      h('div.small.muted', `${c.author} · ${timeAgo(c.date)}`),
      h('div.small.muted', c.files.slice(0, 4).join(', ') + (c.files.length > 4 ? ` +${c.files.length - 4} more` : '')))));
}

// ---------------------------------------------------------------------
// Status bar, shortcuts, preferences
// ---------------------------------------------------------------------
function updateWritingStatus() {
  const el = app.els.status?.writing;
  if (!el) return;
  const list = app.writing.get(app.activeFile) || [];
  const count = (src) => list.filter((d) => d.source === src).length;
  const [sp, gr, st] = [count('spelling'), count('grammar'), count('style')];
  el.replaceChildren(
    h('span.err', { title: 'Spelling' }, `${sp} spelling`), ' · ',
    h('span.warn', { title: 'Grammar' }, `${gr} grammar`), ' · ',
    h('span.info', { title: 'Your style rules' }, `${st} style`));
  el.style.cursor = 'pointer';
  el.onclick = () => { app.sidebarTab = 'issues'; renderSidebar(); };
}

/** Status bar note: which grammar checker is active (click to open its settings). */
async function updateCheckerEngine() {
  const el = app.els.status?.engine;
  if (!el) return;
  const [st, vs] = await Promise.all([get('/api/languagetool').catch(() => null), get('/api/vale').catch(() => null)]);
  if (!st) return;
  const active = ['Harper'];
  if (st.phase === 'running') active.push('LanguageTool');
  if (vs?.installed && vs.enabled) active.push('Vale');
  const label = st.phase === 'installing' ? 'Installing LanguageTool…'
    : st.phase === 'starting' ? 'Starting LanguageTool…'
      : st.phase === 'error' ? 'LanguageTool: problem (see Settings)'
        : vs?.phase === 'installing' ? 'Installing Vale…'
          : active.length === 1 ? 'Checker: basic · add LanguageTool and Vale in Settings'
            : `Checkers: ${active.join(' + ')}`;
  el.textContent = label;
  el.title = 'Writing checker settings';
  el.style.cursor = 'pointer';
  el.onclick = () => openSettings(app, 'checker');
  if (['installing', 'starting'].includes(st.phase) || vs?.phase === 'installing') setTimeout(updateCheckerEngine, 3000);
  if (st.phase === 'running' && el.dataset.last && el.dataset.last !== 'running') app.editor?.recheck();
  el.dataset.last = st.phase;
}

function updateCursor() {
  if (!app.editor || !app.activeFile || IMAGE_EXT.test(app.activeFile)) return;
  const { line, column } = app.editor.cursorLine();
  app.els.status.cursor.textContent = `Line ${line}, column ${column}`;
}

function showShortcuts() {
  import('./ui.js').then(({ dialog }) => dialog('Keyboard shortcuts', (close) => ({
    body: h('table', { style: { borderCollapse: 'collapse', width: '100%' } }, [
      ['Ctrl+S or Ctrl+Enter', 'Save and compile'],
      ['Alt+J', 'Show the cursor\'s position in the PDF'],
      ['Double-click the PDF', 'Jump to that place in the source'],
      ['Alt+R', 'Rewrite the selected text (local AI)'],
      ['Ctrl+click a %@R1.2 tag', 'Jump between reviewer comment and manuscript'],
      ['Ctrl+B / Ctrl+I', 'Bold (\\textbf) / emphasis (\\emph)'],
      ['Ctrl+/', 'Comment or uncomment lines'],
      ['Ctrl+F / Ctrl+H', 'Find / replace'],
      ['Ctrl+Space', 'Suggestions (\\ref, \\cite, commands, environments)'],
      ['F8', 'Go to the next underlined problem'],
    ].map(([k, v]) => h('tr', h('td', { style: { padding: '5px 12px 5px 0', whiteSpace: 'nowrap' } }, h('kbd', k)), h('td', v)))),
    footer: h('button.btn', { onclick: () => close() }, 'Close'),
  })));
}

function loadPref(key) { try { return JSON.parse(localStorage.getItem(`folio:${key}`)); } catch { return null; } }
function savePref(key, value) { try { localStorage.setItem(`folio:${key}`, JSON.stringify(value)); } catch { /* private mode */ } }

window.addEventListener('beforeunload', (e) => {
  if (app.dirty.size) { saveAll(); e.preventDefault(); }
});
// Pick up edits made outside Folio (e.g. another editor) when coming back to the window.
window.addEventListener('focus', () => { if (app.project) { refreshGitStatus(); refreshReviewsSoon(); } });

// ---------------------------------------------------------------------
(async function start() {
  try {
    app.settings = await get('/api/settings');
  } catch (e) {
    root.replaceChildren(h('div.home', h('div.note.error', `Folio's server is not responding: ${e.message}`)));
    return;
  }
  renderHome();
}());
