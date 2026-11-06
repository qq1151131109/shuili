import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

const outDir = fileURLToPath(new URL('../../platform/app/static/three-real/', import.meta.url))
export default defineConfig({
  base: '/three-real/',
  build: {
    outDir, emptyOutDir: true, target: 'es2022',
    rollupOptions: { input: fileURLToPath(new URL('./index.html', import.meta.url)) },
  },
})
