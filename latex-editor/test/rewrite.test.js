import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { setup } from './helpers.js';

const { config } = await setup();
const rw = await import('../server/rewrite.js');

const DOC = String.raw`\documentclass{article}
\title{Fast Stochastic Methods}
\begin{document}
\begin{abstract}We study stochastic gradient methods for nonconvex problems.\end{abstract}
\section{Analysis}
Previous paragraph about step sizes.

The method of \citet{smith20} converges when $\alpha \le 1/L$, see Lemma~\ref{lem:a}. %@R1.2

Next paragraph about experiments.
\end{document}`;
const SEL = 'The method of \\citet{smith20} converges when $\\alpha \\le 1/L$, see Lemma~\\ref{lem:a}. %@R1.2';
const FROM = DOC.indexOf(SEL);

test('context: title, abstract, section and neighbouring text', () => {
  const c = rw.buildContext({ docText: DOC, from: FROM, to: FROM + SEL.length });
  assert.equal(c.title, 'Fast Stochastic Methods');
  assert.match(c.abstract, /stochastic gradient methods/);
  assert.equal(c.section, 'Analysis');
  assert.match(c.before, /Previous paragraph about step sizes\.$/);
  assert.doesNotMatch(c.before, /documentclass|\\title/);
  assert.match(c.after, /^Next paragraph about experiments\./);
  assert.doesNotMatch(c.after, /end\{document\}/);
});

test('detects dropped, invented and changed LaTeX', () => {
  const bad = 'The method of \\citet{jones19} converges when $\\alpha < 1/L$, see the lemma.';
  const { issues, keep } = rw.checkLatexPreserved(SEL, bad);
  const all = issues.join(' | ');
  assert.match(all, /Dropped citation: smith20/);
  assert.match(all, /not in your text: jones19/);
  assert.match(all, /Dropped reference: lem:a/);
  assert.match(all, /Changed or removed math/);
  assert.match(all, /Dropped reviewer tag: R1\.2/);
  assert.ok(keep.includes('\\cite{smith20}') && keep.includes('%@R1.2'));
  assert.deepEqual(rw.checkLatexPreserved(SEL, SEL.replace('converges', 'converges quickly')).issues, []);
});

test('reports only AI-style phrases the model introduced', async () => {
  const found = await rw.newAiPhrases('We delve into the proof.', 'We delve into the proof and leverage a crucial bound — carefully.');
  assert.deepEqual(found.map((f) => f.match), ['leverage', 'crucial', '—']);
});

test('sends context and rules to the local model, cleans and checks its reply', async () => {
  const requests = [];
  const replies = [
    'Here is the rewritten passage:\n<passage>\nAs shown by \\citet{smith20}, the method converges when $\\alpha \\le 1/L$; we leverage Lemma~\\ref{lem:b} — a crucial result. %@R1.2\n</passage>',
    'As shown by \\citet{smith20}, the method converges when $\\alpha \\le 1/L$ (Lemma~\\ref{lem:a}). %@R1.2',
  ];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      requests.push(JSON.parse(body));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ message: { role: 'assistant', content: replies.shift() } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  config.updateSettings({ ollamaUrl: `http://127.0.0.1:${server.address().port}`, ollamaModel: 'test-model', dialect: 'British' });
  try {
    const first = await rw.rewrite(SEL, { mode: 'clear', docText: DOC, from: FROM, to: FROM + SEL.length });
    const sent = requests[0];
    assert.equal(sent.model, 'test-model');
    assert.equal(sent.options.num_ctx, 8192);
    assert.match(sent.messages[0].content, /British English spelling/);
    assert.match(sent.messages[0].content, /Do not make claims stronger or weaker/);
    assert.match(sent.messages[1].content, /Title: Fast Stochastic Methods/);
    assert.match(sent.messages[1].content, /Current section: Analysis/);
    assert.match(sent.messages[1].content, /<passage>\nThe method of \\citet\{smith20\}/);
    assert.ok(!first.suggestion.includes('<passage>') && !first.suggestion.startsWith('Here is'));
    assert.deepEqual(first.context, ['title', 'abstract', 'section', 'before', 'after']);
    assert.match(first.latexIssues.join(' '), /Dropped reference: lem:a/);
    assert.match(first.latexIssues.join(' '), /not in your text: lem:b/);
    const flagged = first.aiPhrases.map((p) => p.match.toLowerCase());
    assert.ok(flagged.includes('leverage') && flagged.includes('crucial'), flagged.join(', '));

    // "Try again, fixing these": the problems go back to the model.
    const second = await rw.rewrite(SEL, { mode: 'clear', docText: DOC, from: FROM, to: FROM + SEL.length, avoid: ['leverage', 'crucial'], keep: first.keep });
    assert.match(requests[1].messages[1].content, /Do not use these words or phrases: "leverage", "crucial"/);
    assert.match(requests[1].messages[1].content, /Keep these exactly as written: .*\\ref\{lem:a\}/);
    assert.deepEqual(second.latexIssues, []);
    assert.deepEqual(second.aiPhrases, []);
  } finally {
    server.close();
  }
});

test('refuses a model address that is not on this computer', async () => {
  config.updateSettings({ ollamaUrl: 'https://example.com' });
  await assert.rejects(rw.rewrite('Some text.', { mode: 'polish' }), /must run on this computer/);
});
