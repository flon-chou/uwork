/// <reference types="vitest/config" />
import path from 'node:path';
import react from '@vitejs/plugin-react';
import {defineConfig} from 'vite';

// P-12：dev 用 /api 代理到 server:8080 同源；生产内网反代同源部署，不新增 CORS 面
export default defineConfig({
  plugins: [react()],
  resolve: {alias: {'@': path.resolve(import.meta.dirname ?? '.', 'src')}},
  server: {
    port: 5180,
    proxy: {
      '/api': {target: 'http://localhost:8080', changeOrigin: false},
    },
  },
  test: {
    environment: 'jsdom',
    testTimeout: 60000, // antd 组件树渲染较重；本机重载下 30s 仍会误伤并污染后续用例，保留完整断言
    // jsdom 29 默认 about:blank 为 opaque origin、localStorage 为空桩——显式给源
    environmentOptions: {jsdom: {url: 'http://localhost/'}},
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  },
});
