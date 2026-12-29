import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from "vite-plugin-singlefile"
import packageJson from './package.json'

const useSingleFile = process.env.VITE_SINGLE_FILE === 'true';

const PRODUCTION_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self' http: https: ws: wss:; object-src 'none'; base-uri 'self';";

function prodCspPlugin() {
  return {
    name: 's4a-prod-csp',
    apply: 'build',
    transformIndexHtml(html) {
      if (useSingleFile) return html;
      return html.replace(
        '<meta charset="UTF-8" />',
        `<meta charset="UTF-8" />\n  <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`
      );
    }
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const rawOem = process.env.VITE_OEM || process.env.OEM || (mode === 'atlas' || mode === 'atlascopco' ? 'atlas' : 'suto');
  const oem = ['atlas', 'atlascopco'].includes(String(rawOem).toLowerCase()) ? 'atlas' : 'suto';
  process.env.VITE_OEM = oem;

  const rawMode = oem === 'atlas'
    ? 'basic'
    : (process.env.VITE_BUILD_MODE || process.env.BUILD_MODE || (mode === 'basic' ? 'basic' : 'full'));
  const buildMode = String(rawMode).toLowerCase() === 'basic' ? 'basic' : 'full';
  process.env.VITE_BUILD_MODE = buildMode;

  return {
    plugins: useSingleFile ? [react(), viteSingleFile()] : [react(), prodCspPlugin()],
    define: {
      __APP_VERSION__: JSON.stringify(packageJson.version),
      __BUILD_MODE__: JSON.stringify(buildMode),
      __OEM__: JSON.stringify(oem),
    },
    base: './',
    server: {
      host: true,
      allowedHosts: true
    },
    preview: {
      allowedHosts: true
    },
    test: {
      environment: 'jsdom',
      setupFiles: './src/setupTests.js',
      globals: true
    }
  };
})
