// Downloading and unpacking the optional tools Folio installs (LanguageTool, Java, Vale).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const IS_WIN = process.platform === 'win32';

/**
 * Download `url` to `dest`. `progress` (optional) is an object whose `received`/`total` are updated.
 * If `sha256` is given, the file is checked and deleted when it does not match.
 */
export async function download(url, dest, { label = path.basename(dest), sha256, progress } = {}) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length')) || null;
  if (progress) Object.assign(progress, { label, received: 0, total });
  const hash = crypto.createHash('sha256');
  const counter = new TransformStream({
    transform(chunk, controller) {
      if (progress) progress.received += chunk.byteLength;
      hash.update(chunk);
      controller.enqueue(chunk);
    },
  });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await pipeline(Readable.fromWeb(res.body.pipeThrough(counter)), fs.createWriteStream(dest));
  if (sha256 && hash.digest('hex') !== sha256.toLowerCase()) {
    fs.rmSync(dest, { force: true });
    throw new Error(`The download of ${label} was corrupted. Please try again.`);
  }
}

/** Fetch a small text file (e.g. a checksums list). */
export async function fetchText(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  return res.text();
}

/** Unpack a .zip or .tar.gz archive into destDir. */
export function extract(archive, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const isZip = archive.toLowerCase().endsWith('.zip');
  // On Windows use the built-in tar.exe by full path: a "tar" from Git or MSYS earlier on PATH cannot read zips.
  const winTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const attempts = IS_WIN
    ? [[winTar, ['-xf', archive, '-C', destDir]],
      ...(isZip ? [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`]]] : [])]
    : isZip
      ? (process.platform === 'darwin'
        ? [['tar', ['-xf', archive, '-C', destDir]]]
        : [['unzip', ['-q', '-o', archive, '-d', destDir]], ['python3', ['-m', 'zipfile', '-e', archive, destDir]]])
      : [['tar', ['-xzf', archive, '-C', destDir]]];
  for (const [cmd, args] of attempts) {
    const r = spawnSync(cmd, args, { windowsHide: true, encoding: 'utf8' });
    if (!r.error && r.status === 0) return;
  }
  throw new Error(`Could not unpack ${path.basename(archive)}.`);
}

/** Turn fetch's terse "fetch failed" into something a person can act on. */
export function explainDownloadError(e, what) {
  const detail = e?.cause?.code || e?.cause?.message || '';
  return /fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|ECONNREFUSED/i.test(`${detail} ${e.message}`)
    ? `Could not download ${what}. Check the internet connection and try again.${detail ? ` (${detail})` : ''}`
    : e.message;
}
