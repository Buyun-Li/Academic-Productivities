import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

const { config } = await setup();
const lt = await import('../server/checker/languagetool.js');
const { maskLatex } = await import('../server/checker/latex-text.js');

test('hidden LaTeX reads naturally inside a sentence', () => {
  assert.equal(lt.interpretMarkup('\\citet{smith}'), 'Smith et al.');
  assert.equal(lt.interpretMarkup('~\\ref{fig:a}'), ' 1');
  assert.equal(lt.interpretMarkup('\\cref{sec:x}'), 'Section 1');
  assert.equal(lt.interpretMarkup('$x^2$'), 'X');
  assert.equal(lt.interpretMarkup('\\cite{a,b}'), '');
  assert.equal(lt.interpretMarkup('\\textbf{'), '');
});

test('annotation keeps prose as text and LaTeX as markup, covering the paragraph exactly', () => {
  const src = '\\begin{document}\nAs \\citet{k} show, $f$ is smooth (see Fig.~\\ref{a}).\n\\end{document}';
  const { masked } = maskLatex(src);
  const from = src.indexOf('As');
  const to = src.indexOf('\n\\end');
  const parts = lt.annotate(src, masked, from, to);
  assert.equal(parts.map((p) => p.text ?? p.markup).join(''), src.slice(from, to));
  assert.deepEqual(parts.filter((p) => p.markup).map((p) => p.interpretAs), ['Smith et al.', 'X', ' 1']);
});

// Runs only when a LanguageTool server is available on this computer (e.g. after installing it in Folio).
const ltUrl = process.env.FOLIO_TEST_LT_URL || 'http://127.0.0.1:8081';
const available = await fetch(`${ltUrl}/v2/languages`, { signal: AbortSignal.timeout(1500) }).then((r) => r.ok).catch(() => false);

test('LanguageTool finds grammar errors Harper misses, and turned-off checks stay silent', { skip: !available && 'no LanguageTool server running' }, async () => {
  config.updateSettings({ languageToolUrl: ltUrl, languageToolEnabled: true });
  await lt.applySettings();
  const { checkLatex } = await import('../server/checker/index.js');
  const src = '\\documentclass{article}\n\\begin{document}\nThe results is consistent with \\citet{k}. It\'s performance is good.\n\\end{document}\n';
  const found = (await checkLatex(src)).map((d) => `${d.engine}:${src.slice(d.from, d.to)}`);
  assert.ok(found.includes('LanguageTool:is'), found.join(', '));
  assert.ok(found.some((f) => f.endsWith(":It's")), found.join(', '));

  const itsRule = (await checkLatex(src)).find((d) => src.slice(d.from, d.to) === "It's" && d.engine === 'LanguageTool').rule;
  config.updateSettings({ disabledRules: [itsRule] });
  const after = (await checkLatex(src)).map((d) => src.slice(d.from, d.to));
  assert.ok(!after.includes("It's"), after.join(', '));
  assert.ok(after.includes('is'), after.join(', '));
  config.updateSettings({ disabledRules: [], languageToolUrl: '' });
});
