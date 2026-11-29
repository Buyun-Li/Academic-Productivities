// Project folders and the files inside them.
// A "project" is a folder directly inside the workspace folder (usually a Git clone of an Overleaf project).
import fs from 'node:fs';
import path from 'node:path';
import { getSettings, getProjectMeta } from './config.js';

export const TEXT_EXTENSIONS = new Set([
  '.tex', '.bib', '.cls', '.sty', '.bst', '.bbx', '.cbx', '.txt', '.md', '.ltx', '.latex',
  '.def', '.cfg', '.clo', '.dtx', '.ins', '.csv', '.tsv', '.json', '.yaml', '.yml', '.tikz',
  '.pgf', '.asy', '.gitignore', '.latexmkrc', '.r', '.py', '.m', '.dat',
]);

const IGNORED = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db']);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function workspaceDir() {
  return path.resolve(getSettings().workspaceDir);
}

export function validProjectName(name) {
  return typeof name === 'string' && /^[^\\/:*?"<>|]+$/.test(name) && name !== '.' && name !== '..' && !name.startsWith('.');
}

export function projectDir(name) {
  if (!validProjectName(name)) throw new HttpError(400, 'Invalid project name.');
  const dir = path.join(workspaceDir(), name);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new HttpError(404, `Project "${name}" not found.`);
  return dir;
}

/** Resolve a project-relative path and refuse anything that escapes the project folder. */
export function safePath(project, rel = '') {
  const root = projectDir(project);
  const target = path.resolve(root, String(rel).replace(/^[/\\]+/, ''));
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new HttpError(400, 'Path is outside the project.');
  if (relative.split(path.sep).includes('.git')) throw new HttpError(400, 'The .git folder is managed by sync.');
  return target;
}

export function toPosix(p) { return p.split(path.sep).join('/'); }

export function isTextFile(file) {
  const base = path.basename(file).toLowerCase();
  return TEXT_EXTENSIONS.has(path.extname(base)) || TEXT_EXTENSIONS.has(base) || !path.extname(base);
}

export function listProjects() {
  const ws = workspaceDir();
  if (!fs.existsSync(ws)) return [];
  return fs.readdirSync(ws, { withFileTypes: true })
    .filter((d) => d.isDirectory() && validProjectName(d.name))
    .map((d) => {
      const dir = path.join(ws, d.name);
      const isGit = fs.existsSync(path.join(dir, '.git'));
      let remote = null;
      if (isGit) {
        try {
          const cfg = fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8');
          const m = cfg.match(/\[remote "origin"\][^[]*?url\s*=\s*(\S+)/);
          remote = m ? m[1] : null;
        } catch { /* ignore */ }
      }
      return {
        name: d.name,
        isGit,
        remote,
        isOverleaf: Boolean(remote && remote.includes('git.overleaf.com')),
        modified: fs.statSync(dir).mtimeMs,
      };
    })
    .sort((a, b) => b.modified - a.modified);
}

/** Recursive file tree: [{ name, path, type: 'file'|'dir', children? }] */
export function fileTree(project) {
  const root = projectDir(project);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => !IGNORED.has(e.name))
    .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1))
    .map((e) => {
      const full = path.join(dir, e.name);
      const rel = toPosix(path.relative(root, full));
      return e.isDirectory()
        ? { name: e.name, path: rel, type: 'dir', children: walk(full) }
        : { name: e.name, path: rel, type: 'file', text: isTextFile(e.name) };
    });
  return walk(root);
}

/** All files of the given extensions, as project-relative POSIX paths. */
export function listFiles(project, exts) {
  const out = [];
  const visit = (nodes) => nodes.forEach((n) => {
    if (n.type === 'dir') visit(n.children);
    else if (!exts || exts.includes(path.extname(n.name).toLowerCase())) out.push(n.path);
  });
  visit(fileTree(project));
  return out;
}

/** Guess the main .tex file: saved choice, else main.tex, else a file with \documentclass. */
export function mainFile(project) {
  const saved = getProjectMeta(project).mainFile;
  const texFiles = listFiles(project, ['.tex']);
  if (saved && texFiles.includes(saved)) return saved;
  if (texFiles.includes('main.tex')) return 'main.tex';
  const withClass = texFiles.filter((f) => {
    try { return /^[^%\n]*\\documentclass/m.test(fs.readFileSync(safePath(project, f), 'utf8')); } catch { return false; }
  });
  // Prefer top-level files and avoid response letters.
  withClass.sort((a, b) => (a.split('/').length - b.split('/').length)
    || (/respon|rebuttal|reply/i.test(a) - /respon|rebuttal|reply/i.test(b)));
  return withClass[0] || texFiles[0] || null;
}

export function readText(project, rel) {
  const file = safePath(project, rel);
  if (!fs.existsSync(file)) throw new HttpError(404, 'File not found.');
  return fs.readFileSync(file, 'utf8');
}

export function writeText(project, rel, content) {
  const file = safePath(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export function createEntry(project, rel, type) {
  const target = safePath(project, rel);
  if (fs.existsSync(target)) throw new HttpError(409, 'Something with that name already exists.');
  if (type === 'dir') fs.mkdirSync(target, { recursive: true });
  else { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, ''); }
}

export function renameEntry(project, from, to) {
  const src = safePath(project, from);
  const dst = safePath(project, to);
  if (!fs.existsSync(src)) throw new HttpError(404, 'File not found.');
  if (fs.existsSync(dst)) throw new HttpError(409, 'Something with that name already exists.');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(src, dst);
}

export function deleteEntry(project, rel) {
  const target = safePath(project, rel);
  if (target === projectDir(project)) throw new HttpError(400, 'Refusing to delete the whole project.');
  fs.rmSync(target, { recursive: true, force: true });
}

export function createProject(name) {
  if (!validProjectName(name)) throw new HttpError(400, 'Project names cannot contain \\ / : * ? " < > | or start with a dot.');
  const dir = path.join(workspaceDir(), name);
  if (fs.existsSync(dir)) throw new HttpError(409, 'A project with that name already exists.');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.tex'), [
    '\\documentclass[11pt]{article}',
    '\\usepackage[utf8]{inputenc}',
    '\\usepackage{amsmath,amssymb}',
    '\\usepackage{graphicx}',
    '',
    '\\title{Untitled}',
    '\\author{}',
    '\\date{\\today}',
    '',
    '\\begin{document}',
    '\\maketitle',
    '',
    '\\section{Introduction}',
    '',
    '',
    '\\end{document}',
    '',
  ].join('\n'));
  return name;
}
