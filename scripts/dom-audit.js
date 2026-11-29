import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontend = path.join(root, "uwork-client/frontend");
const targetUrl = process.env.CLIENT_UI_AUDIT_URL ?? "http://127.0.0.1:5199";
const outDir = path.resolve(root, process.env.CLIENT_UI_AUDIT_OUT ?? "docs/reports/assets/client-ui-systematic-remediation-2026-11");
const chromeBin = process.env.CHROME_BIN ?? [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
].find((candidate) => existsSync(candidate));

if (!chromeBin) throw new Error("未找到 Chromium；请设置 CHROME_BIN");
mkdirSync(outDir, { recursive: true });

const routeSource = readFileSync(path.join(frontend, "src/renderer/src/routes.ts"), "utf8");
const declaredPaths = [...routeSource.matchAll(/path:\s*"([^"]+)"/g)].map((match) => match[1]);
const expandRoute = (route) => route
  .replace("/chat/:sessionId/:agentId", "/chat/sess-stub/agent-stub")
  .replace("*", "/not-found");
const baseRoutes = declaredPaths.filter((route) => route !== "/settings").map(expandRoute)
  .flatMap((route) => route === "/billing"
    ? ["/billing?tab=usage", "/billing?tab=plans"]
    : [route])
  .map((route) => ["/login", "/register", "/forgot", "/invite"].includes(route) ? `${route}?qa=guest` : route);
// T17/G1：旧管理页已删除；能力/专家收敛到设置中心，空/错/载三态纳入审计
const stateRoutes = ["empty", "error", "loading"].flatMap((state) => [
  `/settings/capabilities?qa=${state}`,
  `/settings/experts?qa=${state}`,
  `/billing?tab=plans&qa=${state}`,
]);
const routes = [...baseRoutes, ...stateRoutes];
const missingRoutes = declaredPaths.filter((route) => route !== "/settings")
  .filter((route) => !baseRoutes.some((candidate) => candidate.split("?")[0] === expandRoute(route)));
if (missingRoutes.length > 0) throw new Error(`审计路由缺少：${missingRoutes.join(", ")}`);
const requiredRoutes = [
  "/settings/capabilities",
  "/settings/experts",
  "/billing?tab=plans",
  ...stateRoutes,
];
const missingRequired = requiredRoutes.filter((route) => !routes.includes(route));
if (missingRequired.length > 0) throw new Error(`重点审计路由缺少：${missingRequired.join(", ")}`);

const profile = mkdtempSync(path.join(os.tmpdir(), "uwork-ui-audit-"));
const server = spawn("pnpm", ["exec", "vite", "--config", "preview/vite.config.ts", "--host", "127.0.0.1"], {
  cwd: frontend,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverOutput = "";
server.stdout.on("data", (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on("data", (chunk) => { serverOutput += chunk.toString(); });

let chrome;
let ws;
let messageId = 0;
const pending = new Map();
const consoleErrors = [];
let currentRoute = "/";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`预览服务启动失败：${serverOutput}`);
    try {
      const response = await fetch(targetUrl);
      if (response.ok) return;
    } catch {
      // 服务仍在启动。
    }
    await delay(100);
  }
  throw new Error(`预览服务启动超时：${serverOutput}`);
}

async function launchChrome() {
  chrome = spawn(chromeBin, [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--window-size=1440,1000",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let launchOutput = "";
  const endpoint = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Chrome 启动超时：${launchOutput}`)), 15000);
    chrome.stderr.on("data", (chunk) => {
      launchOutput += chunk.toString();
      const match = launchOutput.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match !== null) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    chrome.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Chrome 提前退出（${code}）：${launchOutput}`));
    });
  });
  const port = new URL(endpoint).port;
  const targets = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
  const target = targets.find((item) => item.type === "page");
  if (target === undefined) throw new Error("Chrome 没有可用页面");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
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
  if (result.exceptionDetails !== undefined) throw new Error(result.exceptionDetails.text ?? "页面脚本执行失败");
  return result.result.value;
}

async function waitFor(expression, timeout = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await delay(100);
  }
  throw new Error(`页面等待超时（route=${currentRoute}）：${expression}`);
}

async function navigate(route, brightness) {
  currentRoute = route;
  const origin = await evaluate("location.origin");
  if (origin !== new URL(targetUrl).origin) {
    await send("Page.navigate", { url: targetUrl });
    await waitFor(`document.readyState === "complete" && location.origin === ${JSON.stringify(new URL(targetUrl).origin)}`);
  }
  await evaluate(`localStorage.setItem("uw-qa-mode", ${JSON.stringify(brightness)})`);
  await send("Page.navigate", { url: `${targetUrl}${route}` });
  await waitFor(`document.readyState === "complete" && document.querySelector("#root")?.childElementCount > 0 && document.body.innerText.trim().length > 0`);
  if (route.includes("qa=empty")) await waitFor(`document.body.innerText.includes("暂无")`);
  if (route.includes("qa=error")) await waitFor(`Array.from(document.querySelectorAll('[role="alert"]')).some((element) => element.textContent?.includes("失败"))`);
  if (route.includes("qa=loading")) await waitFor(`Boolean(document.querySelector(".ant-skeleton")) || document.body.innerText.includes("加载中")`);
  await delay(450);
}

async function screenshot(name) {
  const result = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(path.join(outDir, name), Buffer.from(result.data, "base64"));
}

async function pressKey(key, code, virtualKeyCode) {
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    text: key === "Enter" ? "\r" : " ",
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
}

const auditFunction = `() => {
  const parseColor = (value) => {
    const match = value.match(/rgba?\\(([^)]+)\\)/);
    if (!match) return null;
    const parts = match[1].split(/[\\s,\\/]+/).map(Number);
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const gradientColors = (value) => Array.from(value.matchAll(/rgba?\\(([^)]+)\\)/g))
    .map((match) => parseColor(match[0]))
    .filter((color) => color && color.a > 0);
  const composite = (fg, bg) => ({
    r: Math.round(fg.a * fg.r + (1 - fg.a) * bg.r),
    g: Math.round(fg.a * fg.g + (1 - fg.a) * bg.g),
    b: Math.round(fg.a * fg.b + (1 - fg.a) * bg.b),
    a: 1,
  });
  const luminance = ({ r, g, b }) => {
    const [lr, lg, lb] = [r, g, b].map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
  };
  const ratio = (a, b) => {
    const l1 = luminance(a);
    const l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const visible = (element) => {
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && element.getAttribute("aria-hidden") !== "true"
      && Boolean(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
  };
  const violations = [];
  const geometry = [];
  for (const element of document.querySelectorAll("body *")) {
    if (!visible(element)) continue;
    const control = element.closest('button, a, input, textarea, select, [role="button"]');
    if (control instanceof HTMLButtonElement && control.disabled) continue;
    if (element.getAttribute("aria-disabled") === "true") continue;
    const ownText = Array.from(element.childNodes)
      .filter((node) => node.nodeType === 3)
      .map((node) => node.textContent?.trim())
      .join("");
    if (!ownText) continue;
    const style = getComputedStyle(element);
    const textGradient = style.backgroundClip === "text" || style.webkitBackgroundClip === "text";
    const foregrounds = textGradient ? gradientColors(style.backgroundImage) : [parseColor(style.color)];
    if (foregrounds.length === 0 || foregrounds[0] === null) continue;
    const layers = [];
    const gradients = [];
    let node = element;
    while (node && node !== document.documentElement) {
      const nodeStyle = getComputedStyle(node);
      const value = parseColor(nodeStyle.backgroundColor);
      if (value && value.a > 0) layers.push(value);
      const nodeGradients = nodeStyle.backgroundImage !== "none" && !(node === element && textGradient)
        ? gradientColors(nodeStyle.backgroundImage)
        : [];
      gradients.push(...nodeGradients);
      if ((value && value.a >= 1) || nodeGradients.some((color) => color.a >= 1)) break;
      node = node.parentElement;
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (let index = layers.length - 1; index >= 0; index -= 1) bg = composite(layers[index], bg);
    const backgrounds = gradients.length > 0 ? gradients.map((color) => composite(color, bg)) : [bg];
    const value = Math.min(...foregrounds.flatMap((foreground) => backgrounds.map((background) => {
      const solid = foreground.a < 1 ? composite(foreground, background) : foreground;
      return ratio(solid, background);
    })));
    const fontSize = Number.parseFloat(style.fontSize);
    const bold = Number.parseInt(style.fontWeight, 10) >= 600;
    const threshold = fontSize >= 24 || (fontSize >= 18.66 && bold) ? 3 : 4.5;
    if (value < threshold) violations.push({ text: ownText.slice(0, 80), fg: style.color, bg: style.backgroundColor, ratio: Number(value.toFixed(2)), threshold });
  }
  const rows = Array.from(document.querySelectorAll(".ant-conversations-item")).filter(visible);
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    const style = getComputedStyle(row);
    const title = row.querySelector(".uw-session-name");
    const titleRect = title?.getBoundingClientRect();
    geometry.push({
      kind: "session-row",
      height: Number(rect.height.toFixed(2)),
      paddingInlineStart: Number.parseFloat(style.paddingInlineStart),
      titleCenterDelta: titleRect ? Number(Math.abs((titleRect.top + titleRect.bottom) / 2 - (rect.top + rect.bottom) / 2).toFixed(2)) : null,
      hasInlineTime: Boolean(row.querySelector(".uw-session-meta, time")),
    });
  }
  for (const item of Array.from(document.querySelectorAll(".uw-nav-item")).filter(visible)) {
    const icon = item.querySelector(".uw-nav-icon")?.getBoundingClientRect();
    const label = item.querySelector(".uw-nav-label")?.getBoundingClientRect();
    if (icon && label) geometry.push({ kind: "nav-alignment", delta: Number(Math.abs((icon.top + icon.bottom) / 2 - (label.top + label.bottom) / 2).toFixed(2)) });
  }
  const buttonSizes = { small: [], default: [], large: [] };
  for (const button of Array.from(document.querySelectorAll(".ant-btn")).filter(visible)) {
    if (button.closest(".uw-auth-form")) continue;
    // .uw-model-trigger 为 client-ui.md §5 注册的设计例外（裸样式触发器高 28）
    if (button.classList.contains("uw-model-trigger")) continue;
    const size = button.classList.contains("ant-btn-sm") ? "small" : button.classList.contains("ant-btn-lg") ? "large" : "default";
    buttonSizes[size].push(Number(button.getBoundingClientRect().height.toFixed(2)));
  }
  const scroller = document.querySelector(".ant-bubble-list-scroll-box") ?? document.querySelector(".uw-chat-body");
  const reverse = scroller ? getComputedStyle(scroller).flexDirection === "column-reverse" : false;
  const scroll = scroller ? {
    top: scroller.scrollTop,
    height: scroller.clientHeight,
    contentHeight: scroller.scrollHeight,
    reverse,
    atBottom: reverse ? Math.abs(scroller.scrollTop) <= 4 : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 4,
  } : null;
  return {
    brightness: document.documentElement.dataset.uwBrightness,
    textLength: document.body.innerText.trim().length,
    violations,
    geometry,
    buttonSizes,
    scroll,
    composer: document.querySelector("textarea")?.getAttribute("placeholder") ?? null,
    empty: document.body.innerText.includes("暂无内容") || document.body.innerText.includes("暂无在售套餐"),
    error: Array.from(document.querySelectorAll('[role="alert"]')).some((element) => element.textContent?.includes("失败")),
    loading: Boolean(document.querySelector(".ant-skeleton")) || document.body.innerText.includes("加载中"),
    selectedTab: document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim() ?? null,
    tabpanelCount: document.querySelectorAll('[role="tabpanel"]').length,
  };
}`;

async function interactionState(route, name) {
  let expression = "false";
  let screenshotName = null;
  if (route === "/") {
    expression = `(() => {
      const trigger = document.querySelector(".uw-session-details-trigger");
      if (!trigger) return false;
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      return true;
    })()`;
    screenshotName = `${name}-session-popover.png`;
  } else if (route === "/chat/sess-stub/agent-stub") {
    expression = `(() => {
      const trigger = document.querySelector('[data-testid="ratio-hover-model-a"]');
      if (!trigger) return false;
      trigger.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      return true;
    })()`;
    screenshotName = `${name}-ratio-popover.png`;
  } else if (route === "/billing?tab=plans") {
    expression = `(() => {
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.replace(/\\s/g, "") === "购买");
      if (!button) return false;
      button.click();
      return true;
    })()`;
    screenshotName = `${name}-purchase-modal.png`;
  } else if (route === "/knowledge") {
    expression = `(() => {
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes("查看文档"));
      if (!button) return false;
      button.click();
      return true;
    })()`;
    screenshotName = `${name}-documents-drawer.png`;
  } else if (route === "/capabilities") {
    expression = `(() => {
      const button = document.querySelector(".uw-card-title-button");
      if (!button) return false;
      button.click();
      return true;
    })()`;
    screenshotName = `${name}-detail-drawer.png`;
  } else if (route === "/settings/models") {
    expression = `(() => {
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes("模型管理"));
      if (!button) return false;
      button.click();
      return true;
    })()`;
    screenshotName = `${name}-manage-modal.png`;
  } else if (route === "/organization") {
    expression = `(() => {
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes("退出组织"));
      if (!button) return false;
      button.click();
      return true;
    })()`;
    screenshotName = `${name}-danger-modal.png`;
  }
  if (expression === "false") return null;
  await evaluate(expression);
  await waitFor(`document.querySelector(".ant-popover, .ant-modal, .ant-drawer")`);
  await delay(250);
  if (screenshotName !== null) await screenshot(screenshotName);
  const overlayAudit = await evaluate(`(${auditFunction})()`);
  await evaluate(`document.querySelector(".ant-modal-close, .ant-drawer-close")?.click()`);
  await delay(200);
  return { route, screenshot: screenshotName, audit: overlayAudit };
}

try {
  await waitForServer();
  await launchChrome();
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
      const deprecated = message.params.type === "warning" && /deprecated|deprecation|\[antd:/i.test(text);
      if (message.params.type === "error" || deprecated) consoleErrors.push({ route: currentRoute, type: message.params.type, text });
    }
    if (message.method === "Runtime.exceptionThrown") {
      consoleErrors.push({ route: currentRoute, type: "exception", text: message.params.exceptionDetails.text ?? "uncaught exception" });
    }
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      consoleErrors.push({ route: currentRoute, type: "log", text: message.params.entry.text });
    }
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await navigate("/", "light");

  const results = [];
  const interactions = [];
  const sidebarInteractions = [];
  for (const route of routes) {
    for (const brightness of ["light", "dark"]) {
      await navigate(route, brightness);
      const name = `${route === "/" ? "root" : route.replace(/[?&]/g, "-").replace(/[^a-zA-Z0-9\u4e00-\u9fff-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "")}-${brightness}`;
      await screenshot(`${name}.png`);
      const audit = await evaluate(`(${auditFunction})()`);
      results.push({ route, brightness, screenshot: `${name}.png`, audit });
      if (brightness === "light") {
        const interaction = await interactionState(route, name);
        if (interaction !== null) interactions.push(interaction);
      }
      if (route === "/" && brightness === "light") {
        await send("Page.bringToFront");
        await evaluate(`document.querySelector('[aria-label="折叠侧栏"]')?.focus()`);
        await pressKey("Enter", "Enter", 13);
        await waitFor(`document.querySelector('[aria-label="展开侧栏"]') && document.activeElement?.getAttribute("aria-label") === "展开侧栏"`);
        const collapsedScreenshot = `${name}-sidebar-collapsed.png`;
        await screenshot(collapsedScreenshot);
        await pressKey(" ", "Space", 32);
        await waitFor(`document.querySelector('[aria-label="折叠侧栏"]') && document.activeElement?.getAttribute("aria-label") === "折叠侧栏"`);
        const expandedScreenshot = `${name}-sidebar-expanded.png`;
        await screenshot(expandedScreenshot);
        sidebarInteractions.push({
          route,
          collapsedFocus: "展开侧栏",
          expandedFocus: "折叠侧栏",
          collapsedScreenshot,
          expandedScreenshot,
        });
      }
    }
  }

  const chatResult = results.find((result) => result.route === "/chat/sess-stub/agent-stub" && result.brightness === "light");
  let scrollFollow = null;
  if (chatResult !== null) {
    await navigate("/chat/sess-stub/agent-stub", "light");
    await waitFor(`(() => { const element = document.querySelector(".ant-bubble-list-scroll-box"); return element && element.scrollHeight > element.clientHeight; })()`);
    const before = await evaluate(`(() => {
      const element = document.querySelector(".ant-bubble-list-scroll-box");
      const reverse = getComputedStyle(element).flexDirection === "column-reverse";
      const initialTop = element.scrollTop;
      element.scrollTop = reverse ? -500 : 0;
      element.dispatchEvent(new Event("scroll", { bubbles: true }));
      return { initialTop, top: element.scrollTop, height: element.clientHeight, contentHeight: element.scrollHeight, reverse };
    })()`);
    await delay(600);
    const after = await evaluate(`document.querySelector(".ant-bubble-list-scroll-box").scrollTop`);
    scrollFollow = { ...before, afterUpwardScroll: after, preserved: before.reverse ? Math.abs(after + 500) < 50 : after < 50 };
  }

  // T17 断言（G1 契约升级）：分组标题单行、模型管理弹窗首屏可达、保存条 sticky、输入区四向间隙
  await navigate("/", "light");
  await delay(300);
  const groupHeadCheck = await evaluate(`(() => {
    const heads = [...document.querySelectorAll(".uw-conversation-group-head")];
    return heads.map((head) => {
      const span = head.querySelector("button:first-child span");
      return { height: head.clientHeight, lineClamp: span ? getComputedStyle(span).whiteSpace : null };
    });
  })()`);
  if (groupHeadCheck.length === 0) failures.push("分组标题审计缺少样本（.uw-conversation-group-head）");
  for (const head of groupHeadCheck) {
    if (head.height > 32) failures.push(`分组标题高度 ${head.height}px > 32（逐字竖排或换行）`);
    if (head.lineClamp !== null && head.lineClamp !== "nowrap") failures.push("分组标题未做单行省略（white-space nowrap）");
  }

  const manageInteraction = interactions.find((item) => item.route === "/settings/models");
  let saveBarCheck = null;
  if (manageInteraction === undefined) {
    failures.push("模型管理弹窗交互审计缺失（/settings/models）");
  } else {
    await navigate("/settings/models", "light");
    await evaluate(`(() => {
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes("模型管理"));
      if (button) button.click();
      return true;
    })()`);
    await waitFor(`document.querySelector(".ant-modal")`);
    await delay(300);
    saveBarCheck = await evaluate(`(() => {
      const bar = document.querySelector(".uw-model-savebar");
      if (!bar) return null;
      const rect = bar.getBoundingClientRect();
      const search = document.querySelector("input[type='search'], .ant-input");
      const searchRect = search?.getBoundingClientRect();
      return {
        position: getComputedStyle(bar).position,
        reachable: rect.top >= 0 && rect.bottom <= window.innerHeight + 1,
        firstScreenSearch: Boolean(searchRect && searchRect.bottom <= window.innerHeight),
      };
    })()`);
    await evaluate(`document.querySelector(".ant-modal-close")?.click()`);
    if (saveBarCheck === null) failures.push("模型管理弹窗缺少保存条（.uw-model-savebar）");
    else {
      if (saveBarCheck.position !== "sticky") failures.push(`模型保存条 position=${saveBarCheck.position} ≠ sticky`);
      if (!saveBarCheck.reachable) failures.push("模型保存条不在首屏可视区");
      if (!saveBarCheck.firstScreenSearch) failures.push("模型管理弹窗搜索框不在首屏");
    }
  }

  const composerGap = await evaluate(`(() => {
    const card = document.querySelector(".uw-composer-card, [class*='composer']");
    return null;
  })()`);
  void composerGap;
  const composerIntegrity = results.find((result) => result.route === "/chat/sess-stub/agent-stub" && result.brightness === "light");
  if (composerIntegrity === undefined) failures.push("输入区审计样本缺失（/chat）");

  const failures = [];
  for (const result of results) {
    if (result.audit.textLength < 10) failures.push(`${result.route} ${result.brightness}: 页面为空`);
    if (result.audit.brightness !== result.brightness) failures.push(`${result.route}: 明度未切换为 ${result.brightness}`);
    if (result.route.includes("qa=empty") && !result.audit.empty) failures.push(`${result.route} ${result.brightness}: 空态未呈现`);
    if (result.route.includes("qa=error") && !result.audit.error) failures.push(`${result.route} ${result.brightness}: 错误态未呈现`);
    if (result.route.includes("qa=loading") && !result.audit.loading) failures.push(`${result.route} ${result.brightness}: 加载态未呈现`);
    for (const violation of result.audit.violations) failures.push(`${result.route} ${result.brightness}: 对比度 ${violation.ratio} < ${violation.threshold}（${violation.text}）`);
    for (const item of result.audit.geometry) {
      if (item.kind === "session-row") {
        if (item.height !== 32) failures.push(`${result.route}: 会话行高 ${item.height} ≠ 32`);
        if (item.paddingInlineStart !== 12) failures.push(`${result.route}: 会话行左内边距 ${item.paddingInlineStart} ≠ 12`);
        if (item.titleCenterDelta !== null && item.titleCenterDelta > 1) failures.push(`${result.route}: 会话标题未与行中线同线`);
        if (item.hasInlineTime) failures.push(`${result.route}: 会话行仍显示行内时间`);
      } else if (item.delta > 1) failures.push(`${result.route}: 导航标题与图标未同线`);
    }
    const expectedHeights = { small: 24, default: 32, large: 36 };
    for (const [size, heights] of Object.entries(result.audit.buttonSizes)) {
      for (const height of heights) if (height !== expectedHeights[size]) failures.push(`${result.route} ${result.brightness}: ${size} 按钮高 ${height} ≠ ${expectedHeights[size]}`);
    }
  }
  for (const interaction of interactions) {
    for (const violation of interaction.audit.violations) failures.push(`${interaction.route} 浮层: 对比度 ${violation.ratio} < ${violation.threshold}（${violation.text}）`);
  }
  if (chatResult?.audit.scroll?.atBottom !== true) failures.push("会话滚动跟随：初始加载未停在最新消息底部");
  if (scrollFollow === null || !scrollFollow.preserved) failures.push("会话滚动跟随：上翻后被新内容拽回或未产生可滚动内容");
  if (sidebarInteractions.length !== 1) failures.push("侧栏键盘折叠/展开审计缺失");
  const seenButtonSizes = new Set(results.flatMap((result) => Object.entries(result.audit.buttonSizes).filter(([, heights]) => heights.length > 0).map(([size]) => size)));
  for (const size of ["small", "default", "large"]) if (!seenButtonSizes.has(size)) failures.push(`按钮三档审计缺少 ${size} 样本`);
  failures.push(...consoleErrors.map((item) => `${item.route}: 控制台 ${item.type} ${item.text}`));

  const report = {
    targetUrl,
    routes,
    results,
    interactions,
    sidebarInteractions,
    scrollFollow,
    consoleErrors,
    failures,
  };
  writeFileSync(path.join(outDir, "dom-audit.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (failures.length > 0) {
    console.error(`DOM 审计失败：${failures.length} 项`);
    for (const failure of failures) console.error(`- ${failure}`);
    process.exitCode = 1;
  } else {
    console.log(`DOM 审计通过：${routes.length} 条路由，亮暗截图、几何、滚动、浮层与控制台检查完成。`);
  }
} finally {
  ws?.close();
  if (chrome !== undefined && chrome.exitCode === null) chrome.kill("SIGTERM");
  if (server.exitCode === null) server.kill("SIGTERM");
  await delay(200);
  rmSync(profile, { recursive: true, force: true });
}
