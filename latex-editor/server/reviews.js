// Link reviewer/editor comments in a response letter to the places in the manuscript they concern.
//
// Convention: put a tag like  %@R1.2  (a LaTeX comment, so it never appears in the PDF and
// coauthors on Overleaf are not affected). A tag can also sit inside a longer comment: % fixed, see @R1.2
//   - in the response letter, at the reviewer comment it belongs to;
//   - in the manuscript, at every place you changed for that comment.
// Tag ids: letters then numbers, e.g. R1.2, R2.10, E1, AE3, R1.2a.
import fs from 'node:fs';
import path from 'node:path';
import { getProjectMeta } from './config.js';
import { listFiles, safePath, HttpError } from './projects.js';

// @ID inside a LaTeX comment (after an unescaped %), not part of an email address.
export const TAG_RE = /(?<=(?:^|[^\\])%[^\n]*?)(?<![\w.@])@([A-Za-z]{1,4}\d+(?:[.\-]\d+)*[a-z]?)(?![\w-]|\.\w)/g;
const RESPONSE_NAME_RE = /respon|rebuttal|reply|replies|revision[-_ ]?(letter|notes)|cover[-_ ]?letter/i;

/** Make reviewer text safe to paste into LaTeX. */
export function escapeLatex(text) {
  return text
    .replace(/\\/g, '\u0000')
    .replace(/([%&$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}')
    .replace(/\u0000/g, '\\textbackslash{}');
}

/** Rough LaTeX -> readable text for previews. */
export function plainPreview(src, max = 280) {
  const text = src
    .replace(/\\(?:paragraph|subsection|section)\*?\{Comment [^}]*\}/g, ' ')
    .replace(/\\(?:medskip|smallskip|bigskip)?\\noindent\\textbf\{Response[.:]?\}[\s\S]*$/, '')
    .replace(/(^|[^\\])%.*$/gm, '$1')
    .replace(/\$\$[\s\S]*?\$\$|\$[^$]*\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/g, '[math]')
    .replace(/\\(?:begin|end)\{[^}]*\}/g, ' ')
    .replace(/\\(?:cite\w*|ref|eqref|label|cref|Cref)\{[^}]*\}/g, '[…]')
    .replace(/\\[A-Za-z@]+\*?(\[[^\]]*\])?/g, ' ')
    .replace(/\\(.)/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function readLines(project, file) {
  return fs.readFileSync(safePath(project, file), 'utf8').split(/\r?\n/);
}

function findTags(lines) {
  const out = [];
  lines.forEach((line, i) => {
    TAG_RE.lastIndex = 0;
    let m;
    while ((m = TAG_RE.exec(line))) out.push({ id: m[1], line: i + 1, column: m.index });
  });
  return out;
}

/** The response letter for a manuscript project: the saved choice, or a .tex file whose name looks like one. */
export function responseFileFor(project) {
  const saved = getProjectMeta(project).response;
  if (saved?.project && saved?.file) {
    try { safePath(saved.project, saved.file); return saved; } catch { /* project gone: fall through */ }
  }
  const candidate = listFiles(project, ['.tex']).find((f) => RESPONSE_NAME_RE.test(path.basename(f)));
  return candidate ? { project, file: candidate, auto: true } : null;
}

const naturalId = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/**
 * Everything the Reviews panel shows:
 *   comments: one per tag in the response letter, with its manuscript locations;
 *   orphans:  tags in the manuscript whose id is not in the response letter.
 */
export function reviewMap(project) {
  const response = responseFileFor(project);
  const comments = new Map();

  if (response) {
    let lines = [];
    try { lines = readLines(response.project, response.file); } catch { /* unreadable */ }
    const tags = findTags(lines);
    tags.forEach((t, k) => {
      const nextLine = k + 1 < tags.length ? tags[k + 1].line : lines.length + 1;
      const body = lines.slice(t.line - 1, Math.min(nextLine - 1, t.line + 40)).join('\n');
      const afterTag = body.replace(/^[^\n]*?@[\w.\-]+/, '');
      if (!comments.has(t.id)) {
        comments.set(t.id, {
          id: t.id,
          response: { project: response.project, file: response.file, line: t.line },
          preview: plainPreview(afterTag),
          todo: /\bTODO\b|\\todo\b/i.test(body),
          locations: [],
        });
      }
    });
  }

  const orphans = [];
  for (const file of listFiles(project, ['.tex'])) {
    if (response && response.project === project && response.file === file) continue;
    let lines;
    try { lines = readLines(project, file); } catch { continue; }
    for (const t of findTags(lines)) {
      const here = lines[t.line - 1].slice(0, t.column).replace(/(^|[^\\])%.*$/, '$1').trim();
      const context = plainPreview(here || lines[t.line - 2] || lines[t.line] || '', 160);
      const loc = { project, file, line: t.line, context };
      if (comments.has(t.id)) comments.get(t.id).locations.push(loc);
      else orphans.push({ id: t.id, ...loc });
    }
  }

  const list = [...comments.values()].sort((a, b) => naturalId(a.id, b.id));
  return {
    response,
    comments: list,
    orphans: orphans.sort((a, b) => naturalId(a.id, b.id)),
    summary: {
      total: list.length,
      linked: list.filter((c) => c.locations.length).length,
      todo: list.filter((c) => c.todo).length,
    },
  };
}

/**
 * Split pasted reviewer text into separate comments, keeping the reviewer's own numbering.
 * Recognises numbered lists ("1.", "1)", "(1)", "[1]", "Comment 1:", "Point 2 -", "Q3."); otherwise splits on blank lines.
 * A general summary before the first numbered point gets number 0 (so "1." stays R1.1).
 * Returns [{ n, text }].
 */
export function splitComments(text) {
  const clean = String(text || '').replace(/\r\n?/g, '\n')
    // Drop section headings such as "Major comments:" or "Minor issues" (they are not comments).
    .replace(/^[ \t]*(?:\d+[.)]?[ \t]*)?(?:major|minor|other|specific|general|additional|detailed|technical|editorial)?[ \t]*(?:comments?|issues?|concerns?|remarks?|points?)[ \t]*:?[ \t]*$/gim, '')
    .trim();
  if (!clean) return [];
  const marker = /^[ \t]*(?:(?:comment|point|remark|issue|question|q|concern|minor|major)[ \t]*(?:comment|point)?[ \t]*#?[ \t]*(\d+)[a-z]?[ \t]*[:.)\-–]?|\(?(\d+)[a-z]?[.)]|\[(\d+)\])[ \t]+/gim;
  const starts = [];
  let m;
  while ((m = marker.exec(clean))) starts.push({ index: m.index, len: m[0].length, n: Number(m[1] || m[2] || m[3]) });
  const squash = (p) => p.replace(/[ \t]*\n[ \t]*/g, ' ').trim();
  let parts;
  if (starts.length >= 2) {
    parts = starts.map((st, k) => ({ n: st.n, text: squash(clean.slice(st.index + st.len, k + 1 < starts.length ? starts[k + 1].index : clean.length)) }));
    const intro = squash(clean.slice(0, starts[0].index));
    if (intro.length > 40) parts.unshift({ n: 0, text: intro }); // a general summary before the numbered points
    // Restarted or repeated numbering (e.g. "Major 1..3, Minor 1..2"): number them in order instead.
    const nums = parts.map((p) => p.n);
    if (new Set(nums).size !== nums.length) parts.forEach((p, k) => { p.n = k + (parts[0].n === 0 && nums.indexOf(0) === 0 ? 0 : 1); });
  } else {
    parts = clean.split(/\n\s*\n/).map(squash).filter(Boolean).map((t, k) => ({ n: k + 1, text: t }));
  }
  return parts.filter((p) => p.text.length > 0);
}

/** LaTeX for a block of comments from one reviewer, ready to append to the response letter.
 *  comments: [{ n, text }] (or plain strings, numbered 1, 2, ...). */
export function responseSkeleton(reviewer, comments, { heading } = {}) {
  const label = String(reviewer || 'R1').trim().replace(/[^A-Za-z0-9]/g, '') || 'R1';
  const prefix = /\d$/.test(label) ? `${label}.` : label;
  const lines = [];
  lines.push(`\\section*{${escapeLatex(heading || `Response to ${/^R\d/.test(label) ? `Reviewer ${label.slice(1)}` : label}`)}}`, '');
  comments.forEach((c, k) => {
    const item = typeof c === 'string' ? { n: k + 1, text: c } : c;
    const id = `${prefix}${item.n}`;
    lines.push(
      `%@${id}`,
      `\\paragraph{${item.n === 0 ? `General comments (${id})` : `Comment ${id}`}.}`,
      `\\emph{${escapeLatex(item.text)}}`,
      '',
      '\\medskip\\noindent\\textbf{Response.} TODO',
      '',
    );
  });
  return lines.join('\n');
}

export const RESPONSE_TEMPLATE = (body) => [
  '\\documentclass[11pt]{article}',
  '\\usepackage[margin=1in]{geometry}',
  '\\usepackage[utf8]{inputenc}',
  '\\usepackage{amsmath,amssymb}',
  '\\usepackage{xcolor}',
  '\\setlength{\\parindent}{0pt}',
  '\\setlength{\\parskip}{0.6em}',
  '',
  '\\begin{document}',
  '\\begin{center}\\Large\\textbf{Response to the Reviewers}\\end{center}',
  '',
  'We thank the editor and the reviewers for their careful reading and helpful comments.',
  'Below, reviewer comments are in italics and our responses follow each comment.',
  '',
  body,
  '\\end{document}',
  '',
].join('\n');

/** Append comments to a response file (creating a full letter if the file is new or empty). */
export function addToResponseFile(project, file, latex) {
  if (!/\.tex$/i.test(file)) throw new HttpError(400, 'The response letter must be a .tex file.');
  const full = safePath(project, file);
  const existing = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
  let next;
  if (!existing.trim()) next = RESPONSE_TEMPLATE(latex);
  else if (/\\end\{document\}/.test(existing)) next = existing.replace(/\\end\{document\}(?![\s\S]*\\end\{document\})/, `${latex}\n\\end{document}`);
  else next = `${existing.replace(/\s*$/, '\n\n')}${latex}\n`;
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, next);
  return next;
}
