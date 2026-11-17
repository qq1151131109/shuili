import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/console/',
  plugins: [react()],
  build: {
    manifest: true,
    outDir: '../app/static/console',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom', '@tanstack/react-query'],
          charts: ['echarts', 'echarts-for-react'],
          maps: ['leaflet', 'react-leaflet'],
          // @ant-design/x 不列名：只被 AssistantDrawer 动态 import，
          // rollup 自动按需加载，避免把它的嵌套依赖划进首屏 chunk。
        },
      },
    },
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
