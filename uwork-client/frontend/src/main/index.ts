import { app, BrowserWindow, nativeTheme, powerMonitor } from "electron";
import { mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { activeAccountId, registerAuthIpc, supervisor } from "./auth";
import { startAccountObserver, triggerAccountObserverCheck } from "./account-observer";
import { registerOrgIpc } from "./org";
import { registerCapabilitiesIpc } from "./capabilities";
import { registerExpertsIpc } from "./experts";
import { attachInviteWindow, registerInviteIpc, registerInviteProtocol } from "./invite";
// 阶段 5 T-d03：个人计费面 IPC
import { registerBillingIpc } from "./billing";
// 阶段 5 T-d07：设备级设置 IPC（settings.device.json）
import { registerSettingsIpc, registerModelPreferencesIpc } from "./settings-ipc";
// 基础设置域（通用/存储/快捷键/通知；§11.18.2 通道登记唯一真源）
import { registerBasicSettingsIpc } from "./basic-settings-ipc";
import {
  createQuitGate,
  destroyTray,
  focusMainWindow,
  installTray,
  probeKernelLocalState,
  readCloseAction,
  registerExitCheckResponse,
} from "./app-lifecycle";
import { registerCustomModelsIpc } from "./custom-models-ipc";
import { registerCapabilitiesSecretsIpc } from "./capabilities-secrets";
import { loadDeviceSettings, setDocumentsDirectoryProvider } from "./settings";
// 阶段 5 M-4 收口：本地知识库 IPC（内核 /v1/kb 面）
import { registerKbIpc } from "./kb";
import {
  registerKbDocIpc,
  registerKbDocScheme,
  registerKbDocStream,
} from "./kb-docs";
// 阶段 5 T-d08：应用内更新（策略层＋安装链挂接）
import { registerUpdaterIpc, scheduleUpdateChecks } from "./updater-ipc";
// 首启建目录（幂等；旧能力导入已整链退役，此处不再探测旧产品目录）
import { ensureDataRoot } from "./first-run";
import { dataRoot } from "./paths";
import { KernelSupervisor } from "./kernel";
// 阶段 5 T-a02：工作空间域 IPC（内核本地 /v1/spaces 票据通道）
import { registerWorkspaceIpc } from "./workspace";
// 个人偏好域 IPC（内核本地 /v1/personal-preference 票据通道）
import { registerPersonalPreferenceIpc } from "./personal-preference";
// 阶段 5 T-a07：会话工作台 IPC（SSE 通道＋打断）
import { cancelAllChatStreams, registerChatIpc } from "./chat";
import { cancelChatSubscriptionsForWindow } from "./chat-subscriptions";
import { attachFullscreenBridge, registerWindowIpc } from "./window-ipc";
// 聊天窗口重设计 Task 9：附件 IPC（限定区 drop/paste、grant、预览、系统打开、外链白名单）
import {
  registerAttachmentIpc,
  registerPreviewScheme,
  registerPreviewStream,
} from "./attachments";
import { configureAppIdentity } from "./app-identity";
import { appIconImage, installAppIcon } from "./app-icon";
// 修复域 D1：主窗导航/开窗守卫（window.open 一律 deny；will-navigate/will-redirect 白名单）
import { installMainWindowGuards } from "./navigation-guard";
// US-CLI-70 主题库：外观共享契约（选择值域＋明度解析，主/渲染两侧同源）
import { resolveAppearanceBrightness } from "../shared/appearance";
import { errorNameOf } from "../shared/safe-error";
import { configureMainLogging, mainLog } from "./logging";
import { installMainDiagnostics, markCleanExit } from "./diagnostics";

configureAppIdentity(app);

/** 主窗口持有者（托盘/二次启动/退出检查共用同一窗口，不新开实例）。 */
let mainWindow: BrowserWindow | null = null;

function currentWindow(): BrowserWindow | null {
  return mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow : null;
}


// 内置浏览器面板：webview 挂载面在主进程收口——分区前缀限定面板专用会话，
// 渲染层无论声明什么预加载/Node 面一律剥除，目标地址只放行 http(s)。
export interface WebviewAttachEvent {
  preventDefault(): void;
}

export interface WebviewAttachPreferences {
  preload?: string;
  nodeIntegration?: boolean;
  contextIsolation?: boolean;
  sandbox?: boolean;
}

export interface WebviewAttachParams {
  partition?: string;
  src?: string;
}

const WEBVIEW_PARTITION_PREFIX = "uwork-browser";

function isWebviewUrlAllowed(src: string | undefined): boolean {
  // src 缺省＝面板空态尚未导航，允许先挂载；后续导航地址由地址栏校验保证 http(s)
  if (src === undefined || src === "") return true;
  try {
    const protocol = new URL(src).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function guardWebviewAttach(
  event: WebviewAttachEvent,
  webPreferences: WebviewAttachPreferences,
  params: WebviewAttachParams,
): void {
  const partitionAllowed = params.partition?.startsWith(WEBVIEW_PARTITION_PREFIX) === true;
  if (!partitionAllowed || !isWebviewUrlAllowed(params.src)) {
    event.preventDefault();
    return;
  }
  delete webPreferences.preload;
  webPreferences.nodeIntegration = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
}

// 所有新建 WebContents 统一挂守卫：webview 只有通过分区与地址校验后才完成挂载
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", guardWebviewAttach);
});

const smokeKernel = process.argv.includes("--smoke-kernel");
const smokeIdentity = process.argv.includes("--smoke-identity");
const smokeAppIdentity = process.argv.includes("--smoke-app-identity");
const smokeChat = process.argv.includes("--smoke-chat");
// T-d09：冷启动计时（进程起点→主窗口加载完成；本机实测口径，真机分布按 Q-6 记阻断）
const coldStartBench = process.argv.includes("--cold-start-bench");
const coldStartBegin = performance.now();

async function runSmoke(): Promise<void> {
  const supervisor = new KernelSupervisor();
  // T03：官方业务面冒烟须账号运行时形态（票据绑定主体账号；合法 base32 键）
  const smokeAccount = "smokeacctabc";
  const port = await supervisor.start(smokeAccount);
  const headers = { "x-uwork-kernel-ticket": supervisor.ticket(smokeAccount) };
  try {
    const base = `http://127.0.0.1:${port}`;
    const health = await fetch(`${base}/health`, { headers });
    const healthBody = (await health.json()) as { status: string; version: string };
    if (!health.ok || healthBody.status !== "ok") {
      throw new Error(`health 异常: ${JSON.stringify(healthBody)}`);
    }
    const agent = await fetch(`${base}/agent/`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "smoke-agent", model: "dashscope/qwen-plus" }),
    });
    const agentId = ((await agent.json()) as { agent_id: string }).agent_id;
    const session = await fetch(`${base}/sessions/`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "smoke-session", agent_id: agentId }),
    });
    const sessionId = ((await session.json()) as { session_id: string }).session_id;
    const stream = await fetch(
      `${base}/sessions/${sessionId}/stream?agent_id=${agentId}`,
      { headers }
    );
    const contentType = stream.headers.get("content-type") ?? "";
    if (!stream.ok || !contentType.startsWith("text/event-stream")) {
      throw new Error(`SSE 通道异常: ${stream.status} ${contentType}`);
    }
    console.log(`SMOKE_PASS agentscope=${healthBody.version}`);
  } finally {
    await supervisor.stop();
  }
}

async function bootstrap(): Promise<void> {
  setDocumentsDirectoryProvider(() => app.getPath("documents"));
  if (smokeAppIdentity) {
    const valid = app.getName() === "uwork-client"
      && path.basename(app.getPath("userData")) === "uwork-client";
    console.log(valid
      ? `SMOKE_PASS app_identity name=${app.getName()} userData=${app.getPath("userData")}`
      : `SMOKE_FAIL app_identity name=${app.getName()} userData=${app.getPath("userData")}`);
    app.exit(valid ? 0 : 1);
    return;
  }
  if (smokeKernel) {
    try {
      await runSmoke();
      app.exit(0);
    } catch (err) {
      console.error("SMOKE_FAIL error=" + errorNameOf(err));
      app.exit(1);
    }
    return;
  }
  if (smokeChat) {
    try {
      const { runChatSmoke } = await import("./chat-smoke");
      const passed = await runChatSmoke();
      console.log(passed ? "SMOKE_PASS chat" : "SMOKE_FAIL chat");
      app.exit(passed ? 0 : 1);
    } catch (err) {
      console.error("SMOKE_FAIL chat error=" + errorNameOf(err));
      app.exit(1);
    }
    return;
  }
  if (smokeIdentity) {
    // T03 身份冒烟：复用同一应用、真实 preload 与 IPC；场景脚本见 tests/identity-smoke.ts
    registerAuthIpc();
    // 整改 T11：组织链直连冒烟段需要组织域与邀请链 IPC 同面注册
    registerOrgIpc();
    registerInviteIpc();
    registerCapabilitiesIpc();
    registerChatIpc(() => null);
    try {
      const { runIdentitySmoke } = await import("./identity-smoke");
      const passed = await runIdentitySmoke();
      console.log(passed ? "SMOKE_PASS identity" : "SMOKE_FAIL identity");
      app.exit(passed ? 0 : 1);
    } catch (err) {
      console.error("SMOKE_FAIL identity error=" + errorNameOf(err));
      app.exit(1);
    }
    return;
  }
  installAppIcon();
  registerAuthIpc();
  startAccountObserver();
  // 阶段 4 T13：组织域 IPC＋邀请链 IPC（唤起协议注册已前置到 whenReady 之前）
  registerOrgIpc();
  registerInviteIpc();
  // 阶段 5 T-d03：个人计费面 IPC
  registerBillingIpc();
  // 阶段 5 T-d07：设备级设置 IPC ＋泳道 c 模型偏好段（M-4 收口）
  registerSettingsIpc();
  registerModelPreferencesIpc();
  registerBasicSettingsIpc(); // 基础设置域（通用/存储/快捷键/通知）
  registerExitCheckResponse();
  registerCustomModelsIpc();
  registerCapabilitiesSecretsIpc(); // C2：连接器凭证安全存储与内核推送（§3.10 D12）
  // 阶段 5 M-4 收口：本地知识库 IPC（内核 /v1/kb 票据通道）
  registerKbIpc();
  registerKbDocIpc();
  // 阶段 5 T-d08：更新 IPC＋启动延迟/每日检查调度
  registerUpdaterIpc(quitGate);
  scheduleUpdateChecks();
  // 首启建目录不报错（幂等）；旧能力导入整链退役（US-CLI-48）：无旧根探测与引导位
  ensureDataRoot(dataRoot());
  // 阶段 5 T-a02：工作空间域 IPC（追加挂接段；跨泳道共享文件不重排他人段）
  registerWorkspaceIpc();
  registerPersonalPreferenceIpc();
  // 阶段 5 T-a07：会话工作台 IPC（SSE 转发＋打断；窗口解析沿 invite 形制）
  registerChatIpc(() => (win.isDestroyed() ? null : win));
  // 聊天窗口重设计 Task 9：附件 IPC＋uwork-preview 流处理器（流挂接须在 ready 后；
  // privileged scheme 注册在 whenReady 前完成，见下）
  registerAttachmentIpc(() => (win.isDestroyed() ? null : win));
  registerPreviewStream();
  registerKbDocStream();
  registerCapabilitiesIpc(); // 阶段 5 T-b03：能力市场消费面 IPC
  registerExpertsIpc(); // 阶段 5 T-b08：专家域 IPC
  // 系统唤醒后重推时区：运行中改时区或出差换时区无需重启内核（US-CLI-209）。
  powerMonitor.on("resume", () => {
    void supervisor.pushEnvironment().catch((error: unknown) => {
      mainLog("WARN", "main", "kernel.environment_push_failed", { error: errorNameOf(error) });
    });
  });
  // 窗口态 IPC：全屏判定官方事件桥（切换钮锚点消费，见 AppShell）
  registerWindowIpc(() => (win.isDestroyed() ? null : win));
  // 首帧种子携带同一 selection 的明度与壁纸主题 ID，启动层在 bundle 到达前即可正确配色；
  // selection→明度解析仍走共享契约（US-CLI-70 主题库），不引入第二外观轴。
  const persisted = loadDeviceSettings(dataRoot()).settings.appearance;
  const appearanceSeed = resolveAppearanceBrightness(
    persisted.selection, nativeTheme.shouldUseDarkColors,
  );
  // themeSource 跟随口径：system 保持跟随 OS，其余按主题固定明度钉住
  nativeTheme.themeSource = persisted.selection === "system"
    ? "system"
    : appearanceSeed;
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    // 最小宽随布局契约（2026-12-05 走查）：侧栏 232＋聊天卡 520＋停靠区 420＋卡缘
    minWidth: 1200,
    minHeight: 640,
    // 首帧契约（T16/C10）：渲染完成再显示，不出现空白窗跳变
    show: false,
    // macOS 红绿灯内嵌侧栏顶部拖拽区；其余平台保留系统框
    titleBarStyle: process.platform === "darwin" ? "hidden" : "default",
    trafficLightPosition: { x: 16, y: 18 },
    // 中性首帧底色（与 tokens.css 中性表面梯同源：亮 #E9EDF0 / 暗 #08090B）
    backgroundColor: appearanceSeed === "dark" ? "#08090B" : "#E9EDF0",
    // Windows/Linux 的任务栏/窗口图标走品牌标识；macOS 由 Dock 图标承担
    ...(process.platform === "darwin" ? {} : { icon: appIconImage() }),
    // plugins:true 供 PDF 内置查看器承载附件预览（§11.7/§13.7）；
    // webviewTag 供内置浏览器面板承载网页（挂载面见上方 will-attach-webview 守卫）
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      plugins: true,
      webviewTag: true,
    },
  });
  // 窗口销毁全量取消该窗口订阅（§11.17.2；不残留条目/缓冲/定时器）
  mainWindow = win;
  win.on("closed", () => {
    cancelChatSubscriptionsForWindow(win.id);
    if (mainWindow === win) mainWindow = null;
  });
  // 关闭行为（US-CLI-55；§11.18.1）：后台运行＝只隐藏同一窗口（不销毁、不触发 closed）；
  // 退出＝先拦下关闭走统一退出门禁（窗口存活才能回送未保存摘要），确认后由门禁退出。
  win.on("close", (event) => {
    if (quitGate.isAuthorized()) return;
    if (readCloseAction() === "background") {
      event.preventDefault();
      win.hide();
      // 首次提示：告知后台运行与托盘唤起（一次性）
      if (!closeHintShown) {
        closeHintShown = true;
        win.webContents.send("app:close-hint", { message: "关闭后应用仍在后台运行，可从托盘唤起。" });
      }
      return;
    }
    event.preventDefault();
    void quitGate.requestQuit();
  });
  // 托盘（US-CLI-55；§11.2）：单实例图标；菜单动作走既有应用动作
  // 托盘不可用（受限环境/无系统托盘）不阻断启动：窗口与退出检查照常工作
  try {
    installTray({
      onNewTask: () => {
        focusMainWindow(win);
        win.webContents.send("app:new-task");
      },
      onOpenSettings: () => {
        focusMainWindow(win);
        win.webContents.send("app:open-settings");
      },
      onShow: () => focusMainWindow(win),
      onQuit: () => app.quit(),
    });
  } catch {
    mainLog("WARN", "main", "tray.unavailable", {});
  }
  // 预览子帧只允许加载应用自有预览通道：uwork-preview:（附件预览）与 uwork-kb-doc:
  // （知识库文档预览）——两者都是主进程签发会话、受限流处理器；其余子帧导航一律拦截（§13.7）。
  win.webContents.on("will-frame-navigate", (details) => {
    const allowed =
      details.url.startsWith("uwork-preview:") || details.url.startsWith("uwork-kb-doc:");
    if (!allowed) details.preventDefault();
  });
  attachFullscreenBridge(win);
  win.on("focus", () => {
    void triggerAccountObserverCheck();
  });
  win.once('ready-to-show', () => {
    win.show();
    // T-d09 冷启动计时移到首帧可显示点（进程起点→首帧可显示），不再以「页面加载完成」冒充
    if (coldStartBench) {
      const elapsedMs = performance.now() - coldStartBegin;
      console.log(`COLD_START_MS=${Math.round(elapsedMs)}`);
      app.exit(0);
    }
  });
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;
  // 修复域 D1：守卫先于加载装配——window.open 一律 deny；will-navigate/will-redirect 仅放行
  // 应用自身 URL（dev=渲染层 origin，prod=入口 file URL），杜绝拖入文件整窗导航与 _blank
  // 新窗继承 preload 全桥
  installMainWindowGuards(
    win.webContents,
    rendererUrl ?? pathToFileURL(path.join(__dirname, "..", "renderer", "index.html")).toString(),
  );
  if (rendererUrl) {
    const url = new URL(rendererUrl);
    url.searchParams.set("uwBrightness", appearanceSeed);
    url.searchParams.set("uwTheme", persisted.selection);
    await win.loadURL(url.toString());
  } else {
    await win.loadFile(path.join(__dirname, "..", "renderer", "index.html"), {
      query: {
        uwBrightness: appearanceSeed,
        uwTheme: persisted.selection,
      },
    });
  }
  win.webContents.on("console-message", ({ lineNumber, sourceId }) => {
    // 渲染层 console 文本仅在开发态转 stderr，不落 main.log（避免任意渲染层文本落盘）
    if (!rendererUrl) return;
    const source = sourceId.split(/[?#]/)[0];
    console.error(`renderer.console source=${path.basename(source)} line=${lineNumber}`);
  });
  // 整改 T13：主窗口就绪后接管唤起 token 补投（冷启动缓冲在页面加载完成后补发；
  // 页面挂载竞态由 preload earlyTokens 订阅补发兜底）
  attachInviteWindow(() => (win.isDestroyed() ? null : win));
}

// 走查/冒烟隔离：自定义 userData 目录可避开单实例锁与真实账号库（未设置时行为不变）
const isolatedUserData = process.env.UWORK_USER_DATA_DIR;
if (isolatedUserData !== undefined && isolatedUserData.length > 0) {
  mkdirSync(isolatedUserData, { recursive: true });
  app.setPath("userData", isolatedUserData);
}

// 单实例锁（整改 T13/F-17）：竞争失败＝第二实例直接退出——唤起 URL 经 second-instance
// 转发首实例处理，不在第二实例重复起壳。
// 冒烟（kernel/chat）使用隔离 userData：不与用户运行中实例争单实例锁，
// 亦不写用户真实 profile；锁竞争失败显式报错退出 1（不再静默 0 易误读）。
if (smokeKernel || smokeChat) {
  const smokeRoot = process.env.UWORK_DATA_ROOT ?? app.getPath("temp");
  app.setPath("userData", path.join(smokeRoot, "electron-profile"));
}
if (!app.requestSingleInstanceLock()) {
  if (smokeKernel || smokeChat) {
    console.error("SMOKE_FAIL single_instance_lock");
    app.exit(1);
  } else {
    // 锁失败只写 stderr，不写 main.log（同数据根的唯一写者已存在）
    console.error("main app.single_instance_refused");
  }
  app.quit();
} else {
  configureMainLogging();
  installMainDiagnostics();
  mainLog("INFO", "main", "app.start", {
    version: app.getVersion(),
    packaged: app.isPackaged,
  });
  // uwork:// 协议与实例间唤起监听先于 whenReady 注册（整改 T13/F-17：macOS 冷启动
  // open-url 在 ready 之前派发，晚注册即丢 token）；冒烟分支免系统级协议注册副作用，
  // 仅产品形态注册。
  if (!smokeKernel && !smokeIdentity && !smokeChat) {
    registerInviteProtocol();
  }
  // uwork-preview privileged scheme（Task 9）：必须在 app ready 前注册（进程内注册，
  // 无系统级副作用，冒烟分支同样安全）——standard/secure/supportFetchAPI/stream
  registerPreviewScheme();
  registerKbDocScheme();
  void app.whenReady().then(bootstrap);
}

app.on("window-all-closed", () => {
  // 后台运行模式：窗口销毁后仍由托盘常驻，不退出（§11.18.1）
  if (readCloseAction() === "background") return;
  // 已授权退出：app.quit() 已在途中，不重复触发
  if (quitGate.isAuthorized()) return;
  app.quit();
});

// 二次启动/系统唤起：恢复同一窗口，不新开实例（US-CLI-55）
app.on("second-instance", () => {
  focusMainWindow(currentWindow());
});
app.on("activate", () => {
  focusMainWindow(currentWindow());
});

// 退出钩子（§11.8）：内核已由退出门禁在退出前优雅停止（整进程组），这里只做同步清理。
// will-quit 内禁止 preventDefault 后再异步续期：真机实测该路径下后续 app.quit() 不再派发
// before-quit/will-quit，进程停在「窗口已无但仍存活」的僵死态，托盘退出与 Cmd+Q 全部失效。
app.on("will-quit", () => {
  destroyTray();
  markCleanExit();
});

let closeHintShown = false;

// 退出门禁（§11.18.2）：所有退出入口（托盘/Cmd+Q/关闭即退出/更新安装）唯一所有者——
// 同一次检查、同一次内核停止、同一次确认，避免重复确认框与重复退出检查。
const quitGate = createQuitGate({
  getWindow: () => currentWindow(),
  probeKernel: () => probeKernelLocalState({
    account: supervisor.account,
    activeAccount: activeAccountId(),
    request: (requestPath, init) => supervisor.request(requestPath, init),
    ticket: (accountId) => supervisor.ticket(accountId),
  }),
  stopKernel: async () => {
    // 先断开全部内核长连接（焦点/附属 SSE、会话状态流），否则内核优雅关闭会等待活跃流直到强杀
    await cancelAllChatStreams();
    await supervisor.stop();
  },
  quit: () => app.quit(),
  logStopFailure: (error) => mainLog("WARN", "main", "kernel.stop_failed", { error: errorNameOf(error) }),
});

// 统一退出检查（§11.18.2）：汇总未保存文件与内核运行态 → 一次确认；
// 取消则不停止、不销毁；确认后由门禁停内核并放行退出（will-quit 只做同步清理）。
app.on("before-quit", (event) => {
  if (quitGate.isAuthorized()) return;
  event.preventDefault();
  void quitGate.requestQuit();
});
