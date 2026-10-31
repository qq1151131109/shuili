import { defineConfig } from 'vite'
export default defineConfig({
  base: '/aukerman-preview/',
  build: {
    outDir: '../../platform/app/static/aukerman-preview',
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
})
