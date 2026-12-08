import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = pkg.version;
const rawMode = process.argv[2] || process.env.VITE_BUILD_MODE || '';
const oem = (process.argv[3] || process.env.VITE_OEM || 'suto').toLowerCase();
const isAtlas = oem === 'atlas' || oem === 'atlascopco';
const mode = isAtlas ? 'basic' : (rawMode ? String(rawMode).toLowerCase() : '');
const modeSuffix = mode ? `_${mode}` : '';
const appPrefix = isAtlas ? 'atlas-app' : 's4a-app';

const distDir = path.join(rootDir, 'dist-packages');
if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true });
}

console.log(`[package-artifacts] Packaging versioned artifacts for v${version}${mode ? ` [${mode}]` : ''}...`);

let packagedCount = 0;

// 1. macOS DMG (Single clean installer)
const dmgDir = path.join(rootDir, 'src-tauri', 'target', 'release', 'bundle', 'dmg');
if (fs.existsSync(dmgDir)) {
  const dmgs = fs.readdirSync(dmgDir).filter(f => f.endsWith('.dmg'));
  for (const dmg of dmgs) {
    const src = path.join(dmgDir, dmg);
    const destName = `${appPrefix}_${version}${modeSuffix}.dmg`;
    const dest = path.join(distDir, destName);
    fs.copyFileSync(src, dest);
    console.log(`[package-artifacts] macOS DMG -> ${destName}`);
    packagedCount++;
  }
}

// 2. Android APK (Single clean APK)
const apkBaseDir = path.join(rootDir, 'src-tauri', 'gen', 'android', 'app', 'build', 'outputs', 'apk');
function findApks(dir) {
  let apks = [];
  if (!fs.existsSync(dir)) return apks;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      apks = apks.concat(findApks(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.apk')) {
      apks.push(fullPath);
    }
  }
  return apks;
}

const apks = findApks(apkBaseDir);
for (const apk of apks) {
  const destName = `${appPrefix}_${version}${modeSuffix}.apk`;
  const dest = path.join(distDir, destName);
  fs.copyFileSync(apk, dest);
  console.log(`[package-artifacts] Android APK -> ${destName}`);
  packagedCount++;
}

// 3. Windows EXE (Single standalone portable EXE)
const releaseDir = path.join(rootDir, 'src-tauri', 'target', 'release');
if (fs.existsSync(releaseDir)) {
  const exes = fs.readdirSync(releaseDir).filter(f => f.endsWith('.exe') && !f.includes('build') && !f.includes('installer') && !f.includes('setup'));
  for (const exe of exes) {
    const src = path.join(releaseDir, exe);
    const destName = `${appPrefix}_${version}${modeSuffix}_x64.exe`;
    const dest = path.join(distDir, destName);
    fs.copyFileSync(src, dest);
    console.log(`[package-artifacts] Windows EXE -> ${destName}`);
    packagedCount++;
  }
}

console.log(`[package-artifacts] Finished packaging ${packagedCount} artifact(s) into dist-packages/`);
