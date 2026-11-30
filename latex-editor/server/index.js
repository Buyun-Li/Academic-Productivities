// Folio local server. Serves the editor at http://localhost:4417 (only reachable from this computer).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import {
  ensureAppDir, getSettings, updateSettings, publicSettings, readDictionary, writeDictionary,
  readRulesText, writeRulesText, getProjectMeta, setProjectMeta, APP_DIR,
} from './config.js';
import {
  listProjects, fileTree, mainFile, readText, writeText, createEntry, renameEntry, deleteEntry,
  createProject, safePath, listFiles, isTextFile, HttpError, projectDir,
} from './projects.js';
import { compile, pdfPath, forwardSearch, inverseSearch, run } from './compile.js';
import * as git from './git.js';
import { checkLatex, warmUp, addWords, reloadDictionary, listRules } from './checker/index.js';
import * as languageTool from './checker/languagetool.js';
import * as vale from './checker/vale.js';
import { reviewMap, splitComments, responseSkeleton, addToResponseFile } from './reviews.js';
import { rewrite, rewriteStatus, modeLabels } from './rewrite.js';

ensureAppDir();
const settings = getSettings();
const PORT = Number(process.env.FOLIO_PORT || settings.port || 4417);
const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

const app = express();
app.disable('x-powered-by');

// ---- Only this computer, only this page ----
// Requests must be addressed to localhost (stops DNS-rebinding tricks), and API calls must carry
// the X-Folio header, which other websites cannot add without the browser asking us first.
const allowedHosts = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]);
app.use((req, res, next) => {
  if (!allowedHosts.has(String(req.headers.host))) return res.status(403).send('Forbidden host');
  if (req.path.startsWith('/api/')) {
    const origin = req.headers.origin;
    if (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, ''))) return res.status(403).json({ error: 'Forbidden origin' });
    if (req.headers['x-folio'] !== '1' && !(req.method === 'GET' && /\/(pdf|raw)$/.test(req.path))) {
      return res.status(403).json({ error: 'Missing X-Folio header' });
    }
  }
  return next();
});

app.use(express.json({ limit: '25mb' }));

const wrap = (fn) => (req, res) => {
  Promise.resolve().then(() => fn(req, res)).then((result) => {
    if (result !== undefined && !res.headersSent) res.json(result);
  }).catch((err) => {
    const status = err instanceof HttpError ? err.status : (err.code === 'ENOENT' ? 404 : 500);
    if (status === 500) console.error(err);
    if (!res.headersSent) res.status(status).json({ error: err.message || String(err) });
  });
};

// ---- Settings ----
app.get('/api/settings', wrap(() => ({ ...publicSettings(), appDir: APP_DIR })));
app.put('/api/settings', wrap((req) => {
  const patch = { ...req.body };
  if (patch.overleafToken === undefined || patch.overleafToken === null) delete patch.overleafToken;
  updateSettings(patch);
  if (Object.keys(patch).some((k) => k.startsWith('languageTool'))) languageTool.applySettings();
  return publicSettings();
}));

app.get('/api/environment', wrap(async () => {
  const s = getSettings();
  const env = { ...process.env };
  if (s.texBinDir) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = `${s.texBinDir}${path.delimiter}${env[key] || ''}`;
  }
  const probe = async (cmd, args = ['--version']) => {
    const r = await run(cmd, args, { env, timeoutMs: 20000 });
    return r.code === 0 ? r.out.split('\n').find((l) => l.trim()) || 'found' : null;
  };
  const [pdflatex, latexmk, gitVersion, synctex, ollama] = await Promise.all([
    probe(s.engine || 'pdflatex'), probe('latexmk', ['-v']), probe('git'), probe('synctex', ['help']), rewriteStatus(),
  ]);
  return { tex: pdflatex, latexmk, git: gitVersion, synctex: synctex ? 'found' : null, ollama, platform: process.platform };
}));

// ---- Projects ----
app.get('/api/projects', wrap(() => listProjects()));
app.post('/api/projects', wrap((req) => ({ name: createProject(String(req.body.name || '').trim()) })));
app.post('/api/projects/clone', wrap(async (req) => ({ name: await git.cloneProject(req.body.url, req.body.name) })));

app.get('/api/tex-files', wrap(() => listProjects().flatMap((p) => {
  try { return listFiles(p.name, ['.tex']).map((file) => ({ project: p.name, file })); } catch { return []; }
})));
app.get('/api/projects/:p', wrap((req) => ({
  name: req.params.p,
  tree: fileTree(req.params.p),
  mainFile: mainFile(req.params.p),
  meta: getProjectMeta(req.params.p),
})));
app.put('/api/projects/:p/meta', wrap((req) => {
  projectDir(req.params.p);
  const patch = {};
  if (typeof req.body.mainFile === 'string') patch.mainFile = req.body.mainFile;
  if (req.body.response === null) patch.response = null;
  else if (req.body.response?.project && req.body.response?.file) {
    safePath(req.body.response.project, req.body.response.file);
    patch.response = { project: req.body.response.project, file: req.body.response.file };
  }
  return setProjectMeta(req.params.p, patch);
}));

app.get('/api/projects/:p/file', wrap((req) => {
  const rel = String(req.query.path || '');
  if (!isTextFile(rel)) throw new HttpError(415, 'Not a text file.');
  const full = safePath(req.params.p, rel);
  return { path: rel, content: readText(req.params.p, rel), modified: fs.statSync(full).mtimeMs };
}));
app.put('/api/projects/:p/file', wrap((req) => {
  const rel = String(req.query.path || '');
  if (typeof req.body.content !== 'string') throw new HttpError(400, 'Missing content.');
  writeText(req.params.p, rel, req.body.content);
  return { ok: true, modified: fs.statSync(safePath(req.params.p, rel)).mtimeMs };
}));
app.get('/api/projects/:p/raw', wrap((req, res) => {
  const full = safePath(req.params.p, String(req.query.path || ''));
  if (!fs.existsSync(full)) throw new HttpError(404, 'File not found.');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.sendFile(full);
}));
app.post('/api/projects/:p/entry', wrap((req) => { createEntry(req.params.p, String(req.body.path || ''), req.body.type); return { ok: true }; }));
app.post('/api/projects/:p/rename', wrap((req) => { renameEntry(req.params.p, String(req.body.from || ''), String(req.body.to || '')); return { ok: true }; }));
app.delete('/api/projects/:p/entry', wrap((req) => { deleteEntry(req.params.p, String(req.query.path || '')); return { ok: true }; }));
app.post('/api/projects/:p/upload', express.raw({ type: '*/*', limit: '100mb' }), wrap((req) => {
  const full = safePath(req.params.p, String(req.query.path || ''));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, req.body);
  return { ok: true };
}));

/** \label{} keys and BibTeX keys, for autocomplete of \ref and \cite. */
app.get('/api/projects/:p/keys', wrap((req) => {
  const labels = new Map();
  const cites = new Map();
  for (const f of listFiles(req.params.p, ['.tex', '.bib'])) {
    let text;
    try { text = readText(req.params.p, f); } catch { continue; }
    if (f.endsWith('.bib')) {
      for (const m of text.matchAll(/@(\w+)\s*\{\s*([^,\s]+)\s*,([\s\S]*?)(?=\n@|$)/g)) {
        if (/^(string|comment|preamble)$/i.test(m[1])) continue;
        const title = (m[3].match(/title\s*=\s*[{"]+([^}"]*)/i) || [])[1] || '';
        const author = (m[3].match(/author\s*=\s*[{"]+([^}"]*)/i) || [])[1] || '';
        const year = (m[3].match(/year\s*=\s*[{"]?(\d{4})/i) || [])[1] || '';
        cites.set(m[2], `${author.split(' and ')[0].replace(/[{}]/g, '')}${year ? ` ${year}` : ''}: ${title.replace(/[{}]/g, '')}`);
      }
    } else {
      for (const m of text.matchAll(/\\label\{([^}]+)\}/g)) labels.set(m[1], f);
      for (const m of text.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) cites.set(m[1], f);
    }
  }
  return {
    labels: [...labels].map(([key, file]) => ({ key, file })),
    cites: [...cites].map(([key, info]) => ({ key, info })),
  };
}));

// ---- Compile + PDF ----
app.post('/api/projects/:p/compile', wrap((req) => compile(req.params.p, {
  engine: req.body?.engine,
  file: typeof req.body?.file === 'string' ? req.body.file : undefined,
})));
app.get('/api/projects/:p/pdf', wrap((req, res) => {
  const p = pdfPath(req.params.p, req.query.root ? String(req.query.root) : undefined);
  if (!p) throw new HttpError(404, 'No PDF yet: compile first.');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(p);
}));
app.get('/api/projects/:p/synctex/forward', wrap((req) => forwardSearch(req.params.p, String(req.query.file), Number(req.query.line) || 1, Number(req.query.column) || 1, req.query.root ? String(req.query.root) : undefined)));
app.get('/api/projects/:p/synctex/inverse', wrap((req) => inverseSearch(req.params.p, Number(req.query.page), Number(req.query.x), Number(req.query.y), req.query.root ? String(req.query.root) : undefined)));

// ---- Overleaf sync ----
app.get('/api/projects/:p/git/status', wrap((req) => git.status(req.params.p)));
app.post('/api/projects/:p/git/sync', wrap((req) => git.sync(req.params.p, req.body?.message)));
app.get('/api/projects/:p/git/history', wrap((req) => git.history(req.params.p)));
app.get('/api/projects/:p/git/diff', wrap(async (req) => ({ diff: await git.diff(req.params.p, req.query.hash || undefined) })));

// ---- Writing checker ----
app.post('/api/check', wrap(async (req) => {
  if (!getSettings().checkerEnabled) return [];
  return checkLatex(String(req.body.text || ''));
}));
app.get('/api/dictionary', wrap(() => readDictionary()));
app.post('/api/dictionary', wrap(async (req) => {
  const word = String(req.body.word || '').trim();
  if (!word || /\s/.test(word)) throw new HttpError(400, 'Add one word at a time.');
  const words = writeDictionary([...readDictionary(), word]);
  await addWords([word]);
  return words;
}));
app.put('/api/dictionary', wrap(async (req) => {
  const words = writeDictionary(Array.isArray(req.body.words) ? req.body.words.map(String) : []);
  await reloadDictionary();
  return words;
}));
app.get('/api/style-rules', wrap(() => ({ text: readRulesText() })));
app.put('/api/style-rules', wrap((req) => {
  try { writeRulesText(String(req.body.text || '')); } catch (e) { throw new HttpError(400, e.message); }
  return { ok: true };
}));
app.get('/api/grammar-rules', wrap(() => listRules()));
app.get('/api/languagetool', wrap(() => languageTool.status()));
app.post('/api/languagetool/install', wrap(() => { languageTool.install(); return languageTool.status(); }));
app.get('/api/vale', wrap(() => vale.status()));
app.post('/api/vale/install', wrap(() => { vale.install(); return vale.status(); }));
app.get('/api/vale/rules', wrap(() => vale.listRules()));
/** "Turn off this check" from an underline, for any of the checkers. */
app.post('/api/checker/disable-rule', wrap((req) => {
  const rule = String(req.body.rule || '');
  if (!rule) throw new HttpError(400, 'Missing rule.');
  const s = getSettings();
  if (rule.startsWith('Vale:')) {
    const name = rule.slice(5);
    updateSettings({ valeRules: { ...(s.valeRules || {}), [name]: false } });
    return { label: name };
  }
  updateSettings({ disabledRules: [...new Set([...(s.disabledRules || []), rule])] });
  return { label: rule.replace(/^LT:/, '').replace(/^style: /, '') };
}));

// ---- Reviewer responses ----
app.get('/api/projects/:p/reviews', wrap((req) => reviewMap(req.params.p)));
app.post('/api/reviews/split', wrap((req) => ({ comments: splitComments(req.body.text) })));
app.post('/api/projects/:p/reviews/add', wrap((req) => {
  const target = req.body.target || {};
  const project = target.project || req.params.p;
  const file = target.file || 'response.tex';
  const comments = (req.body.comments || [])
    .map((c, k) => (typeof c === 'string' ? { n: k + 1, text: c } : { n: Number.isInteger(c?.n) ? c.n : k + 1, text: String(c?.text || '') }))
    .filter((c) => c.text.trim());
  if (!comments.length) throw new HttpError(400, 'No comments to add.');
  const latex = responseSkeleton(req.body.reviewer, comments, { heading: req.body.heading });
  addToResponseFile(project, file, latex);
  if (!getProjectMeta(req.params.p).response) setProjectMeta(req.params.p, { response: { project, file } });
  return { ok: true, project, file };
}));

// ---- Local rewrite model ----
app.get('/api/rewrite/status', wrap(() => rewriteStatus()));
app.get('/api/rewrite/modes', wrap(() => modeLabels()));
app.post('/api/rewrite', wrap((req) => {
  const b = req.body || {};
  const list = (x) => (Array.isArray(x) ? x.map(String).slice(0, 30) : []);
  return rewrite(String(b.text || ''), {
    mode: b.mode,
    instruction: b.instruction,
    docText: typeof b.docText === 'string' ? b.docText : '',
    from: Number(b.from) || 0,
    to: Number(b.to) || 0,
    project: typeof b.project === 'string' && b.project ? b.project : undefined,
    avoid: list(b.avoid),
    keep: list(b.keep),
    another: Boolean(b.another),
  });
}));

// ---- The editor page ----
app.use(express.static(PUBLIC_DIR, { index: 'index.html' }));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

app.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log(`\n  Folio is running at ${url}`);
  console.log(`  Projects folder: ${getSettings().workspaceDir}`);
  console.log('  Keep this window open while you work. Close it (or press Ctrl+C) to stop Folio.\n');
  warmUp();
  languageTool.applySettings().then(() => {
    if (languageTool.isRunning()) console.log('  LanguageTool grammar checker is running.\n');
  });
  if (!process.env.FOLIO_NO_BROWSER) {
    const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    try { spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref(); } catch { /* no browser */ }
  }
}).on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`\n  Folio already seems to be running. Open http://localhost:${PORT} in your browser.\n`);
    process.exit(0);
  }
  throw e;
});
