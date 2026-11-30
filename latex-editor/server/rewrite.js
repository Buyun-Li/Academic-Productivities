// Rewrite suggestions from a language model running on this computer through Ollama
// (https://ollama.com). Nothing leaves the computer.
//
// What makes the suggestions better than a bare "rewrite this":
//  1. Context: the model sees the paper's title, abstract, current section and the surrounding
//     paragraphs (for reference only), so it keeps your terminology and notation.
//  2. Rules for academic text: keep LaTeX, math and citations intact; never add facts or change how
//     strong a claim is; write plainly, without typical AI vocabulary.
//  3. Checks on every suggestion: LaTeX that was dropped, changed or invented, and AI-style phrases
//     the model introduced. "Try again" feeds these problems back to the model.
import { getSettings } from './config.js';
import { HttpError, mainFile, readText } from './projects.js';
import { maskLatex } from './checker/latex-text.js';
import { plainPreview } from './reviews.js';
import * as vale from './checker/vale.js';

export const MODES = {
  polish: {
    label: 'Polish',
    task: 'Polish this passage for publication in a leading journal: correct any errors, improve word choice and flow, and keep the author\'s voice, structure and level of detail.',
  },
  grammar: {
    label: 'Fix grammar only',
    task: 'Correct grammar, spelling, punctuation and agreement errors only. Leave wording that is already correct exactly as it is.',
  },
  concise: {
    label: 'More concise',
    task: 'Make the passage more concise: remove redundancy, filler and needless words, aiming to cut about a quarter of its length, while keeping every technical claim, condition and qualification.',
  },
  clear: {
    label: 'Clearer',
    task: 'Make the passage easier for an expert to follow: one main idea per sentence, subject and main verb early in each sentence, explicit logical connections, and precise words instead of vague ones.',
  },
  natural: {
    label: 'Less AI-sounding',
    task: 'Make the passage read as if an experienced researcher wrote it: replace generic or inflated words, remove empty transitions and throat-clearing phrases, and vary sentence openings. Keep the meaning and every technical detail identical.',
  },
  formal: {
    label: 'More formal',
    task: 'Make the tone suitable for a peer-reviewed journal article: no contractions, no colloquial phrases, precise and measured wording.',
  },
  response: {
    label: 'Reviewer reply',
    task: 'Rewrite this as a reply to a peer reviewer: courteous but not effusive (at most one short thank-you), state clearly what was changed and where in the manuscript, and keep any disagreement respectful and evidence-based.',
  },
};

// Words and phrases that language models overuse. Used when Vale is not installed, and in the instructions.
const AI_WORDS = [
  'delve', 'delves', 'delving', 'leverage', 'leverages', 'leveraging', 'utilize', 'utilizes', 'utilizing', 'crucial', 'pivotal',
  'intricate', 'intricacies', 'landscape', 'realm', 'tapestry', 'navigate', 'navigating', 'underscore', 'underscores',
  'showcase', 'showcases', 'seamless', 'seamlessly', 'multifaceted', 'holistic', 'paramount', 'meticulous', 'meticulously',
  'commendable', 'noteworthy', 'groundbreaking', 'cutting-edge', 'game-changer', 'unlock', 'unleash', 'embark', 'foster',
  'fostering', 'bolster', 'garner', 'elucidate', 'in the realm of', 'it is worth noting that', 'it is important to note that',
  'plays a crucial role', 'plays a pivotal role', 'a testament to', 'in today\'s', 'ever-evolving', 'shed light on',
];

const DIALECT_SPELLING = { American: 'American', British: 'British', Canadian: 'Canadian', Australian: 'Australian', Indian: 'British' };

function systemPrompt() {
  const dialect = DIALECT_SPELLING[getSettings().dialect] || 'American';
  return [
    'You are an experienced copy editor for research papers written in LaTeX. Follow these rules strictly:',
    '1. Rewrite only the text between <passage> and </passage>. Everything else is context for reference.',
    '2. Keep every LaTeX command and environment, every citation (\\cite and similar), cross-reference (\\ref, \\eqref, \\cref), \\label, and all mathematics exactly as written, character for character.',
    '3. Keep LaTeX comments (text after an unescaped %) unchanged, including tags such as %@R1.2.',
    '4. Do not add or remove facts, results, citations or examples. Do not make claims stronger or weaker: keep hedges such as "may", "suggests" and "under mild assumptions".',
    '5. Use the terminology and notation of the surrounding text.',
    `6. Use ${dialect} English spelling.`,
    '7. Write plainly. Avoid words typical of AI-generated text (for example delve, leverage, utilize, crucial, pivotal, intricate, landscape, realm, navigate, underscore, showcase, seamless, multifaceted, foster), and do not use em dashes.',
    '8. Reply with the rewritten passage only: no heading, no explanation, no quotation marks, no code fences, no <passage> tags.',
  ].join('\n');
}

// ------------------------------------------------------------------ context

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * Context for a selection: title and abstract (from this file or the project's main file),
 * the section heading above the selection, and the text just before and after it.
 */
export function buildContext({ docText = '', from = 0, to = 0, project } = {}) {
  let titleSrc = docText;
  if (project && !/\\title\b/.test(docText)) {
    try { const main = mainFile(project); if (main) titleSrc = readText(project, main); } catch { /* no main file */ }
  }
  const title = (titleSrc.match(/\\title\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/) || [])[1];
  const abstract = (titleSrc.match(/\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/) || [])[1];
  const headings = [...docText.slice(0, from).matchAll(/\\(?:sub)*section\*?\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)];
  const section = headings.length ? headings[headings.length - 1][1] : null;
  // Up to ~1500 characters before (never the preamble; starting at a line break) and ~800 after.
  const body = docText.search(/\\begin\{document\}/);
  const bodyStart = body >= 0 && body < from ? body + '\\begin{document}'.length : 0;
  const beforeStart = Math.max(bodyStart, from - 1500);
  let before = docText.slice(beforeStart, from);
  if (beforeStart > bodyStart) before = before.replace(/^[\s\S]*?\n/, '');
  before = before.replace(/^\s*\\maketitle\s*/, '');
  let after = docText.slice(to, to + 800);
  if (to + 800 < docText.length) after = after.replace(/\n[^\n]*$/, '');
  return {
    title: title ? plainPreview(title, 300) : null,
    abstract: abstract ? clip(plainPreview(abstract, 1200), 1200) : null,
    section: section ? plainPreview(section, 200) : null,
    before: before.replace(/\\begin\{document\}/, '').trim() || null,
    after: after.replace(/\\end\{document\}[\s\S]*/, '').trim() || null,
  };
}

export function buildUserPrompt(text, task, context = {}, { avoid = [], keep = [] } = {}) {
  const parts = [];
  const ctx = [];
  if (context.title) ctx.push(`Title: ${context.title}`);
  if (context.abstract) ctx.push(`Abstract: ${context.abstract}`);
  if (context.section) ctx.push(`Current section: ${context.section}`);
  if (context.before) ctx.push(`Text just before the passage:\n${context.before}`);
  if (context.after) ctx.push(`Text just after the passage:\n${context.after}`);
  if (ctx.length) parts.push(`Context from the paper (for reference only; do not rewrite it):\n${ctx.join('\n\n')}`);
  let fullTask = `Task: ${task}`;
  if (keep.length) fullTask += `\nYour previous attempt changed LaTeX. Keep these exactly as written: ${keep.join(', ')}.`;
  if (avoid.length) fullTask += `\nDo not use these words or phrases: ${avoid.map((a) => `"${a}"`).join(', ')}.`;
  parts.push(fullTask);
  parts.push(`<passage>\n${text}\n</passage>`);
  return parts.join('\n\n');
}

// ------------------------------------------------------------------ checks on a suggestion

function latexItems(text) {
  const items = { citations: [], references: [], labels: [], math: [], tags: [] };
  for (const m of text.matchAll(/\\(?:cite\w*|[pP]arencite|[tT]extcite|[aA]utocite|footcite|nocite)\*?(?:\[[^\]]*\]){0,2}\{([^}]*)\}/g)) {
    items.citations.push(...m[1].split(',').map((k) => k.trim()).filter(Boolean));
  }
  for (const m of text.matchAll(/\\(?:ref|eqref|[cC]ref|autoref|pageref|vref|nameref)\*?\{([^}]*)\}/g)) {
    items.references.push(...m[1].split(',').map((k) => k.trim()).filter(Boolean));
  }
  for (const m of text.matchAll(/\\label\{([^}]*)\}/g)) items.labels.push(m[1].trim());
  for (const m of text.matchAll(/\$\$[\s\S]+?\$\$|(?<!\\)\$(?:\\.|[^$\\])+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|\\begin\{(equation|align|gather|multline)\*?\}[\s\S]*?\\end\{\1\*?\}/g)) {
    items.math.push(m[0]);
  }
  for (const m of text.matchAll(/%[^\n]*?@([A-Za-z]{1,4}\d+(?:[.\-]\d+)*[a-z]?)/g)) items.tags.push(m[1]);
  return items;
}

const norm = (m) => m.replace(/\s+/g, '');

/** LaTeX that the suggestion dropped, changed, or invented. Returns { issues: [text], keep: [latex] }. */
export function checkLatexPreserved(original, suggestion) {
  const a = latexItems(original);
  const b = latexItems(suggestion);
  const issues = [];
  const keep = [];
  const missing = (x, y) => x.filter((k) => !y.includes(k));
  const lost = { citations: missing(a.citations, b.citations), references: missing(a.references, b.references), labels: missing(a.labels, b.labels) };
  const invented = { citations: missing(b.citations, a.citations), references: missing(b.references, a.references), labels: missing(b.labels, a.labels) };
  const names = { citations: ['citation', '\\cite'], references: ['reference', '\\ref'], labels: ['label', '\\label'] };
  for (const kind of ['citations', 'references', 'labels']) {
    const [noun, cmd] = names[kind];
    if (lost[kind].length) {
      issues.push(`Dropped ${noun}${lost[kind].length > 1 ? 's' : ''}: ${lost[kind].join(', ')}`);
      keep.push(...lost[kind].map((k) => `${cmd}{${k}}`));
    }
    if (invented[kind].length) issues.push(`Added ${noun}${invented[kind].length > 1 ? 's' : ''} that is not in your text: ${invented[kind].join(', ')}`);
  }
  const mathB = b.math.map(norm);
  const changedMath = a.math.filter((m) => !mathB.includes(norm(m)));
  if (changedMath.length) {
    issues.push(`Changed or removed math: ${changedMath.slice(0, 3).map((m) => clip(m, 40)).join(', ')}${changedMath.length > 3 ? ' …' : ''}`);
    keep.push(...changedMath.slice(0, 6));
  }
  const lostTags = missing(a.tags, b.tags);
  if (lostTags.length) { issues.push(`Dropped reviewer tag: ${lostTags.join(', ')}`); keep.push(...lostTags.map((t) => `%@${t}`)); }
  return { issues, keep };
}

/** AI-style phrases in the suggestion that the original did not have: [{ match, message, from, to }]. */
export async function newAiPhrases(original, suggestion) {
  const prose = (t) => maskLatex(t).text;
  const sugProse = prose(suggestion);
  const viaVale = await vale.aiTells(sugProse).catch(() => null);
  if (viaVale) {
    const before = new Set(((await vale.aiTells(prose(original)).catch(() => null)) || []).map((x) => x.match.toLowerCase().trim()));
    return viaVale.filter((x) => !before.has(x.match.toLowerCase().trim()))
      .map((x) => ({ match: x.match, message: x.message, from: x.from, to: x.to, source: 'Vale' }));
  }
  // Built-in fallback: overused words that appear in the suggestion but not in the original.
  const out = [];
  const origLower = original.toLowerCase();
  for (const w of AI_WORDS) {
    const re = new RegExp(`\\b${w.replace(/[-']/g, (c) => `\\${c}`)}\\b`, 'gi');
    if (re.test(origLower)) continue;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(sugProse))) out.push({ match: m[0], message: `"${m[0]}" is typical of AI-generated text.`, from: m.index, to: m.index + m[0].length, source: 'built-in list' });
  }
  for (const m of sugProse.matchAll(/—/g)) if (!original.includes('—')) out.push({ match: '—', message: 'Em dash: typical of AI-generated text (LaTeX writers use ---).', from: m.index, to: m.index + 1, source: 'built-in list' });
  return out.sort((x, y) => x.from - y.from);
}

// ------------------------------------------------------------------ Ollama

async function ollama(pathname, body, timeoutMs = 240000) {
  const { ollamaUrl, ollamaModel } = getSettings();
  const url = new URL(pathname, ollamaUrl.endsWith('/') ? ollamaUrl : `${ollamaUrl}/`);
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname)) {
    throw new HttpError(400, 'For privacy, the rewrite model must run on this computer (localhost).');
  }
  try {
    const res = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (res.status === 404 && /model/i.test(text)) {
        throw new HttpError(400, `Ollama does not have the model "${ollamaModel}". Open PowerShell and run: ollama pull ${ollamaModel}`);
      }
      throw new HttpError(502, `Ollama error ${res.status}: ${text.slice(0, 200)}`);
    }
    return await res.json();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new HttpError(504, 'The rewrite model took too long. Try a shorter selection or a smaller model.');
    throw new HttpError(503, 'Ollama is not running. Install it from https://ollama.com, run "ollama pull llama3.1:8b" once, and try again.');
  }
}

export async function rewriteStatus() {
  try {
    const tags = await ollama('api/tags', null, 4000);
    const models = (tags.models || []).map((m) => m.name);
    const wanted = getSettings().ollamaModel;
    return { running: true, models, modelInstalled: models.some((m) => m === wanted || m.split(':')[0] === wanted) };
  } catch (e) {
    return { running: false, models: [], error: e.message };
  }
}

/** Strip wrappers that models sometimes add despite instructions. */
export function cleanModelOutput(text, original) {
  let out = String(text || '').trim();
  out = out.replace(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/m, '$1').trim();
  out = out.replace(/^(here is|here's|sure[,!]?|certainly[,!]?)[^\n]*:\s*\n/i, '').trim();
  out = out.replace(/^<passage>\s*/i, '').replace(/\s*<\/passage>$/i, '').trim();
  if (/^".*"$/s.test(out) && !/^"/.test(original.trim())) out = out.slice(1, -1);
  const lead = original.match(/^\s*/)[0];
  const trail = original.match(/\s*$/)[0];
  return lead + out + trail;
}

/**
 * Rewrite `text`. options: { mode, instruction, docText, from, to, project, avoid, keep, another }
 * Returns { suggestion, model, context: [what context was used], latexIssues, aiPhrases, keep }.
 */
export async function rewrite(text, options = {}) {
  const { mode, instruction, avoid = [], keep = [], another = false } = options;
  if (!text || !text.trim()) throw new HttpError(400, 'Select some text to rewrite first.');
  if (text.length > 12000) throw new HttpError(400, 'Select a shorter passage (up to about two pages).');
  const custom = String(instruction || '').trim();
  const task = mode === 'custom' ? custom : MODES[mode]?.task;
  if (!task) throw new HttpError(400, 'Choose what kind of rewrite you want.');
  const context = buildContext(options);
  const { ollamaModel } = getSettings();
  const r = await ollama('api/chat', {
    model: ollamaModel,
    stream: false,
    options: {
      temperature: another ? 0.7 : 0.2,
      seed: another ? Math.floor(Math.random() * 1e9) : 42,
      num_ctx: 8192, // Ollama's default window is small enough to cut off the paper context silently
    },
    messages: [
      { role: 'system', content: systemPrompt() },
      { role: 'user', content: buildUserPrompt(text, mode === 'custom' ? task : `${task}${custom ? ` Also: ${custom}` : ''}`, context, { avoid, keep }) },
    ],
  });
  const suggestion = cleanModelOutput(r.message?.content, text);
  const latex = checkLatexPreserved(text, suggestion);
  const aiPhrases = await newAiPhrases(text, suggestion);
  return {
    suggestion,
    model: ollamaModel,
    context: Object.entries(context).filter(([, v]) => v).map(([k]) => k),
    latexIssues: latex.issues,
    keep: latex.keep,
    aiPhrases,
  };
}

export function modeLabels() {
  return Object.fromEntries(Object.entries(MODES).map(([k, v]) => [k, v.label]));
}
