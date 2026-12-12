import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'tabula');

fs.mkdirSync(targetDir, { recursive: true });

const copyRecursive = (src, dest) => {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.copyFileSync(src, dest);
  }
};

for (const item of ['plugin.json', 'mcp_config.json', 'assets', 'dist']) {
  const srcPath = path.join(rootDir, item);
  if (!fs.existsSync(srcPath)) {
    console.error(`[tabula] Missing ${item}. Run "npm run build" first.`);
    process.exit(1);
  }
  copyRecursive(srcPath, path.join(targetDir, item));
}

console.log(`[tabula] Installed Antigravity plugin to ${targetDir}`);
