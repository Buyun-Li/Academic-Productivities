// Bundles the editor page (client/) into public/. Run automatically by "npm start".
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'public');
fs.mkdirSync(out, { recursive: true });

await build({
  entryPoints: [path.join(root, 'client', 'main.js')],
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  sourcemap: true,
  outfile: path.join(out, 'app.js'),
  logLevel: 'warning',
});
for (const f of ['index.html', 'styles.css', 'favicon.svg']) {
  fs.copyFileSync(path.join(root, 'client', f), path.join(out, f));
}
fs.copyFileSync(path.join(root, 'node_modules', 'pdfjs-dist', 'build', 'pdf.worker.min.mjs'), path.join(out, 'pdf.worker.min.mjs'));
console.log('  Editor page built.');
