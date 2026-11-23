import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 视觉走查专用 dev 服务（桩桥＋种子数据；不进产品构建）
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  server: { port: 5199, strictPort: true },
});