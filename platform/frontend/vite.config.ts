import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/console/',
  plugins: [react()],
  build: {
    outDir: '../app/static/console',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8796',
      '/uploads': 'http://127.0.0.1:8796',
      '/geo': 'http://127.0.0.1:8796',
    },
  },
});
