import test from 'node:test';
import assert from 'node:assert/strict';
import { maskLatex } from '../server/checker/latex-text.js';

const prose = (src) => maskLatex(src).text.replace(/\s+/g, ' ').trim();

test('masked text keeps the same length and line breaks', () => {
  const src = '\\begin{document}\nHello $x^2$ world \\cite{a}.\n% comment\nEnd.\n\\end{document}\n';
  const { text } = maskLatex(src);
  assert.equal(text.length, src.length);
  assert.equal(text.split('\n').length, src.split('\n').length);
});

test('hides math, citations, references, comments and the preamble', () => {
  const src = String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
We use \textbf{bold words} and cite \citep[p.~3]{smith2020}. See Fig.~\ref{fig:a} and $\alpha + \beta$.
\begin{equation} E = mc^2 \end{equation}
% this mispeled comment is ignored
Visit \href{https://example.com/a_b}{our site}.
\end{document}`;
  const p = prose(src);
  assert.match(p, /We use bold words and cite \. See Fig\. and \./);
  assert.doesNotMatch(p, /smith2020|fig:a|alpha|mc|mispeled|usepackage|example\.com/);
  assert.match(p, /Visit our site ?\./);
});

test('escaped specials stay as prose characters', () => {
  assert.match(prose('\\begin{document}\nWe saved 50\\% of R\\&D costs.\n\\end{document}'), /We saved 50 ?% of R ?&D costs\./);
});
