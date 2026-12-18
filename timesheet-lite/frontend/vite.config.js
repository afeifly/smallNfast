import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8'))

// https://vitejs.dev/config/
export default defineConfig({
    plugins: [vue()],
    define: {
        __APP_VERSION__: JSON.stringify(pkg.version)
    },
    server: {
        host: '0.0.0.0', // Listen on all network interfaces
        allowedHosts: ['timesheet.suto-portal.com', 'eco.exmm.top'],
        proxy: {
            '/api': {
                target: 'http://127.0.0.1:8003',
                changeOrigin: true,
                rewrite: (path) => path.replace(/^\/api/, '')
            }
        }
    }
})
