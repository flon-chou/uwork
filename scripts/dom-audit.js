import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontend = path.join(root, "uwork-client/frontend");
const targetUrl = process.env.CLIENT_UI_AUDIT_URL ?? "http://127.0.0.1:5199";
const outDir = path.resolve(root, process.env.CLIENT_UI_AUDIT_OUT ?? "tmp/client-ui-audit");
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
  .replace("/chat/:sessionId/:agentId", "/chat/sess-long/agent-preview")
  .replace("/chat/*", "/chat/sess-long/agent-preview")
  .replace("*", "/not-found");
const baseRoutes = declaredPaths.filter((route) => route !== "/settings").map(expandRoute)
  .flatMap((route) => route === "/settings/billing"
    ? ["/settings/billing?tab=usage", "/settings/billing?tab=plans"]
    : [route])
  .map((route) => ["/login", "/register", "/forgot", "/invite"].includes(route) ? `${route}?qa=guest` : route);
// T17/G1：旧管理页已删除；能力/专家收敛到设置中心，空/错/载三态纳入审计
const stateRoutes = ["empty", "error", "loading"].flatMap((state) => [
  `/settings/capabilities?qa=${state}`,
  `/settings/experts?qa=${state}`,
  `/settings/billing?tab=plans&qa=${state}`,
]);
const routes = [...baseRoutes, ...stateRoutes];
const missingRoutes = declaredPaths.filter((route) => route !== "/settings")
  .filter((route) => !baseRoutes.some((candidate) => candidate.split("?")[0] === expandRoute(route)));
if (missingRoutes.length > 0) throw new Error(`审计路由缺少：${missingRoutes.join(", ")}`);
const requiredRoutes = [
  "/settings/capabilities",
  "/settings/experts",
  "/settings/billing?tab=plans",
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
  // 侧栏几何以侧栏左缘为原点（补充计划 S1/S5：图标线 20、文字线 44、高亮统一内缩 gutter）
  const sidebar = document.querySelector(".uw-sidebar");
  const sidebarLeft = sidebar ? sidebar.getBoundingClientRect().left : 0;
  const sidebarRight = sidebar ? sidebar.getBoundingClientRect().right : 0;
  const fromLeft = (rect) => Number((rect.left - sidebarLeft).toFixed(2));
  const fromRight = (rect) => Number((sidebarRight - rect.right).toFixed(2));
  const overlap = (a, b) => Boolean(a && b) && a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const opacityOf = (element) => (element ? Number.parseFloat(getComputedStyle(element).opacity) : null);
  const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const rows = Array.from(document.querySelectorAll(".ant-conversations-item"))
    .filter(visible)
    .filter((row) => !row.classList.contains("uw-tree-more-row"));
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    const title = row.querySelector(".uw-session-name, .uw-space-node-name");
    const titleRect = title?.getBoundingClientRect();
    const iconRect = row.querySelector(".ant-conversations-icon")?.getBoundingClientRect();
    // 行分类（补充计划 S6）：工作空间行带图标；子会话留图标位、标题与工作空间名同线；「最近任务」会话不留图标位、与分组名同线
    const rowKind = row.querySelector(".uw-space-node-label") ? "workspace"
      : row.querySelector(".ant-conversations-icon .uw-row-icon-slot") ? "child" : "recent";
    const affordance = row.querySelector(".uw-row-affordance");
    const menu = row.querySelector(".uw-row-menu");
    const status = row.querySelector(".uw-session-status");
    const statusRect = status?.getBoundingClientRect();
    const countRect = row.querySelector(".uw-space-node-count")?.getBoundingClientRect();
    const center = (element) => {
      const box = element.getBoundingClientRect();
      return [box.left + box.width / 2, box.top + box.height / 2];
    };
    geometry.push({
      kind: "session-row",
      height: Number(rect.height.toFixed(2)),
      highlightLeft: fromLeft(rect),
      highlightRight: fromRight(rect),
      iconLineX: iconRect ? fromLeft(iconRect) : null,
      textLineX: titleRect ? fromLeft(titleRect) : null,
      rowKind,
      titleCenterDelta: titleRect ? Number(Math.abs((titleRect.top + titleRect.bottom) / 2 - (rect.top + rect.bottom) / 2).toFixed(2)) : null,
      hasInlineTime: Boolean(row.querySelector(".uw-session-meta, time")),
      active: row.classList.contains("ant-conversations-item-active"),
      // 行尾槽位：状态点容器与「···」同位、静止态互斥（未悬停未选中显示状态点，选中行显示「···」）
      slot: affordance && menu ? {
        affordanceRest: opacityOf(affordance),
        menuRest: opacityOf(menu),
        centerDelta: Number(Math.hypot(center(affordance)[0] - center(menu)[0], center(affordance)[1] - center(menu)[1]).toFixed(2)),
      } : null,
      // 名称 / 数量 / 状态点互不重叠
      partsOverlap: overlap(titleRect, countRect) || overlap(titleRect, statusRect) || overlap(countRect, statusRect),
    });
  }
  for (const item of Array.from(document.querySelectorAll(".uw-nav-item")).filter(visible)) {
    const icon = item.querySelector(".uw-nav-icon")?.getBoundingClientRect();
    const label = item.querySelector(".uw-nav-label")?.getBoundingClientRect();
    if (icon && label) geometry.push({ kind: "nav-alignment", delta: Number(Math.abs((icon.top + icon.bottom) / 2 - (label.top + label.bottom) / 2).toFixed(2)) });
    const rect = item.getBoundingClientRect();
    geometry.push({ kind: "nav-row", height: Number(rect.height.toFixed(2)), highlightLeft: fromLeft(rect), highlightRight: fromRight(rect), iconLineX: icon ? fromLeft(icon) : null, textLineX: label ? fromLeft(label) : null });
  }
  // 分组标题：单行高 32、分组名落图标线、折叠箭头在文字之后且默认隐藏、「+」默认隐藏
  const groupLabels = [];
  for (const groupTitle of Array.from(document.querySelectorAll(".ant-conversations-group-title")).filter(visible)) {
    const rect = groupTitle.getBoundingClientRect();
    const button = groupTitle.querySelector(".uw-conversation-group-head > button:first-child");
    const span = button?.querySelector("span");
    const toggle = groupTitle.querySelector(".uw-group-toggle");
    const add = groupTitle.querySelector(".uw-conversation-group-add");
    if (span) groupLabels.push(span.textContent?.trim() ?? "");
    geometry.push({
      kind: "group-title",
      height: Number(rect.height.toFixed(2)),
      labelX: span ? fromLeft(span.getBoundingClientRect()) : null,
      labelFontSize: span ? getComputedStyle(span).fontSize : null,
      highlightLeft: fromLeft(rect),
      highlightRight: fromRight(rect),
      toggleAfterText: Boolean(toggle && button && button.lastElementChild === toggle),
      toggleRest: opacityOf(toggle),
      addRest: opacityOf(add),
    });
  }
  // 工作空间图标板不超过名称字高（S6）：以名称实际字体的中文墨迹高度为准
  // 图标带 aria-hidden，不能用 visible() 取：按是否有渲染尺寸判断
  const workspacePlate = Array.from(document.querySelectorAll(".uw-tree .uw-ws-icon")).find((element) => element.offsetWidth > 0);
  const workspaceName = document.querySelector(".uw-space-node-name");
  if (workspacePlate && workspaceName) {
    const nameStyle = getComputedStyle(workspaceName);
    const context = document.createElement("canvas").getContext("2d");
    context.font = nameStyle.fontStyle + " " + nameStyle.fontWeight + " " + nameStyle.fontSize + " " + nameStyle.fontFamily;
    const measured = context.measureText("公文整理");
    geometry.push({
      kind: "workspace-icon",
      plateHeight: Number.parseFloat(getComputedStyle(workspacePlate).height),
      nameFont: Number.parseFloat(nameStyle.fontSize),
      nameInkHeight: Number((measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent).toFixed(2)),
      // 图标板右缘到名称左缘的间距：应等于条目的图标文字间距（8），不因图标板小于槽位而变大
      iconTitleGap: Number((workspaceName.getBoundingClientRect().left - workspacePlate.getBoundingClientRect().right).toFixed(2)),
    });
  }
  // 其余可选行的高亮内缩与行几何：新会话、定时任务、账户行
  for (const [kind, selector] of [["new-chat", ".uw-newchat"], ["automation", ".uw-automations"], ["account", ".uw-account-trigger"]]) {
    const element = Array.from(document.querySelectorAll(selector)).find(visible);
    if (!element) continue;
    const rect = element.getBoundingClientRect();
    const icon = element.querySelector("svg")?.getBoundingClientRect();
    const label = element.querySelector(".uw-newchat-label, .uw-automations-label")?.getBoundingClientRect();
    geometry.push({
      kind: \`highlight-\${kind}\`,
      highlightLeft: fromLeft(rect),
      highlightRight: fromRight(rect),
      height: Number(rect.height.toFixed(2)),
      iconLineX: icon ? fromLeft(icon) : null,
      textLineX: label ? fromLeft(label) : null,
    });
  }
  // 底部导航与账户行：分割线在导航上方；两者之间只留白不画线（设置页无导航，账户行上方保留线）
  const bottomNav = document.querySelector(".uw-nav");
  const sideFoot = document.querySelector(".uw-side-foot");
  const accountTrigger = document.querySelector(".uw-account-trigger");
  const footer = sideFoot ? {
    hasNav: Boolean(bottomNav),
    hasSettingsNav: Boolean(document.querySelector(".uw-settings-nav")),
    navBorderTop: bottomNav ? getComputedStyle(bottomNav).borderTopWidth : null,
    footBorderTop: getComputedStyle(sideFoot).borderTopWidth,
    // 视觉留白＝最后一个导航项底边到账户行顶边（导航容器自身的下内边距在容器内部，不能从容器底边量起）
    navToAccountGap: bottomNav && accountTrigger ? Number((accountTrigger.getBoundingClientRect().top
      - (Array.from(bottomNav.querySelectorAll(".uw-nav-item")).pop()?.getBoundingClientRect().bottom ?? bottomNav.getBoundingClientRect().bottom)).toFixed(2)) : null,
  } : null;
  // 输入卡未聚焦描边（S3）：1px 实线且不与背景同色
  const composer = document.querySelector(".uw-composer-shell");
  const composerStyle = composer ? getComputedStyle(composer) : null;
  const composerBorder = composerStyle ? {
    width: composerStyle.borderTopWidth, style: composerStyle.borderTopStyle, color: composerStyle.borderTopColor,
    background: composerStyle.backgroundColor, focused: composer.matches(":focus-within"),
  } : null;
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
    // 侧栏分组可见文案与对齐 token（补充计划 S0/S1/S5）
    sidebar: {
      present: Boolean(sidebar),
      groupLabels,
      tokens: {
        iconLine: token("--uw-sidebar-icon-line"),
        textLine: token("--uw-sidebar-text-line"),
        gutter: token("--uw-sidebar-gutter"),
        rowInline: token("--uw-sidebar-row-inline"),
      },
    },
    composerBorder,
    footer,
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
  } else if (route === "/settings/billing?tab=plans") {
    expression = `(() => {
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.replace(/\\s/g, "") === "购买");
      if (!button) return false;
      button.click();
      return true;
    })()`;
    screenshotName = `${name}-purchase-modal.png`;
  } else if (route === "/knowledge") {
    expression = `(() => {
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes("新建知识库"));
      if (!button) return false;
      button.click();
      return true;
    })()`;
    screenshotName = `${name}-new-kb-modal.png`;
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
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes("添加模型"));
      if (!button) return false;
      button.click();
      return true;
    })()`;
    screenshotName = `${name}-add-modal.png`;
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

  const chatResult = results.find((result) => result.route === "/chat/sess-long/agent-preview" && result.brightness === "light");
  let scrollFollow = null;
  if (chatResult !== null) {
    await navigate("/chat/sess-long/agent-preview", "light");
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

  // 失败清单在此声明：下方各段断言（含 T17 与补充计划）都往里写
  const failures = [];

  // 补充计划 S2/S5：行内控件默认隐藏、hover 显示；状态点与「···」同位互斥；工作空间可折叠。
  // 显隐依赖 CSS :hover，须用真实指针事件（CDP），合成 MouseEvent 不触发
  // 无头页不可见时 CSS 过渡停在起点（读到的是过渡前的值）：量测悬停终态前把挂起的过渡推进到终态
  const settleTransitions = () => evaluate(`(() => { for (const animation of document.getAnimations()) { try { animation.finish(); } catch { /* 无限动画不可 finish */ } } return true; })()`);
  const mouseMove = async (expression) => {
    const [x, y] = await evaluate(`(() => { const box = (${expression}).getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; })()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  };
  const chatHeadSelector = `document.querySelector(".uw-chat-head") ?? document.querySelector(".uw-chat-empty-head")`;
  const moveToChatHead = async () => {
    if (!(await evaluate(`Boolean(${chatHeadSelector})`))) return;
    await mouseMove(chatHeadSelector);
  };
  const groupTitleAt = (index) => `document.querySelectorAll(".ant-conversations-group-title")[${index}]`;
  const readOpacity = (target, selectors) => evaluate(`(() => {
    const root = ${target};
    const opacity = (selector) => { const element = root.querySelector(selector); return element ? Number.parseFloat(getComputedStyle(element).opacity) : null; };
    return { ${Object.entries(selectors).map(([key, selector]) => `${key}: opacity("${selector}")`).join(", ")} };
  })()`);
  const statusRow = `Array.from(document.querySelectorAll(".ant-conversations-item")).find((row) => row.querySelector(".uw-session-status"))`;
  const workspaceRow = `Array.from(document.querySelectorAll(".ant-conversations-item")).find((row) => row.querySelector(".uw-space-new"))`;
  const rowSelectors = { affordance: ".uw-row-affordance", menu: ".uw-row-menu", newTask: ".uw-space-new" };
  const childCount = () => evaluate(`document.querySelectorAll(".ant-conversations-icon .uw-row-icon-slot").length`);
  await navigate("/", "light");
  await send("Page.bringToFront");
  await moveToChatHead();
  await delay(300);
  const sidebarHover = { groups: [], session: null, workspace: null };
  const groupCount = await evaluate(`document.querySelectorAll(".ant-conversations-group-title").length`);
  for (let index = 0; index < groupCount; index += 1) {
    const rest = await readOpacity(groupTitleAt(index), { toggle: ".uw-group-toggle", add: ".uw-conversation-group-add" });
    await mouseMove(groupTitleAt(index));
    await delay(300);
    await settleTransitions();
    sidebarHover.groups.push({ index, rest, hover: await readOpacity(groupTitleAt(index), { toggle: ".uw-group-toggle", add: ".uw-conversation-group-add" }) });
    if (index === groupCount - 1) await screenshot("root-light-sidebar-hover-group.png");
  }
  if (await evaluate(`Boolean(${statusRow})`)) {
    const rest = await readOpacity(statusRow, rowSelectors);
    await mouseMove(`${statusRow}.querySelector(".uw-session-name")`);
    await delay(300);
    await settleTransitions();
    sidebarHover.session = { rest, hover: await readOpacity(statusRow, rowSelectors) };
    await screenshot("root-light-sidebar-hover-session.png");
  }
  if (await evaluate(`Boolean(${workspaceRow})`)) {
    const rest = await readOpacity(workspaceRow, rowSelectors);
    const routeBefore = await evaluate("location.pathname + location.search");
    const childBefore = await childCount();
    await mouseMove(`${workspaceRow}.querySelector(".uw-space-node-name")`);
    await delay(300);
    await settleTransitions();
    const hover = await readOpacity(workspaceRow, rowSelectors);
    await screenshot("root-light-sidebar-hover-workspace.png");
    // 点击工作空间行＝切换展开/收起（点击冒泡到官方行点击通道）
    await evaluate(`${workspaceRow}.querySelector(".uw-session-activate").click()`);
    await delay(300);
    const collapsed = {
      children: await childCount(),
      expanded: await evaluate(`${workspaceRow}.querySelector(".uw-session-activate").getAttribute("aria-expanded")`),
      staleActive: await evaluate(`${workspaceRow}.classList.contains("ant-conversations-item-active")`),
      routeUnchanged: (await evaluate("location.pathname + location.search")) === routeBefore,
    };
    await moveToChatHead();
    await delay(300);
    await screenshot("root-light-sidebar-workspace-collapsed.png");
    await evaluate(`${workspaceRow}.querySelector(".uw-session-activate").click()`);
    await delay(300);
    const restored = await childCount();
    // 新建会话钮：进入该空间草稿后，该行呈选中态并常显行尾钮（不依赖悬停）
    await mouseMove(`${workspaceRow}.querySelector(".uw-space-node-name")`);
    await delay(300);
    await evaluate(`${workspaceRow}.querySelector(".uw-space-new").click()`);
    await delay(500);
    await moveToChatHead();
    await delay(300);
    await settleTransitions();
    const created = await evaluate(`(() => { const row = ${workspaceRow}; if (!row) return null; const opacity = (selector) => { const element = row.querySelector(selector); return element ? Number.parseFloat(getComputedStyle(element).opacity) : null; }; return { route: location.pathname, active: row.classList.contains("ant-conversations-item-active"), menu: opacity(".uw-row-menu"), newTask: opacity(".uw-space-new") }; })()`);
    await screenshot("root-light-sidebar-active-workspace.png");
    sidebarHover.workspace = { rest, hover, childBefore, collapsed, restored, created };
  }
  await moveToChatHead();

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

  // 模型管理弹窗（聊天侧模型选择器「模型管理」入口）：保存条 sticky、首屏可达、搜索框首屏可见
  await navigate("/chat/sess-long/agent-preview", "light");
  let saveBarCheck = null;
  let manageModalOpened = false;
  const modelTrigger = `document.querySelector("button[aria-label='模型']")`;
  if (await evaluate(`Boolean(${modelTrigger})`)) {
    await waitFor(`!${modelTrigger}.disabled`);
    await evaluate(`${modelTrigger}.click()`);
    await waitFor(`document.querySelector(".uw-model-panel")`);
    manageModalOpened = await evaluate(`(() => {
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes("模型管理"));
      if (!button) return false;
      button.click();
      return true;
    })()`);
  }
  if (!manageModalOpened) {
    failures.push("聊天模型选择器缺少「模型管理」入口");
  } else {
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
  const composerIntegrity = results.find((result) => result.route === "/chat/sess-long/agent-preview" && result.brightness === "light");
  if (composerIntegrity === undefined) failures.push("输入区审计样本缺失（/chat）");

  for (const result of results) {
    if (result.audit.textLength < 10) failures.push(`${result.route} ${result.brightness}: 页面为空`);
    if (result.audit.brightness !== result.brightness) failures.push(`${result.route}: 明度未切换为 ${result.brightness}`);
    if (result.route.includes("qa=empty") && !result.audit.empty) failures.push(`${result.route} ${result.brightness}: 空态未呈现`);
    if (result.route.includes("qa=error") && !result.audit.error) failures.push(`${result.route} ${result.brightness}: 错误态未呈现`);
    if (result.route.includes("qa=loading") && !result.audit.loading) failures.push(`${result.route} ${result.brightness}: 加载态未呈现`);
    for (const violation of result.audit.violations) failures.push(`${result.route} ${result.brightness}: 对比度 ${violation.ratio} < ${violation.threshold}（${violation.text}）`);
    for (const item of result.audit.geometry) {
      // 高亮内缩：所有可选行左右各留 gutter（补充计划 S5）；
      // 账户触发钮右侧还有用量钮与设置钮，只校验与其它行共用的左缘
      const insetKinds = ["session-row", "nav-row", "group-title", "highlight-new-chat", "highlight-automation"];
      if (insetKinds.includes(item.kind)) {
        if (item.highlightLeft !== 8 || item.highlightRight !== 8) failures.push(`${result.route}: ${item.kind} 高亮内缩 ${item.highlightLeft}/${item.highlightRight} ≠ 8`);
      } else if (item.kind === "highlight-account" && item.highlightLeft !== 8) {
        failures.push(`${result.route}: 账户行高亮左缘 ${item.highlightLeft} ≠ 8`);
      }
      // 侧栏动作行（新建任务、定时任务）：行高 32，图标线 20、文字线 44
      if (item.kind === "highlight-new-chat" || item.kind === "highlight-automation") {
        if (item.height !== 32) failures.push(`${result.route}: ${item.kind} 行高 ${item.height} ≠ 32`);
        if (item.iconLineX !== 20) failures.push(`${result.route}: ${item.kind} 图标线 ${item.iconLineX} ≠ 20`);
        if (item.textLineX !== null && item.textLineX !== 44) {
          failures.push(`${result.route}: ${item.kind} 文字线 ${item.textLineX} ≠ 44`);
        }
      }
      if (item.kind === "session-row") {
        if (item.height !== 28) failures.push(`${result.route}: 会话行高 ${item.height} ≠ 28`);
        // 图标线 20、文字线 44：以侧栏左缘为原点量测
        // 「最近任务」会话不留图标位，标题与分组名同线（20）；工作空间行与子会话留图标位，标题与工作空间名同线（44）
        if (item.rowKind === "recent") {
          if (item.iconLineX !== null || item.textLineX !== 20) failures.push(`${result.route}: 最近任务会话应不留图标位且标题落 20（图标线 ${item.iconLineX}，文字线 ${item.textLineX}）`);
        } else if (item.iconLineX !== 20 || item.textLineX !== 44) {
          failures.push(`${result.route}: ${item.rowKind === "workspace" ? "工作空间行" : "工作空间子会话"}图标线/文字线 ${item.iconLineX}/${item.textLineX} ≠ 20/44`);
        }
        if (item.titleCenterDelta !== null && item.titleCenterDelta > 1) failures.push(`${result.route}: 会话标题未与行中线同线`);
        if (item.hasInlineTime) failures.push(`${result.route}: 会话行仍显示行内时间`);
        if (item.partsOverlap) failures.push(`${result.route}: 名称/数量/状态点重叠`);
        if (item.slot !== null) {
          if (item.slot.centerDelta > 1) failures.push(`${result.route}: 状态点与「···」不同位（中心偏差 ${item.slot.centerDelta}px）`);
          if (item.slot.affordanceRest === item.slot.menuRest) failures.push(`${result.route}: 状态点与「···」未互斥（静止态同为 ${item.slot.menuRest}）`);
          if (!item.active && item.slot.menuRest !== 0) failures.push(`${result.route}: 未悬停未选中的会话行「···」常显`);
        }
      } else if (item.kind === "nav-row") {
        if (item.height !== 32) failures.push(`${result.route}: 导航行高 ${item.height} ≠ 32`);
        if (item.iconLineX !== 20 || item.textLineX !== 44) failures.push(`${result.route}: 导航图标线/文字线 ${item.iconLineX}/${item.textLineX} ≠ 20/44`);
      } else if (item.kind === "group-title") {
        if (item.height !== 32) failures.push(`${result.route}: 分组行高 ${item.height} ≠ 32`);
        if (item.labelX !== 20) failures.push(`${result.route}: 分组标题左缘 x=${item.labelX} ≠ 20`);
        if (item.labelFontSize !== "13px") failures.push(`${result.route} ${result.brightness}: 分组名字号 ${item.labelFontSize} ≠ 13px`);
        if (!item.toggleAfterText) failures.push(`${result.route}: 分组折叠箭头未置于文字之后`);
        if (item.toggleRest !== 0 || item.addRest === 1) failures.push(`${result.route}: 分组行折叠箭头或「+」未默认隐藏`);
      } else if (item.kind === "workspace-icon") {
        // 墨迹高度由 canvas 量测，带亚像素误差（同一字体不同渲染下 12.99～13.0），比较留 0.5px 测量容差
        if (Math.abs(item.iconTitleGap - 8) > 0.5) failures.push(`${result.route} ${result.brightness}: 工作空间图标与名称间距 ${item.iconTitleGap} ≠ 8`);
        if (item.plateHeight > item.nameInkHeight + 0.5) failures.push(`${result.route} ${result.brightness}: 工作空间图标板高 ${item.plateHeight} 超过名称字高 ${item.nameInkHeight}`);
      } else if (item.delta > 1) failures.push(`${result.route}: 导航标题与图标未同线`);
    }
    // 分组可见文案（S0）：界面标准词为「最近任务 / 工作空间」，旧名不得作为分组标题出现
    const sidebarAudit = result.audit.sidebar;
    if (sidebarAudit.groupLabels.length > 0) {
      for (const expected of ["最近任务", "工作空间"]) {
        if (!sidebarAudit.groupLabels.includes(expected)) failures.push(`${result.route} ${result.brightness}: 侧栏缺少「${expected}」分组`);
      }
      if (JSON.stringify(sidebarAudit.groupLabels) !== JSON.stringify(["工作空间", "最近任务"])) {
        failures.push(`${result.route} ${result.brightness}: 分组顺序应为「工作空间」在上、「最近任务」在下，实际 ${JSON.stringify(sidebarAudit.groupLabels)}`);
      }
      for (const legacy of ["按会话", "自定义空间"]) {
        if (sidebarAudit.groupLabels.includes(legacy)) failures.push(`${result.route} ${result.brightness}: 侧栏分组仍使用旧名「${legacy}」`);
      }
    }
    if (sidebarAudit.present && (sidebarAudit.tokens.iconLine !== "20px" || sidebarAudit.tokens.textLine !== "44px" || sidebarAudit.tokens.gutter !== "8px")) {
      failures.push(`${result.route} ${result.brightness}: 侧栏对齐 token ${JSON.stringify(sidebarAudit.tokens)} ≠ 20/44/8`);
    }
    // 底部：主视图分割线在导航上方、导航与账户行之间留白 ≥16 且无线；设置页账户行上方有线
    const footer = result.audit.footer;
    if (footer !== null) {
      if (footer.hasNav && (footer.navBorderTop !== "1px" || footer.footBorderTop !== "0px")) failures.push(`${result.route} ${result.brightness}: 底部分割线应在导航上方（导航 ${footer.navBorderTop}，账户行 ${footer.footBorderTop}）`);
      if (footer.hasNav && footer.navToAccountGap < 16) failures.push(`${result.route} ${result.brightness}: 导航与账户行间距 ${footer.navToAccountGap} < 16`);
      if (!footer.hasNav && footer.hasSettingsNav && footer.footBorderTop !== "1px") failures.push(`${result.route} ${result.brightness}: 设置页账户行上方缺少分割线`);
    }
    // 输入卡未聚焦描边（S3）：1px 实线，且不与背景同色
    const border = result.audit.composerBorder;
    if (border !== null && (border.width !== "1px" || border.style !== "solid" || border.color === border.background)) {
      failures.push(`${result.route} ${result.brightness}: 输入卡描边 ${border.width} ${border.style} ${border.color}（背景 ${border.background}）`);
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
  if (!results.some((result) => result.audit.geometry.some((item) => item.kind === "workspace-icon"))) {
    failures.push("工作空间图标字高审计缺少样本（.uw-tree .uw-ws-icon）");
  }
  // 补充计划 S2/S5：真实指针悬停下的显隐与工作空间折叠
  for (const group of sidebarHover.groups) {
    if (group.rest.toggle !== 0 || group.rest.add === 1) failures.push(`分组 ${group.index}: 折叠箭头或「+」未默认隐藏`);
    if (group.hover.toggle !== 1 || (group.rest.add !== null && group.hover.add !== 1)) failures.push(`分组 ${group.index}: 悬停后折叠箭头或「+」未显示`);
  }
  if (sidebarHover.session === null) failures.push("状态点/「···」互斥审计缺少带状态点的会话行");
  else {
    const { rest, hover } = sidebarHover.session;
    if (rest.affordance !== 1 || rest.menu !== 0) failures.push(`会话行静止态应显示状态点（affordance=${rest.affordance}，menu=${rest.menu}）`);
    if (hover.affordance !== 0 || hover.menu !== 1) failures.push(`会话行悬停态应显示「···」（affordance=${hover.affordance}，menu=${hover.menu}）`);
  }
  if (sidebarHover.workspace === null) failures.push("工作空间折叠审计缺少带折叠箭头的工作空间行");
  else {
    const { rest, hover, childBefore, collapsed, restored, created } = sidebarHover.workspace;
    if (rest.newTask !== 0 || rest.menu !== 0) failures.push(`工作空间行新建会话钮或「···」未默认隐藏（newTask=${rest.newTask}，menu=${rest.menu}）`);
    if (hover.newTask !== 1 || hover.menu !== 1) failures.push(`工作空间行悬停后新建会话钮或「···」未显示（newTask=${hover.newTask}，menu=${hover.menu}）`);
    if (collapsed.staleActive) failures.push("点击工作空间行切换后残留选中态");
    if (created === null) failures.push("新建会话钮审计缺少工作空间行样本");
    else {
      if (created.route !== "/chat") failures.push(`点击新建会话钮后路由 ${created.route} ≠ /chat`);
      if (!created.active || created.menu !== 1 || created.newTask !== 1) failures.push(`新建会话后工作空间行未呈选中态或未常显行尾钮（active=${created.active}，menu=${created.menu}，newTask=${created.newTask}）`);
    }
    if (childBefore === 0) failures.push("工作空间折叠审计缺少子会话样本");
    if (collapsed.children !== 0 || collapsed.expanded !== "false") failures.push(`工作空间收起后仍有子会话（children=${collapsed.children}，aria-expanded=${collapsed.expanded}）`);
    if (!collapsed.routeUnchanged) failures.push("点击工作空间折叠箭头触发了进入草稿");
    if (restored !== childBefore) failures.push(`工作空间重新展开后子会话数 ${restored} ≠ ${childBefore}`);
  }
  const seenButtonSizes = new Set(results.flatMap((result) => Object.entries(result.audit.buttonSizes).filter(([, heights]) => heights.length > 0).map(([size]) => size)));
  for (const size of ["small", "default", "large"]) if (!seenButtonSizes.has(size)) failures.push(`按钮三档审计缺少 ${size} 样本`);
  failures.push(...consoleErrors.map((item) => `${item.route}: 控制台 ${item.type} ${item.text}`));

  const report = {
    targetUrl,
    routes,
    results,
    interactions,
    sidebarInteractions,
    sidebarHover,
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
