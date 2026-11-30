// Vale (https://vale.sh): a prose style checker driven by rule packages.
// Folio downloads the official Vale program once (a single small file, checksum-verified) and
// ships three open-source rule packages in vale-styles/ (see THIRD_PARTY_NOTICES.md):
//   proselint   - usage advice from style guides: clichés, redundancy, misused words (BSD-3)
//   write-good  - wordiness, "There is/are", sentence-opening "So", lexical illusions (MIT)
//   ai-tells    - phrasing typical of AI-generated text (MIT); used to check rewrite suggestions,
//                 and optionally your own text.
// Vale reads Folio's prose-only version of the document (LaTeX already hidden), so positions match.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { APP_DIR, getSettings } from '../config.js';
import { download, fetchText, extract, explainDownloadError } from '../download.js';

export const VALE_VERSION = '3.29.0';
export const VALE_DIR = path.join(APP_DIR, 'vale');
const BUNDLED_STYLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'vale-styles');
const STYLES_DIR = path.join(VALE_DIR, 'styles');
const BUNDLE_STAMP = 'proselint@da570fb write-good@4f4bd93 ai-tells@51f646e';
const IS_WIN = process.platform === 'win32';
export const PACKAGES = ['proselint', 'write-good', 'ai-tells'];

// Rules that are off unless you turn them on (Settings > Writing checker > Vale rules).
export const DEFAULT_OFF = new Set([
  // Not useful for LaTeX papers: LaTeX handles quotes, spacing and dashes; TODO notes are normal in drafts.
  'proselint.CurlyQuotes', 'proselint.Annotations', 'proselint.SentenceSpacing', 'proselint.SentenceSpacingMixed',
  'proselint.DateSpacing', 'proselint.Currency', 'proselint.Copyright', 'proselint.Trademark', 'proselint.RegisteredTrademark',
  'proselint.Multiplication', 'proselint.Ellipsis', 'proselint.Exclamation',
  // Too strict for academic writing: "a priori", "naive", and Folio already flags "very" more politely.
  'proselint.Latin', 'proselint.Diacritical', 'proselint.Very',
  // write-good rules that flag normal academic prose (every "is", passive voice in methods, "many").
  'write-good.E-Prime', 'write-good.Passive', 'write-good.Adverbs', 'write-good.Weasel',
]);

// When checking your own text for AI-style phrasing, skip conventions that are normal in papers.
const AI_TELLS_SKIP_FOR_PAPERS = [
  'FormalTransitions', 'SemicolonUsage', 'ColonUsage', 'DoubleHyphen', 'SequencingMarkers', 'ConclusionMarkers',
  'StructureAnnouncements', 'SelfReference', 'ListIntroductions', 'AnnouncementHeadings', 'ExplainerHeadings',
  'MarketingHeadings', 'MicDropHeadings', 'WrapUpHeadings', 'FormalRegister', 'HouseStyle', 'NounString',
  'ScopePartition', 'LabelAndExplain', 'BareNames',
].map((r) => `ai-tells.${r}`);

const state = { phase: 'idle', message: '', progress: null };

// ------------------------------------------------------------------ install

function binaryPath() { return path.join(VALE_DIR, 'bin', IS_WIN ? 'vale.exe' : 'vale'); }

function valeVersion(bin) {
  const r = spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (r.error || r.status !== 0) return null;
  const m = r.stdout.match(/(\d+)\.(\d+)\.(\d+)|master/);
  return m ? m[0] : null;
}

let found; // cached result of findVale (undefined = not looked yet)
/** Folio's own Vale, else one already installed on this computer (Vale 3+). */
export function findVale() {
  if (found === undefined) found = locateVale();
  return found;
}
function locateVale() {
  const own = binaryPath();
  if (fs.existsSync(own) && valeVersion(own)) return own;
  const v = valeVersion('vale');
  if (v && (v === 'master' || Number(v.split('.')[0]) >= 3)) return 'vale';
  return null;
}

function assetName() {
  const os = IS_WIN ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
  const arch = process.arch === 'arm64' ? 'arm64' : '64-bit';
  return `vale_${VALE_VERSION}_${os}_${arch}.${IS_WIN ? 'zip' : 'tar.gz'}`;
}

/** Copy the bundled rule packages into Folio's data folder (other packages you add there are left alone). */
function syncStyles() {
  const stamp = path.join(STYLES_DIR, '.folio-bundle');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === BUNDLE_STAMP) return;
  fs.mkdirSync(STYLES_DIR, { recursive: true });
  for (const pkg of [...PACKAGES, 'config']) {
    fs.rmSync(path.join(STYLES_DIR, pkg), { recursive: true, force: true });
    fs.cpSync(path.join(BUNDLED_STYLES, pkg), path.join(STYLES_DIR, pkg), { recursive: true });
  }
  fs.writeFileSync(stamp, BUNDLE_STAMP);
}

let installJob = null;
export function install() {
  if (installJob) return installJob;
  installJob = (async () => {
    state.phase = 'installing';
    state.message = 'Downloading Vale…';
    try {
      const base = process.env.FOLIO_VALE_DOWNLOAD_BASE || `https://github.com/vale-cli/vale/releases/download/v${VALE_VERSION}`;
      const name = assetName();
      const sums = await fetchText(`${base}/vale_${VALE_VERSION}_checksums.txt`);
      const line = sums.split('\n').find((l) => l.trim().endsWith(` ${name}`) || l.trim().endsWith(`*${name}`));
      if (!line) throw new Error(`No Vale ${VALE_VERSION} download for this computer (${name}).`);
      const sha256 = line.trim().split(/\s+/)[0];
      const tmp = path.join(VALE_DIR, 'download', name);
      state.progress = {};
      await download(`${base}/${name}`, tmp, { label: 'Vale', sha256, progress: state.progress });
      state.message = 'Unpacking Vale…';
      fs.rmSync(path.join(VALE_DIR, 'bin'), { recursive: true, force: true });
      extract(tmp, path.join(VALE_DIR, 'bin'));
      fs.rmSync(path.join(VALE_DIR, 'download'), { recursive: true, force: true });
      if (!IS_WIN) fs.chmodSync(binaryPath(), 0o755);
      if (!valeVersion(binaryPath())) throw new Error('Vale was downloaded but does not run on this computer.');
      found = undefined;
      syncStyles();
      state.phase = 'ready';
      state.message = '';
    } catch (e) {
      state.phase = 'error';
      state.message = explainDownloadError(e, 'Vale');
    } finally {
      state.progress = null;
      installJob = null;
    }
  })();
  return installJob;
}

export function status() {
  const bin = findVale();
  const s = getSettings();
  if (bin && state.phase !== 'installing') { state.phase = 'ready'; }
  return {
    enabled: s.valeEnabled,
    installed: Boolean(bin),
    phase: state.phase,
    message: state.message,
    progress: state.progress,
    version: bin ? valeVersion(bin) : null,
    packages: PACKAGES,
    stylesFolder: STYLES_DIR,
  };
}

// ------------------------------------------------------------------ configuration

/** Is a rule on, given the defaults above and your choices in Settings (valeRules: { "pkg.Rule": true|false }). */
export function ruleEnabled(rule, overrides = getSettings().valeRules || {}) {
  if (rule in overrides) return Boolean(overrides[rule]);
  return !DEFAULT_OFF.has(rule);
}

/** All rules in the bundled packages, for the Settings list. */
export function listRules() {
  const overrides = getSettings().valeRules || {};
  const out = [];
  for (const pkg of PACKAGES) {
    const dir = path.join(BUNDLED_STYLES, pkg);
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.yml')).sort()) {
      const name = `${pkg}.${f.replace(/\.yml$/, '')}`;
      const text = fs.readFileSync(path.join(dir, f), 'utf8');
      const message = (text.match(/^message:\s*["']?(.*?)["']?\s*$/m) || [])[1] || '';
      out.push({ name, package: pkg, message: message.replace(/%\[?\d?\]?s/g, '…').replace(/''/g, "'"), enabled: ruleEnabled(name, overrides) });
    }
  }
  return out;
}

const toPosix = (p) => p.split(path.sep).join('/');

function writeIni(file, styles, overrides, extraOff = []) {
  const lines = [
    `StylesPath = ${toPosix(STYLES_DIR)}`,
    'MinAlertLevel = suggestion',
    '',
    '[*.txt]',
    `BasedOnStyles = ${styles.join(', ')}`,
  ];
  for (const pkg of styles) {
    const dir = path.join(STYLES_DIR, pkg);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.yml'))) {
      const rule = `${pkg}.${f.replace(/\.yml$/, '')}`;
      if (extraOff.includes(rule) || !ruleEnabled(rule, overrides)) lines.push(`${rule} = NO`);
    }
  }
  const content = `${lines.join('\n')}\n`;
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return content;
}

function documentConfig() {
  const s = getSettings();
  const styles = PACKAGES.filter((p) => p !== 'ai-tells' && (s.valePackages || []).includes(p));
  if (s.valeAiTellsInDocument) styles.push('ai-tells');
  if (!styles.length) return null;
  syncStyles();
  const file = path.join(VALE_DIR, 'folio-document.ini');
  const content = writeIni(file, styles, s.valeRules || {}, AI_TELLS_SKIP_FOR_PAPERS);
  return { file, key: content };
}

function rewriteConfig() {
  syncStyles();
  const file = path.join(VALE_DIR, 'folio-rewrite.ini');
  // For rewrites every AI-phrasing rule applies (only phrases the model added are reported), except
  // LaTeX's "--" for number ranges.
  writeIni(file, ['ai-tells'], {}, ['ai-tells.DoubleHyphen']);
  return file;
}

// ------------------------------------------------------------------ running

function runVale(bin, configFile, text) {
  return new Promise((resolve) => {
    const child = spawn(bin, ['--config', configFile, '--output=JSON', '--no-exit', '--ext=.txt'], { windowsHide: true, cwd: VALE_DIR });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), 30000);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const json = JSON.parse(out || '{}');
        resolve(Object.values(json).flat());
      } catch {
        state.message = (err || out).slice(0, 300);
        resolve(null);
      }
    });
    child.stdin.end(text);
  });
}

// Vale reports line + 1-based, inclusive character columns (Unicode characters, not UTF-16 units).
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}
function columnToOffset(text, lineStart, column) {
  let i = lineStart;
  for (let c = 1; c < column && i < text.length && text[i] !== '\n'; c++) i += text.codePointAt(i) > 0xffff ? 2 : 1;
  return i;
}
function alertRange(text, starts, a) {
  const ls = starts[a.Line - 1];
  if (ls === undefined || !Array.isArray(a.Span)) return null;
  const from = columnToOffset(text, ls, a.Span[0]);
  let to = columnToOffset(text, ls, a.Span[1]);
  to += text.codePointAt(to) > 0xffff ? 2 : 1; // inclusive end
  return to > from ? { from, to: Math.min(to, text.length) } : null;
}

function suggestionsOf(a, from, to) {
  const fromAction = a.Action?.Name === 'replace' ? a.Action.Params || [] : [];
  const list = (a.Suggestions && a.Suggestions.length ? a.Suggestions : fromAction).filter((x) => typeof x === 'string');
  const out = list.slice(0, 4).map((r) => ({ label: r || 'Remove', from, to, insert: r }));
  if (!out.length && a.Action?.Name === 'remove') out.push({ label: 'Remove', from, to, insert: '' });
  return out;
}

const cache = new Map();
let cacheKey = '';

/**
 * Check paragraphs of Folio's prose-only text with Vale. `paragraphs` are [from, to) ranges.
 * Returns diagnostics with absolute offsets, or null if Vale is off or not installed.
 */
export async function checkParagraphs(maskedText, paragraphs) {
  const s = getSettings();
  if (!s.valeEnabled) return null;
  const bin = findVale();
  if (!bin) return null;
  const cfg = documentConfig();
  if (!cfg) return [];
  if (cfg.key !== cacheKey) { cache.clear(); cacheKey = cfg.key; }

  const todo = paragraphs.filter(([a, b]) => !cache.has(maskedText.slice(a, b)));
  if (todo.length) {
    const pieces = todo.map(([a, b]) => maskedText.slice(a, b));
    const batch = pieces.join('\n\n');
    const starts = [];
    let pos = 0;
    for (const p of pieces) { starts.push(pos); pos += p.length + 2; }
    const alerts = await runVale(bin, cfg.file, batch);
    if (!alerts) return null;
    const ls = lineStarts(batch);
    const per = pieces.map(() => []);
    for (const a of alerts) {
      const r = alertRange(batch, ls, a);
      if (!r) continue;
      let p = starts.length - 1;
      while (p > 0 && starts[p] > r.from) p--;
      const from = r.from - starts[p];
      const to = r.to - starts[p];
      if (to > pieces[p].length) continue;
      const pkg = a.Check.split('.')[0];
      per[p].push({
        from, to,
        rule: `Vale:${a.Check}`,
        kind: 'Style',
        source: 'style',
        engine: `Vale · ${pkg}`,
        severity: 'info',
        message: a.Message,
        suggestions: suggestionsOf(a, from, to),
      });
    }
    pieces.forEach((p, n) => cache.set(p, per[n]));
    if (cache.size > 6000) cache.clear();
  }
  const out = [];
  for (const [a, b] of paragraphs) {
    for (const d of cache.get(maskedText.slice(a, b)) || []) {
      out.push({ ...d, from: a + d.from, to: a + d.to, suggestions: d.suggestions.map((x) => ({ ...x, from: a + x.from, to: a + x.to })) });
    }
  }
  return out;
}

/** AI-style phrasing in a piece of prose: [{ rule, match, message, from, to }], or null without Vale. */
export async function aiTells(proseText) {
  const bin = findVale();
  if (!bin) return null;
  const alerts = await runVale(bin, rewriteConfig(), proseText);
  if (!alerts) return null;
  const ls = lineStarts(proseText);
  return alerts.map((a) => {
    const r = alertRange(proseText, ls, a);
    return r ? { rule: a.Check, match: proseText.slice(r.from, r.to), message: a.Message, ...r } : null;
  }).filter(Boolean);
}
