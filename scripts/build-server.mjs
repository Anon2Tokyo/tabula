import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

fs.mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(rootDir, 'server', 'index.ts')],
  outfile: path.join(distDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: false,
  banner: {
    js: [
      '#!/usr/bin/env node',
      "import { createRequire as __tabulaCreateRequire } from 'node:module';",
      'const require = __tabulaCreateRequire(import.meta.url);',
    ].join('\n'),
  },
  logLevel: 'info',
});

console.log('[tabula] Built dist/server.mjs successfully.');
