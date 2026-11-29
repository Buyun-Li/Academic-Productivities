// Installs or updates Folio's components when package-lock.json changed (e.g. after pulling updates).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = path.join(root, 'package-lock.json');
const stamp = path.join(root, 'node_modules', '.folio-installed');
const hash = crypto.createHash('sha1').update(fs.readFileSync(lock)).digest('hex');
const current = fs.existsSync(stamp) ? fs.readFileSync(stamp, 'utf8').trim() : '';
if (current !== hash) {
  console.log('  Installing Folio\'s components (first run or after an update). This takes a minute...');
  const r = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error('\n  Installing failed. Check your internet connection and try again.'); process.exit(1); }
  fs.writeFileSync(stamp, hash);
}
