import test from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';

const { config } = await setup();
const { checkLatex, addWords } = await import('../server/checker/index.js');

const doc = (body) => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

test('finds spelling, grammar and style problems in prose', async () => {
  const src = doc('This is a example of of bad grammer. We utilize it in order to test.');
  const found = (await checkLatex(src)).map((d) => `${d.source}:${src.slice(d.from, d.to)}`);
  assert.ok(found.includes('spelling:grammer'), found.join(', '));
  assert.ok(found.includes('grammar:of of'), found.join(', '));
  assert.ok(found.some((f) => f.startsWith('grammar:a')), found.join(', '));
  assert.ok(found.includes('style:utilize'), found.join(', '));
  assert.ok(found.includes('style:in order to'), found.join(', '));
});

test('ignores LaTeX commands, citation keys and math', async () => {
  const src = doc('As shown by \\citet{xyzzyqq2021} and Eq.~\\eqref{eq:blorpf}, $\\mathrm{zzqx}$ holds.');
  const found = await checkLatex(src);
  assert.deepEqual(found.filter((d) => d.source === 'spelling').map((d) => src.slice(d.from, d.to)), []);
});

test('academic vocabulary and the personal dictionary are accepted', async () => {
  const src = doc('The objective is nonconvex and Lipschitz smooth, with a Floobertine term.');
  const before = (await checkLatex(src)).filter((d) => d.source === 'spelling').map((d) => src.slice(d.from, d.to));
  assert.deepEqual(before, ['Floobertine']);
  config.writeDictionary([...config.readDictionary(), 'Floobertine']);
  await addWords(['Floobertine']);
  const after = (await checkLatex(src)).filter((d) => d.source === 'spelling');
  assert.equal(after.length, 0);
});

test('no offensive spelling suggestions', async () => {
  const src = doc('Assume the gradient is Lipshitz continuous.');
  const all = (await checkLatex(src)).flatMap((d) => d.suggestions.map((s) => s.label));
  assert.ok(!all.some((w) => /shit/i.test(w)), all.join(', '));
});
