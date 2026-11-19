/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

// P-12：dev 用 /api 代理到 server:8080 同源；生产内网反代同源部署，不新增 CORS 面
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    proxy: {
      '/api': {target: 'http://localhost:8080', changeOrigin: false},
    },
  },
  test: {
    environment: 'jsdom',
    // jsdom 29 默认 about:blank 为 opaque origin、localStorage 为空桩——显式给源
    environmentOptions: {jsdom: {url: 'http://localhost/'}},
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  },
});
