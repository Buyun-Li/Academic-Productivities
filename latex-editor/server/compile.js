// Compile a project with the LaTeX installed on this computer (MiKTeX or TeX Live).
// Uses latexmk when it works (on MiKTeX it needs Perl); otherwise runs the engine,
// BibTeX/Biber, and the engine again, the same steps latexmk would do.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { BUILD_DIR, getSettings } from './config.js';
import { projectDir, mainFile, HttpError, toPosix, safePath } from './projects.js';

const ENGINES = { pdflatex: '-pdf', xelatex: '-xelatex', lualatex: '-lualatex' };
const running = new Map(); // project -> Promise

function texEnv(extra = {}) {
  const s = getSettings();
  const env = { ...process.env, max_print_line: '10000', error_line: '254', half_error_line: '238', ...extra };
  if (s.texBinDir) {
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = `${s.texBinDir}${path.delimiter}${env[key] || ''}`;
  }
  return env;
}

export function run(cmd, args, { cwd, env, timeoutMs = 180000 } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env || texEnv(), windowsHide: true, shell: false });
    } catch (e) {
      resolve({ code: -1, out: String(e), missing: true });
      return;
    }
    const timer = setTimeout(() => { child.kill(); out += `\n[Folio] Stopped after ${timeoutMs / 1000}s.`; }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.stdin.end();
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: out + String(e), missing: e.code === 'ENOENT' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });
}

export function buildDirFor(project) {
  return path.join(BUILD_DIR, project);
}

/** Copy the folder structure so \include{chapters/x} can write chapters/x.aux in the build folder. */
function mirrorDirs(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules') mirrorDirs(path.join(src, e.name), path.join(dst, e.name));
  }
}

const distroCache = new Map();
/** 'miktex' or 'texlive' (MiKTeX ignores the max_print_line variable and needs an option instead). */
async function distro(engine, env) {
  const key = `${engine}|${getSettings().texBinDir}`;
  if (!distroCache.has(key)) {
    const r = await run(engine, ['--version'], { env, timeoutMs: 20000 });
    distroCache.set(key, /MiKTeX/i.test(r.out) ? 'miktex' : 'texlive');
  }
  return distroCache.get(key);
}

async function latexmkWorks(env) {
  const r = await run('latexmk', ['-v'], { env, timeoutMs: 20000 });
  return r.code === 0 && /latexmk/i.test(r.out);
}

async function compileWithLatexmk(dir, outDir, main, engine, env) {
  // MiKTeX: long log lines, and install missing packages without asking (the "install?" window can hide
  // behind the browser and stall the compile).
  const extra = (await distro(engine, env)) === 'miktex' ? ['-latexoption=-max-print-line=10000', '-latexoption=--miktex-enable-installer'] : [];
  const args = [ENGINES[engine] || '-pdf', '-interaction=nonstopmode', '-file-line-error', '-synctex=1',
    '-f', '-g', ...extra, `-outdir=${outDir}`, main];
  const r = await run('latexmk', args, { cwd: dir, env, timeoutMs: 1200000 });
  return { output: `$ latexmk ${args.join(' ')}\n${r.out}`, missing: r.missing };
}

async function compileDirect(dir, outDir, main, engine, env) {
  const base = path.basename(main, path.extname(main));
  const miktex = (await distro(engine, env)) === 'miktex';
  const extra = miktex ? ['-max-print-line=10000', '--miktex-enable-installer'] : [];
  const installer = miktex ? ['--miktex-enable-installer'] : [];
  const engineArgs = ['-interaction=nonstopmode', '-file-line-error', '-synctex=1', ...extra, `-output-directory=${outDir}`, main];
  let output = '';
  const pass = async () => {
    // Generous: on a first compile MiKTeX may download many packages during this run.
    const r = await run(engine, engineArgs, { cwd: dir, env, timeoutMs: 600000 });
    output += `$ ${engine} ${engineArgs.join(' ')}\n${r.out}\n`;
    return r;
  };
  const first = await pass();
  if (first.missing) return { output, missing: true };
  if (missingFiles(first.out).length) return { output }; // a package is missing: install it before more passes

  const auxFile = path.join(outDir, `${base}.aux`);
  const aux = fs.existsSync(auxFile) ? fs.readFileSync(auxFile, 'utf8') : '';
  const sep = path.delimiter;
  const bibEnv = { ...env, BIBINPUTS: `${dir}${sep}${env.BIBINPUTS || ''}`, BSTINPUTS: `${dir}${sep}${env.BSTINPUTS || ''}` };
  if (fs.existsSync(path.join(outDir, `${base}.bcf`))) {
    const r = await run('biber', [`--input-directory=${dir}`, `--output-directory=${outDir}`, base], { cwd: outDir, env: bibEnv, timeoutMs: 600000 });
    output += `$ biber ${base}\n${r.out}\n`;
  } else if (/\\bibdata\{/.test(aux)) {
    const r = await run('bibtex', [...installer, base], { cwd: outDir, env: bibEnv, timeoutMs: 600000 });
    output += `$ bibtex ${base}\n${r.out}\n`;
  }
  // Re-run until cross-references settle (at most 3 more passes).
  for (let k = 0; k < 3; k++) {
    await pass();
    const log = fs.readFileSync(path.join(outDir, `${base}.log`), 'utf8');
    if (!/Rerun to get|There were undefined references|Label\(s\) may have changed|rerunfilecheck/i.test(log)) break;
  }
  return { output };
}

/** Parse a TeX log into errors and warnings with file + line where possible. */
export function parseLog(log, projectRoot) {
  const issues = [];
  const lines = log.split(/\r?\n/);
  const stack = [];
  const relFile = (f) => {
    if (!f) return null;
    let p = f.replace(/^"|"$/g, '');
    const abs = path.isAbsolute(p) ? p : path.resolve(projectRoot, p);
    const rel = path.relative(projectRoot, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return null; // a system file (class, package)
    return toPosix(rel);
  };
  // Stack entries: { file } for an opened file (file is null for system files), 'paren' for other brackets.
  const current = () => {
    for (let k = stack.length - 1; k >= 0; k--) if (stack[k] !== 'paren') return stack[k].file;
    return null;
  };
  const NOISE = /^(Emergency stop|==> Fatal error occurred|Job aborted|Missing character)/;

  let justClosed; // file closed on the previous line (TeX reports paragraph-end warnings after closing it)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const closedBefore = justClosed;
    if (line.trim()) justClosed = undefined;
    // -file-line-error format: ./file.tex:12: message
    const fle = line.match(/^(.*?\.(?:tex|sty|cls|bbl|ltx|bib|tikz)):(\d+): (.*)$/);
    if (fle) {
      const message = fle[3];
      if (NOISE.test(message)) continue;
      // Include the context lines TeX prints after the error (l.12 ...).
      const ctx = [];
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        if (/^l\.\d+/.test(lines[j]) || (ctx.length && lines[j].trim())) ctx.push(lines[j]);
        if (/^l\.\d+/.test(lines[j])) break;
      }
      issues.push({ level: 'error', file: relFile(fle[1]), line: Number(fle[2]), message, context: ctx.join('\n') });
      continue;
    }
    if (/^! /.test(line)) {
      if (NOISE.test(line.slice(2))) continue;
      const m = lines.slice(i + 1, i + 12).join('\n').match(/^l\.(\d+)/m);
      issues.push({ level: 'error', file: current(), line: m ? Number(m[1]) : null, message: line.slice(2) });
      continue;
    }
    const warn = line.match(/^(?:LaTeX|Package|Class) (?:(\S+) )?Warning: (.*)$/);
    if (warn) {
      let message = warn[2];
      let j = i + 1;
      // Package warnings continue on lines starting with "(pkgname)"; LaTeX warnings wrap onto the next line.
      while (j < lines.length && j < i + 6 && lines[j].trim() && (/^\(\S*\)\s/.test(lines[j]) || !/^[A-Z(<\[]/.test(lines[j]))) {
        message += ` ${lines[j].replace(/^\(\S*\)\s*/, '').trim()}`; j++;
      }
      const ln = message.match(/on input line (\d+)/);
      issues.push({ level: 'warning', file: current(), line: ln ? Number(ln[1]) : null, message: (warn[1] ? `${warn[1]}: ` : '') + message });
      continue;
    }
    const box = line.match(/^(Overfull|Underfull) \\[hv]box (.*?)(?:in paragraph |in alignment |detected )?at lines? (\d+)/);
    if (box) {
      issues.push({ level: 'typesetting', file: closedBefore !== undefined ? closedBefore : current(), line: Number(box[3]), message: `${box[1]} box ${box[2].trim()}` });
    }
    // Track which file TeX is reading: "(./file.tex" opens, ")" closes.
    for (let k = 0; k < line.length; k++) {
      const c = line[k];
      if (c === '(') {
        const m = line.slice(k + 1).match(/^"?((?:[A-Za-z]:)?[^()\s"]*\.[A-Za-z0-9]+)"?/);
        if (m && /[./\\]/.test(m[1])) { stack.push({ file: relFile(m[1]) }); k += m[0].length; } else stack.push('paren');
      } else if (c === ')') {
        const popped = stack.pop();
        if (popped && popped !== 'paren' && line.trim() === ')') justClosed = popped.file;
      }
    }
  }
  // Drop duplicates (latexmk runs the engine several times; MiKTeX prints some errors twice).
  const seen = new Set();
  return issues.filter((x) => {
    const key = `${x.level}|${x.message.replace(/^LaTeX Error: /, '')}`.slice(0, 200) + (x.level === 'error' ? '' : `|${x.file}|${x.line}`);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Is this .tex file a complete document (it has an uncommented \documentclass)? */
function isRootDocument(project, file) {
  if (!file || !/\.tex$/i.test(file)) return false;
  try { return /^[^%\n]*\\documentclass/m.test(fs.readFileSync(safePath(project, file), 'utf8')); } catch { return false; }
}

/** The document to compile: the file you are looking at if it is a complete document, else the main file. */
export function compileTarget(project, file) {
  return isRootDocument(project, file) ? file : mainFile(project);
}

/** Each compiled document gets its own build folder, so their auxiliary files never mix. */
function outDirFor(project, target) {
  return path.join(buildDirFor(project), target.replace(/\.tex$/i, '').replace(/[\\/]/g, '__'));
}

// ---- Missing LaTeX packages ----

/** Files LaTeX could not find (e.g. xkeyval.sty), from a log. */
export function missingFiles(log) {
  const out = new Set();
  for (const m of log.matchAll(/(?:LaTeX Error: File|I can't find file|Package \w+ Error: File) [`'"]?([\w.-]+\.(?:sty|cls|def|cfg|clo|fd|bst|bbx|cbx|tex|code\.tex))['"]? not found/g)) out.add(m[1]);
  for (const m of log.matchAll(/LaTeX Error: File [`']([\w.-]+)' not found/g)) out.add(m[1].includes('.') ? m[1] : `${m[1]}.sty`);
  return [...out];
}

const triedPackages = new Set(); // per Folio run: don't retry a package that failed to install

/**
 * Backup installer, for files MiKTeX did not install by itself: install the package named like the file
 * (xkeyval.sty -> xkeyval), then check that the file really arrived. Returns { installed, failed } package names.
 */
async function installMiktexPackages(files, env, projectDirPath) {
  const installed = [];
  const failed = [];
  let refreshed = false;
  for (const file of files) {
    const name = packageOf(file);
    if (triedPackages.has(name)) { failed.push(name); continue; }
    triedPackages.add(name);
    const attempt = async () => {
      console.log(`  Installing LaTeX package "${name}" with MiKTeX…`);
      const a = await run('miktex', ['packages', 'install', name], { env, timeoutMs: 600000 });
      if (a.code !== 0) {
        const b = await run('mpm', [`--install=${name}`], { env, timeoutMs: 600000 }); // older MiKTeX
        if (b.code !== 0) {
          const why = `${a.out}\n${b.out}`.split('\n').map((l) => l.trim()).filter((l) => l && !/security risk|major issue/i.test(l)).slice(-2).join(' | ');
          console.log(`  Could not install "${name}": ${why}`);
          return false;
        }
      }
      await run('initexmf', ['--update-fndb'], { env, timeoutMs: 300000 });
      return (await notInstalled([file], env, projectDirPath)).length === 0;
    };
    let ok = await attempt();
    if (!ok && !refreshed) {
      // MiKTeX's list of available packages can be out of date; refresh it once and retry.
      refreshed = true;
      await run('miktex', ['packages', 'update-package-database'], { env, timeoutMs: 600000 });
      ok = await attempt();
    }
    if (ok) { installed.push(name); triedPackages.delete(name); } else failed.push(name);
  }
  return { installed, failed };
}

/** Packages a document loads directly: \documentclass, \usepackage and \RequirePackage (comments ignored). */
export function declaredPackages(text) {
  const src = text.replace(/(^|[^\\])%.*$/gm, '$1');
  const out = new Set();
  for (const m of src.matchAll(/\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
    m[1].split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => out.add(`${x}.sty`));
  }
  const cls = src.match(/\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/);
  if (cls) out.add(`${cls[1].trim()}.cls`);
  return [...out];
}

/** Which of these files can this TeX installation not find? (kpsewhich answers without installing.) */
async function notInstalled(files, env, projectDirPath) {
  const missing = [];
  for (const f of files) {
    if (fs.existsSync(path.join(projectDirPath, f))) continue; // the project ships its own copy
    // --miktex-disable-installer: just look, without installing or showing MiKTeX's "install?" window.
    const r = await run('kpsewhich', ['--miktex-disable-installer', f], { env, timeoutMs: 30000 });
    if (r.code !== 0 || !r.out.trim() || /not found/i.test(r.out)) missing.push(f);
  }
  return missing;
}

const packageOf = (file) => file.replace(/\.code\.tex$/, '').replace(/\.(sty|cls|def|cfg|clo|fd|bst|bbx|cbx|tex)$/, '');

export async function compile(project, { engine: engineOverride, file } = {}) {
  const key = `${project}\u0001${compileTarget(project, file) || ''}`;
  if (running.has(key)) return running.get(key);
  const job = (async () => {
    const dir = projectDir(project);
    const target = compileTarget(project, file);
    if (!target) throw new HttpError(400, 'No .tex file found to compile.');
    const s = getSettings();
    const engine = ENGINES[engineOverride] ? engineOverride : (ENGINES[s.engine] ? s.engine : 'pdflatex');
    const outDir = outDirFor(project, target);
    mirrorDirs(dir, outDir);
    const base = path.basename(target, '.tex');
    const env = texEnv();
    const started = Date.now();
    const useLatexmk = s.compileMethod !== 'direct' && await latexmkWorks(env);
    const method = useLatexmk ? 'latexmk' : engine;
    const isMiktex = (await distro(engine, env)) === 'miktex';
    const logPath = path.join(outDir, `${base}.log`);

    let result;
    let log = '';
    const installedPackages = [];
    let missingPackages = [];
    // MiKTeX: install the packages the document loads directly before compiling, all at once.
    if (isMiktex) {
      let text = '';
      try { text = fs.readFileSync(safePath(project, target), 'utf8'); } catch { /* unreadable */ }
      const absent = await notInstalled(declaredPackages(text), env, dir);
      if (absent.length) installedPackages.push(...(await installMiktexPackages(absent, env, dir)).installed);
    }
    // Compile; if LaTeX stops on a missing package (e.g. one loaded by another package), install it and
    // compile again.
    for (let round = 0; round < 15; round++) {
      result = useLatexmk ? await compileWithLatexmk(dir, outDir, target, engine, env) : await compileDirect(dir, outDir, target, engine, env);
      if (result.missing) {
        throw new HttpError(500, `Could not run "${engine}". Is MiKTeX or TeX Live installed? If it is, set "TeX programs folder" in Settings (for MiKTeX this is usually C:\\Users\\<you>\\AppData\\Local\\Programs\\MiKTeX\\miktex\\bin\\x64 or C:\\Program Files\\MiKTeX\\miktex\\bin\\x64).`);
      }
      log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
      const missing = missingFiles(`${log}\n${result.output}`);
      if (!missing.length) { missingPackages = []; break; }
      missingPackages = missing.map(packageOf);
      if (!isMiktex || round === 14) break;
      const { installed, failed } = await installMiktexPackages(missing, env, dir);
      installedPackages.push(...installed);
      if (!installed.length) { missingPackages = failed; break; }
    }

    const pdfFile = path.join(outDir, `${base}.pdf`);
    // A PDF from an earlier compile may still be there: only count it if this compile wrote it.
    const pdfFresh = fs.existsSync(pdfFile) && fs.statSync(pdfFile).mtimeMs >= started - 1000;
    const issues = parseLog(log || result.output, dir);
    for (const pkg of missingPackages) {
      issues.unshift({
        level: 'error', file: null, line: null,
        message: isMiktex
          ? `The LaTeX package "${pkg}" is missing and could not be installed automatically. Open MiKTeX Console → Packages, search for "${pkg}", install it, then compile again.`
          : `The LaTeX package "${pkg}" is missing. Install it with: tlmgr install ${pkg}`,
      });
    }
    return {
      ok: pdfFresh && !issues.some((x) => x.level === 'error'),
      pdf: pdfFresh,
      hasOldPdf: !pdfFresh && fs.existsSync(pdfFile),
      pdfUpdated: fs.existsSync(pdfFile) ? fs.statSync(pdfFile).mtimeMs : null,
      target,
      mainFile: mainFile(project),
      method,
      engine,
      installedPackages,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      issues,
      output: result.output.slice(-20000),
      log,
    };
  })();
  running.set(key, job);
  try { return await job; } finally { running.delete(key); }
}

export function pdfPath(project, target) {
  const root = target && isRootDocument(project, target) ? target : mainFile(project);
  if (!root) return null;
  const p = path.join(outDirFor(project, root), `${path.basename(root, '.tex')}.pdf`);
  return fs.existsSync(p) ? p : null;
}

/** SyncTeX: source line -> PDF page (and position). `root` is the compiled document. */
export async function forwardSearch(project, file, line, column = 1, root) {
  const dir = projectDir(project);
  const pdf = pdfPath(project, root);
  if (!pdf) return null;
  const r = await run('synctex', ['view', '-i', `${line}:${column}:${path.join(dir, file)}`, '-o', pdf], { cwd: dir, timeoutMs: 15000 });
  const page = r.out.match(/^Page:(\d+)/m);
  const y = r.out.match(/^y:([\d.]+)/m);
  const h = r.out.match(/^H:([\d.]+)/m);
  return page ? { page: Number(page[1]), y: y ? Number(y[1]) : null, h: h ? Number(h[1]) : null } : null;
}

/** SyncTeX: PDF page + position (in PDF points from top-left) -> source file and line. */
export async function inverseSearch(project, page, x, y, root) {
  const dir = projectDir(project);
  const pdf = pdfPath(project, root);
  if (!pdf) return null;
  const r = await run('synctex', ['edit', '-o', `${page}:${x}:${y}:${pdf}`], { cwd: dir, timeoutMs: 15000 });
  const input = r.out.match(/^Input:(.*)$/m);
  const line = r.out.match(/^Line:(\d+)/m);
  if (!input || !line) return null;
  const rel = path.relative(dir, path.resolve(dir, input[1].trim()));
  if (rel.startsWith('..')) return null;
  return { file: toPosix(rel.replace(/^\.[/\\]/, '')), line: Math.max(1, Number(line[1])) };
}
