import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

fs.mkdirSync(distDir, { recursive: true });

const result = await esbuild.build({
  entryPoints: [path.join(rootDir, 'ui', 'src', 'main.tsx')],
  bundle: true,
  minify: true,
  write: false,
  format: 'iife',
  target: ['es2022', 'chrome120'],
  jsx: 'automatic',
  outdir: distDir,
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  logLevel: 'info',
});

let jsCode = '';
let cssCode = '';

for (const file of result.outputFiles) {
  if (file.path.endsWith('.js')) {
    jsCode += file.text;
  } else if (file.path.endsWith('.css')) {
    cssCode += file.text;
  }
}

// Safely escape closing tags so inline script/style cannot terminate prematurely.
const safeCss = cssCode.replace(/<\/style/gi, '<\\/style');
const safeJs = jsCode.replace(/<\/script/gi, '<\\/script');

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Tabula — Spatial Canvas Browser</title>
    <style>${safeCss}</style>
  </head>
  <body>
    <div id="root"></div>
    <script>${safeJs}</script>
  </body>
</html>
`;

const outHtmlPath = path.join(distDir, 'index.html');
fs.writeFileSync(outHtmlPath, html, 'utf8');
const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`[tabula] Built single-file UI dist/index.html (${kb} KiB).`);
