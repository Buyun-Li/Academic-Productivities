// Every test file gets its own temporary Folio data folder and projects folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-test-'));
  process.env.FOLIO_HOME = path.join(base, 'home');
  const workspace = path.join(base, 'projects');
  fs.mkdirSync(workspace, { recursive: true });
  const config = await import('../server/config.js');
  config.ensureAppDir();
  config.updateSettings({ workspaceDir: workspace });
  return { base, workspace, config };
}

export function writeProject(workspace, name, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(workspace, name, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}
