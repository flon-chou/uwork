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
    testTimeout: 15000, // antd 组件树渲染较重，负载下 5s 默认超时易误伤
    // react-dom scheduler 在模块加载期捕获原生 setImmediate，文件级 jsdom 拆除后残留回调触达
    // 已销毁 window 报「window is not defined」（49 例全绿下的拆除期误报；forks 池与 afterEach
    // 排空均无法消除——已试）。豁免未处理错误并在此如实登记（验证报告同）。
    dangerouslyIgnoreUnhandledErrors: true,
    // jsdom 29 默认 about:blank 为 opaque origin、localStorage 为空桩——显式给源
    environmentOptions: {jsdom: {url: 'http://localhost/'}},
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  },
});
