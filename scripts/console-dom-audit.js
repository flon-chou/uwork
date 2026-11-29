// 运营端浏览器几何/对比度审计（T17；console-ui.md §4.1/§11）。
// 显式凭证命令：CONSOLE_OPS_TOKEN 必填（缺失退出 2），令牌只写隔离 Chrome profile 的
// localStorage，不进日志与报告。调用前需单独启动 uwork-console（pnpm dev，默认 5180），
// 本脚本不隐式启动服务、不访问外部 URL。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetUrl = process.env.CONSOLE_UI_AUDIT_URL ?? "http://127.0.0.1:5180";
const token = process.env.CONSOLE_OPS_TOKEN;
if (!token) {
  console.error("CONSOLE_OPS_TOKEN 未设置：运营端审计需要显式本地运营令牌（不静默跳过）。");
  process.exit(2);
}
const outDir = path.resolve(root, "docs/reports/assets/console-ui-systematic-remediation-2026-11");
const chromeBin = process.env.CHROME_BIN ?? [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/chromium",
].find((candidate) => existsSync(candidate));
if (!chromeBin) throw new Error("未找到 Chromium；请设置 CHROME_BIN");
mkdirSync(outDir, { recursive: true });

const ROUTES = [
  "/ops/overview",
  "/ops/models",
  "/ops/settings/auth",
  "/ops/settings/mail",
  "/ops/orgs/migration",
  "/ops/ineffectiveness",
  "/ops/migration/experts",
];

const profile = mkdtempSync(path.join(os.tmpdir(), "uwork-console-audit-"));
let chrome;
let ws;
let messageId = 0;
const pending = new Map();
const consoleErrors = [];
let currentRoute = "/";

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(targetUrl);
      if (response.ok) return;
    } catch { /* 启动中 */ }
    await delay(200);
  }
  throw new Error(`运营端预览服务不可达：${targetUrl}（请先启动 uwork-console pnpm dev）`);
}

async function launchChrome() {
  chrome = spawn(chromeBin, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--hide-scrollbars", "--force-device-scale-factor=1", "--window-size=1440,1000",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let launchOutput = "";
  const endpoint = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Chrome 启动超时：${launchOutput}`)), 15000);
    chrome.stderr.on("data", (chunk) => {
      launchOutput += chunk.toString();
      const match = launchOutput.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match !== null) { clearTimeout(timeout); resolve(match[1]); }
    });
    chrome.on("exit", (code) => { clearTimeout(timeout); reject(new Error(`Chrome 提前退出（${code}）`)); });
  });
  const port = new URL(endpoint).port;
  const targets = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
  const target = targets.find((item) => item.type === "page");
  if (target === undefined) throw new Error("Chrome 没有可用页面");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error !== undefined) reject(new Error(message.error.message));
      else resolve(message.result);
      return;
    }
    if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) {
      const text = message.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" ");
      const deprecated = message.params.type === "warning" && /deprecated|\[antd:/i.test(text);
      if (message.params.type === "error" || deprecated) consoleErrors.push({ route: currentRoute, text });
    }
    if (message.method === "Runtime.exceptionThrown") {
      consoleErrors.push({ route: currentRoute, text: "uncaught exception" });
    }
  });
}

function send(method, params = {}) {
  const id = ++messageId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails !== undefined) throw new Error(result.exceptionDetails.text ?? "evaluate failed");
  return result.result.value;
}

async function navigate(route, theme, width, height) {
  currentRoute = route;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
  await send("Page.navigate", { url: `${targetUrl}${route}` });
  await delay(1200);
  await waitFor(`document.querySelector(".ant-layout, #root") && document.body.innerText.length > 10`);
}

async function waitFor(predicateExpression) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await evaluate(`Boolean(${predicateExpression})`)) return;
    await delay(150);
  }
  throw new Error(`等待条件超时：${predicateExpression}`);
}

async function injectSession() {
  await navigate("/", "light", 1440, 1000);
  await evaluate(`(() => {
    window.localStorage.setItem("console_ops_access_token", ${JSON.stringify(token)});
    // 明度走 system，使 prefers-color-scheme 模拟生效（ThemeProvider 三态）
    window.localStorage.setItem("console_theme_mode", "system");
    return true;
  })()`);
}

const auditExpression = `(() => {
  const contrast = (foreground, background) => {
    const lum = (color) => {
      const rgb = color.match(/\\d+/g)?.map(Number) ?? [0, 0, 0];
      const [r, g, b] = rgb.map((value) => {
        const channel = value / 255;
        return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const l1 = lum(foreground); const l2 = lum(background);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const content = document.querySelector(".ant-layout-content") ?? document.querySelector("#root");
  const overflowX = content ? content.scrollWidth - content.clientWidth : -1;
  const fixEnd = document.querySelector(".ant-table-cell-fix-end");
  const fixEndReachable = fixEnd ? fixEnd.getBoundingClientRect().right <= window.innerWidth + 1 : null;
  const saveBar = document.querySelector("[aria-live='polite']");
  let saveBarOverlap = null;
  if (saveBar) {
    const barRect = saveBar.getBoundingClientRect();
    saveBarOverlap = [...document.querySelectorAll("input, textarea, .ant-select, .ant-picker")]
      .map((field) => field.getBoundingClientRect())
      .some((rect) => rect.bottom > barRect.top + 1 && rect.top < barRect.bottom);
  }
  const placeholderInput = document.querySelector("input::placeholder") ? null : document.querySelector("input");
  let placeholderRatio = null;
  {
    const input = document.querySelector(".ant-input, input");
    if (input) {
      const style = getComputedStyle(input, "::placeholder");
      const color = style.color; const bg = getComputedStyle(input).backgroundColor || "rgb(255,255,255)";
      if (color && !color.includes("rgba(0, 0, 0, 0)")) placeholderRatio = contrast(color, bg);
    }
  }
  const selectedMenu = document.querySelector(".ant-menu-item-selected");
  let menuRatio = null;
  if (selectedMenu) {
    const style = getComputedStyle(selectedMenu);
    menuRatio = contrast(style.color, style.backgroundColor);
  }
  const metricCols = [...document.querySelectorAll(".ant-col-lg-6, .ant-col-lg-8")]
    .map((col) => Math.round(col.getBoundingClientRect().width));
  const metricSpread = metricCols.length > 1 ? Math.max(...metricCols) - Math.min(...metricCols) : null;
  return { overflowX, fixEndReachable, saveBarOverlap, placeholderRatio, menuRatio, metricSpread };
})()`;

async function auditOrgMigrationExplicitQuery() {
  // 组织 ID 显式查询契约：逐键输入 0 请求；点击查看看板后恰好 1 请求（O1/O2）
  await evaluate(`(() => {
    window.__migrationCalls = 0;
    const original = window.fetch;
    window.fetch = (...args) => {
      if (String(args[0]).includes("/org-migrations/")) window.__migrationCalls += 1;
      return original(...args);
    };
    return true;
  })()`);
  const input = await evaluate(`(() => {
    const field = document.querySelector("input[placeholder='组织 ID']");
    if (!field) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
    for (const char of "orgmissing00001") {
      setter.call(field, field.value + char);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  })()`);
  if (!input) return { typed: false };
  await delay(600);
  const duringTyping = await evaluate(`window.__migrationCalls`);
  await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.replace(/\\s/g, "") === "查看看板");
    if (button) button.click();
    return true;
  })()`);
  await delay(900);
  const afterClick = await evaluate(`window.__migrationCalls`);
  return { typed: true, duringTyping, afterClick };
}

try {
  await waitForServer();
  await launchChrome();
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");
  await injectSession();

  const results = [];
  const failures = [];
  for (const width of [1024, 1440]) {
    for (const theme of ["light", "dark"]) {
      for (const route of ROUTES) {
        await navigate(route, theme, width, 900);
        const audit = await evaluate(auditExpression);
        results.push({ route, theme, width, audit });
        if (audit.overflowX > 1) failures.push(`${route} ${theme} ${width}: 主内容横向溢出 ${audit.overflowX}px ≠ 0`);
        if (audit.saveBarOverlap) failures.push(`${route} ${theme} ${width}: 保存条覆盖字段`);
        if (route === "/ops/models" && audit.fixEndReachable === false) failures.push(`${route}: 操作列固定列超出视口`);
        if (theme === "dark" && audit.menuRatio !== null && audit.menuRatio < 4.5) {
          failures.push(`${route} dark: 分节选中态对比度 ${audit.menuRatio} < 4.5`);
        }
        if (audit.placeholderRatio !== null && audit.placeholderRatio < 4.5) {
          failures.push(`${route} ${theme}: placeholder 对比度 ${audit.placeholderRatio} < 4.5`);
        }
        if (route === "/ops/overview" && audit.metricSpread !== null && audit.metricSpread > 2) {
          failures.push(`${route} ${theme} ${width}: 指标卡宽差 ${audit.metricSpread}px（未等分）`);
        }
        if (route === "/ops/orgs/migration" && theme === "light" && width === 1024) {
          const migration = await auditOrgMigrationExplicitQuery();
          if (migration.typed && (migration.duringTyping !== 0 || migration.afterClick !== 1)) {
            failures.push(`组织迁入请求状态机：逐键 ${migration.duringTyping} 次 / 显式 ${migration.afterClick} 次（应为 0/1）`);
          }
        }
      }
    }
  }

  failures.push(...consoleErrors.map((item) => `${item.route}: 控制台 ${item.text}`));
  const report = { targetUrl, routes: ROUTES, results, consoleErrors, failures };
  writeFileSync(path.join(outDir, "console-ui-audit.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (failures.length > 0) {
    console.error(`运营端审计失败：${failures.length} 项`);
    for (const failure of failures) console.error(`- ${failure}`);
    process.exitCode = 1;
  } else {
    console.log(`运营端审计通过：${ROUTES.length} 条路由 × 1024/1440 × 亮暗，几何/对比度/请求状态机/控制台检查完成。`);
  }
} finally {
  try { chrome?.kill(); } catch { /* 已退出 */ }
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录 */ }
}
