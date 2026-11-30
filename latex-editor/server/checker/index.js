// The local writing checker: grammar + spelling (Harper, runs offline) and your own style rules.
// Nothing is sent over the network.
import { LocalLinter, Dialect } from 'harper.js';
import { binaryInlined } from 'harper.js/binaryInlined';
import { maskLatex, touchesMasked } from './latex-text.js';
import * as languageTool from './languagetool.js';
import * as vale from './vale.js';
import fs from 'node:fs';
import { getSettings, readDictionary, readRulesText } from '../config.js';

const ACADEMIC_WORDS = fs.readFileSync(new URL('./academic-words.txt', import.meta.url), 'utf8')
  .split(/\r?\n/).map((w) => w.trim()).filter((w) => w && !w.startsWith('#'));

// Never offer these as spelling suggestions (the general-purpose word list includes them).
const BLOCKED_SUGGESTIONS = /^(dip)?shit|fuck|cunt|bitch|bastard|whore|slut|dick(head)?s?$|cock|piss|wank|twat|nigg|fag|retard/i;

const allWords = () => [...ACADEMIC_WORDS, ...readDictionary()];
let acceptedCache = { at: 0, set: new Set() };
function acceptedWords() {
  if (Date.now() - acceptedCache.at > 5000) acceptedCache = { at: Date.now(), set: new Set(allWords()) };
  return acceptedCache.set;
}

let linter = null;
let linterReady = null;
let configKey = '';
const cache = new Map(); // paragraph text -> lints (relative offsets)
const CACHE_LIMIT = 4000;

function dialectOf(name) {
  return Dialect[name] ?? Dialect.American;
}

async function getLinter() {
  const s = getSettings();
  const key = JSON.stringify([s.dialect, s.disabledRules]);
  if (!linterReady) {
    linterReady = (async () => {
      linter = new LocalLinter({ binary: binaryInlined, dialect: dialectOf(s.dialect) });
      await linter.setup();
      await linter.importWords(allWords());
    })();
  }
  await linterReady;
  if (key !== configKey) {
    await linter.setDialect(dialectOf(s.dialect));
    const config = await linter.getLintConfig();
    for (const rule of Object.keys(config)) config[rule] = s.disabledRules.includes(rule) ? false : null;
    await linter.setLintConfig(config);
    configKey = key;
    cache.clear();
  }
  return linter;
}

/** Warm up the grammar engine in the background so the first check is quick. */
export function warmUp() { getLinter().catch((e) => console.error('Grammar checker failed to start:', e)); }

export async function reloadDictionary() {
  const l = await getLinter();
  await l.clearWords();
  await l.importWords(allWords());
  cache.clear();
}

export async function addWords(words) {
  const l = await getLinter();
  await l.importWords(words);
  cache.clear();
}

export async function listRules() {
  const l = await getLinter();
  const descriptions = await l.getLintDescriptions?.().catch(() => ({})) ?? {};
  const disabled = new Set(getSettings().disabledRules);
  return Object.keys(await l.getLintConfig()).sort().map((name) => ({
    name, description: descriptions[name] || '', enabled: !disabled.has(name),
  }));
}

// Harper reports positions in Unicode characters; JavaScript strings count UTF-16 units.
function codePointToUtf16(text) {
  if (!/[\uD800-\uDFFF]/.test(text)) return (i) => i;
  const map = [];
  let u = 0;
  for (const ch of text) { map.push(u); u += ch.length; }
  map.push(u);
  return (i) => map[Math.min(i, map.length - 1)];
}

const SEVERITY = { Spelling: 'error', Typo: 'error' };

async function lintParagraph(l, para) {
  if (cache.has(para)) return cache.get(para);
  const conv = codePointToUtf16(para);
  const organized = await l.organizedLints(para, { language: 'plaintext' });
  const results = [];
  for (const [rule, lints] of Object.entries(organized)) {
    for (const lint of lints) {
      const span = lint.span();
      const from = conv(span.start);
      const to = conv(span.end);
      const kind = lint.lint_kind();
      results.push({
        from, to, rule, kind,
        source: kind === 'Spelling' ? 'spelling' : 'grammar',
        engine: 'Harper',
        severity: SEVERITY[kind] || 'warning',
        message: lint.message(),
        suggestions: lint.suggestions().filter((sg) => !BLOCKED_SUGGESTIONS.test(sg.get_replacement_text())).slice(0, 6).map((sg) => {
          const kindNum = sg.kind();
          const text = sg.get_replacement_text();
          // 0 replace, 1 remove, 2 insert after
          if (kindNum === 1) return { label: 'Remove', from, to, insert: '' };
          if (kindNum === 2) return { label: `Insert "${text}"`, from: to, to, insert: text };
          return { label: text, from, to, insert: text };
        }),
      });
    }
  }
  if (cache.size > CACHE_LIMIT) cache.clear();
  cache.set(para, results);
  return results;
}

let compiledRules = null;
let compiledRulesText = null;
function styleRules() {
  const text = readRulesText();
  if (text !== compiledRulesText) {
    compiledRulesText = text;
    try {
      compiledRules = JSON.parse(text).flatMap((r) => {
        try {
          const flags = (r.flags || 'g').includes('g') ? (r.flags || 'g') : `${r.flags}g`;
          return [{ ...r, re: new RegExp(r.pattern, flags) }];
        } catch { return []; }
      });
    } catch { compiledRules = []; }
  }
  return compiledRules;
}

function applyStyleRules(text, masked) {
  const out = [];
  for (const rule of styleRules()) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text))) {
      if (m[0].length === 0) { rule.re.lastIndex++; continue; }
      let from = m.index;
      let to = m.index + m[0].length;
      if (rule.highlight) {
        const at = m[0].toLowerCase().lastIndexOf(rule.highlight.toLowerCase());
        if (at >= 0) { from = m.index + at; to = from + rule.highlight.length; }
      }
      if (touchesMasked(masked, from, to)) continue;
      const suggestions = typeof rule.replacement === 'string'
        ? [{ label: rule.replacement === '' ? 'Remove' : rule.replacement, from, to, insert: matchCase(text.slice(from, to), rule.replacement) }]
        : [];
      out.push({ from, to, rule: `style: ${rule.pattern}`, kind: 'Style', source: 'style', engine: 'your style rules', severity: 'info', message: rule.message, suggestions });
    }
  }
  return out;
}

function matchCase(original, replacement) {
  if (replacement && original[0] && original[0] === original[0].toUpperCase() && original[0] !== original[0].toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

// "Sentence should start with a capital" is wrong after abbreviations that end with a full stop.
const ABBREVIATION_BEFORE = /(?:^|[\s(])(?:fig|figs|eq|eqs|sec|secs|ch|chap|thm|lem|prop|cor|def|defn|alg|tab|app|appx|ref|refs|ex|no|nos|vol|pp|al|e\.g|i\.e|cf|vs|etc|resp|approx|ca|resp|w\.r\.t|viz|esp|incl)\.\s*$/i;
const CAPITALIZATION_RULES = /^(SentenceCapitalization|LT:UPPERCASE_SENTENCE_START)$/;
function falseCapitalization(d, text) {
  if (!CAPITALIZATION_RULES.test(d.rule)) return false;
  return ABBREVIATION_BEFORE.test(text.slice(Math.max(0, d.from - 40), d.from));
}

/**
 * Check a LaTeX document. Returns diagnostics with offsets into the original text.
 * Paragraphs are cached, so re-checking after a small edit only re-checks that paragraph.
 */
export async function checkLatex(source) {
  const l = await getLinter();
  const { text, masked } = maskLatex(source);
  const diagnostics = [];
  const paraRe = /\n[ \t\r]*\n/g;
  let start = 0;
  const spans = [];
  let m;
  while ((m = paraRe.exec(text))) { spans.push([start, m.index]); start = m.index + m[0].length; }
  spans.push([start, text.length]);

  const prose = spans.filter(([a, b]) => /[A-Za-z]{2}/.test(text.slice(a, b)));
  const ltPromise = languageTool.checkParagraphs(source, masked, prose); // these run alongside Harper
  const valePromise = vale.checkParagraphs(text, prose);

  for (const [a, b] of prose) {
    const para = text.slice(a, b);
    for (const d of await lintParagraph(l, para)) {
      const from = a + d.from;
      const to = a + d.to;
      if (to <= from) continue;
      if (!source.slice(from, to).trim()) continue;              // spacing complaints: LaTeX ignores extra spaces
      if (touchesMasked(masked, from, to)) continue;              // lint overlaps a command/math: unreliable
      if (falseCapitalization({ rule: d.rule, from }, text)) continue;
      // "et" is not "ET": accepted words and your dictionary words are right as written.
      if (d.kind === 'Capitalization' && acceptedWords().has(source.slice(from, to))) continue;
      diagnostics.push({
        ...d, from, to,
        suggestions: d.suggestions.map((s) => ({ ...s, from: a + s.from, to: a + s.to })),
        word: d.source === 'spelling' ? source.slice(from, to) : undefined,
      });
    }
  }
  // LanguageTool: stronger grammar and style. Where it and Harper flag the same words, keep LanguageTool's.
  const lt = (await ltPromise.catch(() => null)) || [];
  const ltKept = lt.filter((d) => d.to > d.from && source.slice(d.from, d.to).trim() && !touchesMasked(masked, d.from, d.to) && !falseCapitalization(d, text));
  const overlaps = (x, y) => x.from < y.to && y.from < x.to;
  const mine = applyStyleRules(text, masked); // your own rules win over LanguageTool's similar style advice
  const ltFinal = ltKept.filter((t) => !(t.source === 'style' && mine.some((d) => overlaps(t, d))));
  const harper = diagnostics.filter((d) => d.source === 'spelling' || !ltFinal.some((t) => overlaps(t, d)));
  const shown = [...harper, ...ltFinal.filter((d) => !d.off), ...mine];
  // Vale's style advice comes last: skip it where another checker (or another Vale rule) already says something.
  for (const d of (await valePromise.catch(() => null)) || []) {
    if (d.to <= d.from || !source.slice(d.from, d.to).trim() || touchesMasked(masked, d.from, d.to)) continue;
    if (shown.some((x) => overlaps(x, d))) continue;
    shown.push(d);
  }
  const all = shown;
  all.sort((x, y) => x.from - y.from);
  return all;
}
