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
  "/ops/experts",
  "/ops/model/channels",
  "/ops/accounts",
  "/ops/reconcile",
  "/ops/plan",
  "/ops/capability-market",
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
  // 颜色解析：保留 alpha，半透明层按父层实色叠加（否则透明背景会把对比度算成假红）
  const parse = (color) => {
    const parts = (color.match(/[\\d.]+/g) ?? []).map(Number);
    return {r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts.length > 3 ? parts[3] : 1};
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const effectiveBackground = (el) => {
    let node = el;
    let base = {r: 255, g: 255, b: 255, a: 1};
    while (node) {
      const parsed = parse(getComputedStyle(node).backgroundColor);
      if (parsed.a > 0) {
        base = over(parsed, base);
        if (parsed.a >= 1) break;
      }
      node = node.parentElement;
    }
    return base;
  };
  const contrast = (foreground, background) => {
    const lum = (color) => {
      const [r, g, b] = [color.r, color.g, color.b].map((value) => {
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
    // 保存条为底部吸定位；滚到底再量：末字段须能停在保存条上方（SaveBarSpacer 保证）
    if (content) content.scrollTop = content.scrollHeight;
    const barRect = saveBar.getBoundingClientRect();
    saveBarOverlap = [...document.querySelectorAll("input, textarea, .ant-select, .ant-picker")]
      .map((field) => field.getBoundingClientRect())
      .some((rect) => rect.bottom > barRect.top + 1 && rect.top < barRect.bottom);
    if (content) content.scrollTop = 0;
  }
  let placeholderRatio = null;
  {
    // 只取可见文本输入框（Segmented/Radio 内的隐藏 input 无 placeholder 语义）
    const input = [...document.querySelectorAll("input")].find((item) => {
      const type = (item.getAttribute("type") ?? "text").toLowerCase();
      if (!["text", "search", "password", "email", "tel", "url"].includes(type)) return false;
      const box = item.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    });
    if (input) {
      const style = getComputedStyle(input, "::placeholder");
      const color = style.color;
      if (color && !color.includes("rgba(0, 0, 0, 0)")) {
        placeholderRatio = contrast(parse(color), effectiveBackground(input));
      }
    }
  }
  const selectedMenu = document.querySelector(".ant-menu-item-selected");
  let menuRatio = null;
  if (selectedMenu) {
    menuRatio = contrast(parse(getComputedStyle(selectedMenu).color), effectiveBackground(selectedMenu));
  }
  // 指标卡等分：同一栅格行内比较，不同行不混算
  const metricRows = new Map();
  [...document.querySelectorAll(".ant-col-lg-6, .ant-col-lg-8")].forEach((col) => {
    const top = Math.round(col.getBoundingClientRect().top);
    const key = [...metricRows.keys()].find((value) => Math.abs(value - top) < 4) ?? top;
    if (!metricRows.has(key)) metricRows.set(key, []);
    metricRows.get(key).push(Math.round(col.getBoundingClientRect().width));
  });
  const metricSpread = [...metricRows.values()].reduce((worst, widths) => {
    if (widths.length < 2) return worst;
    return Math.max(worst, Math.max(...widths) - Math.min(...widths));
  }, 0);
  return {overflowX, fixEndReachable, saveBarOverlap, placeholderRatio, menuRatio, metricSpread};
})()`;

// 几何审计：表格撑破容器、浮层内表头脱离表格、浮层体横向溢出、元素越出视口。
const geometryExpression = `(() => {
  const tables = [...document.querySelectorAll(".ant-table")].map((table) => {
    const wrapper = table.closest(".ant-table-wrapper") ?? table;
    const inner = table.querySelector("table");
    const holder = table.querySelector(".ant-table-header");
    const scroller = table.querySelector(".ant-table-body, .ant-table-content");
    const scrollerStyle = scroller ? getComputedStyle(scroller) : null;
    const scope = table.closest(".ant-drawer-body") ? "drawer"
      : table.closest(".ant-modal-body") ? "modal"
      : table.closest(".ant-layout-content") ? "page" : "other";
    return {
      scope,
      overflowX: inner ? inner.scrollWidth - wrapper.clientWidth : 0,
      // 表格自带横向滚动区时溢出被容器接住，不算撑破
      scrollsHorizontally: Boolean(scrollerStyle && /auto|scroll/.test(scrollerStyle.overflowX)),
      stickyPosition: holder ? getComputedStyle(holder).position : null,
      hasInternalScroller: Boolean(table.querySelector(".ant-table-body")),
    };
  });
  const floaters = [...document.querySelectorAll(".ant-drawer-content-wrapper, .ant-modal")].map((node) => {
    const body = node.querySelector(".ant-drawer-body, .ant-modal-body");
    const box = node.getBoundingClientRect();
    return {
      title: (node.querySelector(".ant-drawer-title, .ant-modal-title")?.textContent ?? "").trim().slice(0, 24),
      widerThanViewport: box.width > window.innerWidth + 1,
      bodyOverflowX: body ? body.scrollWidth - body.clientWidth : 0,
    };
  });
  const content = document.querySelector(".ant-layout-content");
  const overflowers = [];
  const insideScroller = (el) => {
    let node = el.parentElement;
    while (node && node !== document.body) {
      const overflowX = getComputedStyle(node).overflowX;
      if (overflowX === "auto" || overflowX === "scroll" || overflowX === "hidden") return true;
      node = node.parentElement;
    }
    return false;
  };
  (content ?? document.body).querySelectorAll("*").forEach((el) => {
    const box = el.getBoundingClientRect();
    if (box.width > 0 && box.right > window.innerWidth + 1
      && getComputedStyle(el).position !== "fixed" && !insideScroller(el)) {
      overflowers.push(String(el.className).slice(0, 60));
    }
  });
  return {tables, floaters, overflowers: overflowers.slice(0, 5)};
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

async function auditChannelDrawer() {
  // 渠道抽屉：列宽合计须等于内容区宽；列表自带滚动区；表头不得吸顶脱离表格。
  await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? "").includes("编辑渠道"));
    if (button) button.click();
    return Boolean(button);
  })()`);
  await delay(900);
  const geometry = await evaluate(geometryExpression);
  await evaluate(`(() => {
    const close = document.querySelector(".ant-drawer-close");
    if (close) close.click();
    return true;
  })()`);
  await delay(400);
  return geometry;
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
  for (const width of [375, 1024, 1440]) {
    for (const theme of ["light", "dark"]) {
      for (const route of ROUTES) {
        await navigate(route, theme, width, 900);
        const audit = await evaluate(auditExpression);
        const geometry = await evaluate(geometryExpression);
        results.push({ route, theme, width, audit, geometry });
        if (audit.overflowX > 1) failures.push(`${route} ${theme} ${width}: 主内容横向溢出 ${audit.overflowX}px ≠ 0`);
        if (audit.saveBarOverlap) failures.push(`${route} ${theme} ${width}: 保存条覆盖字段`);
        if (route === "/ops/models" && audit.fixEndReachable === false) failures.push(`${route}: 操作列固定列超出视口`);
        if (theme === "dark" && audit.menuRatio !== null && audit.menuRatio < 4.5) {
          failures.push(`${route} dark: 分节选中态对比度 ${audit.menuRatio} < 4.5`);
        }
        if (audit.placeholderRatio !== null && audit.placeholderRatio < 4.5) {
          failures.push(`${route} ${theme}: placeholder 对比度 ${audit.placeholderRatio} < 4.5`);
        }
        if (route === "/ops/overview" && audit.metricSpread > 2) {
          failures.push(`${route} ${theme} ${width}: 指标卡宽差 ${audit.metricSpread}px（未等分）`);
        }
        for (const table of geometry.tables) {
          if (table.overflowX > 1 && !table.scrollsHorizontally) {
            failures.push(`${route} ${theme} ${width}: 表格撑破容器 ${table.overflowX}px（${table.scope}）`);
          }
          if (table.scope !== "page" && table.stickyPosition === "sticky") {
            failures.push(`${route} ${theme} ${width}: 浮层内表头吸顶脱离表格（${table.scope}）`);
          }
        }
        for (const floater of geometry.floaters) {
          if (floater.widerThanViewport) failures.push(`${route} ${theme} ${width}: 浮层宽于视口（${floater.title}）`);
          if (floater.bodyOverflowX > 1) failures.push(`${route} ${theme} ${width}: 浮层体横向溢出 ${floater.bodyOverflowX}px（${floater.title}）`);
        }
        if (geometry.overflowers.length > 0) {
          failures.push(`${route} ${theme} ${width}: 元素越出视口右边界 ${geometry.overflowers.length} 处`);
        }
        if (route === "/ops/model/channels") {
          const drawer = await auditChannelDrawer();
          results.push({ route: `${route}#drawer`, theme, width, geometry: drawer });
          for (const table of drawer.tables) {
            if (table.overflowX > 1 && !table.scrollsHorizontally) {
              failures.push(`${route} 抽屉 ${theme} ${width}: 表格撑破容器 ${table.overflowX}px`);
            }
            if (table.stickyPosition === "sticky") {
              failures.push(`${route} 抽屉 ${theme} ${width}: 浮层内表头吸顶脱离表格`);
            }
          }
          for (const floater of drawer.floaters) {
            if (floater.bodyOverflowX > 1) failures.push(`${route} 抽屉 ${theme} ${width}: 抽屉体横向溢出 ${floater.bodyOverflowX}px`);
            if (floater.widerThanViewport) failures.push(`${route} 抽屉 ${theme} ${width}: 抽屉宽于视口`);
          }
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
    console.log(`运营端审计通过：${ROUTES.length} 条路由 × 375/1024/1440 × 亮暗，几何/对比度/请求状态机/控制台检查完成。`);
  }
} finally {
  try { chrome?.kill(); } catch { /* 已退出 */ }
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录 */ }
}
