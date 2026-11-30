import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setup } from './helpers.js';

const { config } = await setup();
const vale = await import('../server/checker/vale.js');

test('noisy rules for academic writing start turned off; choices in Settings win', () => {
  assert.equal(vale.ruleEnabled('write-good.Passive', {}), false);
  assert.equal(vale.ruleEnabled('write-good.E-Prime', {}), false);
  assert.equal(vale.ruleEnabled('proselint.Cliches', {}), true);
  assert.equal(vale.ruleEnabled('write-good.Passive', { 'write-good.Passive': true }), true);
  assert.equal(vale.ruleEnabled('proselint.Cliches', { 'proselint.Cliches': false }), false);
  const rules = vale.listRules();
  assert.ok(rules.length > 200, `${rules.length} rules`);
  assert.ok(rules.every((r) => vale.PACKAGES.includes(r.package)));
});

// The checks below need a Vale program: set FOLIO_TEST_VALE_BIN to its path (or have vale 3+ on PATH).
const bin = process.env.FOLIO_TEST_VALE_BIN;
if (bin && fs.existsSync(bin)) {
  const dest = path.join(vale.VALE_DIR, 'bin', process.platform === 'win32' ? 'vale.exe' : 'vale');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(bin, dest);
  fs.chmodSync(dest, 0o755);
}
const available = Boolean(vale.findVale());

test('Vale style advice appears in the right place in LaTeX source', { skip: !available && 'Vale not available' }, async () => {
  const { checkLatex } = await import('../server/checker/index.js');
  const src = '\\documentclass{article}\n\\begin{document}\nThere are many methods \\cite{a}. So the bound in Eq.~\\eqref{e} holds, at the end of the day, as shown by Smith et. al in Fig.~\\ref{f}.\n\\end{document}\n';
  const found = (await checkLatex(src)).filter((d) => d.engine?.startsWith('Vale')).map((d) => `${d.rule}:${src.slice(d.from, d.to)}`);
  assert.ok(found.includes('Vale:write-good.ThereIs:There are'), found.join(', '));
  assert.ok(found.includes('Vale:write-good.So:So'), found.join(', '));
  assert.ok(found.some((f) => f.startsWith('Vale:proselint.Cliches') && f.endsWith(':at the end of the day')), found.join(', '));
  assert.ok(found.some((f) => f.startsWith('Vale:proselint.EtAl:')), found.join(', '));

  config.updateSettings({ valeRules: { 'write-good.So': false } });
  const after = (await checkLatex(src)).map((d) => d.rule);
  assert.ok(!after.includes('Vale:write-good.So'));
  config.updateSettings({ valeRules: {} });
});

test('AI-style phrasing check on a rewrite (Vale)', { skip: !available && 'Vale not available' }, async () => {
  const rw = await import('../server/rewrite.js');
  const found = await rw.newAiPhrases('We study the proof. Moreover, it holds.', 'We delve into the proof. Moreover, it holds.');
  assert.ok(found.some((f) => /delve/i.test(f.match)), JSON.stringify(found));
  assert.ok(!found.some((f) => /Moreover/.test(f.match)), 'phrases already in the original are not reported');
});
