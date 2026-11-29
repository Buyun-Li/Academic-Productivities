import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { setup } from './helpers.js';

await setup();
const { parseLog } = await import('../server/compile.js');
const root = path.resolve('/projects/paper');

test('parses errors, warnings and box problems with their files', () => {
  const log = [
    'This is pdfTeX, Version 3.141592653',
    '(./main.tex',
    '(/usr/share/texlive/texmf-dist/tex/latex/base/article.cls',
    'Document Class: article 2023/05/17 v1.4n Standard LaTeX document class',
    ')',
    'LaTeX Warning: Reference `sec:x\' on page 1 undefined on input line 6.',
    '',
    '(./sections/method.tex',
    './sections/method.tex:2: Undefined control sequence.',
    'l.2 Here is an error: \\undefinedcommand',
    '                                        {x}.',
    ')',
    'Overfull \\hbox (294.5pt too wide) in paragraph at lines 2--7',
    '/usr/share/texlive/texmf-dist/tex/latex/hyperref/hyperref.sty:128: LaTeX Error: Something broke.',
    ')',
  ].join('\n');
  const issues = parseLog(log, root);
  const brief = issues.map((i) => `${i.level}|${i.file}|${i.line}`);
  assert.deepEqual(brief, [
    'warning|main.tex|6',
    'error|sections/method.tex|2',
    'typesetting|sections/method.tex|2',
    'error|null|128',
  ]);
});
