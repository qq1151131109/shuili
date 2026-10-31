import { defineConfig } from 'vite'
export default defineConfig({
  base: '/detroit-preview/',
  build: {
    outDir: '../../platform/app/static/detroit-preview',
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
})
