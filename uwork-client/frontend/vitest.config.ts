/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 组件测试基建（Q-4）：形制对齐 uwork-console 先例（jsdom＋testing-library）。
// electron-vite 走默认布局（仓库无 electron.vite.config.ts），渲染层源码全部相对导入、零构建别名——
// 测试圈定 src/renderer/src（即 electron-vite 默认 renderer 根），路径解析与构建同构，无需另设别名。
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    maxWorkers: 2,
    testTimeout: 30000, // antd 组件树渲染较重（沿 console 先例留足裕度）
    // jsdom 默认 about:blank 为 opaque origin、localStorage 为空桩——显式给源
    environmentOptions: { jsdom: { url: "http://localhost/" } },
    include: [
      "src/renderer/src/**/*.{test,spec}.{ts,tsx}",
      // T-d07/T-d08：主进程可测部分（settings/updater 纯逻辑，零 electron 导入）
      "src/main/__tests__/**/*.{test,spec}.ts",
      // 跨层共享纯逻辑（安全 ID 等，零 electron 导入）
      "src/shared/__tests__/**/*.{test,spec}.ts",
    ],
    setupFiles: ["./src/renderer/src/test/setup.ts"],
  },
});
