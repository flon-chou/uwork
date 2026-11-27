import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

function smokeHtml(): Plugin {
  return {
    name: "chat-smoke-html",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "index.html",
        source: `<!doctype html><html lang="zh-CN" data-uw-brightness="light"><head><meta charset="UTF-8"><title>UWork 聊天冒烟</title><link rel="stylesheet" href="./chat-smoke.css"></head><body><div id="root"></div><script type="module" src="./chat-smoke.js"></script></body></html>`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), smokeHtml()],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "out/chat-smoke",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: "src/renderer/chat-smoke.tsx",
      formats: ["es"],
      fileName: () => "chat-smoke.js",
      cssFileName: "chat-smoke",
    },
    rollupOptions: { output: { codeSplitting: false } },
  },
});
