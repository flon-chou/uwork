/**
 * 应用生命周期与系统集成（US-CLI-55/56；§11.2、§11.18.1）。
 *
 * 职责：官方托盘、关闭行为（后台运行/退出）、统一退出检查、开机启动实际状态。
 * 一切系统事实以官方 API 读回的实际状态为准——不在设备文件保存第二份开机启动布尔值。
 *
 * 依赖注入：electron 能力以窄接口注入，主进程装配与定向测试共用同一实现。
 */

import { BrowserWindow, Menu, Tray, app, dialog, ipcMain, nativeImage } from "electron";
import { randomUUID } from "node:crypto";
import { loadDeviceSettings } from "./settings";
import { dataRoot } from "./paths";
import { activeAccountId } from "./auth";
import { trayIconPng } from "./tray-icon";
import type { CloseAction } from "../shared/basic-settings";

export interface OpenAtLoginState {
  /** 操作系统实际状态（读回结果，非本地期望值） */
  enabled: boolean;
  /** 本机是否支持写入登录项（开发态不支持） */
  supported: boolean;
  /** 已请求但系统未确认（macOS 需用户批准、Windows 启动批准策略） */
  requires_approval: boolean;
}

export interface LoginItemHost {
  isPackaged(): boolean;
  platform?: NodeJS.Platform;
  getLoginItemSettings(options?: { path?: string; args?: string[] }): {
    openAtLogin: boolean;
    wasOpenedAtLogin?: boolean;
    wasOpenedAsHidden?: boolean;
    restoreOnAppRestart?: boolean;
    status?: "not-registered" | "enabled" | "requires-approval" | "not-found";
    executableWillLaunchAtLogin?: boolean;
  };
  setLoginItemSettings(settings: {
    openAtLogin: boolean;
    path?: string;
    args?: string[];
  }): void;
  getPath(name: "exe"): string;
}

/** 开机启动实际状态：读 `app.getLoginItemSettings`，开发态不支持写入。 */
export function readOpenAtLogin(host: LoginItemHost): OpenAtLoginState {
  if (!host.isPackaged()) {
    return { enabled: false, supported: false, requires_approval: false };
  }
  const settings = host.getLoginItemSettings();
  const platform = host.platform ?? process.platform;
  const requiresApproval = settings.status === "requires-approval"
    || (platform === "win32" && settings.executableWillLaunchAtLogin === false && settings.openAtLogin);
  return {
    enabled: settings.openAtLogin,
    supported: true,
    requires_approval: requiresApproval,
  };
}

/**
 * 修改开机启动：校验 → 官方 API 设置 → 重读实际状态。
 * 系统未确认（macOS 需用户批准等）时如实返回 requires_approval，不虚构已启用。
 */
export function writeOpenAtLogin(host: LoginItemHost, enabled: boolean): OpenAtLoginState {
  if (!host.isPackaged()) {
    return { enabled: false, supported: false, requires_approval: false };
  }
  if (enabled) {
    host.setLoginItemSettings({ openAtLogin: true, path: host.getPath("exe") });
  } else {
    host.setLoginItemSettings({ openAtLogin: false, path: host.getPath("exe") });
  }
  const actual = host.getLoginItemSettings();
  const platform = host.platform ?? process.platform;
  const requiresApproval = enabled && (
    !actual.openAtLogin
    || actual.status === "requires-approval"
    || (platform === "win32" && actual.executableWillLaunchAtLogin === false)
  );
  return {
    enabled: actual.openAtLogin,
    supported: true,
    requires_approval: requiresApproval,
  };
}

/** 关闭行为读取：设备设置为唯一来源，缺省后台运行。 */
export function readCloseAction(): CloseAction {
  const { settings } = loadDeviceSettings(dataRoot());
  return settings.tray?.close_action ?? "background";
}

/** 恢复并聚焦唯一主窗口（托盘/Dock/二次启动共用同一窗口，不新开）。 */
export function focusMainWindow(win: BrowserWindow | null): void {
  if (win === null || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

export interface TrayHandlers {
  onNewTask: () => void;
  onOpenSettings: () => void;
  onShow: () => void;
  onQuit: () => void;
}

let trayInstance: Tray | null = null;

/** 官方托盘：单实例图标；菜单动作走既有应用动作，不自造任务状态机。 */
export function installTray(handlers: TrayHandlers): Tray {
  destroyTray();
  const image = nativeImage.createFromBuffer(trayIconPng(32));
  if (process.platform === "darwin") image.setTemplateImage(true);
  // 托盘创建失败（无系统托盘/受限环境）不阻断应用启动：窗口生命周期仍按关闭行为工作
  let tray: Tray;
  try {
    tray = new Tray(image);
  } catch {
    throw new Error("系统托盘不可用");
  }
  tray.setToolTip("UWork");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "新建任务", click: () => handlers.onNewTask() },
    { label: "打开设置", click: () => handlers.onOpenSettings() },
    { type: "separator" },
    { label: "显示窗口", click: () => handlers.onShow() },
    { label: "退出", click: () => handlers.onQuit() },
  ]));
  tray.on("click", () => handlers.onShow());
  trayInstance = tray;
  return tray;
}

export function destroyTray(): void {
  if (trayInstance !== null) {
    trayInstance.destroy();
    trayInstance = null;
  }
}

export interface ExitCheckRequest {
  request_id: string;
  window_id: number;
  account_id: string | null;
}

export interface ExitCheckSummary {
  request_id: string;
  window_id: number;
  account_id: string | null;
  /** 未保存文件的安全摘要（仅名称与路径摘要，无正文） */
  unsaved_files: { name: string; path: string }[];
  /** 未能确认时为 true：不得当成「无未保存文件」 */
  unsaved_unknown: boolean;
  /** 内核运行态：idle/running/waiting/sealed/unknown */
  task_state: string;
  blockers: string[];
}

export type ExitCheckResponder = (request: ExitCheckRequest) => Promise<ExitCheckSummary>;
export type KernelStateProbe = () => Promise<{ state: string; blockers: string[] }>;

/** 退出确认文案：只展示状态事实，不展示文件正文。 */
export function exitSummaryText(summary: ExitCheckSummary): string {
  const lines: string[] = [];
  if (summary.unsaved_unknown) {
    lines.push("未能确认所有打开文件的未保存状态。");
  } else if (summary.unsaved_files.length > 0) {
    lines.push(`有 ${summary.unsaved_files.length} 个文件尚未保存：${summary.unsaved_files.map((f) => f.name).join("、")}`);
  }
  if (summary.task_state === "running") lines.push("仍有任务正在执行。");
  if (summary.task_state === "waiting") lines.push("仍有任务等待确认。");
  if (summary.task_state === "sealed") lines.push("仍有任务处于封账中。");
  if (summary.task_state === "unknown") lines.push("未能确认内核运行状态。");
  for (const blocker of summary.blockers) lines.push(blocker);
  if (lines.length === 0) return "确认退出应用吗？";
  return `${lines.join("\n")}\n确认退出应用吗？`;
}

/**
 * 统一退出检查：汇总未保存文件与内核运行态 → 一次确认 →
 * 取消则不停止、不销毁；确认后请求封账并停止内核，最后销毁窗口。
 */
export async function runExitCheck(options: {
  win: BrowserWindow | null;
  request: ExitCheckRequest;
  respond: ExitCheckResponder;
  probeKernel: KernelStateProbe;
}): Promise<boolean> {
  const { win, request, respond, probeKernel } = options;
  let summary: ExitCheckSummary = {
    request_id: request.request_id,
    window_id: request.window_id,
    account_id: request.account_id,
    unsaved_files: [],
    unsaved_unknown: true,
    task_state: "unknown",
    blockers: [],
  };
  try {
    const [renderer, kernel] = await Promise.all([respond(request), probeKernel()]);
    if (
      renderer.request_id === request.request_id
      && renderer.window_id === request.window_id
      && renderer.account_id === request.account_id
    ) {
      summary = renderer;
    } else {
      summary.unsaved_unknown = true;
      summary.blockers = ["未保存文件摘要响应已过期（窗口或账号已变化）。"];
    }
    summary.task_state = kernel.state;
    summary.blockers = [...summary.blockers, ...kernel.blockers];
  } catch {
    summary.unsaved_unknown = true;
    summary.task_state = "unknown";
  }

  const result = await dialog.showMessageBox({
    type: "question",
    buttons: ["取消", "退出"],
    defaultId: 0,
    cancelId: 0,
    title: "退出应用",
    message: "退出应用",
    detail: exitSummaryText(summary),
  });
  return result.response === 1;
}

/** 退出请求的当前账号（退出检查按账号绑定响应）。 */
export function currentExitAccount(): string | null {
  return activeAccountId();
}

const pendingExitChecks = new Map<string, (summary: ExitCheckSummary) => void>();

/** 渲染层响应通道：按 request_id 交付，迟到响应无接收者即丢弃。 */
export function registerExitCheckResponse(): void {
  ipcMain.handle("app:exit-check-response", (_e, summary: ExitCheckSummary) => {
    if (typeof summary !== "object" || summary === null) return { ok: false };
    const pending = pendingExitChecks.get(summary.request_id);
    if (pending === undefined) return { ok: false };
    pendingExitChecks.delete(summary.request_id);
    pending(summary);
    return { ok: true };
  });
}

/**
 * 向渲染层请求未保存文件摘要。
 *
 * 超时或无响应**不当成「无未保存文件」**：返回 unsaved_unknown=true 的摘要，
 * 退出确认会据此提示用户（§11.18.2）。
 */
export function requestExitSummary(
  win: BrowserWindow | null,
  request: ExitCheckRequest,
  timeoutMs = 3000,
): Promise<ExitCheckSummary> {
  const fallback: ExitCheckSummary = {
    request_id: request.request_id,
    window_id: request.window_id,
    account_id: request.account_id,
    unsaved_files: [],
    unsaved_unknown: true,
    task_state: "unknown",
    blockers: [],
  };
  if (win === null || win.isDestroyed()) return Promise.resolve(fallback);
  return new Promise<ExitCheckSummary>((resolve) => {
    const timer = setTimeout(() => {
      pendingExitChecks.delete(request.request_id);
      resolve(fallback);
    }, timeoutMs);
    pendingExitChecks.set(request.request_id, (summary) => {
      clearTimeout(timer);
      resolve(summary);
    });
    win.webContents.send("app:exit-check-request", request);
  });
}

/** 生成退出请求标识（每次检查独立）。 */
export function newExitRequestId(): string {
  return randomUUID();
}

export interface QuitGateDeps {
  /** 主窗口读取：关闭即退出场景须在窗口存活时完成未保存摘要回送。 */
  getWindow: () => BrowserWindow | null;
  /** 内核本地占用状态（退出检查阻塞项）。 */
  probeKernel: KernelStateProbe;
  /** 优雅停内核（整进程组）。 */
  stopKernel: () => Promise<void>;
  /** 请求应用退出（app.quit）。 */
  quit: () => void;
  /** 停内核失败留痕（不阻断退出）。 */
  logStopFailure: (error: unknown) => void;
}

export interface QuitGate {
  /** 已授权退出：before-quit 放行与关闭即退出模式放行窗口关闭的唯一判据。 */
  isAuthorized(): boolean;
  /** 统一退出检查（并发去重）：只返回是否确认，不改变授权态。 */
  authorizeExit(): Promise<boolean>;
  /** 单一退出门禁：检查 → 停内核 → 授权 → app.quit；取消则不留任何状态。 */
  requestQuit(): Promise<void>;
  /** 已自行完成确认与停内核的收束出口（更新安装链）：直接授权并退出，不重复检查。 */
  finishQuit(): void;
}

/**
 * 退出门禁：所有退出入口（托盘/Cmd+Q/关闭即退出/更新安装）唯一所有者。
 * 并发触发复用同一次检查与同一次停内核，避免重复确认框与重复退出检查。
 */
export function createQuitGate(deps: QuitGateDeps): QuitGate {
  let authorized = false;
  let confirming: Promise<boolean> | null = null;
  let quitting: Promise<void> | null = null;

  function authorizeExit(): Promise<boolean> {
    if (confirming === null) {
      const win = deps.getWindow();
      const request: ExitCheckRequest = {
        request_id: newExitRequestId(),
        window_id: win?.id ?? -1,
        account_id: currentExitAccount(),
      };
      confirming = runExitCheck({
        win,
        request,
        respond: (payload) => requestExitSummary(win, payload),
        probeKernel: deps.probeKernel,
      }).finally(() => {
        confirming = null;
      });
    }
    return confirming;
  }

  function requestQuit(): Promise<void> {
    if (authorized) {
      deps.quit();
      return Promise.resolve();
    }
    if (quitting !== null) return quitting;
    const run = (async () => {
      try {
        const confirmed = await authorizeExit();
        if (!confirmed) return;
        try {
          await deps.stopKernel();
        } catch (error) {
          deps.logStopFailure(error);
        }
        authorized = true;
        deps.quit();
      } finally {
        quitting = null;
      }
    })();
    quitting = run;
    return run;
  }

  return {
    isAuthorized: () => authorized,
    authorizeExit,
    requestQuit,
    finishQuit: () => {
      authorized = true;
      deps.quit();
    },
  };
}

export interface KernelStateProbeResult {
  state: "idle" | "running" | "waiting" | "sealed" | "unknown";
  blockers: string[];
}

/**
 * 内核本地数据状态读取（退出检查与更新安装共用同一判据）：
 * `/v1/local-data/state` 返回计数，running/waiting/sealed 任一 > 0 即视为对应在途；
 * 持久安装/恢复、KB 作业与未知占用列为阻塞项；读失败返回 unknown，不冒充空闲。
 */
export async function probeLocalState(
  request: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<KernelStateProbeResult> {
  try {
    const response = await request("/v1/local-data/state", {
      headers: { accept: "application/json" },
    });
    if (!response.ok) return { state: "unknown", blockers: [] };
    const body = await response.json() as {
      running?: unknown;
      waiting?: unknown;
      sealed?: unknown;
      installs?: unknown;
      kb_jobs?: unknown;
      unknown_occupancy?: unknown;
    };
    const count = (value: unknown): number =>
      typeof value === "number" && Number.isFinite(value) ? value : 0;
    const blockers: string[] = [];
    const installs = Array.isArray(body.installs) ? body.installs.length : count(body.installs);
    if (installs > 0) blockers.push(`仍有 ${installs} 个安装或恢复操作在途。`);
    const kbJobs = Array.isArray(body.kb_jobs) ? body.kb_jobs.length : count(body.kb_jobs);
    if (kbJobs > 0) blockers.push(`仍有 ${kbJobs} 个知识库后台作业在运行。`);
    const unknownOccupancy = Array.isArray(body.unknown_occupancy)
      ? body.unknown_occupancy.length
      : count(body.unknown_occupancy);
    if (unknownOccupancy > 0) blockers.push(`有 ${unknownOccupancy} 项占用状态无法确认。`);
    if (count(body.running) > 0) return { state: "running", blockers };
    if (count(body.waiting) > 0) return { state: "waiting", blockers };
    if (count(body.sealed) > 0) return { state: "sealed", blockers };
    return { state: "idle", blockers };
  } catch {
    return { state: "unknown", blockers: [] };
  }
}

export interface KernelProbeHost {
  /** 当前运行的内核账号（引导运行时/未启动为 null）。 */
  account: string | null;
  /** 当前登录账号（区分未登录与运行时未就绪）。 */
  activeAccount: string | null;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  ticket: (accountId: string) => string;
}

/**
 * 内核本地占用状态探测（票据通道；退出检查与更新安装共用）：`/v1/local-data/state`
 * 属账号运行时票据保护端点，必须携带账号票据，否则一律 401 被当成 unknown。
 * 无账号运行时且未登录＝空闲（引导运行时不承载账号级任务）；账号运行时未就绪＝unknown。
 */
export function probeKernelLocalState(host: KernelProbeHost): Promise<KernelStateProbeResult> {
  if (host.account === null) {
    return Promise.resolve(
      host.activeAccount === null
        ? { state: "idle", blockers: [] }
        : { state: "unknown", blockers: [] },
    );
  }
  const accountId = host.account;
  return probeLocalState((requestPath, init) => {
    const headers = new Headers(init?.headers);
    headers.set("x-uwork-kernel-ticket", host.ticket(accountId));
    return host.request(requestPath, { ...init, headers });
  });
}
