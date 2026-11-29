// Sync with Overleaf through its Git integration (an Overleaf premium feature).
// Overleaf's Git address for a project is https://git.overleaf.com/<project id>; it logs in with
// the username "git" and a Git authentication token created in Overleaf > Account Settings.
// The token is passed to git only through environment variables for each command, so it is
// never written into the project's .git/config.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getSettings } from './config.js';
import { workspaceDir, projectDir, validProjectName, HttpError } from './projects.js';

const OVERLEAF_HOST = 'https://git.overleaf.com/';

/** Accepts an Overleaf project URL, a git.overleaf.com URL, or a bare project id. */
export function overleafGitUrl(input) {
  const text = String(input || '').trim();
  let m = text.match(/overleaf\.com\/(?:project|read)\/([0-9a-f]{24})/i);
  if (m) return `${OVERLEAF_HOST}${m[1]}`;
  m = text.match(/git\.overleaf\.com\/([0-9a-f]{24})/i);
  if (m) return `${OVERLEAF_HOST}${m[1]}`;
  if (/^[0-9a-f]{24}$/i.test(text)) return `${OVERLEAF_HOST}${text}`;
  if (/^https:\/\//.test(text)) return text; // some other Git server
  throw new HttpError(400, 'Paste the project\'s Overleaf address, e.g. https://www.overleaf.com/project/64a1b2c3d4e5f6a7b8c9d0e1');
}

function gitEnv(remoteUrl) {
  const s = getSettings();
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C' };
  const entries = [
    ['user.name', s.gitUserName || 'Folio'],
    ['user.email', s.gitUserEmail || 'folio@localhost'],
    ['core.quotepath', 'false'],
    ['core.autocrlf', 'false'], // keep Overleaf's line endings; Git for Windows would otherwise convert them
  ];
  if (s.overleafToken && (!remoteUrl || remoteUrl.startsWith(OVERLEAF_HOST))) {
    const basic = Buffer.from(`git:${s.overleafToken}`).toString('base64');
    entries.push([`http.${OVERLEAF_HOST}.extraHeader`, `Authorization: Basic ${basic}`]);
    // Stop any saved Windows credential from being used instead of the token.
    entries.push([`credential.${OVERLEAF_HOST}.helper`, '']);
  }
  env.GIT_CONFIG_COUNT = String(entries.length);
  entries.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${i}`] = k; env[`GIT_CONFIG_VALUE_${i}`] = v; });
  return env;
}

function git(args, { cwd, remoteUrl, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    const child = spawn('git', args, { cwd, env: gitEnv(remoteUrl), windowsHide: true });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: e.code === 'ENOENT' ? 'Git is not installed. Install "Git for Windows" from https://git-scm.com and restart Folio.' : String(e) });
    });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: out.trim(), err: err.trim() }); });
  });
}

function explain(err) {
  if (/Authentication failed|401|403|could not read Username|terminal prompts disabled/i.test(err)) {
    return 'Overleaf refused the login. In Settings, paste a Git authentication token from Overleaf (Account Settings > Git Integration).';
  }
  if (/not found|404|does not appear to be a git repository/i.test(err)) return 'Overleaf could not find that project. Check the address, and that your account can open it.';
  if (/Could not resolve host|unable to access|timed out|Failed to connect/i.test(err)) return 'Could not reach Overleaf. Check your internet connection.';
  return err;
}

async function remoteUrlOf(dir) {
  const r = await git(['remote', 'get-url', 'origin'], { cwd: dir });
  return r.code === 0 ? r.out : null;
}

export async function cloneProject(input, name) {
  const url = overleafGitUrl(input);
  if (url.startsWith(OVERLEAF_HOST) && !getSettings().overleafToken) {
    throw new HttpError(400, 'Add your Overleaf Git token in Settings first (Overleaf > Account Settings > Git Integration > Generate token).');
  }
  const folder = (name || '').trim() || url.split('/').pop();
  if (!validProjectName(folder)) throw new HttpError(400, 'That folder name is not allowed.');
  const dest = path.join(workspaceDir(), folder);
  if (fs.existsSync(dest)) throw new HttpError(409, `A project named "${folder}" already exists.`);
  const r = await git(['clone', url, dest], { cwd: workspaceDir(), remoteUrl: url, timeoutMs: 600000 });
  if (r.code !== 0) {
    fs.rmSync(dest, { recursive: true, force: true });
    throw new HttpError(502, explain(r.err));
  }
  return folder;
}

async function conflictedFiles(dir) {
  const r = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: dir });
  return r.out ? r.out.split('\n') : [];
}

async function defaultBranch(dir) {
  const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir });
  return head.code === 0 && head.out !== 'HEAD' ? head.out : 'master';
}

export async function status(project) {
  const dir = projectDir(project);
  if (!fs.existsSync(path.join(dir, '.git'))) return { isGit: false };
  const remote = await remoteUrlOf(dir);
  const st = await git(['status', '--porcelain=v1', '-b'], { cwd: dir });
  const lines = st.out.split('\n').filter(Boolean);
  const branchLine = lines.shift() || '';
  const ahead = Number((branchLine.match(/ahead (\d+)/) || [])[1] || 0);
  const behind = Number((branchLine.match(/behind (\d+)/) || [])[1] || 0);
  const changes = lines.map((l) => ({ status: l.slice(0, 2).trim(), file: l.slice(3).replace(/^"|"$/g, '') }));
  const merging = fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'));
  return {
    isGit: true,
    remote,
    isOverleaf: Boolean(remote && remote.startsWith(OVERLEAF_HOST)),
    changes,
    ahead,
    behind,
    merging,
    conflicts: merging ? await conflictedFiles(dir) : [],
  };
}

/**
 * Sync = save local edits as a commit, bring in coauthors' changes from Overleaf, then send ours.
 * If both sides changed the same lines, the files get conflict markers and the user resolves them.
 */
export async function sync(project, message) {
  const dir = projectDir(project);
  if (!fs.existsSync(path.join(dir, '.git'))) throw new HttpError(400, 'This project is not linked to Overleaf.');
  const remote = await remoteUrlOf(dir);
  if (!remote) throw new HttpError(400, 'This project has no Overleaf address.');
  const steps = [];
  let pulledFiles = [];
  const branch = await defaultBranch(dir);

  // Finishing a merge whose conflicts the user has fixed?
  if (fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD'))) {
    const stillConflicted = [];
    for (const f of await conflictedFiles(dir)) {
      const text = fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '';
      if (/^(<{7}|>{7}) /m.test(text)) stillConflicted.push(f);
    }
    if (stillConflicted.length) {
      return { ok: false, conflicts: stillConflicted, message: 'Some files still have conflict markers (<<<<<<< ... >>>>>>>). Edit them to keep the right text, then sync again.' };
    }
    await git(['add', '-A'], { cwd: dir });
    const c = await git(['commit', '--no-edit'], { cwd: dir });
    if (c.code !== 0) return { ok: false, message: c.err || c.out };
    steps.push('Finished merging your coauthors\' changes.');
  }

  await git(['add', '-A'], { cwd: dir });
  const staged = await git(['diff', '--cached', '--quiet'], { cwd: dir });
  if (staged.code === 1) {
    const msg = (message || '').trim() || `Edits from Folio (${new Date().toLocaleString()})`;
    const c = await git(['commit', '-m', msg], { cwd: dir });
    if (c.code !== 0) return { ok: false, message: c.err || c.out };
    steps.push('Saved your local edits.');
  }

  const fetch = await git(['fetch', 'origin'], { cwd: dir, remoteUrl: remote, timeoutMs: 300000 });
  if (fetch.code !== 0) return { ok: false, message: explain(fetch.err) };

  const remoteRef = `origin/${branch}`;
  const hasRemote = (await git(['rev-parse', '--verify', '--quiet', remoteRef], { cwd: dir })).code === 0;
  if (hasRemote) {
    const incoming = await git(['rev-list', '--count', `HEAD..${remoteRef}`], { cwd: dir });
    if (Number(incoming.out) > 0) {
      const changed = await git(['diff', '--name-only', `HEAD...${remoteRef}`], { cwd: dir });
      const merge = await git(['merge', '--no-edit', remoteRef], { cwd: dir });
      if (merge.code !== 0) {
        const conflicts = await conflictedFiles(dir);
        if (conflicts.length) {
          return {
            ok: false, conflicts, pulledFiles: changed.out ? changed.out.split('\n') : [],
            message: 'You and a coauthor changed the same lines. The files listed have both versions between <<<<<<< and >>>>>>> markers. Keep the right text, delete the markers, then press Sync again.',
          };
        }
        return { ok: false, message: merge.err || merge.out };
      }
      steps.push(`Got ${incoming.out} update(s) from Overleaf.`);
      pulledFiles = changed.out ? changed.out.split('\n') : [];
    }
  }

  const outgoing = hasRemote ? await git(['rev-list', '--count', `${remoteRef}..HEAD`], { cwd: dir }) : { out: '1' };
  if (Number(outgoing.out) > 0) {
    const push = await git(['push', 'origin', `HEAD:${branch}`], { cwd: dir, remoteUrl: remote, timeoutMs: 300000 });
    if (push.code !== 0) {
      if (/rejected|non-fast-forward|fetch first/i.test(push.err)) {
        return { ok: false, message: 'A coauthor changed the project on Overleaf while syncing. Press Sync again.' };
      }
      return { ok: false, message: explain(push.err) };
    }
    steps.push('Sent your edits to Overleaf.');
  }
  if (!steps.length) steps.push('Already up to date.');
  return { ok: true, message: steps.join(' '), pulledFiles };
}

/** Recent history for the History panel. */
export async function history(project, limit = 50) {
  const dir = projectDir(project);
  if (!fs.existsSync(path.join(dir, '.git'))) return [];
  const r = await git(['log', `-${limit}`, '--date=iso-strict', '--pretty=format:%H%x1f%an%x1f%ad%x1f%s', '--name-only'], { cwd: dir });
  if (r.code !== 0) return [];
  return r.out.split('\n\n').map((block) => {
    const [head, ...files] = block.split('\n');
    const [hash, author, date, subject] = head.split('\x1f');
    return { hash, author, date, subject, files: files.filter(Boolean) };
  }).filter((c) => c.hash);
}

/** Diff of one commit, or of the working copy against the last sync when hash is omitted. */
export async function diff(project, hash) {
  const dir = projectDir(project);
  if (hash && !/^[0-9a-f]{7,40}$/i.test(hash)) throw new HttpError(400, 'Bad commit id.');
  const args = hash ? ['show', '--format=', '--no-color', '--word-diff=plain', hash] : ['diff', '--no-color', '--word-diff=plain', 'HEAD'];
  const r = await git(args, { cwd: dir, timeoutMs: 60000 });
  return r.out;
}
