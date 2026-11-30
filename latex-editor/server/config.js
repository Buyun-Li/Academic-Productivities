// App settings and data locations.
// Everything Folio stores (settings, your dictionary, your style rules, build output)
// lives in one folder: %APPDATA%\Folio on Windows, ~/.folio elsewhere.
// Override with the FOLIO_HOME environment variable.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const APP_DIR = process.env.FOLIO_HOME
  || (process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Folio')
    : path.join(os.homedir(), '.folio'));

export const SETTINGS_FILE = path.join(APP_DIR, 'settings.json');
export const DICTIONARY_FILE = path.join(APP_DIR, 'dictionary.txt');
export const RULES_FILE = path.join(APP_DIR, 'style-rules.json');
export const PROJECT_META_FILE = path.join(APP_DIR, 'projects.json');
export const BUILD_DIR = path.join(APP_DIR, 'build');

const DEFAULTS = {
  workspaceDir: path.join(os.homedir(), 'Documents', 'FolioProjects'),
  overleafToken: '',
  gitUserName: 'Folio',
  gitUserEmail: 'folio@localhost',
  engine: 'pdflatex',          // pdflatex | xelatex | lualatex
  compileMethod: 'auto',       // auto (latexmk if it works) | direct (engine + bibtex/biber)
  texBinDir: '',               // folder with pdflatex etc. if it is not on PATH
  dialect: 'American',         // American | British | Canadian | Australian | Indian
  vimMode: false,
  fontSize: 14,
  checkerEnabled: true,
  disabledRules: [],           // grammar rule names turned off by the user (LanguageTool ones start with "LT:")
  languageToolEnabled: true,   // used once installed (Settings > Writing checker > Install LanguageTool)
  languageToolPicky: true,     // extra style suggestions (wordiness, redundancy, formal register)
  languageToolPort: 8081,
  languageToolUrl: '',         // advanced: use an existing LanguageTool server on this computer instead
  valeEnabled: true,           // used once installed (Settings > Writing checker > Install Vale)
  valePackages: ['proselint', 'write-good'],
  valeAiTellsInDocument: false, // also flag AI-style phrasing in your own text (rewrites are always checked)
  valeRules: {},               // per-rule on/off choices, e.g. { "write-good.Passive": true }
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'llama3.1:8b',
  port: 4417,
};

export const DEFAULT_STYLE_RULES = [
  { pattern: '\\butili[sz](e|es|ed|ing)\\b', flags: 'gi', message: 'Plainer: "use".', replacement: 'use' },
  { pattern: '\\bin order to\\b', flags: 'gi', message: 'Usually "to" is enough.', replacement: 'to' },
  { pattern: '\\bdue to the fact that\\b', flags: 'gi', message: 'Wordy: try "because".', replacement: 'because' },
  { pattern: '\\ba (large|great) number of\\b', flags: 'gi', message: 'Wordy: try "many".', replacement: 'many' },
  { pattern: '\\bit is (worth noting|important to note) that\\s*', flags: 'gi', message: 'Filler phrase; consider deleting.', replacement: '' },
  { pattern: '\\bvery\\b', flags: 'gi', message: '"very" rarely adds meaning in academic prose.' },
  { pattern: '\\b(obviously|clearly|trivially)\\b', flags: 'gi', message: 'Readers may not find it obvious; consider removing.' },
  { pattern: '[^,\\s]\\s+which\\b', flags: 'g', message: 'No comma before "which": if the clause is restrictive, "that" is usual.', highlight: 'which' },
  { pattern: '\\bin this paper,? we\\b', flags: 'gi', message: 'Consider a more direct opening: "We ..."' },
];

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJSON(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

export function ensureAppDir() {
  fs.mkdirSync(APP_DIR, { recursive: true });
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  if (!fs.existsSync(DICTIONARY_FILE)) {
    fs.writeFileSync(DICTIONARY_FILE, '# Your personal dictionary: one word per line. Lines starting with # are ignored.\n');
  }
  if (!fs.existsSync(RULES_FILE)) writeJSON(RULES_FILE, DEFAULT_STYLE_RULES);
  const s = getSettings();
  fs.mkdirSync(s.workspaceDir, { recursive: true });
}

export function getSettings() {
  return { ...DEFAULTS, ...readJSON(SETTINGS_FILE, {}) };
}

export function updateSettings(patch) {
  const current = readJSON(SETTINGS_FILE, {});
  const allowed = Object.keys(DEFAULTS);
  for (const [k, v] of Object.entries(patch)) {
    if (allowed.includes(k)) current[k] = v;
  }
  writeJSON(SETTINGS_FILE, current);
  return getSettings();
}

/** Settings safe to send to the browser (the Overleaf token never leaves the server). */
export function publicSettings() {
  const { overleafToken, ...rest } = getSettings();
  return { ...rest, hasOverleafToken: Boolean(overleafToken) };
}

// ---- Personal dictionary ----
export function readDictionary() {
  try {
    return fs.readFileSync(DICTIONARY_FILE, 'utf8')
      .split(/\r?\n/).map((w) => w.trim()).filter((w) => w && !w.startsWith('#'));
  } catch { return []; }
}

export function writeDictionary(words) {
  const unique = [...new Set(words.map((w) => w.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  fs.writeFileSync(DICTIONARY_FILE,
    '# Your personal dictionary: one word per line. Lines starting with # are ignored.\n' + unique.join('\n') + '\n');
  return unique;
}

// ---- Style rules ----
export function readRulesText() {
  try { return fs.readFileSync(RULES_FILE, 'utf8'); } catch { return JSON.stringify(DEFAULT_STYLE_RULES, null, 2); }
}

export function writeRulesText(text) {
  const parsed = JSON.parse(text); // throws on bad JSON; caller reports it
  if (!Array.isArray(parsed)) throw new Error('Style rules must be a JSON list.');
  for (const [i, r] of parsed.entries()) {
    if (typeof r.pattern !== 'string' || typeof r.message !== 'string') {
      throw new Error(`Rule ${i + 1} needs a "pattern" and a "message".`);
    }
    new RegExp(r.pattern, r.flags || 'g'); // throws on a bad pattern
  }
  fs.writeFileSync(RULES_FILE, JSON.stringify(parsed, null, 2));
  return parsed;
}

// ---- Per-project metadata (main file, linked response letter) ----
export function getProjectMeta(name) {
  return readJSON(PROJECT_META_FILE, {})[name] || {};
}

export function setProjectMeta(name, patch) {
  const all = readJSON(PROJECT_META_FILE, {});
  all[name] = { ...(all[name] || {}), ...patch };
  writeJSON(PROJECT_META_FILE, all);
  return all[name];
}
