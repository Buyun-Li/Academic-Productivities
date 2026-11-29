import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, writeProject } from './helpers.js';

const { workspace, config } = await setup();
const { splitComments, responseSkeleton, reviewMap, addToResponseFile } = await import('../server/reviews.js');

test('splits a report and keeps the reviewer\'s numbering', () => {
  const parts = splitComments('Overall the paper is interesting but needs work in several places.\n\nMajor comments:\n1. Clarify the step size.\n2. Quantify the\n   rate.\nMinor comments\n3) Fix typos.');
  assert.deepEqual(parts.map((p) => p.n), [0, 1, 2, 3]);
  assert.equal(parts[2].text, 'Quantify the rate.');
});

test('restarted numbering (major 1-2, minor 1-2) is renumbered in order', () => {
  const parts = splitComments('Major\n1. A.\n2. B.\nMinor\n1. C.\n2. D.');
  assert.deepEqual(parts.map((p) => p.n), [1, 2, 3, 4]);
});

test('skeleton escapes LaTeX and tags each comment', () => {
  const tex = responseSkeleton('R2', [{ n: 1, text: 'Cost is 50% & rising_fast' }]);
  assert.match(tex, /%@R2\.1/);
  assert.match(tex, /50\\% \\& rising\\_fast/);
});

test('links response-letter tags to manuscript tags', () => {
  writeProject(workspace, 'paper', {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nWe now state the step size. %@R1.1\nRates are quantified.%@R1.2\n\\input{sec}\n\\end{document}\n',
    'sec.tex': 'More rates here. % see reviewer @R1.2\nStray tag %@R9.9\n',
  });
  addToResponseFile('paper', 'response.tex', responseSkeleton('R1', [{ n: 1, text: 'Step size?' }, { n: 2, text: 'Rates?' }, { n: 3, text: 'Typos.' }]));
  const map = reviewMap('paper');
  assert.equal(map.response.file, 'response.tex');
  const byId = Object.fromEntries(map.comments.map((c) => [c.id, c]));
  assert.deepEqual(Object.keys(byId), ['R1.1', 'R1.2', 'R1.3']);
  assert.deepEqual(byId['R1.1'].locations.map((l) => `${l.file}:${l.line}`), ['main.tex:3']);
  assert.deepEqual(byId['R1.2'].locations.map((l) => `${l.file}:${l.line}`).sort(), ['main.tex:4', 'sec.tex:1']);
  assert.equal(byId['R1.3'].locations.length, 0);
  assert.equal(byId['R1.1'].preview, 'Step size?');
  assert.deepEqual(map.orphans.map((o) => o.id), ['R9.9']);
  assert.deepEqual(map.summary, { total: 3, linked: 2, todo: 3 });
});

test('a response letter in another project can be linked', () => {
  writeProject(workspace, 'letters', { 'reply.tex': '%@E1\nPlease shorten.\n' });
  config.setProjectMeta('paper', { response: { project: 'letters', file: 'reply.tex' } });
  const map = reviewMap('paper');
  assert.equal(map.response.project, 'letters');
  assert.deepEqual(map.comments.map((c) => c.id), ['E1']);
  config.setProjectMeta('paper', { response: null });
});
