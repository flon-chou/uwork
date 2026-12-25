import { describe, expect, it, vi } from "vitest";
import { dialog } from "electron";

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp", isPackaged: false, on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: { buildFromTemplate: vi.fn() },
  Tray: class {},
  dialog: { showMessageBox: vi.fn() },
  nativeImage: { createFromBuffer: vi.fn(() => ({ setTemplateImage: vi.fn() })) },
  ipcMain: { handle: vi.fn() },
}));
vi.mock("../settings", () => ({
  loadDeviceSettings: () => ({ settings: { tray: { close_action: "background" } } }),
}));
vi.mock("../paths", () => ({ dataRoot: () => "/tmp" }));
vi.mock("../auth", () => ({ activeAccountId: () => null }));
vi.mock("../tray-icon", () => ({ trayIconPng: () => Buffer.alloc(0) }));

import {
  createQuitGate,
  probeKernelLocalState,
  probeLocalState,
  readOpenAtLogin,
  writeOpenAtLogin,
  type LoginItemHost,
  type QuitGateDeps,
} from "../app-lifecycle";

function host(overrides: Partial<LoginItemHost> = {}): LoginItemHost {
  const state: {
    openAtLogin: boolean;
    status: "not-registered" | "enabled" | "requires-approval" | "not-found";
  } = { openAtLogin: false, status: "not-registered" };
  return {
    isPackaged: () => true,
    platform: "darwin",
    getLoginItemSettings: () => state,
    setLoginItemSettings: (settings) => {
      state.openAtLogin = settings.openAtLogin;
      state.status = settings.openAtLogin ? "requires-approval" : "not-registered";
    },
    getPath: () => "/Applications/UWork.app",
    ...overrides,
  };
}

describe("开机启动以 OS 实际状态为准", () => {
  it("开发态不支持写入且不调用系统 API", () => {
    const set = vi.fn();
    const result = writeOpenAtLogin(host({ isPackaged: () => false, setLoginItemSettings: set }), true);
    expect(result).toEqual({ enabled: false, supported: false, requires_approval: false });
    expect(set).not.toHaveBeenCalled();
  });

  it("系统未确认时如实返回 requires_approval", () => {
    const result = writeOpenAtLogin(host(), true);
    expect(result.enabled).toBe(true);
    expect(result.supported).toBe(true);
    expect(result.requires_approval).toBe(true);
  });

  it("读取状态使用系统实际字段", () => {
    const actual = readOpenAtLogin(host({
      getLoginItemSettings: () => ({ openAtLogin: true, status: "requires-approval" }),
    }));
    expect(actual).toEqual({ enabled: true, supported: true, requires_approval: true });
  });
});

describe("退出/更新共用内核状态探测", () => {
  it("按计数识别运行/等待/封账，并把安装/KB 作业列为阻塞", async () => {
    const response = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }));
    expect(await probeLocalState(response({ running: 1, waiting: 0, sealed: 0 })))
      .toMatchObject({ state: "running" });
    expect(await probeLocalState(response({ running: 0, waiting: 1, sealed: 0 })))
      .toMatchObject({ state: "waiting" });
    expect(await probeLocalState(response({ running: 0, waiting: 0, sealed: 1 })))
      .toMatchObject({ state: "sealed" });
    const blocked = await probeLocalState(response({
      running: 0, waiting: 0, sealed: 0,
      installs: [{ id: "op1", staging_path: "/tmp/x" }],
      kb_jobs: [{ kb_id: "kb1", status: "indexing" }],
    }));
    expect(blocked.state).toBe("idle");
    expect(blocked.blockers.join(" ")).toContain("安装");
    expect(blocked.blockers.join(" ")).toContain("知识库");
  });

  it("读失败返回 unknown，不冒充空闲", async () => {
    expect(await probeLocalState(vi.fn(async () => { throw new Error("down"); })))
      .toEqual({ state: "unknown", blockers: [] });
    expect(await probeLocalState(vi.fn(async () => new Response("{}", { status: 500 }))))
      .toEqual({ state: "unknown", blockers: [] });
  });
});

describe("统一退出门禁", () => {
  function gate(overrides: Partial<QuitGateDeps> = {}) {
    const stopKernel = vi.fn(async () => {});
    const quit = vi.fn();
    const logStopFailure = vi.fn();
    const instance = createQuitGate({
      getWindow: () => null,
      probeKernel: async () => ({ state: "idle", blockers: [] }),
      stopKernel,
      quit,
      logStopFailure,
      ...overrides,
    });
    return { instance, stopKernel, quit, logStopFailure };
  }

  it("确认后停内核一次并退出，授权态置位", async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1 } as never);
    const { instance, stopKernel, quit } = gate();
    await instance.requestQuit();
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(stopKernel).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(instance.isAuthorized()).toBe(true);
  });

  it("取消不授权、不停内核、不退出", async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 0 } as never);
    const { instance, stopKernel, quit } = gate();
    await instance.requestQuit();
    expect(instance.isAuthorized()).toBe(false);
    expect(stopKernel).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it("并发请求共用同一次确认与内核停止", async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1 } as never);
    const { instance, stopKernel, quit } = gate();
    await Promise.all([instance.requestQuit(), instance.requestQuit(), instance.requestQuit()]);
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(stopKernel).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it("停内核失败不阻断退出并留痕", async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1 } as never);
    const failure = new Error("kernel down");
    const { instance, quit, logStopFailure } = gate({
      stopKernel: vi.fn(async () => {
        throw failure;
      }),
    });
    await instance.requestQuit();
    expect(logStopFailure).toHaveBeenCalledWith(failure);
    expect(quit).toHaveBeenCalledTimes(1);
    expect(instance.isAuthorized()).toBe(true);
  });

  it("已授权后再次请求直接退出，不再弹确认", async () => {
    vi.mocked(dialog.showMessageBox).mockResolvedValue({ response: 1 } as never);
    const { instance, quit } = gate();
    await instance.requestQuit();
    await instance.requestQuit();
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
    expect(quit).toHaveBeenCalledTimes(2);
  });

  it("finishQuit 供更新安装链直接授权退出，不重复检查", async () => {
    const { instance, stopKernel, quit } = gate();
    instance.finishQuit();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    expect(stopKernel).not.toHaveBeenCalled();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(instance.isAuthorized()).toBe(true);
  });
});

describe("内核本地状态探测（票据通道）", () => {
  const okState = () =>
    new Response(JSON.stringify({ running: 0, waiting: 0, sealed: 0 }), { status: 200 });

  it("账号运行时携带内核票据请求本地状态端点", async () => {
    const request = vi.fn(async () => okState());
    const result = await probeKernelLocalState({
      account: "qz4m2xk7ab3c",
      activeAccount: "qz4m2xk7ab3c",
      request,
      ticket: (id) => `ticket-${id}`,
    });
    expect(result).toEqual({ state: "idle", blockers: [] });
    const [requestPath, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(requestPath).toBe("/v1/local-data/state");
    expect(new Headers(init.headers).get("x-uwork-kernel-ticket")).toBe("ticket-qz4m2xk7ab3c");
  });

  it("未登录且无账号运行时视为空闲；运行时未就绪视为 unknown 且不发请求", async () => {
    const request = vi.fn(async () => okState());
    const host = { request, ticket: (id: string) => id };
    expect(await probeKernelLocalState({ ...host, account: null, activeAccount: null }))
      .toEqual({ state: "idle", blockers: [] });
    expect(await probeKernelLocalState({ ...host, account: null, activeAccount: "qz4m2xk7ab3c" }))
      .toEqual({ state: "unknown", blockers: [] });
    expect(request).not.toHaveBeenCalled();
  });
});
