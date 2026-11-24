/**
 * DOM 对比度与控制台审计（T13）：连接已开启 remote-debugging 的 Chromium。
 * 用法：CHROME_DEVTOOLS_HTTP_URL=http://127.0.0.1:9222 node scripts/dom-audit.js \
 *        --url http://localhost:5297 --out docs/reports/assets/client-shell-chat-redesign-2026-11
 * 产出：每条路由亮/暗截图、审计 JSON；对比度 <4.5 或控制台错误时退出码 1。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback;
}

const httpUrl = process.env.CHROME_DEVTOOLS_HTTP_URL;
if (!httpUrl) throw new Error("CHROME_DEVTOOLS_HTTP_URL 未设置（Chromium remote debugging 地址）");
const targetUrl = arg("url", "http://localhost:5297");
const outDir = arg("out", "docs/reports/assets/client-shell-chat-redesign-2026-11");
const routes = arg("routes", "/,/workspace,/billing,/settings,/knowledge,/capabilities,/experts,/migration,/organization").split(",");
mkdirSync(outDir, { recursive: true });

const targets = await fetch(`${httpUrl}/json`).then((r) => r.json());
const target = targets.find((item) => item.type === "page" && item.url.startsWith(targetUrl.split("/").slice(0, 3).join("/")))
  ?? targets.find((item) => item.type === "page");
if (!target) throw new Error("Chromium 没有可用页面");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});

let messageId = 0;
const pending = new Map();
const consoleErrors = [];
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id !== undefined && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
    return;
  }
  if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
    const text = message.params.args.map((arg) => JSON.stringify(arg.value ?? arg.description ?? arg)).join(" ");
    if (!text.includes("Warning: [antd") && !text.includes("[antd:")) {
      consoleErrors.push({ route: currentRoute, text });
    }
  }
  if (message.method === "Runtime.exceptionThrown") {
    consoleErrors.push({ route: currentRoute, text: message.params.exceptionDetails.text ?? "uncaught exception" });
  }
});

function send(method, params = {}) {
  const id = ++messageId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

let currentRoute = "/";
await send("Runtime.enable");
await send("Page.enable");
await send("Runtime.evaluate", { expression: `location.href = ${JSON.stringify(targetUrl)}`, awaitPromise: true });
await new Promise((resolve) => setTimeout(resolve, 800));
await send("Page.reload", { ignoreCache: true });
await new Promise((resolve) => setTimeout(resolve, 800));

const auditFunction = `() => {
  const parseColor = (value) => {
    const match = value.match(/rgba?\\(([^)]+)\\)/);
    if (!match) return null;
    const parts = match[1].split(/[\\s,\\/]+/).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const composite = (fg, bg) => ({
    r: Math.round(fg.a * fg.r + (1 - fg.a) * bg.r),
    g: Math.round(fg.a * fg.g + (1 - fg.a) * bg.g),
    b: Math.round(fg.a * fg.b + (1 - fg.a) * bg.b), a: 1,
  });
  const luminance = ({ r, g, b }) => {
    const [lr, lg, lb] = [r, g, b].map((v) => {
      const channel = v / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
  };
  const ratio = (a, b) => {
    const l1 = luminance(a); const l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const violations = [];
  for (const element of document.querySelectorAll("body *")) {
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none" || element.getAttribute("aria-hidden") === "true") continue;
    if (!(element.offsetWidth || element.offsetHeight || element.getClientRects().length)) continue;
    if (element instanceof HTMLButtonElement && element.disabled) continue;
    const control = element.closest('button, a, input, textarea, select, [role="button"]');
    if (control) {
      const fgAlpha = parseColor(getComputedStyle(control).color)?.a ?? 1;
      if (fgAlpha < 0.35 || (control instanceof HTMLButtonElement && control.disabled)) continue;
    }
    if (element.getAttribute("aria-disabled") === "true") continue;
    const ownText = Array.from(element.childNodes).filter((node) => node.nodeType === 3).map((node) => node.textContent?.trim()).join("");
    if (!ownText) continue;
    let fg = parseColor(style.color);
    if (!fg) continue;
    let node = element; let bg = null;
    while (node && node !== document.documentElement) {
      const value = parseColor(getComputedStyle(node).backgroundColor);
      if (value && value.a > 0) {
        bg = bg === null ? value : composite(value, bg);
        if (bg.a >= 1) break;
      }
      node = node.parentElement;
    }
    if (!bg) bg = { r: 255, g: 255, b: 255, a: 1 };
    if (fg.a < 1) fg = composite(fg, bg);
    const value = ratio(fg, bg);
    const fontSize = Number.parseFloat(style.fontSize);
    const bold = Number.parseInt(style.fontWeight, 10) >= 600;
    const threshold = fontSize >= 24 || (fontSize >= 18.66 && bold) ? 3 : 4.5;
    if (value < threshold) violations.push({ text: ownText.slice(0, 60), fg: style.color, bg: style.backgroundColor, ratio: Number(value.toFixed(2)), threshold });
  }
  return {
    brightness: document.documentElement.dataset.uwBrightness,
    title: document.title,
    textLength: document.body.innerText.length,
    navItems: Array.from(document.querySelectorAll(".uw-nav a")).map((a) => a.textContent?.trim()),
    composer: Boolean(document.querySelector("textarea[placeholder='输入内容，Enter 发送']")),
    violations,
  };
}`;

async function setBrightness(mode) {
  await send("Runtime.evaluate", {
    expression: `(async () => {
      document.querySelector('[aria-label="账户菜单"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 200));
      const item = Array.from(document.querySelectorAll(".ant-dropdown-menu-item")).find((node) => node.textContent?.includes("外观"));
      item?.click();
      await new Promise((resolve) => setTimeout(resolve, 200));
      document.querySelector('[aria-label="${mode === "dark" ? "深色外观" : "浅色外观"}"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 300));
      document.querySelector(".ant-modal-close")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 200));
      return document.documentElement.dataset.uwBrightness;
    })()`,
    awaitPromise: true,
  });
}

async function goto(route) {
  currentRoute = route;
  await send("Runtime.evaluate", { expression: `location.href = ${JSON.stringify(`${targetUrl.replace(/\/$/, "")}${route}`)}`, awaitPromise: true });
  await new Promise((resolve) => setTimeout(resolve, 600));
  await send("Page.reload", { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 600));
}

async function screenshot(name) {
  const result = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(path.join(outDir, name), Buffer.from(result.data, "base64"));
}

const results = [];
for (const route of routes) {
  await goto(route);
  await screenshot(`${route === "/" ? "root" : route.replace(/\//g, "-").slice(1)}-light.png`);
  const light = await send("Runtime.evaluate", { expression: `(() => ({ token: getComputedStyle(document.documentElement).getPropertyValue("--uw-text-tertiary"), brightness: document.documentElement.dataset.uwBrightness, ...(${auditFunction})() }))()`, returnByValue: true });
  await setBrightness("dark");
  await screenshot(`${route === "/" ? "root" : route.replace(/\//g, "-").slice(1)}-dark.png`);
  const dark = await send("Runtime.evaluate", { expression: `(${auditFunction})()`, returnByValue: true });
  await setBrightness("light");
  results.push({ route, light: light.result.value, dark: dark.result.value });
}

const violations = results.flatMap((result) => [
  ...result.light.violations.map((item) => ({ route: result.route, brightness: "light", ...item })),
  ...result.dark.violations.map((item) => ({ route: result.route, brightness: "dark", ...item })),
]);
const report = { targetUrl, routes, results, violations, consoleErrors };
writeFileSync(path.join(outDir, "dom-audit.json"), `${JSON.stringify(report, null, 2)}\n`);
ws.close();
if (violations.length > 0 || consoleErrors.length > 0) {
  console.error(`DOM 审计失败：对比度 ${violations.length} 项，控制台错误 ${consoleErrors.length} 项`);
  console.error(JSON.stringify({ violations, consoleErrors }, null, 2));
  process.exit(1);
}
console.log(`DOM 审计通过：${routes.length} 条路由，亮暗截图与对比度、控制台错误检查完成。`);
