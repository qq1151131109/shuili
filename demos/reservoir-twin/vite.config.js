import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { templateCompilerOptions } from '@tresjs/core'

export default defineConfig({
  base: './',
  plugins: [vue({ template: { compilerOptions: templateCompilerOptions.template.compilerOptions } })],
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 1500,
    rollupOptions: { output: { manualChunks: { engine: ['three', '@tresjs/core'], ui: ['vue'] } } },
  },
})
