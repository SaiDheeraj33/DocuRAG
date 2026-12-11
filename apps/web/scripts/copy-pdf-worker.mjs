// pdf.js parses PDFs in a web worker. Serve the worker file from our own origin
// (public/) so the viewer needs no third-party CDN.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(
  path.dirname(require.resolve('pdfjs-dist/package.json')),
  'build',
  'pdf.worker.min.mjs',
);
const target = path.join(here, '..', 'public', 'pdf.worker.min.mjs');
mkdirSync(path.dirname(target), { recursive: true });
copyFileSync(source, target);
