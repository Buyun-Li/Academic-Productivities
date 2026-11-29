import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setup } from './helpers.js';

const { base, workspace } = await setup();
const git = await import('../server/git.js');

const run = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=co', '-c', 'user.email=co@x', ...args], { cwd, stdio: 'pipe' }).toString();
const remote = path.join(base, 'remote.git');
const coauthor = path.join(base, 'coauthor');
const mine = path.join(workspace, 'paper');
const coWrite = (from, to) => {
  run(coauthor, 'pull', '-q');
  const f = path.join(coauthor, 'main.tex');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(from, to));
  run(coauthor, 'commit', '-qam', 'coauthor edit');
  run(coauthor, 'push', '-q');
};
const mineFile = path.join(mine, 'main.tex');
const myWrite = (from, to) => fs.writeFileSync(mineFile, fs.readFileSync(mineFile, 'utf8').replace(from, to));

test('Overleaf addresses', () => {
  assert.equal(git.overleafGitUrl('https://www.overleaf.com/project/64a1b2c3d4e5f6a7b8c9d0e1'), 'https://git.overleaf.com/64a1b2c3d4e5f6a7b8c9d0e1');
  assert.equal(git.overleafGitUrl('64a1b2c3d4e5f6a7b8c9d0e1'), 'https://git.overleaf.com/64a1b2c3d4e5f6a7b8c9d0e1');
  assert.throws(() => git.overleafGitUrl('not a project'));
});

test('sync: local edits, coauthor edits, conflicts', async () => {
  execFileSync('git', ['init', '-q', '--bare', '-b', 'master', remote]);
  execFileSync('git', ['clone', '-q', remote, coauthor], { stdio: 'pipe' });
  fs.writeFileSync(path.join(coauthor, 'main.tex'), 'Intro.\n\nMiddle.\n\nEnd.\n');
  run(coauthor, 'add', '.');
  run(coauthor, 'commit', '-qm', 'init');
  run(coauthor, 'push', '-q', 'origin', 'master');
  execFileSync('git', ['clone', '-q', remote, mine], { stdio: 'pipe' });

  myWrite('Intro.', 'Intro, edited by me.');
  let r = await git.sync('paper');
  assert.ok(r.ok, r.message);

  coWrite('End.', 'End, edited by coauthor.');
  myWrite('Middle.', 'Middle, edited by me.');
  r = await git.sync('paper');
  assert.ok(r.ok, r.message);
  assert.deepEqual(r.pulledFiles, ['main.tex']);
  assert.equal(fs.readFileSync(mineFile, 'utf8'), 'Intro, edited by me.\n\nMiddle, edited by me.\n\nEnd, edited by coauthor.\n');

  coWrite('Middle, edited by me.', 'Middle, coauthor version.');
  myWrite('Middle, edited by me.', 'Middle, my version.');
  r = await git.sync('paper');
  assert.equal(r.ok, false);
  assert.deepEqual(r.conflicts, ['main.tex']);
  assert.equal((await git.status('paper')).merging, true);

  r = await git.sync('paper'); // markers still there
  assert.equal(r.ok, false);
  assert.match(r.message, /conflict markers/);

  fs.writeFileSync(mineFile, 'Intro, edited by me.\n\nMiddle, agreed version.\n\nEnd, edited by coauthor.\n');
  r = await git.sync('paper');
  assert.ok(r.ok, r.message);
  run(coauthor, 'pull', '-q');
  assert.match(fs.readFileSync(path.join(coauthor, 'main.tex'), 'utf8'), /agreed version/);
  assert.ok((await git.history('paper')).length >= 4);
});
