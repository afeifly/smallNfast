#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

// Arguments can include mode (full, basic) or oem (suto, atlas)
let mode = process.env.VITE_BUILD_MODE || 'full';
let oem = process.env.VITE_OEM || 'suto';
const extraArgs = [];

for (const arg of process.argv.slice(2)) {
  if (arg === 'basic' || arg === 'full') {
    mode = arg;
  } else if (arg === 'atlas' || arg === 'atlascopco') {
    oem = 'atlas';
  } else if (arg === 'suto') {
    oem = 'suto';
  } else {
    extraArgs.push(arg);
  }
}

if (oem === 'atlas') {
  mode = 'basic';
}

process.env.VITE_BUILD_MODE = mode;
process.env.VITE_OEM = oem;

const tauriArgs = ['tauri', 'build'];
if (oem === 'atlas' && !extraArgs.includes('--config')) {
  tauriArgs.push('--config', 'src-tauri/tauri.atlas.json');
}
tauriArgs.push(...extraArgs);

console.log(`[tauri-build] Building Tauri application in [${oem}/${mode}] mode...`);

const isWin = process.platform === 'win32';
const cmd = isWin ? 'npx.cmd' : 'npx';

const child = spawn(cmd, tauriArgs, {
  cwd: rootDir,
  stdio: 'inherit',
  shell: isWin,
  env: process.env,
});

child.on('exit', (code) => process.exit(code ?? 0));
