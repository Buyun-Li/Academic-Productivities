// LanguageTool (https://languagetool.org): a second, stronger grammar and style checker.
// Folio downloads it once (plus a private Java if this computer has no Java 17+), runs it as a
// local server on 127.0.0.1, and sends it prose with the LaTeX marked as markup, so positions
// line up with the source. Nothing leaves the computer.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { APP_DIR, getSettings } from '../config.js';

export const LT_DIR = path.join(APP_DIR, 'languagetool');
const LT_ZIP_URL = 'https://languagetool.org/download/LanguageTool-stable.zip';
const IS_WIN = process.platform === 'win32';

const state = {
  phase: 'idle', // idle | installing | starting | running | stopped | error
  message: '',
  progress: null, // { label, received, total }
  child: null,
  port: null,
  version: null,
};

// ------------------------------------------------------------------ install

function findServerJar() {
  if (!fs.existsSync(LT_DIR)) return null;
  const dirs = fs.readdirSync(LT_DIR).filter((d) => /^LanguageTool-[\d.]+/.test(d)).sort().reverse();
  for (const d of dirs) {
    const jar = path.join(LT_DIR, d, 'languagetool-server.jar');
    if (fs.existsSync(jar)) return { jar, dir: path.join(LT_DIR, d), version: d.replace('LanguageTool-', '') };
  }
  return null;
}

function javaVersion(javaPath) {
  const r = spawnSync(javaPath, ['-version'], { encoding: 'utf8', windowsHide: true, env: cleanJavaEnv() });
  if (r.error || r.status !== 0) return null;
  const m = `${r.stderr}${r.stdout}`.match(/version "(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return Number(m[1]) === 1 ? Number(m[2]) : Number(m[1]);
}

function bundledJava() {
  const jreRoot = path.join(LT_DIR, 'jre');
  if (!fs.existsSync(jreRoot)) return null;
  for (const d of fs.readdirSync(jreRoot)) {
    const candidates = [path.join(jreRoot, d, 'bin', IS_WIN ? 'java.exe' : 'java'), path.join(jreRoot, d, 'Contents', 'Home', 'bin', 'java')];
    for (const c of candidates) if (fs.existsSync(c)) return c;
  }
  return null;
}

/** Java 17+ to run LanguageTool: Folio's own copy first, else one already on this computer. */
function findJava() {
  const own = bundledJava();
  if (own && (javaVersion(own) || 0) >= 17) return own;
  if ((javaVersion('java') || 0) >= 17) return 'java';
  return null;
}

function cleanJavaEnv() {
  // Some machines set JAVA_TOOL_OPTIONS (e.g. proxies); they only add noise to LanguageTool's output.
  const env = { ...process.env };
  delete env.JAVA_TOOL_OPTIONS;
  delete env._JAVA_OPTIONS;
  return env;
}

export function isInstalled() {
  return Boolean(findServerJar() && findJava());
}

async function download(url, dest, label, expectedSha256) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length')) || null;
  state.progress = { label, received: 0, total };
  const hash = crypto.createHash('sha256');
  const counter = new TransformStream({
    transform(chunk, controller) {
      state.progress.received += chunk.byteLength;
      hash.update(chunk);
      controller.enqueue(chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body.pipeThrough(counter)), fs.createWriteStream(dest));
  if (expectedSha256 && hash.digest('hex') !== expectedSha256.toLowerCase()) {
    fs.rmSync(dest, { force: true });
    throw new Error(`The download of ${label} was corrupted. Please try again.`);
  }
}

function extract(archive, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const isZip = archive.endsWith('.zip');
  const attempts = isZip
    ? (IS_WIN || process.platform === 'darwin'
      ? [['tar', ['-xf', archive, '-C', destDir]]] // Windows 10+ and macOS tar read .zip files
      : [['unzip', ['-q', '-o', archive, '-d', destDir]], ['python3', ['-m', 'zipfile', '-e', archive, destDir]]])
    : [['tar', ['-xzf', archive, '-C', destDir]]];
  for (const [cmd, args] of attempts) {
    const r = spawnSync(cmd, args, { windowsHide: true, encoding: 'utf8' });
    if (!r.error && r.status === 0) return;
  }
  throw new Error(`Could not unpack ${path.basename(archive)}.`);
}

function jreQuery() {
  const os = IS_WIN ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
  return `https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=${arch}&image_type=jre&os=${os}&vendor=eclipse`;
}

let installJob = null;
/** Download and unpack LanguageTool (about 250 MB) and, if needed, Java (about 50 MB). */
export function install() {
  if (installJob) return installJob;
  installJob = (async () => {
    state.phase = 'installing';
    state.message = '';
    const tmp = path.join(LT_DIR, 'download');
    fs.mkdirSync(tmp, { recursive: true });
    try {
      if (!findJava()) {
        state.message = 'Downloading Java (needed by LanguageTool)…';
        const meta = await (await fetch(jreQuery())).json();
        const pkg = meta?.[0]?.binary?.package;
        if (!pkg?.link) throw new Error('Could not find a Java download for this computer.');
        const file = path.join(tmp, pkg.name);
        await download(pkg.link, file, 'Java', pkg.checksum);
        state.message = 'Unpacking Java…';
        fs.rmSync(path.join(LT_DIR, 'jre'), { recursive: true, force: true });
        extract(file, path.join(LT_DIR, 'jre'));
        fs.rmSync(file, { force: true });
        if (!bundledJava()) throw new Error('Java was downloaded but could not be found after unpacking.');
      }
      if (!findServerJar()) {
        state.message = 'Downloading LanguageTool…';
        const file = path.join(tmp, 'LanguageTool-stable.zip');
        await download(LT_ZIP_URL, file, 'LanguageTool');
        state.message = 'Unpacking LanguageTool…';
        extract(file, LT_DIR);
        fs.rmSync(file, { force: true });
        if (!findServerJar()) throw new Error('LanguageTool was downloaded but could not be found after unpacking.');
      }
      fs.rmSync(tmp, { recursive: true, force: true });
      state.progress = null;
      state.phase = 'stopped';
      state.message = '';
      await start();
    } catch (e) {
      state.phase = 'error';
      state.progress = null;
      const detail = e?.cause?.code || e?.cause?.message || '';
      state.message = /fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|ECONNREFUSED/i.test(`${detail} ${e.message}`)
        ? `Could not download LanguageTool. Check the internet connection and try again.${detail ? ` (${detail})` : ''}`
        : e.message;
    } finally {
      installJob = null;
    }
  })();
  return installJob;
}

// ------------------------------------------------------------------ server process

function baseUrl() {
  const s = getSettings();
  if (s.languageToolUrl) return s.languageToolUrl.replace(/\/+$/, '');
  return `http://127.0.0.1:${state.port || s.languageToolPort || 8081}`;
}

async function ping(url = baseUrl(), timeoutMs = 1500) {
  try {
    const r = await fetch(`${url}/v2/languages`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch { return false; }
}

let startJob = null;
export function start() {
  if (startJob) return startJob;
  startJob = (async () => {
    const s = getSettings();
    if (s.languageToolUrl) {
      state.phase = (await ping()) ? 'running' : 'error';
      state.message = state.phase === 'error' ? `No LanguageTool server answers at ${s.languageToolUrl}.` : '';
      return;
    }
    const port = Number(s.languageToolPort) || 8081;
    state.port = port;
    if (await ping()) { state.phase = 'running'; state.message = ''; return; } // already running (e.g. from an earlier session)
    const server = findServerJar();
    const java = findJava();
    if (!server || !java) { state.phase = 'idle'; return; }
    state.phase = 'starting';
    state.message = 'Starting LanguageTool…';
    state.version = server.version;
    // No windowsHide: Java then shares Folio's console window, so closing that window stops it too.
    const child = spawn(java, ['-Xms128m', '-Xmx1500m', '-cp', server.jar, 'org.languagetool.server.HTTPServer', '--port', String(port)], {
      cwd: server.dir, env: cleanJavaEnv(), stdio: ['ignore', 'ignore', 'pipe'],
    });
    state.child = child;
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
    child.on('exit', (code) => {
      if (state.child !== child) return;
      state.child = null;
      if (state.phase !== 'stopped') {
        state.phase = 'error';
        state.message = /Address already in use|BindException/i.test(stderr)
          ? `Port ${port} is used by another program. Change "LanguageTool port" in Settings.`
          : `LanguageTool stopped unexpectedly (code ${code}). ${stderr.split('\n').filter(Boolean).slice(-1)[0] || ''}`;
      }
    });
    for (let i = 0; i < 120 && state.child === child; i++) {
      if (await ping(baseUrl(), 1000)) { state.phase = 'running'; state.message = ''; return; }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (state.phase === 'starting') { state.phase = 'error'; state.message = 'LanguageTool did not start within a minute.'; }
  })().finally(() => { startJob = null; });
  return startJob;
}

export function stop() {
  state.phase = 'stopped';
  if (state.child) { state.child.kill(); state.child = null; }
}

for (const sig of ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    if (state.child) { try { state.child.kill(); } catch { /* already gone */ } }
    if (sig !== 'exit') process.exit(0);
  });
}

/** Called when Folio starts and whenever the LanguageTool settings change. */
export async function applySettings() {
  const s = getSettings();
  if (!s.languageToolEnabled) { if (state.child) stop(); else if (state.phase !== 'installing') state.phase = 'stopped'; return; }
  if (state.phase === 'running' || state.phase === 'starting' || state.phase === 'installing') return;
  if (s.languageToolUrl || isInstalled()) await start();
  else state.phase = 'idle';
}

export function status() {
  const s = getSettings();
  return {
    enabled: s.languageToolEnabled,
    installed: Boolean(s.languageToolUrl) || isInstalled(),
    phase: state.phase,
    message: state.message,
    progress: state.progress,
    version: state.version || findServerJar()?.version || null,
    folder: LT_DIR,
  };
}

export const isRunning = () => state.phase === 'running';

// ------------------------------------------------------------------ checking

// Rules that do not make sense for LaTeX source or that Harper already covers (spelling, with your dictionary).
const ALWAYS_OFF = [
  'WHITESPACE_RULE', 'CONSECUTIVE_SPACES', 'EN_QUOTES', 'DASH_RULE', 'MORFOLOGIK_RULE_EN_US', 'MORFOLOGIK_RULE_EN_GB',
  'MORFOLOGIK_RULE_EN_CA', 'MORFOLOGIK_RULE_EN_AU', 'MORFOLOGIK_RULE_EN_NZ', 'MORFOLOGIK_RULE_EN_ZA',
  'HUNSPELL_RULE', 'COMMA_PARENTHESIS_WHITESPACE', 'UNLIKELY_OPENING_PUNCTUATION', 'PUNCTUATION_PARAGRAPH_END',
  'EN_UNPAIRED_BRACKETS', 'EN_UNPAIRED_QUOTES', 'WORD_REPEAT_BEGINNING_RULE', 'SENTENCE_WHITESPACE',
];

const LANG = { American: 'en-US', British: 'en-GB', Canadian: 'en-CA', Australian: 'en-AU', Indian: 'en-US' };

/** How a hidden LaTeX fragment should read inside a sentence. */
export function interpretMarkup(raw) {
  const lead = /^[~\s]/.test(raw) || raw.includes('\n') ? ' ' : '';
  const body = raw.replace(/^[~\s]+/, '');
  if (/^\\(?:citet|textcite|citeauthor|Citet|Textcite|Citeauthor)\b/.test(body)) return `${lead}Smith et al.`;
  if (/^\\(?:[cC]ref|autoref)\b/.test(body)) return `${lead}Section 1`;
  if (/^\\(?:ref|eqref|pageref|vref|nameref)\b/.test(body)) return `${lead}1`;
  if (/^(?:\$|\\\(|\\\[|\\begin\{(?:equation|align|gather|multline|math|displaymath))/.test(body)) return `${lead}X`;
  if (/^\\(?:cite|citep|parencite|autocite|footcite)\b/.test(body)) return lead;
  if (/^\\(?:url|href)\b/.test(body)) return `${lead}example.com`;
  return lead;
}

/** Split a paragraph [from, to) into LanguageTool annotation parts: prose as text, hidden LaTeX as markup. */
export function annotate(src, masked, from, to) {
  const parts = [];
  let k = from;
  while (k < to) {
    const isMarkup = masked[k] === 1;
    let j = k;
    while (j < to && (masked[j] === 1) === isMarkup) j++;
    const piece = src.slice(k, j);
    parts.push(isMarkup ? { markup: piece, interpretAs: interpretMarkup(piece) } : { text: piece });
    k = j;
  }
  return parts;
}

const cache = new Map(); // paragraph source -> results relative to the paragraph
let cacheKey = '';

/**
 * Check paragraphs with LanguageTool. `paragraphs` are [from, to) ranges in `src`.
 * Returns diagnostics with absolute offsets, or null if LanguageTool is not available.
 */
export async function checkParagraphs(src, masked, paragraphs) {
  if (!getSettings().languageToolEnabled || state.phase !== 'running') return null;
  const s = getSettings();
  const disabled = s.disabledRules.filter((r) => r.startsWith('LT:')).map((r) => r.slice(3));
  // Turned-off rules are still requested, then marked: their results hide Harper's duplicate warnings at the
  // same spot, so "Turn off this check" really silences that warning. Numbered variants (IT_IS, IT_IS_2) go together.
  const off = new Set(disabled.map((r) => r.replace(/_\d+$/, '')));
  const key = JSON.stringify([s.dialect, s.languageToolPicky]);
  if (key !== cacheKey) { cache.clear(); cacheKey = key; }

  const todo = paragraphs.filter(([a, b]) => !cache.has(src.slice(a, b)));
  // Send uncached paragraphs in batches of ~30,000 characters, separated by blank lines.
  for (let i = 0; i < todo.length;) {
    const batch = [];
    let size = 0;
    while (i < todo.length && (size < 30000 || !batch.length)) { batch.push(todo[i]); size += todo[i][1] - todo[i][0]; i++; }
    const annotation = [];
    const starts = [];
    let pos = 0;
    batch.forEach(([a, b], n) => {
      if (n) { annotation.push({ text: '\n\n' }); pos += 2; }
      starts.push(pos);
      annotation.push(...annotate(src, masked, a, b));
      pos += b - a;
    });
    const body = new URLSearchParams({
      data: JSON.stringify({ annotation }),
      language: LANG[s.dialect] || 'en-US',
      level: s.languageToolPicky ? 'picky' : 'default',
      disabledRules: ALWAYS_OFF.join(','),
    });
    let result;
    try {
      const res = await fetch(`${baseUrl()}/v2/check`, { method: 'POST', body, signal: AbortSignal.timeout(30000) });
      if (!res.ok) return null;
      result = await res.json();
    } catch { return null; }
    const perPara = batch.map(() => []);
    for (const m of result.matches || []) {
      let p = starts.length - 1;
      while (p > 0 && starts[p] > m.offset) p--;
      const rel = m.offset - starts[p];
      const [a, b] = batch[p];
      if (rel < 0 || rel + m.length > b - a) continue;
      const type = m.rule?.issueType || '';
      const isStyle = /style|register|locale-violation/.test(type) || /STYLE|REDUNDANCY|PLAIN_ENGLISH|WIKIPEDIA/.test(m.rule?.category?.id || '');
      perPara[p].push({
        from: rel,
        to: rel + m.length,
        rule: `LT:${m.rule.id}`,
        kind: m.rule?.category?.name || 'Grammar',
        source: isStyle ? 'style' : 'grammar',
        engine: 'LanguageTool',
        severity: isStyle ? 'info' : 'warning',
        message: m.message,
        suggestions: (m.replacements || []).slice(0, 5).map((r) => ({ label: r.value || 'Remove', from: rel, to: rel + m.length, insert: r.value })),
      });
    }
    batch.forEach(([a, b], n) => cache.set(src.slice(a, b), perPara[n]));
    if (cache.size > 6000) cache.clear();
  }

  const out = [];
  for (const [a, b] of paragraphs) {
    for (const d of cache.get(src.slice(a, b)) || []) {
      out.push({ ...d, off: off.has(d.rule.slice(3).replace(/_\d+$/, '')), from: a + d.from, to: a + d.to, suggestions: d.suggestions.map((x) => ({ ...x, from: a + x.from, to: a + x.to })) });
    }
  }
  return out;
}
