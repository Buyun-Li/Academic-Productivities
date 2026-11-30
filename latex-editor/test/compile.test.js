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

test('finds the packages a log says are missing', async () => {
  const { missingFiles } = await import('../server/compile.js');
  const log = "! LaTeX Error: File `xkeyval.sty' not found.\n! LaTeX Error: File `epstopdf-base.sty' not found.\n! I can't find file `tikzlibraryfoo.code.tex'.";
  assert.deepEqual(missingFiles(log).sort(), ['epstopdf-base.sty', 'xkeyval.sty']);
});

test('reads the packages a document loads, ignoring commented-out lines', async () => {
  const { declaredPackages } = await import('../server/compile.js');
  const src = '\\documentclass[11pt]{article}\n\\usepackage{amsmath, amssymb}\n% \\usepackage{hidden}\n\\usepackage[numbers,sort&compress]{natbib}\n\\RequirePackage{xcolor}';
  assert.deepEqual(declaredPackages(src).sort(), ['amsmath.sty', 'amssymb.sty', 'article.cls', 'natbib.sty', 'xcolor.sty']);
});

test('compiles the open file when it is a complete document, else the main file', async () => {
  const { writeProject } = await import('./helpers.js');
  const config = await import('../server/config.js');
  const ws = config.getSettings().workspaceDir;
  writeProject(ws, 'twodocs', {
    'main.tex': '\\documentclass{article}\\begin{document}Main.\\end{document}',
    'notes.tex': '% notes\n\\documentclass{article}\\begin{document}Notes.\\end{document}',
    'sections/intro.tex': '\\section{Intro} Text.',
    'old.tex': '% \\documentclass{article} (commented out)\nText.',
  });
  const { compileTarget } = await import('../server/compile.js');
  assert.equal(compileTarget('twodocs', 'notes.tex'), 'notes.tex');
  assert.equal(compileTarget('twodocs', 'sections/intro.tex'), 'main.tex');
  assert.equal(compileTarget('twodocs', 'old.tex'), 'main.tex');
  assert.equal(compileTarget('twodocs', undefined), 'main.tex');
});
